import { setOwnHarnessEnabled } from "../harness-visibility";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The routing seam: which backend's delivery path a task's persisted
// `terminalBackend` marker selects. Both adapters are mocked so the assertions
// are purely about routing — and about the two paths NEVER crossing.
vi.mock("../agent-prompt", () => ({
	sendPromptToAgentPane: vi.fn(async () => true),
	sendPromptToPane: vi.fn(async () => true),
	holdMessageForPane: vi.fn(async () => true),
	resolveHandoffPane: vi.fn(async () => "%1"),
}));
vi.mock("../agent-message-target", () => ({
	resolveMainAgentTarget: vi.fn(),
	addressedAgentRefusal: vi.fn(async () => null),
}));
vi.mock("../agent-prompt-native", () => ({
	sendPromptToNativeAgentPane: vi.fn(async () => true),
	sendPromptToNativePane: vi.fn(async () => true),
	resolveNativeAgentPane: vi.fn(async () => "pane-1"),
}));
vi.mock("../rpc-handlers/shared", () => ({ pushCliToast: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ enqueueHarnessPrompt: vi.fn(async () => ({ id: "m1" })) }));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
}));
vi.mock("../agent-hooks-refresh", () => ({
	refreshClaudeHooksForTask: vi.fn(async () => {}),
}));

import { holdMessageForPane, resolveHandoffPane, sendPromptToAgentPane, sendPromptToPane } from "../agent-prompt";
import { agentPromptLedger } from "../agent-prompt-ledger";
import * as holdModule from "../agent-message-hold";
import { agentMessageHoldKey, holdAgentMessage, resetAgentMessageHolds } from "../agent-message-hold";
import { pushCliToast } from "../rpc-handlers/shared";
import { AGENT_PROMPT_HELD_BEHIND_PROMPT } from "../../shared/agent-prompt-delivery";
import { addressedAgentRefusal, resolveMainAgentTarget } from "../agent-message-target";
import { sendPromptToNativeAgentPane, sendPromptToNativePane } from "../agent-prompt-native";
import { refreshClaudeHooksForTask } from "../agent-hooks-refresh";
import { deliverAgentPrompt } from "../agent-prompt-delivery";
import { enqueueHarnessPrompt } from "../rpc-handlers/harness-conversation";
import { resetTypedPromptClaims, typedPromptClaimCount } from "../agent-typed-prompt-claims";
import type { PaneSessionEntry, ScheduledMessageAuthor, Task } from "../../shared/types";

const TASK_ID = "task-1234";
const PANES: PaneSessionEntry[] = [
	{ paneId: "%1", agentCmd: "claude", sessionId: null, agentId: null, configId: null },
];

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: TASK_ID,
		projectId: "project-1",
		worktreePath: "/tmp/worktree",
		sessionState: { panes: PANES },
		...overrides,
	} as Task;
}

/** What a tmux send that the server accepted looks like coming back from the seam. */
const TMUX_DELIVERED = { deliveryId: "d1", backend: "tmux", paneId: "%1", status: "delivered", acceptedThrough: 2 } as const;

/** The best a native write can ever report: the bytes went out, unacknowledged. */
const NATIVE_UNCONFIRMED = { status: "unconfirmed", reason: "unacknowledged" } as const;

/** A `dev3 message` accepted by dev3 with nothing typed yet. */
const HELD = { status: "held", detail: "held until the pane goes quiet" } as const;

beforeEach(() => {
	vi.mocked(sendPromptToAgentPane).mockResolvedValue(TMUX_DELIVERED);
	vi.mocked(sendPromptToPane).mockResolvedValue(TMUX_DELIVERED);
	vi.mocked(sendPromptToNativeAgentPane).mockResolvedValue(NATIVE_UNCONFIRMED);
	vi.mocked(sendPromptToNativePane).mockResolvedValue(NATIVE_UNCONFIRMED);
	vi.mocked(holdMessageForPane).mockResolvedValue(HELD);
	vi.mocked(resolveMainAgentTarget).mockResolvedValue({ ok: true, paneId: "%1", author: null });
});

afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
	agentPromptLedger.reset();
	resetAgentMessageHolds();
});

describe("deliverAgentPrompt — tmux tasks (regression)", () => {
	it("routes an unmarked legacy task and a tmux-marked task through the tmux path, on the task's own socket", async () => {
		await expect(deliverAgentPrompt(task(), "check CI")).resolves.toEqual({ status: "delivered" });
		expect(sendPromptToAgentPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "check CI", PANES);

		await deliverAgentPrompt(task({ terminalBackend: "tmux" } as Partial<Task>), "check CI");
		expect(sendPromptToAgentPane, "tmux-marked").toHaveBeenCalledTimes(2);

		await deliverAgentPrompt(task({ tmuxSocket: "custom" } as Partial<Task>), "check CI");
		expect(sendPromptToAgentPane).toHaveBeenLastCalledWith(
			expect.objectContaining({ id: TASK_ID, tmuxSocket: "custom" }),
			"check CI",
			PANES,
		);
		expect(sendPromptToNativeAgentPane).not.toHaveBeenCalled();
	});

	it("routes a concrete tmux pane target to the pane path", async () => {
		await deliverAgentPrompt(task(), "check CI", { kind: "pane", paneId: "%4" });
		expect(sendPromptToPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "%4", "check CI");
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
	});

	it("maps a proven tmux refusal to not-delivered with its reason, and a send stopped mid-program to unconfirmed", async () => {
		vi.mocked(sendPromptToAgentPane).mockResolvedValueOnce({
			deliveryId: "d1",
			backend: "tmux",
			paneId: "%1",
			status: "not-started",
			reason: "pane-dead",
			retryableAsNewDelivery: false,
		});
		await expect(deliverAgentPrompt(task(), "check CI")).resolves.toMatchObject({
			status: "not-delivered",
			reason: "pane-dead",
		});

		// The text stage went in and Enter did not, so the agent has the text sitting in
		// its input box: a caller that re-sent would submit it twice. Never a failure.
		vi.mocked(sendPromptToAgentPane).mockResolvedValueOnce({
			deliveryId: "d1",
			backend: "tmux",
			paneId: "%1",
			status: "partial",
			acceptedThrough: 1,
			uncertainStep: null,
			reason: "incarnation-changed",
		});
		await expect(deliverAgentPrompt(task(), "check CI")).resolves.toMatchObject({ status: "unconfirmed" });
	});
});

describe("deliverAgentPrompt — native tasks", () => {
	const nativeTask = (extra: Partial<Task> = {}) =>
		task({ terminalBackend: "native", ...extra } as Partial<Task>);

	it("routes an agent target to the native agent pane, ignoring stale tmux session state on the task", async () => {
		// task() carries tmux panes in its session state; a native task must not use them.
		await expect(deliverAgentPrompt(nativeTask(), "check CI")).resolves.toMatchObject({ status: "unconfirmed" });
		expect(sendPromptToNativeAgentPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "check CI", {});
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
	});

	it("routes a concrete pane target to the native pane path", async () => {
		await deliverAgentPrompt(nativeTask(), "ls", { kind: "pane", paneId: "pane-2" });
		expect(sendPromptToNativePane).toHaveBeenCalledWith(
			expect.objectContaining({ id: TASK_ID }),
			"pane-2",
			"ls",
			{},
		);
	});

	it("NEVER falls back to tmux when native delivery fails", async () => {
		vi.mocked(sendPromptToNativeAgentPane).mockResolvedValue({ status: "not-delivered", reason: "pane-absent" });
		await expect(deliverAgentPrompt(nativeTask(), "check CI")).resolves.toMatchObject({ status: "not-delivered" });
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(sendPromptToPane).not.toHaveBeenCalled();
	});
});

