import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

const push = vi.fn();
vi.mock("../rpc-handlers/shared-pure", () => ({
	getPushMessage: () => push,
}));

import { createAgentRequest, resolveAgentRequest, holdAgentRequestAutoApprove, getAgentRequestState, voidAgentRequestsForTask, recordHeldAgentRequests, isAgentRequestHeld, _resetAgentRequestsForTests } from "../agent-requests";

beforeEach(() => {
	_resetAgentRequestsForTests();
	push.mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("resolveAgentRequest", () => {
	it("resolves the decision promise with the answer, launch choice included", async () => {
		const approved = createAgentRequest("complete", "task-1", "proj-1");
		const declined = createAgentRequest("complete", "task-2", "proj-1");
		const picked = createAgentRequest("launch", "task-1", "proj-1");
		const launch = { variants: [{ agentId: "builtin-claude", configId: "claude-auto", accountId: null }] };

		expect(resolveAgentRequest(approved.requestId, { approved: true })).toBe(true);
		expect(resolveAgentRequest(declined.requestId, { approved: false })).toBe(true);
		resolveAgentRequest(picked.requestId, { approved: true, launch });
		await expect(approved.decision).resolves.toEqual({ approved: true });
		await expect(declined.decision).resolves.toEqual({ approved: false });
		await expect(picked.decision).resolves.toEqual({ approved: true, launch });
	});
});

describe("auto-approval", () => {
	it("approves itself once the deadline passes", async () => {
		vi.useFakeTimers();
		const { requestId, decision, autoApproveAt } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 5 * 60_000,
		});

		expect(autoApproveAt).toBe(Date.now() + 5 * 60_000);
		vi.advanceTimersByTime(5 * 60_000);

		await expect(decision).resolves.toEqual({ approved: true, launch: undefined });
		// Every other client's copy of the dialog has to close with it.
		expect(push).toHaveBeenCalledWith("agentRequestResolved", expect.objectContaining({ requestId }));
	});

	it("never fires after the user answered", async () => {
		vi.useFakeTimers();
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});

		resolveAgentRequest(requestId, { approved: false });
		vi.advanceTimersByTime(10 * 60_000);

		await expect(decision).resolves.toEqual({ approved: false });
		expect(push).toHaveBeenCalledTimes(1);
	});

	it("stays open forever when auto-approval is off", async () => {
		vi.useFakeTimers();
		const { decision, autoApproveAt } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 0,
		});
		let settled = false;
		void decision.then(() => { settled = true; });

		expect(autoApproveAt).toBeNull();
		vi.advanceTimersByTime(60 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
	});

	it("does not let a retrying agent postpone its own deadline", () => {
		vi.useFakeTimers();
		const first = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 5 * 60_000 });
		vi.advanceTimersByTime(4 * 60_000);
		const retry = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 5 * 60_000 });

		expect(retry.autoApproveAt).toBe(first.autoApproveAt);
	});
});

// A page holds a dialog off screen while its user types (or behind another
// dialog). Its deadline must not run out on a request nobody has seen yet.
describe("a request a client holds off screen", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	/** Renew the hold the way a page's heartbeat does, every 2 s, for `ms`. */
	function holdFor(clientId: string, ids: string[], ms: number) {
		for (let t = 0; t < ms; t += 2_000) {
			recordHeldAgentRequests(clientId, ids);
			vi.advanceTimersByTime(2_000);
		}
	}

	it("does not approve itself at its deadline while held, however long the user stays busy", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		let settled = false;
		void decision.then(() => { settled = true; });

		holdFor("win-a", [requestId], 10 * 60_000);
		await Promise.resolve();
		expect(settled).toBe(false);
	});

	it("ignores malformed holds from an untrusted page", () => {
		recordHeldAgentRequests("win-a", "req-1");
		recordHeldAgentRequests(42, ["req-1"]);
		recordHeldAgentRequests("win-b", [7, null, "x".repeat(65)]);
		expect(isAgentRequestHeld("req-1")).toBe(false);
	});
});

// The countdown exists for an absent user. Once somebody touches the dialog, a
// launch that fires on its own happens behind the back of the person reading it.
describe("a user taking the dialog over", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	it("never auto-approves again, however long the dialog stays open, and tells the other windows to stop", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});
		let settled = false;
		void decision.then(() => { settled = true; });

		expect(holdAgentRequestAutoApprove(requestId)).toBe(true);
		expect(push).toHaveBeenCalledWith("agentLaunchAutoApproveHeld", { requestId });
		vi.advanceTimersByTime(24 * 60 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
	});
});

describe("voidAgentRequestsForTask", () => {
	it("voids every kind pending for the task — completion and cancellation included — and closes their dialogs", async () => {
		voidAgentRequestsForTask("task-1");
		expect(push, "no-op with nothing pending").not.toHaveBeenCalled();

		const kinds = ["complete", "cancel", "reset", "launch"] as const;
		const requests = kinds.map((kind) => createAgentRequest(kind, "task-1", "proj-1"));
		const other = createAgentRequest("complete", "task-2", "proj-1");

		voidAgentRequestsForTask("task-1");

		for (const { decision } of requests) expect(await decision).toEqual({ approved: false, stale: true });
		const closed = push.mock.calls.filter(([event]) => event === "agentRequestResolved").map(([, p]) => p.requestId);
		expect(closed.sort()).toEqual(requests.map((r) => r.requestId).sort());
		expect(getAgentRequestState("complete", "task-2")).toEqual({ state: "pending", requestId: other.requestId });
	});
});
