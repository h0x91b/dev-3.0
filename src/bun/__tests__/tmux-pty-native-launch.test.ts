/**
 * Backend routing of a task's PRIMARY terminal launch (seq 1292).
 *
 * The resolver (`../task-terminal-backend`) is REAL here — the task record is
 * what drives the branch, exactly as in production. Two properties matter: an
 * unmarked task takes the byte-for-byte legacy tmux path, and a task marked
 * `native` touches tmux nowhere and never silently degrades to it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { takeWorkEvents } from "../work-events";
import { presetPromptForTaskType, withPresetPrompt } from "../../shared/types";
import type { Project, Task } from "../../shared/types";

// ---- Mocks ----

vi.mock("../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock("node:fs", async () => ({
	...await vi.importActual<typeof import("node:fs")>("node:fs"),
	existsSync: vi.fn(() => true),
	realpathSync: vi.fn((p: string) => p),
}));

vi.mock("../data", () => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTask: vi.fn(async () => undefined),
	updateTaskWith: vi.fn(async () => ({ task: {}, result: null })),
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
}));

vi.mock("../task-aux-panes", () => ({
	openAuxPane: vi.fn(async () => ({ backend: "tmux", paneId: "%9" })),
	auxPaneTitle: vi.fn((purpose: string) => purpose),
	AuxPaneUnavailableError: class extends Error {},
	closeAuxPane: vi.fn(),
	hasStablePaneIdentity: (handle: { backend: string; paneId: string }) => handle.backend === "tmux" ? /^%\d+$/.test(handle.paneId.trim()) : !!handle.paneId.trim(),
	auxPaneAlive: vi.fn(async () => false),
	replaceAuxPanes: vi.fn(),
	splitTaskPane: vi.fn(),
	auxPaneMarker: vi.fn(() => ""),
	findAuxPane: vi.fn(async () => null),
}));

vi.mock("../pty-server", () => ({
	getSessionSocket: vi.fn(() => "dev3"),
	getSessionTmuxName: vi.fn((key: string) => `dev3-${key.slice(0, 8)}`),
	hasSession: vi.fn(() => false),
	hasDeadSession: vi.fn(() => false),
	createSession: vi.fn(),
	createNativeTaskSession: vi.fn(async () => undefined),
	destroySession: vi.fn(),
	destroySessionAwaited: vi.fn(async () => undefined),
	capturePane: vi.fn(),
	listPaneIds: vi.fn(async () => ["%1"]),
	tmuxSessionExists: vi.fn(async () => true),
	getPtyPort: vi.fn(() => 9999),
}));

vi.mock("../tmux", () => {
	class MockTmuxError extends Error {
		exitCode = 1;
		stderr = "";
		constructor() { super("tmux failed"); this.name = "TmuxError"; }
	}
	class MockTmuxSpawnError extends Error {
		constructor() { super("tmux failed to spawn"); this.name = "TmuxSpawnError"; }
	}
	const format = { formatString: "", parse: () => [] };
	return {
		DEFAULT_TMUX_SOCKET: "dev3",
		TmuxError: MockTmuxError,
		TmuxSpawnError: MockTmuxSpawnError,
		isTmuxSpawnError: (err: unknown) => (err as { name?: string })?.name === "TmuxSpawnError",
		taskSessionName: (taskId: string) => `dev3-${taskId.slice(0, 8)}`,
		devServerSessionName: (taskId: string) => `dev3-dev-${taskId.slice(0, 8)}`,
		devServerSessionForTaskSession: (name: string) => `dev3-dev-${name.slice(5)}`,
		parseDev3SessionName: vi.fn(() => null),
		PANE_CWD_FORMAT: "#{pane_current_path}",
		PANE_ID_FORMAT: format,
		PANE_IN_MODE_FORMAT: format,
		PANE_START_COMMAND_FORMAT: format,
		PANE_CURRENT_COMMAND_FORMAT: format,
		PANE_SWITCHER_FORMAT: format,
		WINDOW_SWITCHER_FORMAT: format,
		SEARCH_STATE_FORMAT: format,
		SESSION_OVERVIEW_FORMAT: format,
		ALT_CLICK_PANE_FORMAT: format,
		altClickIneligibleReason: vi.fn(() => null),
		computeAltClickKeys: vi.fn(() => null),
		findAltClickPane: vi.fn(() => null),
		validAltClickPanes: vi.fn(() => []),
		tmux: {
			binaryPath: vi.fn(() => "/usr/bin/tmux"),
			hasSession: vi.fn(async () => true),
			listPanes: vi.fn(async () => []),
			listWindows: vi.fn(async () => []),
			listSessions: vi.fn(async () => []),
			displayMessage: vi.fn(async () => null),
			activePaneId: vi.fn(async () => null),
			splitWindow: vi.fn(async () => ({ paneId: null, stderr: "" })),
			newWindow: vi.fn(async () => ({ paneId: null, stderr: "" })),
			newSessionDetached: vi.fn(async () => ({ stderr: "" })),
			killSession: vi.fn(async () => undefined),
			killPane: vi.fn(async () => undefined),
			capturePane: vi.fn(async () => ""),
			sendKeys: vi.fn(async () => undefined),
			exitCopyMode: vi.fn(async () => undefined),
			selectPane: vi.fn(async () => undefined),
			selectWindow: vi.fn(async () => undefined),
			selectLayout: vi.fn(async () => undefined),
			nextLayout: vi.fn(async () => undefined),
			toggleZoom: vi.fn(async () => undefined),
			setOption: vi.fn(async () => undefined),
			unsetOption: vi.fn(async () => undefined),
			setWindowHook: vi.fn(async () => undefined),
			setEnvironment: vi.fn(async () => undefined),
			removeEnvironment: vi.fn(async () => undefined),
			sourceFile: vi.fn(async () => undefined),
		},
	};
});

vi.mock("../agents", () => ({
	resolveCommandForAgent: vi.fn(async () => ({ command: "claude", extraEnv: {} })),
	resolveCommandForProject: vi.fn(async () => ({ command: "claude", extraEnv: {} })),
	supportsPreAssignedSessionId: vi.fn(() => false),
	getAllAgents: vi.fn(async () => []),
	ensureClaudeTrust: vi.fn(async () => undefined),
	ensureClaudeConfigDir: vi.fn(),
	isClaudeCommand: vi.fn(() => false),
	ensureCodexTrust: vi.fn(async () => undefined),
	ensureGeminiTrust: vi.fn(async () => undefined),
	getCodexVersionCached: vi.fn(() => null),
}));

vi.mock("../../shared/agent-adapters/registry", () => ({
	getAgentAdapter: vi.fn(() => ({ trustKinds: [] })),
}));

vi.mock("../agent-prompt", () => ({ markAgentPane: vi.fn() }));
vi.mock("../temp-paths", () => ({
	dev3TaskTempPath: vi.fn((taskId: string, name?: string) => (name ? `/tmp/dev3/${taskId}/${name}` : `/tmp/dev3/${taskId}`)),
	setupExitCodePath: vi.fn((taskId: string) => `/tmp/dev3/${taskId}/setup-exit`),
	setupSuccessPath: vi.fn((taskId: string) => `/tmp/dev3/${taskId}/setup-ready`),
	setupAgentPanePath: vi.fn((taskId: string) => `/tmp/dev3/${taskId}/setup-agent-pane`),
	clearSetupExitCode: vi.fn(),
	clearSetupHandoff: vi.fn(),
}));

vi.mock("../shell-init", () => ({
	dev3ShellPromptEnv: vi.fn((root: string) => ({ ZDOTDIR: "/tmp/dev3-shell", DEV3_WORKTREE_ROOT: root })),
}));
vi.mock("../which", () => ({ which: vi.fn(async () => "/usr/local/bin/yazi") }));

vi.mock("../repo-config", () => ({ resolveProjectEnv: vi.fn(async () => ({})) }));

vi.mock("../port-pool", () => ({
	getPortAssignments: vi.fn(() => []),
	allocatePorts: vi.fn(async () => []),
	buildPortEnv: vi.fn(() => ({})),
	buildNamedPortEnv: vi.fn(() => ({})),
}));

vi.mock("../port-scanner", () => ({
	buildProcessTree: vi.fn(async () => new Map<number, number[]>()),
	clearDevServerSummaryForTask: vi.fn(),
	schedulePortScanSoon: vi.fn(),
	clearPortDataForTask: vi.fn(),
	collectDescendants: vi.fn(() => []),
	collectTaskPids: vi.fn(async () => new Set<number>()),
	findPortHolders: vi.fn(async () => []),
	getLsofOutput: vi.fn(async () => ""),
	getPortsForTask: vi.fn(() => []),
	getSessionPanePids: vi.fn(async () => [123]),
	parseLsofOutput: vi.fn(() => []),
	scanTaskPorts: vi.fn(async () => []),
	waitForPortsFree: vi.fn(async () => []),
}));

vi.mock("../process-reaper", () => ({
	getPidCwd: vi.fn(async () => null),
	terminatePidsVerified: vi.fn(async () => []),
}));

vi.mock("../resource-monitor", () => ({ getResourceUsage: vi.fn(() => undefined) }));
vi.mock("../native-agent-attribution", () => ({ writeNativeAgentAttribution: vi.fn(async () => undefined) }));

vi.mock("../settings", () => ({
	loadSettingsSync: () => ({}),
	loadSettings: vi.fn(async () => ({})),
	recordFavoriteUsages: vi.fn(),
}));

vi.mock("../shell-env", () => ({ getUserShell: vi.fn(() => "/bin/zsh") }));

vi.mock("../spawn", () => ({
	spawn: vi.fn(() => ({ exited: Promise.resolve(0), stdout: undefined, stderr: undefined })),
}));

const reviewOpenCode = vi.hoisted(() => ({ prepare: vi.fn(), startPrompt: vi.fn(async () => undefined), writeScript: vi.fn(async () => undefined) }));
vi.mock("../opencode-server", () => ({
	prepareOpenCodeLaunch: reviewOpenCode.prepare,
	startOpenCodePrompt: reviewOpenCode.startPrompt,
	stopOpenCodeServer: vi.fn(async () => {}),
	stopOpenCodeServers: vi.fn(async () => {}),
	writeOpenCodeLaunchScript: reviewOpenCode.writeScript,
}));

vi.mock("../agent-hooks", () => ({ setupAgentHooks: vi.fn() }));
vi.mock("../../shared/agent-hooks", () => ({ claudeSessionStartHookInstalled: vi.fn(() => true) }));
vi.mock("../hook-cli-capability", () => ({ hookCliSupports: vi.fn(async () => true) }));
vi.mock("../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn(() => ({ DEV3_ARTIFACT_DIR: "/tmp/art" })) }));

vi.mock("../rpc-handlers/shared-pure", () => ({
	AGENT_ENV_DEFAULTS: { FORCE_HYPERLINK: "1" },
	getPushMessage: vi.fn(() => null),
	getScriptShellPath: vi.fn((shellPath?: string) => shellPath || "/bin/zsh"),
	isActive: vi.fn(() => true),
	buildAgentEnv: vi.fn(() => ({ DEV3_AGENT: "claude" })),
	buildAgentRetryWrapper: vi.fn(() => "#!/bin/bash\n# retry\n"),
	buildCmdScript: vi.fn(() => "#!/bin/bash\n"),
	agentExitReportArgv: vi.fn((taskId: string, sessionId: string) => ["dev3", "hook", "agent-exited", "--task", taskId, "--session", sessionId]),
	buildModelVersionGateWrapper: vi.fn(() => "#!/bin/bash\n# version-notice\n"),
	buildSetupStartupWrapper: vi.fn(() => "#!/bin/bash\n# startup\n"),
	buildSetupRerunScript: vi.fn(() => "#!/bin/bash\n# rerun\n"),
	generatedScriptLaunch: vi.fn((p: string) => ({ executable: "/bin/zsh", argv: [p] })),
	generatedScriptName: vi.fn((base: string) => `${base}.sh`),
	buildEnvExports: vi.fn(() => []),
	buildScriptRunnerCommand: vi.fn((scriptPath: string) => `/bin/zsh ${scriptPath}`),
	buildTaskLifecycleEnv: vi.fn((_p: Project, task: Task) => ({ DEV3_TASK_ID: task.id })),
	escapeForDoubleQuotes: vi.fn((s: string) => s),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	portableReadKey: vi.fn(() => ""),
	resolveBinaryPath: vi.fn(() => ({ resolvedPath: "/usr/local/bin/claude" })),
	shellQuote: vi.fn((s: string) => s),
	withResolvedCodexBinary: vi.fn((command: string) => command),
	writeLaunchScript: vi.fn(async () => undefined),
}));

vi.mock("../rpc-handlers/settings-config", () => ({
	resolveOperationalProjectConfig: vi.fn(async () => ({ devScript: "", portCount: 0 })),
}));

vi.mock("../setup-failure-watch", () => ({
	watchSetupFailure: vi.fn(),
	isSetupPending: vi.fn(() => false),
	beginForeignSetup: vi.fn(() => "/tmp/setup-ready"),
	stopSetupFailureWatch: vi.fn(),
}));

import * as agents from "../agents";
import * as data from "../data";
import * as watch from "../setup-failure-watch";
import * as pty from "../pty-server";
import * as sharedPure from "../rpc-handlers/shared-pure";
import * as settingsConfig from "../rpc-handlers/settings-config";
import * as auxPanes from "../task-aux-panes";
import * as portPool from "../port-pool";
import { tmux } from "../tmux";

import { getAgentAdapter } from "../../shared/agent-adapters/registry";
import { claudeSessionStartHookInstalled } from "../../shared/agent-hooks";
import { agentSessionRecord, resetAgentSessionRecordsForTests } from "../agent-session-receipts";

const { launchTaskPty, tmuxPtyHandlers } = await import("../rpc-handlers/tmux-pty");

// ---- Fixtures ----

const TASK_ID = "aabbccdd-1111-2222-3333-444444444444";
const WORKTREE = "/tmp/wt";
const RUN_SCRIPT = `/tmp/dev3/${TASK_ID}/run.sh`;
const EXPECTED_ENV = { FORCE_HYPERLINK: "1", DEV3_TASK_ID: TASK_ID, DEV3_AGENT: "claude", DEV3_ARTIFACT_DIR: "/tmp/art" };

// The generated wrapper scripts are the product here, so capture their bodies
// instead of the no-op Bun.write stub the bun test setup installs.
const written = new Map<string, string>();
vi.spyOn(Bun, "write").mockImplementation(async (path: unknown, content: unknown) => {
	written.set(String(path), String(content));
	return 0;
});

function makeProject(overrides: Partial<Project> = {}): Project {
	return {
		id: "proj-1",
		name: "dev-3.0",
		path: "/tmp/dev-3.0",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		...overrides,
	} as Project;
}

function makeTask(overrides: Record<string, unknown> = {}): Task {
	return {
		id: TASK_ID,
		seq: 1,
		projectId: "proj-1",
		title: "t",
		description: "t",
		status: "in-progress",
		worktreePath: WORKTREE,
		...overrides,
	} as unknown as Task;
}

/** Every tmux client method the handlers could reach, as one assertable list. */
function tmuxCalls(): string[] {
	return Object.entries(tmux)
		.filter(([, fn]) => vi.isMockFunction(fn) && fn.mock.calls.length > 0)
		.map(([name]) => name);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(sharedPure.getPushMessage).mockReset().mockReturnValue(null);
	vi.mocked(sharedPure.buildTaskLifecycleEnv).mockImplementation((_project, task) => ({ DEV3_TASK_ID: task.id }));
	vi.mocked(portPool.allocatePorts).mockResolvedValue([]);
	vi.mocked(portPool.buildPortEnv).mockReturnValue({});
	reviewOpenCode.prepare.mockReset();
	reviewOpenCode.startPrompt.mockReset().mockResolvedValue(undefined);
	written.clear();
});

