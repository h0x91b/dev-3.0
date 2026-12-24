import assert from "node:assert/strict";
import type { ConversationDeps } from "../../conversation";

/** Stub the board and desktop shell in this child only. Delivery, inbox, worker and boot use production code. */
export async function reviewRpc(project: object, task: object, deps: ConversationDeps) {
	const { mock } = await import("bun:test");
	const boardTask = { ...task, projectId: "project", seq: 1, title: "Review", status: "in-progress", agentId: "builtin-dev3", taskType: "coordinator" };
	mock.module("../../../pty-server", () => ({ nativePaneTerminal: assert.fail, getPtyPort: assert.fail }));
	mock.module("../../../agent-prompt-native", () => ({
		resolveNativeAgentPane: assert.fail, sendPromptToNativeAgentPane: assert.fail, sendPromptToNativePane: assert.fail,
	}));
	mock.module("../../../agent-prompt", () => ({
		holdMessageForPane: assert.fail, resolveHandoffPane: assert.fail, sendPromptToAgentPane: assert.fail, sendPromptToPane: assert.fail,
	}));
	mock.module("../../../scheduled-message-author", () => ({ resolveScheduledMessageAuthorPane: assert.fail, readPaneAgentIdentity: assert.fail, paneAgentProcess: assert.fail }));
	mock.module("../../../agent-hooks-refresh", () => ({ refreshClaudeHooksForTask: assert.fail }));
	const data = await import("../../../data");
	mock.module("../../../data", () => ({ ...data, getProject: async () => project, getTask: async () => boardTask }));
	mock.module("../../../rpc-handlers", () => ({ pushCliToast: assert.fail, pushCliAttention: assert.fail, pushAgentMessage: assert.fail, getPushMessage: () => null }));
	mock.module("../../../rpc-handlers/shared", () => ({ getPushMessage: () => null }));
	mock.module("../../../rpc-handlers/tmux-pty/task-state", () => ({ wakeIfHibernated: assert.fail }));
	mock.module("../../../agent-message-target", () => ({ agentPaneRoles: async () => new Map(), isSoleMainAgent: assert.fail, addressedAgentRefusal: assert.fail, resolveMainAgentTarget: assert.fail }));
	mock.module("../../../coordinator-board", () => ({ coordinatorBoardEpilogue: async () => "" }));
	const { _setHarnessConversationDeps, drainHarnessInbox } = await import("../../../rpc-handlers/harness-conversation");
	_setHarnessConversationDeps({
		...deps, agentExtensions: undefined, mcpServers: undefined, contextLimits: undefined,
		signIns: undefined, saveAccount: undefined, saveConfigId: undefined, saveThinkingLevel: undefined,
	});
	const { prCommentsHandlers } = await import("../../../rpc-handlers/pr-comments");
	return { ...prCommentsHandlers, drainHarnessInbox };
}