describe("deliverAgentPrompt — unusable backend marker", () => {
	it("throws instead of guessing a backend", async () => {
		await expect(
			deliverAgentPrompt(task({ terminalBackend: "screen" } as unknown as Partial<Task>), "check CI"),
		).rejects.toThrow(/terminalBackend/);
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(sendPromptToNativeAgentPane).not.toHaveBeenCalled();
	});
});

describe("deliverAgentPrompt — hook re-assertion", () => {
	it("re-asserts the Claude hooks before the prompt is typed, on either backend and for a pane target", async () => {
		const cases: Array<[string, Task, Parameters<typeof deliverAgentPrompt>[2]]> = [
			["tmux agent", task(), undefined],
			["native agent", task({ terminalBackend: "native" } as Partial<Task>), undefined],
			["tmux pane", task(), { kind: "pane", paneId: "%4" }],
		];
		for (const [name, t, target] of cases) {
			vi.clearAllMocks();
			await deliverAgentPrompt(t, "check CI", target);
			expect(refreshClaudeHooksForTask, name).toHaveBeenCalledTimes(1);
			expect(refreshClaudeHooksForTask, name).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }));
		}
	});
});

describe("deliverAgentPrompt — a held dev3 message", () => {
	const AUTHOR: ScheduledMessageAuthor = { paneId: "%4", sessionId: null, paneToken: "srv-1", agentProcess: "321@Mon Oct 26 10:00:00 2026" };

	it("holds a tmux agent target for the MAIN agent's pane, never the focus-following one", async () => {
		await expect(deliverAgentPrompt(task(), "check CI", { kind: "agent" }, { hold: true })).resolves.toMatchObject({
			status: "held",
		});
		expect(resolveMainAgentTarget).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }));
		expect(holdMessageForPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "%1", "check CI", undefined, undefined, undefined);
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(sendPromptToPane).not.toHaveBeenCalled();
	});

	it("refuses, typing nothing, when the main agent is gone — even with another agent live", async () => {
		vi.mocked(resolveMainAgentTarget).mockResolvedValue({ ok: false, detail: "the task's main agent has exited; not sent to another agent." });
		await expect(deliverAgentPrompt(task(), "check CI", { kind: "agent" }, { hold: true })).resolves.toEqual({
			status: "not-delivered",
			reason: "pane-absent",
			detail: "the task's main agent has exited; not sent to another agent.",
			paneId: "",
		});
		expect(holdMessageForPane).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
	});

	it("binds the resolved main agent, or an addressed pane target's agent, so the release checks it again", async () => {
		vi.mocked(resolveMainAgentTarget).mockResolvedValue({ ok: true, paneId: "%1", author: { ...AUTHOR, paneId: "%1" } });
		await deliverAgentPrompt(task(), "check CI", { kind: "agent" }, { hold: true });
		const verifyMain = vi.mocked(holdMessageForPane).mock.calls[0]![4]!;
		vi.mocked(addressedAgentRefusal).mockResolvedValueOnce("the addressed agent is no longer running");
		await expect(verifyMain(), "main agent").resolves.toBe("the addressed agent is no longer running");
		expect(addressedAgentRefusal).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), { ...AUTHOR, paneId: "%1" }, "%1");

		await deliverAgentPrompt(task(), "check CI", { kind: "pane", paneId: "%4" }, { hold: true, author: AUTHOR });
		const verifyPane = vi.mocked(holdMessageForPane).mock.calls[1]![4];
		expect(verifyPane, "addressed pane").toBeTypeOf("function");
		await expect(verifyPane!()).resolves.toBeNull();
		expect(addressedAgentRefusal).toHaveBeenLastCalledWith(expect.objectContaining({ id: TASK_ID }), AUTHOR, "%4");
	});

	it("sends a concrete tmux pane target down the hold path, unbound", async () => {
		await deliverAgentPrompt(task(), "check CI", { kind: "pane", paneId: "%4" }, { hold: true });
		expect(holdMessageForPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "%4", "check CI", undefined, undefined, undefined);
		expect(resolveMainAgentTarget).not.toHaveBeenCalled();
		expect(sendPromptToPane).not.toHaveBeenCalled();
	});

	it("offers a tmux hold to the agent's tool hook, with the board trailer, and takes back the typed receipt once drained", async () => {
		resetTypedPromptClaims();
		const delivered = vi.fn();
		const epilogue = vi.fn(async () => "board");
		await deliverAgentPrompt(task(), "check CI", { kind: "agent" }, { hold: true, epilogue, hook: { text: "inline envelope", delivered, notice: "dev3 message from #2: ci" } });
		const hook = vi.mocked(holdMessageForPane).mock.calls[0]![5]!;
		expect(hook.text).toBe("inline envelope");
		expect(hook.notice).toBe("dev3 message from #2: ci");
		expect(hook.trailer).toBe(epilogue);
		expect(typedPromptClaimCount(TASK_ID)).toBe(1);
		hook.delivered();
		expect(delivered).toHaveBeenCalledTimes(1);
		expect(typedPromptClaimCount(TASK_ID)).toBe(0);
	});

	it("passes the hold and the binding on to the native arm, which owns its holding and never gets the tool hook", async () => {
		vi.mocked(resolveMainAgentTarget).mockResolvedValue({ ok: true, paneId: "pane-1", author: { ...AUTHOR, paneId: "pane-1" } });
		vi.mocked(sendPromptToNativePane).mockResolvedValue(HELD);
		await expect(
			deliverAgentPrompt(task({ terminalBackend: "native" } as Partial<Task>), "check CI", { kind: "agent" }, {
				hold: true,
				hook: { text: "inline envelope", delivered: vi.fn() },
			}),
		).resolves.toMatchObject({ status: "held" });
		// The native arm keeps the typed path, so the options carry no hook.
		expect(sendPromptToNativePane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "pane-1", "check CI", {
			hold: true,
			verify: expect.any(Function),
		});
		expect(sendPromptToNativeAgentPane).not.toHaveBeenCalled();
		expect(holdMessageForPane).not.toHaveBeenCalled();
	});

	it("asks the native arm to keep a release-checked message local, never forwarded past its check", async () => {
		vi.mocked(resolveMainAgentTarget).mockResolvedValue({ ok: true, paneId: "pane-1", author: { ...AUTHOR, paneId: "pane-1" } });
		vi.mocked(sendPromptToNativePane).mockResolvedValue(HELD);
		await deliverAgentPrompt(task({ terminalBackend: "native" } as Partial<Task>), "wake", { kind: "agent" }, {
			hold: true,
			releaseCheck: { verify: async () => null },
		});
		expect(sendPromptToNativePane).toHaveBeenCalledWith(expect.anything(), "pane-1", "wake", {
			hold: true,
			verify: expect.any(Function),
			localRelease: true,
		});
	});
});

