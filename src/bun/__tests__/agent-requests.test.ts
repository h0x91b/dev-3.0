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

const renderer = vi.hoisted(() => ({ connected: false }));
vi.mock("../renderer-watchdog", () => ({ hasRendererClient: () => renderer.connected }));

import {
	createAgentRequest,
	listPendingAgentRequests,
	resolveAgentRequest,
	setAgentRequestLaunchChoice,
	setAgentRequestLaunchDraft,
	setAgentLaunchDialog,
	pendingAgentLaunchDialogs,
	pendingLaunchTarget,
	markAgentRequestShown,
	holdAgentRequestAutoApprove,
	getAgentRequestState,
	joinAgentRequest,
	AGENT_REQUEST_OUTCOME_TTL_MS,
	voidAgentRequestsForTask,
	recordHeldAgentRequests,
	forgetHeldAgentRequests,
	isAgentRequestHeld,
	AGENT_REQUEST_HOLD_LEASE_MS,
	AGENT_REQUEST_ABANDON_GRACE_MS,
	AGENT_REQUEST_HOLD_RECHECK_MS,
	runAsCliCall,
	_resetAgentRequestsForTests,
} from "../agent-requests";
import type { AgentLaunchRequest, TaskDialogSubject } from "../../shared/types";

const SUBJECT: TaskDialogSubject = {
	seqLabel: "42",
	projectName: "Test Project",
	priority: "P3",
	labels: [],
	overview: null,
};

beforeEach(() => {
	_resetAgentRequestsForTests();
	push.mockClear();
	renderer.connected = false;
});

afterEach(() => {
	vi.useRealTimers();
});

describe("createAgentRequest", () => {
	it("joins the pending request for the same task and kind, and starts a fresh one per kind, task or after resolution", () => {
		const first = createAgentRequest("complete", "task-1", "proj-1");
		const joined = createAgentRequest("complete", "task-1", "proj-1");
		expect(joined.requestId, "same task + kind joins").toBe(first.requestId);
		expect(joined.decision).toBe(first.decision);
		expect(createAgentRequest("complete", "task-2", "proj-1").requestId, "other task").not.toBe(first.requestId);
		expect(createAgentRequest("launch", "task-1", "proj-1").requestId, "other kind").not.toBe(first.requestId);

		resolveAgentRequest(first.requestId, { approved: false });
		expect(createAgentRequest("complete", "task-1", "proj-1").requestId, "after resolution").not.toBe(first.requestId);
	});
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

	it("broadcasts agentRequestResolved so other clients close their copy of the dialog", () => {
		const { requestId } = createAgentRequest("launch", "task-1", "proj-1");

		resolveAgentRequest(requestId, { approved: true, launch: { variants: [{ agentId: null, configId: null }] } });

		expect(push).toHaveBeenCalledWith("agentRequestResolved", {
			requestId,
			kind: "launch",
			taskId: "task-1",
			projectId: "proj-1",
		});
	});

	it("returns false and broadcasts nothing for an unknown or already-resolved request", () => {
		const { requestId } = createAgentRequest("complete", "task-1", "proj-1");
		expect(resolveAgentRequest(requestId, { approved: false })).toBe(true);
		push.mockClear();

		expect(resolveAgentRequest(requestId, { approved: false }), "twice").toBe(false);
		expect(resolveAgentRequest("nope", { approved: false }), "unknown").toBe(false);
		expect(push).not.toHaveBeenCalled();
	});

	it("resolves every joined waiter with the same decision", async () => {
		const first = createAgentRequest("complete", "task-1", "proj-1");
		const second = createAgentRequest("complete", "task-1", "proj-1");

		resolveAgentRequest(first.requestId, { approved: true });
		await expect(first.decision).resolves.toEqual({ approved: true });
		await expect(second.decision).resolves.toEqual({ approved: true });
	});
});