describe("OpenCode V2 launch", () => {
	function arrangeOpenCode() {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: "opencode",
			extraEnv: {},
			agent: { id: "builtin-opencode", baseCommand: "opencode", opencodeProtocol: "v2" },
			agentFamily: "opencode",
			openCodeLaunch: { prompt: "brief", additionalArgs: [] },
		} as never);
		reviewOpenCode.prepare.mockResolvedValue({ command: "opencode --server http://127.0.0.1 --session ses_test", sessionId: "ses_test", passwordEnv: { OPENCODE_PASSWORD: "private", OPENCODE_SERVER_PASSWORD: "private" } });
	}

	async function launchSetupForOpenCode(task = makeTask()) {
		arrangeOpenCode();
		await launchTaskPty(makeProject({ setupScript: "bun install\n", setupScriptLaunchMode: "parallel" }), task, WORKTREE, null, null, true);
		const [, onFailure, options] = vi.mocked(watch.watchSetupFailure).mock.calls[vi.mocked(watch.watchSetupFailure).mock.calls.length - 1]!;
		return { onFailure, onSuccess: options?.onSuccess };
	}

	/** The binding goes through the locked writer; the mutator is run on an empty row to read what it writes. */
	const bindingWrites = () => [
		...vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates),
		...vi.mocked(data.updateTaskWith).mock.calls.map(([, , mutator]) => (mutator as (t: Task) => { updates: Partial<Task> })(makeTask()).updates),
	];
	const boundTo = (paneId: string) => expect.objectContaining({
		sessionState: expect.objectContaining({ panes: expect.arrayContaining([expect.objectContaining({ sessionId: "ses_test", paneId })]) }),
	});

	it("reattaches without preparing a session or submitting the brief again", async () => {
		arrangeOpenCode();

		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false, { skipSessionPersist: true });

		expect(reviewOpenCode.prepare).not.toHaveBeenCalled();
		expect(reviewOpenCode.startPrompt).not.toHaveBeenCalled();
		expect(reviewOpenCode.writeScript).not.toHaveBeenCalled();
	});

	it("rolls back the tmux session and managed server when exact pane ownership cannot persist", async () => {
		arrangeOpenCode();
		vi.mocked(data.updateTask).mockResolvedValueOnce(undefined as never);
		vi.mocked(data.updateTaskWith).mockRejectedValueOnce(new Error("pane registry unavailable"));

		await expect(launchTaskPty(makeProject(), makeTask(), WORKTREE)).rejects.toThrow("pane registry unavailable");

		expect(tmux.killSession).toHaveBeenCalledWith(`dev3-${TASK_ID.slice(0, 8)}`, { socket: "dev3" });
		const { stopOpenCodeServer } = await import("../opencode-server");
		expect(stopOpenCodeServer).toHaveBeenCalledWith(TASK_ID, "ses_test");
		expect(reviewOpenCode.startPrompt).not.toHaveBeenCalled();
	});

	it("submits the initial prompt only after setup reports success, bound to the pane it created", async () => {
		vi.stubEnv("DEV3_TELEMETRY", "on");
		vi.stubEnv("DO_NOT_TRACK", "");
		try {
			const { onSuccess } = await launchSetupForOpenCode();
			expect(takeWorkEvents()).toEqual([]);
			expect(reviewOpenCode.startPrompt).not.toHaveBeenCalled();
			await onSuccess?.("%22");
			expect(takeWorkEvents().filter(event => event.name === "agent_launched")).toEqual([{ name: "agent_launched", params: { agent_name: "builtin-opencode", launch_source: "person", permission_mode: "default" } }]);
		} finally {
			vi.unstubAllEnvs();
		}
		expect(reviewOpenCode.startPrompt).toHaveBeenCalledWith(TASK_ID, "ses_test", "brief");
		expect(bindingWrites()).toContainEqual(boundTo("%22"));
	});
});

