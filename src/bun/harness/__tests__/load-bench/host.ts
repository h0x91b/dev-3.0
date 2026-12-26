/**
 * dev3's main process for the load bench: the shipped send handler, runner, workers, ledger and board store, with only the
 * window replaced by a counter. `repo` picks whose source runs, so one bench measures any checkout.
 */
import { readdirSync } from "node:fs";
import { rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Worker } from "node:worker_threads";
import { join } from "node:path";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import type { HarnessAccountWorker } from "../../account-worker";
import type { WorkerToHost } from "../../protocol";
import { watchLoop } from "./machine";
import { type ChatPlan, LATE_MOVE, LOCK_TROUBLE, LOST_MOVE, markText, planChats, turnFails, type Workload } from "./workload";

export interface HostInput {
	repo: string;
	/** `workers/` and `harness/` built from `repo`. */
	appDir: string;
	load: Workload;
	/** Null for what the checkout does by itself. */
	maxWorkers: number | null;
	/** Stay this long after the last turn, so that idle workers end, before memory is read once more. */
	quietMinutes: number;
}

export interface SentTurn { id: string; chat: number; accepted: number; acked: number; error?: string }
export interface EndedTurn { chat: number; at: number; outcome: string; error?: string; asked?: boolean }
/** One status a card had to show: how long until it did, or null when the next one was due first. */
export interface CardStatus { at: number; ms: number | null }
/** Whether the user could trust the board: checked against the stored cards once they stop moving. */
export interface CardCheck {
	cards: number;
	wrong: number;
	settledAfterMs: number;
	alertsDue: number;
	alertsMissing: number;
	alertsTwice: number;
}
/** `kind`: a card moved for a turn, or the agent wrote its overview. */
export interface BoardWrite { at: number; ms: number; kind: "move" | "overview" }
export interface Late { at: number; ms: number }

export interface HostSample {
	type: "sample";
	at: number;
	sent: SentTurn[];
	ended: EndedTurn[];
	/** Turns that are wholly over, their subagents and the turns those woke included. */
	finished: { id: string; at: number }[];
	board: BoardWrite[];
	boardPending: number;
	/** When a board write gave up. A checkout may try again later: `CardCheck` says what the user was left with. */
	boardGaveUp: number[];
	statuses: CardStatus[];
	saves: number;
	/** Main-loop ticks at least 50 ms late, and the worst one since the last sample. */
	late: Late[];
	lateMax: number;
	/** One small asynchronous file call at a time: its wait is what a board write meets at each of its several steps. */
	fileCalls: number[];
	/** The same for a rename, the call that puts a board write in place. */
	renames: number[];
	lockTrouble: string[];
	openFiles: number;
	/** Turns whose message dev3 put in the chat's queue instead of sending it. */
	queued: string[];
	/** Seconds of silence a worker added to its one-second heartbeat. */
	workerLate: Late[];
	liveTurns: number;
	workers: number;
	workersSeen: number;
	/** Which worker each chat's turn was given, where the checkout has more than one. */
	placed: { at: number; chat: string; worker: number }[];
	pushes: number;
	pushKb: number;
	heapMb: number;
}
export type HostMessage =
	| { type: "ready" }
	/** Every chat is over; what follows is measured on an idle dev3. */
	| { type: "done" }
	| HostSample
	| { type: "cards"; check: CardCheck; statuses: CardStatus[] }
	/** After the quiet minutes, or right behind `idle` when none were asked for. */
	| { type: "quiet"; workers: number }
	| { type: "idle"; boardCeilingPerSec: number; workerHeapMb: number[]; mainHeapMb: number; liveSessions: number };

const LATE_FLOOR_MS = 50;
const FILE_CALL_EVERY_MS = 50;
const CEILING_MS = 4_000;
const CEILING_WRITERS = 8;
/** Longer than the longest pause between two tries of a late card move. */
const CARDS_SETTLE_MS = 75_000;
/** Freed pages leave the footprint a little after the collection. */
const SETTLE_MS = 3_000;

