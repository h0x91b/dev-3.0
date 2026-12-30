import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAutoClock } from "../../../test-auto-clock";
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
	getAllAgents: vi.fn(async () => [
		{ id: "builtin-claude", baseCommand: "claude", configurations: [] },
		{ id: "builtin-codex", baseCommand: "codex", configurations: [] },
		{ id: "builtin-agy", baseCommand: "agy", configurations: [] },
	]),
	findConfig: vi.fn(() => undefined),
	resolveCommandForAgent: vi.fn(async (agentId: string) => ({ command: `${agentId} --resume`, extraEnv: {} })),
	buildResumeCommand: vi.fn(() => "claude --resume"),
	claudeLaunchKeepsProjectFolder: vi.fn(() => false),
	getAllAgentsWithStoreState: vi.fn(),
}));
vi.mock("../auto-selector", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../auto-selector")>();
	return { ...actual, releaseAutoReservation: vi.fn(actual.releaseAutoReservation) };
});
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
vi.mock("../codex-task-selection", () => ({
	CodexSelectionRefusal: class extends Error {
		constructor(readonly kind: string, message: string) {
			super(message);
		}
	},
	chooseTaskCodexConversations: vi.fn(async () => new Map()),
	claimCodexChoices: vi.fn(async () => undefined),
	isCodexPane: vi.fn((pane: { agentCmd: string }) => pane.agentCmd === "codex"),
}));
const openCode = vi.hoisted(() => ({ prepared: 0 }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: vi.fn(async () => {
		const sessionId = `ses_${++openCode.prepared}`;
		return { command: `opencode --session ${sessionId}`, sessionId, passwordEnv: { OPENCODE_PASSWORD: "private" } };
	}),
	stopOpenCodeServer: vi.fn(async () => undefined),
	stopOpenCodeServers: vi.fn(async () => undefined),
	writeOpenCodeLaunchScript: vi.fn(async () => undefined),
}));
vi.mock("../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn(() => ({})) }));
vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../ops-worktree", () => ({ resolveLaunchProject: vi.fn(async (p: Project) => p), rootProjectFor: vi.fn((p: Project) => p) }));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	isNoTmuxServerError: () => false,
	PANE_SESSION_COMMAND_FORMAT: "session-command-format",
	PANE_START_COMMAND_FORMAT: "start-command-format",
	taskSessionName: (id: string) => `dev3-${id}`,
	tmux: { listPanes: vi.fn(async () => []), killPane: vi.fn(async () => undefined), killSession: vi.fn(async () => undefined) },
}));
vi.mock("../launch-script-paths", () => ({
	launchRunScriptPath: vi.fn((taskId: string) => `/tmp/${taskId}-run.sh`),
	setupAgentScriptPath: vi.fn((taskId: string) => `/tmp/${taskId}-cmd.sh`),
}));
vi.mock("../temp-paths", () => ({ dev3TaskTempPath: (_id: string, name: string) => `/tmp/${name}` }));
vi.mock("../task-aux-panes", () => ({ openTaskPaneInNamedWindow: vi.fn(async () => ({ backend: "tmux", paneId: "%30" })) }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../native-task-panes", () => ({ nativeTaskPaneCommandsStrict: vi.fn(), nativeTaskPanesAlive: vi.fn(), stopNativeTaskPanes: vi.fn() }));
vi.mock("../task-workspace-guard", () => ({ assertTaskWorkspacePresent: vi.fn() }));
vi.mock("../scheduled-message-author", () => ({ agentPaneLiveness: vi.fn(), agentLivenessUnder: vi.fn(() => "alive"), processTable: vi.fn(async () => ({})), taskMainAgentLiveness: vi.fn(), taskLeftWithIdleShells: vi.fn(async () => false) }));
vi.mock("../extra-agent-split", () => ({
	splitExtraAgentPane: vi.fn(async () => ({ backend: "tmux", paneId: "%2" })),
	giveWindowRoom: vi.fn(async () => restoreWindowSizing),
}));
vi.mock("../main-half-layout", () => ({
	reapplyMainHalfLayout: vi.fn(async (_task: unknown, _socket: string, leave?: () => Promise<unknown>) => leave?.()),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({
	getPushMessage: vi.fn(() => null),
	buildCmdScript: vi.fn(() => "script"),
	writeLaunchScript: vi.fn(),
	generatedScriptLaunch: vi.fn((script: string) => ({ executable: "/bin/bash", argv: [script] })),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../rpc-handlers/shared", () => ({ pushCliAttention: vi.fn() }));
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
import * as agents from "../agents";
import { releaseAutoReservation } from "../auto-selector";
import { chooseTaskCodexConversations, CodexSelectionRefusal } from "../codex-task-selection";
import { assertNoMovedAgentPane, resolveResumeTargets, restoreReopenedExtraPanes } from "../rpc-handlers/tmux-pty/resume";
import { log } from "../rpc-handlers/shared-pure";
import { pushCliAttention } from "../rpc-handlers/shared";
import { resolveResumableSessionIds } from "../agent-transcripts";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { splitExtraAgentPane } from "../extra-agent-split";
import * as pty from "../pty-server";
import { beginSetupRestore, cancelSetupRestore } from "../rpc-handlers/tmux-pty/setup-restore-gate";
import { tmux } from "../tmux";
import { stopOpenCodeServer } from "../opencode-server";
import { launchTaskPty } from "../rpc-handlers/tmux-pty/task-launch";
import { agentLivenessUnder, agentPaneLiveness, taskMainAgentLiveness } from "../scheduled-message-author";
import { findTaskAcrossProjects } from "../rpc-handlers/tmux-pty/task-state";

const project = { id: "p1", name: "P", path: "/repo" } as Project;
const S1 = "s-claude";
const S2 = "s-codex";
const S3 = "s-agy";
const claudeMain: PaneSessionEntry = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "opus", sessionId: S1, accountId: "acct-1" };
const codexExtra: PaneSessionEntry = { main: false, agentCmd: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId: S2, accountId: "codex-acct" };
const agyExtra: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: S3 };

const task = { id: "t1", projectId: "p1", seq: 482, status: "in-progress", worktreePath: "/wt", title: "T", agentId: "builtin-agy", configId: "agy-default" } as Task;

let saved: PaneSessionEntry[] = [];
let savedTask: Partial<Task> = {};
const savedPanes = () => saved;

async function reopenExtras(panes: PaneSessionEntry[], options: Parameters<typeof restoreReopenedExtraPanes>[5] = {}, persisted: { mainPaneId?: string; setupFailedExitCode?: number; setupFailedAgentRunning?: boolean } = {}) {
	saved = panes.map((pane, i) => ({ ...pane, paneId: i === 0 ? persisted.mainPaneId ?? null : null }));
	savedTask = persisted.setupFailedExitCode ? { setupFailedExitCode: persisted.setupFailedExitCode, setupFailedAgentRunning: persisted.setupFailedAgentRunning } : {};
	const targets = resolveResumeTargets(project, { ...task, sessionState: { panes } } as Task, panes);
	await restoreReopenedExtraPanes(project, { ...task, sessionState: { panes } } as Task, "/wt", panes, targets, options);
}

const setupPane = { paneId: "%0", startCommand: "bash /tmp/t1-run.sh" };
const mainAgentPane = (paneId: string) => ({ paneId, startCommand: "bash /tmp/t1-cmd.sh" });

const launchedAgents = () => vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[0]);
const launchedSessionIds = () => vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.sessionId);

beforeEach(() => {
	vi.clearAllMocks();
	// Ids queued by an earlier case and never used must not reach the next one.
	vi.mocked(splitExtraAgentPane).mockReset().mockResolvedValue({ backend: "tmux", paneId: "%2" } as never);
	saved = [];
	savedTask = {};
	vi.mocked(pty.listPaneIds).mockResolvedValue(["%1"]);
	vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
	vi.mocked(tmux.listPanes).mockResolvedValue([] as never);
	vi.mocked(data.getTask).mockImplementation((async () => ({ ...task, ...savedTask, sessionState: { panes: saved } })) as never);
	vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (current: Task) => Promise<{ updates: Partial<Task>; result: unknown }> | { updates: Partial<Task>; result: unknown }) => {
		const { updates, result } = await mutator({ ...task, ...savedTask, sessionState: { panes: saved } } as Task);
		if (updates.sessionState) saved = updates.sessionState.panes;
		return { task, result };
	}) as never);
	vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
	vi.mocked(agents.getAllAgentsWithStoreState).mockImplementation(async () => ({ agents: await agents.getAllAgents(), storeUnreadable: false }));
	vi.mocked(chooseTaskCodexConversations).mockImplementation((async (_p: unknown, _t: unknown, panes: PaneSessionEntry[]) =>
		new Map([[0, { sessionId: panes[0].sessionId, codexHome: "/codex-home" }]])) as never);
	vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
		panes.map((p) => ({ sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))) as never);
});

