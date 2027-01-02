import { lastTurn } from "../extra-agent-exit-state";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { planMainHalfLayout } from "../../shared/main-half-layout";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { mkdir, rm } from "node:fs/promises";
import { useAutoClock } from "../../../test-auto-clock";
import { presetPromptForTaskType, withPresetPrompt } from "../../shared/types";
import type { GlobalSettings, Project, Task } from "../../shared/types";
import { LOCAL_MERGE_SHARED_FOLDER_ERROR, getPreparingStageProgress, resolveTaskCompareBaseBranch } from "../../shared/types";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { ptyWsUrl } from "../pty-server-access";
import * as agentAccounts from "../agent-accounts";
import { chooseTaskCodexConversations, claimCodexChoices } from "../codex-task-selection";
import { activatePane, closePane, createSplitTree, getPaneRects, listPaneIds, serializeSplitTree, splitPane, type SplitOrientation, type SplitTree } from "../../shared/split-tree";

// ---- Mocks ----

vi.mock("../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: vi.fn((_project: unknown, path: string | null | undefined) => path ?? ""),
	worktreeAccessState: vi.fn(() => "present"),
}));
vi.mock("../launch-location", () => ({
	getLaunchLocationIssue: vi.fn(async () => null),
	installBundleCopy: vi.fn(async () => ({ launch: "/Applications/dev-3.0.app", replaced: false })),
	scheduleRelaunch: vi.fn(),
}));
vi.mock("electrobun/bun", () => ({
	PATHS: {
		VIEWS_FOLDER: "/fake-bundle/Resources/app/views/",
	},
	Utils: {
		showMessageBox: vi.fn(),
		showNotification: vi.fn(),
		openFileDialog: vi.fn(),
		quit: vi.fn(),
		clipboardAvailableFormats: vi.fn(() => []),
		clipboardReadImage: vi.fn(() => null),
		clipboardWriteImage: vi.fn(),
		showItemInFolder: vi.fn(),
	},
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
}));

const mockBundledChangelog: any[] = [];
// launchTaskPty would otherwise scan the real ~/.dev3.0/bin/dev3 for the exit-report method.
vi.mock("../hook-cli-capability", () => ({ hookCliSupports: vi.fn(async () => false), hookCliFilePath: () => "/tmp/dev3" }));
vi.mock("../changelog-bundled", () => ({
	get BUNDLED_CHANGELOG() { return mockBundledChangelog; },
}));

vi.mock("../pr-watch-runner", () => ({ runPrWatches: vi.fn(async () => undefined), mergeOfferHeld: vi.fn(() => false), hasMergeOfferHold: vi.fn(() => false) }));

vi.mock("../data", () => ({
	// Unfiltered reads mirror the filtered mock: these suites run with the harness setting off and no harness tasks.
	loadTasksUnfiltered: vi.fn((...args: unknown[]) => (data.loadTasks as (...a: unknown[]) => unknown)(...args)),
	getProject: vi.fn(),
	getTask: vi.fn(),
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => Promise.resolve([])),
	ensureBuiltinOperationsBoard: vi.fn(() => Promise.resolve(undefined)),
	addVirtualProject: vi.fn(),
	loadTasks: vi.fn(),
	updateTask: vi.fn(),
	setTaskPriority: vi.fn(),
	setTaskHidden: vi.fn(),
	deriveTaskBaseBranch: vi.fn((project: any, branch?: string | null) => branch || project.defaultBaseBranch),
	addTask: vi.fn(),
	addProject: vi.fn(),
	reorderProjects: vi.fn(),
	deleteTask: vi.fn(),
	moveTaskToProject: vi.fn(),
	removeProject: vi.fn(),
	updateProject: vi.fn(),
	updateProjectWith: vi.fn(),
	getLastPickedFolder: vi.fn(),
	setLastPickedFolder: vi.fn(),
	updateTaskWith: vi.fn(),
	loadLastRoute: vi.fn(),
	saveLastRoute: vi.fn(),
}));

vi.mock("../git-init-in-place", () => ({
	probeGitInit: vi.fn(async () => null),
	initGitInPlace: vi.fn(),
	untrackingParentRepo: vi.fn(async () => null),
}));

vi.mock("../git", () => ({
	removeWorktree: vi.fn(),
	// A fresh fixture folder: the failure judge clears it.
	assertWorkspaceReclaimable: vi.fn(async () => undefined),
	createWorktree: vi.fn(),
	isGitRepo: vi.fn(),
	getDefaultBranch: vi.fn(),
	fetchOrigin: vi.fn().mockResolvedValue(true),
	fetchCompareRef: vi.fn().mockResolvedValue(true),
	fetchOriginBranches: vi.fn().mockResolvedValue(true),
	forkRemoteOf: vi.fn().mockResolvedValue(null),
	fetchFork: vi.fn().mockResolvedValue(true),
	listRemotes: vi.fn().mockResolvedValue(["origin"]),
	hasOriginRemote: vi.fn().mockResolvedValue(true),
	detectDefaultCompareRef: vi.fn(async (_path: string, baseBranch: string) => `origin/${baseBranch}`),
	// The real cascade, so a test that stubs detectDefaultCompareRef still steers
	// every caller: explicit ref wins, otherwise git decides.
	resolveCompareRef: vi.fn(async (path: string, baseBranch: string, explicit?: string) =>
		explicit || git.detectDefaultCompareRef(path, baseBranch)),
	resolveConfiguredCompareRef: vi.fn(async (path: string, baseBranch: string, configured: string) =>
		await git.refExists(path, configured) ? configured : git.resolveCompareRef(path, baseBranch)),
	isForeignBranchRef: vi.fn().mockResolvedValue(false),
	localBranchNameForRef: vi.fn(async (_path: string, ref: string) => ref.replace(/^origin\//, "")),
	refAuthorAndSubject: vi.fn().mockResolvedValue({ author: null, subject: null }),
	refExists: vi.fn().mockResolvedValue(true),
	isRefMergedInto: vi.fn().mockResolvedValue(false),
	getBranchStatus: vi.fn(),
	listBranchCommitMessages: vi.fn().mockResolvedValue([]),
	getTaskDiff: vi.fn(),
	getUncommittedChanges: vi.fn(),
	getUnpushedCount: vi.fn(),
	getUnpreservedCount: vi.fn(),
	isPreservedOutsideBranch: vi.fn().mockResolvedValue(false),
	getBehindOriginCount: vi.fn().mockResolvedValue(0),
	getBranchDiffStats: vi.fn(),
	canRebaseCleanly: vi.fn(),
	isContentMergedInto: vi.fn(),
	commitOnRefAsOf: vi.fn(async () => "base-at-decline"),
	isBranchMergedViaGitHubPR: vi.fn(),
	cloneRepo: vi.fn(),
	extractRepoName: vi.fn(),
	getCurrentBranch: vi.fn(),
	getHeadSha: vi.fn(),
	isWorktreeDirty: vi.fn(),
	isWorktreeDirtyOrUnknown: vi.fn(),
	listBranches: vi.fn(),
	pullOrigin: vi.fn(),
	saveDiffSnapshot: vi.fn().mockResolvedValue(undefined),
	taskDir: vi.fn(),
	virtualWorkDir: vi.fn((p: any, t: any) => `${p.path}/${String(t.id).slice(0, 8)}/work`),
	getRepoTopLevel: vi.fn().mockResolvedValue(null),
	createOpsWorktree: vi.fn(),
	resolveReadOnlyCompareRef: vi.fn(async (_repo: string, base: string) => `origin/${base}`),
	pruneWorktrees: vi.fn().mockResolvedValue(undefined),
	resolvePathInsideOpsTaskFolder: vi.fn((attached: string) => attached),
	run: vi.fn(),
	getOriginUrl: vi.fn().mockResolvedValue("https://github.com/test/repo.git"),
	resolveRef: vi.fn().mockResolvedValue("1111111111111111111111111111111111111111"),
}));

vi.mock("../github", () => ({
	runGitHub: vi.fn(),
	readTaskPullRequest: vi.fn(),
	// Batched state read of a task's earlier PRs. Default: GitHub knows none of them.
	readPullRequestStates: vi.fn().mockResolvedValue(new Map()),
	listOpenPullRequests: vi.fn(),
	// Whether `gh` can operate here at all. Its own behaviour lives in
	// github.test.ts; here it is a switch so a handler can be tested both ways.
	isGitHubRepo: vi.fn().mockResolvedValue(true),
	isNotAGitHubRepoError: vi.fn().mockReturnValue(false),
	// The one gh query behind both PR detection and Merge's route choice. Its
	// parsing lives in github.test.ts; here it is the switch that decides whether a
	// task has an open PR. Default: none, so Merge takes the local squash route.
	findOpenPullRequest: vi.fn().mockResolvedValue({ pr: null, isGitHub: true }),
	// The reviewed PR for a review ref; its owner filtering lives in github.test.ts.
	findPullRequestForHead: vi.fn().mockResolvedValue(null),
	resolveMergeMethod: vi.fn().mockResolvedValue("squash"),
	isPullRequestMerged: vi.fn(),
	getPullRequestSnapshot: vi.fn().mockResolvedValue(null),
	getGitHubShellExports: vi.fn().mockResolvedValue([]),
	getGitHubCliStatus: vi.fn().mockResolvedValue({ authStatus: "authenticated", binaryPath: "gh", accounts: [] }),
	resolveGitHubAccount: async () => ({ host: "github.com", login: "me", active: true }),
}));

vi.mock("../pty-server", () => ({
	createSession: vi.fn(),
	createNativeTaskSession: vi.fn(),
	reattachNativeTaskSession: vi.fn(() => Promise.resolve(false)),
	destroySession: vi.fn(),
	destroySessionAwaited: vi.fn(() => Promise.resolve()),
	destroyNativeTaskSession: vi.fn(async () => undefined),
	hasSession: vi.fn(),
	hasDeadSession: vi.fn(),
	// Unmarked tasks are tmux — the native branches are exercised by their own suites.
	getSessionBackend: vi.fn(() => "tmux"),
	isNativeSessionSettling: vi.fn(() => false),
	tmuxSessionExists: vi.fn(() => true),
	listPaneIds: vi.fn(() => Promise.resolve(["%5"])),
	listPaneWindows: vi.fn(() => Promise.resolve([])),
	installPaneHooks: vi.fn(() => Promise.resolve()),
	refreshStalePaneHooks: vi.fn(() => Promise.resolve()),
	getPtyPort: vi.fn(() => 9999),
	getSessionProjectId: vi.fn(() => null),
	getSessionSocket: vi.fn(() => "dev3"),
	getSessionTmuxName: vi.fn((key: string) => `dev3-${key.slice(0, 8)}`),
	getSessionType: vi.fn(() => null),
	isProjectSessionKey: vi.fn(() => false),
	capturePane: vi.fn(),
	applyTmuxTheme: vi.fn(),
}));

// The tmux module stays REAL — its singleton is rebuilt over the shared spawn
// mock so existing `mockSpawn.mock.calls` assertions (has-session, split-window,
// new-session …) observe the exact argv the client builds. Only the binary
// surface (selectBinary/probeVersion/dereferenceShim) is stubbed: those hit
// disk/probe logic that settings-config tests control per-case.
vi.mock("../tmux", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../tmux")>();
	const client = new actual.TmuxClient({ cwdExists: () => true, spawn: ((...args: unknown[]) => mockSpawn(...args)) as never });
	client.selectBinary = vi.fn(async (preferred: string) => preferred) as never;
	client.probeVersion = vi.fn(async () => "tmux 3.6a") as never;
	client.dereferenceShim = vi.fn((p: string) => (p === "/mock/dev3-home/bin/tmux" ? "/opt/homebrew/bin/tmux" : p)) as never;
	return { ...actual, tmux: client };
});

vi.mock("../system-clipboard", () => ({
	writeSystemClipboard: vi.fn(() => "pbcopy"),
}));

// The native pane runtime spawns real host processes, so it is mocked wholesale.
// Unmarked tasks are tmux and never reach it; the native suites drive these
// doubles directly.
const mockNativePanes = vi.hoisted(() => ({
	nativeTaskPanesState: vi.fn(async () => null as any),
	nativeTaskPaneLayout: vi.fn(async (..._args: any[]) => null as any),
	nativeTaskPanesAlive: vi.fn(async () => false),
	stopNativeTaskPanes: vi.fn(async () => undefined),
	nativeTaskPaneCommands: vi.fn(async () => [] as any[]),
	// Serves the same fake pane list as the tolerant read; the undecidable and
	// unreadable-record cases run against the real discovery path in
	// column-agent-strict-discovery.test.ts.
	nativeTaskPaneCommandsStrict: vi.fn(async () => ({ kind: "read", panes: await mockNativePanes.nativeTaskPaneCommands(), unreadable: [] as string[] })),
	nativeTaskPaneCommandsOf: vi.fn(() => [] as any[]),
	splitNativeTaskPane: vi.fn(async (..._args: any[]) => null as any),
	closeNativeTaskPane: vi.fn(async (..._args: any[]) => ({ sessionTornDown: false, state: null }) as any),
	focusNativeTaskPane: vi.fn(async (..._args: any[]) => null as any),
	setNativeTaskPaneLayout: vi.fn(async (..._args: any[]) => null as any),
	// The main-half baseline the pane set's record holds: a plain map per task.
	...(() => {
		const baselines = new Map<string, any>();
		return {
			storedNativeTaskPaneLayout: async (taskId: string) => {
				const tree = await mockNativePanes.nativeTaskPaneLayout(taskId);
				return tree ? { tree, mainHalf: baselines.get(taskId) } : null;
			},
			publishNativeTaskPaneLayout: (...args: any[]) => mockNativePanes.setNativeTaskPaneLayout(...args),
			nativeTaskPaneWindow: async (taskId: string) => {
				const tree = await mockNativePanes.nativeTaskPaneLayout(taskId);
				return tree ? { tree, panes: (await mockNativePanes.nativeTaskPanesState())?.panes ?? [], mainHalf: baselines.get(taskId) } : null;
			},
			setNativeMainHalf: async (taskId: string, baseline: any) => void (baseline === undefined ? baselines.delete(taskId) : baselines.set(taskId, baseline)),
		};
	})(),
}));
vi.mock("../native-task-panes", () => mockNativePanes);

// The real column splitter drives the tmux mock in spawn tests; wake tests stub it per describe.
vi.mock("../extra-agent-split", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../extra-agent-split")>();
	return { ...actual, splitExtraAgentPane: vi.fn(actual.splitExtraAgentPane) };
});

/** The native arm of the seam: its best answer is `unconfirmed`, never `delivered`. */
const mockSendPromptToNativePane = vi.fn(async () => ({ status: "unconfirmed", reason: "unacknowledged" }) as any);
vi.mock("../agent-prompt-native", () => ({
	sendPromptToNativePane: (...args: any[]) => mockSendPromptToNativePane(...(args as [])),
	sendPromptToNativeAgentPane: vi.fn(async () => true),
	resolveNativeAgentPane: vi.fn(async () => null),
	deliverNativePromptAsOwner: vi.fn(async () => true),
	NATIVE_PROMPT_DELIVERY_METHOD: "_native.deliverPrompt",
}));

vi.mock("../codex-task-selection", () => ({ chooseTaskCodexConversations: vi.fn(async () => new Map()), claimCodexChoices: vi.fn(async () => undefined) }));

// Unit-tested on its own; here only its place in each handler matters.
vi.mock("../agent-launch-availability", () => ({
	assertLaunchAgentsInstalled: vi.fn(async () => undefined),
	routableLaunch: vi.fn(async () => null),
	resolveAgentLaunchBinary: vi.fn(() => ({ binaryName: "claude", resolvedPath: "/usr/local/bin/claude" })),
	launchBinaryFor: vi.fn((_agentId: string, baseCmd: string) => baseCmd),
	AgentNotInstalledError: class extends Error {},
}));

// Routing is unit-tested on its own (account-router.test.ts); here only the
// handlers' use of it matters.
vi.mock("../account-router", () => ({
	autoLaunchDeferral: vi.fn(async () => null),
	autoRoutingContext: vi.fn(async () => ({ exclusions: [], claudeConfigPinned: false, reservationKey: "k" })),
	projectPinsClaudeConfig: vi.fn(() => false),
	previewAutoAccount: vi.fn(async () => null),
}));

const mockedGetAllAgents = vi.hoisted(() => vi.fn((): unknown => []));
vi.mock("../agents", () => ({
	// Without Own harness on, the renderer is served exactly the stored list.
	getRendererAgents: vi.fn(async () => mockedGetAllAgents()),
	ensureClaudeTrust: vi.fn(),
	ensureClaudeConfigDir: vi.fn(),
	ensureCodexTrust: vi.fn(),
	ensureGeminiTrust: vi.fn(),
	getCodexVersionCached: vi.fn(() => null),
	isClaudeCommand: vi.fn(() => false),
	skillInvocationPrefix: vi.fn((command: string) => (command === "codex" ? "$" : "/")),
	supportsPreAssignedSessionId: vi.fn(() => false),
	resolveCommandForAgent: vi.fn(() => ({ command: "claude", extraEnv: {} })),
	resolveCommandForProject: vi.fn(() => ({ command: "claude", extraEnv: {} })),
	getAllAgents: mockedGetAllAgents,
	getAllAgentsWithStoreState: vi.fn(async () => ({ agents: await mockedGetAllAgents(), storeUnreadable: false })),
	findConfig: vi.fn(() => undefined),
	saveAllAgents: vi.fn(),
}));

vi.mock("../updater", () => ({
	checkForUpdateWithChannel: vi.fn(),
	downloadUpdateForChannel: vi.fn(),
	applyUpdate: vi.fn(),
	getLocalVersion: vi.fn(),
}));

vi.mock("../rpc-handlers/harness-conversation", async (importOriginal) => ({
	...(await importOriginal<typeof import("../rpc-handlers/harness-conversation")>()),
	enqueueHarnessPrompt: vi.fn(async () => ({ id: "m1" })),
	reopenHarnessTask: vi.fn(),
	dev3LaunchAccount: vi.fn(async () => null),
}));
vi.mock("../harness-turn-status", () => ({
	applyHarnessTurnChange: vi.fn(async () => {}),
	reconcileHarnessTask: vi.fn(async () => {}),
	recoverHarnessTask: vi.fn(async () => {}),
}));

vi.mock("../rpc-handlers/settings-config", async (importOriginal) => ({
	...(await importOriginal<typeof import("../rpc-handlers/settings-config")>()),
	storeNewProjectInProject: vi.fn(async (project: Project) => ({ ...project, storageRoot: "project" })),
}));

vi.mock("../settings", () => ({
	readSettingsFileStrict: vi.fn(() => ({})),
	loadSettings: vi.fn(() => ({ updateChannel: "stable", taskSortOrder: "oldest-first" })),
	loadSettingsSync: vi.fn(() => ({ playSoundOnTaskComplete: false })),
	saveSettings: vi.fn(),
	recordFavoriteUsages: vi.fn(),
}));

vi.mock("../log-retention", () => ({
	collectLogRetentionUsage: vi.fn(() => ({ days: [{ day: "2026-11-01", bytes: 10 }] })),
	pruneAllLogs: vi.fn(),
}));

vi.mock("../freeze-diagnostics", () => ({
	applyFreezeDiagnosticsSetting: vi.fn(),
	configureFreezeDiagnostics: vi.fn(),
	stopFreezeDiagnostics: vi.fn(),
	freezeDiagnosticsRunning: vi.fn(() => false),
	freezeDiagnosticsSupported: vi.fn(() => true),
	freezeDiagnosticsDirectory: vi.fn(() => "/logs/freeze"),
	recordFreezeDiagnostic: vi.fn(),
	freezeBeat: vi.fn((beat: unknown) => beat),
}));

vi.mock("../repo-config", () => {
	const resolveProjectConfig = vi.fn((project: any, _configPath?: string) => project);
	const pickScript = (p: string | undefined, w: string | undefined): string =>
		p && p.trim() !== "" ? p : (w ?? "");
	// resolveOperationalProjectConfig now lives in repo-config (its real worktree+main
	// cascade is integration-tested in repo-config.test.ts). Here it delegates to the
	// test-overridable resolveProjectConfig mock the same number of times the real one
	// reads configs, so existing mockResolvedValueOnce setups are consumed identically.
	const resolveOperationalProjectConfig = vi.fn(async (project: any, worktreePath?: string) => {
		const projectResolved = await resolveProjectConfig(project);
		if (!worktreePath || worktreePath === project.path) return projectResolved;
		const worktreeResolved = await resolveProjectConfig(project, worktreePath);
		return {
			...worktreeResolved,
			setupScript: pickScript(projectResolved.setupScript, worktreeResolved.setupScript),
			setupScriptLaunchMode: projectResolved.setupScriptLaunchMode ?? worktreeResolved.setupScriptLaunchMode ?? "parallel",
			devScript: pickScript(projectResolved.devScript, worktreeResolved.devScript),
			cleanupScript: pickScript(projectResolved.cleanupScript, worktreeResolved.cleanupScript),
		};
	});
	return {
		resolveProjectConfig,
		resolveOperationalProjectConfig,
		migrateProjectConfig: vi.fn(),
		loadRepoConfigRaw: vi.fn(() => ({})),
		loadLocalConfigRaw: vi.fn(() => ({})),
		saveRepoConfig: vi.fn(),
		saveRepoLocalConfig: vi.fn(),
		getConfigSources: vi.fn(() => []),
		hasRepoConfig: vi.fn(() => false),
		hasLocalConfig: vi.fn(() => false),
		resolveProjectEnv: vi.fn(async (project: any) => project.env ?? {}),
		noticeRefusedProjectClaudeFolder: vi.fn(async () => {}),
	};
});

vi.mock("../project-autoconfig", () => ({
	autoConfigureProject: vi.fn(async () => ({ written: ["devScript"] })),
}));

vi.mock("../agent-hooks", () => ({
	setupAgentHooks: vi.fn(),
}));

vi.mock("../artifact-template", () => ({
	ensureArtifactTemplateEnv: vi.fn(() => ({
		DEV3_ARTIFACT_TEMPLATE_DIR: "/tmp/test-dev3/artifact-template-v1",
	})),
}));

vi.mock("../cow-clone", () => ({
	clonePaths: vi.fn(async () => []),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: "/tmp/test-dev3",
	OPS_DIR: "/tmp/test-dev3/ops",
	SANDBOX_DIR: "/tmp/test-dev3/sandbox",
}));

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs/promises")>();
	return { ...actual, mkdir: vi.fn(() => Promise.resolve(undefined)), rm: vi.fn(() => Promise.resolve(undefined)) };
});

// A real sidecar write is async I/O that the fake-timer hunter suites cannot await.
vi.mock("../native-agent-attribution", () => ({
	writeNativeAgentAttribution: vi.fn(async () => {}),
	listNativeTaskAgents: vi.fn(async () => []),
}));

const mockSpawn = vi.fn();
const mockSpawnSync = vi.fn();
// Real signals would hit whatever live process owns the fake pids these tests register.
vi.mock("../process-reaper", async (importOriginal) => ({
	...await importOriginal<typeof import("../process-reaper")>(),
	killProcessTree: vi.fn(async () => {}),
	signalPids: vi.fn(),
}));
vi.mock("../spawn", () => ({
	spawn: (...args: any[]) => mockSpawn(...args),
	spawnSync: (...args: any[]) => mockSpawnSync(...args),
}));

// Mock node:fs for existsSync and readdirSync (the symlink members keep the
// real tmux module's shim management away from the runner's ~/.dev3.0/bin)
const privateFds = vi.hoisted(() => ({ next: 100, paths: new Map<number, string>() }));

vi.mock("node:fs", () => ({
	accessSync: vi.fn(() => undefined),
	constants: { X_OK: 1 },
	existsSync: vi.fn(() => true),
	readdirSync: vi.fn(() => []),
	statSync: vi.fn(() => ({ isDirectory: () => true, isFile: () => true, mode: 0o755, size: 0 })),
	openSync: vi.fn((path: unknown) => {
		const fd = privateFds.next++;
		privateFds.paths.set(fd, String(path));
		return fd;
	}),
	fchmodSync: vi.fn(),
	ftruncateSync: vi.fn(),
	closeSync: vi.fn(),
	mkdirSync: vi.fn(() => undefined),
	chmodSync: vi.fn(() => undefined),
	writeFileSync: vi.fn(() => undefined),
	lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
	readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
	realpathSync: vi.fn((p: string) => p),
	unlinkSync: vi.fn(() => undefined),
	rmSync: vi.fn(() => undefined),
	symlinkSync: vi.fn(() => undefined),
}));

/** The [path, body] pairs written through a private launch script (open + write on a descriptor). */
function privateScriptWrites(): [string, string][] {
	return vi.mocked(writeFileSync).mock.calls
		.filter(([target]) => typeof target === "number" && privateFds.paths.has(target))
		.map(([target, body]) => [privateFds.paths.get(target as number)!, String(body)]);
}

const mockObjcGetClass = vi.fn(() => "NSApplication_ptr");
const mockSelRegisterName = vi.fn((buf: Buffer) => `sel_${buf.toString().replace(/\0$/, "")}`);
const mockObjcMsgSend = vi.fn(() => "NSApp_instance");
vi.mock("bun:ffi", () => ({
	dlopen: vi.fn(() => ({
		symbols: {
			objc_getClass: mockObjcGetClass,
			sel_registerName: mockSelRegisterName,
			objc_msgSend: mockObjcMsgSend,
		},
	})),
	FFIType: { ptr: "ptr", function: "function", i32: "i32", void: "void" },
	// Used by native-notifications.ts (imported via rpc-handlers/shared.ts);
	// never instantiated in these tests — the native channel stays uninitialized.
	JSCallback: class {
		ptr = 1;
		close() {}
	},
	CString: class {},
}));

import * as data from "../data";
import * as git from "../git";
import * as github from "../github";
import { mergeOfferHeld, runPrWatches } from "../pr-watch-runner";
import * as pty from "../pty-server";
import { getUserShell } from "../shell-env";
import { taskSessionName, tmux } from "../tmux";
import * as agents from "../agents";
import * as launchAvailability from "../agent-launch-availability";
import * as accountRouter from "../account-router";
import * as workspaceGuard from "../task-workspace-guard";
import * as updater from "../updater";
import { setupAgentHooks } from "../agent-hooks";
import { loadSettings, readSettingsFileStrict, saveSettings } from "../settings";
import * as repoConfig from "../repo-config";
import { enqueueHarnessPrompt, reopenHarnessTask } from "../rpc-handlers/harness-conversation";
import { setOwnHarnessEnabled } from "../harness-visibility";
import * as gitInit from "../git-init-in-place";
import { Utils } from "electrobun/bun";
import { accessSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { claudeEncodePath } from "../../shared/conversation-search-core";
import {
	createTaskPreparation,
	finishTaskPreparation,
	registerPreparationSpawn,
} from "../preparation-runtime";
import { signalPids } from "../process-reaper";

// Import handlers and pure helper functions after all mocks are set up
const {
	handlers,
	escapeForDoubleQuotes,
	buildCmdScript,
	handleBellAutoStatus,
	setPushMessage,
	checkOpenPRsForPromotion,
	_resetPRPollerState,
	_resetMergePollerState,
	_setScheduleRandomForTest,
	startMergeDetectionPoller,
	stopMergeDetectionPoller,
	resolveBinaryPath,
	launchTaskPty,
	activateTask,
	triggerColumnAgentIfNeeded,
	notifyWatchedTaskStatusChange,
	_resetWatchedNotificationState,
	setFocusMode,
	setTerminalFocus,
	setStreamerPrivacy,
	setAppForeground,
	setActiveContext,
	runCleanupScript,
	launchTaskWithAgentChoice,
	moveTaskIf,
} = await import("../rpc-handlers");
const { splitExtraAgentPane } = await import("../extra-agent-split");
const { setNativeMainHalf } = mockNativePanes;
await import("../rpc-handlers/tmux-pty/setup-restore-gate");
const {
	handlePaneExited,
	routePaneExited,
	routePaneKilled,
	tmuxAction,
	tmuxKillPane,
} = await import("../rpc-handlers/tmux-pty");
const { PR_TASK_POLL_TIMEOUT_MS, PR_TICK_STALL_MS, runPRDetectionTick } = await import("../lifecycle/activities");
const { log: pollerLog } = await import("../rpc-handlers/shared-pure");
await import("../task-aux-panes");
const { placePaneSession } = await import("../pane-session-capture");
await import("../rpc-handlers/tmux-pty/task-launch");
const { dev3TaskTempPath } = await import("../temp-paths");
const lifecycleService = await import("../lifecycle/service");
const { _resetLifecycleActorsForTest } = lifecycleService;

/**
 * Board operations write through `updateTaskWith`/`updateProjectWith`. Run their
 * mutators against the mocked board (`getTask`/`getProject`) and hand a non-empty
 * patch to the mocked `updateTask`/`updateProject`, so handler tests keep asserting
 * on the patch. Rules are tested on a real board in `board-operations-*.test.ts`.
 */
function bridgeLockedWrites(): void {
	vi.mocked(data.updateTaskWith).mockImplementation(async (project, taskId, mutator) => {
		// A launch reads the row only to clear a stale launch failure; handler tests seed no row for it.
		const current = (await data.getTask(project, taskId)) ?? ({} as Task);
		const { updates, result } = await mutator(current);
		if (Object.keys(updates).length === 0) return { task: current, result };
		const written = await data.updateTask(project, taskId, updates);
		return { task: written ?? { ...current, ...updates }, result };
	});
}

beforeEach(async () => {
	await _resetLifecycleActorsForTest();
	bridgeLockedWrites();
	// A created session exists, as in real tmux. Without this, a test that stubbed the
	// pre-launch probe to false made every launch poll ~1 s for a session that never came.
	vi.mocked(pty.createSession).mockImplementation(() => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
	});
});

// ---- Test helpers ----

function makeProject(overrides?: Partial<Project>): Project {
	return {
		id: "proj-1",
		name: "Test Project",
		path: "/tmp/test-project",
		setupScript: "",
		devScript: "",
		cleanupScript: "echo cleanup",
		defaultBaseBranch: "main",
		createdAt: new Date().toISOString(),
		...overrides,
	};
}

function makeTask(overrides?: Partial<Task>): Task {
	// A To Do card owns no worktree unless a test says so: a To Do task with one is
	// the legacy "earlier run" state the lifecycle refuses to re-initialise.
	const todoDefaults: Partial<Task> = overrides?.status === "todo" ? { worktreePath: null, branchName: null } : {};
	return {
		id: "task-1",
		seq: 1,
		projectId: "proj-1",
		title: "Test task",
		description: "Test task description",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/test-worktree",
		branchName: "dev3/task-test",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...todoDefaults,
		...overrides,
	};
}

function mockTaskWrites(...tasks: Task[]): void {
	const tasksById = new Map(tasks.map((task) => [task.id, { ...task }]));
	vi.mocked(data.getTask).mockImplementation(async (_project, taskId) => {
		const task = tasksById.get(taskId);
		if (!task) throw new Error(`Task not found: ${taskId}`);
		return { ...task };
	});
	vi.mocked(data.updateTask).mockImplementation(async (_project, taskId, updates) => {
		const current = tasksById.get(taskId) ?? makeTask({ id: taskId });
		const updated = { ...current, ...updates, updatedAt: new Date().toISOString() } as Task;
		tasksById.set(taskId, updated);
		return updated;
	});
}

// ---- Tests ----

// ================================================================
// Pure helper functions
// ================================================================

describe("handleBellAutoStatus", () => {
	beforeEach(() => {
		vi.mocked(data.loadProjects).mockReset();
		vi.mocked(data.loadTasks).mockReset();
		vi.mocked(data.updateTask).mockReset();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		vi.mocked(agents.getAllAgents).mockResolvedValue([]);
		vi.mocked(agents.findConfig).mockReturnValue(undefined);
	});

	it("moves in-progress task to user-questions", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "user-questions" });

		const push = vi.fn();
		setPushMessage(push);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"task-1",
			expect.objectContaining({ status: "user-questions", runtimeState: expect.objectContaining({ runtime: "running" }) }),
			{ ifStatus: "in-progress" },
		);
		expect(push).toHaveBeenCalledWith("taskUpdated", {
			projectId: "proj-1",
			task: expect.objectContaining({ status: "user-questions" }),
		});
	});

	it("does not push when the in-lock guard blocks the transition (TOCTOU with a concurrent Stop-hook)", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		// The snapshot says in-progress, but by the time the write runs a concurrent
		// Stop-hook has moved the task to review-by-ai. The ifStatus guard makes the
		// write a no-op that returns the task in its current (non-user-questions)
		// status — the bell must NOT drag it back, and must NOT push.
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "review-by-ai" });

		const push = vi.fn();
		setPushMessage(push);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"task-1",
			expect.objectContaining({ status: "user-questions", runtimeState: expect.objectContaining({ runtime: "running" }) }),
			{ ifStatus: "in-progress" },
		);
		expect(push).not.toHaveBeenCalled();
	});
});

describe("runCleanupScript", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Default: pretend the worktree directory exists. Individual tests
		// override this to exercise the missing-directory branch.
		vi.mocked(existsSync).mockReturnValue(true);
		mockSpawn.mockReturnValue({
			stdout: new Response(""),
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});
	});

	it("passes lifecycle env vars to the cleanup shell", async () => {
		const project = makeProject({ path: "/tmp/project-root", name: "Alpha Project", cleanupScript: "echo cleanup" });
		const task = makeTask({
			id: "task-123",
			title: "Ship it",
			worktreePath: "/tmp/test-worktree",
			status: "in-progress",
		});

		await runCleanupScript(task, project, {
			fromStatus: "in-progress",
			toStatus: "completed",
		});

		expect(mockSpawn).toHaveBeenCalledTimes(1);
		// The tmux CLIENT spawns from the stable dev3 home (tmuxClientCwd), NOT
		// the worktree — otherwise a server started by this client would keep a
		// cwd that this very cleanup is about to delete (tmux 3.7 then ignores
		// `-c` for all future panes). The script itself runs in the worktree via
		// the `-c` flag asserted below.
		expect(mockSpawn.mock.calls[0]?.[1]).toMatchObject({ cwd: "/tmp/test-dev3" });
		// The client env becomes the global env of a server it starts, so the task
		// identity rides only on `-e` (asserted in the next tests), never on it.
		expect((mockSpawn.mock.calls[0]?.[1] as { env?: Record<string, string> }).env?.DEV3_TASK_ID).toBeUndefined();
		const cleanupArgs = mockSpawn.mock.calls[0]?.[0] as string[];
		for (const pair of [
			"DEV3_TASK_TITLE=Ship it",
			"DEV3_TASK_ID=task-123",
			"DEV3_PROJECT_NAME=Alpha Project",
			"DEV3_PROJECT_PATH=/tmp/project-root",
			"DEV3_WORKTREE_PATH=/tmp/test-worktree",
			"DEV3_BRANCH_NAME=dev3/task-test",
			"DEV3_TASK_STATUS=completed",
			"DEV3_TASK_FROM_STATUS=in-progress",
			"DEV3_TASK_TO_STATUS=completed",
		]) {
			expect(cleanupArgs[cleanupArgs.indexOf(pair) - 1]).toBe("-e");
		}
		const cFlagIndex = cleanupArgs.indexOf("-c");
		expect(cFlagIndex).toBeGreaterThan(-1);
		expect(cleanupArgs[cFlagIndex + 1]).toBe("/tmp/test-worktree");
	});

	it("an Operations task that is not in worktree mode never runs the repo's cleanup script", async () => {
		const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
		// The folder is the user's own checkout; its `.dev3` cleanup (docker down, rm -rf ...) is not this task's to run.
		const task = makeTask({ id: "task-123", projectId: "vp1", worktreePath: "/tmp/test-worktree", status: "in-progress", attachedRepo: "/tmp/test-worktree", opsWorkDir: "/tmp/test-worktree" });

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "completed" });

		expect(repoConfig.resolveOperationalProjectConfig).not.toHaveBeenCalled();
		expect(mockSpawn.mock.calls[0]?.[0]).toEqual(expect.arrayContaining(["DEV3_TASK_TO_STATUS=completed"]));
	});

	it("passes lifecycle env vars to tmux new-session via -e flags (no leak)", async () => {
		// Without -e KEY=VAL on new-session, the tmux server's global env (from
		// whichever task started the server) leaks into the cleanup script —
		// e.g. cleanup running with DEV3_TASK_ID from a SIBLING task would
		// destroy the wrong docker container.
		const project = makeProject({ path: "/tmp/project-root", name: "Alpha Project", cleanupScript: "echo cleanup" });
		const task = makeTask({
			id: "task-123",
			title: "Ship it",
			worktreePath: "/tmp/test-worktree",
			status: "in-progress",
		});

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "completed" });

		const args = mockSpawn.mock.calls[0]?.[0] as string[];
		expect(args).toContain("new-session");
		expect(args).toContain("DEV3_TASK_ID=task-123");
		expect(args).toContain("DEV3_TASK_TITLE=Ship it");
		expect(args).toContain("DEV3_PROJECT_NAME=Alpha Project");
		expect(args).toContain("DEV3_WORKTREE_PATH=/tmp/test-worktree");
		expect(args).toContain("DEV3_TASK_STATUS=completed");
		expect(args).toContain("DEV3_TASK_FROM_STATUS=in-progress");
		expect(args).toContain("DEV3_TASK_TO_STATUS=completed");
		// Every env var must be preceded by a -e flag. Walk the args array and
		// confirm at least one DEV3_* sits right after a -e.
		const taskIdIndex = args.indexOf("DEV3_TASK_ID=task-123");
		expect(args[taskIdIndex - 1]).toBe("-e");
	});

	it("skips cleanup when worktree directory is missing", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		const project = makeProject({ path: "/tmp/project-root", cleanupScript: "echo cleanup" });
		const task = makeTask({
			id: "task-missing",
			worktreePath: "/tmp/already-gone",
			status: "in-progress",
		});

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "completed" });

		expect(mockSpawn).not.toHaveBeenCalled();
	});

	// Issue #1251: an attached cleanup client that never exits used to block the
	// whole teardown chain — no worktree removal, no terminal status write, card
	// stuck on "Shutting down…" until the app restarted.
	describe("wedged tmux client", () => {
		const wedgedClient = { pid: 4242, exited: new Promise<number>(() => {}), kill: vi.fn() };

		function mockCleanupSpawn(sessionAlive: boolean) {
			mockSpawn.mockImplementation((argv: string[]) => {
				if (argv.includes("new-session") && !argv.includes("-d")) return wedgedClient;
				return {
					stdout: new Response(""),
					stderr: new Response(""),
					exited: Promise.resolve(argv.includes("has-session") && !sessionAlive ? 1 : 0),
				};
			});
		}

		function cleanupTask() {
			return makeTask({ id: "task-wedged-1234", worktreePath: "/tmp/test-worktree", status: "in-progress" });
		}

		beforeEach(() => {
			wedgedClient.kill.mockClear();
			vi.useFakeTimers();
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it("kills the client and returns once its session is gone", async () => {
			mockCleanupSpawn(false);
			const project = makeProject({ path: "/tmp/project-root", cleanupScript: "echo cleanup" });

			const pending = runCleanupScript(cleanupTask(), project, {
				fromStatus: "in-progress",
				toStatus: "completed",
			});
			await vi.advanceTimersByTimeAsync(30_000);
			await expect(pending).resolves.toBeUndefined();

			expect(wedgedClient.kill).toHaveBeenCalledWith(9);
			const killSession = mockSpawn.mock.calls
				.map(([argv]) => argv as string[])
				.find((argv) => argv.includes("kill-session"));
			expect(killSession).toContain("dev3-cl-task-wed");
		});
	});
});

