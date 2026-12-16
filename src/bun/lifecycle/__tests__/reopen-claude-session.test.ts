/**
 * Reopening a Claude task resumes the conversation its main pane recorded. In a folder
 * other tasks share, `--continue` would open a sibling task's newest conversation, so a
 * lost one starts fresh instead. Drives the REAL `prepareTask` through the REAL executor.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";
import type { LifecycleEffect } from "../effects";
import type { LifecycleExecutionContext } from "../executor";

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("node:fs", () => ({ existsSync: vi.fn(() => true) }));
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(async () => undefined), rm: vi.fn(async () => undefined) }));

const clonePaths = vi.fn(async () => [] as unknown[]);
const chooseTaskCodexConversations = vi.fn(async (..._args: unknown[]) => new Map());
const resolveResumableSessionIds = vi.fn((..._args: unknown[]): unknown => undefined);
vi.mock("../../agent-transcripts", () => ({ resolveResumableSessionIds: (...args: unknown[]) => resolveResumableSessionIds(...args) }));
vi.mock("../../codex-task-selection", () => ({ chooseTaskCodexConversations: (...args: unknown[]) => chooseTaskCodexConversations(...args) }));
vi.mock("../../cow-clone", () => ({ clonePaths: (...args: unknown[]) => clonePaths(...(args as [])) }));

vi.mock("../../data", () => ({
	updateTask: vi.fn(async (_project: Project, id: string, updates: Partial<Task>) => ({ id, ...updates })),
	deleteTask: vi.fn(async () => undefined),
}));
vi.mock("../../git", () => ({
	createWorktree: vi.fn(async () => ({ worktreePath: "/tmp/wt", branchName: "feat/x" })),
	applySparseCheckout: vi.fn(async () => undefined),
	taskDir: vi.fn(() => "/managed/task"),
	virtualWorkDir: vi.fn(() => "/managed/ops"),
}));
vi.mock("../../paths", () => ({ DEV3_HOME: "/home/.dev3.0", OPS_DIR: "/home/.dev3.0/ops" }));
vi.mock("../../port-pool", () => ({ releasePorts: vi.fn(), getPortAssignments: vi.fn(() => []) }));
vi.mock("../../preparation-runtime", () => ({
	assertTaskPreparationActive: vi.fn(),
	markTaskPreparationCancelled: vi.fn(),
	reportCurrentPreparationStage: vi.fn(async () => undefined),
	withTaskPreparationRunId: vi.fn(async (
		_taskId: string,
		_label: string,
		_runId: string,
		fn: () => Promise<unknown>,
	) => fn()),
}));
vi.mock("../../pty-server", () => ({ destroySession: vi.fn(), destroyNativeTaskSession: vi.fn() }));
vi.mock("../../repo-config", () => ({ resolveProjectConfig: vi.fn(async (p: Project) => p) }));
const settings = { defaultAgentId: "builtin-claude", defaultConfigId: "claude-default" };
vi.mock("../../settings", () => ({ loadSettingsSync: vi.fn(() => settings) }));
const agentOf = (id: string, baseCommand: string) => ({ id, baseCommand, configurations: [{ id: `${id}-default` }] });
const claudeSessionAgents = [agentOf("builtin-claude", "claude"), agentOf("claude-work", "claude"), agentOf("builtin-codex", "codex"), agentOf("builtin-gemini", "gemini")];
vi.mock("../../agents", () => ({
	getAllAgents: vi.fn(async () => claudeSessionAgents),
	getAllAgentsWithStoreState: vi.fn(async () => ({ agents: claudeSessionAgents, storeUnreadable: false })),
	findConfig: vi.fn((agent: { configurations: unknown[] }) => agent.configurations[0]),
}));
vi.mock("../../shell-env", () => ({ getUserShell: vi.fn(() => "/bin/zsh") }));
vi.mock("../../spawn", () => ({ spawn: vi.fn(() => ({ exited: Promise.resolve(0) })) }));
vi.mock("../../temp-paths", () => ({ dev3TaskTempPath: vi.fn(() => "/tmp/dev3/task"), dev3TempPath: vi.fn((name: string) => `/tmp/${name}`) }));
vi.mock("../../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	activeTmuxConfigPath: vi.fn(() => "/tmp/dev3.tmux.conf"),
	cleanupSessionName: vi.fn(() => "dev3-cleanup"),
	tmux: { killSession: vi.fn(), spawnAttachedSession: vi.fn() },
}));
vi.mock("../../rpc-handlers/tmux-pty", async () => {
	const actual = await vi.importActual<typeof import("../../rpc-handlers/tmux-pty/resume")>("../../rpc-handlers/tmux-pty/resume");
	return {
		cleanupTaskTmuxState: vi.fn(),
		killDevServerSession: vi.fn(),
		launchColumnAgent: vi.fn(),
		launchTaskPty: vi.fn(async () => undefined),
		// The real target resolution, so the shared-folder rule runs against the mocked transcripts.
		resolveResumeTargets: actual.resolveResumeTargets,
		savedAgentVerdict: actual.savedAgentVerdict,
		restoreReopenedExtraPanes: vi.fn(async () => undefined),
		agentOfLegacyPane: vi.fn(async () => null),
	};
});
vi.mock("../../rpc-handlers/settings-config", () => ({
	resolveOperationalProjectConfig: vi.fn(async (p: Project) => ({ ...p, devScript: "", portCount: 0 })),
}));

const pushMessage = vi.fn();
vi.mock("../../rpc-handlers/shared", () => ({
	buildScriptRunnerCommand: vi.fn(() => "/bin/zsh /tmp/run"),
	buildTaskLifecycleEnv: vi.fn(() => ({})),
	getPushMessage: () => pushMessage,
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	notifyWatchedTaskEvent: vi.fn(),
	notifyWatchedTaskStatusChange: vi.fn(),
	pushCliAttention: vi.fn(),
}));

import * as data from "../../data";
import { launchTaskPty } from "../../rpc-handlers/tmux-pty";
import { executeLifecycleEffect } from "../executor";

const TASK_ID = "aabbccdd-1111-2222-3333-444444444444";
const OWN = "00000000-0000-4000-8000-00000000a11c";

const worktreeProject = { id: "proj-1", name: "Project", path: "/repo", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", clonePaths: [], createdAt: "2026-07-01T00:00:00.000Z" } as unknown as Project;
const sharedProject = { ...worktreeProject, gitWorkflow: false } as unknown as Project;
const claudePane = { agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: OWN };

function task(overrides: Partial<Task> = {}): Task {
	return { id: TASK_ID, seq: 1, projectId: "proj-1", title: "Task", description: "Task", status: "completed", baseBranch: "main", agentId: "builtin-claude", configId: "claude-default", sessionState: { panes: [claudePane] }, ...overrides } as unknown as Task;
}

function context(project: Project, sourceTask: Task): LifecycleExecutionContext {
	return {
		project,
		sourceTask,
		task: sourceTask,
		stateTask: sourceTask,
		hooks: { processInline: vi.fn(async () => sourceTask), dispatchFollowUp: vi.fn(async () => sourceTask), runDetached: vi.fn() },
	} as unknown as LifecycleExecutionContext;
}

const reopen = (launch?: { agentId: string; configId: string }): LifecycleEffect => ({
	type: "prepareTask",
	runId: "run-1",
	awaitCompletion: true,
	columnReserved: false,
	isReopen: true,
	successPatch: "activation",
	origin: { status: "completed", customColumnId: null },
	target: { status: "in-progress", customColumnId: null },
	onError: "abort",
	...(launch ? { launch: { label: "reopen", ...launch } } : {}),
}) as unknown as LifecycleEffect;

const lastLaunch = () => { const calls = vi.mocked(launchTaskPty).mock.calls; return calls[calls.length - 1]!; };
const launchDir = () => lastLaunch()[2];
const launchResumes = () => lastLaunch()[6];
const launchAgent = () => [lastLaunch()[3], lastLaunch()[4]];
const launchOpts = () => lastLaunch()[7] as { sessionId?: string; freshSessionId?: string };

beforeEach(() => {
	vi.clearAllMocks();
	settings.defaultAgentId = "builtin-claude";
	vi.mocked(data.updateTask).mockImplementation(async (_p, id, updates) => ({ id, ...updates }) as unknown as Task);
});

describe("reopen of a Claude task in a shared folder", () => {
	it("resumes its own recorded conversation by id, never the folder's newest", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: OWN, substituted: false, startFresh: false, verified: true }]);

		await executeLifecycleEffect(reopen(), context(sharedProject, task()));

		expect(resolveResumableSessionIds).toHaveBeenCalledWith("/repo", [expect.objectContaining({ sessionId: OWN, adoptsOrphan: false })]);
		expect(launchDir()).toBe("/repo");
		expect(launchResumes()).toBe(true);
		expect(launchOpts()).toMatchObject({ sessionId: OWN });
		expect(launchOpts()).not.toHaveProperty("freshSessionId");
	});

	it("starts a fresh conversation when its own is gone, instead of continuing a sibling's", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: null, substituted: true, startFresh: true, verified: false }]);

		await executeLifecycleEffect(reopen(), context(sharedProject, task()));

		const opts = launchOpts();
		expect(opts.sessionId).toBeUndefined();
		expect(opts.freshSessionId).toMatch(/^[0-9a-f-]{36}$/);
		expect(launchResumes()).toBe(true);
	});

	it("starts fresh, never `--continue`, when the history cannot tell this task's conversation and none is recorded", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);

		await executeLifecycleEffect(reopen(), context(sharedProject, task({ sessionState: { panes: [{ ...claudePane, sessionId: null }] } } as Partial<Task>)));

		expect(launchOpts().sessionId).toBeUndefined();
		expect(launchOpts().freshSessionId).toMatch(/^[0-9a-f-]{36}$/);
	});

	it("starts fresh when no conversation id was ever recorded", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: null, substituted: false, startFresh: true, verified: false }]);

		await executeLifecycleEffect(reopen(), context(sharedProject, task({ sessionState: { panes: [{ ...claudePane, sessionId: null }] } } as Partial<Task>)));

		expect(launchOpts().freshSessionId).toBeTruthy();
	});

	it("keeps the saved main on its own agent and conversation when the reopen names another Claude agent", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: OWN, substituted: false, startFresh: false, verified: true }]);

		await executeLifecycleEffect(reopen({ agentId: "claude-work", configId: "claude-work-default" }), context(sharedProject, task()));

		expect(launchAgent()).toEqual(["builtin-claude", "claude-default"]);
		expect(resolveResumableSessionIds).toHaveBeenCalledWith("/repo", [expect.objectContaining({ sessionId: OWN, adoptsOrphan: false })]);
		expect(launchOpts()).toMatchObject({ sessionId: OWN });
		expect(launchOpts()).not.toHaveProperty("freshSessionId");
	});

	it("starts the saved main on a new conversation of its own agent when that conversation is gone", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: null, substituted: true, startFresh: true, verified: false }]);

		await executeLifecycleEffect(reopen({ agentId: "claude-work", configId: "claude-work-default" }), context(sharedProject, task()));

		expect(launchAgent()).toEqual(["builtin-claude", "claude-default"]);
		expect(launchOpts().sessionId).toBeUndefined();
		expect(launchOpts().freshSessionId).toMatch(/^[0-9a-f-]{36}$/);
	});

	it("keeps the saved Claude main when the default agent is no longer Claude", async () => {
		settings.defaultAgentId = "builtin-codex";
		resolveResumableSessionIds.mockReturnValue([{ sessionId: OWN, substituted: false, startFresh: false, verified: true }]);

		await executeLifecycleEffect(reopen(), context(sharedProject, task({ agentId: undefined, configId: undefined } as Partial<Task>)));

		expect(launchAgent()).toEqual(["builtin-claude", "claude-default"]);
		expect(launchOpts()).toMatchObject({ sessionId: OWN });
	});

	it("keeps the saved Claude main when the reopen names a non-Claude agent", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: OWN, substituted: false, startFresh: false, verified: true }]);

		await executeLifecycleEffect(reopen({ agentId: "builtin-gemini", configId: "gemini-default" }), context(sharedProject, task()));

		expect(launchAgent()).toEqual(["builtin-claude", "claude-default"]);
		expect(launchOpts()).toMatchObject({ sessionId: OWN });
		expect(launchOpts()).not.toHaveProperty("freshSessionId");
	});
});

describe("reopen of a Claude task in its own worktree", () => {
	it("resumes its recorded conversation by id", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: OWN, substituted: false, startFresh: false, verified: true }]);

		await executeLifecycleEffect(reopen(), context(worktreeProject, task()));

		expect(resolveResumableSessionIds).toHaveBeenCalledWith("/tmp/wt", [expect.objectContaining({ adoptsOrphan: true })]);
		expect(launchOpts()).toMatchObject({ sessionId: OWN });
	});

	it("resumes the saved main's own conversation on its own agent when the reopen names another Claude agent", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: OWN, substituted: false, startFresh: false, verified: true }]);

		await executeLifecycleEffect(reopen({ agentId: "claude-work", configId: "claude-work-default" }), context(worktreeProject, task()));

		expect(launchAgent()).toEqual(["builtin-claude", "claude-default"]);
		expect(launchOpts()).toMatchObject({ sessionId: OWN });
		expect(launchOpts()).not.toHaveProperty("freshSessionId");
	});

	it("keeps the agent's own latest when nothing resolves: the worktree holds only this task's conversations", async () => {
		resolveResumableSessionIds.mockReturnValue([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);

		await executeLifecycleEffect(reopen(), context(worktreeProject, task()));

		expect(launchOpts().sessionId).toBeUndefined();
		expect(launchOpts()).not.toHaveProperty("freshSessionId");
		expect(launchResumes()).toBe(true);
	});
});