describe("reopen restores the extra agents", () => {
	it("codex and agy reviewers come back in the agent column, each on its own agent and conversation", async () => {
		await reopenExtras([claudeMain, codexExtra, agyExtra]);

		expect(launchedAgents()).toEqual(["builtin-codex", "builtin-agy"]);
		expect(launchedSessionIds()).toEqual([S2, S3]);
		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3]).toMatchObject({ resume: true, accountId: "codex-acct" });
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(2);
		expect(savedPanes().map((pane) => [pane.agentId, pane.paneId, pane.parked])).toEqual([["builtin-claude", null, undefined], ["builtin-codex", "%2", undefined], ["builtin-agy", "%2", undefined]]);
	});

	it("an extra whose conversation cannot be told by id is not restored", async () => {
		vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
			panes.map((p, i) => ({ sessionId: i === 2 ? null : p.sessionId, substituted: false, startFresh: false, verified: i !== 2 }))) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra]);
		expect(launchedAgents()).toEqual(["builtin-codex"]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not restored on reopen"), expect.objectContaining({ paneIndex: 2 }));
	});

	it("an extra whose every conversation belongs to another pane is not restored instead of opening theirs", async () => {
		vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<{ sessionId: string | null }>) =>
			panes.map((p, i) => ({ sessionId: i === 1 ? null : p.sessionId, substituted: false, startFresh: i === 1, verified: true }))) as never);
		await reopenExtras([claudeMain, agyExtra]);
		expect(launchedAgents()).toEqual([]);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
	});

	it("never throws: a failing restore must not fail the preparation, and the extras are already parked", async () => {
		vi.mocked(agents.getAllAgentsWithStoreState).mockRejectedValueOnce(new Error("boom"));
		await expect(reopenExtras([claudeMain, codexExtra])).resolves.toBeUndefined();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true, sessionId: S2 });
	});
});