describe("uploadFileBase64", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(data.getProject).mockResolvedValue(makeProject({ path: "/tmp/project-root" }));
		mockSpawn.mockReturnValue({
			exited: Promise.resolve(0),
		});
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
	});

	it("stores dropped files inside the worktree uploads directory", async () => {
		const result = await handlers.uploadFileBase64({
			projectId: "proj-1",
			base64: "bm90ZXM=",
			filename: "notes.txt",
			mimeType: "text/plain",
		});

		// `mkdir -p` is not a binary on Windows, so the uploads dir is created
		// through node:fs rather than a spawned process.
		expect(mkdirSync).toHaveBeenCalledWith("/tmp/test-dev3/worktrees/tmp-project-root/uploads", { recursive: true });
		expect(mockSpawn).not.toHaveBeenCalled();
		expect((globalThis as any).Bun.write).toHaveBeenCalledTimes(1);

		const [path, fileData] = (globalThis as any).Bun.write.mock.calls[0];
		expect(path).toMatch(/^\/tmp\/test-dev3\/worktrees\/tmp-project-root\/uploads\/upload-\d+-[0-9a-f]{4}-notes\.txt$/);
		expect(Buffer.from(fileData).toString()).toBe("notes");
		expect(result).toEqual({ path });
	});
});

describe("pasteClipboardImage", () => {
	const realPlatform = process.platform;

	// The direct Electrobun call is the macOS/Windows path; Linux goes through the worker
	// (clipboard-image-reader.test.ts). Pinned so a Linux CI runner tests the same thing.
	afterEach(() => {
		Object.defineProperty(process, "platform", { value: realPlatform, writable: true });
	});

	beforeEach(() => {
		Object.defineProperty(process, "platform", { value: "darwin", writable: true });
		vi.clearAllMocks();
		vi.mocked(data.getProject).mockResolvedValue(makeProject({ path: "/tmp/project-root" }));
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
	});

	it("on Linux without the clipboard worker, fails instead of calling the blocking FFI", async () => {
		Object.defineProperty(process, "platform", { value: "linux", writable: true });
		vi.mocked(Utils.clipboardAvailableFormats).mockReturnValue(["image"]);
		await expect(handlers.pasteClipboardImage({ projectId: "proj-1" })).rejects.toThrow(/missing from this build/);
		expect(
			Utils.clipboardAvailableFormats,
			"cause: a Linux paste read the clipboard on the host thread, which a stalled owner froze for ~125 s. fix: route Linux through the worker and fail closed without it",
		).not.toHaveBeenCalled();
		expect((globalThis as any).Bun.write).not.toHaveBeenCalled();
	});
});

// ================================================================
// escapeForDoubleQuotes
// ================================================================

describe("escapeForDoubleQuotes", () => {
	it("escapes multiple special chars in one string", () => {
		expect(escapeForDoubleQuotes('$HOME/`cmd` "arg" \\path!')).toBe(
			'\\$HOME/\\`cmd\\` \\"arg\\" \\\\path\\!',
		);
	});
});

// ================================================================
// buildCmdScript
// ================================================================

describe("buildCmdScript", () => {
	it("escapes double quotes in echo but preserves command verbatim", () => {
		const cmd = 'claude "arg"';
		const result = buildCmdScript(cmd);
		expect(result).toContain('\\"arg\\"');
		expect(result).toContain(`&& claude "arg"`);
	});

	it("shell-quotes env values with special characters", () => {
		const env = { PATH: "/usr/bin:/usr/local/bin", TITLE: "it's a test" };
		const result = buildCmdScript("claude", env);
		expect(result).toContain("export PATH='/usr/bin:/usr/local/bin'");
		expect(result).toContain("export TITLE='it'\\''s a test'");
	});
});

// ================================================================
// portableReadKey
// ================================================================

// ================================================================
// shellQuote
// ================================================================

// ================================================================
// buildEnvExports
// ================================================================

// ================================================================
// end-to-end: task description → shell command escaping
// ================================================================

describe("end-to-end: task description → shell command escaping", () => {
	function shellEscape(s: string): string {
		return "'" + s.replace(/'/g, "'\\''") + "'";
	}

	function simulatePipeline(taskDescription: string): {
		shellEscaped: string;
		agentCmd: string;
		cmdScript: string;
	} {
		const shellEscaped = shellEscape(taskDescription);
		const agentCmd = `claude --append-system-prompt 'MANDATORY' ${shellEscaped}`;
		const cmdScript = buildCmdScript(agentCmd);
		return { shellEscaped, agentCmd, cmdScript };
	}

	it("handles task with shell injection attempt", () => {
		const { agentCmd, cmdScript } = simulatePipeline("'; rm -rf / #");
		expect(agentCmd).toContain("''\\''; rm -rf / #'");
		expect(cmdScript).toContain(`&& ${agentCmd}`);
	});

	// tmux 3.x limits the shell-command passed to `new-session` to ~16 320 bytes.
	// The fix writes the full command to a temp script file, so the tmux argument
	// is just `bash "<test-root>/dev3-{taskId}-run.sh"` regardless of description length.
	const TMUX_CMD_LIMIT = 16_320;

	it("keeps tmux command under the tmux limit for long task descriptions", () => {
		// Simulate a realistic long description (user pasted a bug report / log).
		// With the real DEV3_SYSTEM_PROMPT (~590 chars) the effective agent
		// command is already ~700+ chars before the description.
		const realSystemPrompt =
			"MANDATORY: You are inside a dev-3.0 managed worktree. " +
			"Invoke the /dev3 skill BEFORE doing any other work. Do NOT skip this step. " +
			"TASK STATUS MANAGEMENT IS NON-NEGOTIABLE: " +
			"(1) Run `~/.dev3.0/bin/dev3 task move --status in-progress` at the START of every turn (when you receive a message and begin working). " +
			"(2) At the END of every turn, you MUST move the task to one of exactly two states: " +
			"`user-questions` (need user input or task is not yet complete — this is the default) or " +
			"`review-by-user` (task is fully complete). " +
			"(3) The task MUST NEVER remain in `in-progress` after you finish responding — it is a transient state only while you are actively working.";

		// 250 repeats produces a ~9250-char description, which with the old inline
		// approach (buildEchoAndRun) would produce a ~20 000-char tmux argument,
		// well over the ~16 320-byte tmux limit.
		const longDesc = "Описание бага с полным логом ошибки: ".repeat(250);
		const shellEscaped = shellEscape(longDesc);
		const agentCmd = `claude --model claude-sonnet-4-6 --permission-mode unrestricted --append-system-prompt ${shellEscape(realSystemPrompt)} ${shellEscaped}`;

		// The fix: write the full command to a temp script file.
		// The tmux argument is just `bash "<test-root>/dev3-{taskId}-run.sh"`.
		const taskId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
		const wrapperCmd = `bash "${process.env.DEV3_TEST_ROOT}/dev3-${taskId}-run.sh"`;

		// Script file can be arbitrarily long — no tmux limit
		const scriptContent = buildCmdScript(agentCmd);
		expect(scriptContent).toContain(`&& ${agentCmd}`);
		expect(scriptContent.length).toBeGreaterThan(TMUX_CMD_LIMIT);

		// But the wrapper command passed to tmux stays tiny
		// The per-worktree test sandbox has a deliberately long absolute path;
		// the wrapper still remains tiny relative to tmux's command limit.
		expect(wrapperCmd.length).toBeLessThan(512);
		expect(wrapperCmd.length).toBeLessThan(TMUX_CMD_LIMIT);
	});
});

// ================================================================
// handlers.getProjects
// ================================================================

describe("handlers.getProjects", () => {
	beforeEach(() => vi.clearAllMocks());

	// Restore module-level mock defaults — overridden implementations would
	// otherwise leak into later describes (clearAllMocks keeps implementations).
	afterEach(() => {
		vi.mocked(repoConfig.resolveProjectConfig).mockImplementation((async (project: any) => project) as any);
		vi.mocked(repoConfig.migrateProjectConfig).mockReset();
	});

	it("still returns every project when config resolution fails for one (deleted folder)", async () => {
		const ok = makeProject();
		const broken = makeProject({ id: "proj-broken", path: "/tmp/deleted-from-disk" });
		vi.mocked(data.loadProjects).mockResolvedValue([ok, broken]);
		vi.mocked(repoConfig.resolveProjectConfig).mockImplementation(async (project: any) => {
			if (project.id === "proj-broken") throw new Error("ENOENT: no such file or directory, posix_spawn");
			return project;
		});

		const result = await handlers.getProjects();
		expect(result.map((p) => p.id)).toEqual([ok.id, "proj-broken"]);
	});
});

describe("handlers.getResolvedProject", () => {
	beforeEach(() => vi.clearAllMocks());

	// A reviewed branch must not be able to advertise its own devScript in the
	// header when a start would refuse to run it.
	it("passes foreignCode so a reviewed branch's commands stay untrusted", async () => {
		const project = makeProject({ path: "/repo" });
		const task = makeTask({ worktreePath: "/wt", foreignCode: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getResolvedProject({ projectId: project.id, taskId: task.id });

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(
			project,
			"/wt",
			{ foreignCode: true },
		);
	});
});

describe("launchTaskWithAgentChoice", () => {
	beforeEach(() => vi.clearAllMocks());
	// `clearAllMocks` keeps implementations, and these tests have to stub the whole
	// lifecycle write path — so drop them explicitly or later suites inherit them.
	afterEach(() => {
		vi.mocked(data.updateTask).mockReset();
		vi.mocked(data.getTask).mockReset();
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.setTaskPriority).mockReset();
	});

	// The agent-request dialog's variant picker ends here. Asserting the control
	// renders proves nothing — this is the seam where N tasks actually start.
	it("mints a real variant group when the launch carries more than one variant", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", status: "todo", seq: 5, priority: "P2", worktreePath: null, branchName: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_p, taskId, mutator) => {
			const { updates, result } = await mutator({ ...task, id: taskId });
			return { task: { ...task, id: taskId, ...updates } as Task, result };
		});
		vi.mocked(data.addTask).mockImplementation(async (_p, description, status, extra) => (
			{ ...task, id: "task-2", description, status, ...extra } as Task
		));
		vi.mocked(data.updateTask).mockImplementation(async (_p, id, patch) => ({ ...task, id, ...patch }));
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/task-1" });
		setPushMessage(vi.fn());

		const launched = await launchTaskWithAgentChoice({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			choice: {
				variants: [
					{ agentId: "agent-1", configId: "cfg-1" },
					{ agentId: "agent-2", configId: "cfg-2" },
				],
				priority: "P2",
			},
		});

		expect(launched).toHaveLength(2);
		// The source keeps its id — only variants 2..N are new tasks.
		expect(launched[0].id).toBe("task-1");
		expect(launched[0].variantIndex).toBe(1);
		expect(launched[1].variantIndex).toBe(2);
		// One group, one seq, two different agents: a real variant group, not two
		// unrelated launches.
		expect(launched[0].groupId).toBeTruthy();
		expect(launched[1].groupId).toBe(launched[0].groupId);
		expect(launched[1].seq).toBe(launched[0].seq);
		expect(launched[0].agentId).toBe("agent-1");
		expect(launched[1].agentId).toBe("agent-2");
		expect(data.addTask).toHaveBeenCalledTimes(1);
	});
});

// ================================================================
// handlers.addProject
// ================================================================

describe("handlers.addProject", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(null);
	});

	it("adds project and detects default branch on success", async () => {
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);

		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test Project" });
		expect(result).toEqual({ ok: true, project });
		expect(data.addProject).toHaveBeenCalledWith("/tmp/test-project", "Test Project");
		expect(git.getDefaultBranch).toHaveBeenCalledWith("/tmp/test-project");
	});

	it("keeps a newly created project's data in its folder when the switch is on, and never moves a known one", async () => {
		const { storeNewProjectInProject } = await import("../rpc-handlers/settings-config");
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(loadSettings).mockResolvedValue({ newProjectsStoreInProject: true } as any);

		const known = makeProject({ createdAt: "2026-01-01T00:00:00.000Z" });
		vi.mocked(data.addProject).mockResolvedValueOnce(known);
		vi.mocked(data.updateProject).mockResolvedValue(known);
		await handlers.addProject({ path: "/tmp/test-project", name: "Test" });
		expect(storeNewProjectInProject).not.toHaveBeenCalled();

		const fresh = makeProject({ createdAt: new Date(Date.now() + 60_000).toISOString() });
		vi.mocked(data.addProject).mockResolvedValueOnce(fresh);
		vi.mocked(data.updateProject).mockResolvedValue(fresh);
		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test" });
		expect(storeNewProjectInProject).toHaveBeenCalledTimes(1);
		expect(result).toMatchObject({ ok: true, project: { storageRoot: "project" } });
	});

	it("rejects a git project inside the dev-3.0 data directory", async () => {
		const result = await handlers.addProject({ path: "/tmp/test-dev3/ops/operations", name: "X" });
		expect(result).toEqual({ ok: false, error: "Cannot add a project inside the dev-3.0 data directory" });
		expect(git.isGitRepo).not.toHaveBeenCalled();
		expect(data.addProject).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.addVirtualProject
// ================================================================

// ================================================================
// handlers.cloneAndAddProject
// ================================================================

describe("handlers.cloneAndAddProject", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(null);
	});

	it("clones repo and adds as project on success", async () => {
		const project = makeProject({ path: "/base/my-repo", name: "my-repo" });
		vi.mocked(existsSync).mockReturnValue(false);
		vi.mocked(git.cloneRepo).mockResolvedValue({ ok: true, path: "/base/my-repo" });
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);

		const result = await handlers.cloneAndAddProject({
			url: "https://github.com/user/my-repo.git",
			baseDir: "/base",
			repoName: "my-repo",
		});

		expect(result).toEqual({ ok: true, project });
		expect(git.cloneRepo).toHaveBeenCalledWith(
			"https://github.com/user/my-repo.git",
			"/base/my-repo",
			undefined,
		);
		expect(data.addProject).toHaveBeenCalledWith("/base/my-repo", "my-repo");
	});

	// A URL pasted into "Repository name" once cloned to `<base>/https://host/group/repo`.
	it("refuses a URL or a path as the repository folder name, touching nothing", async () => {
		for (const repoName of ["https://gitlab.example.com/group/notes-app", "group/notes-app", ".."]) {
			const result = await handlers.cloneAndAddProject({
				url: "https://gitlab.example.com/group/notes-app.git",
				baseDir: "/base",
				repoName,
			});
			expect(result.ok).toBe(false);
		}
		expect(git.cloneRepo).not.toHaveBeenCalled();
		expect(data.addProject).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.createDirectory
// ================================================================

describe("handlers.createDirectory", () => {
	beforeEach(() => vi.clearAllMocks());

	it("rejects names containing path separators", async () => {
		const result = await handlers.createDirectory({ parentPath: "/tmp", name: "a/b" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(/invalid characters/i);
	});
});

// ================================================================
// handlers.initAndAddProject
// ================================================================

describe("handlers.initAndAddProject", () => {
	const offer = { path: "/tmp/messy", mode: "init" as const, placeholder: "create" as const, existingEntries: 2 };

	beforeEach(() => {
		vi.clearAllMocks();
		// Default: path exists and is a directory.
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isDirectory: () => true, size: 0 } as any);
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(null);
	});

	it("asks before touching a non-empty folder, returning what would happen", async () => {
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);
		vi.mocked(readdirSync).mockReturnValue(["src", "package.json"] as any);

		const result = await handlers.initAndAddProject({ path: "/tmp/messy", name: "Messy" });
		expect(result).toEqual({ ok: false, error: expect.stringMatching(/not empty/i), gitInit: offer });
		expect(gitInit.initGitInPlace).not.toHaveBeenCalled();
		expect(data.addProject).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.removeProject
// ================================================================

// handlers.updateProjectSettings was removed — settings now live in .dev3/config.json

// ================================================================
// handlers.getGlobalSettings / saveGlobalSettings
// ================================================================

describe("handlers.saveGlobalSettings", () => {
	const push = vi.fn();

	beforeEach(() => {
		vi.clearAllMocks();
		setPushMessage(push);
	});

	it("saves and broadcasts normalized interface settings", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "beta" } as unknown as GlobalSettings);
		await handlers.saveGlobalSettings({ updateChannel: "stable" } as GlobalSettings);
		const expected = {
			updateChannel: "stable",
			simplifiedMode: false,
			hiddenControls: [],
			personalHiddenControls: [],
			simplifiedModeSource: undefined,
			analyticsDistinctId: undefined,
		};
		expect(saveSettings).toHaveBeenCalledWith(expected);
		expect(push).toHaveBeenCalledWith("globalSettingsUpdated", expected);
	});

	// The renderer sends a whole snapshot taken when it loaded, and the analytics id
	// is minted by the host afterwards — trusting the payload erased it, so the
	// install got a fresh id (and lost its flag targeting) on every launch.
	it("keeps the stored analytics id when the renderer's snapshot predates it", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			updateChannel: "stable",
			analyticsDistinctId: "id-minted-after-the-snapshot",
		} as GlobalSettings);

		await handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);

		expect(saveSettings).toHaveBeenCalledWith(
			expect.objectContaining({ updateChannel: "beta", analyticsDistinctId: "id-minted-after-the-snapshot" }),
		);
	});

	it("never replaces a default agent the user chose, even when he returns to the stock one", async () => {
		const stock = { defaultAgentId: "builtin-claude", defaultConfigId: "c1", defaultAgentStock: true } as GlobalSettings;
		const savedMark = async (stored: GlobalSettings, sent: GlobalSettings) => {
			vi.mocked(loadSettings).mockResolvedValue(stored);
			await handlers.saveGlobalSettings(sent);
			return vi.mocked(saveSettings).mock.lastCall?.[0].defaultAgentStock;
		};

		expect(await savedMark(stock, { ...stock, theme: "light" })).toBe(true);
		const codex = { ...stock, defaultAgentId: "builtin-codex" };
		expect(await savedMark(stock, codex)).toBeUndefined();
		// The renderer's snapshot still carries the mark; the stored choice removed it.
		expect(await savedMark({ ...codex, defaultAgentStock: undefined }, stock)).toBeUndefined();
	});

	describe("log retention", () => {
		it("saves the new value and prunes both logs at once when it is lowered", async () => {
			const { pruneAllLogs } = await import("../log-retention");
			const project = { id: "p1" } as unknown as Project;
			vi.mocked(data.loadProjects).mockResolvedValue([project]);
			vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "beta", logRetentionDays: 365 } as unknown as GlobalSettings);

			const saved = await handlers.setLogRetention({ value: 45, expectedCurrent: 365 });
			expect(saveSettings).toHaveBeenLastCalledWith({ updateChannel: "beta", logRetentionDays: 45 }, { value: 45, expectedCurrent: 365 });
			expect(pruneAllLogs).toHaveBeenLastCalledWith([project], 45);
			expect(saved).toEqual({ updateChannel: "beta", logRetentionDays: 45 });
			expect(push).toHaveBeenCalledWith("globalSettingsUpdated", saved);

			vi.mocked(loadSettings).mockResolvedValue({ logRetentionDays: 45 } as GlobalSettings);
			await handlers.setLogRetention({ value: 30, expectedCurrent: 45 });
			expect(vi.mocked(saveSettings).mock.lastCall?.[0].logRetentionDays).toBeUndefined();
			expect(pruneAllLogs).toHaveBeenLastCalledWith([project], 30);
		});

		it("does not prune when the retention is raised, unchanged or set to forever", async () => {
			const { pruneAllLogs } = await import("../log-retention");
			vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
			await handlers.setLogRetention({ value: 90, expectedCurrent: 30 });
			vi.mocked(loadSettings).mockResolvedValue({ logRetentionDays: 90 } as GlobalSettings);
			await handlers.setLogRetention({ value: 365, expectedCurrent: 90 });
			await handlers.setLogRetention({ value: "forever", expectedCurrent: 365 });
			await handlers.setLogRetention({ value: 90, expectedCurrent: 90 });
			expect(pruneAllLogs).not.toHaveBeenCalled();
		});

		it("refuses to write over a settings.json that cannot be read", async () => {
			vi.mocked(readSettingsFileStrict).mockReturnValueOnce(null);
			await expect(handlers.setLogRetention({ value: 90, expectedCurrent: 30 })).rejects.toThrow(/not overwriting/);
			expect(saveSettings).not.toHaveBeenCalled();
		});

		it("writes, prunes and broadcasts nothing when the stored retention is not the one the caller saw", async () => {
			const { pruneAllLogs } = await import("../log-retention");
			vi.mocked(data.loadProjects).mockResolvedValue([]);
			vi.mocked(loadSettings).mockResolvedValue({ logRetentionDays: "forever" } as GlobalSettings);
			vi.mocked(saveSettings).mockRejectedValueOnce(new Error("log-retention-changed"));
			await expect(handlers.setLogRetention({ value: 90, expectedCurrent: 30 })).rejects.toThrow("log-retention-changed");
			expect(saveSettings).toHaveBeenCalledWith(expect.anything(), { value: 90, expectedCurrent: 30 });
			expect(pruneAllLogs).not.toHaveBeenCalled();
			expect(push).not.toHaveBeenCalledWith("globalSettingsUpdated", expect.anything());
		});
	});
});

// ================================================================
// handlers.getAgents / saveAgents
// ================================================================

// ================================================================
// handlers.getTasks
// ================================================================

// ================================================================
// handlers.createTask
// ================================================================

describe("handlers.createTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates an in-progress task with worktree + PTY", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: null });
		const updatedTask = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/task-1" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/task-1" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		const result = await handlers.createTask({
			projectId: "proj-1",
			description: "Active task",
			status: "in-progress",
		});
		expect(result).toMatchObject(updatedTask);
		expect(git.createWorktree).toHaveBeenCalledWith(
			project,
			expect.objectContaining({ id: task.id, status: "todo" }),
			undefined,
			undefined,
			{ terminalAlive: expect.any(Function), filterRulesAt: expect.any(Function) },
		);
		expect(pty.createSession).toHaveBeenCalled();
	});

	describe("Operations task with a work folder", () => {
		const vproject = () => makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });

		it("attaches nothing for a repo inside another task's managed dir, keeping the folder", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce("/tmp/test-dev3/ops/operations/other/work/clone");

			await handlers.createTask({ projectId: "vp1", description: "ops", opsWorkDir: "/tmp/test-dev3/ops/operations/other/work/clone", opsWorktree: true });

			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual({ opsWorkDir: "/tmp/test-dev3/ops/operations/other/work/clone" });
		});
	});

	it("records a GUI create as the user even when the request names an origin", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.addTask).mockResolvedValue(makeTask({ status: "todo" }));

		await handlers.createTask({ projectId: "proj-1", description: "task", origin: { kind: "task", taskId: "x", projectId: "p" } } as never);
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toBeUndefined();
	});
});

// ================================================================
// handlers.listBranches / fetchBranches
// ================================================================

describe("handlers.pullProjectMain", () => {
	beforeEach(() => vi.clearAllMocks());

	it("refuses to pull on a feature branch", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");

		const result = await handlers.pullProjectMain({ projectId: "proj-1" });

		expect(result.ok).toBe(false);
		expect(result.branch).toBe("feat/login");
		expect(result.error).toMatch(/Refusing to pull/);
		expect(git.pullOrigin).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.moveTask
// ================================================================

describe("handlers.moveTask", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
	});

	it("asks the guard again under the board's lock, and does nothing more for a move called off there", async () => {
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		mockTaskWrites(task);
		let wanted = true;
		vi.mocked(data.updateTask).mockImplementationOnce(async (_project, _id, _updates, options) => {
			wanted = false;
			expect(options?.stillWanted?.(task)).toBe(false);
			return { ...task };
		});
		const move = { taskId: "task-1", projectId: "proj-1", newStatus: "user-questions", ifStatus: "review-by-user" } as const;
		await expect(moveTaskIf(move, () => wanted)).resolves.toMatchObject({ status: "review-by-user" });
		expect(data.updateTask).toHaveBeenCalledTimes(1);
	});

	it("leaves the live task its ports and workspace when a completion is called off under the board's lock", async () => {
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		mockTaskWrites(task);
		let wanted = true;
		vi.mocked(data.updateTask).mockImplementationOnce(async (_project, _id, _updates, options) => {
			wanted = false;
			expect(options?.stillWanted?.(task)).toBe(false);
			return { ...task };
		});
		const portPool = await import("../port-pool");
		const releasePorts = vi.spyOn(portPool, "releasePorts");
		const move = { taskId: "task-1", projectId: "proj-1", newStatus: "completed" } as const;
		await expect(moveTaskIf(move, () => wanted)).resolves.toMatchObject({ status: "review-by-user" });
		expect(data.updateTask).toHaveBeenCalledTimes(1);
		expect(releasePorts).not.toHaveBeenCalled();
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(git.removeWorktree).not.toHaveBeenCalled();
	});

	it("todo → in-progress: creates worktree + PTY", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		expect(result.status).toBe("in-progress");
		expect(git.createWorktree).toHaveBeenCalled();
		expect(pty.createSession).toHaveBeenCalled();
	});

	// A coordinator has its brief in the system prompt, so only the user's own words go out.
	it.each([
		{ taskType: "coordinator" as const, description: withPresetPrompt("Manage delivery", presetPromptForTaskType("coordinator", makeProject(), null)), sent: "Manage delivery" },
		{ taskType: undefined, description: "Fix the total", sent: "Fix the total" },
	])("starts a dev3 variant with a folder and no PTY, then queues its first message ($taskType)", async ({ taskType, description, sent }) => {
		const project = makeProject();
		vi.mocked(enqueueHarnessPrompt).mockClear();
		const task = makeTask({ taskType, description, status: "todo", worktreePath: null, agentId: "builtin-dev3", configId: "dev3-never-ask" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		expect(result.status).toBe("in-progress");
		// The description goes out once the folder exists, ahead of anything queued meanwhile (decision B).
		await vi.waitFor(() => expect(enqueueHarnessPrompt).toHaveBeenCalledWith(
			expect.objectContaining({ id: "task-1", worktreePath: "/tmp/wt" }), sent, { first: true },
		));
		expect(git.createWorktree).toHaveBeenCalled();
		expect(pty.createSession).not.toHaveBeenCalled();
		// Activation lifts the hold a past teardown put on its queue (review 2574 B1).
		expect(reopenHarnessTask).toHaveBeenCalledWith("task-1");
	});

	it("aborts preparation before worktree creation when stage persistence fails", async () => {
		const project = makeProject();
		let stored = makeTask({ status: "todo", worktreePath: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockImplementation(async () => ({ ...stored }));
		vi.mocked(data.updateTask).mockImplementation(async (_project, _taskId, updates) => {
			if (updates.status === undefined && updates.preparingStage === "resolving-config") {
				throw new Error("stage write failed");
			}
			stored = { ...stored, ...updates, updatedAt: new Date().toISOString() };
			return { ...stored };
		});

		const result = await handlers.moveTask({ explicitLaunch: true,
			taskId: stored.id,
			projectId: project.id,
			newStatus: "in-progress",
		});

		expect(result.status).toBe("todo");
		expect(git.createWorktree).not.toHaveBeenCalled();
	});

	it("blocked guard (todo, --if-status-not todo): does NOT create worktree, returns unchanged task", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		// Authoritative in-lock guard would return the unchanged task; the pre-check
		// must short-circuit before activateTask so no worktree is created.
		vi.mocked(data.updateTask).mockResolvedValue(task);

		const result = await handlers.moveTask({ explicitLaunch: true,
			taskId: "task-1",
			projectId: "proj-1",
			newStatus: "in-progress",
			ifStatusNot: "todo",
		});

		expect(result.status).toBe("todo");
		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("blocked guard (in-progress → completed, --if-status review-by-user): does NOT tear down the worktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/t" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		// Authoritative in-lock guard would return the unchanged task; without the
		// up-front pre-check the completed branch destroys the PTY + worktree BEFORE
		// that no-op update, orphaning the task on a deleted worktree.
		vi.mocked(data.updateTask).mockResolvedValue(task);
		vi.mocked(existsSync).mockReturnValue(true);

		const result = await handlers.moveTask({
			taskId: "task-1",
			projectId: "proj-1",
			newStatus: "completed",
			ifStatus: "review-by-user",
		});

		expect(result.status).toBe("in-progress");
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(git.removeWorktree).not.toHaveBeenCalled();
		// The whole path short-circuits before any write.
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("in-progress → completed: destroys PTY, runs cleanup, removes worktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(existsSync).mockReturnValue(true);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });
		expect(result).toMatchObject({ status: "completed", worktreePath: null, branchName: null });
		expect(pty.destroySession).toHaveBeenCalledWith("task-1", undefined);
		expect(git.removeWorktree).toHaveBeenCalledWith(project, task);
	});

	it.each(["completed", "cancelled"] as const)(
		"rejects %s when Git removal fails",
		async (targetStatus) => {
			const project = makeProject({ cleanupScript: "" });
			const task = makeTask({
				status: "in-progress",
				worktreePath: "/tmp/locked-worktree",
				branchName: "dev3/task-locked",
			});

			vi.mocked(data.getProject).mockResolvedValue(project);
			mockTaskWrites(task);
			vi.mocked(existsSync).mockReturnValue(true);
			vi.mocked(git.removeWorktree).mockRejectedValueOnce(new Error("Failed to remove worktree: locked"));

			await expect(handlers.moveTask({
				taskId: task.id,
				projectId: project.id,
				newStatus: targetStatus,
			})).rejects.toThrow("Failed to remove worktree: locked");
		},
	);

	it.each(["completed"] as const)(
		"retains cleanup metadata when Git removal fails during %s",
		async (targetStatus) => {
			const project = makeProject({ cleanupScript: "" });
			const task = makeTask({
				status: "in-progress",
				worktreePath: "/tmp/locked-worktree",
				branchName: "dev3/task-locked",
			});

			vi.mocked(data.getProject).mockResolvedValue(project);
			mockTaskWrites(task);
			vi.mocked(existsSync).mockReturnValue(true);
			vi.mocked(git.removeWorktree).mockRejectedValueOnce(new Error("Failed to remove worktree: locked"));
			await handlers.moveTask({
				taskId: task.id,
				projectId: project.id,
				newStatus: targetStatus,
			}).catch(() => undefined);

			await expect(data.getTask(project, task.id)).resolves.toMatchObject({
				status: "in-progress",
				worktreePath: task.worktreePath,
				branchName: task.branchName,
				runtimeState: {
					runtime: "tearing-down",
					stage: targetStatus,
				},
			});
		},
	);

	it.each(["cancelled"] as const)(
		"does not bypass failed Git removal during a forced %s retry",
		async (targetStatus) => {
			const project = makeProject({ cleanupScript: "" });
			const task = makeTask({
				status: "in-progress",
				worktreePath: "/tmp/locked-worktree",
				branchName: "dev3/task-locked",
				runtimeState: {
					runtime: "tearing-down",
					stage: targetStatus,
					runId: "failed-run",
					updatedAt: Date.now(),
				},
			});

			vi.mocked(data.getProject).mockResolvedValue(project);
			mockTaskWrites(task);
			vi.mocked(existsSync).mockReturnValue(true);
			vi.mocked(git.removeWorktree).mockRejectedValueOnce(new Error("Failed to remove worktree: locked"));

			await expect(handlers.moveTask({
				taskId: task.id,
				projectId: project.id,
				newStatus: targetStatus,
				force: true,
			})).rejects.toThrow("Failed to remove worktree: locked");
		},
	);

	it("in-progress → completed: kills dev server session", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", id: "abcd1234-0000-0000-0000-000000000000" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);
		vi.mocked(existsSync).mockReturnValue(true);
		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		await handlers.moveTask({ taskId: task.id, projectId: "proj-1", newStatus: "completed" });
		// killDevServerSession is fire-and-forget; drain microtask queue so it completes
		await new Promise((resolve) => setTimeout(resolve, 0));

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(calls.some((a) => a.includes("kill-session") && a.includes("dev3-dev-abcd1234"))).toBe(true);
	});

	it("force mode: skips PTY/cleanup/worktree destruction", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed", force: true });
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(git.removeWorktree).not.toHaveBeenCalled();
	});

	it("todo → completed (with worktree): cleans up PTY and worktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: "/tmp/wt" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(existsSync).mockReturnValue(true);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });
		expect(result.status).toBe("completed");
		expect(pty.destroySession).toHaveBeenCalledWith("task-1", undefined);
		expect(git.removeWorktree).toHaveBeenCalledWith(project, task);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			status: "completed",
			worktreePath: null,
			branchName: null,
			customColumnId: null,
			runtimeState: expect.objectContaining({ runtime: "idle" }),
		}), { completedBy: "person" });
	});
});

// ================================================================
// handlers.deleteTask
// ================================================================

describe("handlers.deleteTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("cleans up PTY and worktree for active task", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		vi.mocked(git.removeWorktree).mockResolvedValue({ deleted: [], kept: [] });

		await handlers.deleteTask({ taskId: "task-1", projectId: "proj-1" });
		expect(pty.destroySession).toHaveBeenCalledWith("task-1", undefined);
		expect(git.removeWorktree).toHaveBeenCalledWith(project, task);
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
	});

	it("runs the cleanup script (status 'deleted') before removing the worktree", async () => {
		// Deleting an active task destroys its worktree just like completing it —
		// the teardown hook must fire here too, or per-worktree resources (e.g.
		// dev containers brought up by the setup hook) leak.
		const project = makeProject({ cleanupScript: "echo cleanup" });
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		vi.mocked(existsSync).mockReturnValue(true);

		const callOrder: string[] = [];
		mockSpawn.mockImplementation((args: string[]) => {
			if (Array.isArray(args) && args.includes("new-session")) callOrder.push("cleanup");
			return { stdout: new Response(""), stderr: new Response(""), exited: Promise.resolve(0) };
		});
		vi.mocked(git.removeWorktree).mockImplementation(async () => {
			callOrder.push("removeWorktree");
			return { deleted: [], kept: [] };
		});

		await handlers.deleteTask({ taskId: "task-1", projectId: "proj-1" });

		const cleanupCall = mockSpawn.mock.calls.find(
			([args]) => Array.isArray(args) && args.includes("DEV3_TASK_STATUS=deleted"),
		);
		expect(cleanupCall).toBeDefined();
		expect(callOrder.indexOf("cleanup")).toBeGreaterThanOrEqual(0);
		expect(callOrder.indexOf("cleanup")).toBeLessThan(callOrder.indexOf("removeWorktree"));
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
	});

	it("releases allocated ports on delete", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		const portPool = await import("../port-pool");
		const releaseSpy = vi.spyOn(portPool, "releasePorts");

		await handlers.deleteTask({ taskId: "task-1", projectId: "proj-1" });

		expect(releaseSpy).toHaveBeenCalledWith("task-1");
	});
});

