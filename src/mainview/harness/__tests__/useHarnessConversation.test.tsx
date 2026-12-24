import { act, renderHook, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import { describe, expect, it, vi } from "vitest";
import type { HarnessContextBudgets } from "../../../shared/harness-context-budget";
import type { HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import { RPC_STATUS_EVENT } from "../../diagnostics";
import { blockEntryIds, nameStored, CONTEXT_BUDGET_EVENT, HARNESS_EVENT, REBASE_AFTER_MESSAGES, addSteer, useHarnessConversation, rebaseLive } from "../useHarnessConversation";

const request = vi.hoisted(() => ({ getHarnessConversation: vi.fn(), setHarnessContextBudget: vi.fn(), setHarnessModel: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ids = { projectId: "p1", taskId: "t1" };
const running: HarnessConversation = {
	messages: [],
	truncated: false, sessionId: "session-1",
	runningRunId: "run-1",
	runningMessage: [],
	runStarts: {},
	runStats: {},
	interrupted: false,
	newerVersion: false,
	queued: 0,
	queue: { items: [], together: true, held: false, waitsFor: null },
	questions: { open: [], settled: [] },
	approval: null,
	extensionFailure: null,
	unsentTurn: null,
	composer: { account: null, choice: null },
};

type EventBody = HarnessConversationEvent extends infer E ? (E extends unknown ? Omit<E, "projectId" | "taskId" | "runId"> & { runId?: string } : never) : never;

function push(event: EventBody) {
	act(() => {
		window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, runId: "run-1", ...event } }));
	});
}

it("keeps a permission update that arrives before the initial transcript", async () => {
	let resolve!: (value: HarnessConversation) => void;
	request.getHarnessConversation.mockReturnValueOnce(new Promise<HarnessConversation>((done) => { resolve = done; }));
	const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
	push({ kind: "mode-changed", mode: "dev3-ask-changes" });
	await act(async () => resolve({ ...running, composer: { ...running.composer, mode: "dev3-never-ask" } }));
	expect(result.current.state).toMatchObject({ status: "ready", conversation: { composer: { mode: "dev3-ask-changes" } } });
});

it("keeps the new retry and the original transcript when a read started before the retry", async () => {
	let resolve!: (value: HarnessConversation) => void;
	const pending = new Promise<HarnessConversation>((done) => { resolve = done; });
	request.getHarnessConversation.mockReturnValue(pending);
	const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
	push({ kind: "turn-started", prompt: "", at: "" });
	push({ kind: "assistant-delta", delta: "recovered" });
	const messages = [{ id: "u", role: "user" as const, text: "original", at: "" }];
	await act(async () => resolve({
		...running, messages, runningRunId: null, runningMessage: null, interrupted: true,
		recovery: { runId: "old", reason: "interrupted", action: "retry", retries: 0 },
	}));
	push({ kind: "turn-ended", runId: "old", outcome: "error" });
	expect(result.current.state).toMatchObject({ status: "ready", conversation: { messages, interrupted: false, recovery: undefined } });
	expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "recovered" }] });
});

it("keeps the latest rows and live stream when earlier turns finish out of order", async () => {
	request.getHarnessConversation.mockResolvedValue(running);
	const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
	await waitFor(() => expect(result.current.live?.runId).toBe("run-1"));
	let finish!: (value: HarnessConversation) => void;
	const messages = [{ id: "new", role: "user" as const, text: "latest", at: "" }];
	request.getHarnessConversation.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
		.mockResolvedValueOnce({ ...running, messages });
	push({ kind: "turn-ended", runId: "earlier", outcome: "settled" });
	push({ kind: "turn-ended", runId: "previous", outcome: "settled" });
	push({ kind: "assistant-delta", delta: "still streaming" });
	await act(async () => finish(running));
	expect(result.current.state).toMatchObject({ status: "ready", conversation: { messages } });
	expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "still streaming" }] });
	expect(result.current.ended).toBeNull();
});