describe("auto-approval", () => {
	it("approves itself once the deadline passes", async () => {
		vi.useFakeTimers();
		const { requestId, decision, autoApproveAt } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 5 * 60_000,
		});

		expect(autoApproveAt).toBe(Date.now() + 5 * 60_000);
		markAgentRequestShown(requestId);
		vi.advanceTimersByTime(5 * 60_000);

		await expect(decision).resolves.toEqual({ approved: true, launch: undefined });
		// Every other client's copy of the dialog has to close with it.
		expect(push).toHaveBeenCalledWith("agentRequestResolved", expect.objectContaining({ requestId }));
	});

	it("launches with the pick the dialog last reported, and ignores a pick for an unknown request", async () => {
		vi.useFakeTimers();
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});
		const launch = { variants: [{ agentId: "builtin-codex", configId: "codex-default", accountId: null }] };

		expect(setAgentRequestLaunchChoice(requestId, launch)).toBe(true);
		expect(setAgentRequestLaunchChoice("nope", { variants: [{ agentId: null, configId: null }] })).toBe(false);
		markAgentRequestShown(requestId);
		vi.advanceTimersByTime(60_000);

		await expect(decision).resolves.toEqual({ approved: true, launch });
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

// A dialog lives only as a promise inside a renderer, and the push that draws it
// fires once. Without this list, a renderer that reloads before answering leaves
// the request alive and unanswerable for the rest of the app session, because a
// retrying agent joins the same entry instead of triggering a second push.
describe("a launch dialog drawn again", () => {
	const variant = (accountId: string) => ({ agentId: "builtin-dev3", configId: "dev3-ask-changes|model=anthropic/opus", accountId });
	const open = (taskId: string) => {
		const { requestId } = createAgentRequest("launch", taskId, "proj-1", { autoApproveAfterMs: 60_000 });
		setAgentRequestLaunchChoice(requestId, { variants: [variant("suggested")] });
		setAgentLaunchDialog({ requestId, taskId, projectId: "proj-1", taskTitle: taskId } as AgentLaunchRequest);
		return requestId;
	};
	const drawn = (requestId: string) => pendingAgentLaunchDialogs().find((dialog) => dialog.requestId === requestId);

	it("starts from what the user composed, each request with its own, and never from the asker's suggestion", () => {
		const [first, second] = [open("task-1"), open("task-2")];
		expect(drawn(first)).not.toHaveProperty("draft");
		setAgentRequestLaunchDraft(first, { variants: [variant("auto"), variant("work")], priority: "P1" });
		expect(drawn(first)?.draft).toEqual({ variants: [variant("auto"), variant("work")], priority: "P1" });
		expect(drawn(second)).not.toHaveProperty("draft");
	});

	it("is gone with its answer, and a late report from another window brings nothing back", () => {
		const requestId = open("task-1");
		expect(pendingLaunchTarget(requestId)).toEqual({ taskId: "task-1", projectId: "proj-1" });
		resolveAgentRequest(requestId, { approved: false });
		setAgentRequestLaunchDraft(requestId, { variants: [variant("auto")] });
		expect(drawn(requestId)).toBeUndefined();
		expect(pendingLaunchTarget(requestId)).toBeNull();
	});
});