if (import.meta.main) {
	const { repo, appDir, load, maxWorkers, quietMinutes } = JSON.parse(process.argv[2]) as HostInput;
	const send = (message: HostMessage) => process.send?.(message);
	process.on("disconnect", () => process.exit(0));
	const from = <T>(path: string) => import(join(repo, "src", path)) as Promise<T>;
	const { setOwnHarnessEnabled } = await from<typeof import("../../../harness-visibility")>("bun/harness-visibility.ts");
	const runner = await from<typeof import("../../runner")>("bun/harness/runner.ts");
	const data = await from<typeof import("../../../data")>("bun/data.ts");
	const shared = await from<typeof import("../../../rpc-handlers/shared-pure")>("bun/rpc-handlers/shared-pure.ts");
	const status = await from<typeof import("../../../harness-turn-status")>("bun/harness-turn-status.ts");
	const conversation = await from<typeof import("../../../rpc-handlers/harness-conversation")>("bun/rpc-handlers/harness-conversation.ts");
	setOwnHarnessEnabled(true);
	const limits: Parameters<typeof runner.configureHarnessRuntime>[1] & { maxWorkers?: number } = maxWorkers === null ? {} : { maxWorkers };
	runner.configureHarnessRuntime(appDir, limits);
	(await from<typeof import("../../command-thread")>("bun/harness/command-thread.ts")).configureCommandThread(join(appDir, "workers", "background-commands-worker.js"));
	// As the app does at boot; a checkout older than this has no such module.
	const scheduling = await from<{ bindThreadScheduling(): Promise<unknown>; raiseAppThread(bound: unknown): void }>("bun/thread-scheduling.ts").catch(() => null);
	scheduling?.raiseAppThread(await scheduling.bindThreadScheduling());

	const fresh = (): HostSample => ({ type: "sample", at: 0, sent: [], ended: [], finished: [], board: [], boardPending: 0, boardGaveUp: [], statuses: [], saves: 0, late: [], lateMax: 0, fileCalls: [], renames: [], lockTrouble: [], openFiles: 0, queued: [], workerLate: [], liveTurns: 0, workers: 0, workersSeen: 0, placed: [], pushes: 0, pushKb: 0, heapMb: 0 });
	let sample = fresh();

	const workers = new Set<HarnessAccountWorker>();
	/** Reads the heartbeats the worker already sends; the judge in `account-worker.ts` is untouched. */
	const watchWorker = (worker: HarnessAccountWorker) => {
		if (workers.has(worker)) return worker;
		workers.add(worker);
		let beat = 0;
		(worker as unknown as { worker?: Worker }).worker?.on("message", (message: WorkerToHost) => {
			if (message.type !== "heartbeat") return;
			const ms = beat ? message.at - beat - 1_000 : 0;
			if (ms >= LATE_FLOOR_MS) sample.workerLate.push({ at: message.at, ms });
			beat = message.at;
		});
		return worker;
	};
	// A card move that fails is only logged.
	const warn = console.warn;
	console.warn = (...line: unknown[]) => {
		if (LOST_MOVE.test(String(line[0])) || LATE_MOVE.test(String(line[0]))) sample.boardGaveUp.push(Date.now());
		const trouble = LOCK_TROUBLE.exec(String(line[0]));
		if (trouble) sample.lockTrouble.push(trouble[0]);
		warn(...line);
	};
	let boardPending = 0;
	const timedWrite = async (kind: BoardWrite["kind"], write: () => Promise<unknown>) => {
		const started = performance.now();
		boardPending++;
		try {
			await write();
		} catch {
			sample.boardGaveUp.push(Date.now());
		} finally {
			boardPending--;
			sample.board.push({ at: Date.now(), ms: performance.now() - started, kind });
		}
	};
	conversation._setHarnessConversationDeps({
		worker: (account) => {
			const worker = watchWorker(runner.harnessAccountWorker(account));
			const { chat } = account as { chat?: string };
			if (chat) sample.placed.push({ at: Date.now(), chat: chat.slice(0, 8), worker: [...workers].indexOf(worker) });
			return worker;
		},
		turnStatus: (ids, change) => timedWrite("move", () => status.applyHarnessTurnChange(ids, change)),
	});
	data.onBoardChanged(() => sample.saves++);

	interface ChatState { started: number; ended: number; childrenStarted: number; childrenEnded: number; lastEventAt: number; wake: () => void; turn: number; status: string; due: { status: string; at: number } | null; alerts: number; alertsDue: number }
	const plan = planChats(load);
	const states = new Map<string, ChatState>(plan.map((chat) => [chat.taskId, { started: 0, ended: 0, childrenStarted: 0, childrenEnded: 0, lastEventAt: 0, wake: () => {}, turn: 0, status: "review-by-user", due: null, alerts: 0, alertsDue: 0 }]));
	const chatOf = new Map(plan.map((chat) => [chat.taskId, chat.index]));
	const shows = (state: ChatState) => {
		if (!state.due || state.due.status !== state.status) return;
		sample.statuses.push({ at: state.due.at, ms: Date.now() - state.due.at });
		state.due = null;
	};
	const mustShow = (state: ChatState, status: string) => {
		if (state.due) sample.statuses.push({ at: state.due.at, ms: null });
		state.due = { status, at: Date.now() };
		shows(state);
	};
	shared.setPushMessage((name, payload) => {
		// The desktop bridge and the browser socket both turn every push into JSON on this thread.
		const kb = JSON.stringify(payload).length / 1024;
		sample.pushes++;
		sample.pushKb += kb;
		if (name === "taskUpdated") {
			const { task } = payload as { task: { id: string; status: string } };
			const state = states.get(task.id);
			if (!state) return;
			state.status = task.status;
			return shows(state);
		}
		if (name === "cliAttention") {
			const state = states.get((payload as { taskId: string }).taskId);
			if (state && !(payload as { withdraw?: boolean }).withdraw) state.alerts++;
			return;
		}
		if (name !== "harnessConversationEvent") return;
		const event = payload as HarnessConversationEvent;
		const state = states.get(event.taskId);
		if (!state) return;
		if (event.kind === "turn-started") {
			state.started++;
			mustShow(state, "in-progress");
		}
		else if (event.kind === "turn-ended") {
			state.ended++;
			const asked = turnFails(load, chatOf.get(event.taskId)!, state.turn);
			if (asked) state.alertsDue++;
			// With subagents at work the task still is: their results start the next turn.
			if (state.childrenEnded >= state.childrenStarted) mustShow(state, event.outcome === "settled" ? "review-by-user" : "user-questions");
			sample.ended.push({ chat: chatOf.get(event.taskId)!, at: Date.now(), outcome: event.outcome, ...(asked ? { asked } : {}), ...(event.error ? { error: event.error.slice(0, 300) } : {}) });
		} else if (event.kind === "subagent-started") state.childrenStarted++;
		else if (event.kind === "subagent-ended") state.childrenEnded++;
		else return;
		state.lastEventAt = Date.now();
		state.wake();
	});

	const project = (await data.loadProjects())[0];
	// The first save of a launch also makes the daily backup.
	await data.updateTask(project, plan[0].taskId, { overview: "Before the run." });
	sample = fresh();
	let liveTurns = 0;

	/** The turn, its subagents and the turns their results woke are over. */
	const settled = async (state: ChatState, endedBefore: number) => {
		const waitsForChildren = () => state.childrenStarted > 0;
		for (;;) {
			const over = state.ended > endedBefore && state.ended >= state.started && state.childrenEnded >= state.childrenStarted;
			if (over && (!waitsForChildren() || Date.now() - state.lastEventAt > 1_500)) return;
			await Promise.race([new Promise<void>((resolve) => { state.wake = resolve; }), Bun.sleep(1_000)]);
		}
	};

	const runChat = async (chat: ChatPlan) => {
		const state = states.get(chat.taskId)!;
		const ids = { projectId: project.id, taskId: chat.taskId };
		await Bun.sleep(chat.startMs);
		for (let turn = 1; turn <= load.turns; turn++) {
			const text = `Do the next part of the work. ${markText({ chat: chat.index, turn, steps: load.steps, subagents: chat.subagents })}`;
			const record: SentTurn = { id: `P${chat.index}.${turn}`, chat: chat.index, accepted: Date.now(), acked: 0 };
			const endedBefore = state.ended;
			state.turn = turn;
			liveTurns++;
			try {
				const answer = await conversation.harnessConversationHandlers.sendHarnessMessage({ ...ids, text });
				record.acked = Date.now();
				// It goes by itself once the chat is free: the turn is waited for like any other.
				if ("queued" in answer) sample.queued.push(record.id);
			} catch (error) {
				record.error = String((error as Error)?.message ?? error).slice(0, 300);
			}
			sample.sent.push(record);
			if (!record.error) {
				const overview = setTimeout(() => void timedWrite("overview", () => data.updateTask(project, chat.taskId, { overview: `Turn ${turn} at work.` })), 3_000);
				await settled(state, endedBefore);
				clearTimeout(overview);
				sample.finished.push({ id: record.id, at: Date.now() });
			}
			liveTurns--;
			await Bun.sleep(1_000);
		}
	};

	const lateSince = watchLoop(LATE_FLOOR_MS, (at, ms) => sample.late.push({ at, ms: Math.round(ms) }));
	const flush = () => {
		send({ ...sample, at: Date.now(), lateMax: Math.round(lateSince()), boardPending, liveTurns, workers: runner.liveHarnessWorkerCount(), workersSeen: workers.size, openFiles: readdirSync("/dev/fd").length, heapMb: Math.round(process.memoryUsage().heapUsed / 1_048_576) });
		sample = fresh();
	};
	setInterval(flush, 500);
	void (async () => {
		const [here, there] = [join(tmpdir(), "probe-a"), join(tmpdir(), "probe-b")];
		for (;;) {
			await writeFile(here, "");
			const moved = performance.now();
			await rename(here, there);
			sample.renames.push(Math.round((performance.now() - moved) * 10) / 10);
			const asked = performance.now();
			await stat(appDir);
			sample.fileCalls.push(Math.round((performance.now() - asked) * 10) / 10);
			await Bun.sleep(FILE_CALL_EVERY_MS);
		}
	})();

	/** Waits until the stored cards stop changing, then compares each with what its last turn left. */
	const checkCards = async (): Promise<CardCheck> => {
		const began = Date.now();
		const wanted = new Map(plan.map((chat) => [chat.taskId, turnFails(load, chat.index, states.get(chat.taskId)!.turn) ? "user-questions" : "review-by-user"]));
		const wrongNow = async () => (await data.loadTasks(project)).filter((task) => wanted.has(task.id) && wanted.get(task.id) !== task.status).length;
		let wrong = await wrongNow();
		while (wrong > 0 && Date.now() - began < CARDS_SETTLE_MS) {
			await Bun.sleep(2_000);
			wrong = await wrongNow();
		}
		const all = [...states.values()];
		const sum = (pick: (state: ChatState) => number) => all.reduce((total, state) => total + pick(state), 0);
		return {
			cards: plan.length, wrong, settledAfterMs: Date.now() - began,
			alertsDue: sum((state) => state.alertsDue), alertsMissing: sum((state) => Math.max(0, state.alertsDue - state.alerts)), alertsTwice: sum((state) => Math.max(0, state.alerts - state.alertsDue)),
		};
	};

	/** Board writes a second with nothing else running: eight writers on eight cards. */
	const boardCeiling = async () => {
		let writes = 0;
		const started = performance.now();
		await Promise.all(Array.from({ length: CEILING_WRITERS }, async (_, writer) => {
			while (performance.now() - started < CEILING_MS) {
				await data.updateTask(project, plan[writer % plan.length].taskId, { overview: `Ceiling ${writes}` });
				writes++;
			}
		}));
		return Math.round((writes / ((performance.now() - started) / 1000)) * 10) / 10;
	};

	process.on("message", (message: unknown) => {
		if (message === "exit") void runner.stopAllHarnessWorkers("the bench ended").finally(() => process.exit(0));
	});
	send({ type: "ready" });
	await Promise.all(plan.map(runChat));
	flush();
	send({ type: "done" });
	const check = await checkCards();
	send({ type: "cards", check, statuses: sample.statuses });
	const boardCeilingPerSec = await boardCeiling();
	const stats = await Promise.all([...workers].map((worker) => worker.stats()));
	const alive = stats.filter((each) => each.heapUsedMb >= 0);
	Bun.gc(true);
	await Bun.sleep(SETTLE_MS);
	send({ type: "idle", boardCeilingPerSec, mainHeapMb: Math.round(process.memoryUsage().heapUsed / 1_048_576), workerHeapMb: alive.map((each) => Math.round(each.heapUsedMb)), liveSessions: alive.reduce((sum, each) => sum + each.liveSessions, 0) });
	if (quietMinutes) await Bun.sleep(quietMinutes * 60_000);
	Bun.gc(true);
	if (quietMinutes) await Bun.sleep(SETTLE_MS);
	send({ type: "quiet", workers: runner.liveHarnessWorkerCount() });
}