it("shows the message of a turn it opened onto before the session holds it", async () => {
	request.getHarnessConversation.mockResolvedValue({ ...running, runningPrompt: { text: "hello", at: "2026-12-23T20:00:00.000Z", images: 1 } });
	const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
	await waitFor(() => expect(result.current.live).toMatchObject({ runId: "run-1", prompt: "hello", images: 1, startedAt: "2026-12-23T20:00:00.000Z" }));
});

it("asks again what became of a send it saw starting", async () => {
	startAutoClock();
	const idle = { ...running, runningRunId: null, runningMessage: null };
	request.getHarnessConversation.mockReset().mockResolvedValueOnce({ ...idle, runningPrompt: { text: "hello", at: "" } }).mockResolvedValue(idle);
	const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
	await waitFor(() => expect(result.current.state).toMatchObject({ conversation: { runningPrompt: { text: "hello" } } }));
	const seenStarting = Date.now();
	await waitFor(() => expect(result.current.state).not.toHaveProperty("conversation.runningPrompt"), { timeout: 3_000 });
	expect(Date.now() - seenStarting).toBeGreaterThan(500);
	expect(request.getHarnessConversation).toHaveBeenCalledTimes(2);
});

describe("useHarnessConversation: thinking times (parity slice 6)", () => {
	it("puts a pushed thinking time on the live thinking block, and ignores one for another run", async () => {
		request.getHarnessConversation.mockResolvedValue(running);
		const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
		await waitFor(() => expect(result.current.live?.runId).toBe("run-1"));
		push({ kind: "thinking-delta", delta: "plan" });
		push({ kind: "thinking-done", durationMs: 1_200 });
		push({ kind: "thinking-done", durationMs: 50, runId: "run-0" });
		expect(result.current.live?.blocks).toEqual([{ kind: "thinking", text: "plan", durationMs: 1_200 }]);
	});
});

it("retains the automatic continuation when a handoff restart reads back an earlier idle snapshot", async () => {
	request.getHarnessConversation.mockResolvedValue({ ...running, runningRunId: null, runningMessage: null });
	const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
	await waitFor(() => expect(result.current.state.status).toBe("ready"));
	const handoff = { state: "ready", summary: "Earlier work" } as const;
	request.getHarnessConversation.mockResolvedValue({ ...running, runningRunId: null, runningMessage: null, handoff });
	push({ kind: "restarted" });
	push({ kind: "turn-started", prompt: "Continue", at: "" });
	push({ kind: "assistant-delta", delta: "Work in progress" });
	await waitFor(() => expect(result.current.state).toMatchObject({ status: "ready", conversation: { handoff } }));
	expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "Work in progress" }] });
});

describe("addSteer", () => {
	const turn = { runId: "r1", prompt: "go", blocks: [{ kind: "text" as const, text: "a" }], open: true };

	it("places a steer after the blocks streamed so far, closes the open block, and takes each steer once", () => {
		const once = addSteer(turn, { id: "s1", prompt: "left", at: "" });
		expect(once.steers).toEqual([{ id: "s1", prompt: "left", at: "", after: 1 }]);
		expect(once.open).toBe(false);
		expect(addSteer(once, { id: "s1", prompt: "left", at: "" })).toBe(once);
	});
});

