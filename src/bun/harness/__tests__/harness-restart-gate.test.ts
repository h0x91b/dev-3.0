/**
 * An app restart against real dev3 Agent turns: the host's conversations, its run lock and ledger in a temp home,
 * a fake worker per turn and a fake updater. Nothing here reaches a provider, the real app or a real profile.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversationEvent } from "../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../harness-visibility";
import { RestartGate, RestartSealedError } from "../../restart-gate";
import type { HarnessAccountWorker } from "../account-worker";
import { HarnessConversations } from "../conversation";
import { readInbox } from "../inbox";
import { readLedger } from "../ledger";
import { markDev3HostThread } from "../lock";
import type { HarnessEvent, HarnessTurnRequest, HarnessTurnResult } from "../protocol";

markDev3HostThread();

type Ids = { projectId: string; taskId: string };
const p1 = { id: "p1", path: "/projects/app" };
const p2 = { id: "p2", path: "/projects/site" };
const t1 = { id: "t1", worktreePath: "/wt/t1", accountId: "acc-1" };
const t2 = { id: "t2", worktreePath: "/wt/t2", accountId: "acc-1" };

let dev3Home: string;
let pushes: HarnessConversationEvent[];
let requests: HarnessTurnRequest[];
/** Each running turn by task id: end it, or fail it, from the test. */
let running: Map<string, { finish: (result?: Partial<HarnessTurnResult>) => void; fail: (error: Error) => void; emit: (event: HarnessEvent) => void; batch: (next: () => void) => void }>;

function fakeWorker(): HarnessAccountWorker {
	const worker = {
		piVersion: "1.7.0",
		models: async () => [{ provider: "fake", id: "fake-text", name: "Fake text" }],
		answerConfirm: vi.fn(),
		steer: vi.fn(() => false),
		cancelSteer: vi.fn(async () => "not-running"),
		abort: vi.fn((runId: string) => {
			for (const [, turn] of running) if ((turn as { runId?: string }).runId === runId) turn.finish({ outcome: "aborted" });
			return true;
		}),
		runTurn: (request: HarnessTurnRequest, onEvent?: (event: HarnessEvent) => void, _deadlines?: unknown, _confirm?: unknown, _watch?: unknown, onBatch?: (leaf: string, next: () => void) => void) => {
			requests.push(request);
			return new Promise<HarnessTurnResult>((resolve, reject) => {
				const turn = {
					runId: request.runId,
					emit: (event: HarnessEvent) => onEvent?.(event),
					batch: (next: () => void) => onBatch?.("leaf", next),
					finish: (result: Partial<HarnessTurnResult> = {}) => {
						running.delete(request.taskId);
						onEvent?.({ type: "message_end", message: { role: "assistant" } });
						resolve({ runId: request.runId, outcome: "settled", piVersion: "1.7.0", extensionErrors: [], contextMessages: 0, lastText: "ok", durationMs: 1, activeTools: [], ...result } as HarnessTurnResult);
					},
					fail: (error: Error) => {
						running.delete(request.taskId);
						reject(error);
					},
				};
				running.set(request.taskId, turn);
				onEvent?.({ type: "agent_start" });
				onEvent?.({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "sleep 1" } });
			});
		},
	};
	return worker as unknown as HarnessAccountWorker;
}

function host(gate: RestartGate) {
	const worker = fakeWorker();
	const tasks = new Map<string, typeof t1>([["p1:t1", t1], ["p2:t2", t2]]);
	return new HarnessConversations({
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "Work", signedIn: true }], activeId: null }),
		defaultModel: () => ({ provider: "fake", id: "fake-text" }),
		account: async (accountId) => ({ id: accountId, agentDir: `/accounts/${accountId}` }),
		worker: () => worker,
		push: (event) => pushes.push(event),
		bundledPiVersion: () => "1.7.0",
		turnStatus: async () => {},
		reconcile: async () => {},
		liveTask: async (ids: Ids) => tasks.get(`${ids.projectId}:${ids.taskId}`) ?? null,
		saveAccount: async () => {},
		restartGate: gate,
	});
}