describe("listPendingAgentRequests", () => {
	it("returns a pending request so a renderer that connects later can redraw it, until it is answered", () => {
		const { requestId } = createAgentRequest("complete", "task-1", "proj-1", {
			dialog: { taskTitle: "Ship the thing", subject: SUBJECT },
		});

		expect(listPendingAgentRequests("complete")).toEqual([
			{ requestId, taskId: "task-1", projectId: "proj-1", dialog: { taskTitle: "Ship the thing", subject: SUBJECT } },
		]);
		resolveAgentRequest(requestId, { approved: false });
		expect(listPendingAgentRequests("complete")).toEqual([]);
	});

	it("keeps a joined retry to ONE entry, does not mix kinds, and omits a request with no dialog to draw", () => {
		const first = createAgentRequest("complete", "task-1", "proj-1", {
			dialog: { taskTitle: "Ship the thing", subject: SUBJECT },
		});
		createAgentRequest("complete", "task-1", "proj-1", { dialog: { taskTitle: "Ship the thing", subject: SUBJECT } });
		createAgentRequest("launch", "task-2", "proj-1", { dialog: { taskTitle: "B", subject: SUBJECT } });
		createAgentRequest("complete", "task-3", "proj-1");

		expect(listPendingAgentRequests("complete").map((r) => r.requestId)).toEqual([first.requestId]);
		expect(listPendingAgentRequests("launch").map((r) => r.taskId)).toEqual(["task-2"]);
	});
});

describe("the countdown measures time the user was actually given", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	it("restarts the timer when a queued dialog finally reaches the screen", async () => {
		// Dialogs queue rather than stack. This one waits behind another for most
		// of its delay, and would otherwise approve itself the moment it appeared.
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 5 * 60_000,
		});
		let settled = false;
		void decision.then(() => { settled = true; });

		vi.advanceTimersByTime(4 * 60_000 + 59_000);
		markAgentRequestShown(requestId);

		// The original deadline passes with the dialog freshly on screen.
		vi.advanceTimersByTime(2_000);
		await Promise.resolve();
		expect(settled).toBe(false);

		vi.advanceTimersByTime(5 * 60_000);
		await Promise.resolve();
		expect(settled).toBe(true);
	});

	it("hands back the deadline it will actually fire on, so the countdown agrees", () => {
		const { requestId, autoApproveAt } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});
		vi.advanceTimersByTime(30_000);
		const shown = markAgentRequestShown(requestId);
		expect(shown).toBeGreaterThan(autoApproveAt!);
		expect(shown! - Date.now()).toBe(60_000);
	});

	it("only restarts once, so a reloading window cannot postpone a launch forever", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});
		let settled = false;
		void decision.then(() => { settled = true; });

		markAgentRequestShown(requestId);
		for (let i = 0; i < 5; i += 1) {
			vi.advanceTimersByTime(10_000);
			markAgentRequestShown(requestId);
		}
		vi.advanceTimersByTime(11_000);
		await Promise.resolve();
		expect(settled).toBe(true);
	});

	it("invents no countdown for a request without a timer", () => {
		const { requestId } = createAgentRequest("launch", "task-2", "proj-1");
		expect(markAgentRequestShown(requestId)).toBeNull();
	});
});