describe("handlers.moveTaskToProject", () => {
	beforeEach(() => vi.clearAllMocks());

	it("resolves both projects, threads the drop position, and syncs both boards", async () => {
		const from = makeProject({ id: "from", path: "/tmp/from" });
		const to = makeProject({ id: "to", path: "/tmp/to" });
		const moved = makeTask({ id: "task-1", projectId: "to", status: "todo" });
		vi.mocked(data.getProject).mockImplementation(async (id) => (id === "from" ? from : to));
		vi.mocked(data.moveTaskToProject).mockResolvedValue(moved);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.moveTaskToProject({ taskId: "task-1", fromProjectId: "from", toProjectId: "to" });

		expect(data.moveTaskToProject).toHaveBeenCalledWith(from, to, "task-1");
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: "to", task: moved });
		expect(push).toHaveBeenCalledWith("taskRemoved", { projectId: "from", taskId: "task-1" });
		expect(result).toEqual(moved);
	});
});

// ================================================================
// Virtual ("Operations") task lifecycle
// ================================================================

describe("virtual task lifecycle", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		// has-session probe → 0 (exists) so launchTaskPty treats the session as
		// pre-existing and skips the split-shell loop (keeps the test fast).
		mockSpawn.mockReturnValue({ exited: Promise.resolve(0) });
	});

	const vproject = (overrides?: Partial<Project>) =>
		makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", ...overrides });

	it("todo → in-progress: NO git worktree, creates managed work dir + PTY", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(mkdir).toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/task-1/work", { recursive: true });
		expect(pty.createSession).toHaveBeenCalledWith("task-1", "vp1", "/tmp/test-dev3/ops/operations/task-1/work", expect.anything(), expect.anything(), expect.anything());
		expect(result.worktreePath).toBe("/tmp/test-dev3/ops/operations/task-1/work");
		expect(result.branchName).toBeNull();
	});

	it("worktree mode: creates a worktree of the attached repo in the managed dir and stores the branch", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null, attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", branchName: "dev3/task-task-1" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		expect(git.createOpsWorktree).toHaveBeenCalledWith("/Users/me/repo", expect.objectContaining({ id: "task-1" }), "/tmp/test-dev3/ops/operations/task-1/work", "master", { filterRulesAt: expect.any(Function) });
		expect(mkdir).not.toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/task-1/work", expect.anything());
		expect(pty.createSession).toHaveBeenCalledWith("task-1", "vp1", "/tmp/test-dev3/ops/operations/task-1/work", expect.anything(), expect.anything(), expect.anything());
		expect(result.worktreePath).toBe("/tmp/test-dev3/ops/operations/task-1/work");
		expect(result.branchName).toBe("dev3/task-task-1");
		// Scripts and the agent see the repo, not the Operations dir, as the project root,
		// and the branch the worktree was just created on, which is not on the task record yet.
		expect(vi.mocked(pty.createSession).mock.calls[0][4]).toEqual(expect.objectContaining({
			DEV3_PROJECT_PATH: "/Users/me/repo", DEV3_BRANCH_NAME: "dev3/task-task-1",
		}));
	});

	it.each(["completed"] as const)("%s: a worktree-mode task loses its worktree dir, the repo is pruned, the branch is untouched", async (target) => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "in-progress", worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", attachedRepo: "/Users/me/repo", opsWorktree: true, branchName: "dev3/task-task-1" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		mockTaskWrites(task);

		await handlers.moveTask({ taskId: "task-1", projectId: "vp1", newStatus: target });

		expect(rm).toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/task-1/work", { recursive: true, force: true });
		expect(git.pruneWorktrees).toHaveBeenCalledWith("/Users/me/repo");
		expect(git.removeWorktree).not.toHaveBeenCalled();
		const updates = vi.mocked(data.updateTask).mock.calls.find((call) => call[2].status === target)?.[2] as Record<string, unknown>;
		expect(updates.worktreePath).toBeNull();
		expect(updates.branchName).toBeNull();
	});

	describe("removing a worktree the record no longer points to", () => {
		const derived = "/tmp/test-dev3/ops/operations/task-1/work";
		afterEach(() => { vi.mocked(existsSync).mockImplementation(() => true); });
		async function deleteUnrecorded(dirty: boolean) {
			const project = vproject();
			const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null, branchName: null, attachedRepo: "/Users/me/repo", opsWorktree: true });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			vi.mocked(pty.destroySession).mockImplementation(() => {});
			vi.mocked(existsSync).mockImplementation((path) => path === `${derived}/.git`);
			vi.mocked(git.isWorktreeDirtyOrUnknown).mockResolvedValueOnce(dirty);
			await handlers.deleteTask({ taskId: "task-1", projectId: "vp1" });
		}

		it("keeps a dir with uncommitted changes and its registration", async () => {
			await deleteUnrecorded(true);

			expect(rm).not.toHaveBeenCalled();
			expect(git.pruneWorktrees).not.toHaveBeenCalled();
		});

		it("keeps the dir too when its git status cannot be read (unknown counts as dirty)", async () => {
			await deleteUnrecorded(true);

			expect(vi.mocked(git.isWorktreeDirtyOrUnknown)).toHaveBeenCalledWith(derived);
			expect(rm).not.toHaveBeenCalled();
		});
	});

	it("delete: a plain attached-repo task never prunes or removes the repo", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "completed", worktreePath: "/Users/me/repo", opsWorkDir: "/Users/me/repo", attachedRepo: "/Users/me/repo" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "vp1" });

		expect(rm).not.toHaveBeenCalled();
		expect(git.pruneWorktrees).not.toHaveBeenCalled();
	});

	it("completion kills no process inside a folder the user chose", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "in-progress", worktreePath: "/Users/me", opsWorkDir: "/Users/me" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		mockTaskWrites(task);

		await handlers.moveTask({ taskId: "task-1", projectId: "vp1", newStatus: "completed" });

		expect(mockSpawn.mock.calls.some((call) => (call[0] as string[])[0] === "lsof")).toBe(false);
	});

	it("delete: NEVER removes a fixed folder outside ops/", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "completed", worktreePath: "/Users/me/Downloads", opsWorkDir: "/Users/me/Downloads" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "vp1" });

		expect(rm).not.toHaveBeenCalled();
		expect(git.removeWorktree).not.toHaveBeenCalled();
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
	});
});

describe("worktree-mode Operations task: the repo is the project root outside the first launch too", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
	});

	const vproject = () => makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", devScript: "bun run dev", setupScript: "echo setup" });
	const wtTask = () => makeTask({
		id: "abcd1234-full-id", projectId: "vp1", status: "in-progress", worktreePath: "/tmp/wt",
		attachedRepo: "/Users/me/repo", opsWorktree: true, branchName: "dev3/task-abcd1234",
	});
	const repoRoot = expect.objectContaining({ path: "/Users/me/repo" });

	it("re-running setup resolves config and env against the repo", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(wtTask());
		vi.mocked(data.loadProjects).mockResolvedValueOnce([]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValueOnce([vproject()]);
		vi.mocked(repoConfig.resolveOperationalProjectConfig).mockResolvedValueOnce({ ...vproject(), setupScript: "echo setup" } as never);
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.rerunSetupScript({ taskId: "abcd1234-full-id" }).catch(() => {});

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(repoRoot, "/tmp/wt", expect.anything());
		expect(repoConfig.resolveProjectEnv).toHaveBeenCalledWith(repoRoot, "/tmp/wt", expect.anything());
	});
});

describe("task lifecycle with the git workflow off", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		mockSpawn.mockReturnValue({ exited: Promise.resolve(0) });
	});

	const gproject = () => makeProject({ id: "gp1", path: "/tmp/customer-migration", gitWorkflow: false });
	const spawnedLsof = () => mockSpawn.mock.calls.some((call) => (call[0] as string[])[0] === "lsof");

	it("in-progress → completed: keeps the folder, kills nothing in it, runs no cleanup script", async () => {
		const project = { ...gproject(), cleanupScript: "rm -rf node_modules" };
		const task = makeTask({ projectId: "gp1", status: "in-progress", worktreePath: "/tmp/customer-migration" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		mockTaskWrites(task);
		const cleanupSession = vi.spyOn(tmux, "spawnAttachedSession");

		await handlers.moveTask({ taskId: "task-1", projectId: "gp1", newStatus: "completed" });

		expect(git.removeWorktree).not.toHaveBeenCalled();
		expect(rm).not.toHaveBeenCalled();
		expect(spawnedLsof()).toBe(false);
		expect(cleanupSession).not.toHaveBeenCalled();
		cleanupSession.mockRestore();
		const updateArgs = vi.mocked(data.updateTask).mock.calls.find((call) => call[2].status === "completed")?.[2] as Record<string, unknown>;
		expect(updateArgs.worktreePath).toBeNull();
	});

	it("delete: never removes the project folder", async () => {
		const project = gproject();
		const task = makeTask({ projectId: "gp1", status: "in-progress", worktreePath: "/tmp/customer-migration" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "gp1" });

		expect(git.removeWorktree).not.toHaveBeenCalled();
		expect(rm).not.toHaveBeenCalled();
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
	});

	describe("a task with its own worktree", () => {
		const ownTask = (overrides: Partial<Task> = {}) => makeTask({ projectId: "gp1", ownWorktree: true, ...overrides });

		it("in-progress → completed: removes the worktree but keeps a branch with unique commits", async () => {
			const task = ownTask({ status: "in-progress", worktreePath: "/tmp/wt-own", branchName: "dev3/task-1" });
			vi.mocked(data.getProject).mockResolvedValue(gproject());
			vi.mocked(data.getTask).mockResolvedValue(task);
			vi.mocked(pty.destroySession).mockImplementation(() => {});
			vi.mocked(existsSync).mockReturnValue(true);
			mockTaskWrites(task);

			await handlers.moveTask({ taskId: "task-1", projectId: "gp1", newStatus: "completed" });

			expect(git.removeWorktree).toHaveBeenCalledWith(expect.objectContaining({ id: "gp1" }), expect.objectContaining({ worktreePath: "/tmp/wt-own" }), { branchPolicy: "unique-kept" });
			expect(spawnedLsof()).toBe(true);
		});

		it("git operations run, but a local merge into the shared folder is refused", async () => {
			vi.mocked(data.getProject).mockResolvedValue(gproject());
			vi.mocked(data.getTask).mockResolvedValue(ownTask({ status: "in-progress", worktreePath: "/tmp/wt-own", branchName: "dev3/task-1" }));
			vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-1");
			vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null } as never);

			await expect(handlers.mergeTask({ taskId: "task-1", projectId: "gp1" })).rejects.toThrow(LOCAL_MERGE_SHARED_FOLDER_ERROR);
			expect(git.getCurrentBranch).toHaveBeenCalledWith("/tmp/wt-own");
			expect(git.getCurrentBranch).not.toHaveBeenCalledWith("/tmp/customer-migration");
		});
	});
});

describe("updateProjectSettings — git workflow switch", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("refuses while a task still holds a worktree", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ status: "in-progress", worktreePath: "/tmp/wt" })]);

		await expect(handlers.updateProjectSettings({ projectId: project.id, gitWorkflow: false })).rejects.toThrow(/running task/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});
});

describe("updateProjectSettings — storage root switch refusals", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("refuses while a task is preparing or running", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ preparing: true })]);
		await expect(handlers.updateProjectSettings({ projectId: project.id, storageRoot: "project" })).rejects.toThrow(/running task/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.setTaskStartBranch
// ================================================================

describe("handlers.setTaskStartBranch", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(git.refExists).mockResolvedValue(true);
		vi.mocked(git.isForeignBranchRef).mockResolvedValue(false);
	});

	const stranded = (overrides?: Partial<Task>) => makeTask({
		status: "todo", seq: 7, title: "Keep me", description: "Keep this description",
		existingBranch: "origin/diver/merged-away", baseBranch: "diver/merged-away", foreignCode: true,
		preparationError: 'The branch "origin/diver/merged-away" this task starts from no longer exists.',
		reviewedPr: { number: 42, url: "https://github.com/o/r/pull/42" },
		...overrides,
	});

	it("points the task at another existing ref and recomputes foreignCode", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.isForeignBranchRef).mockResolvedValue(true);
		mockTaskWrites(stranded());

		const saved = await handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: "origin/feat/other" });

		expect(saved.existingBranch).toBe("origin/feat/other");
		expect(data.deriveTaskBaseBranch).toHaveBeenCalledWith(project, "origin/feat/other");
		expect(saved.foreignCode).toBe(true);
		expect(saved.preparationError).toBeNull();
		expect(saved.reviewedPr).toBeNull();
	});

	it("refuses a ref that does not exist and changes nothing", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(git.refExists).mockResolvedValue(false);
		mockTaskWrites(stranded());

		await expect(handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: "origin/nope" }))
			.rejects.toThrow(/no ref "origin\/nope" in \S+ — fetch it first\.$/);
		expect(data.updateTask).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.editTask
// ================================================================

describe("handlers.editTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("edits description and title of a todo task", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo" });
		const updated = makeTask({ status: "todo", description: "New desc", title: "New desc" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		const result = await handlers.editTask({ taskId: "task-1", projectId: "proj-1", description: "New desc" });
		expect(result).toEqual(updated);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			description: "New desc",
		}));
	});

	it("touches only the fields it was given", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", description: "Keep me", customTitle: "Keep title" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(task);

		await handlers.editTask({ taskId: "task-1", projectId: "proj-1", priority: "P0" });

		expect(data.updateTask).toHaveBeenCalledTimes(1);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { priority: "P0" });
	});
});

// ================================================================
// Draft tasks — creation and scheduling guards
// ================================================================

// ================================================================
// handlers.renameTask
// ================================================================

describe("activateTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("does not launch a cleared scratch placeholder as a prompt", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "todo",
			scratch: false,
			description: "Scratch — 14:52",
			worktreePath: null,
			branchName: null,
		});

		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/task-1" });

		await activateTask(project, task);

		expect(agents.resolveCommandForProject).toHaveBeenCalledWith(
			expect.objectContaining({ id: project.id, path: project.path }),
			task.title,
			"",
			"/tmp/wt",
			undefined,
			expect.anything(),
		);
	});
});

// ================================================================
// handlers.spawnVariants
// ================================================================

/** These mocks do not know sibling cards, so saving one retries: keep the retries, drop their 1 s and 3 s pauses. */
function retryPreparedSavesAtOnce(): void {
	beforeEach(async () => {
		(await import("../lifecycle/executor")).setPreparedPersistTimingForTests({ delays: [0, 0, 0], timeoutMs: 20_000, resaveDelayMs: 15_000 });
	});
	afterEach(async () => {
		(await import("../lifecycle/executor")).setPreparedPersistTimingForTests(null);
	});
}

describe("handlers.spawnVariants", () => {
	retryPreparedSavesAtOnce();
	beforeEach(() => vi.clearAllMocks());

	// Variant #1 transforms the source task in place via data.updateTaskWith —
	// this helper mocks that transform faithfully: it runs the real mutator
	// against the given source snapshot and returns the merged task, so tests
	// can assert on the updates the handler actually produced.
	function mockTransformSource(sourceTask: Task) {
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, taskId, mutator) => {
			if (taskId !== sourceTask.id) throw new Error(`Task not found: ${taskId}`);
			const { updates, result } = await mutator({ ...sourceTask });
			return { task: { ...sourceTask, ...updates } as Task, result };
		});
	}

	it("defers an Auto launch with no free subscription account to the earliest reset", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, worktreePath: null, branchName: null });
		const resetAt = Date.now() + 2 * 60 * 60 * 1000;
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		vi.mocked(launchAvailability.routableLaunch).mockResolvedValueOnce({ kind: "claude", model: undefined });
		vi.mocked(accountRouter.autoLaunchDeferral).mockResolvedValueOnce(resetAt);
		vi.mocked(data.updateTask).mockImplementation(async (_p, _id, updates) => ({ ...sourceTask, ...updates }) as never);

		const variants = [{ agentId: "agent-1", configId: null, accountId: "auto" }];
		const result = await handlers.spawnVariants({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", variants });

		expect(accountRouter.autoLaunchDeferral).toHaveBeenCalledWith(project, variants, [{ kind: "claude", model: undefined }]);
		expect(result).toHaveLength(1);
		expect(result[0].status).toBe("todo");
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			scheduledLaunch: { at: new Date(resetAt).toISOString(), targetStatus: "in-progress", variants },
		});
		expect(git.createWorktree).not.toHaveBeenCalled();
	});

	it("starts none of the variants when one dev3 account is gone, and leaves the card in To Do", async () => {
		vi.spyOn(await import("../harness/accounts"), "harnessComposerAccounts").mockReturnValueOnce({ accounts: [], activeId: null });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ status: "todo", worktreePath: null, branchName: null }));
		const dev3 = { agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/fake-reasoning" };
		await expect(handlers.spawnVariants({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", variants: [dev3, { ...dev3, accountId: "gone" }] })).rejects.toThrow(/was removed/);
		for (const write of [data.updateTask, data.updateTaskWith, data.addTask, git.createWorktree]) expect(write).not.toHaveBeenCalled();
	});

	// A harness the host cannot find must refuse the launch with the To Do card
	// untouched — not move it to "Agent is Working" over a pane that cannot start.
	it("refuses a launch whose harness binary is missing, before anything moves", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, worktreePath: null, branchName: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		vi.mocked(launchAvailability.assertLaunchAgentsInstalled).mockRejectedValueOnce(
			new Error("Ghost Harness is not installed on the machine running dev3"),
		);

		await expect(handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-missing", configId: null }],
		})).rejects.toThrow("Ghost Harness is not installed on the machine running dev3");

		expect(launchAvailability.assertLaunchAgentsInstalled).toHaveBeenCalledWith([{ agentId: "agent-missing", configId: null }]);
		expect(data.updateTaskWith).not.toHaveBeenCalled();
		expect(data.updateTask).not.toHaveBeenCalled();
		expect(data.addTask).not.toHaveBeenCalled();
		expect(git.createWorktree).not.toHaveBeenCalled();
	});

	it("keeps the source task id as variant #1 and creates only variants 2..N when launching multiple variants", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, worktreePath: null, branchName: null });
		const secondVariant = makeTask({ id: "variant-2", status: "in-progress", preparing: true });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v" });
		mockTaskWrites(sourceTask, secondVariant);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		expect(result).toHaveLength(2);
		expect(result[0].id).toBe("task-1");
		expect(result[1].id).toBe("variant-2");
		expect(data.addTask).toHaveBeenCalledOnce();
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(
			expect.objectContaining({ variantIndex: 2, agentId: "agent-2" }),
		);
		expect(data.deleteTask).not.toHaveBeenCalled();
	});

	// The in-place transform re-checks the status under the file lock: a
	// concurrent launch that already transformed the source must make the
	// second call fail instead of silently double-launching.
	it("throws when the source leaves todo between the snapshot read and the locked transform", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5 });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce({ ...sourceTask, status: "in-progress" });

		await expect(
			handlers.spawnVariants({
				taskId: "task-1",
				projectId: "proj-1",
				targetStatus: "in-progress",
				variants: [{ agentId: "agent-1", configId: null }],
			}),
		).rejects.toThrow("Task must be in todo status");
		expect(data.addTask).not.toHaveBeenCalled();
	});

	it("spawns variants into active status with worktree + PTY", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5 });
		const variantTask = makeTask({ id: "variant-2", status: "todo" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(variantTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v1" });
		mockTaskWrites(sourceTask, variantTask);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: "conf-1" },
			],
		});

		// Phase 1: returns tasks immediately with preparing flag — the source
		// transformed in place as variant #1, plus one new task for variant #2.
		expect(result).toHaveLength(2);
		expect(result[0].id).toBe("task-1");
		expect(data.addTask).toHaveBeenCalledTimes(1);
		expect(result[0].preparing).toBe(true);
		expect(result[0].preparingStage).toBe("resolving-config");
		expect(result[0].preparingProgress).toBe(getPreparingStageProgress("resolving-config"));

		// Phase 2: background worktree creation runs asynchronously
		await vi.waitFor(() => {
			expect(git.createWorktree).toHaveBeenCalledTimes(2);
		});
	});

	it("creates per-variant branches when spawning multiple variants with existingBranch", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, existingBranch: "feature/login" });
		const variantTask = makeTask({ id: "variant-2", status: "todo", existingBranch: "feature/login" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(variantTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "feature/login-v1" });
		mockTaskWrites(sourceTask, variantTask);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		// Both variants store existingBranch for reference: the transformed
		// source (variant #1) and the newly created variant #2.
		expect(result[0]).toEqual(expect.objectContaining({
			id: "task-1",
			existingBranch: "feature/login",
			preparing: true,
			preparingStage: "resolving-config",
			preparingProgress: getPreparingStageProgress("resolving-config"),
		}));
		const addTaskCalls = vi.mocked(data.addTask).mock.calls;
		expect(addTaskCalls).toHaveLength(1);
		expect(addTaskCalls[0][3]).toEqual(expect.objectContaining({
			existingBranch: "feature/login",
		}));
		expect(addTaskCalls[0][3]).not.toHaveProperty("preparing");

		// Wait for background worktree creation
		await vi.waitFor(() => {
			expect(vi.mocked(git.createWorktree).mock.calls).toHaveLength(2);
		});

		// Each variant gets its own branch name derived from the existing branch
		const createWtCalls = vi.mocked(git.createWorktree).mock.calls;
		expect(createWtCalls[0][2]).toBe("feature/login");
		expect(createWtCalls[0][3]).toBe("feature/login-v1");
		expect(createWtCalls[1][2]).toBe("feature/login");
		expect(createWtCalls[1][3]).toBe("feature/login-v2");
	});

	it("reverts variant to todo and cleans up the worktree when PTY launch fails after the worktree is created", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5 });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v1" });
		mockTaskWrites(sourceTask);
		vi.mocked(pty.createSession).mockImplementationOnce(() => {
			throw new Error("pty boom");
		});
		const push = vi.fn();
		setPushMessage(push);

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		await vi.waitFor(() => {
			expect(data.updateTask).toHaveBeenCalledWith(
				project,
				"task-1",
				expect.objectContaining({
					status: "todo",
					preparing: false,
					worktreePath: null,
					branchName: null,
					preparationError: "pty boom",
				}),
			);
		});
		// The half-created worktree must be cleaned up, not left dangling.
		expect(git.removeWorktree).toHaveBeenCalled();
		expect(push).toHaveBeenCalledWith("taskPreparationFailed", expect.objectContaining({
			taskId: "task-1",
			error: "pty boom",
		}));
	});

	// Virtual ("Operations") projects: Run / Create-and-Run funnels through
	// spawnVariants with an active target. The background preparation must NOT
	// touch git — it launches the agent + shell in a managed/chosen folder.
	describe("virtual project", () => {
		beforeEach(() => {
			vi.clearAllMocks();
			// A leaked createWorktree implementation from a prior test would make a
			// regression silently pass — force it to reject so any accidental git
			// call in the virtual path fails loudly.
			vi.mocked(git.createWorktree).mockReset();
			vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
			// has-session probe → 0 (exists) so launchTaskPty skips the split-shell loop.
			mockSpawn.mockReturnValue({ exited: Promise.resolve(0) });
		});

		it("launches into active status WITHOUT git: managed work dir + PTY", async () => {
			const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
			const sourceTask = makeTask({ id: "src", projectId: "vp1", status: "todo", seq: 5 });
			vi.mocked(data.getProject).mockResolvedValue(project);
			// The locked writes run against the board as it is, so the prepared save sees the run it belongs to.
			bridgeLockedWrites();
			mockTaskWrites(sourceTask);

			await handlers.spawnVariants({
				taskId: "src",
				projectId: "vp1",
				targetStatus: "in-progress",
				variants: [{ agentId: "agent-1", configId: null }],
			});

			// Wait for the background preparation to persist the worktreePath —
			// on the transformed source task itself (id "src" survives the launch).
			let updateArgs: Record<string, unknown> | undefined;
			await vi.waitFor(() => {
				updateArgs = vi.mocked(data.updateTask).mock.calls.find(
					(c) => c[1] === "src" && typeof (c[2] as Record<string, unknown>).worktreePath === "string",
				)?.[2] as Record<string, unknown>;
				expect(updateArgs).toBeDefined();
			});
			expect(git.createWorktree).not.toHaveBeenCalled();
			expect(mkdir).toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/src/work", { recursive: true });
			expect(pty.createSession).toHaveBeenCalledWith(
				"src", "vp1", "/tmp/test-dev3/ops/operations/src/work",
				expect.anything(), expect.anything(), expect.anything(),
			);
			expect(updateArgs!.worktreePath).toBe("/tmp/test-dev3/ops/operations/src/work");
			expect(updateArgs!.branchName).toBeNull();
		});
	});
});

describe("handlers.addAttempts", () => {
	retryPreparedSavesAtOnce();
	beforeEach(() => vi.clearAllMocks());

	it("inherits existingBranch and the parent from the source task into added attempts", async () => {
		const project = makeProject();
		const origin = { kind: "task", taskId: "parent-1", projectId: "proj-9" } as const;
		const sourceTask = makeTask({
			status: "in-progress",
			seq: 5,
			groupId: "group-1",
			variantIndex: 1,
			existingBranch: "feature/login",
			origin,
			epicId: "epic-1",
		});
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "in-progress",
			groupId: "group-1",
			variantIndex: 2,
			existingBranch: "feature/login",
			preparing: true,
		});
		const updatedAttempt = makeTask({
			...attemptTask,
			worktreePath: "/tmp/attempt-2",
			branchName: "feature/login",
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "feature/login" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedAttempt);

		await handlers.addAttempts({
			taskId: "task-1",
			projectId: "proj-1",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({
				existingBranch: "feature/login",
				origin,
				epicId: "epic-1",
			}),
		);

		await vi.waitFor(() => {
			expect(git.createWorktree).toHaveBeenCalledWith(
				project,
				expect.objectContaining({
					id: attemptTask.id,
					status: "in-progress",
					existingBranch: "feature/login",
					preparingStage: "resolving-config",
					preparingProgress: getPreparingStageProgress("resolving-config"),
				}),
				"feature/login",
				undefined,
				{ terminalAlive: expect.any(Function), filterRulesAt: expect.any(Function) },
			);
		});
	});

	it("reverts only the failed attempt to todo while a sibling attempt succeeds", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "in-progress", seq: 5, groupId: "group-1", variantIndex: 1 });
		const firstAttempt = makeTask({
			id: "attempt-2",
			status: "todo",
			groupId: "group-1",
			variantIndex: 2,
		});
		const secondAttempt = makeTask({
			id: "attempt-3",
			status: "todo",
			groupId: "group-1",
			variantIndex: 3,
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask)
			.mockResolvedValueOnce(firstAttempt)
			.mockResolvedValueOnce(secondAttempt);
		vi.mocked(git.createWorktree)
			.mockRejectedValueOnce(new Error("wt boom"))
			.mockResolvedValueOnce({ worktreePath: "/tmp/attempt-3", branchName: "dev3/a3" });
		mockTaskWrites(sourceTask, firstAttempt, secondAttempt);

		await handlers.addAttempts({
			taskId: "task-1",
			projectId: "proj-1",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		await vi.waitFor(() => {
			expect(git.createWorktree).toHaveBeenCalledTimes(2);
		});
		// Both writes land after the worktree calls, in the background: wait for each.
		// Failed attempt → reverted to todo.
		await vi.waitFor(() => expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"attempt-2",
			expect.objectContaining({ status: "todo", preparing: false, worktreePath: null, branchName: null }),
		));
		// Succeeded attempt → stays in-progress with its worktree.
		await vi.waitFor(() => expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"attempt-3",
			expect.objectContaining({
				status: "in-progress",
				worktreePath: "/tmp/attempt-3",
				branchName: "dev3/a3",
			}),
		));
	});
});

describe("handlers.cancelTaskPreparation", () => {
	beforeEach(() => vi.clearAllMocks());

	describe("when the run's agent already started and only saving that is stuck", () => {
		const succeeded = {
			type: "preparationSucceeded", runId: "run-a", worktreePath: "/tmp/wt-a", branchName: "fix/dev3-a",
			origin: { status: "todo", customColumnId: null }, target: { status: "in-progress", customColumnId: null }, mode: "activation", columnReserved: true,
		} as const;
		const stuck = () => makeTask({
			status: "in-progress", preparing: true, preparingStage: "launching-pty", worktreePath: null, branchName: null,
			runtimeState: { runtime: "preparing", stage: "launching-pty", runId: "run-a" },
		} as Partial<Task>);
		afterEach(async () => {
			(await import("../lifecycle/launched-runs")).forgetLaunchedRun("task-1");
			(await import("../lifecycle/executor")).setPreparedPersistTimingForTests(null);
		});

		it("never stops the agent: a still-wedged store refuses with guidance, a recovered one ends Preparing", async () => {
			const project = makeProject();
			vi.mocked(data.getProject).mockResolvedValue(project);
			mockTaskWrites(stuck());
			(await import("../lifecycle/executor")).setPreparedPersistTimingForTests({ delays: [0, 0, 0], timeoutMs: 30, resaveDelayMs: 60_000 });
			const { noteLaunchedRun, AGENT_ALREADY_RUNNING_CANCEL_ERROR } = await import("../lifecycle/launched-runs");
			noteLaunchedRun("task-1", succeeded);
			const wedged = vi.mocked(data.updateTaskWith).getMockImplementation()!;
			vi.mocked(data.updateTaskWith).mockRejectedValue(new Error("lock timeout"));

			await expect(handlers.cancelTaskPreparation({ taskId: "task-1", projectId: project.id })).rejects.toThrow(AGENT_ALREADY_RUNNING_CANCEL_ERROR);
			expect(await data.getTask(project, "task-1")).toMatchObject({ status: "in-progress", preparing: true });
			expect(pty.destroySession).not.toHaveBeenCalled();
			expect(git.removeWorktree).not.toHaveBeenCalled();

			vi.mocked(data.updateTaskWith).mockImplementation(wedged);
			const saved = await handlers.cancelTaskPreparation({ taskId: "task-1", projectId: project.id });
			expect(saved).toMatchObject({ status: "in-progress", preparing: false, worktreePath: "/tmp/wt-a", branchName: "fix/dev3-a" });
			expect(pty.destroySession).not.toHaveBeenCalled();
			expect(git.removeWorktree).not.toHaveBeenCalled();
		});
	});

	it("waits for tracked preparation processes to exit before removing the worktree", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "variant-1",
			status: "in-progress",
			preparing: true,
			baseBranch: "main",
			worktreePath: null,
			branchName: null,
		});
		const revertedTask = makeTask({
			...task,
			status: "todo",
			preparing: false,
			worktreePath: null,
			branchName: null,
			customColumnId: null,
		});

		let finishGit!: (code: number) => void;
		let finishCopy!: (code: number) => void;
		const gitExited = new Promise<number>((resolve) => { finishGit = resolve; });
		const copyExited = new Promise<number>((resolve) => { finishCopy = resolve; });
		const { runId } = createTaskPreparation(task.id, "test");
		registerPreparationSpawn(task.id, 111, ["git", "fetch", "origin"], gitExited);
		registerPreparationSpawn(task.id, 222, ["cp", "-R", "src", "dst"], copyExited);

		mockSpawn.mockReturnValue({
			pid: 999,
			stdout: new Response(""),
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);
		vi.mocked(git.removeWorktree).mockResolvedValue({ deleted: [], kept: [] });
		vi.mocked(git.taskDir).mockReturnValue("/tmp/test-dev3/worktrees/tmp-test-project/variant-1");

		const cancellation = handlers.cancelTaskPreparation({
			taskId: task.id,
			projectId: project.id,
		});

		await vi.waitFor(() => {
			expect(signalPids).toHaveBeenCalledWith([111], "SIGKILL");
			expect(signalPids).toHaveBeenCalledWith([222], "SIGKILL");
		});
		finishTaskPreparation(task.id, runId);
		await Promise.resolve();
		expect(git.removeWorktree).not.toHaveBeenCalled();

		finishGit(137);
		finishCopy(137);
		const result = await cancellation;

		expect(result).toEqual(expect.objectContaining({
			id: revertedTask.id,
			status: "todo",
			worktreePath: null,
			branchName: null,
			customColumnId: null,
			preparing: false,
			preparationError: null,
			preparingStage: null,
			preparingProgress: null,
			preparingStartedAt: null,
			runtimeState: expect.objectContaining({ runtime: "idle" }),
		}));
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({
			status: "todo",
			preparing: false,
			preparingStage: null,
			preparingProgress: null,
			preparingStartedAt: null,
			worktreePath: null,
			branchName: null,
			customColumnId: null,
			preparationError: null,
			runtimeState: expect.objectContaining({ runtime: "idle" }),
		}));
		expect(git.removeWorktree).toHaveBeenCalledWith(project, expect.objectContaining({
			id: task.id,
			worktreePath: "/tmp/test-dev3/worktrees/tmp-test-project/variant-1/worktree",
		}), { branchPolicy: "unique-kept" });
	});

	it("continues best-effort cleanup when a killed preparation process never reports exit", async () => {
		vi.useFakeTimers();
		const project = makeProject();
		const task = makeTask({
			id: "variant-stuck",
			status: "in-progress",
			preparing: true,
			baseBranch: "main",
			worktreePath: null,
			branchName: null,
		});
		let finishGit!: (code: number) => void;
		const gitExited = new Promise<number>((resolve) => { finishGit = resolve; });
		const { runId } = createTaskPreparation(task.id, "test");
		registerPreparationSpawn(task.id, 333, ["git", "worktree", "add"], gitExited);

		mockSpawn.mockReturnValue({
			pid: 999,
			stdout: new Response(""),
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);
		vi.mocked(git.removeWorktree).mockResolvedValue({ deleted: [], kept: [] });
		vi.mocked(git.taskDir).mockReturnValue("/tmp/test-dev3/worktrees/tmp-test-project/variant-stuck");

		try {
			const cancellation = handlers.cancelTaskPreparation({
				taskId: task.id,
				projectId: project.id,
			});

			await vi.waitFor(() => {
				expect(signalPids).toHaveBeenCalledWith([333], "SIGKILL");
			});
			finishTaskPreparation(task.id, runId);
			await Promise.resolve();
			expect(git.removeWorktree).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(10_000);
			const result = await cancellation;

			expect(result.status).toBe("todo");
			expect(git.removeWorktree).toHaveBeenCalledWith(project, expect.objectContaining({
				id: task.id,
				worktreePath: "/tmp/test-dev3/worktrees/tmp-test-project/variant-stuck/worktree",
			}), { branchPolicy: "unique-kept" });
		} finally {
			finishTaskPreparation(task.id, runId);
			finishGit(137);
			await gitExited;
			await Promise.resolve();
			vi.useRealTimers();
		}
	});
});

// ================================================================
// handlers.getBranchStatus
// ================================================================

describe("resolveTaskCompareBaseBranch", () => {
	it("falls back to the project base when base collapses onto the task branch", () => {
		// PR-review / existing-branch task: baseBranch === branchName.
		expect(
			resolveTaskCompareBaseBranch(
				{ baseBranch: "codex/pr-head", branchName: "codex/pr-head" },
				{ defaultBaseBranch: "main" },
			),
		).toBe("main");
	});
});

