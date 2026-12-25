import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskTitleHoverCard from "../TaskTitleHoverCard";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import type { CodingAgent, Task } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getNativeTaskAgents: vi.fn().mockResolvedValue([]),
			getProjectClaudeLogin: vi.fn().mockResolvedValue({
				configDir: "/home/me/.claude-proj",
				identity: { email: "proj@example.com", organization: null, plan: null, planLabel: null, accountId: null },
			}),
			listAgentAccounts: vi.fn().mockResolvedValue({
				claude: {
					accounts: [{ id: "a1", kind: "claude", label: "Work", identity: { email: "work@example.com" }, auth: "api", api: null, createdAt: 0 }],
					activeId: null,
					systemConfigDir: "/home/me/.claude",
					systemIdentity: { email: "system@example.com", organization: null, plan: null, planLabel: null, accountId: null },
				},
				codex: { accounts: [], activeId: null, currentIdentity: null },
				omp: { accounts: [], activeId: null },
				agy: { accounts: [], activeId: null },
				pi: { accounts: [], activeId: null },
			}),
		},
	},
}));

const agents = [
	{ id: "builtin-claude", name: "Claude Code", baseCommand: "claude", configurations: [] },
	{ id: "builtin-codex", name: "Codex", baseCommand: "codex", configurations: [] },
	{ id: "pinned", name: "Pinned", baseCommand: "claude", defaultConfigId: "cfg", configurations: [{ id: "cfg", name: "Cfg", envVars: { CLAUDE_CONFIG_DIR: "/home/me/.claude-preset" } }] },
] as CodingAgent[];

function renderCard(task: Partial<Task>) {
	const full = { id: "t1", seq: 1, projectId: "p1", title: "Title", description: "", createdAt: "2025-01-01T00:00:00Z", agentId: null, ...task } as Task;
	return render(
		<I18nProvider>
			<TaskTitleHoverCard task={full} project={null} agents={agents}>
				<span>trigger</span>
			</TaskTitleHoverCard>
		</I18nProvider>,
	);
}

describe("TaskTitleHoverCard — agents row", () => {
	beforeEach(() => {
		vi.mocked(api.request.getProjectClaudeLogin).mockClear();
		vi.mocked(api.request.listAgentAccounts).mockClear();
	});
	afterEach(() => localStorage.removeItem("dev3-streamer-mode"));

	it("sets no tooltip in streamer mode", async () => {
		localStorage.setItem("dev3-streamer-mode", "on");
		renderCard({ agentId: "builtin-claude", accountId: "a1" });
		await userEvent.setup().hover(screen.getByText("trigger"));
		expect((await screen.findByText("Work")).hasAttribute("title")).toBe(false);
		expect(screen.getByText("work@example.com").hasAttribute("title")).toBe(false);
	});
});
