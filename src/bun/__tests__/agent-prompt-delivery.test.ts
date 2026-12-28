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

import { holdMessageForPane, sendPromptToAgentPane, sendPromptToPane } from "../agent-prompt";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { agentMessageHoldKey, holdAgentMessage, resetAgentMessageHolds } from "../agent-message-hold";
import { pushCliToast } from "../rpc-handlers/shared";
import { AGENT_PROMPT_HELD_BEHIND_PROMPT } from "../../shared/agent-prompt-delivery";
import { resolveMainAgentTarget } from "../agent-message-target";
import { sendPromptToNativeAgentPane, sendPromptToNativePane } from "../agent-prompt-native";
import { deliverAgentPrompt } from "../agent-prompt-delivery";
import { enqueueHarnessPrompt } from "../rpc-handlers/harness-conversation";
import type { PaneSessionEntry, Task } from "../../shared/types";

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
});

describe("deliverAgentPrompt — native tasks", () => {
	const nativeTask = (extra: Partial<Task> = {}) =>
		task({ terminalBackend: "native", ...extra } as Partial<Task>);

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

describe("deliverAgentPrompt — a held dev3 message", () => {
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
		const fate = { lost: () => {} };
		await expect(deliverAgentPrompt(task(), "create the PR", { kind: "agent" }, { fate })).resolves.toEqual(HELD_BEHIND_PROMPT);
		expect(sendPromptToAgentPane).not.toHaveBeenCalled();
		expect(holdMessageForPane).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "%1", "create the PR", undefined, undefined, undefined, fate);
		expect(pushCliToast).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, messageKey: "kanban.handoffHeldBehindPrompt" }));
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
});

describe("deliverAgentPrompt — harness tasks (H4a-2)", () => {
	const harness = () => task({ agentId: "builtin-dev3", sessionState: undefined } as Partial<Task>);

	it("says not-delivered, safe to send again, when the inbox refuses, and for a pane it does not have", async () => {
		vi.mocked(enqueueHarnessPrompt).mockRejectedValueOnce(new Error("dev3 Agent is off"));
		await expect(deliverAgentPrompt(harness(), "hi")).resolves.toMatchObject({ status: "not-delivered", detail: "dev3 Agent is off" });
		await expect(deliverAgentPrompt(harness(), "hi", { kind: "pane", paneId: "%9" })).resolves.toMatchObject({ status: "not-delivered" });
		expect(enqueueHarnessPrompt).toHaveBeenCalledTimes(1);
	});
});