describe("handlers.getBranchStatus", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Implementations survive clearAllMocks, so a PR mocked by an earlier test in
		// this file would otherwise leak into every later one.
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });
	});

	it("returns branch status with canRebase=true when behind", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 3, behind: 2, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 10, deletions: 5 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(1);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 4, insertions: 50, deletions: 20, fileStats: [{path:"a.ts",insertions:50,deletions:20},{path:"b.ts",insertions:0,deletions:0},{path:"c.ts",insertions:0,deletions:0},{path:"d.ts",insertions:0,deletions:0}] });
		vi.mocked(git.canRebaseCleanly).mockResolvedValue(true);

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });
		expect(result).toMatchObject({
			ahead: 3,
			behind: 2,
			canRebase: true,
			insertions: 10,
			deletions: 5,
			unpushed: 1,
			diffFiles: 4,
			diffInsertions: 50,
			diffDeletions: 20,
		});
	});

	// `ahead === 0` means HEAD is an ancestor of the base: git alone cannot tell
	// "merged, then rebased away" from "brand-new branch, nothing committed".
	// Only this task's own merged PR proves the work landed.
	describe("mergedByContent when the branch has no commits of its own (ahead === 0)", () => {
		function mockAheadZero(behind: number) {
			vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
			vi.mocked(git.fetchOrigin).mockResolvedValue(true);
			vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind, baseUnreachable: false });
			vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
			vi.mocked(git.getUnpreservedCount).mockResolvedValue(-1);
			vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
			vi.mocked(git.canRebaseCleanly).mockResolvedValue(true);
			vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		}

		it("reports merged when the task's own PR is merged (squash-merged, then rebased)", async () => {
			const project = makeProject();
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t", prNumber: 1077, prUrl: "https://gh/pr/1077" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockAheadZero(3);
			vi.mocked(github.isPullRequestMerged).mockResolvedValue(true);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.mergedByContent).toBe(true);
			expect(github.isPullRequestMerged).toHaveBeenCalledWith(project, "/tmp/wt", 1077, "dev3/t");
			// The local check runs first and finds nothing — squash + rebase leaves no
			// local trace at all — so only the merged PR carries this verdict.
			expect(git.isContentMergedInto).toHaveBeenCalled();
		});

		it("reports NOT merged for a brand-new branch after the base moved on (the false-positive trap)", async () => {
			const project = makeProject();
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockAheadZero(7);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.mergedByContent).toBe(false);
		});

		describe("for a review task with a linked PR", () => {
			const reviewTask = () => makeTask({
				worktreePath: "/tmp/wt",
				branchName: "dev3/t",
				taskType: "pr-review",
				foreignCode: true,
				reviewedPr: { number: 2672, url: "https://github.com/o/r/pull/2672" },
			});
			const prState = (state: string) => ({ state, headRefName: "fix/x", title: "Fix x", headRefOid: "abc123" });
			beforeEach(() => {
				vi.mocked(git.isRefMergedInto).mockResolvedValue(true);
				vi.mocked(git.getHeadSha).mockResolvedValue("abc123");
			});
			afterEach(() => {
				vi.mocked(github.getPullRequestSnapshot).mockReset().mockResolvedValue(null);
				vi.mocked(git.isRefMergedInto).mockReset().mockResolvedValue(false);
			});

			it("reports NOT merged while the reviewed PR is open, even though the branch looks merged", async () => {
				vi.mocked(data.getProject).mockResolvedValue(makeProject());
				vi.mocked(data.getTask).mockResolvedValue(reviewTask());
				mockAheadZero(0);
				vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
				vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("OPEN"));

				const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

				expect(result.mergedByContent).toBe(false);
				expect(result.mergeCompletionFingerprint).toBeNull();
			});
		});
	});

	// A task's stored PR number survives a branch rename, and a task grown out of
	// a review task inherits the reviewed PR's number — so it can name a PR that
	// belongs to somebody else's branch entirely.
	describe("getBranchStatus with a stored PR from another branch", () => {
		function mockClean() {
			vi.mocked(git.getCurrentBranch).mockResolvedValue("fix/mine");
			vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 3, baseUnreachable: false });
			vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
			vi.mocked(git.getUnpreservedCount).mockResolvedValue(-1);
			vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
			vi.mocked(github.runGitHub).mockResolvedValue({ ok: true, stdout: "[]", stderr: "", exitCode: 0 } as any);
			vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		}

		it("hides the badge and refuses the merge proof when the PR's head is a foreign branch", async () => {
			const project = makeProject();
			const task = makeTask({
				worktreePath: "/tmp/wt", branchName: "fix/mine", prNumber: 1255, prUrl: "https://gh/pr/1255",
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockClean();
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue({
				state: "MERGED", headRefName: "arditti/feat/file-path-open",
			});

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.prNumber).toBeNull();
			expect(result.mergedByContent).toBe(false);
			expect(github.isPullRequestMerged).not.toHaveBeenCalled();
		});
	});

	// A review-branch or variant-source base stops being a base once that branch
	// merges or disappears; every number computed against it then answers a
	// question nobody is asking.
	describe("getBranchStatus retires a dead comparison base", () => {
		function mockVariantTask() {
			const project = makeProject();
			const task = makeTask({
				worktreePath: "/tmp/wt",
				branchName: "feature/source-v2",
				baseBranch: "feature/source",
				existingBranch: "feature/source",
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			vi.mocked(data.updateTask).mockImplementation(async (_p, _id, updates) => ({ ...task, ...updates }) as any);
			vi.mocked(git.getCurrentBranch).mockResolvedValue("feature/source-v2");
			vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 2, behind: 0, baseUnreachable: false });
			vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
			vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
			vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
			vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
			vi.mocked(github.runGitHub).mockResolvedValue({ ok: true, stdout: "[]", stderr: "", exitCode: 0 } as any);
			return { project, task };
		}

		it("falls back to the project base once the base branch is merged into it", async () => {
			const { project } = mockVariantTask();
			vi.mocked(git.refExists).mockResolvedValue(true);
			vi.mocked(git.isRefMergedInto).mockResolvedValue(true);

			await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(git.isRefMergedInto).toHaveBeenCalledWith(project.path, "feature/source", "origin/main");
			expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { baseBranch: "main" });
			expect(git.getBranchStatus).toHaveBeenCalledWith("/tmp/wt", "origin/main");
		});
	});

	describe("remote fetch is off the poll path", () => {
		afterEach(() => {
			vi.mocked(git.refExists).mockResolvedValue(true);
			vi.mocked(git.forkRemoteOf).mockResolvedValue(null);
		});

		function setup(opts: { pushed?: boolean } = {}) {
			const project = makeProject({ defaultBaseBranch: "main" });
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t", baseBranch: "main" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
			vi.mocked(git.hasOriginRemote).mockResolvedValue(true);
			vi.mocked(git.forkRemoteOf).mockResolvedValue(null);
			vi.mocked(git.fetchOriginBranches).mockResolvedValue(true);
			vi.mocked(git.refExists).mockImplementation(async (_p: string, ref: string) =>
				ref === "origin/dev3/t" ? (opts.pushed ?? true) : true);
			vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 2, baseUnreachable: false });
			vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
			vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
			vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
			return { project, task };
		}

		it("the poll answers from local refs without waiting for a hung fetch", async () => {
			const { project, task } = setup();
			vi.mocked(git.fetchOriginBranches).mockReturnValue(new Promise<boolean>(() => {}));

			const result = await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });

			expect(result.behind).toBe(2);
			await vi.waitFor(() => expect(git.fetchOriginBranches).toHaveBeenCalled());
		});
	});

	it("persists a PR identity discovered by task branch status", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "feat/login" });
		const prUrl = "https://github.com/test/repo/pull/42";
		const persisted = { ...task, prNumber: 42, prUrl };
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(persisted);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 42, url: prUrl, title: null, author: null }, isGitHub: true });
		const push = vi.fn();
		setPushMessage(push);

		await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });

		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, {
			prNumber: 42,
			prUrl,
			pullRequests: [{ number: 42, url: prUrl, firstSeenAt: expect.any(String) }],
		});
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task: persisted });
	});

	it("keeps a previously detected PR identity when gh pr list returns empty", async () => {
		const project = makeProject();
		const task = makeTask({
			worktreePath: "/tmp/wt",
			branchName: "feat/login",
			prNumber: 42,
			prUrl: "https://github.com/test/repo/pull/42",
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(github.runGitHub).mockResolvedValue({ ok: true, stdout: "[]", stderr: "", code: 0 });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });
		vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(null);

		const result = await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });

		expect(result.prNumber).toBe(42);
		expect(result.prUrl).toBe(task.prUrl);
	});
});

// The completion dialog's data source: the number it renders "will be lost" from.
describe("handlers.getUnsavedWork", () => {
	beforeEach(() => vi.clearAllMocks());

	function setup() {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 3, behind: 0, baseUnreachable: false });
		// clearAllMocks keeps implementations, so pin the safe default per test.
		vi.mocked(git.isPreservedOutsideBranch).mockResolvedValue(false);
	}

	it("asks what is preserved anywhere, not what is on origin/<branch>", async () => {
		setup();
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);

		const result = await handlers.getUnsavedWork({ taskId: "task-1", projectId: "proj-1" });

		expect(git.getUnpreservedCount).toHaveBeenCalledWith("/tmp/wt", "dev3/t");
		expect(git.getUnpushedCount).not.toHaveBeenCalled();
		// 0 with commits ahead is the cross-branch push (issue #1545): the dialog
		// must stay silent, because nothing would be lost.
		expect(result).toEqual({ insertions: 0, deletions: 0, unpushed: 0, preservedOutsideBranch: false, ahead: 3, baseUnreachable: false });
	});
});

// ================================================================
// handlers.resolvePrUrl
// ================================================================

describe("handlers.resolvePrUrl", () => {
	beforeEach(() => vi.clearAllMocks());

	it("resolves a fork PR to <forkOwner>/<head> and fetches the fork", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.fetchFork).mockResolvedValue(true);
		vi.mocked(github.runGitHub).mockResolvedValue({
			ok: true,
			stdout: JSON.stringify({ number: 7, title: "Fork PR", headRefName: "fix/bug", isCrossRepository: true, headRepositoryOwner: { login: "contributor" } }),
			stderr: "",
			code: 0,
		});

		const result = await handlers.resolvePrUrl({ projectId: "proj-1", url: "https://github.com/test/repo/pull/7" });

		expect(result).toEqual({ ok: true, branch: "contributor/fix/bug", number: 7, title: "Fork PR", isFork: true, error: null });
		expect(git.fetchFork).toHaveBeenCalledWith(project.path, "contributor", "fix/bug");
		expect(git.fetchOrigin).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.getTaskDiff
// ================================================================

describe("handlers.getTaskDiff", () => {
	beforeEach(() => vi.clearAllMocks());

	it("fetches origin for branch diffs and returns git payload", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", baseBranch: "main" });
		const diffPayload = {
			mode: "branch" as const,
			compareRef: "origin/main",
			compareLabel: "origin/main",
			fallbackReason: null,
			recentCount: null,
			summary: { files: 1, insertions: 3, deletions: 1 },
			files: [],
			skippedFiles: [],
		};
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getTaskDiff).mockResolvedValue(diffPayload);

		const result = await handlers.getTaskDiff({
			taskId: "task-1",
			projectId: "proj-1",
			mode: "branch",
			compareRef: "origin/main",
			compareLabel: "origin/main",
		});

		expect(git.fetchCompareRef).toHaveBeenCalledWith(project.path, "main", undefined, { priority: true });
		expect(git.getTaskDiff).toHaveBeenCalledWith("/tmp/wt", "branch", {
			baseBranch: "main",
			compareRef: "origin/main",
			compareLabel: "origin/main",
		});
		expect(result).toBe(diffPayload);
	});
});

// ================================================================
// handlers.getPtyUrl
// ================================================================

describe("handlers.getPtyUrl", () => {
	beforeEach(() => vi.clearAllMocks());

	it("leaves a settling native session alone instead of probing and tearing it down", async () => {
		// The host has not written its record yet, so a liveness probe would report
		// "gone" and destroy a session that is still coming up.
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.isNativeSessionSettling).mockReturnValueOnce(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });

		expect(result).toEqual({ url: ptyWsUrl(9999, "task-1") });
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
		expect(pty.tmuxSessionExists).not.toHaveBeenCalled();
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("destroys stale session when tmux is gone and offers recovery", async () => {
		const project = makeProject();
		const sessionState = { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "a", configId: "c" }] };
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", sessionState });

		// hasSession: true (log), true (stale check), false (after destroy)
		vi.mocked(pty.hasSession).mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(pty.destroySessionAwaited).toHaveBeenCalledWith("task-1");
		expect(result).toEqual({ recoverable: true, sessionState });
	});

	it("never restores a hibernated task, and reports the frozen state instead", async () => {
		const project = makeProject();
		const sessionState = { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "a", configId: "c" }] };
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", hibernated: true, sessionState });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });

		expect(result).toEqual({ recoverable: true, sessionState, hibernated: true });
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("tries to restore PTY when session is missing and tmux alive", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
	});

	describe("once a dev3 chat is primary", () => {
		const chat = { id: "c1", configId: "dev3-never-ask", accountId: "a", accountLabel: "A" };
		const arrange = (overrides: Partial<Task>, tmuxAlive = false) => {
			const project = makeProject();
			vi.mocked(pty.hasSession).mockReturnValue(false);
			vi.mocked(pty.tmuxSessionExists).mockResolvedValue(tmuxAlive);
			vi.mocked(pty.getPtyPort).mockReturnValue(9999);
			vi.mocked(data.loadProjects).mockResolvedValue([project]);
			vi.mocked(data.getTask).mockResolvedValue(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", harnessChats: [chat], primaryChatId: "c1", ...overrides }));
		};
		beforeEach(() => setOwnHarnessEnabled(true));
		afterEach(() => setOwnHarnessEnabled(false));

		it.each([
			["with stored panes", { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "c" }] }],
		])("answers ended for a gone terminal %s, restoring and launching nothing", async (_label, sessionState) => {
			arrange({ sessionState });
			expect(await handlers.getPtyUrl({ taskId: "task-1" })).toEqual({ ended: true });
			expect(pty.createSession).not.toHaveBeenCalled();
		});
	});

	it("skips restore for completed task", async () => {
		const project = makeProject();
		const task = makeTask({ status: "completed", worktreePath: null });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("destroys dead session and relaunches with resume flag", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasDeadSession).mockReturnValue(true);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1", resume: true });

		expect(pty.destroySessionAwaited).toHaveBeenCalledWith("task-1");
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).toHaveBeenCalled();
	});

	it("does not destroy session when resume=true but session is alive", async () => {
		vi.mocked(pty.hasDeadSession).mockReturnValue(false);
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);

		const result = await handlers.getPtyUrl({ taskId: "task-1", resume: true });

		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(result).toEqual({ url: ptyWsUrl(9999, "task-1") });
	});
});

// ================================================================
// handlers.getTerminalPreview
// ================================================================

// ================================================================
// handlers.listDirectory
// ================================================================

// ================================================================
// handlers.quitApp
// ================================================================

// ================================================================
// handlers.requestQuit
// ================================================================

// ================================================================
// handlers.openNewWindow
// ================================================================

// ================================================================
// handlers.consumePendingQuitDialog
// ================================================================

// ================================================================
// handlers.resolveDeepLinkNav
// ================================================================

// ================================================================
// handlers.hideApp
// ================================================================

// ================================================================
// handlers.checkSystemRequirements
// ================================================================

describe("handlers.checkSystemRequirements", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isFile: () => true, mode: 0o755 } as any);
		vi.mocked(accessSync).mockImplementation(() => undefined);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as any);
	});

	it("prefers the vendored tmux@3.6 keg over the PATH tmux", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/opt/homebrew/bin/tmux") });
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/opt/homebrew/opt/tmux@3.6/bin/tmux");

		const results = await handlers.checkSystemRequirements();
		expect(results[1].installed).toBe(true);
		expect(results[1].resolvedPath).toBe("/opt/homebrew/opt/tmux@3.6/bin/tmux");
		expect(tmux.selectBinary).toHaveBeenCalledWith(
			"/opt/homebrew/opt/tmux@3.6/bin/tmux",
			expect.any(Array),
		);
	});

	it("lets the app start without Git only while no project depends on it", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: new Uint8Array() });
		vi.mocked(accessSync).mockImplementation((path) => { if (/\bgit(\.exe)?$/.test(String(path))) throw new Error("ENOENT"); });
		const git = async () => (await handlers.checkSystemRequirements()).find((result) => result.id === "git");
		const plain = { id: "p", gitWorkflow: false } as Project;

		vi.mocked(data.loadProjects).mockResolvedValue([plain]);
		expect(await git()).toMatchObject({ installed: false, optional: true });
		vi.mocked(data.loadProjects).mockResolvedValue([plain, { id: "g" } as Project]);
		expect(await git()).toMatchObject({ installed: false, optional: false });
		vi.mocked(data.loadProjects).mockRejectedValue(new Error("unreadable"));
		expect(await git()).toMatchObject({ optional: false });
	});
});

// ================================================================
// handlers.setCustomBinaryPath
// ================================================================

describe("handlers.setCustomBinaryPath", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(loadSettings).mockResolvedValue({
			updateChannel: "stable",
			customBinaryPaths: { git: "/known/good/git" },
		} as any);
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isFile: () => true, mode: 0o755 } as any);
		vi.mocked(accessSync).mockImplementation(() => undefined);
		vi.mocked(tmux.probeVersion).mockResolvedValue("tmux 3.6a");
	});

	it("rejects an executable that is not tmux without persisting it", async () => {
		vi.mocked(tmux.probeVersion).mockResolvedValue(undefined);

		const result = await handlers.setCustomBinaryPath({ requirementId: "tmux", path: "/usr/bin/true" });

		expect(result).toEqual({ ok: false });
		expect(saveSettings).not.toHaveBeenCalled();
	});
});

// ================================================================
// resolveTmuxBinaryAtStartup
// ================================================================

describe("resolveTmuxBinaryAtStartup", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isFile: () => true, mode: 0o755 } as any);
		vi.mocked(accessSync).mockImplementation(() => undefined);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as any);
	});

	it("ignores a saved home-directory path instead of recreating the shim to it", async () => {
		const homeDirectory = "/Users/tester";
		const keg = "/opt/homebrew/opt/tmux@3.6/bin/tmux";
		vi.mocked(loadSettings).mockResolvedValue({
			updateChannel: "stable",
			customBinaryPaths: { tmux: homeDirectory },
		} as any);
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		vi.mocked(existsSync).mockImplementation((path) => [homeDirectory, keg].includes(String(path)));
		vi.mocked(statSync).mockImplementation(((path: string) => ({
			isFile: () => String(path) === keg,
		})) as any);

		const { resolveTmuxBinaryAtStartup } = await import("../rpc-handlers/settings-config");
		const chosen = await resolveTmuxBinaryAtStartup();

		expect(chosen).toBe(keg);
		expect(tmux.selectBinary).toHaveBeenCalledWith(keg, expect.not.arrayContaining([homeDirectory]));
	});
});

// ================================================================
// handlers.checkForUpdate / downloadUpdate / applyUpdate / getAppVersion
// ================================================================

describe("handlers.applyUpdate", () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		(await import("../restart-gate")).restartGate.resetForTests();
	});

	it("waits for dev3 Agent work instead of restarting, then restarts once by itself when it ends", async () => {
		const { restartGate } = await import("../restart-gate");
		const push = vi.fn();
		setPushMessage(push);
		const turnA = restartGate.admit("harness:p1:t1")!;
		const turnB = restartGate.admit("harness:p2:t2")!;
		expect(await handlers.applyUpdate()).toEqual({ restarting: false, waiting: 2, commands: 0, drafts: 0 });
		// The countdown's own request joins it: still one restart.
		expect(await handlers.applyUpdate({ automatic: true })).toEqual({ restarting: false, waiting: 2, commands: 0, drafts: 0 });
		expect(updater.applyUpdate).not.toHaveBeenCalled();
		expect(await handlers.getRestartWait()).toMatchObject({ phase: "waiting", working: 2, source: "update" });
		turnA.release();
		expect(updater.applyUpdate).not.toHaveBeenCalled();
		turnB.release();
		await vi.waitFor(() => expect(updater.applyUpdate).toHaveBeenCalledOnce());
		expect(push).toHaveBeenCalledWith("restartWaitChanged", expect.objectContaining({ phase: "restarting" }));
	});

	it("cancels a waiting restart: the updater never runs", async () => {
		const { restartGate } = await import("../restart-gate");
		const turn = restartGate.admit("harness:p1:t1")!;
		await handlers.applyUpdate();
		expect(await handlers.cancelPendingRestart()).toEqual({ cancelled: true });
		turn.release();
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(updater.applyUpdate).not.toHaveBeenCalled();
		expect(await handlers.cancelPendingRestart()).toEqual({ cancelled: false });
	});
});

describe("handlers.moveAppToApplications", () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		(await import("../restart-gate")).restartGate.resetForTests();
		const { getLaunchLocationIssue } = await import("../launch-location");
		vi.mocked(getLaunchLocationIssue).mockResolvedValue({ kind: "dmg", bundlePath: "/Volumes/dev3/dev-3.0.app", destination: "/Applications/dev-3.0.app", volumePath: "/Volumes/dev3" } as never);
	});

	it("copies now but relaunches only after dev3 Agent work ends, once", async () => {
		vi.useFakeTimers();
		try {
			const { restartGate } = await import("../restart-gate");
			const { installBundleCopy, scheduleRelaunch } = await import("../launch-location");
			const turn = restartGate.admit("harness:p1:t1")!;
			expect(await handlers.moveAppToApplications()).toEqual({ ok: true, destination: "/Applications/dev-3.0.app", waiting: 1, drafts: 0 });
			expect(installBundleCopy).toHaveBeenCalledOnce();
			expect(scheduleRelaunch).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1_000);
			expect(Utils.quit).not.toHaveBeenCalled();
			turn.release();
			await vi.advanceTimersByTimeAsync(400);
			expect(scheduleRelaunch).toHaveBeenCalledOnce();
			expect(Utils.quit).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});
});

// ================================================================
// handlers.createLabel
// ================================================================

// ================================================================
// handlers.updateLabel
// ================================================================

// ================================================================
// handlers.deleteLabel
// ================================================================

describe("handlers.deleteLabel", () => {
	beforeEach(() => vi.clearAllMocks());

	it("removes label from project and strips from tasks", async () => {
		const project = makeProject({
			labels: [
				{ id: "l1", name: "Bug", color: "#ef4444" },
				{ id: "l2", name: "Feature", color: "#3b82f6" },
			],
		});
		const tasks = [
			makeTask({ id: "t1", labelIds: ["l1", "l2"] }),
			makeTask({ id: "t2", labelIds: ["l2"] }),
			makeTask({ id: "t3", labelIds: undefined }),
		];

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});
		vi.mocked(data.loadTasks).mockResolvedValue(tasks);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, taskId, mutator) => {
			const task = tasks.find((candidate) => candidate.id === taskId)!;
			const { updates, result } = await mutator(task);
			Object.assign(task, updates);
			return { task, result };
		});

		await handlers.deleteLabel({ projectId: "proj-1", labelId: "l1" });

		expect(data.updateProjectWith).toHaveBeenCalledTimes(1);
		expect(data.updateTaskWith).toHaveBeenCalledTimes(1);
		expect(tasks[0].labelIds).toEqual(["l2"]);
	});
});

// ================================================================
// handlers.setTaskLabels
// ================================================================

// ================================================================
// handlers.addTaskNote / updateTaskNote / deleteTaskNote
// ================================================================

describe("handlers.addTaskNote", () => {
	beforeEach(() => vi.clearAllMocks());

	it("appends to existing notes", async () => {
		const existingNote = { id: "n0", content: "Old", source: "user" as const, createdAt: "", updatedAt: "" };
		const project = makeProject();
		const task = makeTask({ notes: [existingNote] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.addTaskNote({ taskId: "task-1", projectId: "proj-1", content: "New" });
		expect(result.notes).toHaveLength(2);
		expect(result.notes?.[0].content).toBe("Old");
		expect(result.notes?.[1].content).toBe("New");
	});
});

describe("handlers.updateTaskNote", () => {
	beforeEach(() => vi.clearAllMocks());

	it("does not modify other notes", async () => {
		const note1 = { id: "n1", content: "Note 1", source: "user" as const, createdAt: "", updatedAt: "" };
		const note2 = { id: "n2", content: "Note 2", source: "ai" as const, createdAt: "", updatedAt: "" };
		const project = makeProject();
		const task = makeTask({ notes: [note1, note2] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.updateTaskNote({ taskId: "task-1", projectId: "proj-1", noteId: "n1", content: "Changed" });
		expect(result.notes?.[0].content).toBe("Changed");
		expect(result.notes?.[1].content).toBe("Note 2");
	});
});

describe("handlers.deleteTaskNote", () => {
	beforeEach(() => vi.clearAllMocks());

	it("removes the specified note", async () => {
		const note1 = { id: "n1", content: "Keep", source: "user" as const, createdAt: "", updatedAt: "" };
		const note2 = { id: "n2", content: "Delete", source: "ai" as const, createdAt: "", updatedAt: "" };
		const project = makeProject();
		const task = makeTask({ notes: [note1, note2] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.deleteTaskNote({ taskId: "task-1", projectId: "proj-1", noteId: "n2" });
		expect(result.notes).toHaveLength(1);
		expect(result.notes?.[0].id).toBe("n1");
	});
});

// ================================================================
// handlers.killTmuxSession
// ================================================================

describe("handlers.killTmuxSession", () => {
	beforeEach(() => vi.clearAllMocks());

	it("throws when session name doesn't start with dev3-", async () => {
		await expect(
			handlers.killTmuxSession({ sessionName: "other-session" }),
		).rejects.toThrow("Can only kill dev3-* sessions");
	});

	it("kills dev3- session successfully", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		await handlers.killTmuxSession({ sessionName: "dev3-abc12345" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "kill-session", "-t", "dev3-abc12345"],
			expect.any(Object),
		);
	});

	it("does not attempt to kill a nested dev session when killing a dev3-dev- session", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		// dev3-dev- sessions pass the dev3- prefix check but should not recurse
		await handlers.killTmuxSession({ sessionName: "dev3-dev-abc12345" });

		const killCalls = mockSpawn.mock.calls
			.map((c) => c[0] as string[])
			.filter((args) => args.includes("kill-session"));
		// Only the one explicit kill, no secondary kill for a "dev3-dev-dev3-dev-..." session
		expect(killCalls).toHaveLength(1);
		expect(killCalls[0]).toContain("dev3-dev-abc12345");
	});
});

// ================================================================
// handlers.mergeTask
// ================================================================

describe("handlers.mergeTask", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Implementations survive clearAllMocks, so a PR mocked by an earlier test in
		// this file would otherwise leak into every later one.
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });
	});

	it("refuses to merge a foreign-code task's branch", async () => {
		const project = makeProject();
		const task = makeTask({ branchName: "pr/1234", worktreePath: "/tmp/wt", foreignCode: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow(/not yours/);
	});

	/**
	 * Stopping at the local base branch is a half-landing: origin never hears about
	 * the squash and nothing says the local base is ahead. The push step must be
	 * last, so its exit code is the operation's verdict.
	 */
	it("pushes the base branch after the squash when there is a remote", async () => {
		const project = makeProject({ path: "/tmp/project-root" });
		const task = makeTask({ id: "task-1", title: "T", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		const intervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(0 as any);
		const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockReturnValue(0 as any);

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false } as any);
		vi.mocked(git.refExists).mockResolvedValue(true);
		vi.mocked(git.hasOriginRemote).mockResolvedValue(true);
		mockSpawn.mockReturnValue({ stdout: new Response("%42\n"), stderr: new Response(""), exited: Promise.resolve(0) });

		try {
			await handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" });

			const call = writeSpy.mock.calls.find(([p]) => String(p).endsWith("-git-merge.sh"));
			const script = String(call?.[1] ?? "");
			expect(script).toContain("'git' 'push' 'origin' 'main'");
			expect(script.indexOf("'git' 'commit'")).toBeLessThan(script.indexOf("'git' 'push'"));
		} finally {
			writeSpy.mockRestore();
			intervalSpy.mockRestore();
			timeoutSpy.mockRestore();
		}
	});

	/**
	 * The defect this route fixes: with a PR open, Merge squashed into the LOCAL base
	 * and pushed it — landing the work behind its own review and CI, and leaving a
	 * commit on the user's `main` that origin refused. An open PR means `gh pr merge`.
	 */
	it("merges the open pull request via gh instead of squashing locally", async () => {
		const project = makeProject({ path: "/tmp/project-root" });
		const task = makeTask({ id: "task-1", title: "T", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		const push = vi.fn();
		setPushMessage(push);

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 1475, url: "", title: null, author: null }, isGitHub: true });
		vi.mocked(github.resolveMergeMethod).mockResolvedValue("squash");
		vi.mocked(github.runGitHub).mockResolvedValue({ ok: true, stdout: "", stderr: "", code: 0 });

		try {
			await handlers.mergeTask({ taskId: "task-1", projectId: "proj-1", expectRoute: "pull-request" });

			expect(vi.mocked(github.runGitHub).mock.calls[0][2]).toEqual(["pr", "merge", "1475", "--squash"]);
			// No pane, no squash script, and no `git push origin main` anywhere.
			expect(writeSpy.mock.calls.find(([p]) => String(p).includes("git-merge"))).toBeUndefined();
			// The verdict still reaches the renderer the same way a pane's would, so the
			// status refresh and the "task done?" offer keep working.
			expect(push).toHaveBeenCalledWith("gitOpCompleted", {
				taskId: task.id, projectId: project.id, operation: "merge", ok: true,
			});
		} finally {
			writeSpy.mockRestore();
		}
	});

	// The renderer's button already told the user which of the two routes it would
	// take. Running the other one silently is the failure mode `expectRoute` exists
	// to prevent — a local squash-and-push behind a "merge the PR" confirmation.
	it("refuses a local-squash click once a PR has appeared", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 9, url: "", title: null, author: null }, isGitHub: true });

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1", expectRoute: "local-squash" }),
		).rejects.toThrow(/#9 is open/);
		expect(github.runGitHub).not.toHaveBeenCalled();
	});

	it("throws when branch is not rebased", async () => {
		const project = makeProject();
		const task = makeTask({ branchName: "dev3/t", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 2, baseUnreachable: false });

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Branch is not rebased");
	});

	it("writes a merge script that targets the task base branch", async () => {
		const project = makeProject({ path: "/tmp/project-root" });
		const task = makeTask({
			id: "task-1",
			title: "Merge task",
			baseBranch: "feature/abc",
			branchName: "dev3/t",
			worktreePath: "/tmp/wt",
		});
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		const intervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(0 as any);
		const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockReturnValue(0 as any);

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false } as any);
		// The branch choice moved out of the script into TypeScript (Seq 1547), so
		// the local base branch existing is now a mocked git read, not an `elif`.
		vi.mocked(git.refExists).mockResolvedValue(true);
		mockSpawn.mockReturnValue({
			stdout: new Response("%42\n"),
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		try {
			await handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" });

			const mergeScriptCall = writeSpy.mock.calls.find(([path]) => String(path).endsWith("-git-merge.sh"));
			const script = String(mergeScriptCall?.[1] ?? "");
			const checkoutIndex = script.indexOf("'git' 'checkout' 'feature/abc'");
			const mergeIndex = script.indexOf("'git' 'merge' '--squash' 'dev3/t'");

			expect(checkoutIndex).toBeGreaterThanOrEqual(0);
			expect(mergeIndex).toBeGreaterThanOrEqual(0);
			expect(checkoutIndex).toBeLessThan(mergeIndex);
			// The subject travels as a file: a title with a quote must not become
			// shell syntax in either dialect.
			const messageCall = writeSpy.mock.calls.find(([path]) => String(path).endsWith("-git-merge-message.txt"));
			expect(String(messageCall?.[1] ?? "")).toBe("Merge task\n");
			expect(script).toContain("'git' 'commit' '-F'");
		} finally {
			timeoutSpy.mockRestore();
			intervalSpy.mockRestore();
			writeSpy.mockRestore();
		}
	});
});

// ================================================================
// handlers.rebaseTask
// ================================================================

// ================================================================
// handlers.rebaseTaskViaAgent — conflict handoff to the terminal agent
// ================================================================

describe("handlers.rebaseTaskViaAgent", () => {
	useAutoClock();
	/**
	 * The guarded sends this handoff performed. One stage is ONE `if-shell` command
	 * list, so counting these counts stages that actually reached the server.
	 */
	function guardedSends() {
		return mockSpawn.mock.calls
			.map((c) => c[0] as string[])
			.filter((args) => args.includes("if-shell"));
	}

	/**
	 * The literal text one guarded send put into the pane. Text rides a tmux paste buffer,
	 * so reading it back means resolving each `paste-buffer -b <name>` against the
	 * `set-buffer` that loaded it.
	 */
	function typedText(args: string[] | undefined): string {
		const loaded = new Map(
			mockSpawn.mock.calls
				.map((c) => c[0] as string[])
				.filter((argv) => argv[3] === "set-buffer")
				.map((argv) => [argv[5] as string, argv[7] as string] as const),
		);
		return [...(args?.join(" ") ?? "").matchAll(/paste-buffer -d -p -r -b (\S+)/g)]
			.map((match) => loaded.get(match[1] as string) ?? "")
			.join("");
	}

	/**
	 * A tmux server whose live panes are `panes`, all in the task's own session, with
	 * `active` focused. Pane RESOLUTION and the seam's SIGHTING are both `list-panes`
	 * and are told apart by the sighting's generation-token field.
	 */
	function tmuxWithLivePanes(panes: string[] = ["%3"], active = panes[0]): void {
		mockSpawn.mockImplementation((args: string[]) => {
			const argv = args.join(" ");
			const sighting = argv.includes("@dev3_server_token");
			return {
				stdout: args.includes("display-message")
					? `${active}\n`
					: args.includes("list-panes")
						? panes.map((p) => (sighting ? `${p}\t0\tsrv-token-1\tdev3-task-1` : p)).join("\n") + "\n"
						: args.includes("if-shell")
							? "dev3-pane-input-sent\n"
							: "",
				stderr: "",
				exited: Promise.resolve(0),
			};
		});
	}

	beforeEach(() => vi.clearAllMocks());

	it("types the rebase prompt into the pinned pane, then submits it", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		const result = await handlers.rebaseTaskViaAgent({ taskId: "task-1", projectId: project.id });
		expect(result).toEqual({ delivery: { status: "delivered" } });

		// Two stages: the text, then Enter — each its own guarded command list, both
		// aimed at the pane the sighting pinned.
		const sends = guardedSends();
		expect(sends).toHaveLength(2);
		expect(typedText(sends[0])).toContain("git rebase");
		expect(sends[1]?.join(" ")).toContain("send-keys -t %3 Enter");
		// The guard carries the whole pinned incarnation, so a restarted server or a
		// pane that moved sessions cannot pass it.
		expect(sends[0]?.join(" ")).toContain("srv-token-1");
		expect(sends[0]?.join(" ")).toContain("dev3-task-1");
	});

	it("reports a proven no-pane as not-delivered, and sends nothing", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockSpawn.mockImplementation(() => ({
			stdout: "",
			stderr: "",
			exited: Promise.resolve(0),
		}));

		const result = await handlers.rebaseTaskViaAgent({ taskId: "task-1", projectId: project.id });
		expect(result.delivery.status).toBe("not-delivered");
		expect(guardedSends()).toHaveLength(0);
	});
});

// ================================================================
// handlers.commitTaskViaAgent — commit handoff to the terminal agent
// ================================================================

describe("handlers.commitTaskViaAgent", () => {
	useAutoClock();
	/**
	 * The guarded sends this handoff performed. One stage is ONE `if-shell` command
	 * list, so counting these counts stages that actually reached the server.
	 */
	function guardedSends() {
		return mockSpawn.mock.calls
			.map((c) => c[0] as string[])
			.filter((args) => args.includes("if-shell"));
	}

	/**
	 * The literal text one guarded send put into the pane. Text rides a tmux paste buffer,
	 * so reading it back means resolving each `paste-buffer -b <name>` against the
	 * `set-buffer` that loaded it.
	 */
	function typedText(args: string[] | undefined): string {
		const loaded = new Map(
			mockSpawn.mock.calls
				.map((c) => c[0] as string[])
				.filter((argv) => argv[3] === "set-buffer")
				.map((argv) => [argv[5] as string, argv[7] as string] as const),
		);
		return [...(args?.join(" ") ?? "").matchAll(/paste-buffer -d -p -r -b (\S+)/g)]
			.map((match) => loaded.get(match[1] as string) ?? "")
			.join("");
	}

	/**
	 * A tmux server whose live panes are `panes`, all in the task's own session, with
	 * `active` focused. Pane RESOLUTION and the seam's SIGHTING are both `list-panes`
	 * and are told apart by the sighting's generation-token field.
	 */
	function tmuxWithLivePanes(panes: string[] = ["%3"], active = panes[0]): void {
		mockSpawn.mockImplementation((args: string[]) => {
			const argv = args.join(" ");
			const sighting = argv.includes("@dev3_server_token");
			return {
				stdout: args.includes("display-message")
					? `${active}\n`
					: args.includes("list-panes")
						? panes.map((p) => (sighting ? `${p}\t0\tsrv-token-1\tdev3-task-1` : p)).join("\n") + "\n"
						: args.includes("if-shell")
							? "dev3-pane-input-sent\n"
							: "",
				stderr: "",
				exited: Promise.resolve(0),
			};
		});
	}

	beforeEach(() => vi.clearAllMocks());

	it("never asks the agent to push", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.commitTaskViaAgent({ taskId: "task-1", projectId: project.id });
		expect(typedText(guardedSends()[0])).toContain("Do not push");
	});
});

// ================================================================
// handlers.pushTask
// ================================================================

describe("handlers.pushTask", () => {
	beforeEach(() => vi.clearAllMocks());

	/** A foreign-code task is looking at commits the user did not write. */
	it("refuses to push a foreign-code task's branch", async () => {
		const project = makeProject();
		const task = makeTask({ branchName: "pr/1234", worktreePath: "/tmp/wt", foreignCode: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.pushTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow(/not yours/);
	});

	/**
	 * The rebase-then-push case. A plain push is refused as non-fast-forward, so the
	 * handler must escalate on its own — the renderer cannot ask for a force.
	 */
	it("leases a force push when the branch diverged from origin", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		const intervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(0 as any);
		const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockReturnValue(0 as any);

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.hasOriginRemote).mockResolvedValue(true);
		vi.mocked(git.getBehindOriginCount).mockResolvedValue(3);
		vi.mocked(git.resolveRef).mockResolvedValue("abc123abc123abc123abc123abc123abc123abcd");
		mockSpawn.mockReturnValue({ stdout: new Response("%42\n"), stderr: new Response(""), exited: Promise.resolve(0) });

		try {
			await handlers.pushTask({ taskId: "task-1", projectId: "proj-1" });

			const call = writeSpy.mock.calls.find(([p]) => String(p).endsWith("-git-push.sh"));
			const script = String(call?.[1] ?? "");
			expect(script).toContain("'--force-with-lease=dev3/t:abc123abc123abc123abc123abc123abc123abcd'");
			// A fresh fetch is what makes the lease sha meaningful.
			expect(git.fetchOrigin).toHaveBeenCalledWith(project.path, "dev3/t");
		} finally {
			writeSpy.mockRestore();
			intervalSpy.mockRestore();
			timeoutSpy.mockRestore();
		}
	});
});

// ================================================================
// handlers.runDevServer
// ================================================================

