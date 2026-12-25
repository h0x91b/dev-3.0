import { describe, it, expect } from "vitest";
import type { AgentAccount, AgentAccountsState } from "../../../shared/agent-accounts";
import type { CodingAgent, Task } from "../../../shared/types";
import type { PaneSessionEntry } from "../../../shared/types/task-lifecycle";
import { describeTaskAgentAccounts } from "../taskAgentAccounts";

const claudeAgent = { id: "builtin-claude", name: "Claude Code", baseCommand: "claude", configurations: [] } as CodingAgent;
const codexAgent = { id: "builtin-codex", name: "Codex", baseCommand: "codex", configurations: [] } as CodingAgent;
const geminiAgent = { id: "builtin-gemini", name: "Gemini", baseCommand: "gemini", configurations: [] } as CodingAgent;
const agents = [claudeAgent, codexAgent, geminiAgent];

function account(id: string, label: string, email: string | null, auth: "oauth" | "api" = "oauth"): AgentAccount {
	return {
		id,
		kind: "claude",
		label,
		identity: email ? { email, organization: null, plan: null, planLabel: null, accountId: null } : null,
		auth,
		api: null,
		createdAt: 0,
	};
}

const accounts = {
	claude: {
		accounts: [account("a1", "Work", "work@example.com"), account("a2", "work@example.com", "work@example.com"), account("a3", "Proxy", null, "api")],
		activeId: null,
		systemConfigDir: "/home/me/.claude",
		systemIdentity: { email: "system@example.com", organization: null, plan: null, planLabel: null, accountId: null },
	},
	codex: {
		accounts: [{ ...account("c1", "Codex Work", "codex@example.com"), kind: "codex" as const }],
		activeId: null,
		currentIdentity: { email: "codex-system@example.com", organization: null, plan: null, planLabel: null, accountId: null },
	},
	omp: { accounts: [], activeId: null },
	pi: { accounts: [], activeId: null },
	agy: { supported: true, accounts: [], activeId: null },
} as AgentAccountsState;

function pane(over: Partial<PaneSessionEntry>): PaneSessionEntry {
	return { agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: null, ...over };
}

function task(over: Partial<Task>): Task {
	return { id: "t1", agentId: "builtin-claude", configId: null, ...over } as Task;
}

