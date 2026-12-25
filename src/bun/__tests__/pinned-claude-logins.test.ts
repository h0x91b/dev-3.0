import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../rpc-handlers/shared", () => ({
	log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../data", () => ({ loadProjects: vi.fn(), getProject: vi.fn(), getTask: vi.fn() }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn() }));
vi.mock("../agents", () => ({ resolveClaudePickLaunch: vi.fn() }));
vi.mock("../rpc-handlers/tmux-pty/resume", () => ({ claudeResumePickTarget: vi.fn(() => null) }));
vi.mock("../ops-worktree", () => ({
	resolveLaunchProject: vi.fn(async (project: any) => ({ ...project, launch: true })),
	rootProjectFor: vi.fn((project: any, task: any) => (task.attachedRepo ? { ...project, path: task.attachedRepo } : project)),
}));
vi.mock("../agent-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../agent-accounts")>()),
	readClaudeConfigDirIdentity: vi.fn((dir: string) => ({
		email: dir === join(homedir(), ".claude") ? "home-pin@example.com" : `${dir.split("/").slice(-2)[0]}@example.com`,
		organization: null,
		plan: null,
		planLabel: null,
		accountId: null,
	})),
	claudeAccountForConfigDir: vi.fn(() => null),
	listAgentAccounts: vi.fn(async () => ({ claude: { accounts: [{ id: "cl-1" }, { id: "cl-2" }] } })),
}));

import * as data from "../data";
import { resolveProjectEnv } from "../repo-config";
import { resolveClaudePickLaunch } from "../agents";
import { claudeResumePickTarget } from "../rpc-handlers/tmux-pty/resume";
import { agentAccountHandlers } from "../rpc-handlers/agent-accounts";

const project = (id: string) => ({ id, name: id, path: `/repos/${id}` }) as any;

beforeEach(() => {
	vi.mocked(data.loadProjects).mockResolvedValue([project("a"), project("b"), project("c"), project("d"), project("e")]);
	vi.mocked(resolveProjectEnv).mockImplementation(async (p: any) => {
		const env: Record<string, Record<string, string>> = {
			a: { CLAUDE_CONFIG_DIR: "/work/shared/.claude" },
			b: { CLAUDE_CONFIG_DIR: "/work/shared/.claude/" },
			c: { CLAUDE_CONFIG_DIR: join(homedir(), ".claude") },
			d: {},
			f: { CLAUDE_CONFIG_DIR: "/work/f/.claude", CLAUDE_CODE_USE_BEDROCK: "1" },
			g: { CLAUDE_CONFIG_DIR: "/work/g/.claude", ANTHROPIC_API_KEY: "k" },
			h: { CLAUDE_CONFIG_DIR: "/work/h/.claude", CLAUDE_CODE_USE_BEDROCK: "0" },
			i: { CLAUDE_CONFIG_DIR: "/work/i/.claude", ANTHROPIC_MODEL: "claude-opus-5-5" },
			j: { CLAUDE_CONFIG_DIR: "/work/j/.claude", ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5" },
			k: { CLAUDE_CONFIG_DIR: "/work/k/.claude", ANTHROPIC_BASE_URL: "https://gw.example.com" },
			l: { CLAUDE_CONFIG_DIR: "/work/l/.claude", ANTHROPIC_BASE_URL: "https://gw.example.com", ANTHROPIC_AUTH_TOKEN: "t" },
		};
		if (p.id === "e") throw new Error("unreadable config");
		return env[p.id];
	});
});

describe("getClaudePickLaunches", () => {
	beforeEach(() => {
		// Stand-in for the launcher: no pick and cl-1 stay in the project folder, only no pick keeps the env.
		vi.mocked(resolveClaudePickLaunch).mockImplementation(async (accountId) => ({
			projectFolder: accountId === undefined || accountId === "cl-1",
			keepsProjectBackend: accountId === undefined,
		}));
	});

	it("asks about a resume with the task's worktree, env and the conversation the resume heals to", async () => {
		vi.mocked(data.getProject).mockResolvedValue(project("a"));
		const task = { id: "t1", worktreePath: "/wt/t1", attachedRepo: "/repos/root", foreignCode: true } as any;
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(claudeResumePickTarget).mockReturnValueOnce({ sessionId: "s-1", agentLatest: false, savedAccountId: "cl-2" });
		await agentAccountHandlers.getClaudePickLaunches({ projectId: "a", taskId: "t1", resume: true });
		expect(claudeResumePickTarget).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), task);
		expect(resolveProjectEnv).toHaveBeenCalledWith(expect.objectContaining({ id: "a", launch: true }), "/wt/t1", { foreignCode: true });
		expect(resolveClaudePickLaunch).toHaveBeenCalledWith("cl-1", {
			projectEnv: { CLAUDE_CONFIG_DIR: "/work/shared/.claude" },
			projectPath: "/repos/root",
			worktreePath: "/wt/t1",
			resume: true,
			sessionId: "s-1",
		});
	});

	it("leaves out the accounts a --continue resume would refuse to switch to, keeping same-folder switches", async () => {
		vi.mocked(data.getProject).mockResolvedValue(project("a"));
		vi.mocked(data.getTask).mockResolvedValue({ id: "t1", worktreePath: "/wt/t1" } as any);
		// The pane ran on cl-2 with no conversation id: only a re-pick of cl-2 is no switch.
		vi.mocked(claudeResumePickTarget).mockReturnValueOnce({ sessionId: null, agentLatest: true, savedAccountId: "cl-2" });
		const { accounts } = await agentAccountHandlers.getClaudePickLaunches({ projectId: "a", taskId: "t1", resume: true });
		expect(accounts).toEqual({ "cl-2": { projectFolder: false, backend: null } });

		// With no saved account, a --continue switch that stays in the project folder is kept.
		vi.mocked(claudeResumePickTarget).mockReturnValueOnce({ sessionId: null, agentLatest: true, savedAccountId: undefined });
		const kept = await agentAccountHandlers.getClaudePickLaunches({ projectId: "a", taskId: "t1", resume: true });
		expect(Object.keys(kept.accounts)).toEqual(["cl-1"]);
	});
});
