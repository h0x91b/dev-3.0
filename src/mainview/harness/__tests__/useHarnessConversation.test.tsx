import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import { HARNESS_EVENT, REBASE_AFTER_MESSAGES, addSteer, useHarnessConversation } from "../useHarnessConversation";

const request = vi.hoisted(() => ({ getHarnessConversation: vi.fn() }));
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