describe("the stored ids of a running turn", () => {
	const block = (text: string) => ({ kind: "text" as const, text });
	const turn = { runId: "r1", prompt: "go", blocks: [block("a"), block("b"), block("c")], base: 4, ends: [1, 2], open: true, startedAt: "t1" };

	it("gives each finished message its own id and the one still written none", () => {
		const named = nameStored(nameStored(turn, "m6", 6), "m5", 5);
		expect(blockEntryIds(named)).toEqual(["m5", "m6", undefined]);
		expect(blockEntryIds(nameStored(turn, "m6", 6))).toEqual([undefined, "m6", undefined]);
	});

	it("ignores an id of a message already read back as stored, or repeated", () => {
		expect(nameStored(turn, "m4", 4)).toBe(turn);
		const named = nameStored(turn, "m5", 5);
		expect(nameStored(named, "m5", 5)).toBe(named);
	});

	it("keeps the rest in step when finished messages leave for their stored rows", () => {
		const left = rebaseLive(nameStored(nameStored(turn, "m5", 5), "m6", 6), { messages: [], runningEnded: 5 });
		expect(blockEntryIds(left)).toEqual(["m6", undefined]);
	});
});

describe("useHarnessConversation: a bounded view of a long turn", () => {
	const text = (n: number) => ({ id: `m${n}`, role: "assistant" as const, blocks: [{ kind: "text" as const, text: `reply ${n}` }], at: "t2" });
	const tail = { from: () => "m0" };

	it("asks only for the newest messages, from the one its window starts at", async () => {
		request.getHarnessConversation.mockReset().mockResolvedValue(running);
		renderHook(() => useHarnessConversation(ids.projectId, ids.taskId, tail));
		await waitFor(() => expect(request.getHarnessConversation).toHaveBeenCalledWith({ ...ids, limit: 50, from: "m0" }));
	});

	it("swaps finished messages for their stored rows once, and keeps what streams meanwhile", async () => {
		request.getHarnessConversation.mockReset().mockResolvedValueOnce({ ...running, runningRunId: null, runningMessage: null });
		const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId, tail));
		await waitFor(() => expect(result.current.state.status).toBe("ready"));
		let answer!: (value: HarnessConversation) => void;
		request.getHarnessConversation.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		push({ kind: "turn-started", prompt: "go", at: "2026-12-22T10:00:00.000Z" });
		for (let n = 0; n < REBASE_AFTER_MESSAGES; n++) {
			push({ kind: "assistant-delta", delta: `reply ${n}` });
			push({ kind: "assistant-done" });
		}
		expect(request.getHarnessConversation).toHaveBeenCalledTimes(2);
		// Finished after the host answered, before the answer got here.
		push({ kind: "assistant-delta", delta: "later" });
		push({ kind: "assistant-done" });
		push({ kind: "assistant-delta", delta: "still wri" });
		const messages = [{ id: "u", role: "user" as const, text: "go", at: "2026-12-22T10:00:00.000Z" }, ...Array.from({ length: REBASE_AFTER_MESSAGES }, (_, n) => text(n))];
		await act(async () => answer({ ...running, messages, runningMessage: [], runningEnded: REBASE_AFTER_MESSAGES }));
		push({ kind: "assistant-delta", delta: "ting" });
		expect(result.current.live).toMatchObject({ prompt: "", base: REBASE_AFTER_MESSAGES, blocks: [{ kind: "text", text: "later" }, { kind: "text", text: "still writing" }] });
	});

	it("keeps the streamed turn whole while the host has stored none of it", async () => {
		request.getHarnessConversation.mockReset().mockResolvedValue({ ...running, runningEnded: 0 });
		const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId, tail));
		await waitFor(() => expect(result.current.live?.runId).toBe("run-1"));
		push({ kind: "assistant-delta", delta: "first" });
		await act(async () => result.current.reload());
		expect(result.current.live?.blocks).toEqual([{ kind: "text", text: "first" }]);
	});
});

