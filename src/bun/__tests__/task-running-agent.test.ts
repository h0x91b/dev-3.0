import { describe, expect, it } from "vitest";
import { taskRunningAgentIds, taskShownAgentIds } from "../../shared/task-running-agent";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import type { Task } from "../../shared/types";

const pane = { agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: "c2", agentFromDefault: true };

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1", worktreePath: "/wt", agentId: null, configId: null,
		sessionState: { panes: [pane] },
		...overrides,
	} as Task;
}

describe("taskRunningAgentIds", () => {
	it("prefers the task's own pick, falling back to the main pane when the task picked no agent", () => {
		expect(taskRunningAgentIds(makeTask())).toEqual({ agentId: "builtin-claude", configId: "c2" });
		const task = makeTask({ agentId: "builtin-codex", configId: "x1" });
		expect(taskRunningAgentIds(task)).toEqual({ agentId: "builtin-codex", configId: "x1" });
	});

	it("returns nulls without a worktree or without panes", () => {
		expect(taskRunningAgentIds(makeTask({ worktreePath: null }))).toEqual({ agentId: null, configId: null });
		expect(taskRunningAgentIds(makeTask({ sessionState: undefined }))).toEqual({ agentId: null, configId: null });
	});
});

describe("taskShownAgentIds", () => {
	const chat = { id: "c1", configId: "dev3-ask-changes", accountId: "a", accountLabel: "A" };
	const offered = () => true;

	it("names the chat that took over while dev3 is offered, keeping the terminal's agent for launches", () => {
		const task = makeTask({ agentId: "builtin-claude", configId: "c2", harnessChats: [chat], primaryChatId: "c1" });
		expect(taskShownAgentIds(task, offered)).toEqual({ agentId: DEV3_AGENT_ID, configId: "dev3-ask-changes" });
		expect(taskRunningAgentIds(task)).toEqual({ agentId: "builtin-claude", configId: "c2" });
	});

	it("falls back to the terminal agent when the terminal is primary, the chat is gone or dev3 is not offered", () => {
		const terminal = { agentId: "builtin-claude", configId: "c2" };
		expect(taskShownAgentIds(makeTask({ ...terminal, harnessChats: [chat] }), offered)).toEqual(terminal);
		expect(taskShownAgentIds(makeTask({ ...terminal, harnessChats: [], primaryChatId: "c1" }), offered)).toEqual(terminal);
		expect(taskShownAgentIds(makeTask({ ...terminal, harnessChats: [chat], primaryChatId: "c1" }), (id) => id !== DEV3_AGENT_ID)).toEqual(terminal);
	});
});
