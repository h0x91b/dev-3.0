/**
 * Backend routing of a task's PRIMARY terminal launch (seq 1292).
 *
 * The resolver (`../task-terminal-backend`) is REAL here — the task record is
 * what drives the branch, exactly as in production. Two properties matter: an
 * unmarked task takes the byte-for-byte legacy tmux path, and a task marked
 * `native` touches tmux nowhere and never silently degrades to it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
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
import { loadSettings } from "../settings";
import * as data from "../data";
import * as watch from "../setup-failure-watch";
import * as pty from "../pty-server";
import { setupExitCodePath } from "../temp-paths";
import * as sharedPure from "../rpc-handlers/shared-pure";
import * as settingsConfig from "../rpc-handlers/settings-config";
import * as auxPanes from "../task-aux-panes";
import * as repoConfig from "../repo-config";
import * as portPool from "../port-pool";
import { tmux } from "../tmux";
import { which } from "../which";

import { beginSetupRestore, setupRestoreIsCurrent } from "../rpc-handlers/tmux-pty/setup-restore-gate";
import { getAgentAdapter } from "../../shared/agent-adapters/registry";
import { claudeSessionStartHookInstalled } from "../../shared/agent-hooks";
import { hookCliSupports } from "../hook-cli-capability";
import { mainAgentNeverStarted } from "../../shared/agent-launch-failure";
import { agentSessionRecord, isLatestAgentLaunch, noteAgentExited, resetAgentSessionRecordsForTests } from "../agent-session-receipts";

const { launchTaskPty, tmuxPtyHandlers } = await import("../rpc-handlers/tmux-pty");

// ---- Fixtures ----

const TASK_ID = "aabbccdd-1111-2222-3333-444444444444";
const WORKTREE = "/tmp/wt";
const RUN_SCRIPT = `/tmp/dev3/${TASK_ID}/run.sh`;
const EXPECTED_ENV = { FORCE_HYPERLINK: "1", DEV3_TASK_ID: TASK_ID, DEV3_AGENT: "claude", DEV3_ARTIFACT_DIR: "/tmp/art" };
const SETUP_SCRIPT = `/tmp/dev3/${TASK_ID}-setup.sh`;
const CMD_SCRIPT = `/tmp/dev3/${TASK_ID}-cmd.sh`;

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

describe("Codex model/CLI version notice (issue #1667)", () => {
	function resolveAsCodex(model: string | undefined) {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: "codex --model gpt-6-astra",
			extraEnv: {},
			agent: { baseCommand: "codex" },
			config: undefined,
			agentFamily: "codex",
			launchModel: model,
		} as never);
	}

	it("wraps the launch in the notice when the installed Codex predates the model", async () => {
		resolveAsCodex("gpt-6-astra");
		vi.mocked(agents.getCodexVersionCached).mockResolvedValue("codex-cli 0.144.4");

		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		expect(sharedPure.buildModelVersionGateWrapper).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "gpt-6-astra",
				installedVersion: "0.144.4",
				requiredVersion: "0.153.1",
				binaryName: "codex",
				command: "codex --model gpt-6-astra",
			}),
		);
	});

	it("reads the version of the binary the launch execs, not the bare PATH name", async () => {
		// The picker asks the same per-binary probe; a custom Codex path must not be
		// judged by whatever `codex` PATH finds (#2515 review).
		resolveAsCodex("gpt-6-astra");
		vi.mocked(sharedPure.resolveBinaryPath).mockReturnValueOnce({ resolvedPath: "/opt/old/codex" } as never);
		vi.mocked(agents.getCodexVersionCached).mockResolvedValue("codex-cli 0.152.0");

		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		expect(agents.getCodexVersionCached).toHaveBeenCalledWith("/opt/old/codex");
		expect(sharedPure.buildModelVersionGateWrapper).toHaveBeenCalledWith(expect.objectContaining({ installedVersion: "0.152.0" }));
	});

	it("re-reads a cached \"too old\" before pausing the launch, and stays quiet once the upgrade shows", async () => {
		// The binary was upgraded while dev3 kept running (a shim whose file never changed).
		resolveAsCodex("gpt-6-astra");
		vi.mocked(agents.getCodexVersionCached)
			.mockResolvedValueOnce("codex-cli 0.144.4")
			.mockResolvedValueOnce("codex-cli 0.179.0");

		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		expect(agents.getCodexVersionCached).toHaveBeenLastCalledWith(expect.any(String), { fresh: true });
		expect(sharedPure.buildModelVersionGateWrapper).not.toHaveBeenCalled();
	});

	it("says nothing on a Codex new enough to run the model, or when the version could not be read", async () => {
		resolveAsCodex("gpt-6-astra");
		for (const version of ["codex-cli 0.153.4", null]) {
			vi.mocked(agents.getCodexVersionCached).mockResolvedValue(version);
			await launchTaskPty(makeProject(), makeTask(), WORKTREE);
			expect(sharedPure.buildModelVersionGateWrapper, String(version)).not.toHaveBeenCalled();
		}
	});

	it("never touches a non-Codex launch", async () => {
		// `clearAllMocks` keeps implementations, so restore the Claude default the
		// module factory installs before asserting the negative.
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({ command: "claude", extraEnv: {} } as never);
		vi.mocked(agents.getCodexVersionCached).mockResolvedValue("codex-cli 0.144.4");

		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		expect(sharedPure.buildModelVersionGateWrapper).not.toHaveBeenCalled();
	});

	it("launches Claude Opus 5.6 / Sonnet 5.6 unpaused: Claude Code takes an explicit id on any version", async () => {
		for (const model of ["claude-opus-5-6[1m]", "claude-sonnet-5-6"]) {
			vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
				command: `claude --model '${model}'`,
				extraEnv: {},
				agent: { baseCommand: "claude" },
				config: undefined,
				agentFamily: "claude",
				launchModel: model,
			} as never);

			await launchTaskPty(makeProject(), makeTask(), WORKTREE);

			expect(agents.getCodexVersionCached, model).not.toHaveBeenCalled();
			expect(sharedPure.buildModelVersionGateWrapper, model).not.toHaveBeenCalled();
		}
	});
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
	/** Whether a locked write after `since` calls clears or moves pane 0's binding, run against a row that holds it: a rollback restoring the old state. */
	const bindingMovedOff = (paneId: string, since: number) => vi.mocked(data.updateTaskWith).mock.calls.slice(since)
		.map(([, , mutator]) => (mutator as (t: Task) => { updates: Partial<Task> })(makeTask({ sessionState: { panes: [{ main: true, agentCmd: "opencode", sessionId: "ses_test", paneId }] } as Task["sessionState"] })).updates)
		.some((updates) => "sessionState" in updates && updates.sessionState?.panes?.[0]?.paneId !== paneId);
	const boundTo = (paneId: string) => expect.objectContaining({
		sessionState: expect.objectContaining({ panes: expect.arrayContaining([expect.objectContaining({ sessionId: "ses_test", paneId })]) }),
	});

	it("records the pane's own preset in the native attribution, never the card's", async () => {
		arrangeOpenCode();
		const { writeNativeAgentAttribution } = await import("../native-agent-attribution");
		await launchTaskPty(makeProject(), makeTask({ terminalBackend: "native", agentId: "card-agent", configId: "card-preset" }), WORKTREE);

		expect(writeNativeAgentAttribution).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ agentId: "builtin-opencode", configId: null }), { required: true });
	});

	it("reattaches without preparing a session or submitting the brief again", async () => {
		arrangeOpenCode();

		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false, { skipSessionPersist: true });

		expect(reviewOpenCode.prepare).not.toHaveBeenCalled();
		expect(reviewOpenCode.startPrompt).not.toHaveBeenCalled();
		expect(reviewOpenCode.writeScript).not.toHaveBeenCalled();
	});

	it("passes the complete task environment to the managed tool server", async () => {
		arrangeOpenCode();
		vi.mocked(portPool.allocatePorts).mockResolvedValue([{ port: 4321, name: "web" }] as never);
		vi.mocked(portPool.buildPortEnv).mockReturnValue({ DEV3_PORT1: "4321" });
		vi.mocked(sharedPure.buildTaskLifecycleEnv).mockReturnValue({ DEV3_TASK_ID: TASK_ID, DEV3_PROJECT_PATH: "/project" });

		await launchTaskPty(makeProject({ portCount: 1 }), makeTask(), WORKTREE);

		expect(reviewOpenCode.prepare).toHaveBeenCalledWith(expect.objectContaining({
			env: expect.objectContaining({ DEV3_TASK_ID: TASK_ID, DEV3_PROJECT_PATH: "/project", DEV3_ARTIFACT_DIR: "/tmp/art", DEV3_PORT1: "4321" }),
		}));
		expect(reviewOpenCode.startPrompt).toHaveBeenCalledWith(TASK_ID, "ses_test", "brief");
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

	it("rejects a V2 launch when pane capture returns no usable pane ID", async () => {
		arrangeOpenCode();
		vi.mocked(pty.listPaneIds).mockResolvedValue([""] as never);
		try {
			await expect(launchTaskPty(makeProject(), makeTask(), WORKTREE)).rejects.toThrow("bound to a tmux pane");
			expect(reviewOpenCode.startPrompt).not.toHaveBeenCalled();
			const { stopOpenCodeServer } = await import("../opencode-server");
			expect(stopOpenCodeServer).toHaveBeenCalledWith(TASK_ID, "ses_test");
		} finally {
			vi.mocked(pty.listPaneIds).mockResolvedValue(["%1"]);
		}
	});

	it("submits the initial prompt only after setup reports success, bound to the pane it created", async () => {
		const { onSuccess } = await launchSetupForOpenCode();

		expect(reviewOpenCode.startPrompt).not.toHaveBeenCalled();
		await onSuccess?.("%22");
		expect(reviewOpenCode.startPrompt).toHaveBeenCalledWith(TASK_ID, "ses_test", "brief");
		expect(bindingWrites()).toContainEqual(boundTo("%22"));
	});

	it("retains the attempted binding when a failed prompt's rollback cannot close its pane", async () => {
		const push = vi.fn();
		vi.mocked(sharedPure.getPushMessage).mockReturnValue(push);
		reviewOpenCode.startPrompt.mockRejectedValueOnce(new Error("prompt rejected"));
		vi.mocked(tmux.killPane).mockRejectedValueOnce(new Error("pane still alive"));
		const { onSuccess } = await launchSetupForOpenCode();
		const restoreCalls = vi.mocked(data.updateTaskWith).mock.calls.length;

		await expect(onSuccess?.("%22")).rejects.toThrow("prompt rejected");

		expect(bindingMovedOff("%22", restoreCalls)).toBe(false);
		expect(bindingWrites()).toContainEqual(boundTo("%22"));
		expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({ message: expect.stringContaining("terminal: Error: pane still alive") }));
	});

	it("retains the attempted binding when a failed setup's rollback cannot stop the server", async () => {
		const push = vi.fn();
		vi.mocked(sharedPure.getPushMessage).mockReturnValue(push);
		const { stopOpenCodeServer } = await import("../opencode-server");
		vi.mocked(stopOpenCodeServer).mockRejectedValueOnce(new Error("server still alive"));
		const { onFailure } = await launchSetupForOpenCode();
		const restoreCalls = vi.mocked(data.updateTaskWith).mock.calls.length;

		await onFailure(17, "%22");

		expect(tmux.killPane).toHaveBeenCalledWith("%22", { socket: "dev3" });
		expect(bindingMovedOff("%22", restoreCalls)).toBe(false);
		expect(bindingWrites()).toContainEqual(boundTo("%22"));
		expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), TASK_ID, expect.objectContaining({ setupFailedExitCode: 17, setupFailedAgentRunning: true }));
		expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({ message: expect.stringContaining("server: Error: server still alive") }));
	});

	it("keeps a native session's binding when setup rollback cannot destroy its terminal", async () => {
		const push = vi.fn();
		vi.mocked(sharedPure.getPushMessage).mockReturnValue(push);
		vi.mocked(pty.destroySessionAwaited).mockRejectedValueOnce(new Error("native host still alive"));
		const { onFailure } = await launchSetupForOpenCode(makeTask({ terminalBackend: "native" }));
		const restoreCalls = vi.mocked(data.updateTaskWith).mock.calls.length;

		await onFailure(17, null);

		expect(pty.destroySessionAwaited).toHaveBeenCalledWith(TASK_ID, "dev3");
		expect(data.updateTaskWith).toHaveBeenCalledTimes(restoreCalls);
		expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({ message: expect.stringContaining("terminal: Error: native host still alive") }));
	});
});