describe("missing agent binary — hooks belong to the agent, not the retry wrapper", () => {
	it("requires a fresh launch instead of saving a foreign agy grant for a delayed retry", async () => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValueOnce({
			command: "agy", extraEnv: {}, agent: { id: "builtin-agy", baseCommand: "agy" }, agentFamily: "agy",
		} as never);
		vi.mocked(getAgentAdapter).mockReturnValueOnce({ command: "agy", trustKinds: [] } as never);
		vi.mocked(sharedPure.resolveBinaryPath).mockReturnValueOnce({ resolvedPath: undefined, customPathError: false });
		await expect(launchTaskPty(makeProject(), makeTask({ foreignCode: true }), WORKTREE)).rejects.toThrow("agy");
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("splices --hook into the agent command the wrapper runs, never into the wrapper's shell", async () => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: "omp --approval-mode always-ask",
			extraEnv: {},
			agent: { id: "builtin-omp", baseCommand: "omp" },
			config: undefined,
			agentFamily: "omp",
			launchModel: undefined,
		} as never);
		const { setupAgentHooks } = await import("../agent-hooks");
		vi.mocked(setupAgentHooks).mockResolvedValue({ flag: "--hook /h/omp-status.ts" });
		vi.mocked(sharedPure.resolveBinaryPath).mockReturnValueOnce({ resolvedPath: undefined, customPathError: false });

		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		const commands = vi.mocked(sharedPure.buildCmdScript).mock.calls.map(([cmd]) => cmd);
		// First script is original-cmd (what the wrapper execs once installed).
		expect(commands[0]).toBe("omp --hook /h/omp-status.ts --approval-mode always-ask");
		expect(commands.some((cmd) => /zsh --hook/.test(cmd))).toBe(false);
		expect(commands).toContain(`/bin/zsh /tmp/dev3/${TASK_ID}/agent-check.sh`);
		vi.mocked(setupAgentHooks).mockReset();
	});
});