it("Resume starts no extra without a conversation id, so two panes never open one conversation", async () => {
	const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
	const cannotResume: PaneSessionEntry = { main: false, agentCmd: "my-cli", agentId: null, configId: null, sessionId: null };
	const panes = [claudeMain, agyExtra, { ...agyExtra, sessionId: null }, { ...codexExtra, sessionId: null }, cannotResume];
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	// A transcript folder exists, so a pane with no id of its own is told to start on a new conversation.
	vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, asked: Array<{ sessionId: string | null }>) =>
		asked.map((p, i) => ({ sessionId: p.sessionId, substituted: false, startFresh: !p.sessionId, verified: true,
			// Another's history folder cannot be read: no reason to refuse, that extra is not started anyway.
			...(i === 2 ? { startFresh: false, verified: false, unreadable: { dir: "/store", code: "EACCES" } } : {}) }))) as never);
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);

	const outcome = await resumeTaskSession("t1", { requireSessionIds: true, refuseFresh: true });

	expect(launchedSessionIds()).toEqual([S3]);
	expect(savedPanes().map((pane) => pane.sessionId)).toEqual([S1, S3]);
	expect(outcome).toMatchObject({ result: { panes: [{ status: "resumed" }, { status: "resumed" }, { status: "skipped" }, { status: "skipped" }, { status: "skipped" }] } });
	expect(pushCliAttention).toHaveBeenCalledTimes(1);
});

it("Resume starts a Codex extra whose conversation was found without a saved id, and keeps one it cannot tell apart", async () => {
	const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
	const unnamed: PaneSessionEntry = { ...codexExtra, sessionId: null };
	const panes = [claudeMain, unnamed, { ...unnamed, configId: "other-preset" }];
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockImplementationOnce(async (_project, _task, _panes, _intent, options) => {
		options.undecidedExtras?.add(2);
		return new Map([[1, { sessionId: S2, codexHome: "/home/.codex" }]]);
	});
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);

	await resumeTaskSession("t1");

	expect(launchedSessionIds()).toEqual([S2]);
	expect(savedPanes().map((pane) => pane.configId)).toEqual([claudeMain.configId, codexExtra.configId, "other-preset"]);
});