/** A permission menu open in `paneId`, as a status hook reports it. */
function openPrompt(paneId: string): void {
	agentPromptLedger.applyStatusHookGate({ taskId: TASK_ID, sessionId: "s1", event: "PermissionRequest", harness: "codex", paneId, toolName: "shell" });
}

const HELD_BEHIND_PROMPT = { status: "held", reason: AGENT_PROMPT_HELD_BEHIND_PROMPT, detail: "held: the agent is showing a prompt" } as const;

describe("deliverAgentPrompt — a hand-off into a pane showing a prompt (#2342)", () => {
	it("holds a tmux hand-off behind the prompt instead of typing it, and says so", async () => {
		openPrompt("%1");
		vi.mocked(holdMessageForPane).mockResolvedValue(HELD_BEHIND_PROMPT);
		await expect(deliverAgentPrompt(task(), "create the PR")).resolves.toEqual(HELD_BEHIND_PROMPT);
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(holdMessageForPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "%1", "create the PR", undefined);
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, messageKey: "kanban.handoffHeldBehindPrompt" }));
	});

	it("holds a concrete pane target that shows the prompt", async () => {
		openPrompt("%2");
		vi.mocked(holdMessageForPane).mockResolvedValue(HELD_BEHIND_PROMPT);
		await deliverAgentPrompt(task(), "hunt bugs", { kind: "pane", paneId: "%2" });
		expect(sendPromptToPane).not.toHaveBeenCalled();
		expect(holdMessageForPane).toHaveBeenCalledWith(expect.anything(), "%2", "hunt bugs", undefined);
	});

	it("types at once when the prompt is in another pane", async () => {
		openPrompt("%2");
		await expect(deliverAgentPrompt(task(), "commit")).resolves.toEqual({ status: "delivered" });
		expect(resolveHandoffPane).toHaveBeenCalled();
		expect(holdMessageForPane).not.toHaveBeenCalled();
		expect(pushCliToast).not.toHaveBeenCalled();
	});

	it("resolves no pane at all when no prompt is open anywhere in the task", async () => {
		await deliverAgentPrompt(task(), "commit");
		expect(resolveHandoffPane).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).toHaveBeenCalledTimes(1);
	});

	it("holds a native hand-off through the native arm's own hold", async () => {
		agentPromptLedger.applyStatusHookGate({ taskId: TASK_ID, sessionId: "s1", event: "PermissionRequest", harness: "codex", paneId: "pane-1", toolName: "shell" });
		vi.mocked(sendPromptToNativePane).mockResolvedValue(HELD_BEHIND_PROMPT);
		await deliverAgentPrompt(task({ terminalBackend: "native" } as Partial<Task>), "rebase");
		expect(sendPromptToNativeAgentPane).not.toHaveBeenCalled();
		expect(sendPromptToNativePane).toHaveBeenCalledWith(expect.anything(), "pane-1", "rebase", { hold: true });
	});

	it("queues no second copy when the same hand-off is clicked again while it waits", async () => {
		openPrompt("%1");
		vi.mocked(holdMessageForPane).mockImplementation(async (_task, paneId, prompt) => {
			holdAgentMessage(agentMessageHoldKey("tmux", TASK_ID, paneId), { text: prompt, bytes: prompt.length, deliver: () => "landed", submit: () => "landed" }, {});
			return HELD_BEHIND_PROMPT;
		});
		await deliverAgentPrompt(task(), "commit");
		await expect(deliverAgentPrompt(task(), "commit")).resolves.toMatchObject({ status: "held", reason: AGENT_PROMPT_HELD_BEHIND_PROMPT });
		expect(holdMessageForPane).toHaveBeenCalledTimes(1);
		expect(pushCliToast).toHaveBeenCalledTimes(2);
	});

	it("keeps the occupied-box refusal for a pane whose turn is stranded", async () => {
		openPrompt("%1");
		vi.spyOn(holdModule, "hasStrandedAgentMessage").mockReturnValue(true);
		await deliverAgentPrompt(task(), "commit");
		expect(holdMessageForPane).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).toHaveBeenCalledTimes(1);
	});

	it("names the prompt for a native hand-off another app process holds", async () => {
		agentPromptLedger.applyStatusHookGate({ taskId: TASK_ID, sessionId: "s1", event: "PermissionRequest", harness: "codex", paneId: "pane-1", toolName: "shell" });
		vi.mocked(sendPromptToNativePane).mockResolvedValue({ status: "held", detail: "held until the pane goes quiet" });
		await expect(deliverAgentPrompt(task({ terminalBackend: "native" } as Partial<Task>), "rebase")).resolves.toMatchObject({ reason: AGENT_PROMPT_HELD_BEHIND_PROMPT });
		expect(pushCliToast).toHaveBeenCalledTimes(1);
	});

	it("leaves a held dev3 message to the hold's own gate, with no toast", async () => {
		openPrompt("%1");
		await deliverAgentPrompt(task(), "peer report", { kind: "agent" }, { hold: true });
		expect(resolveHandoffPane).not.toHaveBeenCalled();
		expect(pushCliToast).not.toHaveBeenCalled();
	});
});

