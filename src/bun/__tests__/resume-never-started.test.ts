import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneSessionEntry, Project, Task } from "../../shared/types";

const restoreWindowSizing = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../data", () => ({ updateTask: vi.fn(), getTask: vi.fn(), updateTaskWith: vi.fn() }));
vi.mock("../pty-server", () => ({
	hasSession: vi.fn(() => false),
	destroySessionAwaited: vi.fn(),
	tmuxSessionExists: vi.fn(async () => true),
	listPaneIds: vi.fn(async () => ["%1"]),
	getPtyPort: vi.fn(() => 9999),
}));
vi.mock("../agents", () => ({
	isClaudeCommand: vi.fn((cmd: string) => cmd === "claude"),
	getAllAgents: vi.fn(async () => []),
	findConfig: vi.fn(() => undefined),
	resolveCommandForAgent: vi.fn(async () => ({ command: "claude --resume", extraEnv: {} })),
	buildResumeCommand: vi.fn(() => "claude --resume"),
	claudeLaunchKeepsProjectFolder: vi.fn(() => false),
}));
vi.mock("../agent-accounts", () => ({
	codexAccountIdForHome: vi.fn(() => "codex-acct"),
	defaultAccountPaths: vi.fn(() => ({ claudeHome: "/home/u/.claude" })),
	getActiveClaudeConfigDir: vi.fn(async (id: string | null) => (id ? `/accounts/${id}` : null)),
}));
vi.mock("../agent-transcripts", () => ({
	resolveResumableSessionIds: vi.fn((_wt: string, panes: Array<{ sessionId: string | null }>) =>
		panes.map((p) => ({ sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))),
	claudeConfigDirHasSession: vi.fn(() => true),
}));
vi.mock("../codex-task-selection", () => ({ chooseTaskCodexConversations: vi.fn(async () => new Map()), claimCodexChoices: vi.fn(async () => undefined) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../ops-worktree", () => ({ resolveLaunchProject: vi.fn(async (p: Project) => p), rootProjectFor: vi.fn((p: Project) => p) }));
const resumeOpenCode = vi.hoisted(() => ({
	prepare: vi.fn(async () => ({ command: "opencode --server http://127.0.0.1 --session ses-extra", sessionId: "ses-extra", passwordEnv: { OPENCODE_PASSWORD: "private", OPENCODE_SERVER_PASSWORD: "private" } })),
	stop: vi.fn(async () => undefined),
	killPane: vi.fn(async () => undefined),
}));
vi.mock("../tmux", () => ({ DEFAULT_TMUX_SOCKET: "dev3", taskSessionName: (id: string) => `dev3-${id}`, tmux: { killSession: vi.fn(), killPane: resumeOpenCode.killPane } }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: resumeOpenCode.prepare,
	stopOpenCodeServer: resumeOpenCode.stop,
	stopOpenCodeServers: vi.fn(),
	writeOpenCodeLaunchScript: vi.fn(async () => undefined),
}));
vi.mock("../temp-paths", () => ({ dev3TaskTempPath: (_id: string, name: string) => `/tmp/${name}` }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../native-task-panes", () => ({ nativeTaskPaneCommandsStrict: vi.fn(), nativeTaskPanesAlive: vi.fn(), stopNativeTaskPanes: vi.fn() }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({ taskMainAgentLiveness: vi.fn(), taskLeftWithIdleShells: vi.fn(async () => false) }));
vi.mock("../extra-agent-split", () => ({
	splitExtraAgentPane: vi.fn(async () => ({ backend: "tmux", paneId: "%2" })),
	giveWindowRoom: vi.fn(async () => restoreWindowSizing),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({
	generatedScriptLaunch: vi.fn(() => ({ executable: "bash", argv: [] })),
	getPushMessage: vi.fn(() => null),
	buildCmdScript: vi.fn(() => "script"),
	writeLaunchScript: vi.fn(),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../rpc-handlers/tmux-pty/task-launch", () => ({
	launchTaskPty: vi.fn(async () => undefined),
	ensureAgentTrust: vi.fn(),
	forgetClosedAgentPanes: vi.fn(async () => undefined),
	applyAgentHooksToCommand: vi.fn(async (_wt: string, _base: string, cmd: string) => cmd),
	notifyStaleAccountDropped: vi.fn(),
	openCodeServerEnv: vi.fn((_project: unknown, _task: unknown, _worktree: string, env: Record<string, string>) => env),
}));
vi.mock("../rpc-handlers/tmux-pty/task-state", () => ({
	findTaskAcrossProjects: vi.fn(),
	markTerminalAttached: vi.fn(),
	wakeIfHibernated: vi.fn(),
}));

import * as data from "../data";
import { chooseTaskCodexConversations, claimCodexChoices } from "../codex-task-selection";
import { launchTaskPty } from "../rpc-handlers/tmux-pty/task-launch";
import { findTaskAcrossProjects } from "../rpc-handlers/tmux-pty/task-state";
import { ResumeUnavailableError, resumeTaskSession } from "../rpc-handlers/tmux-pty/resume";
import { resolveResumableSessionIds } from "../agent-transcripts";
import * as pty from "../pty-server";
import { splitExtraAgentPane } from "../extra-agent-split";
import * as agents from "../agents";

const project = { id: "p1", name: "P", path: "/repo" } as Project;
const mainPane: PaneSessionEntry = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "c", sessionId: "never-created", accountId: "acct-old" };
const extraPane: PaneSessionEntry = { agentCmd: "codex", agentId: "builtin-codex", configId: "x", sessionId: "s-codex", accountId: "codex-acct" };
const failure = (overrides: Partial<NonNullable<Task["launchFailure"]>> = {}) =>
	({ exitCode: 2, at: "2026-11-19T10:00:00Z", output: null, neverStarted: true, sessionId: "never-created", ...overrides });

function arrange(extra: Partial<Task> = {}): Task {
	const task = { id: "t1", seq: 3, status: "in-progress", worktreePath: "/wt", description: "Fix the login bug", sessionState: { panes: [mainPane] }, ...extra } as Task;
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task, project } as never);
	vi.mocked(data.getTask).mockResolvedValue({ ...task, sessionState: { panes: [{ ...mainPane, sessionId: "fresh-id", paneId: "%9" }] } });
	return task;
}

const mainLaunch = () => vi.mocked(launchTaskPty).mock.calls[0];
const launchOpts = () => mainLaunch()[7] as { sessionId?: string; accountId?: string | null; freshSessionId?: string; freshWithTaskPrompt?: boolean };
const sessionStateWrites = () => vi.mocked(data.updateTask).mock.calls.filter(([, , updates]) => "sessionState" in updates);

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
	resumeOpenCode.prepare.mockClear();
	resumeOpenCode.stop.mockClear();
	resumeOpenCode.killPane.mockClear();
});

describe("first launch ended before a conversation was created", () => {
	it("resume starts the agent fresh with the original prompt, in the same task, worktree, config and account", async () => {
		arrange({ launchFailure: failure() });
		const outcome = await resumeTaskSession("t1");

		expect(launchTaskPty).toHaveBeenCalledTimes(1);
		const [, launchedTask, worktree, agentId, configId, runSetup, resume] = mainLaunch();
		expect(launchedTask.id).toBe("t1");
		expect([worktree, agentId, configId, runSetup, resume]).toEqual(["/wt", "builtin-claude", "c", false, true]);
		expect(launchOpts()).toMatchObject({ accountId: "acct-old", freshWithTaskPrompt: true });
		expect(launchOpts().sessionId).toBeUndefined();
		expect(launchOpts().freshSessionId).toEqual(expect.any(String));
		expect(sessionStateWrites()).toHaveLength(0);
		expect(outcome).toMatchObject({
			kind: "resumed",
			result: { panes: [{ index: 0, mode: "fresh-session", status: "resumed", storedSessionId: "never-created", detail: expect.stringContaining("launched fresh with the task prompt") }] },
		});
	});

	it("rolls back a V2 extra pane when its resumed owner cannot be persisted", async () => {
		const savedExtra: PaneSessionEntry = {
			agentCmd: "opencode",
			agentId: "builtin-opencode",
			configId: "v2",
			agentFamily: "opencode",
			sessionId: "ses-extra",
		};
		const task = arrange({ launchFailure: failure(), sessionState: { panes: [mainPane, savedExtra] } });
		vi.mocked(data.getTask).mockResolvedValue({ ...task, sessionState: { panes: [mainPane, savedExtra] } });
		vi.mocked(data.updateTaskWith).mockRejectedValueOnce(new Error("disk write failed"));
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValue({
			command: "opencode",
			extraEnv: {},
			agent: { id: "builtin-opencode", baseCommand: "opencode" },
			agentFamily: "opencode",
			openCodeLaunch: { sessionId: "ses-extra", additionalArgs: [] },
		} as never);

		const outcome = await resumeTaskSession("t1");

		expect(resumeOpenCode.prepare).toHaveBeenCalledTimes(1);
		expect(resumeOpenCode.killPane).toHaveBeenCalledWith("%2", { socket: "dev3" });
		expect(resumeOpenCode.stop).toHaveBeenCalledWith("t1", "ses-extra");
		expect(outcome.kind).toBe("resumed");
		if (outcome.kind !== "resumed") throw new Error("Expected the saved task to resume.");
		expect(outcome.result.panes[1]).toMatchObject({ index: 1, status: "failed", detail: expect.stringContaining("disk write failed") });
	});

	it("does not apply when the agent had started and then crashed", async () => {
		arrange({ launchFailure: failure({ neverStarted: false }) });
		await resumeTaskSession("t1");
		expect(launchOpts()).toMatchObject({ sessionId: "never-created" });
		expect(launchOpts().freshWithTaskPrompt).toBeUndefined();
	});
});

describe("conversation history that cannot be read", () => {
	it("refuses the resume, launches nothing and leaves the saved conversation bound", async () => {
		arrange({ sessionState: { panes: [mainPane, extraPane] } });
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([
			{ sessionId: "never-created", substituted: false, startFresh: false, verified: false, unreadable: { dir: "/home/u/.claude/projects/-wt", code: "EACCES" } },
			{ sessionId: "s-codex", substituted: false, startFresh: false, verified: true },
		]);
		const error = await resumeTaskSession("t1").catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ResumeUnavailableError);
		expect((error as ResumeUnavailableError).reason).toBe("history-unreadable");
		expect((error as Error).message).toBe(
			"Cannot read this task's conversation history (/home/u/.claude/projects/-wt: EACCES). The task stays bound to conversation never-cr. Restore access and resume again, or choose Start fresh for a new conversation.",
		);
		expect(launchTaskPty).not.toHaveBeenCalled();
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(data.updateTask).not.toHaveBeenCalled();
	});
});

describe("a refused resume changes nothing saved", () => {
	it("leaves a mixed Claude/Codex task's saved panes byte-identical when the Claude history cannot be read", async () => {
		const chosenId = "00000000-0000-4000-8000-0000c0de1083";
		const real = await vi.importActual<typeof import("../codex-task-selection")>("../codex-task-selection");
		const task = arrange({ sessionState: { panes: [mainPane, { ...extraPane, sessionId: null }] } });
		// The row on disk is not the in-memory task object the resume rewrites.
		let persisted: Task = structuredClone(task);
		// The in-memory board the real claim writes to, like the tasks file.
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = mutator(persisted);
			persisted = { ...persisted, ...updates };
			return { task: persisted, result };
		}) as never);
		vi.mocked(claimCodexChoices).mockImplementation(real.claimCodexChoices);
		// The selector picks the pane's worktree conversation; `persist: true` would claim it right away.
		const choices = new Map([[1, { sessionId: chosenId, codexHome: "/fixture/codex" }]]);
		vi.mocked(chooseTaskCodexConversations).mockImplementationOnce((async (project: Project, t: Task, panes: PaneSessionEntry[], _intent: unknown, options: { persist: boolean; onDisk?: PaneSessionEntry[] }) => {
			if (options.persist) await real.claimCodexChoices(project, t, options.onDisk ?? panes, panes, choices);
			return choices;
		}) as never);
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([
			{ sessionId: "never-created", substituted: false, startFresh: false, verified: false, unreadable: { dir: "/fixture/claude", code: "EACCES" } },
			{ sessionId: chosenId, substituted: false, startFresh: false, verified: true },
		]);
		const before = JSON.stringify(persisted.sessionState);

		await expect(resumeTaskSession("t1")).rejects.toMatchObject({ reason: "history-unreadable" });

		expect(launchTaskPty).not.toHaveBeenCalled();
		expect(JSON.stringify(persisted.sessionState)).toBe(before);
		vi.mocked(claimCodexChoices).mockImplementation(async () => undefined);
	});
});

describe("refuseLive and the shell a dead agent left", () => {
	it("leaves a terminal in use alone", async () => {
		arrange();
		await expect(resumeTaskSession("t1", { refuseLive: true })).resolves.toMatchObject({ kind: "already-running" });
		expect(launchTaskPty).not.toHaveBeenCalled();
	});
});