describe("coordinator default agent", () => {
	beforeEach(async () => {
		const { DEFAULT_AGENTS } = await import("../../shared/types");
		vi.mocked(agents.getAllAgents).mockResolvedValue(DEFAULT_AGENTS);
	});
	afterEach(() => {
		vi.mocked(agents.getAllAgents).mockResolvedValue([]);
	});

	it("never overrides an agent the user picked", async () => {
		await launchTaskPty(makeProject(), makeTask({ taskType: "coordinator" }), WORKTREE, "builtin-codex", "codex-default");

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("builtin-codex", "codex-default", expect.anything(), expect.anything());
	});
});

describe("unmarked task — the legacy tmux path is untouched", () => {
	it("creates one tmux PTY session (never a native one) with the wrapper command, env and socket, gated on it appearing", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		expect(pty.createSession).toHaveBeenCalledTimes(1);
		expect(pty.createNativeTaskSession).not.toHaveBeenCalled();
		expect(pty.tmuxSessionExists).toHaveBeenCalledWith(TASK_ID, "dev3");
		expect(pty.createSession).toHaveBeenCalledWith(
			TASK_ID,
			"proj-1",
			WORKTREE,
			`/bin/zsh ${RUN_SCRIPT}`,
			EXPECTED_ENV,
			"dev3",
		);
	});
});