describe("missing agent binary — hooks belong to the agent, not the retry wrapper", () => {
	it("finds the custom binary for a foreign default launch without an explicit agent id", async () => {
		const agent = { id: "custom-agy", name: "Reviewer", baseCommand: "agy" };
		vi.mocked(agents.resolveCommandForProject).mockResolvedValueOnce({
			command: process.execPath, extraEnv: {}, agent, agentFamily: "agy",
		} as never);
		vi.mocked(loadSettings).mockResolvedValueOnce({ agentCustomBinaryPaths: { [agent.id]: process.execPath } } as never);
		vi.mocked(sharedPure.resolveBinaryPath).mockImplementationOnce((_name, path) => ({ resolvedPath: path, customPathError: false }));
		await launchTaskPty(makeProject(), makeTask({ foreignCode: true, agentId: null }), WORKTREE, null, null);
		expect(sharedPure.resolveBinaryPath).toHaveBeenCalledWith("agy", process.execPath);
		expect(sharedPure.resolveBinaryPath).toHaveBeenCalledTimes(1);
		expect(agents.getAllAgents).not.toHaveBeenCalled();
	});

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

// GitHub issue #2218: `env <path> <subcommand>` was looked up as a binary named
// "opencode mini", so a working command got the "Agent not found" pane.
describe.skipIf(process.platform === "win32")("missing agent binary — a base command with a subcommand", () => {
	const launchWithOverride = async (baseCommandOverride: string) => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: `${baseCommandOverride} --flag`,
			extraEnv: {},
			agent: { id: "builtin-opencode", baseCommand: "opencode" },
			config: { id: "opencode-mini", name: "Mini", baseCommandOverride },
			agentFamily: "opencode",
			launchModel: undefined,
		} as never);
		vi.mocked(sharedPure.buildAgentRetryWrapper).mockClear();
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		return vi.mocked(sharedPure.buildAgentRetryWrapper).mock.calls;
	};

	// The wrapped absolute path is covered in agent-launch-availability.test.ts.
	it("runs the agent when the wrapped executable is installed", async () => {
		expect(await launchWithOverride("env FOO=1 opencode mini")).toEqual([]);
		expect(vi.mocked(sharedPure.resolveBinaryPath)).toHaveBeenLastCalledWith("opencode", undefined);
	});

	it("names only the executable in the retry pane when the wrapped path is missing", async () => {
		const calls = await launchWithOverride("env /nowhere/dev3-test/opencode mini");
		expect(calls).toHaveLength(1);
		expect(calls[0]![0].binaryName).toBe("opencode");
	});

	it("runs a command only the shell can resolve instead of parking it on the retry pane", async () => {
		expect(await launchWithOverride("exec opencode mini")).toEqual([]);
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

	it("launches a coordinator with no picked agent on the coordinator preset", async () => {
		await launchTaskPty(makeProject(), makeTask({ taskType: "coordinator" }), WORKTREE);

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("builtin-claude", "claude-auto-fable51-medium", expect.anything(), expect.anything());
		expect(agents.resolveCommandForProject).not.toHaveBeenCalled();
	});

	it("leaves a standard task on the global default", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);

		expect(agents.resolveCommandForProject).toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("never overrides an agent the user picked", async () => {
		await launchTaskPty(makeProject(), makeTask({ taskType: "coordinator" }), WORKTREE, "builtin-codex", "codex-default");

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("builtin-codex", "codex-default", expect.anything(), expect.anything());
	});
});

describe("no picked agent — the default that ran is recorded on the pane", () => {
	function resolveAsDefault() {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: "claude",
			extraEnv: {},
			agent: { id: "builtin-claude", baseCommand: "claude" },
			config: { id: "claude-bypass" },
			agentFamily: "claude",
			launchModel: undefined,
		} as never);
	}
	afterEach(() => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({ command: "claude", extraEnv: {} } as never);
	});

	it("names the default agent and preset on the main pane, leaving the task itself following the default", async () => {
		resolveAsDefault();

		await launchTaskPty(makeProject(), makeTask({ agentId: null, configId: null }), WORKTREE);

		expect(vi.mocked(data.updateTask)).toHaveBeenCalledWith(
			expect.anything(),
			TASK_ID,
			expect.objectContaining({
				sessionState: { panes: [expect.objectContaining({ agentId: "builtin-claude", configId: "claude-bypass", agentFromDefault: true })] },
			}),
		);
		// The task itself keeps following the default, so a relaunch picks up a changed one.
		const patch = vi.mocked(data.updateTask).mock.calls[0]?.[2];
		expect(patch).not.toHaveProperty("agentId");
		expect(patch).not.toHaveProperty("configId");
	});

	it("does not mark a picked agent as the default", async () => {
		await launchTaskPty(makeProject(), makeTask({ agentId: "builtin-claude", configId: "claude-default" }), WORKTREE, "builtin-claude", "claude-default");

		const pane = vi.mocked(data.updateTask).mock.calls[0]?.[2].sessionState?.panes[0];
		expect(pane?.agentFromDefault).toBeUndefined();
	});

	it("keeps the default marker when the pane is resumed with its own agent", async () => {
		const priorMain = { agentCmd: "claude", sessionId: "s-1", agentId: "builtin-claude", configId: "claude-bypass", agentFromDefault: true };
		const task = makeTask({ agentId: null, configId: null, sessionState: { panes: [priorMain] } });

		await launchTaskPty(makeProject(), task, WORKTREE, "builtin-claude", "claude-bypass", false, true, { sessionId: "s-1" });

		const pane = vi.mocked(data.updateTask).mock.calls[0]?.[2].sessionState?.panes[0];
		expect(pane).toMatchObject({ agentId: "builtin-claude", agentFromDefault: true });
	});

	describe("the preset recorded on the main pane", () => {
		const reopenMain = async (resolvedConfig: { id: string } | undefined) => {
			vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({ command: "claude", extraEnv: {}, config: resolvedConfig } as never);
			// The card follows the last extra spawned, so its preset belongs to that extra.
			const task = makeTask({ agentId: "builtin-codex", configId: "extra-preset", sessionState: { panes: [{ main: true, agentCmd: "claude", sessionId: "s-1", agentId: "builtin-claude", configId: null }] } });
			await launchTaskPty(makeProject(), task, WORKTREE, "builtin-claude", null, false, true, { sessionId: "s-1" });
			return vi.mocked(data.updateTask).mock.calls[0]?.[2].sessionState?.panes[0];
		};

		it("is the preset the launch resolved when the saved one was none, never the card's", async () => {
			expect((await reopenMain({ id: "claude-default" }))?.configId).toBe("claude-default");
		});

		it("stays none when the agent has no preset to resolve, never the card's", async () => {
			expect((await reopenMain(undefined))?.configId).toBeNull();
		});
	});

	it("a launch with no agent records the default agent's resolved preset, or none, never the card's", async () => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { id: "builtin-claude", baseCommand: "claude" }, config: undefined, agentFamily: "claude",
		} as never);
		await launchTaskPty(makeProject(), makeTask({ agentId: "builtin-codex", configId: "extra-preset" }), WORKTREE, null, null, false, true, { sessionId: "s-1" });
		const pane = vi.mocked(data.updateTask).mock.calls[0]?.[2].sessionState?.panes[0];
		expect(pane).toMatchObject({ agentId: "builtin-claude", configId: null });
	});

	describe("saved extras of a resumed task", () => {
		const main = { main: true, agentCmd: "claude", sessionId: "s-1", agentId: "builtin-claude", configId: "claude-default" };
		const extra = { main: false, agentCmd: "codex", sessionId: "s-2", agentId: "builtin-codex", configId: "codex-default", paneId: "%9" };
		const resumeWith = async (opts: { sessionId: string; parkExtras?: boolean }) => {
			await launchTaskPty(makeProject(), makeTask({ sessionState: { panes: [main, extra] } }), WORKTREE, "builtin-claude", "claude-default", false, true, opts);
			return vi.mocked(data.updateTask).mock.calls[0]?.[2].sessionState?.panes ?? [];
		};

		it("are written parked, with no live pane, when the launch is asked to park them", async () => {
			expect((await resumeWith({ sessionId: "s-1", parkExtras: true }))[1]).toMatchObject({ agentId: "builtin-codex", sessionId: "s-2", paneId: null, parked: true });
		});

		it("are written unparked otherwise", async () => {
			const written = (await resumeWith({ sessionId: "s-1" }))[1];
			expect(written).toMatchObject({ paneId: null });
			expect(written.parked).toBeUndefined();
		});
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

	it("still probes tmux for a virtual project's pre-existing session", async () => {
		await launchTaskPty(makeProject({ kind: "virtual" }), makeTask(), WORKTREE);

		expect(tmux.hasSession).toHaveBeenCalledWith(`dev3-${TASK_ID.slice(0, 8)}`, { socket: "dev3" });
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

	it("hands the native session the same env the tmux path would get, plus the prompt env tmux sets globally", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		await launchTaskPty(makeProject(), makeTask({ terminalBackend: "native" }), WORKTREE);

		const tmuxEnv = vi.mocked(pty.createSession).mock.calls[0][4];
		const nativeEnv = vi.mocked(pty.createNativeTaskSession).mock.calls[0][4];
		expect(nativeEnv).toEqual({ ...tmuxEnv, ZDOTDIR: "/tmp/dev3-shell", DEV3_WORKTREE_ROOT: WORKTREE });
	});

	it("skips the virtual-project side shell instead of splitting a tmux pane", async () => {
		await launchTaskPty(makeProject({ kind: "virtual" }), makeTask({ terminalBackend: "native" }), WORKTREE);

		expect(pty.createNativeTaskSession).toHaveBeenCalledTimes(1);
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

	it("asks for the native flavour and keeps the launch free of any tmux call", async () => {
		await launchTaskPty(setupProject(), makeTask({ terminalBackend: "native" }), WORKTREE, null, null, true);

		expect(vi.mocked(sharedPure.buildSetupStartupWrapper)).toHaveBeenCalledWith(
			expect.objectContaining({
				setupPath: SETUP_SCRIPT,
				cmdPath: CMD_SCRIPT,
				worktreePath: WORKTREE,
				nativeBackend: true,
				launchMode: "parallel",
			}),
		);
		expect(pty.createNativeTaskSession).toHaveBeenCalledTimes(1);
		expect(pty.createSession).not.toHaveBeenCalled();
		expect(tmuxCalls()).toEqual([]);
	});

	// Writing that file is the wrapper's ONLY way to report a failed setupScript,
	// and the path is not derivable inside the pure builder.
	it("hands the wrapper the exit-code path to write, after stopping any previous watch", async () => {
		const task = makeTask();
		await launchTaskPty(setupProject(), task, WORKTREE, null, null, true);

		const args = vi.mocked(sharedPure.buildSetupStartupWrapper).mock.calls[0][0];
		expect(args.setupExitPath).toBe(setupExitCodePath(task.id));
		// A relaunch must not leave the previous launch's timer running.
		expect(vi.mocked(watch.stopSetupFailureWatch)).toHaveBeenCalledWith(task.id);
	});

	// The app that launched is the only process that can act on the verdict, so
	// it watches the file itself instead of waiting to be pinged.
	it("watches for the setup verdict, and only when setup runs", async () => {
		const task = makeTask();
		await launchTaskPty(setupProject(), task, WORKTREE, null, null, true);
		expect(vi.mocked(watch.watchSetupFailure)).toHaveBeenCalledWith(task.id, expect.any(Function), { onSuccess: undefined });

		vi.mocked(watch.watchSetupFailure).mockClear();
		await launchTaskPty(setupProject(), makeTask(), WORKTREE, null, null, false);
		expect(vi.mocked(watch.watchSetupFailure)).not.toHaveBeenCalled();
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

	// A launch is the answer to the previous run's verdict — including the "start
	// anyway" relaunch, which would otherwise re-show the card it came from.
	it("clears a previous setup failure before launching", async () => {
		await launchTaskPty(setupProject(), makeTask({ setupFailedExitCode: 127 }), WORKTREE, null, null, true);

		expect(vi.mocked(data.updateTask)).toHaveBeenCalledWith(
			expect.anything(),
			expect.any(String),
			{ setupFailedExitCode: null, setupFailedAgentRunning: null },
		);
	});

	// Which offer the pane may make hangs entirely on this flag: a parallel tmux
	// launch splits the agent pane BEFORE setup, so a failure finds it alive and
	// "start the agent anyway" would destroy a working session.
	it("records that the agent was already running for a parallel tmux launch", async () => {
		const task = makeTask({ terminalBackend: "tmux" });
		await launchTaskPty(setupProject({ setupScriptLaunchMode: "parallel" }), task, WORKTREE, null, null, true);

		const onFailure = vi.mocked(watch.watchSetupFailure).mock.calls[0][1];
		vi.mocked(data.updateTask).mockClear();
		await onFailure(1, null);

		expect(vi.mocked(data.updateTask)).toHaveBeenCalledWith(
			expect.anything(),
			task.id,
			{ setupFailedExitCode: 1, setupFailedAgentRunning: true },
		);
	});

	it("records that the agent never started for a blocking tmux launch", async () => {
		const task = makeTask({ terminalBackend: "tmux" });
		await launchTaskPty(setupProject({ setupScriptLaunchMode: "blocking" }), task, WORKTREE, null, null, true);

		const onFailure = vi.mocked(watch.watchSetupFailure).mock.calls[0][1];
		vi.mocked(data.updateTask).mockClear();
		await onFailure(1, null);

		expect(vi.mocked(data.updateTask)).toHaveBeenCalledWith(
			expect.anything(),
			task.id,
			{ setupFailedExitCode: 1, setupFailedAgentRunning: false },
		);
	});

	// The re-run computes the same answer the launch did instead of reading the
	// task back — a dismissal clears the flag, and reading it there made every
	// re-run failure claim the agent had never started.
	it("re-run recomputes whether the agent is running rather than reading it back", async () => {
		const task = makeTask({ terminalBackend: "tmux", setupFailedAgentRunning: null });
		const project = setupProject({ setupScriptLaunchMode: "parallel" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(settingsConfig.resolveOperationalProjectConfig).mockResolvedValue({
			setupScript: "bun install\n", setupScriptLaunchMode: "parallel", env: {}, devScript: "", portCount: 0,
		} as never);

		await tmuxPtyHandlers.rerunSetupScript({ taskId: task.id });

		const onFailure = vi.mocked(watch.watchSetupFailure).mock.calls[vi.mocked(watch.watchSetupFailure).mock.calls.length - 1][1];
		vi.mocked(data.updateTask).mockClear();
		await onFailure(1, null);

		expect(vi.mocked(data.updateTask)).toHaveBeenCalledWith(
			expect.anything(),
			task.id,
			{ setupFailedExitCode: 1, setupFailedAgentRunning: true },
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

	describe("Open in Yazi on a tmux task", () => {
		beforeEach(() => {
			vi.mocked(data.getProject).mockResolvedValue(makeProject());
			vi.mocked(data.getTask).mockResolvedValue(makeTask());
		});

		it("answers with the install hint when yazi is missing, and splits nothing", async () => {
			vi.mocked(which).mockResolvedValueOnce(null);

			await expect(tmuxPtyHandlers.openFileBrowser({ taskId: TASK_ID, projectId: "proj-1" }))
				.resolves.toMatchObject({ notInstalled: true, installCommand: expect.stringContaining("yazi") });
			expect(tmux.splitWindow).not.toHaveBeenCalled();
		});

		// The script path in the launch command is what the fileBrowser marker finds,
		// so the pane is labelled, toggled and kept out of pane-run placement on tmux too.
		it("opens yazi through the shared aux-pane seam, running the yazi script", async () => {
			await tmuxPtyHandlers.openFileBrowser({ taskId: TASK_ID, projectId: "proj-1" });

			expect(vi.mocked(sharedPure.writeLaunchScript)).toHaveBeenCalledWith(`/tmp/dev3/${TASK_ID}/yazi.sh`, "yazi\n");
			expect(vi.mocked(auxPanes.openAuxPane)).toHaveBeenCalledWith(expect.objectContaining({
				purpose: "fileBrowser",
				placement: "below",
				cwd: WORKTREE,
				socket: "dev3",
				tmuxCommand: `bash "/tmp/dev3/${TASK_ID}/yazi.sh"`,
			}));
			expect(tmux.splitWindow).not.toHaveBeenCalled();
		});

		it("closes the yazi pane instead when one is alive", async () => {
			vi.mocked(auxPanes.auxPaneAlive).mockResolvedValueOnce(true);

			await tmuxPtyHandlers.openFileBrowser({ taskId: TASK_ID, projectId: "proj-1" });

			expect(vi.mocked(auxPanes.closeAuxPane)).toHaveBeenCalledWith(expect.anything(), "fileBrowser", "dev3");
			expect(vi.mocked(auxPanes.openAuxPane)).not.toHaveBeenCalled();
			expect(tmux.killPane).not.toHaveBeenCalled();
		});
	});

	describe("Open in Yazi", () => {
		const nativeTask = () => makeTask({ terminalBackend: "native" });
		beforeEach(() => {
			vi.mocked(data.getProject).mockResolvedValue(makeProject());
			vi.mocked(data.getTask).mockResolvedValue(nativeTask());
		});

		it("opens a below pane running a yazi script when none is alive, never touching tmux", async () => {
			await tmuxPtyHandlers.openFileBrowser({ taskId: TASK_ID, projectId: "proj-1" });

			expect(vi.mocked(sharedPure.writeLaunchScript)).toHaveBeenCalledWith(`/tmp/dev3/${TASK_ID}/yazi.sh`, "yazi\n");
			expect(vi.mocked(auxPanes.openAuxPane)).toHaveBeenCalledWith(expect.objectContaining({
				purpose: "fileBrowser",
				focusNewPane: true,
				placement: "below",
				cwd: WORKTREE,
				nativeLaunch: { executable: "/bin/zsh", argv: [`/tmp/dev3/${TASK_ID}/yazi.sh`] },
			}));
			expect(vi.mocked(auxPanes.closeAuxPane)).not.toHaveBeenCalled();
			expect(tmuxCalls()).toEqual([]);
		});

		it("closes the pane instead when one is alive", async () => {
			vi.mocked(auxPanes.auxPaneAlive).mockResolvedValueOnce(true);

			await tmuxPtyHandlers.openFileBrowser({ taskId: TASK_ID, projectId: "proj-1" });

			expect(vi.mocked(auxPanes.closeAuxPane)).toHaveBeenCalledWith(expect.anything(), "fileBrowser", "dev3");
			expect(vi.mocked(auxPanes.openAuxPane)).not.toHaveBeenCalled();
		});

		it("reports yazi as not installed without opening anything", async () => {
			vi.mocked(which).mockResolvedValueOnce(null);

			await expect(tmuxPtyHandlers.openFileBrowser({ taskId: TASK_ID, projectId: "proj-1" }))
				.resolves.toMatchObject({ notInstalled: true });
			expect(vi.mocked(auxPanes.openAuxPane)).not.toHaveBeenCalled();
		});
	});

	// The launch runs the setup script inside the agent session's env, so a re-run
	// must see the same project env, global agent defaults included.
	it("re-run gives the setup script the project env with the global agent defaults", async () => {
		const task = makeTask({ terminalBackend: "tmux" });
		const project = setupProject();
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(settingsConfig.resolveOperationalProjectConfig).mockResolvedValue({
			setupScript: "bun install\n", setupScriptLaunchMode: "parallel", env: {}, devScript: "", portCount: 0,
		} as never);
		vi.mocked(repoConfig.resolveProjectEnv).mockResolvedValueOnce({ FROM_DEFAULTS: "1" });

		await tmuxPtyHandlers.rerunSetupScript({ taskId: task.id });

		expect(repoConfig.resolveProjectEnv).toHaveBeenCalledWith(project, task.worktreePath, { foreignCode: task.foreignCode });
		expect(vi.mocked(auxPanes.openAuxPane)).toHaveBeenCalledWith(
			expect.objectContaining({ env: expect.objectContaining({ FROM_DEFAULTS: "1" }) }),
		);
	});

	it("asks for the tmux flavour for an unmarked task", async () => {
		await launchTaskPty(setupProject(), makeTask(), WORKTREE, null, null, true);

		expect(vi.mocked(sharedPure.buildSetupStartupWrapper)).toHaveBeenCalledWith(
			expect.objectContaining({ nativeBackend: false, launchMode: "parallel" }),
		);
		expect(pty.createSession).toHaveBeenCalledTimes(1);
	});

	// Windows stamps new tasks native at creation; an explicitly tmux-marked task
	// there must still be routed to tmux — which then fails on its POSIX-only
	// guard — never quietly switched to the backend that happens to work.
	it("keeps an explicitly tmux task on the tmux path on Windows", async () => {
		const realPlatform = process.platform;
		Object.defineProperty(process, "platform", { value: "win32", writable: true });
		try {
			await launchTaskPty(setupProject(), makeTask({ terminalBackend: "tmux" }), WORKTREE, null, null, true)
				.catch(() => undefined);
		} finally {
			Object.defineProperty(process, "platform", { value: realPlatform, writable: true });
		}

		expect(pty.createNativeTaskSession).not.toHaveBeenCalled();
		expect(vi.mocked(sharedPure.buildSetupStartupWrapper)).toHaveBeenCalledWith(
			expect.objectContaining({ nativeBackend: false }),
		);
	});

	it("forwards the project's blocking launch mode", async () => {
		await launchTaskPty(
			setupProject({ setupScriptLaunchMode: "blocking" }),
			makeTask(),
			WORKTREE,
			null,
			null,
			true,
		);

		expect(vi.mocked(sharedPure.buildSetupStartupWrapper)).toHaveBeenCalledWith(
			expect.objectContaining({ nativeBackend: false, launchMode: "blocking" }),
		);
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

	it("keeps a failure recorded for this very launch (it exited at once) and clears one of an older launch", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		const row = (sessionId: string) => ({ launchFailure: { exitCode: 2, at: "t", output: null, neverStarted: true, sessionId } }) as Task;
		// The pane binding is a locked write too: the failure clear is the mutator that reads the row's failure.
		const mutator = vi.mocked(data.updateTaskWith).mock.calls.map((call) => call[2] as (t: Task) => { updates: Partial<Task> })
			.find((candidate) => "launchFailure" in candidate(row("older-launch")).updates)!;
		expect(mutator(row(persistedSessionId())).updates).toEqual({});
		expect(mutator(row("older-launch")).updates).toEqual({ launchFailure: undefined });
	});

	it("puts the report on the agent's own script when a setup script runs first", async () => {
		await launchTaskPty(makeProject({ setupScript: "bun install\n" }), makeTask(), WORKTREE, null, null, true);

		const calls = vi.mocked(sharedPure.buildCmdScript).mock.calls;
		const withReport = calls.filter(([, , options]) => options?.exitReport);
		expect(withReport).toHaveLength(1);
		expect(withReport[0]![0]).toBe("claude");
	});

	function launchReport(): { launchId: string; startReceipts: boolean } {
		const reports = exitReports() as string[][];
		expect(reports).toHaveLength(1);
		const launchId = reports[0]![reports[0]!.length - 1]!;
		expect(reports[0]).toEqual(["dev3", "hook", "agent-exited", "--task", TASK_ID, "--session", launchId]);
		return { launchId, startReceipts: agentSessionRecord(TASK_ID, launchId)!.startReceipts };
	}

	it("a launch that replaces the session cancels a reopen still waiting to add its extra agents; a reconnect does not", async () => {
		const reconnect = beginSetupRestore(TASK_ID);
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false, { skipSessionPersist: true });
		expect(setupRestoreIsCurrent(TASK_ID, reconnect)).toBe(true);
		expect(watch.stopSetupFailureWatch).not.toHaveBeenCalled();
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false);
		expect(setupRestoreIsCurrent(TASK_ID, reconnect)).toBe(false);
	});

	it("registers nothing when reattaching to a surviving tmux session — no new agent runs", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false, { skipSessionPersist: true });
		expect(exitReports()).toEqual([]);
	});

	it("reports a resumed conversation's exit under a launch id of its own, never the old session id: a resume sends no SessionStart", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true, { sessionId: "old-session" });
		const { launchId, startReceipts } = launchReport();
		expect(launchId).not.toBe("old-session");
		expect(startReceipts).toBe(false);
		expect(agentSessionRecord(TASK_ID, "old-session")).toBeNull();
	});

	it("gives every resume of the same conversation a launch id of its own", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true, { sessionId: "old-session" });
		const first = launchReport().launchId;
		vi.mocked(sharedPure.buildCmdScript).mockClear();
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true, { sessionId: "old-session" });
		const second = launchReport().launchId;
		expect(second).not.toBe(first);
		expect(isLatestAgentLaunch(TASK_ID, second)).toBe(true);
		expect(isLatestAgentLaunch(TASK_ID, first)).toBe(false);
	});

	it("a resume's early exit is not 'early' (it never expected a SessionStart) and leaves the pane's conversation resumable", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true, { sessionId: "old-session" });
		const { launchId } = launchReport();
		expect(noteAgentExited(TASK_ID, launchId, 2)).toBe("crashed");
		const failure = { exitCode: 2, at: "t", output: null, neverStarted: false, sessionId: launchId };
		expect(mainAgentNeverStarted({ launchFailure: failure, sessionState: { panes: [{ sessionId: "old-session" }] } } as unknown as Task)).toBe(false);
	});

	it("clears the failure of an earlier launch when a resume starts, but keeps one recorded for the resume itself", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true, { sessionId: "old-session" });
		const { launchId } = launchReport();
		const row = (sessionId: string) => ({ launchFailure: { exitCode: 2, at: "t", output: null, neverStarted: true, sessionId } }) as Task;
		const mutator = vi.mocked(data.updateTaskWith).mock.calls.map((call) => call[2] as (t: Task) => { updates: Partial<Task> })
			.find((candidate) => "launchFailure" in candidate(row("earlier-launch")).updates)!;
		expect(mutator(row("earlier-launch")).updates).toEqual({ launchFailure: undefined });
		expect(mutator(row(launchId)).updates).toEqual({});
	});

	it("gives a resume without a conversation id a launch id of its own and no start receipts", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true);
		const { launchId, startReceipts } = launchReport();
		expect(launchId).toMatch(/^[0-9a-f-]{36}$/);
		expect(startReceipts).toBe(false);
	});

	it("falls back to an exit-only report when the worktree's settings lack dev3's SessionStart hook", async () => {
		vi.mocked(claudeSessionStartHookInstalled).mockReturnValue(false);
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		expect(launchReport().startReceipts).toBe(false);
	});

	it("falls back to an exit-only report when the shared hook CLI predates the start receipt", async () => {
		vi.mocked(hookCliSupports).mockImplementation(async (method) => method !== "agent.sessionStarted");
		try {
			await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		} finally {
			vi.mocked(hookCliSupports).mockImplementation(async () => true);
		}
		expect(launchReport().startReceipts).toBe(false);
		expect(agentSessionRecord(TASK_ID, persistedSessionId())).toBeNull();
	});

	it("reports nothing when the shared hook CLI predates agent-exited — no unknown-command exit line", async () => {
		vi.mocked(hookCliSupports).mockImplementation(async () => false);
		try {
			await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		} finally {
			vi.mocked(hookCliSupports).mockImplementation(async () => true);
		}
		expect(exitReports()).toEqual([]);
	});

	it.each(["codex"])("bakes an exit-only report into a %s launch", async (baseCommand) => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: baseCommand, extraEnv: {}, agent: { baseCommand }, config: undefined, agentFamily: baseCommand,
		} as never);
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(false);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [], hooksSpec: () => ({ kind: "codex" }) } as never);
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		expect(launchReport().startReceipts).toBe(false);
	});

	it("bakes the same report into a native-backend launch", async () => {
		vi.mocked(agents.resolveCommandForProject).mockResolvedValue({
			command: "codex", extraEnv: {}, agent: { baseCommand: "codex" }, config: undefined, agentFamily: "codex",
		} as never);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [], hooksSpec: () => ({ kind: "codex" }) } as never);
		await launchTaskPty(makeProject(), makeTask({ terminalBackend: "native" }), WORKTREE);
		expect(launchReport().startReceipts).toBe(false);
	});

	it("reports nothing for a plain-shell launch", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, false, { shellNotice: "parked" });
		expect(exitReports()).toEqual([]);
	});

	it("registers the new id of a Start Fresh resume", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE, null, null, false, true, { freshSessionId: "fresh-1" });
		expect(agentSessionRecord(TASK_ID, "fresh-1")?.launchedAt).not.toBeNull();
	});
});

