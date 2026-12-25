/** dev3's main process for the soak bench: the shipped send handler, runner, worker, ledger and board store, one chat after another. */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import type { HarnessAccountWorker } from "../../account-worker";
import type { WorkerToHost } from "../../protocol";
import { processUsage, watchLoop } from "./machine";
import { SHORT_CHECK_EVERY, type SoakCheckpoint, type SoakPhase, type SoakTurn, soakPlan } from "./soak-plan";
import { markText } from "./workload";

export interface SoakHostInput { repo: string; appDir: string; phases: SoakPhase[]; restarts: number; idleSeconds: number }
/** The parent reads the footprint by kind at a checkpoint: `footprint` is a process of its own, and the sandbox ends here. */
export type SoakHostMessage =
	| { type: "ready" | "done" }
	| ({ type: "turn" } & SoakTurn)
	| { type: "checkpoint"; point: Omit<SoakCheckpoint, "footprintMb" | "allocatorMb" | "jitMb"> };

/** Freed pages leave the footprint a little after the collection. */
const SETTLE_MS = 700;
const RESTARTS_PER_CHECK = 10;

if (import.meta.main) {
	const { repo, appDir, phases, restarts, idleSeconds } = JSON.parse(process.argv[2]) as SoakHostInput;
	const send = (message: SoakHostMessage) => process.send?.(message);
	process.on("disconnect", () => process.exit(0));
	const from = <T>(path: string) => import(join(repo, "src", path)) as Promise<T>;
	const { setOwnHarnessEnabled } = await from<typeof import("../../../harness-visibility")>("bun/harness-visibility.ts");
	const runner = await from<typeof import("../../runner")>("bun/harness/runner.ts");
	const data = await from<typeof import("../../../data")>("bun/data.ts");
	const shared = await from<typeof import("../../../rpc-handlers/shared-pure")>("bun/rpc-handlers/shared-pure.ts");
	const status = await from<typeof import("../../../harness-turn-status")>("bun/harness-turn-status.ts");
	const conversation = await from<typeof import("../../../rpc-handlers/harness-conversation")>("bun/rpc-handlers/harness-conversation.ts");
	setOwnHarnessEnabled(true);
	runner.configureHarnessRuntime(appDir);

	let worker: HarnessAccountWorker | null = null;
	let beat = 0;
	let silent = 0;
	let openMs: number | null = null;
	const watched = new WeakSet<HarnessAccountWorker>();
	conversation._setHarnessConversationDeps({
		worker: (account) => {
			worker = runner.harnessAccountWorker(account);
			if (!watched.has(worker)) {
				watched.add(worker);
				beat = 0;
				(worker as unknown as { worker: Worker }).worker.on("message", (message: WorkerToHost) => {
					if (message.type === "session-opened") openMs = message.openMs;
					if (message.type !== "heartbeat") return;
					if (beat) silent = Math.max(silent, message.at - beat - 1_000);
					beat = message.at;
				});
			}
			return worker;
		},
		turnStatus: (ids, change) => status.applyHarnessTurnChange(ids, change),
	});
	let ended: (outcome: string) => void = () => {};
	shared.setPushMessage((name, payload) => {
		JSON.stringify(payload);
		const event = payload as HarnessConversationEvent;
		if (name === "harnessConversationEvent" && event.kind === "turn-ended") ended(event.outcome === "settled" ? "settled" : `${event.outcome}: ${event.error?.slice(0, 300) ?? ""}`);
	});
	const project = (await data.loadProjects())[0];
	const plan = soakPlan(phases);
	const lateSince = watchLoop(Number.POSITIVE_INFINITY, () => {});
	let peak = 0;
	const footprint = () => processUsage(process.pid)?.mb ?? 0;
	setInterval(() => { peak = Math.max(peak, footprint()); }, 50);

	const turnOf = plan.map(() => 0);
	const playTurn = async (chat: number, phase: string) => {
		const ids = { projectId: project.id, taskId: plan[chat].taskId };
		const turn = ++turnOf[chat];
		const text = `Do the next part of the work. ${markText({ chat, turn, steps: 1, subagents: 0 })}`;
		const over = new Promise<string>((resolve) => { ended = resolve; });
		peak = silent = 0;
		openMs = null;
		lateSince();
		const sentAt = Date.now();
		let answer = await conversation.harnessConversationHandlers.sendHarnessMessage({ ...ids, text });
		while ("busy" in answer) {
			await Bun.sleep(20);
			answer = await conversation.harnessConversationHandlers.sendHarnessMessage({ ...ids, text });
		}
		const outcome = await over;
		const endedAt = Date.now();
		const opened = performance.now();
		await conversation.harnessConversationHandlers.getHarnessConversation({ ...ids, limit: 50 });
		const openViewMs = Math.round(performance.now() - opened);
		const dir = harnessTaskDataDir(process.env.DEV3_HOME!, project, ids.taskId);
		const bytes = readdirSync(dir).filter((name) => name.includes("_dev3-") && name.endsWith(".jsonl")).reduce((sum, name) => sum + statSync(join(dir, name)).size, 0);
		send({ type: "turn", id: `P${chat}.${turn}`, phase, sentAt, endedAt, outcome, peakMb: Math.round(peak), workerSilentMs: Math.max(0, silent), mainLateMs: Math.round(lateSince()), openViewMs, fileMb: Math.round(bytes / 100_000) / 10, openMs });
	};

	let go = () => {};
	process.on("message", (message: unknown) => {
		if (message === "go") go();
		else if (message === "exit") void runner.stopAllHarnessWorkers("the bench ended").finally(() => process.exit(0));
	});
	const checkpoint = async (name: string, collect: { main?: boolean; worker?: boolean } = {}) => {
		const stats = collect.worker && worker?.isAlive ? await worker.stats() : null;
		if (collect.main) Bun.gc(true);
		if (collect.main || collect.worker) await Bun.sleep(SETTLE_MS);
		const read = new Promise<void>((resolve) => { go = resolve; });
		send({ type: "checkpoint", point: { name, mainHeapMb: collect.main ? process.memoryUsage().heapUsed / 1_048_576 : null, workerHeapMb: stats?.heapUsedMb ?? null, liveSessions: stats?.liveSessions ?? null, workers: runner.liveHarnessWorkerCount() } });
		await read;
	};

	send({ type: "ready" });
	await checkpoint("start", { main: true });
	for (const [chat, { name, turns }] of phases.entries()) {
		for (let turn = 1; turn <= turns; turn++) {
			await playTurn(chat, name);
			if (chat === 0 && turn % SHORT_CHECK_EVERY === 0) await checkpoint(`${name}, turn ${turn}`, { main: true });
		}
		await checkpoint(`${name}, last turn`);
		if (chat < phases.length - 1) await checkpoint(`${name}, collected`, { main: true, worker: true });
	}
	await Bun.sleep(idleSeconds * 1_000);
	await checkpoint(`${idleSeconds} s later`);
	await checkpoint("worker collected", { worker: true });
	await checkpoint("main collected", { main: true });
	await runner.stopAllHarnessWorkers("the soak ends it");
	await Bun.sleep(SETTLE_MS);
	await checkpoint("worker ended", { main: true });
	for (let round = 0; round < restarts; round++) {
		await playTurn(0, "restart");
		await runner.stopAllHarnessWorkers("the soak ends it");
		if ((round + 1) % RESTARTS_PER_CHECK === 0 && round + 1 < restarts) await checkpoint(`${round + 1} more workers ended`, { main: true });
	}
	await Bun.sleep(SETTLE_MS);
	if (restarts) await checkpoint(`${restarts} more workers ended`, { main: true });
	send({ type: "done" });
}