describe("native task — tmux is not involved at all", () => {
	it("creates the native session with the same wrapper script as an explicit launch spec, never creating or probing tmux", async () => {
		await launchTaskPty(makeProject(), makeTask({ terminalBackend: "native" }), WORKTREE);

		expect(pty.createNativeTaskSession).toHaveBeenCalledWith(
			TASK_ID,
			"proj-1",
			WORKTREE,
			{ executable: "/bin/zsh", argv: [RUN_SCRIPT] },
			{ ...EXPECTED_ENV, ZDOTDIR: "/tmp/dev3-shell", DEV3_WORKTREE_ROOT: WORKTREE },
		);
		expect(pty.createSession).not.toHaveBeenCalled();
		expect(pty.tmuxSessionExists).not.toHaveBeenCalled();
		expect(tmuxCalls()).toEqual([]);
	});

	it("propagates a native launch failure without falling back to tmux", async () => {
		vi.mocked(pty.createNativeTaskSession).mockRejectedValueOnce(new Error("no native host runtime"));

		await expect(
			launchTaskPty(makeProject(), makeTask({ terminalBackend: "native" }), WORKTREE),
		).rejects.toThrow(/no native host runtime/);
		expect(pty.createSession).not.toHaveBeenCalled();
		expect(tmuxCalls()).toEqual([]);
	});
});