const ended = (taskId: string, count = 1) => vi.waitFor(() => expect(pushes.filter((push) => push.taskId === taskId && push.kind === "turn-ended")).toHaveLength(count));
const turnRuns = (taskId: string) => vi.waitFor(() => expect(running.has(taskId)).toBe(true));
const queued = (project: { id: string; path: string }, taskId: string) => {
	const dir = harnessTaskDataDir(dev3Home, project, taskId);
	return readInbox(dir, readLedger(dir)).map((message) => message.text);
};
const fakeUpdater = () => vi.fn(async () => ({ restarting: true }));

beforeEach(() => {
	dev3Home = mkdtempSync(join(tmpdir(), "harness-restart-gate-"));
	pushes = [];
	requests = [];
	running = new Map();
	setOwnHarnessEnabled(true);
});

afterEach(() => {
	setOwnHarnessEnabled(false);
	rmSync(dev3Home, { recursive: true, force: true });
});

describe("app restart waits for dev3 Agent turns", () => {
	it("two tasks in different projects: waits for both, restarts once after the last, and seals new turns", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "build it");
		await conversations.send(p2, t2, "test it");
		const updater = fakeUpdater();
		expect(gate.requestRestart({ source: "update", perform: updater })).toEqual({ state: "deferred", working: 2 });

		running.get("t1")!.finish();
		await ended("t1");
		expect(gate.state()).toMatchObject({ phase: "waiting", working: 1 });
		expect(updater).not.toHaveBeenCalled();

		running.get("t2")!.finish();
		await ended("t2");
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
		expect(gate.isSealed()).toBe(true);

		// A new turn is refused; the user's message is queued on disk, not lost, and nothing runs.
		await expect(conversations.send(p1, t1, "one more")).rejects.toBeInstanceOf(RestartSealedError);
		const steered = await conversations.steer(p1, t1, "and this");
		expect(steered.mode).toBe("queued");
		const viaSend = await conversations.sendOrQueue(p2, t2, "send button");
		expect(viaSend).toHaveProperty("queued");
		expect(queued(p1, "t1")).toEqual(["and this"]);
		expect(queued(p2, "t2")).toEqual(["send button"]);
		expect(requests).toHaveLength(2);
		expect(updater).toHaveBeenCalledOnce();
	});

	it("a message queued during the turn goes out as the next turn before an automatic restart: no gap where nothing works", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "first");
		conversations.queue(p1, t1, "then this");
		const updater = fakeUpdater();
		gate.requestRestart({ source: "update-auto", perform: updater });
		running.get("t1")!.finish();
		await ended("t1");
		await turnRuns("t1");
		expect(requests[1].prompt).toBe("then this");
		expect(updater).not.toHaveBeenCalled();
		running.get("t1")!.finish();
		await ended("t1", 2);
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
	});

	it("a restart that fails opens again and sends what was queued while it was sealed", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		let failUpdate!: (error: Error) => void;
		const updater = vi.fn(() => new Promise<{ restarting: boolean }>((_, reject) => (failUpdate = reject)));
		const decision = gate.requestRestart({ source: "update", perform: updater });
		const caller = decision.state === "now" ? decision.result.catch((error: Error) => error.message) : null;
		expect(gate.isSealed()).toBe(true);
		expect((await conversations.steer(p1, t1, "typed during the restart")).mode).toBe("queued");
		conversations.enqueue(p2, t2, "another agent's message", {});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(requests).toHaveLength(0);

		failUpdate(new Error("swap failed"));
		expect(await caller).toBe("swap failed");
		await turnRuns("t1");
		await turnRuns("t2");
		expect(requests.map((request) => request.prompt)).toEqual(expect.arrayContaining(["typed during the restart"]));
		expect(requests).toHaveLength(2);
		expect(gate.state()).toMatchObject({ phase: "idle", failure: null });
		running.get("t1")!.finish();
		running.get("t2")!.finish();
	});
});