it("Resume parks an extra it could not start, so a later pane exit keeps its conversation", async () => {
	const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
	const legacy: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: null, configId: null, sessionId: "s-legacy" };
	const panes = [claudeMain, codexExtra, legacy].map((pane, i) => ({ ...pane, paneId: `%${i}` }));
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	// The legacy extra's transcript is gone and it has no agent to start fresh with.
	vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, asked: Array<{ sessionId: string | null }>) =>
		asked.map((p) => (p.sessionId === "s-legacy"
			? { sessionId: null, substituted: true, startFresh: true, verified: false }
			: { sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))) as never);
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);
	vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("Agent not found"));
	// Like the real launch, which stores the extras without a pane before any of them starts.
	vi.mocked(launchTaskPty).mockImplementationOnce(async (...args) => {
		saved = saved.map((pane, i) => (i === 0 ? pane : { ...pane, paneId: null, ...(args[7]?.parkExtras ? { parked: true } : {}) }));
		return undefined;
	});

	await resumeTaskSession("t1");

	expect(savedPanes().slice(1).map((pane) => [pane.sessionId, pane.paneId, pane.parked])).toEqual([[S2, null, true], ["s-legacy", null, true]]);
});

it("Resume asked not to start over refuses for an extra whose CLI cannot resume its saved conversation", async () => {
	const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
	const panes: PaneSessionEntry[] = [claudeMain, { main: false, agentCmd: "my-cli", agentId: null, configId: null, sessionId: "s-custom" }];
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);

	await expect(resumeTaskSession("t1", { refuseFresh: true })).rejects.toMatchObject({ reason: "harness-cannot-resume" });
	expect(launchTaskPty).not.toHaveBeenCalled();
});

it("keep-alive leaves the terminal alone while an extra it would not start again still runs", async () => {
	const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
	const panes: PaneSessionEntry[] = [{ ...claudeMain, paneId: "%1" }, { ...agyExtra, sessionId: null, paneId: "%2" }];
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);
	vi.mocked(taskMainAgentLiveness).mockResolvedValue("exited");
	vi.mocked(agentPaneLiveness).mockResolvedValue("alive");
	vi.mocked(pty.listPaneIds).mockResolvedValue(["%1", "%2"]);

	await expect(resumeTaskSession("t1", { restart: "if-exited" })).rejects.toMatchObject({ reason: "session-id-unknown" });
	// So does an extra whose saved conversation is known but whose agent record was deleted meanwhile.
	const orphaned = [panes[0], { ...agyExtra, agentId: "deleted-agent", paneId: "%2" }];
	vi.mocked(findTaskAcrossProjects).mockResolvedValueOnce({ task: { ...task, sessionState: { panes: orphaned } }, project } as never);
	vi.mocked(data.getTask).mockResolvedValueOnce({ ...task, sessionState: { panes: orphaned } } as never);
	await expect(resumeTaskSession("t1", { restart: "if-exited" })).rejects.toMatchObject({ reason: "session-id-unknown" });
	// A probe that proves nothing leaves the terminal alone too, without giving up for good.
	vi.mocked(agentPaneLiveness).mockResolvedValue("unknown");
	await expect(resumeTaskSession("t1", { restart: "if-exited" })).resolves.toMatchObject({ kind: "already-running" });
	expect(tmux.killSession).not.toHaveBeenCalled();
	expect(launchTaskPty).not.toHaveBeenCalled();
	expect(savedPanes()).toEqual(panes);

	vi.mocked(agentPaneLiveness).mockResolvedValue("exited");
	vi.mocked(tmux.killSession).mockImplementationOnce((async () => { vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false); }) as never);
	vi.mocked(launchTaskPty).mockImplementationOnce(async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		return undefined;
	});
	await expect(resumeTaskSession("t1", { restart: "if-exited" })).resolves.toMatchObject({ kind: "resumed" });
});