// A launch the user never saw must not run, whatever the clocks say.
describe("a launch no client has drawn", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		renderer.connected = true;
	});

	it("is approved at its deadline when no client is connected to show it", async () => {
		renderer.connected = false;
		const { decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		vi.advanceTimersByTime(60_000);
		await expect(decision).resolves.toEqual({ approved: true, launch: undefined });
	});

	it("is approved within the recheck interval once the last client disconnects, even past its deadline", async () => {
		const { decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		let settled = false;
		void decision.then(() => { settled = true; });
		vi.advanceTimersByTime(5 * 60_000);
		await Promise.resolve();
		expect(settled).toBe(false);

		renderer.connected = false;
		vi.advanceTimersByTime(AGENT_REQUEST_HOLD_RECHECK_MS);
		await expect(decision).resolves.toEqual({ approved: true, launch: undefined });
	});

	it("is withdrawn, never approved, when its last caller left before the last client disconnected", async () => {
		const caller = new AbortController();
		const { decision } = await runAsCliCall(caller.signal, async () =>
			createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 }));
		vi.advanceTimersByTime(5 * 60_000);
		caller.abort();
		renderer.connected = false;
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS);
		await expect(decision).resolves.toEqual({ approved: false, stale: true });
	});

	it("is not approved when its deadline passes, and counts the full delay from the moment it is shown", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		let settled = false;
		void decision.then(() => { settled = true; });

		vi.advanceTimersByTime(10 * 60_000);
		await Promise.resolve();
		expect(settled).toBe(false);

		expect(markAgentRequestShown(requestId)! - Date.now()).toBe(60_000);
		vi.advanceTimersByTime(59_000);
		await Promise.resolve();
		expect(settled).toBe(false);
		vi.advanceTimersByTime(2_000);
		await expect(decision).resolves.toEqual({ approved: true, launch: undefined });
	});

	it("is not approved after the page that held it lets go, until it is shown", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		let settled = false;
		void decision.then(() => { settled = true; });

		for (let t = 0; t < 2 * 60_000; t += 2_000) {
			recordHeldAgentRequests("win-a", [requestId]);
			vi.advanceTimersByTime(2_000);
		}
		forgetHeldAgentRequests("win-a");
		vi.advanceTimersByTime(5 * 60_000);
		await Promise.resolve();
		expect(settled).toBe(false);
	});

	it("waits for its own display while the launch queued ahead of it is shown and auto-approved", async () => {
		const first = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		const second = createAgentRequest("launch", "task-2", "proj-1", { autoApproveAfterMs: 60_000 });
		let secondSettled = false;
		void second.decision.then(() => { secondSettled = true; });

		markAgentRequestShown(first.requestId);
		vi.advanceTimersByTime(61_000);
		await expect(first.decision).resolves.toEqual({ approved: true, launch: undefined });
		vi.advanceTimersByTime(10 * 60_000);
		await Promise.resolve();
		expect(secondSettled).toBe(false);

		markAgentRequestShown(second.requestId);
		vi.advanceTimersByTime(61_000);
		await expect(second.decision).resolves.toEqual({ approved: true, launch: undefined });
	});
});