describe("tmuxKillPane", () => {
	beforeEach(() => vi.clearAllMocks());

	function killPaneCall() {
		return mockSpawn.mock.calls.map((c) => c[0] as string[]).find((a) => a.includes("kill-pane"));
	}

	it("refuses to kill the last pane without force", async () => {
		mockSpawn.mockReturnValueOnce({ stdout: "%1\n", stderr: new Response(""), exited: Promise.resolve(0) }); // count → 1

		const res = await tmuxKillPane({ taskId: "task-1", paneId: "%1" });

		expect(res).toEqual({ killed: false });
		expect(killPaneCall()).toBeUndefined();
	});

	it("rejects a malformed pane id without spawning tmux", async () => {
		const res = await tmuxKillPane({ taskId: "task-1", paneId: "; rm -rf /" });

		expect(res).toEqual({ killed: false });
		expect(mockSpawn).not.toHaveBeenCalled();
	});
});

describe("handlers.runDevServer", () => {
	beforeEach(() => vi.clearAllMocks());

	it("starts new-session -d when no dev server running", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// Use plain strings — new Response(new Response(...)) loses body in Bun test env
		// and would leave a stale entry in devViewerPaneIds affecting subsequent tests
		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		// has-session check
		expect(calls.some((a) => a.includes("has-session") && a.includes("dev3-dev-abcd1234"))).toBe(true);
		// new-session -d for dev server
		expect(calls.some((a) => a.includes("new-session") && a.includes("-d") && a.includes("dev3-dev-abcd1234"))).toBe(true);
		// viewer pane split-window
		expect(calls.some((a) => a.includes("split-window") && a.some((s) => s.includes("attach-session")))).toBe(true);
	});

	it("kills existing dev session before starting a new one", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		mockSpawn
			.mockReturnValueOnce({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) }) // has-session → running
			.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) }); // rest succeed

		await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(calls.some((a) => a.includes("kill-session") && a.includes("dev3-dev-abcd1234"))).toBe(true);
		expect(calls.some((a) => a.includes("new-session") && a.includes("-d"))).toBe(true);
	});

	it("kills viewer pane (from map) before dev session on restart to prevent trap race", async () => {
		// First runDevServer: records viewer pane ID "%42" in the map
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// Use plain string for split-window stdout — new Response(new Response(...)) loses body in Bun test env.
		// Routed by argv: positional sequencing breaks now that async port/process
		// scans interleave extra spawn calls.
		mockSpawn.mockImplementation((args: string[]) => {
			const proc = (stdout: string, code = 0) => ({ stdout, stderr: new Response(""), exited: Promise.resolve(code) });
			if (args.includes("has-session")) return proc("", 1); // not running
			if (args.includes("split-window")) return proc("%42\n"); // viewer pane ID
			return proc("");
		});

		await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		vi.clearAllMocks();

		// Second call (restart): has-session=running → kill-pane %42, then kill-session, then new-session
		const portScanner = await import("../port-scanner");
		portScanner.clearProcessInfoCache();
		// Every command succeeds (has-session exit 0 → running); async process
		// scans in killDevServerSession get empty output and find nothing.
		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		const killPaneIdx = calls.findIndex((a) => a.includes("kill-pane") && a.includes("%42"));
		const killSessionIdx = calls.findIndex((a) => a.includes("kill-session") && a.includes("dev3-dev-abcd1234"));
		expect(killPaneIdx).toBeGreaterThanOrEqual(0);
		expect(killSessionIdx).toBeGreaterThanOrEqual(0);
		expect(killPaneIdx).toBeLessThan(killSessionIdx);
	});
});

// ================================================================
// handlers.getDevServerStatus
// ================================================================

// ================================================================
// handlers.checkDevServer
// ================================================================

// ================================================================
// handlers.stopDevServer
// ================================================================

describe("handlers.stopDevServer", () => {
	beforeEach(() => vi.clearAllMocks());

	it("kills dev server session and disables pane-border-status", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// Routed by argv rather than by call order: a task now asks tmux which of
		// its dev servers are live, so a fixed sequence of canned replies drifts.
		mockSpawn.mockImplementation((argv: string[]) => ({
			// A real Response: the session listing reads stdout, unlike the calls
			// that only look at the exit code.
			stdout: new Response(""),
			stderr: new Response(""),
			// "no such session" after the stop, so the status reads as stopped.
			exited: Promise.resolve(argv.includes("has-session") ? 1 : 0),
		}));

		const result = await handlers.stopDevServer({ taskId: task.id, projectId: "proj-1" });

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(calls.some((a) => a.includes("kill-session") && a.includes("dev3-dev-abcd1234"))).toBe(true);
		expect(calls.some((a) => a.includes("set-option") && a.includes("pane-border-status") && a.includes("off"))).toBe(true);
		expect(result.running).toBe(false);
	});

	it("reaps the dev server's orphaned child process tree, not just the tmux session", async () => {
		// Regression: the Stop button used to only `tmux kill-session`, which SIGHUPs
		// the pane's foreground shell but leaves deep children (vite / electrobun +
		// the launched .app) running. We must SIGTERM/SIGKILL the whole descendant
		// tree captured from the dev session before teardown.
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// dev session pane pid = 1111, with children 2222 and 3333 (no grandchildren).
		// Descendants are collected from a single `ps` snapshot, not `pgrep -P`
		// (which returns nothing from the packaged .app — decision 095).
		// has-session reports "not running" so buildDevServerStatus short-circuits.
		const portScanner = await import("../port-scanner");
		portScanner.clearProcessInfoCache();
		mockSpawn.mockImplementation((args: string[]) => {
			const proc = (stdout: string, code = 0) => ({ stdout, stderr: new Response(""), exited: Promise.resolve(code) });
			if (args.includes("has-session")) return proc("", 1);
			if (args.includes("list-panes") && args.includes("dev3-dev-abcd1234")) return proc("1111\n");
			if (args[0] === "ps") return proc("1111 1 0 0.0\n2222 1111 0 0.0\n3333 1111 0 0.0\n");
			return proc("");
		});

		const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
		vi.useFakeTimers();
		// Capture calls before mockRestore() — restoring a spy also clears its
		// recorded calls, so snapshot them while the spy is still live.
		let killCalls: [number | NodeJS.Signals, ...unknown[]][] = [];
		try {
			const pending = handlers.stopDevServer({ taskId: task.id, projectId: "proj-1" });
			// The kill spy never throws, so liveness probes (signal 0) report every
			// pid as alive forever — teardown must exhaust the full verified path:
			// SIGTERM grace poll (1.5s) + SIGKILL wait poll (2s). Drive past both.
			await vi.advanceTimersByTimeAsync(4000);
			await pending;
			killCalls = [...killSpy.mock.calls] as typeof killCalls;
		} finally {
			vi.useRealTimers();
			killSpy.mockRestore();
		}

		const killedPids = killCalls.map((c) => c[0]);
		// Both children (and the pane shell) must have been signalled.
		expect(killedPids).toContain(1111);
		expect(killedPids).toContain(2222);
		expect(killedPids).toContain(3333);
		// And escalated to SIGKILL for survivors.
		expect(killCalls.some((c) => c[0] === 2222 && c[1] === "SIGKILL")).toBe(true);
	});
});

// ================================================================
// handlers.listTmuxSessions (dev server filtering)
// ================================================================

// ================================================================
// handlers.setResourceMonitorBoost
// ================================================================

// ================================================================
// tmuxAction
// ================================================================

describe("tmuxAction", () => {
	beforeEach(() => vi.clearAllMocks());

	it("killPane refuses to kill the last remaining pane in the session", async () => {
		// list-panes returns a single pane → killPane must NOT call kill-pane
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("list-panes")) {
				return {
					stderr: new Response("").body,
					stdout: new Response("%1\n").body,
					exited: Promise.resolve(0),
				};
			}
			return {
				stderr: new Response("").body,
				stdout: new Response("").body,
				exited: Promise.resolve(0),
			};
		});

		await tmuxAction({ taskId: "abcd1234-full-id", action: "killPane" });

		const spawnCalls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(spawnCalls.some((a) => a.includes("kill-pane"))).toBe(false);
	});
});

// ================================================================
// tmuxPaneCount
// ================================================================

// ================================================================
// handlers.tmuxPanesInMode
// ================================================================

describe("handlers.tmuxPanesInMode", () => {
	beforeEach(() => vi.clearAllMocks());

	// clearAllMocks keeps implementations, so a per-test override of the session
	// naming would leak into every later suite. Put the defaults back.
	afterEach(() => {
		vi.mocked(pty.getSessionTmuxName).mockImplementation((key: string) => `dev3-${key.slice(0, 8)}`);
		vi.mocked(pty.isProjectSessionKey).mockReturnValue(false);
	});

	function routeListPanes(out: string, exit = 0, opts?: { devSession?: string; ownMissing?: boolean }) {
		mockSpawn.mockImplementation((args: string[]) => {
			const sub = args[3];
			const target = args[args.indexOf("-t") + 1] ?? "";
			const isDevSession = target.startsWith("dev3-dev-");
			if (sub === "has-session") {
				const exists = isDevSession ? opts?.devSession !== undefined : !opts?.ownMissing;
				return {
					stderr: new Response("").body,
					stdout: new Response("").body,
					exited: Promise.resolve(exists ? 0 : 1),
				};
			}
			const body = sub !== "list-panes" ? "" : (isDevSession ? (opts?.devSession ?? "") : out);
			return {
				stderr: new Response("").body,
				stdout: new Response(body).body,
				exited: Promise.resolve(sub === "list-panes" ? exit : 0),
			};
		});
	}

	// The quick shell's key is `project-<id>`, whose session is `dev3-pt-<id>`.
	// Resolving it as a task name reported "no session" for every quick shell,
	// which made the scroll-to-latest button vanish one poll tick after appearing.
	it("resolves a quick-shell key to its own dev3-pt session and probes no dev-server", async () => {
		vi.mocked(pty.getSessionTmuxName).mockReturnValue("dev3-pt-abcd1234");
		vi.mocked(pty.isProjectSessionKey).mockReturnValue(true);
		routeListPanes("%7\t1\n");

		await expect(handlers.tmuxPanesInMode({ taskId: "project-abcd1234-full" })).resolves.toEqual({ inMode: true });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "list-panes", "-s", "-t", "dev3-pt-abcd1234", "-F", "#{pane_id}\t#{pane_in_mode}"],
			expect.any(Object),
		);
		expect(mockSpawn).not.toHaveBeenCalledWith(
			expect.arrayContaining(["dev3-dev-abcd1234"]),
			expect.any(Object),
		);
	});
});

// ================================================================
// handlers.exitCopyModeAllPanes
// ================================================================

describe("handlers.exitCopyModeAllPanes", () => {
	beforeEach(() => vi.clearAllMocks());

	// Spawn router: matches by tmux subcommand so individual tests can declare
	// what each tmux command should return without ordering fragility.
	function setupSpawnRouter(routes: {
		hasSession?: number; // exit code for the dev-server session probe
		ownMissing?: boolean; // the terminal's own session does not exist
		listTaskPanes?: { exit: number; out: string };
		listDevPanes?: { exit: number; out: string };
	}) {
		mockSpawn.mockImplementation((args: string[]) => {
			const sub = args[3]; // ["tmux", "-L", "dev3", <subcommand>, ...]
			const sessionArg = args[args.indexOf("-t") + 1] ?? "";

			if (sub === "has-session") {
				// Both sessions are probed the same way now, so answer per target.
				const exit = sessionArg.startsWith("dev3-dev-")
					? (routes.hasSession ?? 1)
					: (routes.ownMissing ? 1 : 0);
				return {
					stderr: new Response("").body,
					stdout: new Response("").body,
					exited: Promise.resolve(exit),
				};
			}
			if (sub === "list-panes") {
				const route = sessionArg.startsWith("dev3-dev-") ? routes.listDevPanes : routes.listTaskPanes;
				return {
					stderr: new Response("").body,
					stdout: new Response(route?.out ?? "").body,
					exited: Promise.resolve(route?.exit ?? 0),
				};
			}
			// send-keys etc. — always succeed
			return {
				stderr: new Response("").body,
				stdout: new Response("").body,
				exited: Promise.resolve(0),
			};
		});
	}

	it("sends -X cancel only to panes currently in copy-mode", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		setupSpawnRouter({
			hasSession: 1, // dev-server not running
			listTaskPanes: { exit: 0, out: "%0\t1\temacs\n%1\t0\temacs\n%2\t1\temacs\n" },
		});

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id" });

		expect(result).toEqual({ panesExited: 2, panesKept: 0 });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "list-panes", "-s", "-t", "dev3-abcd1234", "-F", "#{pane_id}\t#{pane_in_mode}\t#{mode-keys}"],
			expect.any(Object),
		);
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "send-keys", "-t", "%0", "-X", "cancel"],
			expect.any(Object),
		);
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "send-keys", "-t", "%2", "-X", "cancel"],
			expect.any(Object),
		);
		// %1 was not in copy-mode → no cancel sent for it
		expect(mockSpawn).not.toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "send-keys", "-t", "%1", "-X", "cancel"],
			expect.any(Object),
		);
	});

	it("keeps copy-mode-vi panes in history for a typed key, where it is a command", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		setupSpawnRouter({
			hasSession: 1,
			listTaskPanes: { exit: 0, out: "%0\t1\tvi\n%1\t1\temacs\n" },
		});

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id", typedKey: true });

		expect(result).toEqual({ panesExited: 1, panesKept: 1 });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "send-keys", "-t", "%1", "-X", "cancel"],
			expect.any(Object),
		);
		expect(mockSpawn).not.toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "send-keys", "-t", "%0", "-X", "cancel"],
			expect.any(Object),
		);
	});
});

// ================================================================
// handlers.getProjectPtyUrl / destroyProjectTerminal
// ================================================================

describe("handlers.getProjectPtyUrl", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates a project PTY session and returns ws URL", async () => {
		const project = makeProject({
			path: "/tmp/test-project",
			env: { API_URLS: "https://api.example.com,http://api.example.com" },
		});
		(data.getProject as any).mockResolvedValue(project);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.hasDeadSession).mockReturnValue(false);
		vi.mocked(existsSync).mockReturnValue(true);
		routeProjectTerminalTmux({ hasSessionExits: [1] });

		const attach = await handlers.getProjectPtyUrl({ projectId: project.id });

		expect(repoConfig.resolveProjectEnv).toHaveBeenCalledWith(project, project.path);
		expect(pty.createSession).toHaveBeenCalledWith(
			`project-${project.id}`,
			project.id,
			"/tmp/test-project",
			// The resolved shell, not a pinned path: this suite mocks node:fs, so
			// the resolver finds no candidate installed and last-resorts to /bin/sh.
			getUserShell(),
			expect.objectContaining({
				API_URLS: "https://api.example.com,http://api.example.com",
				DEV3_PROJECT_PATH: "/tmp/test-project",
				DEV3_PROJECT_NAME: project.name,
				DEV3_TASK_ID: ENV_UNSET,
				DEV3_TASK_SEQ: ENV_UNSET,
			}),
			"dev3",
			"project",
		);
		expect(attach).toEqual({ url: ptyWsUrl(9999, `project-${project.id}`), created: true });
	});

	it("destroys dead session before creating a new one", async () => {
		const project = makeProject({ path: "/tmp/proj" });
		(data.getProject as any).mockResolvedValue(project);
		vi.mocked(pty.hasDeadSession).mockReturnValue(true);
		// hasSession is called twice: once in the log, once for the guard
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(existsSync).mockReturnValue(true);

		await handlers.getProjectPtyUrl({ projectId: project.id });

		expect(pty.destroySession).toHaveBeenCalledWith(`project-${project.id}`);
		expect(pty.createSession).toHaveBeenCalled();
	});
});

/** Answers `has-session` from a queue of exit codes, `list-panes` and `ps` with fixed output. */
function routeProjectTerminalTmux(opts: { hasSessionExits: number[]; listPanes?: { exit: number; out: string }; ps?: string }) {
	const exits = [...opts.hasSessionExits];
	mockSpawn.mockImplementation((args: string[]) => {
		const sub = args[3];
		let exit = 0;
		let out = "";
		if (args[0] === "ps") out = opts.ps ?? "";
		else if (sub === "has-session") exit = exits.length > 1 ? exits.shift()! : (exits[0] ?? 1);
		else if (sub === "list-panes") ({ exit, out } = opts.listPanes ?? { exit: 0, out: "" });
		return { stderr: new Response("").body, stdout: new Response(out).body, exited: Promise.resolve(exit) };
	});
}

function tmuxCallsFor(sub: string): string[][] {
	return mockSpawn.mock.calls.map((call) => call[0] as string[]).filter((args) => args[3] === sub);
}

describe("handlers.destroyProjectTerminal", () => {
	beforeEach(() => vi.clearAllMocks());

	it("resolves only after tmux stops listing the dev3-pt session", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [0, 0, 1] });
		await handlers.destroyProjectTerminal({ projectId: "abcdef12-3456" });
		const probes = tmuxCallsFor("has-session");
		expect(probes).toHaveLength(3);
		expect(probes[0]).toContain("=dev3-pt-abcdef12");
	});
});

describe("handlers.getProjectTerminalState", () => {
	beforeEach(() => vi.clearAllMocks());

	it("names each busy pane: a non-shell command, or a shell that gave up the foreground", async () => {
		routeProjectTerminalTmux({
			hasSessionExits: [0],
			listPanes: { exit: 0, out: "11\tzsh\n12\t-zsh\n13\tvim\n14\tbash\n" },
			ps: "11 11 11\n12 12 12\n14 14 99\n",
		});
		expect(await handlers.getProjectTerminalState({ projectId: "abcdef12-3456" })).toEqual({ running: true, busyCommands: ["vim", "bash"] });
		const listArgs = tmuxCallsFor("list-panes")[0];
		expect(listArgs).toContain("-s");
		expect(listArgs).toContain("=dev3-pt-abcdef12");
		const psCall = mockSpawn.mock.calls.map((call) => call[0] as string[]).find((args) => args[0] === "ps");
		expect(psCall).toEqual(["ps", "-o", "pid=,pgid=,tpgid=", "-p", "11,12,13,14"]);
	});
});

// ================================================================
// handlers.openQuickShell (replaces the removed home terminal)
// ================================================================

describe("createAutomationTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("records the automation as the task's origin", async () => {
		const { createAutomationTask } = await import("../rpc-handlers/task-lifecycle");
		const project = makeProject();
		const created = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(created);
		mockTaskWrites(created);

		await createAutomationTask(project, { id: "auto-1", name: "Nightly", prompt: "Run it" }, { agentId: null, configId: null });
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(
			expect.objectContaining({ automationId: "auto-1", origin: { kind: "automation" } }),
		);
	});
});

describe("createAutomationTask on dev3 Agent", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates the task on the settled account, effort and payer", async () => {
		const { createAutomationTask } = await import("../rpc-handlers/task-lifecycle");
		const project = makeProject();
		const created = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(created);
		mockTaskWrites(created);
		const payment = { accountId: "acc-1", kind: "subscription" as const, at: "2026-12-24T09:00:00.000Z" };

		await createAutomationTask(project, { id: "auto-1", name: "Nightly", prompt: "Run it" }, { agentId: "builtin-dev3", configId: "dev3-ask-changes", accountId: "acc-1", harnessThinkingLevel: "high", harnessPayment: payment });

		expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(expect.objectContaining({ agentId: "builtin-dev3", configId: "dev3-ask-changes", accountId: "acc-1", harnessThinkingLevel: "high", harnessPayment: payment }));
	});
});

describe("handlers.openQuickShell", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.getTask).mockReset();
		vi.mocked(data.updateTask).mockReset();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		mockSpawn.mockReturnValue({ exited: Promise.resolve(0) });
	});

	it("creates a fresh scratch op in the built-in board, launched in-progress", async () => {
		const project = makeProject({ id: "ops1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", builtin: true });
		const created = makeTask({ id: "qs1", projectId: "ops1", status: "todo", worktreePath: null, scratch: true });
		vi.mocked(data.ensureBuiltinOperationsBoard).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(created);
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(created);

		const result = await handlers.openQuickShell({});

		// Scratch op, no custom "Quick shell" identity, no home dir.
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			expect.stringMatching(/^Scratch — /),
			"todo",
			{ scratch: true },
		);
		expect(result.status).toBe("in-progress");
		expect(result.projectId).toBe("ops1");
		expect(git.createWorktree).not.toHaveBeenCalled();
	});
});

describe("handlers.removeProject with project terminal", () => {
	beforeEach(() => vi.clearAllMocks());

	it("destroys project terminal when removing a project", async () => {
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(data.removeProject).mockResolvedValue(undefined);
		await handlers.removeProject({ projectId: "proj-1" });
		expect(pty.destroySession).toHaveBeenCalledWith("project-proj-1");
		expect(data.removeProject).toHaveBeenCalledWith("proj-1");
	});
});

// ================================================================
// handlers.spawnAgentInTask
// ================================================================

describe("handlers.spawnAgentInTask", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
	});

	it("spawns agent with split-window -h in the tmux session", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		const updatedTask = { ...task, agentId: "builtin-claude", configId: "claude-default" };
		const push = vi.fn();
		setPushMessage(push);
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(data.updateTask as any).mockResolvedValue(updatedTask);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude --resume", extraEnv: { FOO: "bar" } });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default" });

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("builtin-claude", "claude-default", expect.objectContaining({ worktreePath: "/tmp/wt" }), expect.objectContaining({ sessionId: expect.any(String) }));
		expect(mockSpawn).toHaveBeenCalledWith(
			expect.arrayContaining(["tmux", "-L", "dev3", "split-window", "-h", "-c", "/tmp/wt", "-t", "dev3-abcd1234"]),
			expect.any(Object),
		);
		// split-window must carry -e DEV3_TASK_ID=... so the new column-agent
		// pane doesn't inherit a stale DEV3_TASK_ID from the tmux server's
		// global env (which is whichever task started the server first).
		const splitCall = mockSpawn.mock.calls.find(
			(c) => Array.isArray(c[0]) && c[0].includes("split-window") && c[0].includes("-h"),
		);
		expect(splitCall).toBeDefined();
		expect(splitCall![0]).toContain("DEV3_TASK_ID=abcd1234-full-id");
		expect(splitCall![0]).toContain("DEV3_WORKTREE_ROOT=/tmp/wt");
		const [[, script]] = privateScriptWrites();
		expect(script).toContain("export DEV3_ARTIFACT_TEMPLATE_DIR='/tmp/test-dev3/artifact-template-v1'");
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({
			agentId: "builtin-claude",
			configId: "claude-default",
			sessionState: { panes: [expect.objectContaining({ main: false })] },
		}));
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task: updatedTask });
	});

	it("refuses a dev3 task's takeover before touching tmux or the task", async () => {
		(data.getProject as any).mockResolvedValue(makeProject());
		(data.getTask as any).mockResolvedValue(makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", agentId: "builtin-dev3", status: "in-progress" }));
		await expect(handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", asMain: true }))
			.rejects.toThrow("stays this task's primary agent");
		expect(mockSpawn).not.toHaveBeenCalled();
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	describe("column placement", () => {
		const reply = (stdout: string, exitCode = 0) => ({ stderr: new Response(""), stdout: new TextEncoder().encode(stdout), exited: Promise.resolve(exitCode) });
		const paneEntry = (paneId: string) => ({ paneId, agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: "claude-default" });
		/** One `list-panes` line: window, active, pane index, pane id, zoomed, stored layout, current layout. */
		const rowText = (paneId: string, index: number, layout: string, stored = "") => ["@1", "1", index, paneId, index === 0 ? 1 : 0, 0, stored, "", layout].join("\t");
		const window200 = (...cells: string[]) => `0000,200x50,0,0${cells.length > 1 ? `{${cells.join(",")}}` : cells[0]}`;
		const mainHalf = (...ids: string[]) => planMainHalfLayout({ width: 200, height: 50, paneIds: ids })!.layout;

		/** `listings` are what successive `list-panes` calls answer; the last one repeats. */
		function arrangeSpawn(panes: string[], listings: string[][]) {
			const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: panes.map(paneEntry) } as never });
			(data.getProject as any).mockResolvedValue(makeProject());
			(data.getTask as any).mockResolvedValue(task);
			(data.updateTask as any).mockResolvedValue(task);
			(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
			let call = 0;
			mockSpawn.mockImplementation((args: string[]) => {
				if (args.includes("list-panes")) return reply(listings[Math.min(call++, listings.length - 1)].join("\n"));
				if (args.includes("split-window")) return reply("%7");
				return reply("");
			});
		}
		const tmuxCalls = (verb: string) => mockSpawn.mock.calls.map((c) => c[0] as string[]).filter((argv) => argv.includes(verb));
		const spawn = () => handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default" });

		it("splits the main agent pane to the right for the first extra agent, never the focused pane", async () => {
			arrangeSpawn(["%1"], [[rowText("%1", 0, window200("200x50,0,0,1"))], [rowText("%1", 0, mainHalf("%1", "%7")), rowText("%7", 1, mainHalf("%1", "%7"))]]);
			await spawn();

			const split = tmuxCalls("split-window");
			expect(split).toHaveLength(1);
			expect(split[0]).toEqual(expect.arrayContaining(["-h", "-t", "%1"]));
			// tmux's own half split is already the main-half layout: only the remembered layout is written.
			expect(tmuxCalls("select-layout")).toHaveLength(0);
			expect(tmuxCalls("set-option").some((argv) => argv.includes("@dev3_main_half_layout") && argv.includes(mainHalf("%1", "%7")))).toBe(true);
			expect(tmuxCalls("resize-pane")).toHaveLength(0);
		});
	});

	it("passes foreign provenance to an extra agy reviewer", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", foreignCode: true });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(data.updateTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "agy", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });
		await handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: "builtin-agy", configId: "c" });
		expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith("builtin-agy", "c", expect.anything(), expect.objectContaining({ foreignCode: true }));
	});

	it("ensures Claude trust before spawning any agent", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude --resume", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default" });

		// 3rd arg is the per-launch accountId (undefined here → registry default);
		// 4th is the launch env, which decides the Claude config dir the trust lands in.
		expect(agents.ensureClaudeTrust).toHaveBeenCalledWith("/tmp/wt", project.path, undefined, expect.any(Object));
	});

	it("does not take the role when it closes the terminal's main pane while a chat is primary", async () => {
		const takeover = await import("../handoff-takeover");
		const conversation = await import("../conversation-handoff");
		const spies = [
			vi.spyOn(conversation, "prepareTaskHandoff").mockResolvedValue({ path: "/tmp/handoff.md", chars: 1, source: "claude", sessionId: "s1" } as never),
			vi.spyOn(takeover, "sourceExitTarget").mockResolvedValue({ paneId: "%1" } as never),
			vi.spyOn(takeover, "closeHandoffSource").mockResolvedValue(null),
		];
		setOwnHarnessEnabled(true);
		const project = makeProject();
		const main = { paneId: "%1", main: true, agentCmd: "claude", sessionId: "s1", agentId: "builtin-claude", configId: "claude-default" };
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", primaryChatId: "c", sessionState: { panes: [main] } as never } as never);
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "codex", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: "%7\n", exited: Promise.resolve(0) });
		try {
			const result = await handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: "builtin-codex", configId: null, handoff: true, handoffFromPaneId: "%1", closeSource: true });

			expect(result).toMatchObject({ main: false });
			const write = (data.updateTask as any).mock.calls.find((c: any[]) => c[2]?.sessionState);
			expect(write[2]).not.toHaveProperty("primaryChatId");
		} finally {
			for (const spy of spies) spy.mockRestore();
			setOwnHarnessEnabled(false);
		}
	});

	it("refuses a handoff source or a close without a handoff, before any pane opens", async () => {
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(makeProject());
		(data.getTask as any).mockResolvedValue(task);

		await expect(handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: null, configId: null, closeSource: true }))
			.rejects.toThrow(/needs a handoff/);
		await expect(handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: null, configId: null, handoffFromPaneId: "%1" }))
			.rejects.toThrow(/needs a handoff/);
		expect(mockSpawn.mock.calls.some((c) => Array.isArray(c[0]) && c[0].includes("split-window"))).toBe(false);
	});
});

// ================================================================
// handlers.spawnAgentInTask on a NATIVE task (seq 1397)
//
// Same "+ Agent" entry point the Spawn Agent dialog calls, on a task whose
// terminal is native rather than tmux. It used to split `dev3-<id>` blindly,
// so on a native task there was no such session and the launch died.
// ================================================================

describe("handlers.spawnAgentInTask on a native task", () => {
	const TASK_ID = "abcd1234-full-id";

	beforeEach(() => {
		vi.clearAllMocks();
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
		mockNativePanes.focusNativeTaskPane.mockResolvedValue(null as any);
	});

	/** A live native pane set (the agent's own pane) backed by a real SplitTree. */
	function arrangeNativePaneSet(opts: { splitFails?: boolean } = {}) {
		let tree = createSplitTree();
		const state = () => ({
			taskId: TASK_ID,
			panes: listPaneIds(tree).map((paneId) => ({ paneId, sessionId: `${paneId}-s`, hostPid: 1, shellPid: 2, cols: 80, rows: 24, alive: true })),
			layout: serializeSplitTree(tree),
			activePaneId: tree.activePaneId,
		});
		mockNativePanes.nativeTaskPanesState.mockImplementation(async () => state() as any);
		mockNativePanes.splitNativeTaskPane.mockImplementation(async (_taskId: string, fromPaneId: string, orientation: SplitOrientation, launchOpts?: { background?: boolean }) => {
			if (opts.splitFails) throw new Error("host would not start");
			const paneId = `pane-${tree.nextPaneOrdinal}`;
			const previouslyActive = tree.activePaneId;
			tree = splitPane(tree, fromPaneId, orientation);
			if (launchOpts?.background) tree = { ...tree, activePaneId: previouslyActive };
			return { paneId, state: state() } as any;
		});
		return { paneIds: () => listPaneIds(tree), activePaneId: () => tree.activePaneId };
	}

	function arrangeNativeTask() {
		const project = makeProject();
		const task = makeTask({ id: TASK_ID, worktreePath: "/tmp/wt", terminalBackend: "native" } as any);
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(data.updateTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({
			command: "claude",
			extraEnv: {},
			agent: { id: "builtin-claude", baseCommand: "claude" },
			config: { id: "claude-default" },
		});
		return { project, task };
	}

	function spawn(focus?: boolean) {
		return handlers.spawnAgentInTask({ taskId: TASK_ID, projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", ...(focus ? { focus } : {}) });
	}

	it("opens one real native pane to the right and never calls tmux", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();

		await spawn();

		expect(mockNativePanes.splitNativeTaskPane).toHaveBeenCalledTimes(1);
		const [, anchor, orientation, launchOpts] = mockNativePanes.splitNativeTaskPane.mock.calls[0] as any[];
		expect([anchor, orientation]).toEqual(["pane-1", "horizontal"]);
		expect(launchOpts.launch.executable).toBe("/bin/bash");
		expect(launchOpts.launch.argv).toEqual([expect.stringContaining("spawn-")]);
		expect(launchOpts.cwd).toBe("/tmp/wt");
		expect(launchOpts.env).toMatchObject({ DEV3_TASK_ID: TASK_ID, DEV3_WORKTREE_ROOT: "/tmp/wt" });
		expect(set.paneIds()).toEqual(["pane-1", "pane-2"]);
		// Zero tmux process spawns — no split-window, and no probe of the default socket.
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	it("surfaces a failed native split as an actionable error and leaves no pane behind", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet({ splitFails: true });

		await expect(spawn()).rejects.toThrow("Failed to spawn agent: host would not start");

		expect(set.paneIds()).toEqual(["pane-1"]);
		expect(data.updateTask).not.toHaveBeenCalled();
		expect(mockSpawn).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.spawnBugHuntersInTask
// ================================================================

describe("handlers.spawnBugHuntersInTask", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	/**
	 * A fake tmux SERVER, not a fake seam: it answers the split, the pane sighting the
	 * guarded seam pins against, the guarded send itself, and kill-pane. Delivery runs
	 * through that seam now (`201-backend-neutral-pane-input`), so a test can name WHY a delivery failed —
	 * an unlisted pane, a guard that refused, a command that exited non-zero — instead
	 * of only seeing that the launch threw.
	 */
	const HUNTER_TOKEN = "srv-hunter-1";
	const HUNTER_SESSION = "dev3-abcd1234";

	interface GuardedSend {
		pane: string;
		/** The literal text this send puts into the pane, read back from its paste buffer. */
		text: string;
		/** The key names this send presses. */
		keys: string[];
		exitCode: number;
	}

	/** Text rides a paste buffer, so `buffers` is what turns a buffer name back into it. */
	function parseGuardedCommands(commandList: string, buffers: Map<string, string>): { text: string; keys: string[] } {
		let text = "";
		const keys: string[] = [];
		for (const command of commandList.split(" ; ")) {
			const parts = command.split(" ");
			if (parts[0] === "paste-buffer") {
				text += buffers.get(parts[parts.indexOf("-b") + 1] ?? "") ?? "";
				continue;
			}
			if (parts[0] === "send-keys") keys.push(...parts.slice(3));
		}
		return { text, keys };
	}

	function makeSplitMock(
		paneIds: string[],
		opts: {
			/** Panes the server will not list when the seam pins them. */
			unlistedPanes?: string[];
			/** Panes whose guard refuses, so nothing is sent. */
			guardRefuses?: string[];
			/** Panes whose guarded send exits non-zero — fate unknown. */
			sendFails?: string[];
			/** kill-pane fails, the way a pane that will not go looks. */
			killFails?: boolean;
			/** The server cannot answer at all — measured live as `no server running`. */
			listPanesFails?: boolean;
			/** What `list-panes` answers when the main-half layout reads the main window. */
			mainWindowRows?: string[];
		} = {},
	) {
		let i = 0;
		const splitTargets: string[] = [];
		const enc = new TextEncoder();
		const opened: string[] = [];
		const killed: string[] = [];
		const sends: GuardedSend[] = [];
		const buffers = new Map<string, string>();
		const reply = (stdout: string, exitCode = 0) => ({
			stderr: enc.encode(""),
			stdout: enc.encode(stdout),
			exited: Promise.resolve(exitCode),
		});
		mockSpawn.mockImplementation((args: string[]) => {
			if (args[3] === "set-buffer") {
				buffers.set(args[5] as string, args[7] as string);
				return reply("");
			}
			if (args.includes("split-window")) {
				const pane = paneIds[i++] ?? `%99`;
				opened.push(pane);
				splitTargets.push(args[args.indexOf("-t") + 1]);
				return reply(pane);
			}
			if (args.includes("list-panes") && args.some((arg) => arg.includes("@dev3_main_half_layout"))) return reply((opts.mainWindowRows ?? []).join("\n"));
			// The pane sighting: pane id, dead flag, server token, session name.
			if (args.includes("list-panes") && args.some((arg) => arg.includes("@dev3_server_token"))) {
				if (opts.listPanesFails) return reply("", 1);
				const rows = opened
					.filter((pane) => !killed.includes(pane) && !(opts.unlistedPanes ?? []).includes(pane))
					.map((pane) => `${pane}\t0\t${HUNTER_TOKEN}\t${HUNTER_SESSION}`);
				return reply(rows.join("\n"));
			}
			const guardIndex = args.indexOf("if-shell");
			if (guardIndex >= 0) {
				const pane = args[guardIndex + 2];
				const exitCode = (opts.sendFails ?? []).includes(pane) ? 1 : 0;
				sends.push({ pane, ...parseGuardedCommands(args[guardIndex + 5] ?? "", buffers), exitCode });
				if (exitCode !== 0) return reply("", exitCode);
				// No marker on stdout is how tmux reports "the guard was false".
				return reply((opts.guardRefuses ?? []).includes(pane) ? "" : "dev3-pane-input-sent\n");
			}
			if (args.includes("kill-pane")) {
				const pane = args[args.indexOf("-t") + 1];
				if (opts.killFails) return reply("no such pane", 1);
				killed.push(pane);
				return reply("");
			}
			return reply("");
		});
		return {
			sends,
			sendsTo: (pane: string) => sends.filter((send) => send.pane === pane),
			killed: () => killed,
			splitTargets: () => splitTargets,
		};
	}

	/**
	 * Launch and let the boot delay plus every pane's inter-stage delay elapse. The
	 * prompt is awaited on tmux now, so the launch cannot settle before its timers do.
	 */
	function runLaunch<T>(started: Promise<T>, panes: number): Promise<T> {
		const settled = started.catch(() => undefined);
		return vi
			.advanceTimersByTimeAsync(5000)
			.then(async () => {
				for (let pane = 0; pane < panes; pane++) await vi.advanceTimersByTimeAsync(800);
			})
			.then(() => settled)
			.then(() => started);
	}

	it("launches a hunter on a foreign-code task with foreignCode set", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", foreignCode: true });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		makeSplitMock(["%10"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 1 }),
			1,
		);

		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.foreignCode)).toEqual([true]);
	});

	it("creates N panes: first horizontal 50% off the session, rest vertical off the previous right pane", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		const server = makeSplitMock(["%10", "%11", "%12"]);

		const result = await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 3 }),
			3,
		);

		expect(result).toEqual({ spawned: 3 });

		const splitCalls = mockSpawn.mock.calls
			.map((c) => c[0] as string[])
			.filter((args) => args.includes("split-window"));
		expect(splitCalls).toHaveLength(3);

		// Each hunter is a user-requested pane: the split is followed by selecting it.
		const hunterSelects = mockSpawn.mock.calls
			.map((c) => c[0] as string[])
			.filter((args) => args.includes("select-pane") && !args.includes("-T"))
			.map((args) => args[args.indexOf("-t") + 1]);
		expect(hunterSelects).toEqual(["%10", "%11", "%12"]);

		// First split: -h -l 50% targeting the session
		expect(splitCalls[0]).toEqual(expect.arrayContaining(["split-window", "-h", "-l", "50%", "-t", "dev3-abcd1234"]));
		// Second split: -v -l 67% (so new pane = 67% of target, target shrinks to 33%)
		expect(splitCalls[1]).toEqual(expect.arrayContaining(["split-window", "-v", "-l", "67%", "-t", "%10"]));
		// Third split: -v -l 50% on the previous new pane (gives ~33/33/33 in right column)
		expect(splitCalls[2]).toEqual(expect.arrayContaining(["split-window", "-v", "-l", "50%", "-t", "%11"]));

		// We must NOT call select-layout — it operates on the whole window and would
		// collapse the main left pane to 1/N of the window height.
		const layoutCalls = mockSpawn.mock.calls.map((c) => c[0] as string[]).filter((args) => args.includes("select-layout"));
		expect(layoutCalls).toHaveLength(0);
		const writtenScripts = privateScriptWrites().map(([, script]) => script);
		expect(writtenScripts).toHaveLength(3);
		for (const script of writtenScripts) {
			expect(script).toContain("export DEV3_ARTIFACT_TEMPLATE_DIR='/tmp/test-dev3/artifact-template-v1'");
		}

		// After the boot delay each hunter gets the /dev3-bug-hunter prompt. The prompt
		// MUST lock the hunter to changes in this branch only — otherwise hunters would
		// roam the whole codebase, which is not the intent in the local lightbox path.
		// Text and Enter are TWO guarded sends per pane (`201-backend-neutral-pane-input`), so Claude does
		// not read the trailing Enter as a newline inside a bracketed paste.
		expect(server.sends.map((send) => send.pane)).toEqual(["%10", "%10", "%11", "%11", "%12", "%12"]);
		const pasteCalls = server.sends.filter((send) => send.text !== "");
		expect(pasteCalls).toHaveLength(3);
		for (const { text: prompt } of pasteCalls) {
			expect(prompt).toContain("/dev3-bug-hunter");
			expect(prompt).toContain("read-only helper inside a task owned by the main agent");
			expect(prompt).toContain("Do NOT run the dev3 session-start checklist");
			expect(prompt).toContain("The only permitted dev3 write is `dev3 note add`");
			expect(prompt).toContain("Scope is locked to THIS branch only");
			// Must pin the fork point via merge-base, not diff against the ref
			// directly — otherwise an un-rebased branch pulls in unrelated files
			// that were only changed on origin.
			expect(prompt).toContain("git merge-base origin/main HEAD");
			expect(prompt).toContain('git diff --name-only "$BASE" HEAD');
			expect(prompt).not.toContain("origin/main...HEAD");
			expect(prompt).toContain("dev3/task-test");
			// In-task hunters must route findings to the main agent via dev3
			// notes — their on-screen report is trapped in their own pane.
			expect(prompt).toContain("record it as dev3 notes instead");
			expect(prompt).toContain("dev3 note add");
			expect(prompt).toContain("[bug-hunt]");
			expect(prompt).toContain("do NOT create any");
		}

		// The submit is its own guarded send, one per pane, carrying no text.
		const enterCalls = server.sends.filter((send) => send.text === "");
		expect(enterCalls).toHaveLength(3);
		for (const { keys } of enterCalls) {
			expect(keys).toEqual(["Enter"]);
		}
	});

	// ── The prompt decides the launch (seq 1430) ────────────────────────────
	//
	// Every case below asserts the CAUSE — how many guarded sends each pane got,
	// and which panes were killed — never just "the launch threw". A launch that
	// failed for an unrelated reason produces the same rejection, so counting the
	// executions is the only assertion a wrong cause cannot fake.

	function arrangeTmuxHunterTask() {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
	}

	function launchTmuxHunters(count: number): Promise<{ spawned: number }> {
		return runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count }),
			count,
		);
	}

	it("rolls the tmux launch back when the guard refuses one pane's prompt", async () => {
		arrangeTmuxHunterTask();
		const server = makeSplitMock(["%10", "%11"], { guardRefuses: ["%11"] });

		await expect(launchTmuxHunters(2)).rejects.toThrow(
			"All 2 hunter panes opened, but the hunt prompt never reached %11 (incarnation-changed); launch rolled back.",
		);

		// The cause: %11 was pinned and its FIRST stage was refused, so exactly one
		// guarded send ran against it — a pin that had failed would have run zero.
		expect(server.sendsTo("%11")).toHaveLength(1);
		expect(server.sendsTo("%10")).toHaveLength(2);
		expect(server.killed()).toEqual(["%10", "%11"]);
	});

	it("keeps the tmux launch when a send's fate is unknown, instead of killing a pane that may be hunting", async () => {
		arrangeTmuxHunterTask();
		const server = makeSplitMock(["%10", "%11"], { sendFails: ["%10"] });

		const result = await launchTmuxHunters(2);

		expect(result).toEqual({ spawned: 2 });
		// A send that exited non-zero may have applied a prefix of its stage, so the
		// verdict is "cannot say" and the pane stays. Cause: it was attempted once.
		expect(server.sendsTo("%10")).toHaveLength(1);
		expect(server.sendsTo("%11")).toHaveLength(2);
		expect(server.killed()).toEqual([]);
	});

	it("drops a rolled-back hunter but keeps a parked main entry from a woken shell", async () => {
		const project = makeProject();
		const mainParked = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: "s-main", paneId: null, parked: true };
		let persistedTask = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: [mainParked] } });
		(data.getProject as any).mockResolvedValue(project);
		(data.loadProjects as any).mockResolvedValue([project]);
		(data.loadVirtualProjects as any).mockResolvedValue([]);
		(data.getTask as any).mockImplementation(async () => persistedTask);
		(data.updateTask as any).mockImplementation(async (_project: Project, _taskId: string, patch: Partial<Task>) => {
			persistedTask = { ...persistedTask, ...patch };
			return persistedTask;
		});
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		makeSplitMock(["%10"], { guardRefuses: ["%10"] });

		await expect(launchTmuxHunters(1)).rejects.toThrow(/never reached %10/);

		expect(persistedTask.sessionState?.panes).toEqual([mainParked]);
	});
});
// ================================================================
// handlers.spawnBugHuntersInTask on a NATIVE task (seq 1394)
//
// Same entry point the Find bugs dialog calls, on a task whose terminal is
// native rather than tmux.
// ================================================================

