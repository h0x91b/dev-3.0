import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import { HARNESS_EVENT, addSteer, useHarnessConversation } from "../useHarnessConversation";

const request = vi.hoisted(() => ({ getHarnessConversation: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const ids = { projectId: "p1", taskId: "t1" };
const running: HarnessConversation = {
	messages: [],
	truncated: false,
	runningRunId: "run-1",
	runningMessage: [],
	runStarts: {},
	runStats: {},
	interrupted: false,
	newerVersion: false,
	queued: 0,
	queue: { items: [], together: true, held: false, waitsFor: null },
	question: null,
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