describe("a restart a person asked for starts no turn while it waits", () => {
	const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
	const peer = { origin: { kind: "agent-message" as const, from: { kind: "task" as const, label: "Peer" }, subject: "s", body: "b" } } as unknown as Parameters<HarnessConversations["enqueue"]>[3];

	/** One chat works, the other is idle with a finished turn; a draft somewhere holds the restart. */
	async function waiting(before?: (conversations: ReturnType<typeof host>) => Promise<void>) {
		const page = { draft: true };
		const gate = new RestartGate({ now: Date.now, stuckMs: 60_000, draftRecheckMs: 40, draftsHeld: () => (page.draft ? 1 : 0) });
		const conversations = host(gate);
		await before?.(conversations);
		await conversations.send(p1, t1, "work");
		const updater = fakeUpdater();
		expect(gate.requestRestart({ source: "update", perform: updater })).toEqual({ state: "deferred", working: 1 });
		return { page, gate, conversations, updater };
	}

	it("keeps every kind of message on disk, and Waiting never grows", async () => {
		const { gate, conversations, updater } = await waiting();
		const seen: number[] = [gate.working()];
		gate.subscribe((state) => seen.push(state.working));
		await expect(conversations.send(p2, t2, "direct")).rejects.toBeInstanceOf(RestartSealedError);
		expect(await conversations.sendOrQueue(p2, t2, "send button")).toHaveProperty("queued");
		expect((await conversations.steer(p2, t2, "enter")).mode).toBe("queued");
		conversations.enqueue(p2, t2, "from another agent", peer);
		conversations.queue(p2, t2, "tab");
		await expect(conversations.flushQueue(p2, t2)).rejects.toBeInstanceOf(RestartSealedError);
		conversations.queue(p1, t1, "after this turn");
		await settle();
		expect(requests).toHaveLength(1);

		// The running turn ends without another batch: its queue does not start the next one.
		running.get("t1")!.finish();
		await ended("t1");
		await settle();
		expect(requests).toHaveLength(1);
		expect(queued(p1, "t1")).toEqual(["after this turn"]);
		expect(queued(p2, "t2")).toEqual(["send button", "enter", "from another agent", "tab"]);
		expect(Math.max(...seen)).toBe(1);
		expect(gate.state()).toMatchObject({ working: 0, drafts: 1 });
		expect(updater).not.toHaveBeenCalled();
	});

	it.each(["cancel", "restart"] as const)("sends what the user sent after a Stop once: %s", async (way) => {
		const { page, gate, conversations } = await waiting(async (host) => {
			await host.send(p2, t2, "stop me");
			host.queue(p2, t2, "tab before the stop");
			host.abort("t2");
			await ended("t2");
		});
		const before = requests.length;
		await conversations.sendOrQueue(p2, t2, "send button");
		await settle();
		expect(requests).toHaveLength(before);
		let now = conversations;
		if (way === "cancel") gate.cancel();
		else {
			running.get("t1")!.finish();
			await ended("t1");
			page.draft = false;
			await vi.waitFor(() => expect(gate.isSealed()).toBe(true), { timeout: 3_000 });
			now = host(new RestartGate());
			await now.drain(p2, t2, { quiet: true });
		}
		await turnRuns("t2");
		await settle();
		// The run it goes in fails before the conversation has it: it waits for the user again, and never goes by itself.
		running.get("t2")!.finish({ outcome: "error", promptSent: false, error: "down" });
		await ended("t2", 2);
		await now.drain(p2, t2, { quiet: true });
		await settle();
		const sent = requests.filter((request) => request.taskId === "t2").map((request) => request.prompt).join("\n");
		expect(sent.split("send button").length - 1).toBe(1);
		expect(queued(p2, "t2")).toContain("send button");
	});

	it("takes a held click once, however often a crash repeats it", async () => {
		const { gate, conversations } = await waiting();
		const { context } = await conversations.offerTarget(p2, t2);
		const id = "0b2f6c1e-1111-4111-8111-111111111111";
		const release = (from: typeof conversations) => from.deliverOffer(p2, t2, "ship it", context, undefined, id);
		await expect(release(conversations)).resolves.toEqual({ sent: false, reason: "restart" });
		expect(queued(p2, "t2")).toEqual([]);
		gate.cancel();
		await expect(release(conversations)).resolves.toMatchObject({ sent: true });
		// Another held click for this chat, right behind it, no longer fits.
		await expect(conversations.deliverOffer(p2, t2, "wait", context, undefined, "0b2f6c1e-2222-4222-8222-222222222222")).resolves.toEqual({ sent: false, reason: "changed" });
		await turnRuns("t2");
		// The next dev3 finds the claim without a result, before and after the turn took the message.
		await expect(release(conversations)).resolves.toMatchObject({ sent: true });
		running.get("t2")!.finish();
		await ended("t2");
		await expect(release(host(new RestartGate()))).resolves.toMatchObject({ sent: true });
		await settle();
		expect(requests.filter((request) => request.prompt.includes("ship it"))).toHaveLength(1);
		expect(queued(p2, "t2")).toEqual([]);
	});

	it("tells the user's click on an inline task button that the restart refused it, never that the task was busy", async () => {
		const { gate, conversations } = await waiting();
		const { context } = await conversations.offerTarget(p2, t2);
		const click = () => conversations.deliverOffer(p2, t2, "ship it", context);
		await expect(click()).resolves.toEqual({ sent: false, reason: "restart" });
		expect(queued(p2, "t2")).toEqual([]);

		// The same offer goes once turns start again.
		gate.cancel();
		await expect(click()).resolves.toEqual({ sent: true, mode: "started" });
		running.get("t2")!.finish();
		await ended("t2");

		// A task that is busy by itself keeps its own reason, until a restart is what holds it.
		await conversations.compact(p2, t2, "");
		const compacting = await conversations.offerTarget(p2, t2);
		const late = () => conversations.deliverOffer(p2, t2, "and this", compacting.context);
		await expect(late()).resolves.toEqual({ sent: false, reason: "busy" });
		gate.requestRestart({ source: "update", perform: fakeUpdater() });
		await expect(late()).resolves.toEqual({ sent: false, reason: "restart" });
	});

	it("an automatic restart past its wait: new messages under typing start nothing, it runs once, and each message goes once after it", async () => {
		let typing = true;
		const gate = new RestartGate({ now: Date.now, stuckMs: 60_000, commandWaitMs: 0, untilQuiet: () => (typing ? 20 : 0) });
		const conversations = host(gate);
		await conversations.send(p1, t1, "work");
		const updater = fakeUpdater();
		gate.requestRestart({ source: "update-auto", perform: updater });
		await vi.waitFor(() => expect(gate.refusesTurns()).toBe(true));
		await conversations.sendOrQueue(p2, t2, "from the user");
		conversations.enqueue(p2, t2, "from another agent", peer);
		running.get("t1")!.finish();
		await ended("t1");
		await new Promise((resolve) => setTimeout(resolve, 600));
		expect(requests).toHaveLength(1);
		expect(updater).not.toHaveBeenCalled();

		typing = false;
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
		const after = host(new RestartGate());
		for (let turn = 1; queued(p2, "t2").length; turn++) {
			await after.drain(p2, t2, { quiet: true });
			await turnRuns("t2");
			running.get("t2")!.finish();
			await ended("t2", turn);
		}
		await settle();
		const sent = requests.slice(1).map((request) => request.prompt).join("\n");
		for (const text of ["from the user", "from another agent"]) expect(sent.split(text).length - 1).toBe(1);
		expect(updater).toHaveBeenCalledOnce();
	});
});