// The tmux flavour of the setup wrapper starts the agent with a bare
// `tmux split-window`, which only works inside a dev3 tmux pane. A native task has
// one view and no $TMUX, so a shelled-out `tmux` would hit the user's own default
// socket and the agent would never start at all. The wrapper TEXT of both flavours
// is pinned in `platform-launch-posix-golden.test.ts`; here only the routing —
// which flavour a task asks for — is under test.
describe("setup-script wrapper — one flavour per backend", () => {
	const setupProject = (overrides: Partial<Project> = {}) =>
		makeProject({ setupScript: "bun install\n", ...overrides });

	it("withholds a foreign grant until setup has run", async () => {
		await launchTaskPty(setupProject(), makeTask({ foreignCode: true }), WORKTREE, null, null, true);
		expect(vi.mocked(agents.resolveCommandForProject).mock.lastCall?.[5]).toMatchObject({ setupPending: true });
		expect(sharedPure.buildSetupStartupWrapper).toHaveBeenCalledWith(expect.objectContaining({ setupSuccessPath: expect.any(String) }));
	});

	// The pane can only raise the card if the watcher's callback both persists the
	// code and pushes the task — this is the exact link that failed silently when
	// the report went out through the CLI.
	it("persists and pushes the verdict when the watcher fires", async () => {
		const task = makeTask();
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, setupFailedExitCode: 127 } as Task);
		await launchTaskPty(setupProject(), task, WORKTREE, null, null, true);

		const push = vi.fn();
		vi.mocked(sharedPure.getPushMessage).mockReturnValue(push);
		const onFailure = vi.mocked(watch.watchSetupFailure).mock.calls[0][1];
		await onFailure(127, null);

		expect(vi.mocked(data.updateTask)).toHaveBeenCalledWith(
			expect.anything(),
			task.id,
			{ setupFailedExitCode: 127, setupFailedAgentRunning: true },
		);
		expect(push).toHaveBeenCalledWith(
			"taskUpdated",
			expect.objectContaining({ task: expect.objectContaining({ setupFailedExitCode: 127 }) }),
		);
	});

	// The whole point of a re-run is that the session survives it.
	it("re-run opens its own pane and never restarts the session", async () => {
		const task = makeTask({ terminalBackend: "tmux" });
		const project = setupProject();
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(settingsConfig.resolveOperationalProjectConfig).mockResolvedValue({
			setupScript: "bun install\n", setupScriptLaunchMode: "parallel", env: {}, devScript: "", portCount: 0,
		} as never);

		await tmuxPtyHandlers.rerunSetupScript({ taskId: task.id });

		expect(vi.mocked(auxPanes.openAuxPane)).toHaveBeenCalledWith(
			expect.objectContaining({ purpose: "setupRerun" }),
		);
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
	});
});