describe("a new launch supersedes the previous run's failure", () => {
	afterEach(() => {
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(false);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [] } as never);
	});
	const failure = { exitCode: 2, at: "2026-11-19T10:00:00Z", output: null, neverStarted: true, sessionId: "dead-1" };
	/** The mutator is what decides, against the row under the lock. */
	const clearPatches = () => vi.mocked(data.updateTaskWith).mock.calls.map(([, , mutator]) => (mutator as (t: Task) => { updates: Partial<Task> })(makeTask({ launchFailure: failure })).updates);

	it("clears the failure of the row when an agent launches", async () => {
		await launchTaskPty(makeProject(), makeTask(), WORKTREE);
		expect(clearPatches().filter((patch) => "launchFailure" in patch)).toEqual([{ launchFailure: undefined }]);
		const mutator = vi.mocked(data.updateTaskWith).mock.calls.map((call) => call[2] as (t: Task) => { updates: Partial<Task> })
			.find((candidate) => "launchFailure" in candidate(makeTask({ launchFailure: failure })).updates)!;
		expect(mutator(makeTask()).updates).toEqual({});
	});

	it("keeps the never-started verdict when the replacement launch is refused before it starts", async () => {
		const task = makeTask({ launchFailure: failure, sessionState: { panes: [{ agentCmd: "claude", sessionId: "dead-1", main: true }] } });
		vi.mocked(agents.resolveCommandForProject).mockRejectedValueOnce(new Error("Custom executable is unavailable"));
		await expect(launchTaskPty(makeProject(), task, WORKTREE, null, null, false, true, { freshSessionId: "fresh-attempt", freshWithTaskPrompt: true }))
			.rejects.toThrow("Custom executable is unavailable");
		expect(task.launchFailure).toEqual(failure);
		// Nothing was written before the refusal, so the restore finds pane 0 on its old id and changes nothing.
		for (const [, , mutator] of vi.mocked(data.updateTaskWith).mock.calls) {
			expect((mutator as (t: Task) => { updates: Partial<Task> })(task).updates).toEqual({});
		}
		expect(vi.mocked(data.updateTask).mock.calls.some(([, , updates]) => "launchFailure" in updates)).toBe(false);
	});

	it("keeps the persisted main marked as never started when terminal creation is rejected after its new id was written", async () => {
		// A Claude-like agent takes the new id before it starts; the default mock agent takes none.
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(true);
		vi.mocked(getAgentAdapter).mockReturnValue({ trustKinds: [], hooksSpec: () => null } as never);
		const prior = { main: true, agentCmd: "claude", agentId: null, configId: null, sessionId: "dead-1" };
		const task = makeTask({ launchFailure: failure, sessionState: { panes: [prior, { agentCmd: "bash", agentId: null, configId: null, sessionId: null, paneId: "%5" }] } });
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
		vi.mocked(pty.createSession).mockImplementationOnce(() => { throw new Error("spawn failed"); });

		await expect(launchTaskPty(makeProject(), task, WORKTREE, null, null, false, true, { freshSessionId: "attempt-1", freshWithTaskPrompt: true })).rejects.toThrow("spawn failed");

		expect(persisted.sessionState?.panes[0]).toMatchObject({ sessionId: "dead-1" });
		expect(persisted.sessionState?.panes[1]).toMatchObject({ agentCmd: "bash" });
		expect(persisted.launchFailure).toEqual(failure);
		expect(mainAgentNeverStarted(persisted)).toBe(true);
	});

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

	it("keeps the verdict when the session itself cannot be created", async () => {
		const task = makeTask({ launchFailure: failure });
		vi.mocked(pty.createSession).mockImplementationOnce(() => { throw new Error("spawn failed"); });
		await expect(launchTaskPty(makeProject(), task, WORKTREE)).rejects.toThrow("spawn failed");
		expect(task.launchFailure).toEqual(failure);
		expect(data.updateTaskWith).not.toHaveBeenCalled();
	});

	it.each([
		["a reconnect", { skipSessionPersist: true }],
		["a plain shell", { shellNotice: "parked" }],
	])("keeps the failure through %s", async (_label, opts) => {
		await launchTaskPty(makeProject(), makeTask({ launchFailure: failure }), WORKTREE, null, null, false, false, opts);
		expect(data.updateTaskWith).not.toHaveBeenCalled();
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

	it("keeps the empty brief for a healed pane that starts on a new conversation", async () => {
		await launchTaskPty(makeProject(), makeTask({ description: "Fix the login bug" }), WORKTREE, null, null, false, true, { freshSessionId: "fresh-1" });
		expect(promptOf()).toBe("");
	});
});
