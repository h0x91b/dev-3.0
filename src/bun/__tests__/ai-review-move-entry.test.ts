/**
 * AI Review through its PRODUCTION entry point.
 *
 * The board's status control and the native Task menu both call the `moveTask`
 * RPC, which dispatches through the task's lifecycle actor. This file enters
 * there — not at the launch helper — so it can show that the path actually
 * reaches the pane seam, and that a native task's review agent gets a real pane
 * with no tmux anywhere in the chain.
 *
 * Real: `moveTask`, the lifecycle machine and executor, `launchColumnAgent`, and
 * the auxiliary-pane seam. Mocked: the pane runtime, the agent-command resolver,
 * and task storage.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, Task } from "../../shared/types";

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTask: vi.fn(),
	updateTaskWith: vi.fn(),
	resolveProjectConfig: vi.fn(),
	resolveProjectEnv: vi.fn(async () => ({})),
	resolveOperationalProjectConfig: vi.fn(async () => ({ devScript: "", portCount: 0, env: {} })),
	resolveCommandForAgent: vi.fn(),
	prepareOpenCodeLaunch: vi.fn(),
	startOpenCodePrompt: vi.fn(),
	stopOpenCodeServer: vi.fn(),
	writeOpenCodeLaunchScript: vi.fn(),
	writeNativeAgentAttribution: vi.fn(),
	setupAgentHooks: vi.fn(async () => ""),
	// native pane runtime
	nativeTaskPanesState: vi.fn(),
	nativeTaskPaneCommands: vi.fn(async () => [] as any[]),
	// Serves the same fake pane list as the tolerant read; the undecidable and
	// unreadable-record cases run against the real discovery path in
	// column-agent-strict-discovery.test.ts.
	nativeTaskPaneCommandsStrict: vi.fn(async () => ({ kind: "read", panes: await mocks.nativeTaskPaneCommands(), unreadable: [] as string[] })),
	nativeTaskPaneCommandsOf: vi.fn(() => [] as any[]),
	splitNativeTaskPane: vi.fn(),
	closeNativeTaskPane: vi.fn(),
	focusNativeTaskPane: vi.fn(),
	// every tmux method reachable from this chain
	tmuxSplitWindow: vi.fn(),
	tmuxSelectPane: vi.fn(),
	tmuxKillPane: vi.fn(),
	tmuxListPanes: vi.fn(),
	tmuxHasSession: vi.fn(async () => false),
	tmuxBinaryPath: vi.fn(() => "/opt/homebrew/bin/tmux"),
}));

const ALL_TMUX_CALLS = [
	mocks.tmuxSplitWindow,
	mocks.tmuxSelectPane,
	mocks.tmuxKillPane,
	mocks.tmuxListPanes,
	mocks.tmuxHasSession,
	mocks.tmuxBinaryPath,
];

// shared.ts reaches bun:ffi at import time (objc helpers); Node cannot resolve it.
vi.mock("../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => ({ symbols: {} })),
	FFIType: { ptr: "ptr", function: "function", i32: "i32", void: "void" },
	JSCallback: class {
		ptr = 1;
		close() {}
	},
	CString: class {},
}));

vi.mock("electrobun/bun", () => ({
	PATHS: { VIEWS_FOLDER: "/fake-bundle/Resources/app/views/" },
	Utils: { showMessageBox: vi.fn(), showNotification: vi.fn(), openFileDialog: vi.fn(), quit: vi.fn() },
	Updater: {
		localInfo: {
			version: vi.fn().mockResolvedValue("0.0.0-test"),
			hash: vi.fn().mockResolvedValue("deadbeef"),
			channel: vi.fn().mockResolvedValue("dev"),
		},
		checkForUpdate: vi.fn(),
		downloadUpdate: vi.fn(),
		updateInfo: vi.fn().mockReturnValue(null),
		applyUpdate: vi.fn(),
	},
	BrowserWindow: vi.fn(),
	BrowserView: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn(() => ({ exitCode: 0, stdout: new Uint8Array() })) }));
vi.mock("../data", () => ({
	getProject: mocks.getProject,
	getTask: mocks.getTask,
	updateTask: mocks.updateTask,
	updateTaskWith: mocks.updateTaskWith,
}));
vi.mock("../repo-config", () => ({
	resolveProjectConfig: mocks.resolveProjectConfig,
	resolveProjectEnv: mocks.resolveProjectEnv,
}));
vi.mock("../rpc-handlers/settings-config", () => ({
	resolveOperationalProjectConfig: mocks.resolveOperationalProjectConfig,
}));
vi.mock("../agents", () => ({ getAllAgents: async () => [], resolveCommandForAgent: mocks.resolveCommandForAgent }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: mocks.prepareOpenCodeLaunch,
	startOpenCodePrompt: mocks.startOpenCodePrompt,
	stopOpenCodeServer: mocks.stopOpenCodeServer,
	writeOpenCodeLaunchScript: mocks.writeOpenCodeLaunchScript,
}));
vi.mock("../native-agent-attribution", () => ({
	listNativeTaskAgents: vi.fn(async () => []),
	writeNativeAgentAttribution: mocks.writeNativeAgentAttribution,
}));
vi.mock("../agent-hooks", () => ({ setupAgentHooks: mocks.setupAgentHooks }));
vi.mock("../artifact-template", () => ({ ensureArtifactTemplateEnv: () => ({}) }));
vi.mock("../native-task-panes", () => ({
	nativeTaskPanesState: mocks.nativeTaskPanesState,
	nativeTaskPaneCommands: mocks.nativeTaskPaneCommands,
	nativeTaskPaneCommandsStrict: mocks.nativeTaskPaneCommandsStrict,
	nativeTaskPaneCommandsOf: mocks.nativeTaskPaneCommandsOf,
	splitNativeTaskPane: mocks.splitNativeTaskPane,
	closeNativeTaskPane: mocks.closeNativeTaskPane,
	focusNativeTaskPane: mocks.focusNativeTaskPane,
	nativeTaskPanesAlive: vi.fn(async () => true),
	stopNativeTaskPanes: vi.fn(),
	recoverNativeTaskPanes: vi.fn(async () => null),
	startNativeTaskPanes: vi.fn(),
	setNativeTaskPaneLayout: vi.fn(),
	nativeTaskPaneLayout: vi.fn(async () => null),
	writeNativeTaskPane: vi.fn(),
}));
vi.mock("../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../tmux")>()),
	tmux: {
		splitWindow: mocks.tmuxSplitWindow,
		selectPane: mocks.tmuxSelectPane,
		killPane: mocks.tmuxKillPane,
		listPanes: mocks.tmuxListPanes,
		hasSession: mocks.tmuxHasSession,
		binaryPath: mocks.tmuxBinaryPath,
	},
}));

const { moveTask } = await import("../rpc-handlers/task-lifecycle");
const { setPushMessage } = await import("../rpc-handlers/shared");
const { _resetLifecycleActorsForTest } = await import("../lifecycle/service");
const { dev3TaskTempPath } = await import("../temp-paths");

const TASK_ID = "cccccccc-0000-0000-0000-000000000003";
const PROJECT = { id: "proj-1", name: "p", path: "/repo", defaultBaseBranch: "main" } as Project;

function nativeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: TASK_ID,
		seq: 77,
		projectId: PROJECT.id,
		title: "Review me",
		description: "",
		status: "review-by-user",
		baseBranch: "main",
		worktreePath: "/repo/wt",
		branchName: "dev3/x",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		terminalBackend: "native",
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	} as Task;
}

function paneSet(paneIds: string[]) {
	return {
		taskId: TASK_ID,
		panes: paneIds.map((paneId) => ({
			paneId,
			sessionId: `s-${paneId}`,
			hostPid: 1,
			shellPid: 2,
			cols: 80,
			rows: 24,
			alive: true,
		})),
		layout: null,
		activePaneId: paneIds[0] ?? "",
	} as any;
}

/** Task storage that behaves like the real one: reads see previous writes. */
function trackTask(task: Task): { current: () => Task } {
	let stored = { ...task };
	mocks.getProject.mockResolvedValue(PROJECT);
	mocks.getTask.mockImplementation(async () => ({ ...stored }));
	mocks.updateTask.mockImplementation(async (_project: Project, _taskId: string, updates: Partial<Task>) => {
		stored = { ...stored, ...updates, updatedAt: new Date().toISOString() };
		return { ...stored };
	});
	mocks.updateTaskWith.mockImplementation(async (_project: Project, _taskId: string, mutate: (task: Task) => { updates: Partial<Task>; result: unknown }) => {
		const result = await mutate(stored);
		stored = { ...stored, ...result.updates };
		return { task: { ...stored }, result: result.result };
	});
	return { current: () => stored };
}

