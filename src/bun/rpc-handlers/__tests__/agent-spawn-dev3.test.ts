/**
 * "+ Agent" on a dev3 task: the joining agent opens the task's terminal and never takes dev3's place.
 * Why: decisions/2026/12/21/external-agents-in-dev3-tasks.md.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTask: vi.fn(),
	openTaskPaneInNamedWindow: vi.fn(),
	openTaskPaneWindow: vi.fn(async () => ({ backend: "tmux", paneId: "%8" })),
	selectWindow: vi.fn(async () => {}),
	installPaneHooks: vi.fn(async () => {}),
	refreshStalePaneHooks: vi.fn(async () => {}),
	splitExtraAgentPane: vi.fn(),
	resolveCommandForAgent: vi.fn(),
	writeLaunchScript: vi.fn(async () => {}),
	writeNativeAgentAttribution: vi.fn(async () => {}),
	getSessionSocket: vi.fn(() => "dev3"),
	prepareOpenCodeLaunch: vi.fn(async () => ({ command: "opencode --server 'http://127.0.0.1:49152' --session 'ses_native'", sessionId: "ses_native", passwordEnv: { OPENCODE_PASSWORD: "server-password", OPENCODE_SERVER_PASSWORD: "server-password" } })),
	writeOpenCodeLaunchScript: vi.fn(async () => {}),
	startOpenCodePrompt: vi.fn(async () => {}),
	stopOpenCodeServer: vi.fn(async () => {}),
	createSession: vi.fn(),
	createNativeTaskSession: vi.fn(async () => {}),
	tmuxSessionExists: vi.fn(async () => false),
	hasSession: vi.fn(() => false),
	destroySessionAwaited: vi.fn(async () => {}),
	listPaneIds: vi.fn(async () => ["%5"]),
	dispatchLifecycleEvent: vi.fn(async () => {}),
}))

vi.mock("../../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
vi.mock("../../data", () => ({
	getProject: mocks.getProject,
	getTask: mocks.getTask,
	updateTask: mocks.updateTask,
	updateTaskWith: async (project: unknown, id: string, change: (current: any) => { updates: any; result: unknown }) => {
		const { updates, result } = change(await mocks.getTask());
		return { task: await mocks.updateTask(project, id, updates), result };
	},
}));

vi.mock("../../task-aux-panes", () => ({
	auxPaneAlive: vi.fn(),
	auxPaneTitle: (purpose: string) => purpose,
	closeAuxPane: vi.fn(),
	closeTaskPane: vi.fn(async () => {}),
	findAuxPane: vi.fn(),
	hasStablePaneIdentity: (handle: { backend: string; paneId: string }) => handle.backend === "tmux" ? /^%\d+$/.test(handle.paneId.trim()) : !!handle.paneId.trim(),
	nativeAuxPaneShellPid: vi.fn(),
	openAuxPane: vi.fn(),
	nameCreatedWindow: vi.fn(async () => {}),
	openTaskPaneInNamedWindow: mocks.openTaskPaneInNamedWindow,
	openTaskPaneWindow: mocks.openTaskPaneWindow,
	AuxPaneUnavailableError: class AuxPaneUnavailableError extends Error {},
}));
vi.mock("../../extra-agent-split", () => ({ splitExtraAgentPane: mocks.splitExtraAgentPane }));
vi.mock("../../opencode-server", () => ({
	prepareOpenCodeLaunch: mocks.prepareOpenCodeLaunch,
	writeOpenCodeLaunchScript: mocks.writeOpenCodeLaunchScript,
	startOpenCodePrompt: mocks.startOpenCodePrompt,
	stopOpenCodeServer: mocks.stopOpenCodeServer,
	stopOpenCodeServers: vi.fn(async () => {}),
}));

vi.mock("../../agents", () => ({
	resolveCommandForAgent: mocks.resolveCommandForAgent,
	getAllAgents: vi.fn(async () => []),
	resolveCommandForProject: vi.fn(),
	ensureClaudeTrust: vi.fn(),
	ensureClaudeConfigDir: vi.fn(),
	isClaudeCommand: vi.fn(() => false),
	ensureCodexTrust: vi.fn(),
	ensureGeminiTrust: vi.fn(),
	supportsPreAssignedSessionId: vi.fn(() => false),
}));

vi.mock("../../native-agent-attribution", () => ({
	writeNativeAgentAttribution: mocks.writeNativeAgentAttribution,
	listNativeTaskAgents: vi.fn(async () => []),
}));
vi.mock("../../harness-visibility", () => ({ isOwnHarnessEnabled: () => true }));
vi.mock("../../lifecycle/service", () => ({ dispatchLifecycleEvent: mocks.dispatchLifecycleEvent }));
vi.mock("../../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));
vi.mock("../../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn(() => ({})) }));
vi.mock("../../agent-hooks", () => ({ setupAgentHooks: vi.fn(async () => null) }));
vi.mock("../../agent-transcripts", () => ({ resolveResumableSessionIds: vi.fn() }));
vi.mock("../../agent-prompt", () => ({ markAgentPane: vi.fn() }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(), recordFavoriteUsages: vi.fn() }));
vi.mock("../../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("../../port-pool", () => ({ getPortAssignments: vi.fn(() => []), buildPortEnv: vi.fn(() => ({})) }));
vi.mock("../../pty-server", () => ({
	getSessionSocket: mocks.getSessionSocket, getSessionTmuxName: () => "dev3-abcdef12", installPaneHooks: mocks.installPaneHooks, refreshStalePaneHooks: mocks.refreshStalePaneHooks,
	createSession: mocks.createSession, createNativeTaskSession: mocks.createNativeTaskSession, isNativeSessionSettling: () => false, tmuxSessionExists: mocks.tmuxSessionExists, hasSession: mocks.hasSession, destroySessionAwaited: mocks.destroySessionAwaited, listPaneIds: mocks.listPaneIds,
}));
vi.mock("../../native-task-panes", () => ({
	nativeTaskPanesAlive: vi.fn(async () => false),
	// How a native task's live dev servers are enumerated: each pane carries its
	// server's script path in its launch command.
	nativeTaskPaneCommands: vi.fn(async () => []),
}));

vi.mock("../settings-config", () => ({ resolveOperationalProjectConfig: vi.fn() }));
vi.mock("../../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux"), openTerminalBackend: (task: { terminalBackend?: string }) => task.terminalBackend ?? "tmux" }));
vi.mock("../../process-reaper", () => ({ getPidCwd: vi.fn(), terminatePidsVerified: vi.fn(async () => []) }));
vi.mock("../../resource-monitor", () => ({ getResourceUsage: vi.fn(() => undefined) }));
vi.mock("../../port-scanner", () => ({
	buildProcessTree: vi.fn(async () => new Map()),
	clearDevServerSummaryForTask: vi.fn(),
	schedulePortScanSoon: vi.fn(),
	clearPortDataForTask: vi.fn(),
	collectDescendants: vi.fn(() => []),
	collectTaskPids: vi.fn(async () => new Set()),
	findPortHolders: vi.fn(async () => []),
	getLsofOutput: vi.fn(async () => ""),
	getPortsForTask: vi.fn(() => []),
	getSessionPanePids: vi.fn(async () => []),
	parseLsofOutput: vi.fn(() => []),
	scanTaskPorts: vi.fn(async () => []),
	waitForPortsFree: vi.fn(async () => []),
}));

vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: {
		hasSession: vi.fn(async () => false),
		splitWindow: vi.fn(async () => ({ paneId: "%7", stdout: "", stderr: "" })),
		selectPane: vi.fn(async () => {}),
		selectWindow: mocks.selectWindow,
		listPanes: vi.fn(async () => []),
		binaryPath: vi.fn(() => "/opt/homebrew/bin/tmux"),
	},
}));

vi.mock("../shared-pure", async (importOriginal) => ({
	...(await importOriginal<typeof import("../shared-pure")>()),
	writeLaunchScript: mocks.writeLaunchScript,
}));

import { tmuxPtyHandlers } from "../tmux-pty";
import { taskTerminalBackendIdentity } from "../../task-terminal-backend";
import * as repoConfig from "../../repo-config";
import * as agents from "../../agents";

const TASK_ID = "abcdef12-0000-0000-0000-000000000003";
const PROJECT = { id: "proj-1", name: "p", path: "/repo" } as any;
const DEV3_TASK = { id: TASK_ID, title: "t", branchName: "feat/x", worktreePath: "/repo/wt", status: "review-by-user", agentId: "builtin-dev3", configId: "dev3-never-ask", tmuxSocket: "dev3" } as any;
const JOIN = { taskId: TASK_ID, projectId: PROJECT.id, agentId: "builtin-claude", configId: "claude-default" };
const joined = (paneId: string) => expect.objectContaining({ paneId, main: false, agentId: "builtin-claude", configId: "claude-default" });

let stored: any;
beforeEach(() => {
	vi.clearAllMocks();
	stored = { ...DEV3_TASK };
	mocks.getProject.mockResolvedValue(PROJECT);
	mocks.getTask.mockImplementation(async () => stored);
	mocks.updateTask.mockImplementation(async (_project: unknown, _id: string, updates: any) => (stored = { ...stored, ...updates }));
	mocks.resolveCommandForAgent.mockResolvedValue({ command: "claude", extraEnv: {}, agent: { id: "builtin-claude" }, config: { id: "claude-default" } });
	mocks.createSession.mockReset();
	mocks.tmuxSessionExists.mockResolvedValue(false);
	mocks.listPaneIds.mockResolvedValue(["%5"]);
	mocks.splitExtraAgentPane.mockResolvedValue({ backend: "tmux", paneId: "%6" });
	vi.mocked(taskTerminalBackendIdentity).mockReturnValue("tmux");
});

describe("a terminal agent joining a dev3 task", () => {
	it("opens the task's terminal with the agent as its first pane and leaves dev3 its agent", async () => {
		mocks.createSession.mockImplementation(() => mocks.tmuxSessionExists.mockResolvedValue(true));
		const result = await tmuxPtyHandlers.spawnAgentInTask(JOIN);
		expect(mocks.createSession).toHaveBeenCalledTimes(1);
		const [taskId, projectId, cwd, command] = mocks.createSession.mock.calls[0];
		expect([taskId, projectId, cwd]).toEqual([TASK_ID, PROJECT.id, "/repo/wt"]);
		expect(command).toMatch(/^bash ".*\.sh"$/);
		expect(mocks.splitExtraAgentPane).not.toHaveBeenCalled();
		expect(result).toMatchObject({ paneId: "%5", backend: "tmux", main: false });
		const updates = mocks.updateTask.mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
		expect(updates).not.toHaveProperty("primaryChatId");
		expect(updates.sessionState.panes).toEqual([joined("%5")]);
		expect(stored.agentId).toBe("builtin-dev3");
	});

	it("opens one terminal when two agents join at once", async () => {
		mocks.createSession.mockImplementation(() => mocks.tmuxSessionExists.mockResolvedValue(true));
		await Promise.all([tmuxPtyHandlers.spawnAgentInTask(JOIN), tmuxPtyHandlers.spawnAgentInTask(JOIN)]);
		expect(mocks.createSession).toHaveBeenCalledTimes(1);
		expect(mocks.splitExtraAgentPane).toHaveBeenCalledTimes(1);
		expect(stored.sessionState.panes).toEqual([joined("%5"), joined("%6")]);
	});

	it("keeps foreign code's guard: no project env in the session, no pre-granted trust or MCP, foreign-code command options", async () => {
		stored = { ...DEV3_TASK, foreignCode: true };
		mocks.createSession.mockImplementation(() => mocks.tmuxSessionExists.mockResolvedValue(true));
		await tmuxPtyHandlers.spawnAgentInTask(JOIN);
		expect(repoConfig.resolveProjectEnv).toHaveBeenCalledWith(PROJECT, "/repo/wt", { foreignCode: true });
		expect(mocks.resolveCommandForAgent.mock.calls[0][3]).toMatchObject({ foreignCode: true });
		expect(agents.ensureClaudeTrust).not.toHaveBeenCalled();
		expect(mocks.createSession.mock.calls[0][4]).toEqual({ DEV3_TASK_ID: TASK_ID, DEV3_WORKTREE_ROOT: "/repo/wt" });
	});

	it("refuses a takeover, the native backend and a parked task before opening anything", async () => {
		for (const extra of [{ handoff: true }, { asMain: true }, { closeSource: true, handoff: true }, { window: "Agents" }]) {
			await expect(tmuxPtyHandlers.spawnAgentInTask({ ...JOIN, ...extra })).rejects.toThrow("stays this task's primary agent");
		}
		stored = { ...DEV3_TASK, hibernated: true };
		await expect(tmuxPtyHandlers.spawnAgentInTask(JOIN)).rejects.toThrow("wake it before adding an agent");
		stored = { ...DEV3_TASK };
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await expect(tmuxPtyHandlers.spawnAgentInTask(JOIN)).rejects.toThrow("only through tmux");
		expect(mocks.createSession).not.toHaveBeenCalled();
		expect(mocks.splitExtraAgentPane).not.toHaveBeenCalled();
		expect(mocks.updateTask).not.toHaveBeenCalled();
	});
});

describe("a terminal agent joining a task whose chat took over from an ended terminal", () => {
	// The new terminal hands the old pane id out again: it must name the new agent only.
	const old = { main: true, paneId: "%5", agentCmd: "claude", agentId: "builtin-claude", configId: null, sessionId: "old-conversation" };
	const parked = { ...old, paneId: null, parked: true };
	const led = { ...DEV3_TASK, agentId: "builtin-claude", primaryChatId: "one", harnessChats: [{ id: "one" }], sessionState: { panes: [old] } };

	it("opens a new terminal with the old conversation parked before the agent starts", async () => {
		stored = led;
		let atStart: unknown;
		mocks.createSession.mockImplementation(() => {
			atStart = stored.sessionState.panes;
			mocks.tmuxSessionExists.mockResolvedValue(true);
		});
		await tmuxPtyHandlers.spawnAgentInTask(JOIN);
		expect(atStart).toEqual([parked]);
		expect(mocks.splitExtraAgentPane).not.toHaveBeenCalled();
		expect(stored.sessionState.panes).toEqual([parked, joined("%5")]);
		expect(stored.primaryChatId).toBe("one");
		expect(mocks.dispatchLifecycleEvent).toHaveBeenCalledWith(PROJECT.id, TASK_ID, { type: "terminalAttached" }, expect.anything());
	});

	it("puts the agent first on the native backend, where the first record names the first pane", async () => {
		stored = { ...led, terminalBackend: "native" };
		vi.mocked(taskTerminalBackendIdentity).mockReturnValue("native");
		await tmuxPtyHandlers.spawnAgentInTask(JOIN);
		expect(mocks.createNativeTaskSession).toHaveBeenCalledTimes(1);
		expect(mocks.createSession).not.toHaveBeenCalled();
		expect(stored.sessionState.panes).toEqual([expect.objectContaining({ main: true, paneId: null, agentId: "builtin-claude", configId: "claude-default" }), { ...parked, main: false }]);
		expect(stored.sessionState.panes[0].parked).toBeUndefined();
	});
});