// The CLI that asked is the only reason a request still exists: once nobody waits for the
// answer, the dialog goes away and no agent is started.
describe("a launch every waiting CLI has given up on", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	const asCaller = (controller: AbortController) => runAsCliCall(controller.signal, async () =>
		createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 }));

	it("is withdrawn when its only caller disconnects: removed, pushed to the clients, declined as stale", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await asCaller(caller);
		caller.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS);

		await expect(decision).resolves.toEqual({ approved: false, stale: true });
		expect(push).toHaveBeenCalledWith("agentRequestResolved", expect.objectContaining({ requestId, kind: "launch", taskId: "task-1" }));
		expect(getAgentRequestState("launch", "task-1")).toMatchObject({ state: "answered", approved: false, stale: true });
		expect(pendingLaunchTarget(requestId)).toBeNull();
	});

	it("stays while a joined second caller still waits, and goes once that one leaves too", async () => {
		const first = new AbortController();
		const second = new AbortController();
		const { requestId, decision } = await asCaller(first);
		await asCaller(second);
		let settled = false;
		void decision.then(() => { settled = true; });

		first.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();

		second.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS);
		await expect(decision).resolves.toEqual({ approved: false, stale: true });
	});

	it("is kept when a retry joins within the grace period after the socket dropped", async () => {
		const first = new AbortController();
		const { requestId, decision } = await asCaller(first);
		let settled = false;
		void decision.then(() => { settled = true; });

		first.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS - 1_000);
		const retry = new AbortController();
		await asCaller(retry);
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
	});

	it("keeps a dialog that was shown but not touched when the last caller disconnects, with nothing pushed", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await asCaller(caller);
		let settled = false;
		void decision.then(() => { settled = true; });
		markAgentRequestShown(requestId);
		caller.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
		await Promise.resolve();

		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
		expect(push).not.toHaveBeenCalledWith("agentRequestResolved", expect.anything());
	});

	it("stops the countdown of a shown, untouched dialog once its last caller has left, and keeps the dialog for an explicit answer", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await asCaller(caller);
		let settled = false;
		void decision.then(() => { settled = true; });
		markAgentRequestShown(requestId);
		vi.advanceTimersByTime(5_000);
		caller.abort();
		vi.advanceTimersByTime(5 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
		expect(push).toHaveBeenCalledWith("agentLaunchAutoApproveHeld", { requestId });
		expect(push).not.toHaveBeenCalledWith("agentRequestResolved", expect.anything());
		expect(resolveAgentRequest(requestId, { approved: true })).toBe(true);
	});

	it("stops the countdown, and does not withdraw, a dialog shown during the grace period", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await asCaller(caller);
		let settled = false;
		void decision.then(() => { settled = true; });
		caller.abort();
		vi.advanceTimersByTime(5_000);
		markAgentRequestShown(requestId);
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS);
		vi.advanceTimersByTime(5 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
		expect(push).toHaveBeenCalledWith("agentLaunchAutoApproveHeld", { requestId });
	});

	it("lets a retry join a dialog whose countdown was stopped and keeps waiting for an explicit answer", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await asCaller(caller);
		let settled = false;
		void decision.then(() => { settled = true; });
		markAgentRequestShown(requestId);
		caller.abort();

		const retry = await asCaller(new AbortController());
		expect(retry.requestId).toBe(requestId);
		expect(retry.autoApproveAt).toBeNull();
		vi.advanceTimersByTime(5 * 60_000);
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
	});

	it("never approves a shown dialog whose last caller left just before its deadline", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await asCaller(caller);
		let settled = false;
		void decision.then(() => { settled = true; });
		markAgentRequestShown(requestId);
		vi.advanceTimersByTime(55_000);
		caller.abort();
		vi.advanceTimersByTime(10 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
	});

	it("does not let a short countdown fire on a dialog shown after its last caller left unseen", async () => {
		const caller = new AbortController();
		const { requestId, decision } = await runAsCliCall(caller.signal, async () =>
			createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 5_000 }));
		let settled = false;
		void decision.then(() => { settled = true; });
		caller.abort();
		vi.advanceTimersByTime(1_000);
		expect(markAgentRequestShown(requestId)).toBeNull();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
		await Promise.resolve();

		expect(settled).toBe(false);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
		expect(push).toHaveBeenCalledWith("agentLaunchAutoApproveHeld", { requestId });
	});

	it("keeps a visible dialog when auto-approval is off, though its last caller left", async () => {
		const caller = new AbortController();
		const { requestId } = await runAsCliCall(caller.signal, async () => createAgentRequest("launch", "task-1", "proj-1"));
		expect(markAgentRequestShown(requestId)).toBeNull();
		caller.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);

		expect(pendingLaunchTarget(requestId)).not.toBeNull();
		expect(push).not.toHaveBeenCalledWith("agentRequestResolved", expect.anything());
	});

	it("keeps a dialog the user touched when the last caller disconnects, with nothing pushed", async () => {
		const caller = new AbortController();
		const { requestId } = await asCaller(caller);
		markAgentRequestShown(requestId);
		holdAgentRequestAutoApprove(requestId);
		caller.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);

		expect(pendingLaunchTarget(requestId)).not.toBeNull();
		expect(push).not.toHaveBeenCalledWith("agentRequestResolved", expect.anything());
	});

	it("keeps a request that reached the screen during the grace period after its caller left", () => {
		const caller = new AbortController();
		return asCaller(caller).then(({ requestId }) => {
			caller.abort();
			vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS - 1_000);
			markAgentRequestShown(requestId);
			vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS);
			expect(pendingLaunchTarget(requestId)).not.toBeNull();
		});
	});

	it("never withdraws a request an in-process caller waits on", async () => {
		const caller = new AbortController();
		const { requestId } = await asCaller(caller);
		createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		caller.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
	});

	it("keeps a request an in-process caller joins during the grace period after the last CLI left", async () => {
		const caller = new AbortController();
		const { requestId } = await asCaller(caller);
		caller.abort();
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS / 2);
		createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		vi.advanceTimersByTime(AGENT_REQUEST_ABANDON_GRACE_MS * 3);
		expect(pendingLaunchTarget(requestId)).not.toBeNull();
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

	it("gives the full delay once the held dialog finally reaches the screen", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		let settled = false;
		void decision.then(() => { settled = true; });

		holdFor("win-a", [requestId], 3 * 60_000);
		recordHeldAgentRequests("win-a", []);
		expect(markAgentRequestShown(requestId)! - Date.now()).toBe(60_000);

		vi.advanceTimersByTime(59_000);
		await Promise.resolve();
		expect(settled).toBe(false);
		vi.advanceTimersByTime(2_000);
		await Promise.resolve();
		expect(settled).toBe(true);
	});

	it("re-arms in full when a dialog another client already showed reaches a client that held it", () => {
		// A forgotten remote tab drew it first; the desktop window where the user types held it.
		const { requestId } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		markAgentRequestShown(requestId);
		holdFor("win-a", [requestId], 50_000);
		recordHeldAgentRequests("win-a", []);
		expect(markAgentRequestShown(requestId)! - Date.now()).toBe(60_000);
	});

	it("approves as before once the holding page is gone — a closed window cannot stall the agent", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		markAgentRequestShown(requestId);
		let settled = false;
		void decision.then(() => { settled = true; });

		holdFor("win-a", [requestId], 2 * 60_000);
		forgetHeldAgentRequests("win-a");
		vi.advanceTimersByTime(2_000);
		await Promise.resolve();
		expect(settled).toBe(true);
	});

	it("lets a hold lapse when its page stops beating (frozen, offline)", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		markAgentRequestShown(requestId);
		let settled = false;
		void decision.then(() => { settled = true; });

		recordHeldAgentRequests("win-a", [requestId]);
		expect(isAgentRequestHeld(requestId)).toBe(true);
		vi.advanceTimersByTime(AGENT_REQUEST_HOLD_LEASE_MS + 2_000);
		expect(isAgentRequestHeld(requestId)).toBe(false);
		vi.advanceTimersByTime(60_000);
		await Promise.resolve();
		expect(settled).toBe(true);
	});

	it("gives a held request one lease to renew when its check ran late after a sleep", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		markAgentRequestShown(requestId);
		let settled = false;
		void decision.then(() => { settled = true; });
		holdFor("win-a", [requestId], 30_000);

		// The lid closes: the wall clock jumps, no timer and no heartbeat runs meanwhile.
		vi.setSystemTime(Date.now() + 30 * 60_000);
		vi.advanceTimersByTime(30_000);
		await Promise.resolve();
		expect(settled).toBe(false);

		// The page beats again after the wake: the hold stands.
		holdFor("win-a", [requestId], 30_000);
		await Promise.resolve();
		expect(settled).toBe(false);

		// Only one grace: a page that never comes back no longer stalls the agent.
		forgetHeldAgentRequests("win-a");
		vi.setSystemTime(Date.now() + 30 * 60_000);
		vi.advanceTimersByTime(2_000);
		await Promise.resolve();
		expect(settled).toBe(true);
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

	it("cannot be re-armed by a dialog reporting itself on screen", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});
		let settled = false;
		void decision.then(() => { settled = true; });

		holdAgentRequestAutoApprove(requestId);
		// A second window drawing the same dialog, or the first one reloading.
		expect(markAgentRequestShown(requestId)).toBeNull();
		vi.advanceTimersByTime(10 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
	});

	it("cannot be re-armed by the agent retrying its request", async () => {
		const { requestId, decision } = createAgentRequest("launch", "task-1", "proj-1", {
			autoApproveAfterMs: 60_000,
		});
		let settled = false;
		void decision.then(() => { settled = true; });

		holdAgentRequestAutoApprove(requestId);
		const retry = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		expect(retry.autoApproveAt).toBeNull();
		vi.advanceTimersByTime(10 * 60_000);
		await Promise.resolve();

		expect(settled).toBe(false);
	});

	it("still answers the blocked agent when the user finally clicks Launch or Decline", async () => {
		const launched = createAgentRequest("launch", "task-1", "proj-1", { autoApproveAfterMs: 60_000 });
		const declined = createAgentRequest("launch", "task-2", "proj-1", { autoApproveAfterMs: 60_000 });
		const launch = { variants: [{ agentId: "builtin-claude", configId: "claude-auto" }] };

		holdAgentRequestAutoApprove(launched.requestId);
		holdAgentRequestAutoApprove(declined.requestId);
		vi.advanceTimersByTime(5 * 60_000);
		resolveAgentRequest(launched.requestId, { approved: true, launch });
		resolveAgentRequest(declined.requestId, { approved: false });

		await expect(launched.decision).resolves.toEqual({ approved: true, launch });
		await expect(declined.decision).resolves.toEqual({ approved: false });
	});

	it("says nothing happened for a request that had no deadline, or none at all", () => {
		const { requestId } = createAgentRequest("launch", "task-1", "proj-1");

		expect(holdAgentRequestAutoApprove(requestId)).toBe(false);
		expect(holdAgentRequestAutoApprove("unknown-id")).toBe(false);
		expect(push).not.toHaveBeenCalledWith("agentLaunchAutoApproveHeld", expect.anything());
	});
});

