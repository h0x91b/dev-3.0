import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingAgent, Project } from "../../shared/types";

const { resolveProjectEnv, loadSettings, loadProjects, loadTasks, getAllAgents, resolveClaudePickLaunch, claudeAccountRegistered, spawn } = vi.hoisted(() => ({
	resolveProjectEnv: vi.fn(),
	loadSettings: vi.fn(),
	loadProjects: vi.fn(),
	loadTasks: vi.fn(),
	getAllAgents: vi.fn(),
	resolveClaudePickLaunch: vi.fn(),
	claudeAccountRegistered: vi.fn(),
	spawn: vi.fn(),
}));
vi.mock("../repo-config", () => ({ resolveProjectEnv }));
vi.mock("../settings", () => ({ loadSettings }));
vi.mock("../data", () => ({ loadProjects, loadTasks }));
vi.mock("../spawn", () => ({ spawn }));
vi.mock("../agent-accounts", () => ({ claudeAccountRegistered }));
vi.mock("../agents", () => ({
	getAllAgents,
	resolveClaudePickLaunch,
	findConfig: (agent: CodingAgent, configId: string | null | undefined) => agent.configurations.find((c) => c.id === configId),
	isClaudeCommand: (cmd: string, family?: string) => (family ?? cmd) === "claude",
}));

import { claudeFolderNotice, claudeKeychainService, keychainHasItem, type LoginProbe } from "../claude-folder-notice";

const project = { id: "p1", name: "web", path: "/work/web" } as Project;
const agents = [
	{ id: "claude", baseCommand: "claude", configurations: [{ id: "c", name: "c" }, { id: "own-dir", name: "own", envVars: { CLAUDE_CONFIG_DIR: "/x/.claude" } }] },
	{ id: "codex", baseCommand: "codex", configurations: [{ id: "c", name: "c" }] },
] as unknown as CodingAgent[];

function probe(over: Partial<LoginProbe> = {}): LoginProbe {
	return { platform: "linux", fileExists: () => false, keychainHasItem: async () => false, loginGitState: async () => "out-of-git", ...over };
}

beforeEach(() => {
	resolveProjectEnv.mockReset();
	loadSettings.mockReset().mockResolvedValue({});
	loadProjects.mockReset();
	loadTasks.mockReset();
	getAllAgents.mockReset().mockResolvedValue(agents);
	claudeAccountRegistered.mockReset().mockReturnValue(true);
	spawn.mockReset();
	// The launch keeps a pinned folder unless an account (or the system login) is picked; Auto is no pick.
	resolveClaudePickLaunch.mockReset().mockImplementation(async (accountId: string | null | undefined, launch: { projectEnv: Record<string, string> }) => {
		const noPick = accountId === undefined || accountId === "auto";
		return { projectFolder: !!launch.projectEnv.CLAUDE_CONFIG_DIR && noPick, keepsProjectBackend: noPick };
	});
});

describe("claudeKeychainService", () => {
	it("suffixes the first 8 hex chars of sha256 over the exact CLAUDE_CONFIG_DIR value", () => {
		expect(claudeKeychainService("/Users/me/repo/.claude")).toBe("Claude Code-credentials-104e7cbd");
	});
});

describe("claudeFolderNotice", () => {
	it("reports a pin git would not ignore as refused off macOS, as the launch drops it", async () => {
		resolveProjectEnv.mockResolvedValue({ CLAUDE_CONFIG_DIR: "/work/web/.claude" });
		const loginGitState = vi.fn(async () => "exposed" as const);
		expect(await claudeFolderNotice(project, probe({ loginGitState }))).toEqual({ state: "refused", dir: "/work/web/.claude", reason: "exposed" });
		expect(loginGitState).toHaveBeenCalledWith("/work/web/.claude");
		expect(await claudeFolderNotice(project, probe({ platform: "darwin", loginGitState }))).toEqual({ state: "no-login", dir: "/work/web/.claude" });
	});
});

describe("keychainHasItem", () => {
	it("gives up after the timeout and kills the lookup, so add never waits on an unlock dialog", async () => {
		vi.useFakeTimers();
		try {
			const kill = vi.fn();
			spawn.mockReturnValue({ exited: new Promise(() => {}), kill });
			const answer = keychainHasItem("svc", 2000);
			await vi.advanceTimersByTimeAsync(2000);
			expect(await answer).toBe(false);
			expect(kill).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

