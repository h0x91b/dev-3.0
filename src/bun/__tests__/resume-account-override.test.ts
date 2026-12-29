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
	installPaneHooks: vi.fn(async () => {}),
	refreshStalePaneHooks: vi.fn(async () => {}),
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
vi.mock("../tmux", () => ({ DEFAULT_TMUX_SOCKET: "dev3", taskSessionName: (id: string) => `dev3-${id}`, tmux: { killSession: vi.fn(async () => undefined) } }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: vi.fn(),
	stopOpenCodeServer: vi.fn(async () => undefined),
	stopOpenCodeServers: vi.fn(async () => undefined),
	writeOpenCodeLaunchScript: vi.fn(async () => undefined),
}));
vi.mock("../task-aux-panes", () => ({ openTaskPaneInNamedWindow: vi.fn(async () => ({ backend: "tmux", paneId: "%30" })) }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../native-task-panes", () => ({ nativeTaskPaneCommandsStrict: vi.fn(), nativeTaskPanesAlive: vi.fn(), stopNativeTaskPanes: vi.fn() }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({ taskMainAgentLiveness: vi.fn(), taskLeftWithIdleShells: vi.fn(async () => false) }));
vi.mock("../extra-agent-split", () => ({
	splitExtraAgentPane: vi.fn(async () => ({ backend: "tmux", paneId: "%2" })),
	giveWindowRoom: vi.fn(async () => restoreWindowSizing),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({
	getPushMessage: vi.fn(() => null),
	buildCmdScript: vi.fn(() => "script"),
	writeLaunchScript: vi.fn(),
	generatedScriptLaunch: vi.fn((script: string) => ({ executable: "/bin/bash", argv: [script] })),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../rpc-handlers/tmux-pty/task-launch", () => ({
	launchTaskPty: vi.fn(async () => undefined),
	ensureAgentTrust: vi.fn(),
	forgetClosedAgentPanes: vi.fn(async () => undefined),
	applyAgentHooksToCommand: vi.fn(async (_wt: string, _base: string, cmd: string) => cmd),
	notifyStaleAccountDropped: vi.fn(),
}));
vi.mock("../rpc-handlers/tmux-pty/task-state", () => ({
	findTaskAcrossProjects: vi.fn(),
	markTerminalAttached: vi.fn(),
	wakeIfHibernated: vi.fn(),
}));

import * as data from "../data";
import * as agents from "../agents";
import { claudeConfigDirHasSession } from "../agent-transcripts";
import { chooseTaskCodexConversations } from "../codex-task-selection";
import { launchTaskPty } from "../rpc-handlers/tmux-pty/task-launch";
import { findTaskAcrossProjects, wakeIfHibernated } from "../rpc-handlers/tmux-pty/task-state";
import { claudeResumePickTarget, resumeTaskSession } from "../rpc-handlers/tmux-pty/resume";
import { resolveResumableSessionIds } from "../agent-transcripts";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";

const project = { id: "p1", name: "P", path: "/repo" } as Project;
const claudePane: PaneSessionEntry = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "c", sessionId: "s-claude", accountId: "acct-old" };
const codexPane: PaneSessionEntry = { agentCmd: "codex", agentId: "builtin-codex", configId: "x", sessionId: "s-codex", accountId: "codex-acct" };

function arrange(panes: PaneSessionEntry[], extra: Partial<Task> = {}): Task {
	const task = { id: "t1", seq: 3, status: "in-progress", worktreePath: "/wt", hibernated: true, sessionState: { panes }, ...extra } as Task;
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task, project } as never);
	vi.mocked(data.getTask).mockResolvedValue(task);
	return task;
}

const launchedAccount = () => (vi.mocked(launchTaskPty).mock.calls[0][7] as { accountId?: string | null }).accountId;

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
	vi.mocked(claudeConfigDirHasSession).mockReturnValue(true);
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	vi.mocked(agents.claudeLaunchKeepsProjectFolder).mockReturnValue(false);
});