// What a CLI that lost its socket asks. The states must stay distinct: pending
// is not answered, a decline is not an approval, and "no record" is neither.
describe("getAgentRequestState / joinAgentRequest", () => {
	it("reports pending, then the answer, per kind and task", () => {
		expect(getAgentRequestState("cancel", "task-1")).toEqual({ state: "none" });
		const { requestId } = createAgentRequest("cancel", "task-1", "proj-1");
		expect(getAgentRequestState("cancel", "task-1")).toEqual({ state: "pending", requestId });
		expect(getAgentRequestState("complete", "task-1")).toEqual({ state: "none" });

		resolveAgentRequest(requestId, { approved: false });
		expect(getAgentRequestState("cancel", "task-1")).toMatchObject({ state: "answered", requestId, approved: false });
	});

	it("forgets an answer after the TTL and when a new request for the task starts", () => {
		const first = createAgentRequest("complete", "task-1", "proj-1");
		resolveAgentRequest(first.requestId, { approved: true });
		const answered = getAgentRequestState("complete", "task-1");
		expect(answered).toMatchObject({ state: "answered", approved: true });
		const resolvedAt = (answered as { resolvedAt: number }).resolvedAt;
		expect(getAgentRequestState("complete", "task-1", resolvedAt + AGENT_REQUEST_OUTCOME_TTL_MS + 1)).toEqual({ state: "none" });

		const again = createAgentRequest("complete", "task-2", "proj-1");
		resolveAgentRequest(again.requestId, { approved: false });
		const next = createAgentRequest("complete", "task-2", "proj-1");
		expect(getAgentRequestState("complete", "task-2")).toEqual({ state: "pending", requestId: next.requestId });
	});

	it("joins only a live request and never creates one", () => {
		expect(joinAgentRequest("cancel", "task-1")).toBeNull();
		expect(listPendingAgentRequests("cancel")).toEqual([]);

		const created = createAgentRequest("cancel", "task-1", "proj-1", { dialog: { taskTitle: "T", subject: SUBJECT } });
		const joined = joinAgentRequest("cancel", "task-1");
		expect(joined?.requestId).toBe(created.requestId);
		expect(joined?.decision).toBe(created.decision);
		expect(listPendingAgentRequests("cancel")).toHaveLength(1);

		resolveAgentRequest(created.requestId, { approved: false });
		expect(joinAgentRequest("cancel", "task-1")).toBeNull();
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