describe("handlers.spawnBugHuntersInTask on a native task", () => {
	const TASK_ID = "abcd1234-full-id";
	const READINESS_DELAY_MS = 5100;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		void setNativeMainHalf(TASK_ID, undefined);
		(globalThis as any).Bun.write = vi.fn().mockResolvedValue(undefined);
		mockSendPromptToNativePane.mockResolvedValue({ status: "unconfirmed", reason: "unacknowledged" } as any);
		mockNativePanes.focusNativeTaskPane.mockResolvedValue(null as any);
		mockNativePanes.closeNativeTaskPane.mockResolvedValue({ sessionTornDown: false, state: null } as any);
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	/**
	 * A pane set that starts with the agent's pane and grows on every split. The
	 * layout is a REAL SplitTree driven by the shared split-tree functions, so the
	 * geometry assertions measure what the app would draw.
	 */
	function arrangeNativePaneSet(opts: {
		failAtSplit?: number;
		closeAlwaysFails?: boolean;
		/** A pane set the task already had before Find bugs was clicked. */
		seed?: SplitTree;
		/** The layout read-back returns nothing, as if the coordinator vanished. */
		layoutUnreadable?: boolean;
		/** Publishing the evened-out column fails. */
		publishFails?: boolean;
	} = {}) {
		let tree = opts.seed ?? createSplitTree();
		const state = () => ({
			taskId: TASK_ID,
			panes: listPaneIds(tree).map((paneId) => ({ paneId, sessionId: `${paneId}-s`, hostPid: 1, shellPid: 2, cols: 80, rows: 24, alive: true })),
			layout: serializeSplitTree(tree),
			activePaneId: tree.activePaneId,
		});
		mockNativePanes.nativeTaskPanesState.mockImplementation(async () => state() as any);
		mockNativePanes.nativeTaskPaneLayout.mockImplementation(async () => (opts.layoutUnreadable ? null : (tree as any)));
		mockNativePanes.setNativeTaskPaneLayout.mockImplementation(async (taskId: string, next: SplitTree, publishOpts?: { mainHalf?: unknown }) => {
			if (opts.publishFails) throw new Error("coordinator refused the geometry");
			tree = next;
			if (publishOpts?.mainHalf) await mockNativePanes.setNativeMainHalf(taskId, publishOpts.mainHalf);
			return state() as any;
		});
		mockNativePanes.focusNativeTaskPane.mockImplementation(async (_taskId: string, paneId: string) => {
			tree = activatePane(tree, paneId);
			return state() as any;
		});
		mockNativePanes.closeNativeTaskPane.mockImplementation(async (_taskId: string, paneId: string) => {
			// A close that "fails" leaves the pane in the set — how a host that refuses
			// to die looks to the caller.
			if (!opts.closeAlwaysFails) tree = closePane(tree, paneId);
			const next = state();
			return { sessionTornDown: next.panes.length === 0, state: next } as any;
		});
		let splitCount = 0;
		mockNativePanes.splitNativeTaskPane.mockImplementation(async (_taskId: string, fromPaneId: string, orientation: SplitOrientation) => {
			splitCount += 1;
			if (opts.failAtSplit === splitCount) throw new Error("host would not start");
			const paneId = `pane-${tree.nextPaneOrdinal}`;
			tree = splitPane(tree, fromPaneId, orientation);
			return { paneId, state: state() } as any;
		});
		return {
			paneIds: () => listPaneIds(tree),
			activePaneId: () => tree.activePaneId,
			rects: () => getPaneRects(tree),
			tree: () => tree,
		};
	}

	function arrangeNativeTask() {
		const project = makeProject();
		const task = makeTask({ id: TASK_ID, worktreePath: "/tmp/wt", terminalBackend: "native" } as any);
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {}, agent: { baseCommand: "claude" } });
		return { project, task };
	}

	/** Launch and let the readiness delay elapse — native delivery is awaited. */
	function launchHunters(count: number): Promise<{ spawned: number }> {
		const launch = handlers.spawnBugHuntersInTask({
			taskId: TASK_ID, projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count,
		});
		const settled = launch.catch(() => undefined);
		return vi.advanceTimersByTimeAsync(READINESS_DELAY_MS).then(() => settled).then(() => launch);
	}

	it("opens the requested number of native panes and never calls tmux", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();

		const result = await launchHunters(3);

		expect(result).toEqual({ spawned: 3 });
		expect(mockNativePanes.splitNativeTaskPane).toHaveBeenCalledTimes(3);
		// Zero tmux process spawns — no split-window, and no probe of the default socket.
		expect(mockSpawn).not.toHaveBeenCalled();

		// First hunter splits off the agent's pane to the right; each later hunter
		// splits the previous hunter's pane downwards, so the right column stacks.
		const anchors = mockNativePanes.splitNativeTaskPane.mock.calls.map((c: any[]) => [c[1], c[2]]);
		expect(anchors).toEqual([
			["pane-1", "horizontal"],
			["pane-2", "vertical"],
			["pane-3", "vertical"],
		]);
		expect(set.paneIds()).toEqual(["pane-1", "pane-2", "pane-3", "pane-4"]);
		// The agent keeps the keyboard: the last split made a hunter pane active.
		expect(set.activePaneId()).toBe("pane-1");
	});

	// A throw carries no verdict, so it cannot join the proven failures: killing a
	// pane whose prompt MAY have landed is the collapse `201-backend-neutral-pane-input` forbids.
	it("keeps the panes when a prompt delivery throws, because nothing can say whether it landed", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();
		mockSendPromptToNativePane.mockRejectedValue(new Error("writer lease is gone"));

		await expect(launchHunters(2)).resolves.toEqual({ spawned: 2 });

		expect(mockSendPromptToNativePane).toHaveBeenCalledTimes(2);
		expect(set.paneIds()).toEqual(["pane-1", "pane-2", "pane-3"]);
	});

	it("rolls the whole launch back when a later split fails, instead of leaving a partial set", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet({ failAtSplit: 3 });

		await expect(launchHunters(4)).rejects.toThrow("Only 2 of 4 bug hunters could be started");

		// Both panes that did open were closed again; the agent's pane is untouched.
		expect(mockNativePanes.closeNativeTaskPane.mock.calls.map((c: any[]) => c[1])).toEqual(["pane-2", "pane-3"]);
		expect(set.paneIds()).toEqual(["pane-1"]);
		expect(set.activePaneId()).toBe("pane-1");
	});
});

describe("resumeTask session-id healing", () => {
	const WORKTREE = "/tmp/resume-wt";
	const LIVE = "1160218f-85f5-4a45-8032-ced3af5a532b";
	const DEAD = "125a4c8c-b567-4d24-991b-8732e82878c8";
	const STORE = `${process.env.HOME}/.claude/projects/${claudeEncodePath(WORKTREE)}`;

	/** Transcript files the claude store holds for this worktree. */
	function seedStore(files: string[], storeExists = true): void {
		(readdirSync as any).mockImplementation((dir: string) => (String(dir) === STORE ? files : []));
		(existsSync as any).mockImplementation((path: string) => (String(path) === STORE ? storeExists : true));
	}

	function arrangeTask(storedSessionId: string): void {
		const project = makeProject();
		const task = makeTask({
			worktreePath: WORKTREE,
			sessionState: {
				panes: [{ agentCmd: "claude", sessionId: storedSessionId, agentId: "builtin-claude", configId: "claude-default" }],
			},
		});
		(data.loadProjects as any).mockResolvedValue([project]);
		(data.loadVirtualProjects as any).mockResolvedValue([]);
		(data.getTask as any).mockResolvedValue(task);
		(pty.hasSession as any).mockReturnValue(false);
		(pty.getPtyPort as any).mockReturnValue(9999);
	}

	function resumeOptions(): any {
		return (agents.resolveCommandForAgent as any).mock.calls[0][3];
	}

	beforeEach(() => {
		vi.clearAllMocks();
	});

	afterEach(() => {
		(readdirSync as any).mockImplementation(() => []);
		(existsSync as any).mockImplementation(() => true);
	});

	it("resumes the surviving transcript when the stored session id is dead", async () => {
		seedStore([`${LIVE}.jsonl`]);
		arrangeTask(DEAD);

		await handlers.resumeTask({ taskId: "task-1" });

		expect(resumeOptions()).toMatchObject({ resume: true, sessionId: LIVE });
	});
});