beforeEach(async () => {
	vi.clearAllMocks();
	await _resetLifecycleActorsForTest();
	setPushMessage(undefined as never);
	mocks.resolveProjectConfig.mockImplementation(async (project: Project) => project);
	mocks.resolveProjectEnv.mockResolvedValue({});
	mocks.resolveCommandForAgent.mockResolvedValue({
		command: "claude 'review this branch'",
		agent: { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [], defaultConfigId: "" },
		config: undefined,
		extraEnv: {},
	} as never);
	mocks.setupAgentHooks.mockResolvedValue("" as never);
	mocks.prepareOpenCodeLaunch.mockResolvedValue({ command: "opencode --server http://127.0.0.1 --session ses_column", sessionId: "ses_column", passwordEnv: { OPENCODE_PASSWORD: "private", OPENCODE_SERVER_PASSWORD: "private" } });
	mocks.startOpenCodePrompt.mockResolvedValue(undefined);
	mocks.stopOpenCodeServer.mockResolvedValue(undefined);
	mocks.writeOpenCodeLaunchScript.mockResolvedValue(undefined);
	mocks.writeNativeAgentAttribution.mockResolvedValue(undefined);
	mocks.nativeTaskPanesState.mockResolvedValue(paneSet(["pane-1"]));
	mocks.nativeTaskPaneCommands.mockResolvedValue([]);
	mocks.splitNativeTaskPane.mockResolvedValue({ paneId: "pane-2", state: paneSet(["pane-1", "pane-2"]) });
	mocks.closeNativeTaskPane.mockResolvedValue({ sessionTornDown: false, state: paneSet(["pane-1"]) });
	mocks.focusNativeTaskPane.mockResolvedValue(paneSet(["pane-1", "pane-2"]));
});