// #2034: a fresh Claude spawn is registered so the launch handoff and the
// wrapper's exit report can tell "still at the trust prompt" from "running".
// Every path that does NOT spawn that session must stay unregistered.
describe("launch registration of a fresh Claude session", () => {
	beforeEach(() => {
		resetAgentSessionRecordsForTests();
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, config: undefined, agentFamily: "claude",
		} as never);
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(true);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [], hooksSpec: () => ({ kind: "claude" }) } as never);
		vi.mocked(claudeSessionStartHookInstalled).mockReturnValue(true);
	});

	afterEach(() => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({ command: "claude", extraEnv: {} } as never);
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(false);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [] } as never);
	});

	function persistedSessionId(): string {
		const persisted = vi.mocked(data.updateTask).mock.calls
			.map(([, , updates]) => (updates as Partial<Task>).sessionState?.panes?.[0]?.sessionId)
			.find(Boolean);
		return persisted as string;
	}

	function exitReports(): unknown[] {
		return vi.mocked(sharedPure.buildCmdScript).mock.calls.map(([, , options]) => options?.exitReport).filter(Boolean);
	}

	it("registers the id it passes to claude and bakes the exit report into the run wrapper", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		const sessionId = persistedSessionId();
		expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
		expect(agentSessionRecord(TASK_ID, sessionId)?.launchedAt).not.toBeNull();
		expect(exitReports()).toEqual([["dev3", "hook", "agent-exited", "--task", TASK_ID, "--session", sessionId]]);
	});

	it("clears the previous run's failure only after this launch is registered, so a late report of the old run cannot land", async () => {
		let registeredAtClear: boolean | null = null;
		vi.mocked(data.updateTaskWith).mockImplementationOnce((async () => {
			registeredAtClear = agentSessionRecord(TASK_ID, persistedSessionId())?.launchedAt != null;
			return { task: {}, result: null };
		}) as never);
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		expect(registeredAtClear).toBe(true);
	});

	it("registers nothing when reattaching to a surviving tmux session — no new agent runs", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false, { skipSessionPersist: true });
		expect(exitReports()).toEqual([]);
	});
});