describe("resumeTaskSession — the Resume Session path dev3 agent resume reuses", () => {
	const WORKTREE = "/tmp/resume-cli-wt";
	const LIVE = "2ff0f3b4-8b0e-4d0f-9d55-8c0a4a3c1d01";
	const DEAD = "0b6b0f6e-3f0c-4c6a-8f2e-1b8f3c7d9e02";
	const STORE = `${process.env.HOME}/.claude/projects/${claudeEncodePath(WORKTREE)}`;
	// Imported late: a top-level import evaluates tmux-pty before this file's hoisted mocks exist.
	let resumeTaskSession: typeof import("../rpc-handlers/tmux-pty").resumeTaskSession;
	let ResumeUnavailableError: typeof import("../rpc-handlers/tmux-pty").ResumeUnavailableError;
	beforeAll(async () => {
		({ resumeTaskSession, ResumeUnavailableError } = await import("../rpc-handlers/tmux-pty"));
	});

	function arrange(sessionIds: Array<string | null>, files: string[], extra: Partial<Task> = {}): Task {
		(readdirSync as any).mockImplementation((dir: string) => (String(dir) === STORE ? files : []));
		(existsSync as any).mockImplementation(() => true);
		const task = makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: sessionIds.map((sessionId) => ({ agentCmd: "claude", sessionId, agentId: "builtin-claude", configId: "claude-default" })) },
			...extra,
		});
		(data.loadProjects as any).mockResolvedValue([makeProject()]);
		(data.loadVirtualProjects as any).mockResolvedValue([]);
		(data.getTask as any).mockResolvedValue(task);
		(pty.hasSession as any).mockReturnValue(false);
		(pty.getPtyPort as any).mockReturnValue(9999);
		return task;
	}

	beforeEach(() => vi.clearAllMocks());
	afterEach(() => {
		(readdirSync as any).mockImplementation(() => []);
		(existsSync as any).mockImplementation(() => true);
		vi.mocked(pty.tmuxSessionExists).mockImplementation((() => true) as any);
	});

	it("leaves a live terminal alone when asked to refuse one", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`]);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		(pty.hasSession as any).mockReturnValue(true);

		await expect(resumeTaskSession("task-1", { refuseLive: true })).resolves.toEqual({ kind: "already-running", backend: "tmux" });
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("refuses before launching anything when a pane would fall back to the harness's latest", async () => {
		arrange([DEAD], []);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);

		const refused = resumeTaskSession("task-1", { refuseLive: true, requireSessionIds: true });
		await expect(refused).rejects.toBeInstanceOf(ResumeUnavailableError);
		await expect(refused).rejects.toMatchObject({ reason: "session-id-unknown", panes: [expect.objectContaining({ storedSessionId: DEAD, sessionId: null, mode: "agent-latest" })] });
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("runs one resume for concurrent callers — a click during a CLI resume joins it", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`]);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false);

		const [cli, click] = await Promise.all([
			resumeTaskSession("task-1", { refuseLive: true, requireSessionIds: true }),
			handlers.resumeTask({ taskId: "task-1" }),
		]);
		expect(cli.kind).toBe("resumed");
		expect(click).toContain("session=task-1");
		expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1);
	});

	it("restarts the saved conversation once and leaves its account and hibernation metadata intact", async () => {
		const task = arrange([LIVE], [`${LIVE}.jsonl`]);
		task.sessionState!.panes[0].accountId = "account-1";
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		(pty.hasSession as any).mockReturnValue(true);

		await Promise.all([
			handlers.resumeTask({ taskId: task.id, restart: true }),
			handlers.resumeTask({ taskId: task.id, restart: true }),
		]);

		expect(pty.destroySession).toHaveBeenCalledTimes(1);
		expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1);
		expect((agents.resolveCommandForAgent as any).mock.calls[0][3]).toMatchObject({ resume: true, sessionId: LIVE, accountId: "account-1" });
		const writes = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]);
		expect(writes.some((patch) => patch.sessionState?.panes[0]?.parked)).toBe(true);
		expect(writes[writes.length - 1]?.sessionState?.panes[0]).toMatchObject({ sessionId: LIVE, accountId: "account-1" });
		expect(writes.some((patch) => patch.hibernated !== undefined)).toBe(false);
	});

	it("forgets the task's `dev3 agent exit` state while the old terminal is torn down, and no other task's", async () => {
		const task = arrange([LIVE], [`${LIVE}.jsonl`]);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		(pty.hasSession as any).mockReturnValue(true);
		lastTurn.set(`${task.id}:%1`, { event: "Stop", at: 1 });
		lastTurn.set("other-task:%1", { event: "Stop", at: 1 });

		await handlers.resumeTask({ taskId: task.id, restart: true });

		expect([...lastTurn.keys()]).toEqual(["other-task:%1"]);
		lastTurn.clear();
	});

	it.each([
		["missing", [DEAD], []],
		["substituted", [DEAD], [`${LIVE}.jsonl`]],
	] as const)("refuses a %s conversation before stopping the live terminal", async (_name, ids, files) => {
		arrange([...ids], [...files]);
		(pty.hasSession as any).mockReturnValue(true);
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("Nothing was stopped");
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("writes nothing when the watchdog restart finds the agent still alive", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`], { hibernated: false });
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		const probe = vi.spyOn(await import("../scheduled-message-author"), "taskMainAgentLiveness").mockResolvedValue("alive");
		try {
			await expect(resumeTaskSession("task-1", { restart: "if-exited" })).resolves.toMatchObject({ kind: "already-running" });
			expect(data.updateTask).not.toHaveBeenCalled();
			expect(agents.getAllAgents).not.toHaveBeenCalled();
		} finally { probe.mockRestore(); }
	});

	it("does not launch into a native terminal that survived teardown", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		mockNativePanes.nativeTaskPanesAlive.mockResolvedValueOnce(true);
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("previous terminal has not stopped");
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});
});

describe("resumeTask gives every Claude pane its own conversation (#1950)", () => {
	const WORKTREE = "/tmp/resume-multi-wt";
	const STORE = `${process.env.HOME}/.claude/projects/${claudeEncodePath(WORKTREE)}`;
	const MAIN = "00000000-0000-4000-8000-00000000a001";
	const NEWEST = "00000000-0000-4000-8000-00000000a002";
	const claudePane = (sessionId: string) =>
		({ agentCmd: "claude", sessionId, agentId: "builtin-claude", configId: "claude-default" });

	/** Transcripts newest first: `files[0]` has the latest mtime. */
	function seedStore(files: string[]): void {
		(readdirSync as any).mockImplementation((dir: string) => (String(dir) === STORE ? files.map((id) => `${id}.jsonl`) : []));
		(existsSync as any).mockImplementation(() => true);
		(statSync as any).mockImplementation((path: string) => {
			const rank = files.findIndex((id) => String(path).endsWith(`${id}.jsonl`));
			return { isDirectory: () => true, isFile: () => true, mode: 0o755, size: 0, mtimeMs: rank === -1 ? 0 : 1_000 - rank };
		});
	}

	beforeEach(() => {
		vi.clearAllMocks();
		const task = makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), claudePane("dead-pane-1"), claudePane("dead-pane-2")] },
		});
		(data.loadProjects as any).mockResolvedValue([makeProject()]);
		(data.loadVirtualProjects as any).mockResolvedValue([]);
		(data.getTask as any).mockResolvedValue(task);
		(pty.hasSession as any).mockReturnValue(false);
		(pty.getPtyPort as any).mockReturnValue(9999);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		const ids = ["%2", "%3"];
		vi.mocked(splitExtraAgentPane).mockImplementation(async () => ({ backend: "tmux", paneId: ids.shift() ?? "%9" }));
	});

	afterEach(() => {
		vi.mocked(splitExtraAgentPane).mockReset();
		(readdirSync as any).mockImplementation(() => []);
		(existsSync as any).mockImplementation(() => true);
		(statSync as any).mockImplementation(() => ({ isDirectory: () => true, isFile: () => true, mode: 0o755, size: 0 }));
	});

	it("resumes each pane's own conversation and starts a pane that has none fresh", async () => {
		// The old per-pane healing sent both dead panes to NEWEST, i.e. pane 1's conversation.
		seedStore([NEWEST, MAIN]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), claudePane(NEWEST), claudePane("never-prompted")] },
		}));

		await handlers.resumeTask({ taskId: "task-1" });

		const options = (agents.resolveCommandForAgent as any).mock.calls.map((call: any[]) => call[3]);
		expect(options[0]).toMatchObject({ resume: true, sessionId: MAIN });
		expect(options[1]).toMatchObject({ resume: true, sessionId: NEWEST });
		// `--continue` here would reopen the newest conversation a second time.
		expect(options[2].resume).toBeUndefined();
		expect(options[2].sessionId).toMatch(/^[0-9a-f-]{36}$/);
		expect([MAIN, NEWEST]).not.toContain(options[2].sessionId);
	});

	it("exports the project env in a resumed split pane, which would otherwise inherit the main pane's", async () => {
		seedStore([NEWEST, MAIN]);
		(data.loadProjects as any).mockResolvedValue([makeProject({ env: { ANTHROPIC_BASE_URL: "https://project.example" } } as never)]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), claudePane(NEWEST), claudePane("never-prompted")] },
		}));

		const realWrite = (globalThis as any).Bun.write;
		const write = vi.fn().mockResolvedValue(undefined);
		(globalThis as any).Bun.write = write;
		try {
			await handlers.resumeTask({ taskId: "task-1" });
		} finally {
			(globalThis as any).Bun.write = realWrite;
		}

		const pane = privateScriptWrites().find(([path]) => path === dev3TaskTempPath("task-1", "resume-pane-1.sh"));
		expect(pane?.[1]).toContain("https://project.example");
	});

	it("fails an extra pane whose agent record is gone instead of launching its saved command", async () => {
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
		seedStore([NEWEST, MAIN]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), { ...claudePane(NEWEST), agentId: "deleted-agent", agentCmd: "claude-saved-command" }] },
		}));
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation()!;
		resolve.mockImplementation(async (agentId: string, ...rest: any[]) => {
			if (agentId === "deleted-agent") throw new Error("Agent not found: deleted-agent");
			return (original as any)(agentId, ...rest);
		});
		try {
			const outcome = await resumeTaskSession("task-1", {});
			expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [
				expect.objectContaining({ index: 0, status: "resumed" }),
				expect.objectContaining({ index: 1, status: "failed", detail: expect.stringContaining("Agent not found: deleted-agent") }),
			] } });
			expect(splitExtraAgentPane).not.toHaveBeenCalled();
		} finally {
			resolve.mockImplementation(original);
		}
	});
});

describe("resume reuses the AWS profile a pane launched with", () => {
	beforeEach(() => vi.clearAllMocks());

	it("passes the stored pane profile to the resumed launch and keeps it on the pane", async () => {
		const project = makeProject();
		const panes = [{ agentCmd: "claude", agentFamily: "claude", agentId: "claude-bedrock", configId: "claude-default", sessionId: "00000000-0000-4000-8000-00000000b3d1", bedrockProfile: "og" }];
		const task = makeTask({ bedrockProfile: "sandbox", sessionState: { panes: panes as any } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: { AWS_PROFILE: "og-aws-claude-code" }, agentFamily: "claude", resolvedBedrockProfile: "og" } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			await resumeTaskSession(task.id, {});
			expect(resolve).toHaveBeenCalledWith("claude-bedrock", "claude-default", expect.anything(), expect.objectContaining({ resume: true, bedrockProfile: "og" }));
			const last = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]).filter((u) => u.sessionState).pop()!;
			expect(last.sessionState!.panes[0].bedrockProfile).toBe("og");
			// The task is pinned too, so a later relaunch does not drift onto a changed default.
			expect(vi.mocked(data.updateTask).mock.calls.some((call) => call[2].bedrockProfile === "og")).toBe(true);
		} finally {
			resolve.mockImplementation(original!);
		}
	});
});

describe("restartTask and resume with a stored account or a refused launch", () => {
	afterEach(() => vi.mocked(splitExtraAgentPane).mockReset());
	beforeEach(async () => {
		vi.clearAllMocks();
		vi.mocked(splitExtraAgentPane).mockResolvedValue({ backend: "tmux", paneId: "%6" });
		(await import("../rpc-handlers/tmux-pty/task-launch")).resetStaleAccountNoticesForTests();
	});
	const claudePanes = [{ agentCmd: "claude", agentFamily: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: "00000000-0000-4000-8000-0000c0de2799", accountId: "removed-account" }];
	function arrange() {
		const project = makeProject();
		const task = makeTask({ sessionState: { panes: claudePanes as any } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		return { project, task };
	}

	it("restartTask puts the saved session back when the launch is refused", async () => {
		const { task } = arrange();
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("Custom executable for agent \"Claude\" not found or not executable: /gone"));
		await expect(handlers.restartTask({ taskId: task.id })).rejects.toThrow("Custom executable");
		const updates = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]);
		expect(updates[0].sessionState).toBeNull();
		expect(updates[updates.length - 1]).toMatchObject({ sessionState: { panes: claudePanes }, codexScanFloorAt: null });
	});
});

describe("resumeTask resumes the Codex conversations the selection engine chose", () => {
	let restoreResolve: () => void;
	beforeEach(() => {
		vi.clearAllMocks();
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "codex", extraEnv: {}, agentFamily: "codex" } as any);
		restoreResolve = () => resolve.mockImplementation(original!);
		vi.mocked(splitExtraAgentPane).mockResolvedValue({ backend: "tmux", paneId: "%6" });
	});
	afterEach(() => {
		restoreResolve();
		vi.mocked(splitExtraAgentPane).mockReset();
		vi.mocked(chooseTaskCodexConversations).mockReset().mockResolvedValue(new Map());
	});
	const sessionId = "00000000-0000-4000-8000-0000c0de2704";
	const home = "/tmp/account-b";
	const chose = (...entries: Array<[number, string, string]>) =>
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map(entries.map(([i, id, codexHome]) => [i, { sessionId: id, codexHome }])));
	function arrange() {
		const project = makeProject();
		const task = makeTask({ sessionState: { panes: [{ agentCmd: "codex", agentFamily: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId }] } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		return { project, task };
	}

	it("asks for explicit-resume over the stored panes and launches under the chosen home", async () => {
		const { project, task } = arrange();
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-b" : undefined);
		chose([0, sessionId, home]);
		try {
			await handlers.resumeTask({ taskId: task.id });
			expect(chooseTaskCodexConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: task.id }), [expect.objectContaining({ sessionId })], "explicit-resume", expect.objectContaining({ persist: false }));
			expect(claimCodexChoices).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: task.id }), expect.anything(), [expect.objectContaining({ sessionId })], expect.any(Map));
			expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
			expect((await data.getTask(project, task.id)).sessionState?.panes[0]).toMatchObject({ sessionId, accountId: "account-b" });
		} finally { accountSpy.mockRestore(); }
	});

	it.each([
		"Cannot resume Codex: No Codex conversation of this task's worktree was found for this pane.",
		"Codex conversation x exists in multiple account stores.",
	])("refuses before teardown, launch or metadata changes: %s", async (message) => {
		const { task } = arrange();
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(chooseTaskCodexConversations).mockRejectedValue(new Error(message));
		vi.mocked(data.updateTask).mockClear();
		await expect(handlers.resumeTask({ taskId: task.id })).rejects.toThrow(message);
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
		expect(pty.createSession).not.toHaveBeenCalled();
		expect(data.updateTask).not.toHaveBeenCalled();
	});
});

// Seq 1801 (2026-09-14 → 09-23): the entry kept naming the failed pane %5 while
// the conversation ran on in %6; %5's exit then dropped the only entry, the wake
// screen had nothing to resume, and a fresh start picked the default account.
describe("Codex conversation survives pane-exit reconciliation into a wake", () => {
	useAutoClock();
	let restoreResolve: () => void;
	beforeEach(() => {
		vi.clearAllMocks();
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "codex", extraEnv: {}, agentFamily: "codex" } as any);
		restoreResolve = () => resolve.mockImplementation(original!);
	});
	afterEach(() => {
		restoreResolve();
		vi.mocked(chooseTaskCodexConversations).mockReset().mockResolvedValue(new Map());
	});
	const sessionId = "00000000-0000-4000-8000-0000c0de1083";
	const stalePane = { agentCmd: "codex", agentFamily: "codex" as const, agentId: "builtin-codex", configId: "codex-default", sessionId, paneId: "%5" };

	function arrange(panes: NonNullable<Task["sessionState"]>["panes"]) {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-codex", configId: "codex-default", sessionState: { panes } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%6"]);
		return { project, task };
	}

	it("without the hook following the conversation, %5's exit parks the entry and Resume continues its conversation", async () => {
		const { project, task } = arrange([stalePane]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...stalePane, paneId: null, parked: true }]);
		await handlers.resumeTask({ taskId: task.id });
		expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith("builtin-codex", "codex-default", expect.anything(), expect.objectContaining({ sessionId }));
	});

	it("keeps a shell left in a dev3 task's terminal once its last agent exits: it is the user's terminal now", async () => {
		const { project, task } = arrange([{ ...stalePane, main: false }]);
		await data.updateTask(project, task.id, { agentId: "builtin-dev3" });
		await handlePaneExited(task.id, "%5");
		const left = await data.getTask(project, task.id);
		expect(left.sessionState?.panes).toEqual([]);
		expect(left.userTerminal).toEqual({ backend: "tmux", openedAt: expect.any(String) });

		const gone = arrange([{ ...stalePane, main: false }]);
		await data.updateTask(gone.project, gone.task.id, { agentId: "builtin-dev3" });
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(gone.task.id, "%5");
		expect((await data.getTask(gone.project, gone.task.id)).userTerminal).toBeUndefined();
	});

	it("makes the one agent left the main when the main pane exits, so task-addressed messages still reach it", async () => {
		const main = { ...stalePane, paneId: "%1", main: true };
		const extra = { ...stalePane, paneId: "%2", sessionId: "extra-session", main: false };
		const { project, task } = arrange([main, extra]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%2"]);
		await handlePaneExited(task.id, "%1");
		const panes = (await data.getTask(project, task.id)).sessionState!.panes;
		expect(panes).toEqual([{ ...extra, main: true }]);
		expect(mainPaneEntry(panes)?.paneId).toBe("%2");
	});

	it("forgets only the agents closed by tmux kill-pane, and nobody when tmux gives no answer", async () => {
		const main = { ...stalePane, paneId: "%1", main: true };
		const open = { ...stalePane, paneId: "%2", sessionId: "open-reviewer", main: false };
		const closed = { ...stalePane, paneId: "%3", sessionId: "closed-reviewer", main: false };
		const { project, task } = arrange([main, open, closed]);
		const saved = async () => (await data.getTask(project, task.id)).sessionState?.panes;
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		// What the whole tmux server lists, asked when a recorded pane left the task's session.
		const serverPanes = vi.spyOn(tmux, "listPanes").mockResolvedValue([]);
		try {
			vi.mocked(pty.listPaneIds).mockResolvedValue([]);
			await routePaneKilled(taskSessionName(task.id));
			expect(await saved()).toEqual([main, open, closed]);

			// A pane the user moved to another tmux session is not closed.
			serverPanes.mockResolvedValueOnce([{ paneId: "%3" }] as never);
			vi.mocked(pty.listPaneIds).mockResolvedValue(["%1", "%2"]);
			await routePaneKilled(taskSessionName(task.id));
			expect(await saved()).toEqual([main, open, closed]);

			vi.mocked(pty.listPaneIds).mockResolvedValue(["%1", "%2"]);
			await routePaneKilled(taskSessionName(task.id));
			expect(await saved()).toEqual([main, open]);

			// Only a user's shell is left: the main agent's conversation stays resumable, the reviewer's does not come back.
			vi.mocked(pty.listPaneIds).mockResolvedValue(["%9"]);
			await routePaneKilled(taskSessionName(task.id));
			expect(await saved()).toEqual([{ ...main, paneId: null, parked: true }]);

			// An extra still waiting for its pane is no agent left: the main is parked, that entry stays.
			const launching = { ...closed, paneId: null, sessionId: "launching" };
			await data.updateTask(project, task.id, { sessionState: { panes: [main, closed, launching] } });
			await routePaneKilled(taskSessionName(task.id));
			expect(await saved()).toEqual([{ ...main, paneId: null, parked: true }, launching]);

			// Two reviewers closed at once and no main entry: both are kept, so Resume still has something.
			await data.updateTask(project, task.id, { sessionState: { panes: [open, closed] } });
			await routePaneKilled(taskSessionName(task.id));
			expect(await saved()).toEqual([{ ...open, paneId: null, parked: true }, { ...closed, paneId: null, parked: true }]);
		} finally {
			serverPanes.mockRestore();
		}
	});

	it("parks only the main when it exits beside a shell, not a reviewer closed earlier", async () => {
		const main = { ...stalePane, paneId: "%1", main: true };
		const closed = { ...stalePane, paneId: "%3", sessionId: "closed-reviewer", main: false };
		const { project, task } = arrange([main, closed]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%9"]);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...main, paneId: null, parked: true }]);
	});

	it("parks the main rather than hand the task to a bug hunter or the AI Review agent", async () => {
		const main = { ...stalePane, paneId: "%1", main: true };
		const hunter = { ...stalePane, paneId: "%2", sessionId: "hunter", main: false, hunter: true };
		const reviewer = { ...stalePane, paneId: "%3", sessionId: "review", main: false, columnAgent: true };
		const { project, task } = arrange([main, hunter, reviewer]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%2", "%3"]);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState!.panes).toEqual([{ ...main, paneId: null, parked: true }, hunter, reviewer]);
	});

	it("a closed last pane stays parked: reconciliation with no live pane keeps its conversation and nothing recreates a live entry", async () => {
		const { project, task } = arrange([stalePane]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...stalePane, paneId: null, parked: true }]);
		// Only a hook from a running agent can add an entry back.
		expect(placePaneSession([], "%5", sessionId, null)).toBeNull();
	});
});

describe("routePaneExited routes by pane id as well as by session", () => {
	beforeEach(() => vi.clearAllMocks());
	const entry = (paneId: string) => ({ agentCmd: "claude", agentId: "builtin-claude", configId: "c", sessionId: `s-${paneId}`, paneId });
	const mainA = { ...entry("%0"), main: true };
	const mainB = { ...entry("%1"), main: true };
	const agentB = entry("%7");

	function arrange() {
		const project = makeProject();
		const taskA = makeTask({ id: "task-a", sessionState: { panes: [mainA] } });
		const taskB = makeTask({ id: "task-b", sessionState: { panes: [mainB, agentB] } });
		mockTaskWrites(taskA, taskB);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockResolvedValue([taskA, taskB]);
		// What each task's own tmux session still holds after the Agents window went away.
		vi.mocked(pty.listPaneIds).mockImplementation(async (taskId: string) => (taskId === "task-a" ? ["%0"] : ["%1"]));
		return { project };
	}

	it("reconciles the task that owns the pane even when the session in the URL is another task's", async () => {
		const { project } = arrange();
		await routePaneExited("task-a", "%7");
		expect((await data.getTask(project, "task-b")).sessionState?.panes).toEqual([mainB]);
		expect((await data.getTask(project, "task-a")).sessionState?.panes).toEqual([mainA]);
	});

	describe("which pane owners are reconciled besides the session's task", () => {
		const owner = (id: string, extra: Partial<Task> = {}) => makeTask({ id, sessionState: { panes: [{ ...entry("%7"), main: true }] }, ...extra });

		function arrangeOwners(session: Task) {
			const tasks = [
				session,
				owner("active-same"),
				owner("completed-stale", { status: "completed" }),
				owner("cancelled-stale", { status: "cancelled" }),
				owner("hibernated", { hibernated: true }),
				owner("other-socket", { tmuxSocket: "dev3-side" }),
			];
			mockTaskWrites(...tasks);
			vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
			vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
			vi.mocked(data.loadTasks).mockResolvedValue(tasks);
			vi.mocked(pty.listPaneIds).mockResolvedValue(["%1"]);
		}
		const reconciled = () => vi.mocked(pty.listPaneIds).mock.calls.map((call) => call[0]).sort();

		it("skips stale, hibernated and other-socket tasks holding the same pane id, keeps an active same-socket one", async () => {
			arrangeOwners(makeTask({ id: "session-task", sessionState: { panes: [mainA] } }));
			await routePaneExited("session-task", "%7");
			expect(reconciled()).toEqual(["active-same", "session-task"]);
		});
	});
});

describe("handlePaneExited restores the task-level agent from the main pane", () => {
	beforeEach(() => vi.clearAllMocks());
	const main = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "claude-opus", sessionId: "s-main", paneId: "%0" };
	const extra = { agentCmd: "claude", agentId: "builtin-claude", configId: "claude-kimi", sessionId: "s-extra", paneId: "%1" };

	function arrange(panes: NonNullable<Task["sessionState"]>["panes"], taskConfigId: string, live: string[]) {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-claude", configId: taskConfigId, sessionState: { panes } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(live);
		return { project, task };
	}

	it("hands the task to a lone extra on another preset when the main pane dies, its agent included", async () => {
		const spawned = { ...extra, main: false };
		const { project, task } = arrange([main, spawned], "claude-opus", ["%1"]);
		await handlePaneExited(task.id, "%0");
		const after = await data.getTask(project, task.id);
		expect(after.sessionState?.panes).toEqual([{ ...extra, main: true }]);
		expect(after).toMatchObject({ agentId: "builtin-claude", configId: "claude-kimi" });
	});

	it("drops only the agent of the window that exited", async () => {
		const tabbed = { ...extra, paneId: "%12", window: "Agents" };
		const { project, task } = arrange([main, tabbed], "claude-opus", ["%0"]);
		await handlePaneExited(task.id, "%12");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([main]);
	});

	it("does not hand the task to a bug-hunter when the main pane itself exits", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter", paneId: "%1" };
		const { task } = arrange([main, hunter], "claude-opus", ["%1"]);
		await handlePaneExited(task.id, "%0");
		const updates = vi.mocked(data.updateTask).mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
	});
});

describe("the last agent's conversation survives its pane exit", () => {
	useAutoClock();
	const WORKTREE = "/tmp/last-agent-wt";
	const STORE = `${process.env.HOME}/.claude/projects/${claudeEncodePath(WORKTREE)}`;
	const idA = "1160218f-85f5-4a45-8032-ced3af5a5aaa";
	const idB = "1160218f-85f5-4a45-8032-ced3af5a5bbb";
	const agentA = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: idA, paneId: "%0" };
	const agentB = { agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: idB, paneId: "%1" };

	function arrange(panes: NonNullable<Task["sessionState"]>["panes"], overrides: Partial<Task> = {}) {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: WORKTREE, agentId: "builtin-claude", configId: "claude-default", sessionState: { panes }, ...overrides });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		return { project, task };
	}

	beforeEach(() => {
		vi.clearAllMocks();
		(readdirSync as any).mockImplementation((dir: string) => (String(dir) === STORE ? [`${idA}.jsonl`, `${idB}.jsonl`] : []));
	});
	afterEach(() => {
		(readdirSync as any).mockImplementation(() => []);
		vi.mocked(pty.tmuxSessionExists).mockReset().mockResolvedValue(true);
	});

	it("parks the last agent's entry with its session id instead of dropping it", async () => {
		const { project, task } = arrange([agentA]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, paneId: null, parked: true }]);
	});

	it("parks every entry when the whole session dies at once", async () => {
		const { project, task } = arrange([agentA, agentB]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([
			{ ...agentA, paneId: null, parked: true },
			{ ...agentB, paneId: null, parked: true },
		]);
	});

	it("keeps an extra whose pane id was stored after the live panes were listed, instead of dropping it as dead", async () => {
		const restored = { ...agentB, paneId: "%9" };
		const { task } = arrange([agentA, { ...agentB, paneId: null, parked: true }]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0"]);
		const writes: Array<Partial<Task>> = [];
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (current: Task) => { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = mutator({ ...task, sessionState: { panes: [agentA, restored] } } as Task);
			writes.push(updates);
			return { task, result };
		}) as never);
		await handlePaneExited(task.id, "%5");
		expect(writes).toEqual([{}]);
	});

	it("reconnecting to a live tmux session after an app restart leaves the stored panes and ids alone", async () => {
		const { project, task } = arrange([agentA, agentB]);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		const result = await handlers.getPtyUrl({ taskId: task.id });
		expect(result).toEqual({ url: expect.stringContaining(`session=${task.id}`) });
		expect(pty.createSession).toHaveBeenCalled();
		expect(vi.mocked(data.updateTask).mock.calls.filter((call) => call[2].sessionState)).toEqual([]);
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([agentA, agentB]);
	});
});

// PR #2049 review: the saved panes kept the dead session's paneIds, so closing one
// split in the woken shell dropped every saved conversation (before 2, after 0).
describe("wakeTaskShell parks the saved panes", () => {
	useAutoClock();
	beforeEach(() => vi.clearAllMocks());
	afterEach(() => (readdirSync as any).mockImplementation(() => []));
	const saved = [
		{ agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: "s-main", paneId: "%9001" },
		{ agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: "s-extra", paneId: "%9002" },
	];

	function arrange() {
		const project = makeProject();
		const task = makeTask({ hibernated: true, sessionState: { panes: saved } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		return { project, task };
	}

	it("opens a shell with no agent, writes no trust, and keeps both conversations through a split's exit", async () => {
		const { project, task } = arrange();
		const listed = vi.spyOn(tmux, "listPanes");
		// An agent moved to another tmux session still runs: the shell must not make the task forget its pane.
		listed.mockResolvedValueOnce([{ paneId: "%9002", panePid: 900, dead: false, sessionName: "mine", startCommand: `bash "${dev3TaskTempPath(task.id, "spawn-1.sh")}"` }] as never);
		await expect(handlers.wakeTaskShell({ taskId: task.id })).rejects.toThrow(/another tmux session/);
		listed.mockResolvedValueOnce([]);
		await handlers.wakeTaskShell({ taskId: task.id });
		listed.mockRestore();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
		expect(agents.ensureClaudeTrust).not.toHaveBeenCalled();
		const parked = (await data.getTask(project, task.id)).sessionState?.panes;
		expect(parked).toEqual(saved.map((pane) => ({ ...pane, paneId: null, parked: true })));

		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0"]);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual(parked);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual(parked);

		// Both transcripts are on disk: a parked extra starts only on its own conversation.
		const store = `${process.env.HOME}/.claude/projects/${claudeEncodePath(task.worktreePath!)}`;
		(readdirSync as any).mockImplementation((dir: string) => (String(dir) === store ? ["s-main.jsonl", "s-extra.jsonl"] : []));
		vi.mocked(splitExtraAgentPane).mockResolvedValueOnce({ backend: "tmux", paneId: "%6" });
		await handlers.resumeTask({ taskId: task.id });
		const resumed = (await data.getTask(project, task.id)).sessionState?.panes ?? [];
		expect(resumed).toHaveLength(2);
		expect(resumed.filter((pane) => pane.parked)).toEqual([]);
	});
});

// The tasks that already lost their record before the capture fix: nothing will
// report their conversation again, so wake looks it up in the worktree's stores.
describe("wake of a Codex task whose pane record was lost", () => {
	const sessionId = "00000000-0000-4000-8000-0000c0de1083";
	const home = "/tmp/account-original";
	const codexAgent = { id: "builtin-codex", baseCommand: "codex", agentFamily: "codex", configurations: [] } as any;
	let restore: Array<() => void> = [];
	function override<T extends (...args: any[]) => any>(fn: T, impl: (...args: Parameters<T>) => ReturnType<T>) {
		const mocked = vi.mocked(fn);
		const original = mocked.getMockImplementation();
		mocked.mockImplementation(impl as any);
		restore.push(() => mocked.mockImplementation(original as any));
	}
	beforeEach(() => {
		vi.clearAllMocks();
		override(agents.resolveCommandForAgent, async () => ({ command: "codex", extraEnv: {}, agentFamily: "codex" }) as any);
		override(agents.getAllAgents, async () => [codexAgent]);
		override(agents.findConfig, () => ({ id: "codex-default", name: "Codex" }) as any);
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId, codexHome: home }]]));
	});
	afterEach(() => {
		restore.forEach((undo) => undo());
		restore = [];
		vi.mocked(chooseTaskCodexConversations).mockReset().mockResolvedValue(new Map());
		vi.mocked(pty.tmuxSessionExists).mockReset().mockResolvedValue(true);
	});
	function arrange(overrides: Partial<Task> = {}) {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-codex", configId: "codex-default", status: "review-by-user", hibernated: true, worktreePath: "/tmp/wt-lost", sessionState: { panes: [] }, ...overrides });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		return { project, task };
	}

	it("resumes that conversation under the store that holds it, not the default account, and records the pair", async () => {
		const { project, task } = arrange();
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-original" : undefined);
		try {
			await handlers.resumeTask({ taskId: task.id });
			expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
			expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([expect.objectContaining({ sessionId, accountId: "account-original" })]);
		} finally { accountSpy.mockRestore(); }
	});
});

describe("resumeTask main pane account pairing", () => {
	let restoreResolve: () => void;
	beforeEach(() => {
		vi.clearAllMocks();
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "codex", extraEnv: {}, agentFamily: "codex" } as any);
		restoreResolve = () => resolve.mockImplementation(original!);
	});
	afterEach(() => restoreResolve());

	it.each([
		{ taskAccountId: "account-a", paneAccountId: "account-b", expectedAccountId: "account-b" },
		{ taskAccountId: "account-a", paneAccountId: undefined, expectedAccountId: "account-a" },
	])("preserves the saved conversation account across repeated recovery: $paneAccountId / $taskAccountId", async ({ taskAccountId, paneAccountId, expectedAccountId }) => {
		const project = makeProject();
		const sessionId = "00000000-0000-4000-8000-0000c0de2704";
		const task = makeTask({
			accountId: taskAccountId,
			sessionState: { panes: [{
				paneId: "%9",
				agentCmd: "codex",
				agentFamily: "codex",
				agentId: "builtin-codex",
				configId: "codex-default",
				sessionId,
				accountId: paneAccountId,
			}] },
		});
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockReturnValue("current-default");
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValue({ command: "codex", extraEnv: { CODEX_HOME: "/tmp/current-default" }, agentFamily: "codex" } as any);

		try {
			for (let attempt = 0; attempt < 2; attempt++) {
				await handlers.resumeTask({ taskId: task.id });
				expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith(
					"builtin-codex", "codex-default", expect.anything(),
					expect.objectContaining({ resume: true, sessionId, accountId: expectedAccountId }),
				);
				const saved = await data.getTask(project, task.id);
				expect(saved.sessionState?.panes[0]).toMatchObject({ sessionId, accountId: expectedAccountId });
				expect(saved.accountId).toBe(taskAccountId);
			}
		} finally {
			accountSpy.mockRestore();
		}
	});
});

describe("launchTaskPty", () => {
	beforeEach(async () => {
		vi.clearAllMocks();
		// getUserShell caches the resolved login shell module-wide. Tests in
		// this block toggle process.env.SHELL, so reset the cache to honor it.
		const shellEnv = await import("../shell-env");
		shellEnv._resetUserShellCacheForTests();
	});

	// Every terminal launch passes here: resume, wake, a reattach, a retry.
	it("never opens a terminal for a harness task", async () => {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-dev3" });

		await expect(launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default")).rejects.toThrow(/has no terminal session/);
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	describe("once the terminal session exists", () => {
		const settleWithin = <T>(work: Promise<T>, ms: number) => Promise.race([
			work.then(() => "returned" as const, (error: unknown) => ({ rejected: String(error) })),
			new Promise<"still preparing">((resolve) => setTimeout(() => resolve("still preparing"), ms)),
		]);
		afterEach(async () => {
			(await import("../rpc-handlers/tmux-pty/task-launch")).setPostSessionTailBudgetForTests(null);
		});

		it("reports the agent started once its session exists, while the post-session steps still run, and never for a session that failed", async () => {
			(await import("../rpc-handlers/tmux-pty/task-launch")).setPostSessionTailBudgetForTests(300);
			vi.mocked(data.updateTaskWith).mockImplementation(() => new Promise(() => {}));
			const onAgentStarted = vi.fn();
			const launch = launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default", false, false, { onAgentStarted });

			await vi.waitFor(() => expect(onAgentStarted).toHaveBeenCalledTimes(1));
			expect(await settleWithin(launch, 50)).toBe("still preparing");
			expect(await settleWithin(launch, 1_500)).toBe("returned");

			bridgeLockedWrites();
			const failed = vi.fn();
			vi.mocked(pty.createSession).mockImplementationOnce(() => { throw new Error("spawn failed"); });
			await expect(launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default", false, false, { onAgentStarted: failed })).rejects.toThrow("spawn failed");
			expect(failed).not.toHaveBeenCalled();
		});

		it("a bind that lands after the card went back to To Do writes nothing onto it", async () => {
			const cancelled = makeTask({ status: "todo" });
			vi.mocked(data.getTask).mockResolvedValueOnce(cancelled).mockResolvedValueOnce(cancelled);

			await launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default");

			const sessionWrites = vi.mocked(data.updateTask).mock.calls.filter(([, , updates]) => "sessionState" in updates && updates.sessionState?.panes[0]?.paneId);
			expect(sessionWrites).toHaveLength(0);
		});

		/** Holds the next pane bind at the task lock until released, then runs it against the board as it is by then. */
		function holdNextBind(): { reached: () => boolean; release: () => void } {
			let release: () => void = () => {};
			let reached = false;
			vi.mocked(data.updateTaskWith).mockImplementationOnce(async (project, taskId, mutator) => {
				reached = true;
				await new Promise<void>((resolve) => { release = resolve; });
				const current = await data.getTask(project, taskId);
				const { updates, result } = await mutator(current);
				if (Object.keys(updates).length > 0) await data.updateTask(project, taskId, updates);
				return { task: current, result };
			});
			return { reached: () => reached, release: () => release() };
		}
		const paneBinds = () => vi.mocked(data.updateTask).mock.calls.filter(([, , updates]) => updates.sessionState?.panes[0]?.paneId);

		it("a Cancel after the session started, inside the budget, stops the launch's remaining writes", async () => {
			const project = makeProject();
			const task = makeTask();
			mockTaskWrites(task);
			const portPool = await import("../port-pool");
			const ports = vi.spyOn(portPool, "getPortAssignments").mockReturnValue([50001]);
			const setEnvironment = vi.spyOn(tmux, "setEnvironment").mockResolvedValue(undefined);
			const { invalidateTaskLaunches } = await import("../task-launch-generation");
			const bind = holdNextBind();
			try {
				const launchA = launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");
				await vi.waitFor(() => expect(bind.reached()).toBe(true));

				// What the Cancel does: its destroyTaskPty retires the launch, its write puts the card back in To Do.
				invalidateTaskLaunches(task.id);
				await data.updateTask(project, task.id, { status: "todo", worktreePath: null, branchName: null });
				bind.release();

				expect(await settleWithin(launchA, 1_500)).toBe("returned");
				expect(paneBinds()).toHaveLength(0);
				expect(setEnvironment).not.toHaveBeenCalled();
				expect(pty.destroySession).not.toHaveBeenCalled();
			} finally {
				setEnvironment.mockRestore();
				ports.mockRestore();
			}
		});

		it("launch A's late steps never write onto, add a shell to, or stop launch B of the same card", async () => {
			const project = makeProject({ kind: "virtual" } as Partial<Project>);
			const task = makeTask();
			mockTaskWrites(task);
			const portPool = await import("../port-pool");
			const ports = vi.spyOn(portPool, "getPortAssignments").mockReturnValue([50001]);
			const setEnvironment = vi.spyOn(tmux, "setEnvironment").mockResolvedValue(undefined);
			const splitWindow = vi.spyOn(tmux, "splitWindow").mockResolvedValue({ paneId: "%9" } as never);
			const killSession = vi.spyOn(tmux, "killSession");
			// Each launch opens a fresh session: the Cancel between them took A's down.
			let sessionUp = false;
			const hasSession = vi.spyOn(tmux, "hasSession").mockImplementation(async () => sessionUp);
			vi.mocked(pty.createSession).mockImplementation(() => {
				sessionUp = true;
				vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
			});
			const bind = holdNextBind();
			try {
				const launchA = launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");
				await vi.waitFor(() => expect(bind.reached()).toBe(true));
				vi.mocked(pty.listPaneIds).mockResolvedValue(["%7"]);
				sessionUp = false;
				await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");
				const afterB = {
					binds: paneBinds().length,
					env: setEnvironment.mock.calls.length,
					splits: splitWindow.mock.calls.length,
					// The shell step starts by asking for the session: B's own step did.
					shellSteps: hasSession.mock.calls.length,
					createSessions: vi.mocked(pty.createSession).mock.calls.length,
				};
				expect(afterB.binds).toBe(1);
				expect(afterB.shellSteps).toBeGreaterThan(2);
				expect(paneBinds()[0]![2].sessionState!.panes[0]!.paneId).toBe("%7");
				vi.mocked(pty.listPaneIds).mockResolvedValue(["%5"]);

				bind.release();
				expect(await settleWithin(launchA, 1_500)).toBe("returned");

				expect(paneBinds()).toHaveLength(afterB.binds);
				expect(setEnvironment).toHaveBeenCalledTimes(afterB.env);
				expect(splitWindow).toHaveBeenCalledTimes(afterB.splits);
				expect(hasSession).toHaveBeenCalledTimes(afterB.shellSteps);
				expect(pty.createSession).toHaveBeenCalledTimes(afterB.createSessions);
				expect(pty.destroySession).not.toHaveBeenCalled();
				expect(killSession).not.toHaveBeenCalled();
			} finally {
				setEnvironment.mockRestore();
				splitWindow.mockRestore();
				killSession.mockRestore();
				hasSession.mockRestore();
				ports.mockRestore();
				vi.mocked(pty.listPaneIds).mockResolvedValue(["%5"]);
			}
		});

		it("never runs the project's setup script when a launch is told not to", async () => {
			const project = makeProject({ setupScript: "touch SETUP_SENTINEL" });
			const bun = globalThis as unknown as { Bun: { write: unknown } };
			const originalWrite = bun.Bun.write;
			const write = vi.fn(async () => 0);
			bun.Bun.write = write;
			const mentionsSentinel = () => [...write.mock.calls, ...vi.mocked(pty.createSession).mock.calls, ...mockSpawn.mock.calls]
				.some((args) => JSON.stringify(args).includes("SETUP_SENTINEL"));
			try {
				await launchTaskPty(project, makeTask(), "/tmp/wt", "builtin-claude", "claude-default", false);
				expect(mentionsSentinel()).toBe(false);

				// Control: the same launch asked to run setup does write it, so the check above can fail.
				await launchTaskPty(project, makeTask(), "/tmp/wt", "builtin-claude", "claude-default", true);
				expect(mentionsSentinel()).toBe(true);
			} finally {
				bun.Bun.write = originalWrite;
			}
		});
	});

	it("pins Auto's pick on the task and the pane so later launches never route again", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: "auto" });
		const reason = { code: "lowest-short" as const, short: 20, nextShort: 60 };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: "acct-b",
			accountPick: { accountId: "acct-b", label: "B", reason },
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude", "claude-default", expect.anything(),
			expect.objectContaining({ accountId: "auto", autoRouting: expect.objectContaining({ reservationKey: "k" }) }),
		);
		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).toMatchObject({ accountId: "acct-b", accountPick: { reason } });
		expect(patch?.sessionState?.panes[0].accountId).toBe("acct-b");
	});

	it("waits for setup completion before opening the agent pane in blocking mode", async () => {
		process.env.SHELL = "/bin/zsh";
		const project = makeProject({
			setupScript: "bun install",
			...( { setupScriptLaunchMode: "blocking" } as any ),
		});
		const task = makeTask();
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);

		try {
			await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", true);

			const startupCall = writeSpy.mock.calls.find(([path]) => String(path).endsWith("-startup.sh"));
			const script = String(startupCall?.[1] ?? "");
			const setupIndex = script.indexOf(`'${process.env.SHELL}' '${process.env.DEV3_TEST_ROOT}/dev3-task-1-setup.sh'`);
			const splitIndex = script.indexOf("tmux split-window -d -v -b");

			expect(setupIndex).toBeGreaterThanOrEqual(0);
			expect(splitIndex).toBeGreaterThanOrEqual(0);
			expect(setupIndex).toBeLessThan(splitIndex);
		} finally {
			writeSpy.mockRestore();
		}
	});

	it("pre-registers the exact worktree as trusted before launching Codex", async () => {
		const project = makeProject();
		const task = makeTask();
		mockSpawnSync.mockReturnValue({
			exitCode: 0,
			stdout: new TextEncoder().encode("/usr/local/bin/codex\n"),
			stderr: new Uint8Array(),
		});
		(agents.resolveCommandForAgent as any).mockResolvedValueOnce({
			command: "codex",
			extraEnv: {},
			agent: { baseCommand: "codex" },
			config: {},
		});

		await launchTaskPty(project, task, "/tmp/codex-wt", "builtin-codex", "codex-default");

		expect((agents as any).ensureCodexTrust).toHaveBeenCalledWith("/tmp/codex-wt");
	});

	it("adds the Codex hook-trust flag only to the launched session", async () => {
		const project = makeProject();
		const task = makeTask();
		mockSpawnSync.mockReturnValue({
			exitCode: 0,
			stdout: new TextEncoder().encode("/usr/local/bin/codex\n"),
			stderr: new Uint8Array(),
		});
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		(agents.resolveCommandForAgent as any).mockResolvedValueOnce({
			command: "codex --model gpt-test -- 'Run the task'",
			extraEnv: {},
			agent: { baseCommand: "codex" },
			config: {},
		});
		vi.mocked(setupAgentHooks).mockResolvedValueOnce({ flag: "--dangerously-bypass-hook-trust" });

		try {
			await launchTaskPty(project, task, "/tmp/codex-wt", "builtin-codex", "codex-default");

			const runCall = privateScriptWrites().find(([path]) => path.endsWith("-run.sh"));
			expect(runCall?.[1] ?? "").toContain("codex --dangerously-bypass-hook-trust --model gpt-test -- 'Run the task'");
		} finally {
			writeSpy.mockRestore();
		}
	});

	it("throws without creating a PTY session when command resolution fails", async () => {
		const project = makeProject();
		const task = makeTask();
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("resolve boom"));

		await expect(
			launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default"),
		).rejects.toThrow("resolve boom");

		expect(pty.createSession).not.toHaveBeenCalled();
	});
});

describe("moveTaskToCustomColumn — resume logic", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });
		vi.mocked(git.createWorktree).mockReset();
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/new-wt", branchName: "dev3/resumed" } as any);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
	});

	it("resumes completed task when moved to custom column", async () => {
		const col = { id: "col-aaa", name: "Alpha", color: "#ff0000", llmInstruction: "" };
		const project = makeProject({ customColumns: [col] });
		const task = makeTask({ status: "completed", worktreePath: null, branchName: null, customColumnId: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(task);

		const result = await handlers.moveTaskToCustomColumn({ taskId: "task-1", projectId: "proj-1", customColumnId: "col-aaa" });

		expect(git.createWorktree).toHaveBeenCalledWith(project, task, undefined, undefined, { terminalAlive: expect.any(Function), filterRulesAt: expect.any(Function) });
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			status: "in-progress",
			worktreePath: "/tmp/new-wt",
			branchName: "dev3/resumed",
			customColumnId: "col-aaa",
			runtimeState: expect.objectContaining({ runtime: "running" }),
		}));
		expect(result.status).toBe("in-progress");
		expect(result.customColumnId).toBe("col-aaa");
	});
});

describe("reopening a completed task whose agent pane was moved to another tmux session", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });
		vi.mocked(git.createWorktree).mockReset().mockResolvedValue({ worktreePath: "/tmp/new-wt", branchName: "dev3/resumed" } as any);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
	});

	it("is refused, changing nothing, until that pane is closed", async () => {
		const project = makeProject();
		const extra = { agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: "s-extra", paneId: "%7", main: false };
		const task = makeTask({ status: "completed", worktreePath: null, branchName: null, sessionState: { panes: [{ ...extra, sessionId: "s-main", paneId: "%6", main: true }, extra] } });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(task);
		const listed = vi.spyOn(tmux, "listPanes").mockResolvedValue([{ paneId: "%7", panePid: 700, dead: false, sessionName: "mine", startCommand: `bash "${dev3TaskTempPath(task.id, "spawn-1.sh")}"` }] as never);
		const killed = vi.spyOn(tmux, "killPane");
		try {
			await expect(handlers.moveTask({ taskId: task.id, projectId: project.id, newStatus: "in-progress" })).rejects.toThrow(/another tmux session/);
			expect(data.updateTask).not.toHaveBeenCalled();
			expect(git.createWorktree).not.toHaveBeenCalled();
			expect(pty.createSession).not.toHaveBeenCalled();
			expect(killed).not.toHaveBeenCalled();
			// The agent-request dialog saves its picks before the move: refused before that too.
			await expect(launchTaskWithAgentChoice({ taskId: task.id, projectId: project.id, targetStatus: "in-progress", choice: { variants: [{ agentId: "agent-1", configId: "cfg-1" }], priority: "P0" } })).rejects.toThrow(/another tmux session/);
			expect(data.setTaskPriority).not.toHaveBeenCalled();
			expect(await data.getTask(project, task.id)).toEqual(task);

			// The user closed that pane: the same reopen goes through.
			listed.mockResolvedValue([]);
			await expect(handlers.moveTask({ taskId: task.id, projectId: project.id, newStatus: "in-progress" })).resolves.toMatchObject({ status: "in-progress" });
			expect(git.createWorktree).toHaveBeenCalledTimes(1);
		} finally {
			listed.mockRestore();
			killed.mockRestore();
		}
	});
});

// ================================================================
// checkOpenPRsForPromotion — PR detection poller
// ================================================================

describe("checkOpenPRsForPromotion", () => {
	beforeEach(() => {
		vi.mocked(data.loadProjects).mockReset();
		vi.mocked(data.loadTasks).mockReset();
		vi.mocked(data.updateTask).mockReset();
		vi.mocked(git.getCurrentBranch).mockReset().mockResolvedValue("dev3/my-feature");
		vi.mocked(git.getUnpushedCount).mockReset().mockResolvedValue(0);
		vi.mocked(git.isWorktreeDirty).mockReset().mockResolvedValue(false);
		vi.mocked(git.getHeadSha).mockReset().mockResolvedValue("head-sha");
		vi.mocked(git.getBranchStatus).mockReset().mockResolvedValue({ ahead: 2 } as any);
		vi.mocked(github.readTaskPullRequest).mockReset();
		_resetPRPollerState();
		_setScheduleRandomForTest(() => 0);
		setPushMessage(vi.fn());
	});

	function setup(taskOverrides?: Partial<Task>, projectOverrides?: Partial<Project>) {
		const project = makeProject(projectOverrides);
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", ...taskOverrides });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockImplementation(async (_project, taskId, updates) => ({ ...task, ...updates, id: taskId } as Task));
		return { project, task };
	}

	function answer(overrides: Record<string, unknown> = {}) {
		return { isGitHub: true, checkedAt: Date.now(), pr: {
			number: 42, url: "https://github.com/test/repo/pull/42", title: "Change", state: "OPEN",
			headRefName: "dev3/my-feature", headRefOid: "head-sha", isDraft: false, autoMergeRequest: null,
			mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", reviewDecision: null, author: null,
			statusCheckRollup: [], unresolvedCount: 0, ...overrides,
		} } as NonNullable<Awaited<ReturnType<typeof github.readTaskPullRequest>>>;
	}

	it("promotes an open non-draft PR and persists its status", async () => {
		const { project, task } = setup();
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
		await checkOpenPRsForPromotion();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, { status: "review-by-colleague" });
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prNumber: 42, prStatusCache: expect.objectContaining({ unresolvedCount: 0 }) }));
	});

	describe("the merge-completion offer hold for a watching agent", () => {
		const watched = { prNumber: 42, prWatches: [{ id: "w", until: "merged" as const, prNumber: 42, headSha: "head-sha", createdAt: "2026-10-22T10:00:00.000Z" }] };

		beforeEach(() => {
			vi.mocked(runPrWatches).mockClear();
			vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(false);
		});

		afterEach(() => {
			vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(false);
		});

		it("hands the watch whether the merged PR covers the head, and offers nothing while the hold lasts", async () => {
			setup(watched);
			vi.mocked(mergeOfferHeld).mockReturnValue(true);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
			const push = vi.fn(); setPushMessage(push);

			await checkOpenPRsForPromotion();

			expect(runPrWatches).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ state: "MERGED" }), expect.anything(), expect.anything(), true);
			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		});

		it("checks the hold against a fresh read of the task, not the poll's snapshot", async () => {
			const { task } = setup({ prNumber: 42 });
			vi.mocked(data.getTask).mockResolvedValue({ ...task, ...watched } as Task);
			vi.mocked(mergeOfferHeld).mockImplementation((t) => (t.prWatches?.length ?? 0) > 0);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
			const push = vi.fn(); setPushMessage(push);

			await checkOpenPRsForPromotion();

			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		});
	});

	it("does not promote a draft", async () => {
		const { project, task } = setup();
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ isDraft: true }));
		await checkOpenPRsForPromotion();
		expect(data.updateTask).not.toHaveBeenCalledWith(project, task.id, { status: "review-by-colleague" });
	});

	it("leaves a hibernated task in place and logs its deferred promotion once per hibernation, never as a move", async () => {
		const { project, task } = setup({ id: "hibernated-task", hibernated: true });
		let current: Task = task;
		vi.mocked(data.loadTasks).mockImplementation(async () => [current]);
		vi.mocked(data.getTask).mockImplementation(async () => current);
		const info = vi.spyOn(pollerLog, "info");
		// Earlier tests' detached work logs for their own task id; only this task's lines count.
		const messages = () => info.mock.calls
			.filter(([, fields]) => (fields as { taskId?: string } | undefined)?.taskId === task.id.slice(0, 8))
			.map(([message]) => message);
		const deferred = () => messages().filter((message) => message.includes("deferred until the task wakes")).length;
		const promoting = () => messages().filter((message) => message === "Open PR detected — promoting to review-by-colleague").length;
		const poll = (pr = answer()) => {
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(pr);
			return handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });
		};

		await poll();
		await poll();
		expect([deferred(), promoting()]).toEqual([1, 0]);
		expect(data.updateTask).not.toHaveBeenCalledWith(project, task.id, expect.objectContaining({ status: expect.anything() }));

		await poll(answer({ isDraft: true }));
		await poll();
		expect(deferred()).toBe(2);

		current = { ...task, hibernated: false };
		await poll();
		expect([deferred(), promoting()]).toEqual([2, 1]);
		info.mockRestore();
	});

	it.each([null, { pr: null, isGitHub: false, checkedAt: 0 }])("does not change tasks when GitHub returns %j", async (result) => {
		setup();
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(result);
		await checkOpenPRsForPromotion();
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("detects an auto-merged saved PR even after its remote branch disappears, once", async () => {
		const { project, task } = setup({ prNumber: 42 });
		vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
		const push = vi.fn(); setPushMessage(push);
		await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });
		await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });
		expect(push.mock.calls.filter(([message]) => message === "branchMerged")).toHaveLength(1);
	});

	it("reports unavailable without clearing the saved state", async () => {
		const { project, task } = setup({ prNumber: 42 });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(null);
		expect(await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id })).toEqual({ outcome: "unavailable" });
		expect(data.updateTask).not.toHaveBeenCalled();
	});
});

describe("PR detection poller resilience", () => {
	const never = <T,>() => new Promise<T>(() => {});

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		vi.mocked(data.loadProjects).mockReset();
		vi.mocked(data.loadTasks).mockReset();
		vi.mocked(data.updateTask).mockReset();
		vi.mocked(git.getCurrentBranch).mockReset().mockResolvedValue("dev3/my-feature");
		vi.mocked(git.getUnpushedCount).mockReset().mockResolvedValue(0);
		vi.mocked(git.isWorktreeDirty).mockReset().mockResolvedValue(false);
		vi.mocked(github.readTaskPullRequest).mockReset().mockImplementation(async () => ({ isGitHub: true, checkedAt: Date.now(), pr: {
			number: 42, url: "https://github.com/test/repo/pull/42", title: "Change", state: "OPEN",
			headRefName: "dev3/my-feature", headRefOid: "head-sha", isDraft: false, autoMergeRequest: null,
			mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", reviewDecision: null, author: null,
			statusCheckRollup: [], unresolvedCount: 0,
		} }) as NonNullable<Awaited<ReturnType<typeof github.readTaskPullRequest>>>);
		vi.mocked(pollerLog.info).mockClear();
		vi.mocked(pollerLog.warn).mockClear();
		vi.mocked(pollerLog.error).mockClear();
		_resetPRPollerState();
		_setScheduleRandomForTest(() => 0);
		setPushMessage(vi.fn());
	});

	afterEach(() => {
		_resetPRPollerState();
		vi.mocked(runPrWatches).mockImplementation(async () => undefined);
		vi.useRealTimers();
	});

	function setupTasks(...tasks: Partial<Task>[]) {
		const project = makeProject();
		const made = tasks.map((overrides, i) => makeTask({ id: `task-${i}`, status: "review-by-colleague", prNumber: 42, ...overrides }));
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue(made);
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockImplementation(async (_p, id) => made.find((t) => t.id === id)!);
		vi.mocked(data.updateTask).mockImplementation(async (_p, taskId, updates) => ({ ...made[0], ...updates, id: taskId } as Task));
		return { project, tasks: made };
	}

	const readPaths = () => vi.mocked(github.readTaskPullRequest).mock.calls.map((call) => call[1]);

	it("times out a hung task poll and still polls the tasks after it", async () => {
		setupTasks({ worktreePath: "/wt-hung" }, { worktreePath: "/wt-ok" });
		vi.mocked(git.getCurrentBranch).mockImplementation(async (path) => (path === "/wt-hung" ? never<string>() : "dev3/my-feature"));

		const tick = checkOpenPRsForPromotion();
		await vi.advanceTimersByTimeAsync(PR_TASK_POLL_TIMEOUT_MS);
		await tick;

		expect(readPaths()).toEqual(["/wt-ok"]);
		expect(pollerLog.warn).toHaveBeenCalledWith("PR check timed out for task", expect.objectContaining({ stage: "current-branch" }));
	});

	it("never runs two ticks at once, and the watchdog replaces a stalled one", async () => {
		const { project } = setupTasks({ worktreePath: "/wt" });
		vi.mocked(data.loadProjects).mockReturnValueOnce(never()).mockResolvedValue([project]);

		void runPRDetectionTick();
		vi.setSystemTime(Date.now() + 15_000);
		await runPRDetectionTick();
		expect(data.loadProjects).toHaveBeenCalledTimes(1);

		vi.setSystemTime(Date.now() + PR_TICK_STALL_MS);
		await runPRDetectionTick();
		expect(data.loadProjects).toHaveBeenCalledTimes(2);
		expect(pollerLog.error).toHaveBeenCalledWith("PR detection tick stalled; starting a fresh one", expect.objectContaining({ stage: "load-projects" }));
		expect(readPaths()).toEqual(["/wt"]);
	});
});
// ================================================================
// getChangelogs
// ================================================================

describe("startMergeDetectionPoller / stopMergeDetectionPoller", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		stopMergeDetectionPoller();
		_resetMergePollerState();
		// Simulate the user actively viewing this project's board so the poller
		// runs at the full per-tick cadence (off-screen projects are throttled).
		setAppForeground(true);
		setActiveContext({ projectId: "proj-1", taskId: null });
		// Zero jitter so per-task scheduling is deterministic in tests.
		_setScheduleRandomForTest(() => 0);
		vi.mocked(git.getHeadSha).mockResolvedValue("abc123");
		// clearAllMocks does not reset implementations left by earlier describe
		// blocks (e.g. isWorktreeDirty -> true), so pin a clean worktree here.
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(false);
		vi.mocked(data.updateTask).mockImplementation(async (_project: Project, taskId: string, patch: Partial<Task>) => (
			makeTask({ ...patch, id: taskId })
		));
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
	});

	afterEach(() => {
		stopMergeDetectionPoller();
		_resetMergePollerState();
		setAppForeground(false);
		setActiveContext({ projectId: null, taskId: null });
		vi.mocked(data.updateTask).mockReset();
		vi.useRealTimers();
	});

	it("does not stack intervals when called multiple times", () => {
		const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
		const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

		startMergeDetectionPoller();
		startMergeDetectionPoller();
		startMergeDetectionPoller();

		// Each start clears the previous, so setInterval called 3 times, clearInterval called 3 times (once per start)
		expect(setIntervalSpy).toHaveBeenCalledTimes(3);
		// First call: stop before start (no-op since null), second: clears first, third: clears second
		expect(clearIntervalSpy).toHaveBeenCalledTimes(2);

		setIntervalSpy.mockRestore();
		clearIntervalSpy.mockRestore();
	});

	it("does not offer a merged branch while a watching agent handles it, and offers it after the hold", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-colleague", worktreePath: "/tmp/test-worktree", branchName: "dev3/task-test" });
		const push = vi.fn();
		vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(true);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());

		vi.mocked(mergeOfferHeld).mockReturnValue(false);
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ taskId: task.id }));
		vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(false);
	});

	it("holds notice-only branchMerged pushes while Focus Mode is on and delivers once when it ends", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/test-worktree", branchName: "dev3/task-test" });
		const push = vi.fn();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first", suggestCompletingTasksAfterMerge: false } as any);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);
		setFocusMode(true);

		try {
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());

			setFocusMode(false);
			const delivered = push.mock.calls.filter(([message]) => message === "branchMerged");
			expect(delivered).toHaveLength(1);
			expect(delivered[0][1]).toMatchObject({ taskId: task.id, shouldPrompt: false, shouldNotify: true });
		} finally {
			_resetWatchedNotificationState();
		}
	});

	it("drops a held branchMerged notice if its task is deleted before Focus Mode ends", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/test-worktree", branchName: "dev3/task-test" });
		const push = vi.fn();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first", suggestCompletingTasksAfterMerge: false } as any);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);
		setFocusMode(true);

		try {
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());

			await handlers.deleteTask({ taskId: task.id, projectId: project.id });
			setFocusMode(false);
			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		} finally {
			_resetWatchedNotificationState();
		}
	});

	it("stays quiet for a task the user pulled back out of Completed on the same merged head", async () => {
		const project = makeProject();
		const dismissedAt = new Date().toISOString();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			// What the reopen writes: this head was already answered.
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:abc123",
				promptedAt: dismissedAt,
				dismissedAt,
				precise: true,
			},
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	// A review task (`dev3 task create --pr N`) sits on the reviewed PR's head, and
	// its agent renames the branch: the base is then a different name with the same
	// commits, so every git check reads the empty review branch as merged.
	describe("a review task follows the PR it reviews", () => {
		const REVIEW_BRANCH = "chore/dev3-review-pr-2672";
		function reviewTask(overrides: Partial<Task> = {}): Task {
			return makeTask({
				status: "review-by-user",
				worktreePath: "/tmp/test-worktree",
				taskType: "pr-review",
				foreignCode: true,
				existingBranch: "origin/fix/harness-idle-flake",
				baseBranch: "fix/harness-idle-flake",
				branchName: REVIEW_BRANCH,
				reviewedPr: { number: 2672, url: "https://github.com/o/r/pull/2672" },
				...overrides,
			});
		}
		function mockEmptyBranchThatLooksMerged(task: Task) {
			vi.mocked(data.loadProjects).mockResolvedValue([makeProject({ defaultBaseBranch: "main" })]);
			vi.mocked(data.loadTasks).mockResolvedValue([task]);
			vi.mocked(git.fetchOrigin).mockResolvedValue(true);
			vi.mocked(git.getCurrentBranch).mockResolvedValue(REVIEW_BRANCH);
			vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
			vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
			vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(true);
			// HEAD is the PR's head commit: nothing of its own.
			vi.mocked(git.isRefMergedInto).mockResolvedValue(true);
		}
		const prState = (state: string) => ({ state, headRefName: "fix/harness-idle-flake", title: "Hold the wall deadline", headRefOid: "abc123" });

		afterEach(() => {
			vi.mocked(github.getPullRequestSnapshot).mockReset().mockResolvedValue(null);
			vi.mocked(git.isRefMergedInto).mockReset().mockResolvedValue(false);
		});

		it("never reads its empty review branch as merged while the reviewed PR is open", async () => {
			const task = reviewTask();
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("OPEN"));
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
			expect(git.isContentMergedInto).not.toHaveBeenCalled();
			expect(github.getPullRequestSnapshot).toHaveBeenCalledWith(expect.anything(), "/tmp/test-worktree", 2672);
		});
	});

	it("does not notify again for the same branch head after the prompt was reserved", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:abc123",
				promptedAt: "2026-05-09T08:00:00.000Z",
				dismissedAt: "2026-05-09T08:01:00.000Z",
				precise: true,
			},
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		vi.mocked(git.getHeadSha).mockResolvedValue("abc123");
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("never re-prompts a precise prompt the user dismissed, even after the retry window", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:abc123",
				promptedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
				dismissedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
				precise: true,
			},
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	it("does not prompt when the remote branch is gone and GitHub has no matching merged PR", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(false);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	it("does not prompt when the task's PR merged but the branch has new commits of its own", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			prNumber: 1077,
			prUrl: "https://gh/pr/1077",
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(false);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 2, behind: 4, baseUnreachable: false });
		vi.mocked(github.isPullRequestMerged).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		expect(github.isPullRequestMerged).not.toHaveBeenCalled();
	});

	it("does not prompt or reserve while the worktree is dirty, then prompts once clean", async () => {
		// The popup claims "no changes left" — a dirty worktree means changes
		// DO remain, and completing the task would destroy them.
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		expect(data.updateTask).not.toHaveBeenCalled();

		vi.mocked(git.isWorktreeDirty).mockResolvedValue(false);
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ taskId: task.id }));
	});
});

describe("listPendingMergeOffers (replay after a reload)", () => {
	const FINGERPRINT = "v1:dev3/task-test:abc123";
	let project: Project;

	function offeredTask(overrides: Partial<Task> = {}): Task {
		return makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: { fingerprint: FINGERPRINT, promptedAt: "2026-06-01T08:00:00.000Z", dismissedAt: null, precise: true },
			...overrides,
		});
	}

	async function reserve(task: Task) {
		vi.mocked(data.getTask).mockResolvedValue({ ...task, mergeCompletionPrompt: undefined });
		await handlers.prepareMergeCompletionPrompt({ taskId: task.id, projectId: project.id, fingerprint: FINGERPRINT });
	}

	beforeEach(() => {
		vi.clearAllMocks();
		_resetMergePollerState();
		project = makeProject();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.updateTask).mockImplementation(async (_p: Project, _id: string, patch: Partial<Task>) => makeTask(patch));
		vi.mocked(git.getHeadSha).mockResolvedValue("abc123");
		vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(false);
	});

	afterEach(() => {
		_resetMergePollerState();
	});

	it("drops the offer once new commits move the head", async () => {
		const task = offeredTask();
		await reserve(task);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.getHeadSha).mockResolvedValue("def456");
		expect(await handlers.listPendingMergeOffers()).toEqual([]);
	});

	it("returns nothing while Focus Mode or immersive fullscreen holds notifications back, and skips silenced projects", async () => {
		const task = offeredTask();
		await reserve(task);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		setFocusMode(true);
		try {
			expect(await handlers.listPendingMergeOffers()).toEqual([]);
			setFocusMode(false);
			expect(await handlers.listPendingMergeOffers()).toHaveLength(1);

			setTerminalFocus(true);
			expect(await handlers.listPendingMergeOffers()).toEqual([]);
			setTerminalFocus(false);

			setStreamerPrivacy({ streamerMode: true, sensitiveProjectIds: [project.id] });
			expect(await handlers.listPendingMergeOffers()).toEqual([]);
		} finally {
			setStreamerPrivacy({ streamerMode: false, sensitiveProjectIds: [] });
			_resetWatchedNotificationState();
		}
	});

	it("holds non-forced prepareMergeCompletionPrompt notice during Focus Mode and flushes once", async () => {
		const push = vi.fn();
		setPushMessage(push);
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/test-worktree", branchName: "dev3/task-test" });
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first", suggestCompletingTasksAfterMerge: false } as any);
		vi.mocked(data.getTask).mockResolvedValue(task);
		setFocusMode(true);
		try {
			const res = await handlers.prepareMergeCompletionPrompt({ taskId: task.id, projectId: project.id, fingerprint: FINGERPRINT });
			expect(res).toMatchObject({ shouldPrompt: false, shouldNotify: false });
			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());

			setFocusMode(false);
			const delivered = push.mock.calls.filter(([message]) => message === "branchMerged");
			expect(delivered).toHaveLength(1);
			expect(delivered[0][1]).toMatchObject({ taskId: task.id, shouldPrompt: false, shouldNotify: true });
		} finally {
			_resetWatchedNotificationState();
		}
	});
});

describe("prepareMergeCompletionPrompt (force re-check)", () => {
	const FINGERPRINT = "v1:dev3/task-test:abc123";
	let project: Project;

	function dismissedTask(): Task {
		return makeTask({
			status: "review-by-user",
			mergeCompletionPrompt: {
				fingerprint: FINGERPRINT,
				promptedAt: "2026-06-01T08:00:00.000Z",
				dismissedAt: "2026-06-01T08:01:00.000Z",
				precise: true,
			},
		});
	}

	beforeEach(() => {
		vi.clearAllMocks();
		_resetMergePollerState();
		project = makeProject();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockImplementation(async (_p: Project, _id: string, patch: Partial<Task>) => makeTask(patch));
		vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(false);
	});

	afterEach(() => {
		_resetMergePollerState();
	});

	it("re-offers a dismissed precise head when force is set (user clicked git refresh)", async () => {
		vi.mocked(data.getTask).mockResolvedValue(dismissedTask());
		const res = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
			force: true,
		});
		expect(res.shouldPrompt).toBe(true);
		// The forced reservation clears the prior dismissal so the popup can show.
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			mergeCompletionPrompt: {
				fingerprint: FINGERPRINT,
				promptedAt: expect.any(String),
				dismissedAt: null,
				precise: true,
			},
		});
	});
});

describe("setTaskCompletionOwner", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		_resetMergePollerState();
	});

	async function ownerPatch(task: Task, owner: "dev3" | "user" | "agent") {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(task);
		await handlers.setTaskCompletionOwner({ taskId: task.id, projectId: project.id, owner });
		return vi.mocked(data.updateTask).mock.calls[0]?.[2];
	}

	it("withdraws the opt-in when the user takes completion back", async () => {
		expect(await ownerPatch(makeTask({ selfCompletion: true }), "user")).toEqual(
			expect.objectContaining({ selfCompletion: false, manualCompletion: true }),
		);
	});
});

// ================================================================
// renameBuiltinColumn
// ================================================================

// ---- resolveBinaryPath ----

describe("resolveBinaryPath", () => {
	beforeEach(() => {
		mockSpawnSync.mockReset();
		vi.mocked(existsSync).mockReset().mockReturnValue(false);
		vi.mocked(statSync).mockReset().mockReturnValue({ isFile: () => true, mode: 0o755 } as any);
		vi.mocked(accessSync).mockReset().mockImplementation(() => undefined);
	});

	it("rejects an existing directory configured as a custom binary path", () => {
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isDirectory: () => true, isFile: () => false, size: 0 } as any);
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });

		const result = resolveBinaryPath("tmux", "/Users/tester");

		expect(result.customPathError).toBe(true);
		expect(result.resolvedPath).toBeUndefined();
	});
});

// ---- bundledTmuxCandidates (decisions/137) ----

// ---- checkAgentAvailability ----

describe("checkAgentAvailability", () => {
	beforeEach(() => {
		mockSpawnSync.mockReset();
		vi.mocked(existsSync).mockReset().mockReturnValue(false);
		vi.mocked(statSync).mockReset().mockReturnValue({ isFile: () => true, mode: 0o755 } as any);
		vi.mocked(accessSync).mockReset().mockImplementation(() => undefined);
		vi.mocked(agents.getAllAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude", isDefault: true, configurations: [], installCommand: "brew install claude-code" },
			{ id: "builtin-codex", name: "Codex", baseCommand: "codex", isDefault: true, configurations: [], installCommand: "npm install -g @openai/codex" },
			{ id: "builtin-gemini", name: "Gemini", baseCommand: "gemini", isDefault: true, configurations: [], installCommand: "npm install -g @anthropic-ai/gemini-cli" },
			{ id: "builtin-cursor", name: "Cursor Agent", baseCommand: "agent", isDefault: true, configurations: [], installCommand: "npm install -g @anthropic-ai/cursor-agent" },
		]);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		});
		vi.mocked(saveSettings).mockResolvedValue(undefined);
	});

	it("never auto-saves over a user-chosen path", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude", isDefault: true, configurations: [] },
		] as any);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentCustomBinaryPaths: { "builtin-claude": "/opt/wrappers/claude-wrapper" },
			agentBinaryPaths: { "builtin-claude": "/opt/wrappers/claude-wrapper" },
		});
		// The bare command resolves too — the wrapper must still win, and the
		// PATH hit must not be written over the user's entry.
		vi.mocked(existsSync).mockImplementation((path) =>
			String(path) === "/opt/wrappers/claude-wrapper" || String(path) === "/usr/local/bin/claude",
		);
		mockSpawnSync.mockImplementation((args: string[]) => {
			if (args[0] === "which" && args[1] === "claude") {
				return { exitCode: 0, stdout: new TextEncoder().encode("/usr/local/bin/claude") };
			}
			return { exitCode: 1, stdout: null };
		});

		vi.mocked(saveSettings).mockClear();
		const results = await handlers.checkAgentAvailability();
		expect(results.find((r) => r.agentId === "builtin-claude")?.resolvedPath).toBe("/opt/wrappers/claude-wrapper");
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("reports a broken custom path as an error and does not look for the system binary or cache it", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude", isDefault: true, configurations: [] },
		] as any);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentCustomBinaryPaths: { "builtin-claude": "/opt/wrappers/gone" },
			strictAgentCustomBinaryPaths: { "builtin-claude": "/opt/wrappers/gone" },
		});
		// The system claude exists on PATH; the broken custom path must not fall back to it.
		vi.mocked(existsSync).mockImplementation((path) => String(path) === "/usr/local/bin/claude");
		mockSpawnSync.mockImplementation((args: string[]) => {
			if (args[0] === "which" && args[1] === "claude") {
				return { exitCode: 0, stdout: new TextEncoder().encode("/usr/local/bin/claude") };
			}
			return { exitCode: 1, stdout: null };
		});

		vi.mocked(saveSettings).mockClear();
		const claude = (await handlers.checkAgentAvailability()).find((r) => r.agentId === "builtin-claude");
		expect(claude?.installed).toBe(false);
		expect(claude?.resolvedPath).toBeUndefined();
		expect(claude?.customPathError).toBe(true);
		expect(claude?.customPath).toBe("/opt/wrappers/gone");
		expect(saveSettings).not.toHaveBeenCalled();
	});
});

// ---- setAgentBinaryPath ----

describe("setAgentBinaryPath", () => {
	beforeEach(() => {
		vi.mocked(existsSync).mockReset().mockReturnValue(true);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		});
		vi.mocked(saveSettings).mockResolvedValue(undefined);
	});

	it("rejects a file that is not executable without saving it", async () => {
		vi.mocked(accessSync).mockImplementationOnce(() => { throw new Error("EACCES"); });
		vi.mocked(saveSettings).mockClear();
		await expect(handlers.setAgentBinaryPath({ agentId: "builtin-claude", path: "/opt/wrappers/plain.txt" }))
			.rejects.toThrow("File is not executable");
		expect(saveSettings).not.toHaveBeenCalled();
	});
});

describe("clearAgentBinaryPath", () => {
	it("drops the custom path and the cache copy it wrote, and keeps other agents", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentCustomBinaryPaths: { "builtin-claude": "/opt/w/claude", "builtin-codex": "/opt/w/codex" },
			strictAgentCustomBinaryPaths: { "builtin-claude": "/opt/w/claude", "builtin-codex": "/opt/w/codex" },
			agentBinaryPaths: { "builtin-claude": "/opt/w/claude", "builtin-codex": "/auto/codex" },
		});
		vi.mocked(saveSettings).mockClear();
		await handlers.clearAgentBinaryPath({ agentId: "builtin-claude" });
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			agentCustomBinaryPaths: { "builtin-codex": "/opt/w/codex" },
			strictAgentCustomBinaryPaths: { "builtin-codex": "/opt/w/codex" },
			agentBinaryPaths: { "builtin-codex": "/auto/codex" },
		}));
	});
});

// ---- triggerColumnAgentIfNeeded ----

describe("triggerColumnAgentIfNeeded", () => {
	function makeProcMock() {
		return {
			stdout: new Response("%1").body,
			stderr: new Response("").body,
			exited: Promise.resolve(0),
		};
	}

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.getTask).mockReset();
		vi.mocked(data.updateTask).mockReset();
		mockSpawn.mockReturnValue(makeProcMock());
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("") });
		vi.mocked(repoConfig.resolveProjectConfig).mockImplementation(async (project) => project);
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValue({
			command: "claude 'review prompt'",
			agent: { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [], defaultConfigId: "" } as any,
			config: undefined,
			extraEnv: {},
			agentFamily: undefined,
			launchModel: undefined,
		});
	});

	it("uses DEFAULT_REVIEW_PROMPT when builtinColumnAgents has empty prompt", async () => {
		const project = makeProject({
			builtinColumnAgents: {
				"review-by-ai": { agentId: "builtin-claude", configId: "claude-bypass-sonnet", prompt: "" },
			},
		});
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });

		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude",
			"claude-bypass-sonnet",
			expect.objectContaining({
				taskDescription: expect.stringContaining("Review all changes on this branch"),
			}),
			expect.anything(),
		);
	});

	// A native task has no tmux session, so the review agent must reach a real pane
	// of the task's own terminal and nothing else.
	describe("on a native task", () => {
		const nativeTask = () => makeTask({
			status: "review-by-ai",
			worktreePath: "/tmp/wt",
			terminalBackend: "native",
		} as any);

		beforeEach(() => {
			mockNativePanes.nativeTaskPanesState.mockResolvedValue({
				taskId: "task-1",
				panes: [{ paneId: "pane-1", sessionId: "s1", hostPid: 1, shellPid: 2, cols: 80, rows: 24, alive: true }],
				layout: null,
				activePaneId: "pane-1",
			} as any);
			mockNativePanes.nativeTaskPaneCommands.mockResolvedValue([]);
			mockNativePanes.nativeTaskPaneLayout.mockResolvedValue(createSplitTree() as any);
			mockNativePanes.splitNativeTaskPane.mockResolvedValue({ paneId: "pane-2", state: null } as any);
		});

		// clearAllMocks only clears calls; these doubles are shared with every other
		// suite in this file, so their implementations must be handed back.
		afterEach(() => {
			mockNativePanes.nativeTaskPanesState.mockReset();
			mockNativePanes.nativeTaskPaneCommands.mockReset();
			mockNativePanes.nativeTaskPaneLayout.mockReset();
			mockNativePanes.splitNativeTaskPane.mockReset();
			mockNativePanes.closeNativeTaskPane.mockReset();
		});

		it("replaces the pane a previous activation owns, so two clicks cannot yield two agents", async () => {
			const project = makeProject();
			vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
			const task = nativeTask();
			// The pane set answers honestly: the pane is there until it is closed, and
			// gone afterwards. A static list would let a launch pass without the close
			// ever having worked.
			const owned = new Set(["pane-9"]);
			mockNativePanes.nativeTaskPaneCommands.mockImplementation(async () =>
				[...owned].map((paneId) => ({
					paneId,
					sessionId: `s-${paneId}`,
					command: ["/bin/bash", dev3TaskTempPath(task.id, "col-agent.sh")],
					shellPid: 3,
					alive: true,
				})) as any,
			);
			mockNativePanes.closeNativeTaskPane.mockImplementation(async (_taskId: any, paneId: any) => {
				owned.delete(paneId);
				return { sessionTornDown: false, state: { taskId: task.id, panes: [], layout: null, activePaneId: "pane-1" } } as any;
			});

			await triggerColumnAgentIfNeeded("review-by-ai", project, task);

			expect(mockNativePanes.closeNativeTaskPane).toHaveBeenCalledWith(task.id, "pane-9");
			expect(mockNativePanes.splitNativeTaskPane).toHaveBeenCalledTimes(1);
		});

		it("refuses to launch when a pane it must replace cannot be closed", async () => {
			const project = makeProject();
			vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
			const task = nativeTask();
			mockNativePanes.nativeTaskPaneCommands.mockResolvedValue([
				{ paneId: "pane-9", sessionId: "s9", command: ["/bin/bash", dev3TaskTempPath(task.id, "col-agent.sh")], shellPid: 3, alive: true },
			] as any);
			mockNativePanes.closeNativeTaskPane.mockRejectedValue(new Error("host refused to close the pane"));
			mockTaskWrites(task);
			const push = vi.fn();
			setPushMessage(push);

			await triggerColumnAgentIfNeeded("review-by-ai", project, task);

			// No second agent, and the user is told rather than left with one stale pane.
			expect(mockNativePanes.splitNativeTaskPane).not.toHaveBeenCalled();
			const payload = push.mock.calls.find((call) => call[0] === "columnAgentFailed")?.[1];
			expect(String(payload.error)).toContain("could not close the columnAgent pane");
		});
	});
});

// ================================================================
// notifyWatchedTaskStatusChange
// ================================================================

describe("notifyWatchedTaskStatusChange", () => {
	beforeEach(() => {
		vi.mocked(Utils.showNotification).mockClear();
		_resetWatchedNotificationState();
	});

	it("calls Utils.showNotification when task is watched and status changed", () => {
		const task = makeTask({ watched: true, seq: 42, customTitle: "Fix bug" });
		notifyWatchedTaskStatusChange(task, "in-progress", "review-by-user", "MyProject");

		expect(Utils.showNotification).toHaveBeenCalledWith({
			title: "#42 Fix bug",
			body: "In Progress → Review By User",
			subtitle: "MyProject",
			silent: true,
		});
	});
});

// ================================================================
// toggleTaskWatch handler
// ================================================================

describe("setTaskForeignCode", () => {
	const push = vi.fn();

	beforeEach(() => {
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.updateTask).mockReset();
		push.mockClear();
		setPushMessage(push);
	});

	// The user owning a reviewed branch's config is allowed — the handler persists
	// the decision and pushes it, it never second-guesses the caller.
	it("clears the flag and pushes the updated task", async () => {
		const project = makeProject();
		const task = makeTask({ foreignCode: false });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockResolvedValue(task);

		const result = await handlers.setTaskForeignCode({ taskId: "task-1", projectId: project.id, foreignCode: false });

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { foreignCode: false });
		expect(result.foreignCode).toBe(false);
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task });
	});
});

// ================================================================
// createTask — foreignCode provenance
// ================================================================

describe("createTask foreignCode", () => {
	beforeEach(() => {
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.addTask).mockReset();
		vi.mocked(git.isForeignBranchRef).mockReset();
		vi.mocked(git.isForeignBranchRef).mockResolvedValue(false);
	});

	it("marks a task started on a foreign ref", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null, foreignCode: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);
		vi.mocked(git.isForeignBranchRef).mockResolvedValue(true);

		await handlers.createTask({ projectId: project.id, description: "Review the PR", existingBranch: "yanive/feat/x" });

		expect(git.isForeignBranchRef).toHaveBeenCalledWith(project.path, "yanive/feat/x");
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			"Review the PR",
			"todo",
			expect.objectContaining({ existingBranch: "yanive/feat/x", foreignCode: true }),
		);
	});
});

// ================================================================
// createTask — a review task's identity on the board
// ================================================================

describe("handlers.createPullRequest", () => {
	useAutoClock();
	/**
	 * The guarded sends this handoff performed. One stage is ONE `if-shell` command
	 * list, so counting these counts stages that actually reached the server.
	 */
	function guardedSends() {
		return mockSpawn.mock.calls
			.map((c) => c[0] as string[])
			.filter((args) => args.includes("if-shell"));
	}

	/**
	 * The literal text one guarded send put into the pane. Text rides a tmux paste buffer,
	 * so reading it back means resolving each `paste-buffer -b <name>` against the
	 * `set-buffer` that loaded it.
	 */
	function typedText(args: string[] | undefined): string {
		const loaded = new Map(
			mockSpawn.mock.calls
				.map((c) => c[0] as string[])
				.filter((argv) => argv[3] === "set-buffer")
				.map((argv) => [argv[5] as string, argv[7] as string] as const),
		);
		return [...(args?.join(" ") ?? "").matchAll(/paste-buffer -d -p -r -b (\S+)/g)]
			.map((match) => loaded.get(match[1] as string) ?? "")
			.join("");
	}

	/**
	 * A tmux server whose live panes are `panes`, all in the task's own session, with
	 * `active` focused. Pane RESOLUTION and the seam's SIGHTING are both `list-panes`
	 * and are told apart by the sighting's generation-token field.
	 */
	function tmuxWithLivePanes(panes: string[] = ["%3"], active = panes[0]): void {
		mockSpawn.mockImplementation((args: string[]) => {
			const argv = args.join(" ");
			const sighting = argv.includes("@dev3_server_token");
			return {
				stdout: args.includes("display-message")
					? `${active}\n`
					: args.includes("list-panes")
						? panes.map((p) => (sighting ? `${p}\t0\tsrv-token-1\tdev3-task-1` : p)).join("\n") + "\n"
						: args.includes("if-shell")
							? "dev3-pane-input-sent\n"
							: "",
				stderr: "",
				exited: Promise.resolve(0),
			};
		});
	}

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("refuses for a foreign-code task", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree", foreignCode: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.createPullRequest({ taskId: "task-1", projectId: project.id }),
		).rejects.toThrow(/not yours/);
	});

	// `dev3 pr create` pushes the branch and opens the pull request itself. Naming the
	// raw commands as well invites the agent to do it by hand, which is how the footer
	// used to be pasted with somebody else's task id.
	it("hands over the dev3 command and tells the agent not to run git push / gh itself", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		const prompt = typedText(guardedSends()[0]);
		expect(prompt).toContain("dev3 pr create");
		expect(prompt).toContain("do not run git push or gh pr create yourself");
	});

	it("does not enable auto-merge in the default prompt", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		expect(typedText(guardedSends()[0])).not.toContain("--auto-merge");
	});

	it("reports a proven no-pane as not-delivered, and sends nothing", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockSpawn.mockImplementation(() => ({
			stdout: "",
			stderr: "",
			exited: Promise.resolve(0),
		}));

		const result = await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });
		expect(result.delivery.status).toBe("not-delivered");
		expect(guardedSends()).toHaveLength(0);
	});

	// With two or more agent panes the target is ambiguous — but a focused SHELL
	// never wins it: tmux reports the send as delivered and the agent sees nothing.
	it("routes to a live agent pane, not the focused shell, when there are two agent panes", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "task-1",
			worktreePath: "/tmp/test-worktree",
			sessionState: {
				panes: [
					{ paneId: "%5", agentCmd: "claude", sessionId: null, agentId: null, configId: null },
					{ paneId: "%7", agentCmd: "codex", sessionId: null, agentId: null, configId: null },
				],
			},
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes(["%3", "%5", "%7"], "%3");

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		expect(guardedSends()[0]?.join(" ")).toMatch(/paste-buffer -d -p -r -b \S+ -t %5/);
	});
});

// handlers.openInApp — launching external editors / Finder.
// Issue: Zed launched via `open -a Zed` reuses its window and swaps the
// project, so worktree B replaces worktree A. The Zed CLI's `-n` flag is
// required to give each worktree its own window.
describe("handlers.openInApp", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(loadSettings).mockResolvedValue({ externalApps: [{ id: "custom-fork", name: "Fork", macAppName: "Fork" }] } as any);
	});

	it("rejects relative paths and path traversal", async () => {
		await expect(
			handlers.openInApp({ appId: "zed", path: "relative/path" }),
		).rejects.toThrow("Invalid path");
		await expect(
			handlers.openInApp({ appId: "zed", path: "/tmp/../etc/passwd" }),
		).rejects.toThrow("Invalid path");
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	// Only a known id launches anything: an app name, a path or an unknown id is refused before any spawn.
	it.each([
		["an unknown id", "not-an-app"],
		["an absolute path", "/Applications/Calculator.app"],
		["a path-like name", "../evil"],
	])("refuses %s without spawning", async (_what, appId) => {
		await expect(handlers.openInApp({ appId, path: "/tmp/work" })).rejects.toThrow("Unknown app");
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	// An older dev3 on the machine writes settings.json without checking these, so launch filters them again.
	it.each([
		["a path", { id: "sneaky", name: "Sneaky", macAppName: "/tmp/evil.app" }],
		["an option", { id: "sneaky", name: "Sneaky", macAppName: "-n" }],
		["a control character", { id: "sneaky", name: "Sneaky", macAppName: "Fork\n" }],
	])("refuses a stored user app whose app name is %s", async (_what, app) => {
		vi.mocked(loadSettings).mockResolvedValue({ externalApps: [app] } as any);
		await expect(handlers.openInApp({ appId: "sneaky", path: "/tmp/work" })).rejects.toThrow("Unknown app");
		expect(mockSpawn).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// handlers.saveAgents
// ---------------------------------------------------------------------------

// ================================================================
// Missing-worktree precondition (Seq 2003 review 2003-004/005): tmux starts a
// missing cwd in $HOME, so each launcher must refuse BEFORE any trust write or spawn.
// ================================================================

describe("launchers refuse a missing worktree before touching anything", () => {
	const passthrough = (_project: unknown, path: string | null | undefined) => path ?? "";
	function missing(): void {
		vi.mocked(workspaceGuard.assertTaskWorkspacePresent).mockImplementation((_project, path) => {
			throw new workspaceGuard.TaskWorkspaceUnavailableError("missing", String(path));
		});
	}
	beforeEach(() => {
		vi.clearAllMocks();
		missing();
	});
	afterEach(() => {
		vi.mocked(workspaceGuard.assertTaskWorkspacePresent).mockImplementation(passthrough);
	});

	function stub(task: Task): Project {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		return project;
	}

	it.each([
		["a stored session (would offer resume)", { panes: [{ agentCmd: "claude", sessionId: "s1", agentId: "a", configId: "c" }] }],
	])("getPtyUrl with %s: no restore, no launch", async (_label, sessionState) => {
		stub(makeTask({ status: "in-progress", worktreePath: "/tmp/gone", sessionState }));
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		await expect(handlers.getPtyUrl({ taskId: "task-1" })).rejects.toThrow(workspaceGuard.TaskWorkspaceUnavailableError);
		expect(pty.createSession).not.toHaveBeenCalled();
		expect(agents.ensureClaudeTrust).not.toHaveBeenCalled();
	});

	it("runDevServer: the devScript never starts", async () => {
		stub(makeTask({ status: "in-progress", worktreePath: "/tmp/gone" }));
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue({ ...makeProject(), devScript: "bun run dev" } as never);
		await expect(handlers.runDevServer({ taskId: "task-1", projectId: "proj-1" })).rejects.toThrow(/worktree is missing/);
		expect(mockSpawn.mock.calls.some(([cmd]) => Array.isArray(cmd) && cmd.includes("new-session"))).toBe(false);
	});

	it("spawnAgentInTask: no agent pane, no trust write", async () => {
		stub(makeTask({ id: "abcd1234-full-id", status: "in-progress", worktreePath: "/tmp/gone" }));
		await expect(handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: null }))
			.rejects.toThrow(workspaceGuard.TaskWorkspaceUnavailableError);
		expect(agents.ensureClaudeTrust).not.toHaveBeenCalled();
		expect(mockSpawn.mock.calls.some(([cmd]) => Array.isArray(cmd) && cmd.includes("split-window"))).toBe(false);
	});
});

describe("handlers.getUpdateRestartContext", () => {
	beforeEach(() => vi.clearAllMocks());

	it("counts only tasks with an agent working right now", async () => {
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockResolvedValue([
			makeTask({ id: "live", status: "in-progress" }),
			makeTask({ id: "review", status: "review-by-ai" }),
			makeTask({ id: "asleep", status: "in-progress", hibernated: true }),
			makeTask({ id: "waiting", status: "user-questions" }),
			makeTask({ id: "exited", status: "in-progress", worktreePath: "/wt", runtimeState: { runtime: "running", updatedAt: 1 }, agentExitedAt: "2026-11-13T10:00:00.000Z" }),
		]);

		const result = await handlers.getUpdateRestartContext();

		expect(result.workingTasks).toBe(2);
	});
});

// The double dialog: an agent asks to complete its task (parked in Has Questions,
// a merge-eligible column) and dev3 detects the merge of the same task. One
// question per task: the agent's ask, which a CLI waits on, absorbs the merge offer.
describe("a pending agent completion ask absorbs the merge offer", () => {
	const FINGERPRINT = "v1:dev3/task-test:abc123";
	let agentRequests: typeof import("../agent-requests");
	let activities: typeof import("../lifecycle/activities");

	beforeAll(async () => {
		agentRequests = await import("../agent-requests");
		activities = await import("../lifecycle/activities");
	});

	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		stopMergeDetectionPoller();
		_resetMergePollerState();
		agentRequests._resetAgentRequestsForTests();
		setAppForeground(true);
		setActiveContext({ projectId: "proj-1", taskId: null });
		_setScheduleRandomForTest(() => 0);
		vi.mocked(mergeOfferHeld).mockReset().mockReturnValue(false);
		vi.mocked(git.getHeadSha).mockResolvedValue("abc123");
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(false);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.updateTask).mockImplementation(async (_project: Project, taskId: string, patch: Partial<Task>) => (
			makeTask({ status: "user-questions", ...patch, id: taskId })
		));
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
	});

	afterEach(() => {
		stopMergeDetectionPoller();
		_resetMergePollerState();
		agentRequests._resetAgentRequestsForTests();
		setAppForeground(false);
		setActiveContext({ projectId: null, taskId: null });
		vi.mocked(data.updateTask).mockReset();
		vi.useRealTimers();
	});

	function parked(overrides: Partial<Task> = {}): Task {
		return makeTask({ status: "user-questions", worktreePath: "/tmp/test-worktree", branchName: "dev3/task-test", ...overrides });
	}

	function branchMergedPushes(push: ReturnType<typeof vi.fn>) {
		return push.mock.calls.filter(([message]) => message === "branchMerged");
	}

	it("keeps the poller's merge offer off screen while the ask waits, but records it as unanswered", async () => {
		const task = parked();
		const other = parked({ id: "task-2", worktreePath: "/tmp/test-worktree-2" });
		vi.mocked(data.loadTasks).mockResolvedValue([task, other]);
		agentRequests.createAgentRequest("complete", task.id, "proj-1");
		const push = vi.fn();
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		// Only the other task, which nobody asked about, is offered.
		expect(branchMergedPushes(push).map(([, payload]) => payload.taskId)).toEqual(["task-2"]);
		expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), task.id, {
			mergeCompletionPrompt: { fingerprint: FINGERPRINT, promptedAt: expect.any(String), dismissedAt: null, precise: true },
		});
	});

	// The decline answers the merge that had landed by then, seen by dev3 or not, and nothing after it.
	describe("a declined ask", () => {
		const declinedAt = Date.parse("2026-12-21T10:00:00.000Z");
		let stored: Task;

		function track(task: Task) {
			stored = task;
			vi.mocked(data.loadTasks).mockImplementation(async () => [stored]);
			vi.mocked(data.getTask).mockImplementation(async () => stored);
			vi.mocked(data.updateTask).mockImplementation(async (_p: Project, _id: string, patch: Partial<Task>) => (stored = { ...stored, ...patch }));
		}

		function decline(): string {
			const { requestId } = agentRequests.createAgentRequest("complete", stored.id, "proj-1");
			agentRequests.resolveAgentRequest(requestId, { approved: false });
			return requestId;
		}

		beforeEach(() => {
			vi.setSystemTime(declinedAt);
			vi.mocked(git.commitOnRefAsOf).mockReset().mockResolvedValue("base-at-decline");
		});

		// The reported late duplicate: the merge landed before the decline, but the poller
		// first sees it afterwards.
		it("asks no second time about a merge that landed before the decline but was first seen after it", async () => {
			track(parked());
			const push = vi.fn();
			setPushMessage(push);
			const requestId = decline();
			expect(await activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt)).toBe("merged-at-decline");
			expect(git.commitOnRefAsOf).toHaveBeenCalledWith("/tmp/test-worktree", "origin/main", new Date(declinedAt));
			expect(git.isContentMergedInto).toHaveBeenCalledWith("/tmp/test-worktree", "base-at-decline", expect.anything());
			expect(stored.mergeCompletionPrompt).toMatchObject({ fingerprint: FINGERPRINT, dismissedAt: expect.any(String), precise: true });

			stored = { ...stored, status: "review-by-user" };
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(branchMergedPushes(push)).toHaveLength(0);
		});

		it("dismisses nothing when the head moved during the check: new work is a new event", async () => {
			track(parked());
			vi.mocked(git.getHeadSha).mockResolvedValueOnce("abc123").mockResolvedValue("def456");
			const requestId = decline();
			expect(await activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt)).toBe("skipped");
			expect(stored.mergeCompletionPrompt).toBeUndefined();
		});
	});
});
