import { afterEach, describe, expect, it, vi } from "vitest";

const move = vi.hoisted(() => vi.fn());
vi.mock("../rpc-handlers", () => ({ moveTask: move }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: vi.fn(async () => ({ project: { id: "p" }, task: { id: "task-full-id", projectId: "p", status: "review-by-user" } })),
}));
vi.mock("../cli-socket/shared", () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { resolveTaskFromParams } from "../cli-socket/task-resolution";
import { hookMailboxHandlers } from "../cli-socket/hook-mailbox-commands";
import { agentMessageHoldKey, holdAgentMessage, pendingAgentMessageHoldCount, resetAgentMessageHolds } from "../agent-message-hold";

const handler = hookMailboxHandlers["task.claudePostToolUse"]!;

function holdFor(taskId: string, paneId: string, text: string) {
	const delivered = vi.fn();
	holdAgentMessage(agentMessageHoldKey("tmux", taskId, paneId), {
		text,
		bytes: text.length,
		deliver: () => "landed",
		submit: () => "landed",
		hook: { text, delivered },
	}, {});
	return delivered;
}

afterEach(() => {
	resetAgentMessageHolds();
	vi.clearAllMocks();
});

describe("task.claudePostToolUse", () => {
	it("drains the pane's held message, keyed by the task the move returned", async () => {
		move.mockResolvedValue({ id: "task-full-id", status: "in-progress" });
		const delivered = holdFor("task-full-id", "%3", "<dev3-ai-message>hi</dev3-ai-message>");
		const out = (await handler({ taskId: "task-1", paneId: "%3" })) as { claimId?: string };
		expect(out).toEqual({
			context: "<dev3-ai-message>hi</dev3-ai-message>",
			messages: 1,
			claimId: expect.any(String),
		});
		expect(delivered).not.toHaveBeenCalled();
		await expect(hookMailboxHandlers["task.claudePostToolUseAck"]!({ claimId: out.claimId })).resolves.toEqual({ acknowledged: true });
		expect(delivered).toHaveBeenCalledTimes(1);
		await expect(hookMailboxHandlers["task.claudePostToolUseAck"]!({ claimId: out.claimId })).resolves.toEqual({ acknowledged: false });
		expect(pendingAgentMessageHoldCount()).toBe(0);
		expect(resolveTaskFromParams).toHaveBeenCalledTimes(1);
	});

	it("never drains another pane's mail", async () => {
		move.mockResolvedValue({ id: "task-full-id", status: "in-progress" });
		holdFor("task-full-id", "%4", "mail for the reviewer");
		await expect(handler({ taskId: "task-1", paneId: "%3" })).resolves.toEqual({});
		expect(pendingAgentMessageHoldCount()).toBe(1);
	});
});