describe("useHarnessConversation: a run dev3 resumes after an app restart", () => {
	const at = "2026-12-22T10:00:00.000Z";
	const idle: HarnessConversation = { ...running, runningRunId: null, runningMessage: null, runStarts: { "run-0": "2026-12-22T09:00:00.000Z", "run-1": at } };
	const gap: HarnessConversation = { ...idle, resumingRunId: "run-1" };
	const view = async (first: HarnessConversation) => {
		request.getHarnessConversation.mockReset().mockResolvedValueOnce(first);
		const hook = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId, { from: () => undefined }));
		await waitFor(() => expect(hook.result.current.state.status).toBe("ready"));
		return hook;
	};
	const status = (state: string) => act(() => void window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state } })));

	it("follows the run to its end when the chat was opened before the resume", async () => {
		const { result } = await view(gap);
		push({ kind: "turn-started", prompt: "", at: "2026-12-22T10:01:00.000Z" });
		push({ kind: "assistant-delta", delta: "back at work" });
		expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "back at work" }] });
		request.getHarnessConversation.mockResolvedValue(idle);
		push({ kind: "turn-ended", outcome: "settled" });
		await waitFor(() => expect(result.current.live).toBeNull());
		expect(result.current.ended).toMatchObject({ runId: "run-1", outcome: "settled" });
	});

	it("keeps the resumed run when the read that began before it answers late", async () => {
		let answer!: (value: HarnessConversation) => void;
		request.getHarnessConversation.mockReset().mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
		push({ kind: "turn-started", prompt: "", at: "2026-12-22T10:01:00.000Z" });
		await act(async () => answer(gap));
		push({ kind: "assistant-delta", delta: "on" });
		expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "on" }] });
	});

	it("still ignores every late event of a run that ended", async () => {
		const { result } = await view(gap);
		push({ kind: "turn-started", runId: "run-0", prompt: "late", at: "2026-12-22T09:00:00.000Z" });
		push({ kind: "assistant-delta", runId: "run-0", delta: "late" });
		expect(result.current.live).toBeNull();
		expect(request.getHarnessConversation).toHaveBeenCalledTimes(1);
	});

	it("reads the conversation once when a run it never saw start is at work", async () => {
		const { result } = await view(gap);
		let answer!: (value: HarnessConversation) => void;
		request.getHarnessConversation.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		push({ kind: "assistant-delta", delta: "missed the start" });
		push({ kind: "assistant-delta", delta: " and more" });
		expect(request.getHarnessConversation).toHaveBeenCalledTimes(2);
		await act(async () => answer({ ...idle, runningRunId: "run-1", runningMessage: [{ kind: "text", text: "missed the start and more" }] }));
		push({ kind: "assistant-delta", delta: "." });
		expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "missed the start and more." }] });
	});

	it("believes the host's running run over what it had taken for ended", async () => {
		const { result } = await view(idle);
		request.getHarnessConversation.mockResolvedValueOnce({ ...idle, runningRunId: "run-1", runningMessage: [] });
		await act(async () => result.current.reload());
		push({ kind: "assistant-delta", delta: "still here" });
		expect(result.current.live).toMatchObject({ runId: "run-1", blocks: [{ kind: "text", text: "still here" }] });
	});

	it("reads everything again once the connection is back, a turn that ended meanwhile included", async () => {
		startAutoClock();
		const { result } = await view({ ...idle, runningRunId: "run-1", runningMessage: [{ kind: "text", text: "old" }] });
		request.getHarnessConversation.mockResolvedValueOnce({ ...idle, runningRunId: "run-1", runningMessage: [{ kind: "text", text: "new" }] });
		status("reconnecting");
		status("connected");
		await waitFor(() => expect(result.current.live?.blocks).toEqual([{ kind: "text", text: "new" }]));
		request.getHarnessConversation.mockResolvedValueOnce(idle);
		status("reconnecting");
		status("connected");
		await waitFor(() => expect(result.current.live).toBeNull());
	});
});