describe("moveTask → AI Review on a native task", () => {
	it("opens the review agent in a real native pane and never touches tmux", async () => {
		trackTask(nativeTask());

		const moved = await moveTask({ taskId: TASK_ID, projectId: PROJECT.id, newStatus: "review-by-ai" });

		expect(moved.status).toBe("review-by-ai");
		const [taskId, anchor, orientation, viewSpec] = mocks.splitNativeTaskPane.mock.calls[0] as any[];
		expect(taskId).toBe(TASK_ID);
		expect(anchor).toBe("pane-1");
		expect(orientation).toBe("horizontal");
		expect(viewSpec.launch.argv[0]).toContain("col-agent.sh");
		expect(viewSpec.cwd).toBe("/repo/wt");
		// The review agent never takes the main agent's focus: it is added in the background.
		expect(viewSpec.background).toBe(true);
		expect(mocks.focusNativeTaskPane).not.toHaveBeenCalled();
		for (const call of ALL_TMUX_CALLS) expect(call).not.toHaveBeenCalled();
	});

	it("prepares and owns a V2 OpenCode column-agent session before submitting its review prompt", async () => {
		trackTask(nativeTask());
		mocks.resolveCommandForAgent.mockResolvedValue({
			command: "opencode",
			agent: { id: "builtin-opencode", name: "OpenCode", baseCommand: "opencode", configurations: [], defaultConfigId: "v2", opencodeProtocol: "v2" },
			config: { id: "v2" },
			extraEnv: {},
			openCodeLaunch: { prompt: "review this branch", additionalArgs: [] },
		} as never);

		const moved = await moveTask({ taskId: TASK_ID, projectId: PROJECT.id, newStatus: "review-by-ai" });

		expect(moved.status).toBe("review-by-ai");
		expect(mocks.prepareOpenCodeLaunch).toHaveBeenCalledWith(expect.objectContaining({
			taskId: TASK_ID,
			spec: { prompt: "review this branch", additionalArgs: [] },
		}));
		expect(mocks.writeNativeAgentAttribution).toHaveBeenCalledWith(
			dev3TaskTempPath(TASK_ID, "col-agent.sh"),
			expect.objectContaining({ sessionId: "ses_column" }),
			{ required: true },
		);
		expect(mocks.startOpenCodePrompt).toHaveBeenCalledWith(TASK_ID, "ses_column", "review this branch");
		expect(mocks.splitNativeTaskPane).toHaveBeenCalledTimes(1);
	});

	it("registers a tmux column agent against the latest task pane snapshot", async () => {
		const mainPane = { paneId: "%1", sessionId: "ses_main", main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default" };
		const task = nativeTask({ terminalBackend: "tmux", sessionState: { panes: [mainPane] } });
		const tracked = trackTask(task);
		mocks.tmuxHasSession.mockResolvedValue(true);
		mocks.tmuxListPanes.mockResolvedValue([{ paneId: "%1", startCommand: "shell" }]);
		mocks.tmuxSplitWindow.mockResolvedValue({ paneId: "%2", stderr: "" });
		mocks.tmuxSelectPane.mockResolvedValue(undefined);
		mocks.resolveCommandForAgent.mockResolvedValue({
			command: "opencode",
			agent: { id: "builtin-opencode", name: "OpenCode", baseCommand: "opencode", configurations: [], defaultConfigId: "v2", opencodeProtocol: "v2" },
			config: { id: "v2" },
			extraEnv: {},
			openCodeLaunch: { prompt: "review this branch", additionalArgs: [] },
		} as never);
		let completePrepare!: (value: { command: string; sessionId: string; passwordEnv: { OPENCODE_PASSWORD: string; OPENCODE_SERVER_PASSWORD: string } }) => void;
		mocks.prepareOpenCodeLaunch.mockReturnValueOnce(new Promise((resolve) => { completePrepare = resolve; }));
		const { launchColumnAgent } = await import("../rpc-handlers/tmux-pty/task-launch");

		const launch = launchColumnAgent(PROJECT, task, { agentId: "builtin-opencode", configId: "v2", prompt: "review" }, { paneTitle: "AI Review" });
		await vi.waitFor(() => expect(mocks.prepareOpenCodeLaunch).toHaveBeenCalledOnce());
		await mocks.updateTask(PROJECT, TASK_ID, { sessionState: { panes: [mainPane, { paneId: "%3", sessionId: "ses_concurrent", main: false }] } });
		completePrepare({ command: "opencode --server http://127.0.0.1 --session ses_column", sessionId: "ses_column", passwordEnv: { OPENCODE_PASSWORD: "private", OPENCODE_SERVER_PASSWORD: "private" } });
		await launch;

		expect(tracked.current().sessionState?.panes).toEqual([
			mainPane,
			{ paneId: "%3", sessionId: "ses_concurrent", main: false },
			expect.objectContaining({ paneId: "%2", sessionId: "ses_column", main: false, columnAgent: true }),
		]);
	});

	it("rejects a V2 column-agent pane without a stable native identity", async () => {
		trackTask(nativeTask());
		mocks.resolveCommandForAgent.mockResolvedValue({
			command: "opencode",
			agent: { id: "builtin-opencode", name: "OpenCode", baseCommand: "opencode", configurations: [], defaultConfigId: "v2", opencodeProtocol: "v2" },
			config: { id: "v2" },
			extraEnv: {},
			openCodeLaunch: { prompt: "review this branch", additionalArgs: [] },
		} as never);
		mocks.splitNativeTaskPane.mockResolvedValue({ paneId: "", state: paneSet(["pane-1", ""]) });

		const moved = await moveTask({ taskId: TASK_ID, projectId: PROJECT.id, newStatus: "review-by-ai" });

		expect(moved.status).toBe("review-by-user");
		expect(mocks.startOpenCodePrompt).not.toHaveBeenCalled();
		expect(mocks.stopOpenCodeServer).toHaveBeenCalledWith(TASK_ID, "ses_column");
	});

	it("replaces a review pane a previous activation owns, so a second move yields one agent", async () => {
		trackTask(nativeTask());
		const owned = new Set(["pane-9"]);
		mocks.nativeTaskPaneCommands.mockImplementation(async () =>
			[...owned].map((paneId) => ({
				paneId,
				sessionId: `s-${paneId}`,
				command: ["/bin/bash", dev3TaskTempPath(TASK_ID, "col-agent.sh")],
				shellPid: 3,
				alive: true,
			})),
		);
		mocks.closeNativeTaskPane.mockImplementation(async (_taskId: string, paneId: string) => {
			owned.delete(paneId);
			return { sessionTornDown: false, state: paneSet(["pane-1"]) };
		});

		await moveTask({ taskId: TASK_ID, projectId: PROJECT.id, newStatus: "review-by-ai" });

		expect(mocks.closeNativeTaskPane).toHaveBeenCalledWith(TASK_ID, "pane-9");
		expect(mocks.splitNativeTaskPane).toHaveBeenCalledTimes(1);
	});

	it("parks the task back in Your Review and reports why when its terminal is not running", async () => {
		const tracked = trackTask(nativeTask());
		mocks.nativeTaskPanesState.mockResolvedValue(null);
		const push = vi.fn();
		setPushMessage(push as never);

		await moveTask({ taskId: TASK_ID, projectId: PROJECT.id, newStatus: "review-by-ai" });

		expect(mocks.splitNativeTaskPane).not.toHaveBeenCalled();
		expect(tracked.current().status).toBe("review-by-user");
		const payload = push.mock.calls.find((call) => call[0] === "columnAgentFailed")?.[1];
		expect(payload).toMatchObject({
			column: { kind: "builtin", status: "review-by-ai" },
			reason: "terminal-not-running",
			movedTo: "review-by-user",
		});
		for (const call of ALL_TMUX_CALLS) expect(call).not.toHaveBeenCalled();
	});

	it("does not claim a move when the fallback column write is rejected", async () => {
		// The guarded fallback write loses its race (someone moved the card first), so
		// the task never lands in Your Review — and the toast must not say it did.
		const task = nativeTask();
		let stored = { ...task };
		mocks.getProject.mockResolvedValue(PROJECT);
		mocks.getTask.mockImplementation(async () => ({ ...stored }));
		mocks.updateTask.mockImplementation(async (_project: Project, _taskId: string, updates: Partial<Task>, options?: any) => {
			if (options?.ifStatus === "review-by-ai") return { ...stored, status: "in-progress" } as Task;
			stored = { ...stored, ...updates, updatedAt: new Date().toISOString() };
			return { ...stored };
		});
		mocks.nativeTaskPanesState.mockResolvedValue(null);
		const push = vi.fn();
		setPushMessage(push as never);

		await moveTask({ taskId: TASK_ID, projectId: PROJECT.id, newStatus: "review-by-ai" });

		expect(push.mock.calls.some((call) => call[0] === "columnAgentFailed")).toBe(false);
	});
});