it("refuses to open a conversation twice while its pane runs in another tmux session, but not over a reused pane id", async () => {
	const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
	const panes: PaneSessionEntry[] = [{ ...claudeMain, paneId: "%1" }, { ...agyExtra, paneId: "%2" }];
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);
	const pane2 = (sessionName: string, startCommand: string, dead = false) => vi.mocked(tmux.listPanes).mockResolvedValue([{ paneId: "%2", panePid: 2, dead, sessionName, startCommand }] as never);

	pane2("mine", "bash /tmp/spawn-1.sh");
	await expect(resumeTaskSession("t1")).rejects.toThrow(/another tmux session/);
	vi.mocked(tmux.listPanes).mockRejectedValueOnce(new Error("timed out"));
	await expect(resumeTaskSession("t1")).rejects.toThrow(/did not list its panes/);
	expect(launchTaskPty).not.toHaveBeenCalled();

	// Its agent ended and left a shell behind: nothing would run twice.
	vi.mocked(agentLivenessUnder).mockReturnValueOnce("exited");
	await expect(resumeTaskSession("t1")).resolves.toMatchObject({ kind: "resumed" });
	pane2("mine", "bash /tmp/spawn-1.sh", true);
	await expect(resumeTaskSession("t1"), "a dead pane kept on screen").resolves.toMatchObject({ kind: "resumed" });
	// A Bobr task never starts its terminal agents again.
	pane2("mine", "bash /tmp/spawn-1.sh");
	await expect(assertNoMovedAgentPane({ ...task, agentId: "builtin-dev3", sessionState: { panes } })).resolves.toBeUndefined();
	// In its own session it was never moved; after a tmux server restart the id may be another task's agent or this task's dev server.
	for (const [session, command] of [["dev3-t1", "bash /tmp/spawn-1.sh"], ["dev3-other", "bash /tmp/dev3-other-spawn-1.sh"], ["dev3-dev-t1", "bash /tmp/dev.sh"]]) {
		pane2(session, command);
		await expect(resumeTaskSession("t1"), session).resolves.toMatchObject({ kind: "resumed" });
	}
});

it("a restart is not refused over a parked extra it cannot resume: there is no pane to stop", async () => {
	const { resumeTask } = await import("../rpc-handlers/tmux-pty/resume");
	const lost: PaneSessionEntry = { ...agyExtra, sessionId: "s-lost", paneId: null, parked: true };
	const panes: PaneSessionEntry[] = [{ ...claudeMain, paneId: "%1" }, lost];
	saved = panes;
	vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map());
	vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, asked: Array<{ sessionId: string | null }>) =>
		asked.map((p) => (p.sessionId === "s-lost"
			? { sessionId: null, substituted: true, startFresh: true, verified: false }
			: { sessionId: p.sessionId, substituted: false, startFresh: false, verified: true }))) as never);
	vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, sessionState: { panes } }, project } as never);
	// The list is stored parked before the old terminal goes: that write is what a later resume reads.
	vi.mocked(data.updateTask).mockImplementationOnce((async (_p: unknown, _id: string, updates: Partial<Task>) => { saved = updates.sessionState!.panes; }) as never);
	vi.mocked(tmux.killSession).mockImplementationOnce((async () => { vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false); }) as never);
	vi.mocked(launchTaskPty).mockImplementationOnce(async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		return undefined;
	});

	await expect(resumeTask({ taskId: "t1", restart: true })).resolves.toContain("t1");
	expect(launchTaskPty).toHaveBeenCalledTimes(1);
	expect(launchedAgents()).toEqual([]);
	expect(savedPanes()[1]).toMatchObject({ sessionId: "s-lost", paneId: null, parked: true });
});

describe("reopened extras with no conversation to come back to are dropped, the others stay saved", () => {
	it("an extra of a deleted agent stays parked with its saved id, and one with no id is removed", async () => {
		const orphan: PaneSessionEntry = { ...agyExtra, agentId: "deleted-agent", sessionId: "s-orphan" };
		await reopenExtras([claudeMain, codexExtra, { ...orphan, sessionId: null }, orphan]);
		expect(savedPanes().map((pane) => [pane.agentId, pane.paneId, pane.parked])).toEqual([["builtin-claude", null, undefined], ["builtin-codex", "%2", undefined], ["deleted-agent", null, true]]);
		expect(savedPanes().slice(1).map((pane) => pane.sessionId)).toEqual([S2, "s-orphan"]);
	});

	it("an ambiguous or account-mismatch refusal, like a plain store error, keeps the Codex extra parked", async () => {
		for (const refusal of [new CodexSelectionRefusal("ambiguous", "Cannot resume Codex: ambiguous"), new CodexSelectionRefusal("account-mismatch", "Cannot resume Codex: other account"), new Error("EACCES")]) {
			vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(refusal);
			await reopenExtras([claudeMain, codexExtra]);
			expect(savedPanes()[1]).toMatchObject({ agentId: "builtin-codex", paneId: null, parked: true, sessionId: S2 });
		}
		// Nothing recorded at all: kept, it would make every later Resume refuse.
		vi.mocked(chooseTaskCodexConversations).mockRejectedValueOnce(new CodexSelectionRefusal("none", "Cannot resume Codex: none"));
		await reopenExtras([claudeMain, codexExtra]);
		expect(savedPanes()).toHaveLength(1);
	});

	it("every extra stays parked, never dropped, when the agent list is unreadable, even a builtin agent with its shipped preset or no agent id", async () => {
		const shipped = [{ id: "builtin-claude", baseCommand: "claude", configurations: [] }, { id: "builtin-agy", baseCommand: "agy", configurations: [{ id: "agy-default" }] }];
		vi.mocked(agents.getAllAgentsWithStoreState).mockResolvedValueOnce({ agents: shipped, storeUnreadable: true } as never);
		const legacyExtra: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: null, configId: null, sessionId: S2 };
		await reopenExtras([claudeMain, agyExtra, legacyExtra]);
		expect(savedPanes().slice(1)).toMatchObject([{ agentId: "builtin-agy", paneId: null, parked: true }, { agentId: null, paneId: null, parked: true }]);
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(vi.mocked(pushCliAttention).mock.calls[0][0].reason).toBe("Restored 0 of 2 extra agents: the agent list could not be read. The saved ones stay on the task; Resume Session tries them again.");
	});
});

