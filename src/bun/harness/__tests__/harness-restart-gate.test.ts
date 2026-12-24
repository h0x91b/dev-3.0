/**
 * An app restart against real dev3 Agent turns: the host's conversations, its run lock and ledger in a temp home,
 * a fake worker per turn and a fake updater. Nothing here reaches a provider, the real app or a real profile.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startManualClock } from "../../../../test-auto-clock";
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
		harnessAccounts: async () => ({ accounts: [{ id: "acc-1", label: "Work", email: null, signedIn: true }], activeId: null }),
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

	it("a turn started while the restart waits extends the wait", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "first");
		const updater = fakeUpdater();
		gate.requestRestart({ source: "update-auto", perform: updater });
		await conversations.send(p2, t2, "arrived later");
		expect(gate.state().working).toBe(2);
		running.get("t1")!.finish();
		await ended("t1");
		expect(updater).not.toHaveBeenCalled();
		running.get("t2")!.finish();
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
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

	it("idle conversations and terminal agents hold nothing: the restart runs at once", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "done soon");
		running.get("t1")!.finish();
		await ended("t1");
		// A finished conversation is idle; terminal (external harness) agents never take a lease at all.
		await vi.waitFor(() => expect(gate.working()).toBe(0));
		const updater = fakeUpdater();
		const decision = gate.requestRestart({ source: "update", perform: updater });
		expect(decision.state).toBe("now");
		expect(updater).toHaveBeenCalledOnce();
	});

	it("a turn that errors or is stopped releases its hold", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "will fail");
		await conversations.send(p2, t2, "will be stopped");
		const updater = fakeUpdater();
		gate.requestRestart({ source: "update", perform: updater });
		running.get("t1")!.fail(new Error("worker crashed"));
		await ended("t1");
		expect(updater).not.toHaveBeenCalled();
		expect(conversations.abort("t2")).toBe(true);
		await ended("t2");
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
	});

	it("a send refused before its turn starts gives its hold back", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await expect(conversations.send(p1, { ...t1, worktreePath: null as unknown as string }, "x")).rejects.toThrow();
		await expect(conversations.send(p1, t1, "")).rejects.toThrow();
		expect(gate.working()).toBe(0);
	});

	it("duplicate restart requests run the updater once", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "work");
		const updater = fakeUpdater();
		const again = fakeUpdater();
		gate.requestRestart({ source: "update", perform: updater });
		expect(gate.requestRestart({ source: "update-auto", perform: again }).state).toBe("joined");
		expect(gate.requestRestart({ source: "update-cli", perform: again }).state).toBe("joined");
		running.get("t1")!.finish();
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
		expect(again).not.toHaveBeenCalled();
	});

	it("a cancelled wait never restarts", async () => {
		const gate = new RestartGate();
		const conversations = host(gate);
		await conversations.send(p1, t1, "work");
		const updater = fakeUpdater();
		gate.requestRestart({ source: "update", perform: updater });
		expect(gate.cancel()).toBe(true);
		running.get("t1")!.finish();
		await ended("t1");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(updater).not.toHaveBeenCalled();
		expect(gate.isSealed()).toBe(false);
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

	it("someone typing when the last turn ends: no restart yet, a new message still runs, then one restart once quiet", async () => {
		startManualClock();
		let typing = false;
		const gate = new RestartGate({ now: Date.now, stuckMs: 60_000, untilQuiet: () => (typing ? 300 : 0) });
		const conversations = host(gate);
		await conversations.send(p1, t1, "build it");
		await conversations.send(p2, t2, "test it");
		const updater = fakeUpdater();
		gate.requestRestart({ source: "update-auto", perform: updater });

		running.get("t1")!.finish();
		await ended("t1");
		typing = true;
		running.get("t2")!.finish();
		await ended("t2");
		expect(gate.state()).toMatchObject({ phase: "waiting", working: 0, typing: true });
		expect(gate.isSealed()).toBe(false);

		// The user sends what they were typing: it starts a turn, it is not queued behind the restart.
		await conversations.send(p1, t1, "and the docs");
		await turnRuns("t1");
		expect(queued(p1, "t1")).toEqual([]);
		typing = false;
		await vi.advanceTimersByTimeAsync(700);
		expect(updater).not.toHaveBeenCalled();

		running.get("t1")!.finish();
		await ended("t1", 2);
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce());
		expect(gate.isSealed()).toBe(true);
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

	it("sends what waited once after a cancel", async () => {
		const { gate, conversations, updater } = await waiting();
		await conversations.sendOrQueue(p2, t2, "one");
		conversations.enqueue(p2, t2, "two", peer);
		gate.cancel();
		await turnRuns("t2");
		await settle();
		expect(requests).toHaveLength(2);
		running.get("t2")!.finish();
		await ended("t2");
		await settle();
		// The queue goes as before the wait: one turn after another, each message in one of them.
		if (running.has("t2")) running.get("t2")!.finish();
		await settle();
		const sent = requests.filter((request) => request.taskId === "t2").map((request) => request.prompt).join("\n");
		expect([sent.split("one").length - 1, sent.split("two").length - 1]).toEqual([1, 1]);
		expect(queued(p2, "t2")).toEqual([]);
		running.get("t1")!.finish();
		await ended("t1");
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

	it("a message kept from a failed turn goes ahead of the one sent while it waits, once each", async () => {
		const { gate, conversations } = await waiting(async (host) => {
			await host.send(p2, t2, "never arrived");
			running.get("t2")!.finish({ outcome: "error", error: "400 refused" });
			await ended("t2");
		});
		const before = requests.length;
		expect(await conversations.sendOrQueue(p2, t2, "the next one")).toHaveProperty("queued");
		await settle();
		expect(requests).toHaveLength(before);
		expect(queued(p2, "t2")).toEqual(["never arrived", "the next one"]);
		gate.cancel();
		await turnRuns("t2");
		await settle();
		expect(requests).toHaveLength(before + 1);
		expect(requests[before].prompt).toMatch(/never arrived[\s\S]*the next one/);
		expect(queued(p2, "t2")).toEqual([]);
	});

	it("a message that races the restart itself is kept, and the restart runs once", async () => {
		const { page, gate, conversations, updater } = await waiting();
		running.get("t1")!.finish();
		await ended("t1");
		await vi.waitFor(() => expect(gate.state().drafts).toBe(1));
		page.draft = false;
		const sending: Promise<unknown>[] = [];
		gate.subscribe((state) => {
			if (state.phase === "restarting") sending.push(conversations.sendOrQueue(p2, t2, "at the seal"));
		});
		await vi.waitFor(() => expect(updater).toHaveBeenCalledOnce(), { timeout: 3_000 });
		expect(await sending[0]).toHaveProperty("queued");
		expect(queued(p2, "t2")).toEqual(["at the seal"]);
		expect(requests).toHaveLength(1);
	});

	it("a failed update sends what waited once", async () => {
		const page = { draft: true };
		const gate = new RestartGate({ now: Date.now, stuckMs: 60_000, draftRecheckMs: 40, draftsHeld: () => (page.draft ? 1 : 0) });
		const conversations = host(gate);
		const updater = vi.fn(async (): Promise<{ restarting: boolean }> => { throw new Error("swap failed"); });
		gate.requestRestart({ source: "update", perform: updater });
		conversations.enqueue(p1, t1, "waits", peer);
		await settle();
		expect(requests).toHaveLength(0);
		page.draft = false;
		await turnRuns("t1");
		await settle();
		expect(updater).toHaveBeenCalledOnce();
		expect(requests.map((request) => request.prompt.includes("waits"))).toEqual([true]);
		expect(queued(p1, "t1")).toEqual([]);
	});
});