describe("useHarnessConversation: token limits", () => {
	const SHARED = { target: 100_000, cleanup: 200_000, compact: 300_000, ceiling: 500_000 };
	const OWN = { target: 50_000, cleanup: 90_000, compact: 120_000, ceiling: 200_000 };
	const none = { shared: null, chat: null };
	const pushLimits = (taskId: string, budgets: HarnessContextBudgets) => act(() => void window.dispatchEvent(new CustomEvent(CONTEXT_BUDGET_EVENT, { detail: { taskId, budgets } })));
	const withLimits = (contextBudgets: HarnessContextBudgets): HarnessConversation => ({ ...running, composer: { ...running.composer, contextBudgets } });
	const open = async (budgets: HarnessContextBudgets) => {
		request.getHarnessConversation.mockResolvedValue(withLimits(budgets));
		const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
		await waitFor(() => expect(result.current.state.status).toBe("ready"));
		return result;
	};
	const limitsOf = (result: Awaited<ReturnType<typeof open>>) => (result.current.state.status === "ready" ? result.current.state.conversation.composer.contextBudgets : null);

	it("takes another chat's change to the shared limits, never that chat's own", async () => {
		const result = await open(none);
		pushLimits("t2", { shared: SHARED, chat: OWN });
		expect(limitsOf(result)).toEqual({ shared: SHARED, chat: null });
	});

	it("keeps this chat's own limits when the shared ones change", async () => {
		const result = await open({ shared: null, chat: OWN });
		pushLimits("t2", { shared: SHARED, chat: null });
		expect(limitsOf(result)).toEqual({ shared: SHARED, chat: OWN });
	});

	it("keeps a change pushed while the transcript was being read", async () => {
		let resolve!: (value: HarnessConversation) => void;
		request.getHarnessConversation.mockReturnValueOnce(new Promise<HarnessConversation>((done) => { resolve = done; }));
		const { result } = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId));
		pushLimits(ids.taskId, { shared: SHARED, chat: OWN });
		await act(async () => resolve(withLimits(none)));
		expect(limitsOf(result)).toEqual({ shared: SHARED, chat: OWN });
	});

	it("shows what it saved at once", async () => {
		const result = await open(none);
		request.setHarnessContextBudget.mockResolvedValue({ composer: withLimits({ shared: SHARED, chat: null }).composer, changed: false });
		await act(async () => void (await result.current.setContextBudget(none, { shared: SHARED, chat: null })));
		expect(request.setHarnessContextBudget).toHaveBeenCalledWith({ ...ids, expected: none, next: { shared: SHARED, chat: null } });
		expect(limitsOf(result)).toEqual({ shared: SHARED, chat: null });
	});

	it("does not go back to older limits when a model change answers late", async () => {
		const result = await open(none);
		let answer!: (value: HarnessConversation["composer"]) => void;
		request.setHarnessModel.mockReturnValue(new Promise((done) => { answer = done; }));
		let saving!: Promise<void>;
		act(() => void (saving = result.current.setModel(null)));
		pushLimits(ids.taskId, { shared: SHARED, chat: null });
		await act(async () => { answer(withLimits(none).composer); await saving; });
		expect(limitsOf(result)).toEqual({ shared: SHARED, chat: null });
	});
});

it("moves every view of the chat to a newly picked model, and no other chat", async () => {
	request.getHarnessConversation.mockResolvedValue(running);
	const composer = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId)).result;
	const panel = renderHook(() => useHarnessConversation(ids.projectId, ids.taskId)).result;
	const other = renderHook(() => useHarnessConversation(ids.projectId, "t2")).result;
	await waitFor(() => expect([composer, panel, other].map((view) => view.current.state.status)).toEqual(["ready", "ready", "ready"]));
	const choice = { accountId: "a", model: { provider: "openai", id: "sol" }, thinkingLevel: null };
	request.setHarnessModel.mockResolvedValue({ account: null, choice });
	await act(async () => composer.current.setModel(choice.model));
	expect(composer.current.state).toMatchObject({ conversation: { composer: { choice } } });
	expect(panel.current.state).toMatchObject({ conversation: { composer: { choice } } });
	expect(other.current.state).toMatchObject({ conversation: { composer: { choice: null } } });
});