describe("reopened extras with a setup script", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };

	it("start only once the agent pane exists and the setup pane is gone, hung on the agent pane", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		// Setup alone, then the agent pane beside the still-open setup pane, then the agent alone.
		vi.mocked(tmux.listPanes).mockResolvedValueOnce([setupPane] as never).mockResolvedValueOnce([setupPane, mainAgentPane("%4")] as never).mockResolvedValue([mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });

		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes().slice(1).map((pane) => pane.parked)).toEqual([true, true]);
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(2));
		expect(vi.mocked(splitExtraAgentPane).mock.calls[0][0].mainPaneId).toBe("%4");
		await vi.waitFor(() => expect(savedPanes().slice(1).map((pane) => pane.parked)).toEqual([undefined, undefined]));
	});

	it("never start when the setup script failed, and stay parked", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait }, { setupFailedExitCode: 3 });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script failed" })));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true, sessionId: S2 });
	});

	it("give up at the overall cap while the setup script still runs, and stay parked", async () => {
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0", "%4"]);
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: { timeoutMs: 20, totalMs: 60, pollMs: 5, maxPollMs: 10 } });
		await vi.waitFor(() => expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("never came up"), expect.objectContaining({ reason: "the setup script is still running" })));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(savedPanes()[1]).toMatchObject({ paneId: null, parked: true });
	});
});

describe("a reopen waiting for setup gives way to anything that replaces the session", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const noAgentPane = [setupPane];
	const agentPane = [mainAgentPane("%4")];
	const tookOver = () => vi.mocked(log.warn).mock.calls.some(([message]) => String(message).startsWith("Extra agents stay saved"));

	it("two reopens of one task: only the second restores, the first logs and stops", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue(noAgentPane as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);

		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(2));
		await vi.waitFor(() => expect(tookOver()).toBe(true));
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(2);
	});
});

describe("a restore never spawns into a session that was replaced under it", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const agentPane = [mainAgentPane("%4")];

	it("a launch that lands while the command is still being prepared stops the split", async () => {
		let release!: () => void;
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce((() => new Promise((resolve) => { release = () => resolve({ command: "codex --resume", extraEnv: {} }); })) as never);
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });
		await vi.waitFor(() => expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1));

		cancelSetupRestore("t1");
		beginSetupRestore("t1");
		release();
		await new Promise((resolve) => setTimeout(resolve, 30));

		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1);
		expect(savedPanes().slice(1).map((pane) => pane.parked)).toEqual([true, true]);
	});

	it("a pane split while the session was being replaced is closed again, and no further extra is split", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue(agentPane as never);
		vi.mocked(splitExtraAgentPane).mockImplementationOnce((async () => {
			cancelSetupRestore("t1");
			return { backend: "tmux", paneId: "%11" };
		}) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%11", expect.objectContaining({ socket: "dev3" })));
		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
	});
});

