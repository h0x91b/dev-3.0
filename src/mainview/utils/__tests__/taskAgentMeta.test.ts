import type { CodingAgent, Task } from "../../../shared/types";
import { getTaskAgentMeta } from "../taskAgentMeta";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

const claude: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [
		{ id: "c1", name: "Default" },
		{ id: "c2", name: "Fast (Opus 5.5)" },
	],
	defaultConfigId: "c1",
};
const codex: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	configurations: [{ id: "x1", name: "Default" }],
	defaultConfigId: "x1",
};

const pane = { agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: "c2", agentFromDefault: true };

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1", seq: 1, projectId: "p1", title: "Task", description: "", status: "in-progress",
		baseBranch: "main", worktreePath: "/wt", branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
		sessionState: { panes: [pane] },
		...overrides,
	};
}

describe("getTaskAgentMeta", () => {
	it("resolves the default agent and config from the main pane", () => {
		const meta = getTaskAgentMeta(makeTask(), [claude, codex]);
		expect(meta.agent?.id).toBe("builtin-claude");
		expect(meta.config?.id).toBe("c2");
		expect(meta.configLabel).toBe("Opus 5.5 · Fast");
	});

	it("names the dev3 chat that took over from the terminal, while dev3 is offered", () => {
		const dev3: CodingAgent = { id: "builtin-dev3", name: OWN_AGENT_NAME, baseCommand: "", configurations: [{ id: "dev3-ask-changes", name: "Ask before changing tools" }], defaultConfigId: "dev3-ask-changes" };
		const migrated = makeTask({ agentId: "builtin-claude", configId: "c2", primaryChatId: "c1", harnessChats: [{ id: "c1", configId: "dev3-ask-changes", accountId: "a", accountLabel: "A" }] });
		expect(getTaskAgentMeta(migrated, [claude, dev3]).agent?.id).toBe("builtin-dev3");
		expect(getTaskAgentMeta(migrated, [claude]).agent?.id).toBe("builtin-claude");
	});
});