describe("dev3 chats alongside a terminal", () => {
	it("routes defaults to the primary without following focus and pins explicit addresses in both directions", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		const first = crypto.randomUUID();
		const second = crypto.randomUUID();
		const harnessChats = [first, second].map((id) => ({ id, configId: "c", accountId: "a", accountLabel: "A" }));
		const mixed = task({ harnessChats, primaryChatId: second });
		await deliverAgentPrompt(mixed, "default");
		await deliverAgentPrompt(mixed, "pinned", { kind: "pane", paneId: `dev3-${first}` });
		expect(vi.mocked(enqueueHarnessPrompt).mock.calls.map(([, , options]) => options?.chatId)).toEqual([second, first]);
		expect(resolveMainAgentTarget).not.toHaveBeenCalled();
		await expect(deliverAgentPrompt(mixed, "pane", { kind: "pane", paneId: "%1" })).resolves.toMatchObject({ status: "delivered" });
		expect(sendPromptToPane).toHaveBeenCalled();
		await expect(deliverAgentPrompt(mixed, "missing", { kind: "pane", paneId: `dev3-${crypto.randomUUID()}` })).resolves.toMatchObject({ status: "not-delivered" });
		setOwnHarnessEnabled(false);
		await expect(deliverAgentPrompt(mixed, "disabled", { kind: "pane", paneId: `dev3-${first}` })).resolves.toMatchObject({ status: "not-delivered" });
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(2);
		expect(sendPromptToPane).toHaveBeenCalledTimes(1);
	});
});