describe("a restore replaced half way writes nothing", () => {
	it("the first extra was split, the session was replaced while the second was prepared: the stored list is as the replacement left it", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		let release!: () => void;
		vi.mocked(agents.resolveCommandForAgent)
			.mockImplementationOnce((async () => ({ command: "codex --resume", extraEnv: {} })) as never)
			.mockImplementationOnce((() => new Promise((resolve) => { release = () => resolve({ command: "agy --resume", extraEnv: {} }); })) as never);
		await reopenExtras([claudeMain, codexExtra, agyExtra], { waitForSetup: true, setupWait: { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 } });
		await vi.waitFor(() => expect(splitExtraAgentPane).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(2));

		cancelSetupRestore("t1");
		const left = structuredClone(savedPanes());
		release();
		await new Promise((resolve) => setTimeout(resolve, 40));

		expect(splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(savedPanes()).toEqual(left);
	});
});

describe("a replaced restore leaves no OpenCode V2 pane or server behind", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const v2 = (sessionId: string): PaneSessionEntry => ({ main: false, agentCmd: "opencode", agentId: "builtin-opencode", configId: "v2", agentFamily: "opencode", sessionId });
	const openCodeAgents = () => vi.mocked(agents.getAllAgentsWithStoreState).mockImplementation(async () => ({
		agents: [...(await agents.getAllAgents()), { id: "builtin-opencode", baseCommand: "opencode", configurations: [] }] as never,
		storeUnreadable: false,
	}));
	const v2Launch = () => vi.mocked(agents.resolveCommandForAgent).mockImplementation((async () => ({ command: "opencode", extraEnv: {}, openCodeLaunch: { sessionId: "", additionalArgs: [] } })) as never);
	const stopped = () => vi.mocked(stopOpenCodeServer).mock.calls.map((call) => call[1]).sort();
	afterEach(() => {
		vi.mocked(stopOpenCodeServer).mockReset().mockResolvedValue(undefined);
		vi.mocked(agents.resolveCommandForAgent).mockImplementation((async (agentId: string) => ({ command: `${agentId} --resume`, extraEnv: {} })) as never);
	});

	it("replaced at the lock, after both panes exist: both are closed and both servers stop, even when one stop fails", async () => {
		openCodeAgents();
		v2Launch();
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(splitExtraAgentPane).mockReset()
			.mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never)
			.mockImplementationOnce((async () => {
				vi.mocked(data.updateTaskWith).mockImplementationOnce((async (_p: unknown, _id: string, mutator: (current: Task) => { updates: Partial<Task>; result: unknown }) => {
					cancelSetupRestore("t1");
					return { task, result: mutator({ ...task, sessionState: { panes: saved } } as Task).result };
				}) as never);
				return { backend: "tmux", paneId: "%12" };
			}) as never);
		vi.mocked(stopOpenCodeServer).mockRejectedValueOnce(new Error("process group still alive"));
		await reopenExtras([claudeMain, v2("ses_a"), v2("ses_b")], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(stopped()).toHaveLength(2));
		expect(vi.mocked(tmux.killPane).mock.calls.map((call) => call[0]).sort()).toEqual(["%11", "%12"]);
		expect(savedPanes().slice(1).map((pane) => [pane.paneId, pane.parked])).toEqual([[null, true], [null, true]]);
	});
});

describe("saved panes are rewritten on the stored list, not on a stale copy", () => {
	const restoreAs = async (stored: PaneSessionEntry[], panes: PaneSessionEntry[]) => {
		saved = stored;
		const targets = resolveResumeTargets(project, { ...task, sessionState: { panes } } as Task, panes);
		vi.mocked(splitExtraAgentPane).mockResolvedValueOnce({ backend: "tmux", paneId: "%11" } as never).mockResolvedValueOnce({ backend: "tmux", paneId: "%12" } as never);
		await restoreReopenedExtraPanes(project, { ...task, sessionState: { panes } } as Task, "/wt", panes, targets);
	};

	it("two extras of one agent and preset: the one that closed is not overwritten by the one that moved into its slot", async () => {
		const first: PaneSessionEntry = { ...codexExtra, sessionId: "s-codex-1" };
		const second: PaneSessionEntry = { ...codexExtra, sessionId: "s-codex-2" };
		await restoreAs([{ ...claudeMain, paneId: null }, { ...second, paneId: null }], [claudeMain, first, second]);
		expect(savedPanes().map((pane) => [pane.sessionId, pane.paneId])).toEqual([[S1, null], ["s-codex-2", "%12"]]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("not rewritten"), expect.anything());
	});

	it("a live main of the same agent, with no conversation id like its extra, is never parked, dropped or given the extra's pane", async () => {
		const agyMain: PaneSessionEntry = { main: true, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: null };
		const agyTwin: PaneSessionEntry = { main: false, agentCmd: "agy", agentId: "builtin-agy", configId: "agy-default", sessionId: null };
		await restoreAs([{ ...agyMain, paneId: "%5" }, { ...agyTwin, paneId: null }], [agyMain, agyTwin]);
		expect(savedPanes()[0]).toMatchObject({ main: true, paneId: "%5" });
		expect(savedPanes()[0].parked).toBeUndefined();
		expect(savedPanes()).toHaveLength(1);
	});
});