describe("resume of a foreign-code task", () => {
	const launchOptions = async (extra: Partial<Task>) => {
		vi.mocked(agents.resolveCommandForAgent).mockClear();
		arrange([codexPane, { ...claudePane, main: false, sessionId: "s-extra" }], extra);
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId: "s-codex", codexHome: "/codex-home" }]]) as never);
		await resumeTaskSession("t1");
		return vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];
	};

	it("tells the launch so, and leaves it out for an ordinary task", async () => {
		expect(await launchOptions({ foreignCode: true })).toMatchObject({ foreignCode: true, setupPending: false });
		expect(await launchOptions({})).not.toHaveProperty("foreignCode");
	});
});

describe("resume with an account override", () => {
	it("launches the Claude main pane on the chosen account and pins it on the task", async () => {
		arrange([claudePane]);
		const outcome = await resumeTaskSession("t1", { accountId: "acct-new" });
		expect(launchedAccount()).toBe("acct-new");
		expect(data.updateTask).toHaveBeenCalledWith(project, "t1", { accountId: "acct-new" });
		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [expect.objectContaining({ accountId: "acct-new" })] } });
	});

	it("refuses, before waking anything, an account that cannot see the conversation — keeping its folder out of the message", async () => {
		arrange([claudePane]);
		vi.mocked(claudeConfigDirHasSession).mockReturnValue(false);
		const err = await resumeTaskSession("t1", { accountId: "acct-split" }).catch((e: Error) => e);
		expect(err).toMatchObject({ reason: "account-cannot-see-conversation" });
		// The refusal reaches toasts and other agents.
		expect((err as Error).message).not.toContain("/accounts/acct-split");
		expect(claudeConfigDirHasSession).toHaveBeenCalledWith("/accounts/acct-split", "s-claude");
		expect(wakeIfHibernated).not.toHaveBeenCalled();
		expect(launchTaskPty).not.toHaveBeenCalled();
	});

	it("refuses a Claude pane with no conversation id: --continue would open the other account's latest, even onto the project login", async () => {
		arrange([{ ...claudePane, sessionId: null }]);
		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);
		await expect(resumeTaskSession("t1", { accountId: "acct-new" })).rejects.toMatchObject({ reason: "account-cannot-see-conversation" });
		expect(launchTaskPty).not.toHaveBeenCalled();

		vi.mocked(resolveResumableSessionIds).mockReturnValueOnce([{ sessionId: null, substituted: false, startFresh: false, verified: false }]);
		vi.mocked(agents.claudeLaunchKeepsProjectFolder).mockReturnValue(true);
		await expect(resumeTaskSession("t1", { accountId: "acct-project-login" })).rejects.toMatchObject({ reason: "account-cannot-see-conversation" });
	});

	it("refuses to join a resume already running instead of dropping the account pick", async () => {
		arrange([claudePane]);
		let release!: () => void;
		vi.mocked(launchTaskPty).mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(undefined); }));
		const first = resumeTaskSession("t1");
		await vi.waitFor(() => expect(launchTaskPty).toHaveBeenCalled());
		await expect(resumeTaskSession("t1", { accountId: "acct-new" })).rejects.toThrow("already running");
		release();
		await first;
	});
});

describe("claudeResumePickTarget", () => {
	it("lets the main pane adopt an orphan only in a folder the task owns, never a sibling task's in a shared one", () => {
		const lastResolvedPanes = () => vi.mocked(resolveResumableSessionIds).mock.lastCall![1];
		const mainPaneAdoptsOrphan = () => lastResolvedPanes()[0].adoptsOrphan;
		claudeResumePickTarget(project, arrange([claudePane]));
		expect(mainPaneAdoptsOrphan()).toBe(true);
		claudeResumePickTarget({ ...project, gitWorkflow: false } as Project, arrange([claudePane]));
		expect(mainPaneAdoptsOrphan()).toBe(false);
	});
});