describe("deliverAgentPrompt — harness tasks (H4a-2)", () => {
	const harness = () => task({ agentId: "builtin-dev3", sessionState: undefined } as Partial<Task>);

	it("queues the text with its trailer for the next turn and answers held, touching no pane or hook", async () => {
		resetTypedPromptClaims();
		const delivery = await deliverAgentPrompt(harness(), "peer report", { kind: "agent" }, { hold: true, epilogue: async () => "board snapshot" });
		expect(delivery).toMatchObject({ status: "held" });
		expect(enqueueHarnessPrompt).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "peer report\n\nboard snapshot", { origin: undefined });
		expect(holdMessageForPane).not.toHaveBeenCalled();
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(refreshClaudeHooksForTask).not.toHaveBeenCalled();
		expect(typedPromptClaimCount(TASK_ID)).toBe(0);
	});

	it("hands the inbox the sender dev3 recorded for a peer's message (review 2575 B1)", async () => {
		const origin = { kind: "agent-message" as const, from: { kind: "task" as const, ref: "<seq:2>" }, body: "report" };
		await deliverAgentPrompt(harness(), "<dev3-ai-message>…", { kind: "agent" }, { harnessOrigin: origin });
		expect(enqueueHarnessPrompt).toHaveBeenLastCalledWith(expect.objectContaining({ id: TASK_ID }), "<dev3-ai-message>…", { origin });
	});

	it("says not-delivered, safe to send again, when the inbox refuses, and for a pane it does not have", async () => {
		vi.mocked(enqueueHarnessPrompt).mockRejectedValueOnce(new Error("dev3 Agent is off"));
		await expect(deliverAgentPrompt(harness(), "hi")).resolves.toMatchObject({ status: "not-delivered", detail: "dev3 Agent is off" });
		await expect(deliverAgentPrompt(harness(), "hi", { kind: "pane", paneId: "%9" })).resolves.toMatchObject({ status: "not-delivered" });
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
	});
});