describe("a pending wait ends when the session is torn down or its panes vanish", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };

	it("tearing the task's terminal down (a restart) cancels the pending wait: no restore, no badge", async () => {
		startAutoClock();
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty/resume");
		vi.mocked(tmux.listPanes).mockResolvedValue([setupPane, mainAgentPane("%4")] as never);
		await reopenExtras([claudeMain, codexExtra], { waitForSetup: true, setupWait: wait });
		vi.mocked(tmux.killSession).mockImplementationOnce((async () => { vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false); }) as never);
		vi.mocked(findTaskAcrossProjects).mockResolvedValue({ task: { ...task, status: "in-progress", sessionState: { panes: [{ ...claudeMain, paneId: "%4" }, codexExtra] } }, project } as never);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%4"]);
		await expect(resumeTaskSession("t1", { restart: "always" })).resolves.toMatchObject({ kind: "resumed" });
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);

		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(splitExtraAgentPane).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
	});
});

describe("the main pane of a reopen in a shared folder with no conversation id of its own", () => {
	const shared = { ...project, gitWorkflow: false } as Project;
	const noId = () => vi.mocked(resolveResumableSessionIds).mockImplementation(((_wt: string, panes: Array<unknown>) =>
		panes.map(() => ({ sessionId: null, substituted: false, startFresh: false, verified: false }))) as never);
	const modeOf = (owner: Project, main: PaneSessionEntry, worktreePath: string) => {
		noId();
		return resolveResumeTargets(owner, { ...task, worktreePath, sessionState: { panes: [main] } } as Task, [main])[0].mode;
	};

	it("starts a Claude main fresh, never `--continue` into a sibling's conversation", () => {
		expect(modeOf(shared, { ...claudeMain, sessionId: null }, "/repo")).toBe("fresh-session");
	});
});

describe("the Auto reservation of an extra Claude pane", () => {
	const wait = { timeoutMs: 60_000, pollMs: 5, maxPollMs: 5 };
	const claudeExtra: PaneSessionEntry = { main: false, agentCmd: "claude", agentId: "builtin-claude", configId: "opus", sessionId: "s-extra" };
	const pick = { accountId: "acct-b", label: "B", reason: { code: "lowest-short", short: 20, nextShort: 60 } };
	const routed = (afterResolve?: () => void) => (async () => { afterResolve?.(); return { command: "claude --resume", extraEnv: {}, resolvedAccountId: "acct-b", accountPick: pick }; }) as never;
	const reservationKeys = () => vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.autoRouting?.reservationKey);
	const released = () => vi.mocked(releaseAutoReservation).mock.calls.map((call) => call[0]);

	it("is given back when a spawned pane is discarded because the session was replaced at the lock", async () => {
		vi.mocked(tmux.listPanes).mockResolvedValue([mainAgentPane("%4")] as never);
		vi.mocked(agents.resolveCommandForAgent).mockImplementationOnce(routed());
		vi.mocked(splitExtraAgentPane).mockReset().mockImplementationOnce((async () => {
			vi.mocked(data.updateTaskWith).mockImplementationOnce((async (_p: unknown, _id: string, mutator: (current: Task) => { updates: Partial<Task>; result: unknown }) => {
				cancelSetupRestore("t1");
				return { task, result: mutator({ ...task, sessionState: { panes: saved } } as Task).result };
			}) as never);
			return { backend: "tmux", paneId: "%11" };
		}) as never);
		await reopenExtras([claudeMain, claudeExtra], { waitForSetup: true, setupWait: wait });

		await vi.waitFor(() => expect(reservationKeys()).toHaveLength(1));
		await vi.waitFor(() => expect(released()).toEqual(reservationKeys()));
		await vi.waitFor(() => expect(tmux.killPane).toHaveBeenCalledWith("%11", expect.objectContaining({ socket: "dev3" })));
	});
});