describe("describeTaskAgentAccounts", () => {
	it("flags Auto when the router picked the pane-0 account", () => {
		const [row] = describeTaskAgentAccounts(
			task({ accountId: "a1", accountPick: { reason: { code: "only", short: null }, at: "x" }, sessionState: { panes: [pane({ accountId: "a1" })] } }),
			agents, accounts,
		);
		expect(row.auto).toBe(true);
	});

	it("does not flag Auto on an extra pane when the main pane is parked", () => {
		const rows = describeTaskAgentAccounts(
			task({
				accountId: "a1",
				accountPick: { reason: { code: "only", short: null }, at: "x" },
				sessionState: { panes: [pane({ parked: true }), pane({ accountId: "a1" })] },
			}),
			agents, accounts,
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ key: 1, auto: false });
	});

	it("reports a deleted account for an unknown id", () => {
		const [row] = describeTaskAgentAccounts(task({ accountId: "gone", sessionState: { panes: [pane({})] } }), agents, accounts);
		expect(row.account).toEqual({ kind: "deleted" });
	});

	it("uses the pane's own account for an extra pane", () => {
		const rows = describeTaskAgentAccounts(
			task({
				accountId: "a1",
				sessionState: { panes: [pane({}), pane({ agentCmd: "codex", agentId: "builtin-codex", accountId: "c1" }), pane({ agentCmd: "codex", agentId: "builtin-codex" })] },
			}),
			agents, accounts,
		);
		expect(rows.map((r) => r.key)).toEqual([0, 1, 2]);
		expect(rows[1].account).toMatchObject({ kind: "managed", label: "Codex Work" });
		expect(rows[2].account).toEqual({ kind: "default" });
	});

	it("skips parked panes", () => {
		const rows = describeTaskAgentAccounts(
			task({ accountId: "a1", sessionState: { panes: [pane({ parked: true }), pane({ agentCmd: "codex", agentId: "builtin-codex" })] } }),
			agents, accounts,
		);
		expect(rows).toHaveLength(1);
		expect(rows[0].agentName).toBe("Codex");
		// The main pane's task-level account must not leak onto an extra pane.
		expect(rows[0].account).toEqual({ kind: "default" });
	});

	it("returns unknown accounts while the registry is not loaded", () => {
		const [row] = describeTaskAgentAccounts(task({ accountId: "a1", sessionState: { panes: [pane({})] } }), agents, null);
		expect(row.account).toEqual({ kind: "unknown" });
	});

	it("does not assert the system identity while the project lookup is pending", () => {
		const t = task({ accountId: null, sessionState: { panes: [pane({}), pane({ agentCmd: "codex", agentId: "builtin-codex", accountId: null })] } });
		const rows = describeTaskAgentAccounts(t, agents, accounts, "pending");
		expect(rows[0].account).toEqual({ kind: "unknown" });
		expect(rows[1].account).toEqual({ kind: "system", email: "codex-system@example.com" });
	});

	describe("onSystemClaude", () => {
		const row = (t: Task, a: CodingAgent[] = agents) => describeTaskAgentAccounts(t, a, accounts)[0];
		it("is false for a managed account, the default, and codex on null", () => {
			expect(row(task({ sessionState: { panes: [pane({ accountId: "a1" })] } })).onSystemClaude).toBe(false);
			expect(row(task({ sessionState: { panes: [pane({})] } })).onSystemClaude).toBe(false);
			expect(row(task({ sessionState: { panes: [pane({ agentCmd: "codex", agentId: "builtin-codex", accountId: null })] } })).onSystemClaude).toBe(false);
		});
		it("is false for claude under a preset pin", () => {
			const pinned = { ...claudeAgent, defaultConfigId: "cfg", configurations: [{ id: "cfg", name: "Cfg", envVars: { CLAUDE_CONFIG_DIR: "/x" } }] } as CodingAgent;
			expect(row(task({ sessionState: { panes: [pane({ configId: "cfg", accountId: null })] } }), [pinned]).onSystemClaude).toBe(false);
		});
	});

	it("does not let the project login override a managed or default claude account", () => {
		const projectLogin = { configDir: "/home/me/.claude-proj", identity: null };
		const managed = describeTaskAgentAccounts(task({ sessionState: { panes: [pane({ accountId: "a1" })] } }), agents, accounts, projectLogin);
		const unset = describeTaskAgentAccounts(task({ sessionState: { panes: [pane({})] } }), agents, accounts, projectLogin);
		expect(managed[0].account).toMatchObject({ kind: "managed", label: "Work" });
		expect(unset[0].account).toEqual({ kind: "default" });
	});

	describe("preset pin", () => {
		const withEnv = (agent: CodingAgent, envVars: Record<string, string>): CodingAgent =>
			({ ...agent, defaultConfigId: "cfg", configurations: [{ id: "cfg", name: "Cfg", envVars }] }) as CodingAgent;
		const claudePinned = withEnv(claudeAgent, { CLAUDE_CONFIG_DIR: "/home/me/.claude-preset" });
		withEnv(claudeAgent, { FOO: "1" });

		it("reports the preset login for a claude config pinning CLAUDE_CONFIG_DIR, whatever the account id", () => {
			const t = task({
				accountId: "a1",
				accountPick: { reason: { code: "only", short: null }, at: "x" },
				sessionState: { panes: [pane({ configId: "cfg", accountId: "a1" })] },
			});
			const [row] = describeTaskAgentAccounts(t, [claudePinned], accounts);
			expect(row.account).toEqual({ kind: "preset" });
			expect(row.auto).toBe(false);
			const [nullRow] = describeTaskAgentAccounts(
				task({ sessionState: { panes: [pane({ configId: "cfg", accountId: null })] } }), [claudePinned], accounts, null,
			);
			expect(nullRow).toMatchObject({ account: { kind: "preset" }, onSystemClaude: false });
		});

		it("ignores a pin key that belongs to another agent", () => {
			const wrongKey = withEnv(claudeAgent, { CODEX_HOME: "/home/me/.codex-preset" });
			const [row] = describeTaskAgentAccounts(
				task({ sessionState: { panes: [pane({ configId: "cfg", accountId: "a1" })] } }), [wrongKey], accounts,
			);
			expect(row.account).toMatchObject({ kind: "managed", label: "Work" });
		});

		it("wins over an unloaded registry", () => {
			const [row] = describeTaskAgentAccounts(
				task({ sessionState: { panes: [pane({ configId: "cfg", accountId: "a1" })] } }), [claudePinned], null,
			);
			expect(row.account).toEqual({ kind: "preset" });
		});
	});
});