describe("a new launch supersedes the previous run's failure", () => {
	afterEach(() => {
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(false);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [] } as never);
	});
	const failure = { exitCode: 2, at: "2026-11-19T10:00:00Z", output: null, neverStarted: true, sessionId: "dead-1" };

	it("keeps a live replacement, launched and with its new binding, when a later pane-id write fails", async () => {
		// A Claude-like agent takes the new id before it starts; the default mock agent takes none.
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(true);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [], hooksSpec: () => null } as never);
		const task = makeTask({ launchFailure: failure, sessionState: { panes: [{ main: true, agentCmd: "claude", agentId: null, configId: null, sessionId: "dead-1" }] } });
		let persisted: Task = structuredClone(task);
		vi.mocked(data.updateTask).mockImplementation((async (_p: unknown, _id: string, updates: Partial<Task>) => {
			persisted = { ...persisted, ...updates };
			return persisted;
		}) as never);
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = mutator(persisted);
			if (updates.sessionState?.panes[0]?.paneId) throw new Error("pane binding write failed after spawn");
			persisted = { ...persisted, ...updates};
			return { task: persisted, result };
		}) as never);

		// The agent already runs: failing the launch now would tear it down over bookkeeping.
		await launchTaskPty(makeProject(), task, WORKTREE, null, null, false, true, { freshSessionId: "attempt-1", freshWithTaskPrompt: true });

		expect(pty.createSession).toHaveBeenCalledTimes(1);
		expect(persisted.sessionState?.panes[0]).toMatchObject({ sessionId: "attempt-1" });
	});

	it("does not touch a pane 0 that another launch has since rebound", async () => {
		const task = makeTask({ launchFailure: failure, sessionState: { panes: [{ main: true, agentCmd: "claude", agentId: null, configId: null, sessionId: "dead-1" }] } });
		let persisted: Task = structuredClone(task);
		vi.mocked(data.updateTask).mockImplementation((async (_p: unknown, _id: string, updates: Partial<Task>) => {
			persisted = { ...persisted, ...updates };
			return persisted;
		}) as never);
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = mutator(persisted);
			persisted = { ...persisted, ...updates };
			return { task: persisted, result };
		}) as never);
		vi.mocked(pty.createSession).mockImplementationOnce(() => {
			persisted = { ...persisted, sessionState: { panes: [{ main: true, agentCmd: "claude", agentId: null, configId: null, sessionId: "newer-launch" }] } };
			throw new Error("spawn failed");
		});
		await expect(launchTaskPty(makeProject(), task, WORKTREE, null, null, false, true, { freshSessionId: "attempt-1", freshWithTaskPrompt: true })).rejects.toThrow("spawn failed");
		expect(persisted.sessionState?.panes[0]).toMatchObject({ sessionId: "newer-launch" });
	});
});

describe("a fresh launch after a first launch that never created a conversation", () => {
	const promptOf = () => vi.mocked(agents.resolveCommandForProject).mock.calls.slice(-1)[0]?.[2];

	it("sends the full coordinator brief on initial terminal launch", async () => {
		const project = makeProject();
		const description = withPresetPrompt("Manage delivery", presetPromptForTaskType("coordinator", project, null));
		await launchTaskPty(project, makeTask({ description, taskType: "coordinator" }), WORKTREE);
		expect(promptOf()).toBe(description);
	});

	it("sends the original task description as the prompt", async () => {
		await launchTaskPty(makeProject(), makeTask({ description: "Fix the login bug" }), WORKTREE, null, null, false, true, { freshSessionId: "fresh-1", freshWithTaskPrompt: true });
		expect(promptOf()).toBe("Fix the login bug");
	});
});
