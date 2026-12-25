import { lastTurn } from "../extra-agent-exit-state";
import { DEFAULT_AGENTS } from "../../shared/types";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import { planMainHalfLayout } from "../../shared/main-half-layout";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { mkdir, rm } from "node:fs/promises";
import { useAutoClock } from "../../../test-auto-clock";
import { presetPromptForTaskType, withPresetPrompt } from "../../shared/types";
import type { GlobalSettings, Project, Task, TaskDiffResponse } from "../../shared/types";
import { LOCAL_MERGE_SHARED_FOLDER_ERROR, MAX_TASK_NOTES_KEPT, OWN_WORKTREE_NOT_A_REPO_ERROR, buildTaskDialogSubject, getPreparingStageProgress, resolveTaskCompareBaseBranch } from "../../shared/types";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { ptyWsUrl } from "../pty-server-access";
import * as agentAccounts from "../agent-accounts";
import { runAsRemoteRpc } from "../rpc-origin";
import { chooseTaskCodexConversations, claimCodexChoices } from "../codex-task-selection";
import {
	activatePane,
	closePane,
	createSplitTree,
	getPaneRects,
	listPaneIds,
	serializeSplitTree,
	setSplitRatio,
	splitPane,
	type SplitOrientation,
	type SplitTree,
} from "../../shared/split-tree";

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
	IGNORED_FOLDER_JUNK: new Set([".DS_Store", "Thumbs.db", ".localized"]),
	probeGitInit: vi.fn(async () => null),
	initGitInPlace: vi.fn(),
}));

vi.mock("../git", () => ({
	removeWorktree: vi.fn(),
	// A fresh fixture folder: the failure judge clears it.
	assertWorkspaceReclaimable: vi.fn(async () => undefined),
	createWorktree: vi.fn(),
	applySparseCheckout: vi.fn(),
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
	releaseAccountReservation: vi.fn(),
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

import { noteEarlyQuestionsBadge } from "../early-questions-badge";
import * as data from "../data";
import { clearResourceMonitorBoost, isResourceMonitorBoosted } from "../resource-monitor";
import * as git from "../git";
import * as github from "../github";
import { hasMergeOfferHold, mergeOfferHeld, runPrWatches } from "../pr-watch-runner";
import * as pty from "../pty-server";
import { getUserShell } from "../shell-env";
import { tmux } from "../tmux";
import * as systemClipboard from "../system-clipboard";
import * as agents from "../agents";
import * as launchAvailability from "../agent-launch-availability";
import * as accountRouter from "../account-router";
import * as workspaceGuard from "../task-workspace-guard";
import * as updater from "../updater";
import { setupAgentHooks } from "../agent-hooks";
import { CLAUDE_STATUSLINE_SETTINGS_PATH } from "../rate-limit-monitor";
import { loadSettings, loadSettingsSync, readSettingsFileStrict, saveSettings } from "../settings";
import * as repoConfig from "../repo-config";
import { dev3LaunchAccount, enqueueHarnessPrompt, reopenHarnessTask } from "../rpc-handlers/harness-conversation";
import { applyHarnessTurnChange } from "../harness-turn-status";
import { setOwnHarnessEnabled } from "../harness-visibility";
import * as cowClone from "../cow-clone";
import * as gitInit from "../git-init-in-place";
import { listNativeTaskAgents } from "../native-agent-attribution";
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
	shellQuote,
	buildEnvExports,
	buildCmdScript,
	isActive,
	handleBellAutoStatus,
	setPushMessage,
	getPushMessage,
	getPushMessageLocal,
	checkOpenPRsForPromotion,
	_resetPRPollerState,
	_resetMergePollerState,
	_setScheduleRandomForTest,
	startMergeDetectionPoller,
	stopMergeDetectionPoller,
	startPRDetectionPoller,
	stopPRDetectionPoller,
	resolveBinaryPath,
	bundledTmuxCandidates,
	launchTaskPty,
	addVirtualShellPane,
	activateTask,
	triggerColumnAgentIfNeeded,
	notifyWatchedTaskStatusChange,
	notifyWatchedTaskEvent,
	notifyFromCliDesktop,
	_resetWatchedNotificationState,
	setAppForeground,
	isAppForeground,
	setActiveContext,
	setTerminalFocus,
	setFocusMode,
	isNotificationSuppressed,
	pushCliAttention,
	dropQueuedAttention,
	dropQueuedAttentionReason,
	emitTaskSound,
	runCleanupScript,
	portableReadKey,
	launchTaskWithAgentChoice,
	moveTaskIf,
} = await import("../rpc-handlers");
const { splitExtraAgentPane } = await import("../extra-agent-split");
const { setNativeMainHalf } = mockNativePanes;
const { beginSetupRestore, setupRestoreIsCurrent } = await import("../rpc-handlers/tmux-pty/setup-restore-gate");
const {
	cleanupTaskTmuxState,
	handlePaneExited,
	routePaneExited,
	routePaneKilled,
	launchColumnAgent,
	tmuxAction,
	tmuxKillPane,
	tmuxPaneCount,
	tmuxPaneNavigate,
} = await import("../rpc-handlers/tmux-pty");
const { PR_POLLER_HEARTBEAT_MS, PR_TASK_POLL_TIMEOUT_MS, PR_TICK_STALL_MS, runPRDetectionTick } = await import("../lifecycle/activities");
const { log: pollerLog } = await import("../rpc-handlers/shared-pure");
const { AuxPaneUnavailableError } = await import("../task-aux-panes");
const { placePaneSession } = await import("../pane-session-capture");
const { ensureAgentTrust } = await import("../rpc-handlers/tmux-pty/task-launch");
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

describe("isActive", () => {
	it("returns true for all active statuses", () => {
		expect(isActive("in-progress")).toBe(true);
		expect(isActive("user-questions")).toBe(true);
		expect(isActive("review-by-ai")).toBe(true);
		expect(isActive("review-by-user")).toBe(true);
		expect(isActive("review-by-colleague")).toBe(true);
	});

	it("returns false for inactive statuses", () => {
		expect(isActive("todo")).toBe(false);
		expect(isActive("completed")).toBe(false);
		expect(isActive("cancelled")).toBe(false);
	});
});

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

	it("does not move task when status is not in-progress", async () => {
		const project = makeProject();
		const task = makeTask({ status: "user-questions" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("does not throw when task is not found", async () => {
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadTasks).mockResolvedValue([]);

		await expect(handleBellAutoStatus("unknown-task")).resolves.toBeUndefined();
	});

	it("leaves a task whose agent has status hooks alone: its Stop hook reports the turn end", async () => {
		const task = makeTask({ status: "in-progress", agentId: "builtin-claude" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(agents.getAllAgents).mockResolvedValue([{ id: "builtin-claude", baseCommand: "claude", configurations: [] }] as any);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("leaves a default-agent task alone when its main pane records Claude", async () => {
		const task = makeTask({
			status: "in-progress",
			agentId: null,
			sessionState: { panes: [{ paneId: "%1", sessionId: null, agentCmd: "claude", agentId: "builtin-claude", configId: null, main: true }] },
		} as Partial<Task>);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("reads the pane marked main, not whichever pane is listed first", async () => {
		const task = makeTask({
			status: "in-progress",
			agentId: null,
			sessionState: { panes: [
				{ paneId: "%2", sessionId: null, agentCmd: "gemini", agentId: "builtin-gemini", configId: null },
				{ paneId: "%1", sessionId: null, agentCmd: "claude", agentId: "builtin-claude", configId: null, main: true },
			] },
		} as Partial<Task>);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("still moves a Copilot task: its hooks do not report a permission wait", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "in-progress",
			sessionState: { panes: [{ paneId: "%1", sessionId: null, agentCmd: "copilot", agentId: "builtin-copilot", configId: null, main: true }] },
		} as Partial<Task>);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "user-questions" });

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).toHaveBeenCalled();
	});

	it("still moves a task whose agent has no status hooks", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", agentId: "builtin-gemini" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "user-questions" });
		vi.mocked(agents.getAllAgents).mockResolvedValue([{ id: "builtin-gemini", baseCommand: "gemini", configurations: [] }] as any);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({ status: "user-questions" }), { ifStatus: "in-progress" });
	});

	it("leaves an agy task alone: its statusLine reports the wait, and its own turn-end bell must not undo Stop", async () => {
		const task = makeTask({
			status: "in-progress",
			sessionState: { panes: [{ paneId: "%1", sessionId: null, agentCmd: "agy", agentId: "builtin-agy", configId: null, main: true }] },
		} as Partial<Task>);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("still moves a Cursor task: its hooks only account usage", async () => {
		const task = makeTask({ status: "in-progress", agentId: "builtin-cursor" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "user-questions" });
		vi.mocked(agents.getAllAgents).mockResolvedValue([{ id: "builtin-cursor", baseCommand: "agent", agentFamily: "agent", configurations: [] }] as any);

		await handleBellAutoStatus("task-1");

		expect(data.updateTask).toHaveBeenCalled();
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

	it("a worktree-mode Operations task runs the repo's cleanup with the repo as the project root", async () => {
		const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", name: "Ops" });
		const task = makeTask({ id: "task-123", projectId: "vp1", worktreePath: "/tmp/test-worktree", status: "in-progress", attachedRepo: "/Users/me/repo", opsWorktree: true });

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "completed" });

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(
			expect.objectContaining({ path: "/Users/me/repo" }), "/tmp/test-worktree", expect.anything(),
		);
		const cleanupArgs = mockSpawn.mock.calls[0]?.[0] as string[];
		expect(cleanupArgs[cleanupArgs.indexOf("DEV3_PROJECT_PATH=/Users/me/repo") - 1]).toBe("-e");
	});

	it("an Operations task that is not in worktree mode never runs the repo's cleanup script", async () => {
		const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
		// The folder is the user's own checkout; its `.dev3` cleanup (docker down, rm -rf ...) is not this task's to run.
		const task = makeTask({ id: "task-123", projectId: "vp1", worktreePath: "/tmp/test-worktree", status: "in-progress", attachedRepo: "/tmp/test-worktree", opsWorkDir: "/tmp/test-worktree" });

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "completed" });

		expect(repoConfig.resolveOperationalProjectConfig).not.toHaveBeenCalled();
		expect(mockSpawn.mock.calls[0]?.[0]).toEqual(expect.arrayContaining(["DEV3_TASK_TO_STATUS=completed"]));
	});

	describe("launchColumnAgent", () => {
		it("substitutes {baseBranch} with the attached repo's read-only compare ref, not the Operations directory", async () => {
			const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
			const task = makeTask({ projectId: "vp1", worktreePath: "/tmp/test-worktree", attachedRepo: "/Users/me/repo", baseBranch: "master" });
			vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("stop after prompt"));

			await expect(launchColumnAgent(project, task, { agentId: "builtin-claude", configId: null, prompt: "diff against {baseBranch}" } as never, { paneTitle: "AI Review" }))
				.rejects.toThrow("stop after prompt");

			expect(git.resolveReadOnlyCompareRef).toHaveBeenCalledWith("/Users/me/repo", "master");
			expect(git.resolveCompareRef).not.toHaveBeenCalled();
			expect(vi.mocked(agents.resolveCommandForAgent).mock.calls[0][2].taskDescription).toBe("diff against origin/master");
		});
	});

	describe("captureCompletedDiffStats", () => {
		const vp = () => makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });

		it("measures a worktree-mode task against its stored base in the worktree, without touching the repo's tracking", async () => {
			const { captureCompletedDiffStats } = await import("../lifecycle/executor");
			vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 2, insertions: 5, deletions: 1, fileStats: [] } as any);
			const task = makeTask({ projectId: "vp1", worktreePath: "/tmp/test-worktree", attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });

			const stats = await captureCompletedDiffStats(vp(), task);

			expect(git.resolveReadOnlyCompareRef).toHaveBeenCalledWith("/Users/me/repo", "master");
			expect(git.resolveCompareRef).not.toHaveBeenCalled();
			expect(git.getBranchDiffStats).toHaveBeenCalledWith("/tmp/test-worktree", "origin/master");
			expect(stats).toMatchObject({ files: 2, insertions: 5, deletions: 1 });
		});

		it("still records nothing for a plain Operations task", async () => {
			const { captureCompletedDiffStats } = await import("../lifecycle/executor");
			const task = makeTask({ projectId: "vp1", worktreePath: "/tmp/test-worktree", attachedRepo: "/Users/me/repo" });

			expect(await captureCompletedDiffStats(vp(), task)).toBeUndefined();
			expect(git.getBranchDiffStats).not.toHaveBeenCalled();
		});
	});

	it("reports status 'deleted' when the worktree dies via task deletion", async () => {
		const project = makeProject({ path: "/tmp/project-root", cleanupScript: "echo cleanup" });
		const task = makeTask({
			id: "task-123",
			worktreePath: "/tmp/test-worktree",
			status: "in-progress",
		});

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "deleted" });

		expect(mockSpawn.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([
			"DEV3_TASK_STATUS=deleted",
			"DEV3_TASK_FROM_STATUS=in-progress",
			"DEV3_TASK_TO_STATUS=deleted",
		]));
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

	it("uses existsSync (not Bun.file) so worktree directory detection works", async () => {
		// Regression: a previous iteration used `Bun.file(dir).exists()` which
		// always returns false for directories — silently skipping cleanup on
		// every task move-to-done/cancel. We assert that an unmocked Bun.file
		// is NOT consulted: existsSync alone decides.
		const fileSpy = vi.spyOn(Bun, "file");
		const project = makeProject({ path: "/tmp/project-root", cleanupScript: "echo cleanup" });
		const task = makeTask({
			id: "task-existsSync",
			worktreePath: "/tmp/test-worktree",
			status: "in-progress",
		});

		await runCleanupScript(task, project, { fromStatus: "in-progress", toStatus: "completed" });

		expect(vi.mocked(existsSync)).toHaveBeenCalledWith("/tmp/test-worktree");
		// Bun.file may still be used by Bun.write for the script body, but
		// must not be the gate that decides whether the worktree exists.
		const dirChecks = fileSpy.mock.calls.filter(([arg]) => String(arg) === "/tmp/test-worktree");
		expect(dirChecks).toHaveLength(0);
		expect(mockSpawn).toHaveBeenCalledTimes(1);
		fileSpy.mockRestore();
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

		it("waits out a live session and gives up only at the hard cap", async () => {
			mockCleanupSpawn(true);
			const project = makeProject({ path: "/tmp/project-root", cleanupScript: "echo cleanup" });

			const pending = runCleanupScript(cleanupTask(), project, {
				fromStatus: "in-progress",
				toStatus: "completed",
			});
			await vi.advanceTimersByTimeAsync(60_000);
			expect(wedgedClient.kill).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(10 * 60_000);
			await expect(pending).resolves.toBeUndefined();
			expect(wedgedClient.kill).toHaveBeenCalledWith(9);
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

	it("stores uploads under <project>/.dev3/worktrees when the project keeps its storage in-project", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject({ path: "/tmp/project-root", storageRoot: "project" }));
		await handlers.uploadFileBase64({ projectId: "proj-1", base64: "bm90ZXM=", filename: "notes.txt", mimeType: "text/plain" });
		expect(mkdirSync).toHaveBeenCalledWith("/tmp/project-root/.dev3/worktrees/uploads", { recursive: true });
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

	it("uses the mime-derived extension when no filename is provided", async () => {
		await handlers.uploadFileBase64({
			projectId: "proj-1",
			base64: "YQ==",
			mimeType: "image/png",
		});

		const [path] = (globalThis as any).Bun.write.mock.calls[0];
		expect(path).toMatch(/^\/tmp\/test-dev3\/worktrees\/tmp-project-root\/uploads\/upload-\d+-[0-9a-f]{4}\.png$/);
	});

	it("truncates filenames that would exceed NAME_MAX", async () => {
		// 250-char ASCII name — combined with the ~26-char prefix would exceed 255-byte NAME_MAX
		const longName = `${"a".repeat(240)}.txt`;
		await handlers.uploadFileBase64({
			projectId: "proj-1",
			base64: "YQ==",
			filename: longName,
		});

		const [path] = (globalThis as any).Bun.write.mock.calls[0];
		const basename = path.split("/").pop() as string;
		// The full filename (prefix + suffix) must be under 255 bytes
		expect(Buffer.byteLength(basename, "utf8")).toBeLessThanOrEqual(255);
		// The suffix itself must be at most 200 bytes
		const suffix = basename.replace(/^upload-\d+-[0-9a-f]{4}-/, "");
		expect(Buffer.byteLength(suffix, "utf8")).toBeLessThanOrEqual(200);
	});
});

describe("copyImageToClipboard / revealImageFile", () => {
	beforeEach(() => {
		Object.defineProperty(process, "platform", { value: "darwin", writable: true });
		vi.clearAllMocks();
	});

	it("writes PNG bytes to the native clipboard and refuses anything else", async () => {
		const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
		await handlers.copyImageToClipboard({ pngBase64: png.toString("base64") });
		expect(Array.from(vi.mocked(Utils.clipboardWriteImage).mock.calls[0][0])).toEqual(Array.from(png));
		await expect(handlers.copyImageToClipboard({ pngBase64: Buffer.from("GIF89a").toString("base64") })).rejects.toThrow(/PNG/);
		expect(Utils.clipboardWriteImage).toHaveBeenCalledTimes(1);
	});

	it("reveals an existing absolute path and refuses relative or missing ones", async () => {
		vi.mocked(existsSync).mockReturnValue(true);
		await handlers.revealImageFile({ path: "/wt/shared-images/a.png" });
		expect(Utils.showItemInFolder).toHaveBeenCalledWith("/wt/shared-images/a.png");
		await expect(handlers.revealImageFile({ path: "a.png" })).rejects.toThrow(/Invalid/);
		vi.mocked(existsSync).mockReturnValue(false);
		await expect(handlers.revealImageFile({ path: "/gone.png" })).rejects.toThrow(/not found/);
		vi.mocked(existsSync).mockReturnValue(true);
		expect(Utils.showItemInFolder).toHaveBeenCalledTimes(1);
	});
});

describe("pasteClipboardImage", () => {
	const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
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

	it("returns null when the clipboard holds no image, the quiet 'nothing to paste' answer", async () => {
		vi.mocked(Utils.clipboardAvailableFormats).mockReturnValue(["text"]);
		expect(await handlers.pasteClipboardImage({ projectId: "proj-1" })).toBeNull();
		expect(Utils.clipboardReadImage).not.toHaveBeenCalled();
	});

	it("saves a PNG clipboard image into the project uploads", async () => {
		vi.mocked(Utils.clipboardAvailableFormats).mockReturnValue(["image"]);
		vi.mocked(Utils.clipboardReadImage).mockReturnValue(PNG);
		const result = await handlers.pasteClipboardImage({ projectId: "proj-1" });
		expect(result?.path).toMatch(/^\/tmp\/test-dev3\/worktrees\/tmp-project-root\/uploads\/upload-\d+-[0-9a-f]{4}\.png$/);
	});

	it("throws, not null, when the clipboard reports an image it cannot read", async () => {
		// An empty Linux paste treats null as "no image" and stays quiet, so a real
		// failure must be distinguishable or it becomes a silent drop (h0x91b/dev-3.0#2041).
		vi.mocked(Utils.clipboardAvailableFormats).mockReturnValue(["image"]);
		vi.mocked(Utils.clipboardReadImage).mockReturnValue(null);
		await expect(
			handlers.pasteClipboardImage({ projectId: "proj-1" }),
			"cause: an unreadable clipboard image returned null, indistinguishable from an empty clipboard. fix: throw from pasteClipboardImage",
		).rejects.toThrow(/could not be read/);

		vi.mocked(Utils.clipboardReadImage).mockReturnValue(new Uint8Array([1, 2, 3, 4]));
		await expect(handlers.pasteClipboardImage({ projectId: "proj-1" })).rejects.toThrow(/format/);
		expect((globalThis as any).Bun.write).not.toHaveBeenCalled();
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

describe("setPushMessage / getPushMessage", () => {
	beforeEach(() => {
		// Reset to null
		setPushMessage(() => {});
	});

	it("stores and retrieves the push message function", () => {
		const fn = vi.fn();
		setPushMessage(fn);
		// getPushMessage() returns a broadcast wrapper, not fn directly
		const wrapped = getPushMessage();
		expect(wrapped).toBeTruthy();
		wrapped!("testEvent", { data: 1 });
		expect(fn).toHaveBeenCalledWith("testEvent", { data: 1 });
	});

	it("getPushMessageLocal returns the raw function without broadcast", () => {
		const fn = vi.fn();
		setPushMessage(fn);
		expect(getPushMessageLocal()).toBe(fn);
	});
});

// ================================================================
// escapeForDoubleQuotes
// ================================================================

describe("escapeForDoubleQuotes", () => {
	it("returns plain text unchanged", () => {
		expect(escapeForDoubleQuotes("hello world")).toBe("hello world");
	});

	it("escapes double quotes", () => {
		expect(escapeForDoubleQuotes('say "hello"')).toBe('say \\"hello\\"');
	});

	it("escapes dollar signs", () => {
		expect(escapeForDoubleQuotes("$HOME/path")).toBe("\\$HOME/path");
	});

	it("escapes backticks", () => {
		expect(escapeForDoubleQuotes("run `whoami`")).toBe("run \\`whoami\\`");
	});

	it("escapes backslashes", () => {
		expect(escapeForDoubleQuotes("path\\to\\file")).toBe("path\\\\to\\\\file");
	});

	it("escapes exclamation marks", () => {
		expect(escapeForDoubleQuotes("hello! world!")).toBe("hello\\! world\\!");
	});

	it("escapes multiple special chars in one string", () => {
		expect(escapeForDoubleQuotes('$HOME/`cmd` "arg" \\path!')).toBe(
			'\\$HOME/\\`cmd\\` \\"arg\\" \\\\path\\!',
		);
	});

	it("preserves single quotes (they are safe in double-quoted context)", () => {
		expect(escapeForDoubleQuotes("it's fine")).toBe("it's fine");
	});

	it("preserves semicolons and pipes", () => {
		expect(escapeForDoubleQuotes("cmd1; cmd2 | cmd3")).toBe("cmd1; cmd2 | cmd3");
	});

	it("preserves parentheses", () => {
		expect(escapeForDoubleQuotes("(subshell)")).toBe("(subshell)");
	});

	it("handles empty string", () => {
		expect(escapeForDoubleQuotes("")).toBe("");
	});

	it("handles string with only special chars", () => {
		expect(escapeForDoubleQuotes('"$`\\!')).toBe('\\"\\$\\`\\\\\\!');
	});

	it("preserves newlines", () => {
		expect(escapeForDoubleQuotes("line1\nline2")).toBe("line1\nline2");
	});

	it("handles unicode characters", () => {
		expect(escapeForDoubleQuotes("Привет $мир")).toBe("Привет \\$мир");
	});
});

// ================================================================
// buildCmdScript
// ================================================================

describe("buildCmdScript", () => {
	it("produces a valid bash script with shebang", () => {
		const result = buildCmdScript("claude 'Fix bug'");
		expect(result.startsWith("#!/bin/bash\n")).toBe(true);
	});

	it("includes echo and the command (without exec)", () => {
		const cmd = "claude 'Fix bug'";
		const result = buildCmdScript(cmd);
		expect(result).toContain(`&& ${cmd}`);
		expect(result).toContain("echo \"Starting:");
		// Should NOT exec the agent command (exec shell is at the end for post-agent shell)
		expect(result).not.toContain(`exec ${cmd}`);
	});

	it("defaults to keepShell=false: drops into the selected shell on failure", () => {
		const result = buildCmdScript("claude", undefined, { shellPath: "/bin/zsh" });
		expect(result).toContain("__EC=$?");
		expect(result).toContain("if [ $__EC -ne 0 ]; then");
		expect(result).toContain("exec '/bin/zsh'");
		expect(result).not.toContain("exec bash");
	});

	it("keepShell=true: always drops into user shell after command finishes", () => {
		const result = buildCmdScript("claude", undefined, { keepShell: true, shellPath: "/bin/zsh" });
		expect(result).toContain("__EC=$?");
		expect(result).toContain("exec '/bin/zsh'");
		expect(result).not.toContain("exec bash");
	});

	it("keepShell=true: shows error message on non-zero exit", () => {
		const result = buildCmdScript("claude", undefined, { keepShell: true });
		expect(result).toContain("Process exited with code");
	});

	it("keepShell=true: shows dim message on zero exit", () => {
		const result = buildCmdScript("claude", undefined, { keepShell: true });
		expect(result).toContain("Agent session ended (exit 0)");
	});

	it("keepShell=false: no success message on zero exit", () => {
		const result = buildCmdScript("claude");
		expect(result).not.toContain("Agent session ended");
	});

	it("ends with a newline", () => {
		const result = buildCmdScript("claude");
		expect(result.endsWith("\n")).toBe(true);
	});

	it("escapes double quotes in echo but preserves command verbatim", () => {
		const cmd = 'claude "arg"';
		const result = buildCmdScript(cmd);
		expect(result).toContain('\\"arg\\"');
		expect(result).toContain(`&& claude "arg"`);
	});

	it("escapes dollar signs in echo but preserves command verbatim", () => {
		const cmd = "claude '$HOME'";
		const result = buildCmdScript(cmd);
		expect(result).toContain("\\$HOME");
		expect(result).toContain(`&& claude '$HOME'`);
	});

	it("handles complex command with all special chars", () => {
		const desc = "'Fix \"bug\" ($HOME); `test` \\path'";
		const cmd = `claude ${desc}`;
		const result = buildCmdScript(cmd);

		const lines = result.split("\n");
		const echoLine = lines.find((l) => l.startsWith("echo"));
		expect(echoLine).toBeDefined();

		expect(result).toContain(`&& ${cmd}`);
	});

	it("includes export lines when env is provided", () => {
		const env = { MY_VAR: "hello", ANOTHER: "world" };
		const result = buildCmdScript("claude", env);
		const lines = result.split("\n");
		expect(lines[1]).toBe("export MY_VAR='hello'");
		expect(lines[2]).toBe("export ANOTHER='world'");
		// Command comes after exports
		expect(result).toContain("&& claude");
	});

	it("does not include export lines when env is empty", () => {
		const result = buildCmdScript("claude", {});
		expect(result).not.toContain("export ");
	});

	it("does not include export lines when env is undefined", () => {
		const result = buildCmdScript("claude");
		expect(result).not.toContain("export ");
	});

	it("shell-quotes env values with special characters", () => {
		const env = { PATH: "/usr/bin:/usr/local/bin", TITLE: "it's a test" };
		const result = buildCmdScript("claude", env);
		expect(result).toContain("export PATH='/usr/bin:/usr/local/bin'");
		expect(result).toContain("export TITLE='it'\\''s a test'");
	});

	it("includes onExitCommand inside else block on success (keepShell=false)", () => {
		const result = buildCmdScript("claude", undefined, { onExitCommand: "dev3 task move abc --status review-by-user" });
		expect(result).toContain("dev3 task move abc --status review-by-user");
		// onExitCommand must be inside the else branch (after "else", before "fi")
		const lines = result.split("\n");
		const elseIdx = lines.findIndex((l) => l.trim() === "else");
		const fiIdx = lines.findIndex((l) => l.trim() === "fi");
		const exitCmdIdx = lines.findIndex((l) => l.includes("dev3 task move abc"));
		expect(elseIdx).toBeGreaterThan(-1);
		expect(exitCmdIdx).toBeGreaterThan(elseIdx);
		expect(exitCmdIdx).toBeLessThan(fiIdx);
	});

	it("includes onExitCommand inside else block (keepShell=true)", () => {
		const result = buildCmdScript("claude", undefined, { keepShell: true, onExitCommand: "dev3 task move abc --status done" });
		expect(result).toContain("dev3 task move abc --status done");
		// onExitCommand should be in the else (success) branch
		const lines = result.split("\n");
		const elseIdx = lines.findIndex((l) => l.includes("else"));
		const exitCmdIdx = lines.findIndex((l) => l.includes("dev3 task move abc"));
		expect(exitCmdIdx).toBeGreaterThan(elseIdx);
	});

	it("does not include onExitCommand when not provided", () => {
		const result = buildCmdScript("claude", undefined, { keepShell: true });
		expect(result).not.toContain("dev3 task move");
	});
});

// ================================================================
// portableReadKey
// ================================================================

describe("portableReadKey", () => {
	// Regression for the setup pane crash: the wrapper carries a #!/bin/bash
	// shebang but runs under the user's login shell (usually zsh). A bare
	// `read -t 15 -n 1 -s` makes zsh die with "not an identifier: -s".
	it("branches on $ZSH_VERSION so it is safe under both bash and zsh", () => {
		const snippet = portableReadKey({ timeoutSeconds: 15 });
		expect(snippet).toContain('[ -n "$ZSH_VERSION" ]');
		// zsh spells "read N chars" as -k, bash as -n
		expect(snippet).toContain("read -t 15 -k 1 -s");
		expect(snippet).toContain("read -t 15 -n 1 -s");
	});

	it("is a single line (safe to inline in a wrapper script)", () => {
		expect(portableReadKey({ timeoutSeconds: 15 })).not.toContain("\n");
	});

	it("omits the timeout flag when no timeout is given", () => {
		const snippet = portableReadKey();
		expect(snippet).not.toContain("-t ");
		expect(snippet).toContain("read -k 1 -s");
		expect(snippet).toContain("read -n 1 -s");
	});
});

// ================================================================
// shellQuote
// ================================================================

describe("shellQuote", () => {
	it("wraps simple values in single quotes", () => {
		expect(shellQuote("hello")).toBe("'hello'");
	});

	it("escapes single quotes in values", () => {
		expect(shellQuote("it's")).toBe("'it'\\''s'");
	});

	it("handles empty string", () => {
		expect(shellQuote("")).toBe("''");
	});

	it("preserves dollar signs (no expansion in single quotes)", () => {
		expect(shellQuote("$HOME/path")).toBe("'$HOME/path'");
	});
});

// ================================================================
// buildEnvExports
// ================================================================

describe("buildEnvExports", () => {
	it("generates export lines for each key-value pair", () => {
		const lines = buildEnvExports({ A: "1", B: "2" });
		expect(lines).toEqual(["export A='1'", "export B='2'"]);
	});

	it("returns empty array for empty env", () => {
		expect(buildEnvExports({})).toEqual([]);
	});

	it("handles values with spaces and special chars", () => {
		const lines = buildEnvExports({ MSG: "hello world", QUOTED: "it's \"fine\"" });
		expect(lines[0]).toBe("export MSG='hello world'");
		expect(lines[1]).toBe("export QUOTED='it'\\''s \"fine\"'");
	});

	it("emits `unset KEY` for ENV_UNSET sentinel values", () => {
		const lines = buildEnvExports({ ANTHROPIC_API_KEY: ENV_UNSET, CLAUDE_CONFIG_DIR: "/tmp/acc" });
		expect(lines).toEqual(["unset ANTHROPIC_API_KEY", "export CLAUDE_CONFIG_DIR='/tmp/acc'"]);
	});
});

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

	/** Extract the echo line from a buildCmdScript output */
	function extractEchoLine(script: string): string {
		const line = script.split("\n").find((l) => l.startsWith("echo "));
		if (!line) throw new Error("No echo line found in script");
		return line;
	}

	it("handles plain text task", () => {
		const { cmdScript, agentCmd } = simulatePipeline("Fix the login bug");
		expect(cmdScript).toContain(`&& ${agentCmd}`);
	});

	it("handles task with single quotes", () => {
		const { agentCmd, cmdScript } = simulatePipeline("Fix it's broken auth");
		expect(agentCmd).toContain("'Fix it'\\''s broken auth'");
		expect(cmdScript).toContain(`&& ${agentCmd}`);
	});

	it("handles task with double quotes", () => {
		const { agentCmd, cmdScript } = simulatePipeline('Fix the "broken" auth');
		expect(agentCmd).toContain("'Fix the \"broken\" auth'");
		const echoPart = extractEchoLine(cmdScript).split(" && ")[0];
		expect(echoPart).toContain('\\"broken\\"');
	});

	it("handles task with dollar signs", () => {
		const { agentCmd, cmdScript } = simulatePipeline("Fix $HOME expansion");
		expect(agentCmd).toContain("'Fix $HOME expansion'");
		const echoPart = extractEchoLine(cmdScript).split(" && ")[0];
		expect(echoPart).toContain("\\$HOME");
	});

	it("handles task with backticks", () => {
		const { agentCmd, cmdScript } = simulatePipeline("Run `test` command");
		expect(agentCmd).toContain("'Run `test` command'");
		const echoPart = extractEchoLine(cmdScript).split(" && ")[0];
		expect(echoPart).toContain("\\`test\\`");
	});

	it("handles task with shell injection attempt", () => {
		const { agentCmd, cmdScript } = simulatePipeline("'; rm -rf / #");
		expect(agentCmd).toContain("''\\''; rm -rf / #'");
		expect(cmdScript).toContain(`&& ${agentCmd}`);
	});

	it("handles task with all dangerous chars combined", () => {
		const desc = "Fix \"login\" (it's broken); $HOME `env` > /tmp/out & rm -rf / | cat";
		const { agentCmd, cmdScript } = simulatePipeline(desc);

		expect(cmdScript).toContain(`&& ${agentCmd}`);

		const echoPart = extractEchoLine(cmdScript).split(" && ")[0];
		const echoContent = echoPart.slice('echo "Starting: '.length, -1);
		expect(echoContent).not.toMatch(/(?<!\\)"/);
		expect(echoContent).not.toMatch(/(?<!\\)\$/);
		expect(echoContent).not.toMatch(/(?<!\\)`/);
	});

	it("handles Russian text with special chars", () => {
		const desc = "Исправь баг \"авторизации\" и проверь $PATH";
		const { agentCmd, cmdScript } = simulatePipeline(desc);
		expect(agentCmd).toContain("Исправь баг");
		expect(cmdScript).toContain(`&& ${agentCmd}`);
		const echoPart = extractEchoLine(cmdScript).split(" && ")[0];
		expect(echoPart).toContain("\\$PATH");
		expect(echoPart).toContain('\\"авторизации\\"');
	});

	it("handles newlines in task description", () => {
		const desc = "Step 1: do this\nStep 2: do that\nStep 3: profit";
		const { agentCmd, cmdScript } = simulatePipeline(desc);
		expect(agentCmd).toContain("Step 1: do this\nStep 2: do that");
		expect(cmdScript).toContain(`&& ${agentCmd}`);
	});

	it("handles empty task description", () => {
		const { shellEscaped } = simulatePipeline("");
		expect(shellEscaped).toBe("''");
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

	it("returns projects from data layer", async () => {
		const projects = [makeProject(), makeProject({ id: "proj-2", name: "Second" })];
		vi.mocked(data.loadProjects).mockResolvedValue(projects);

		const result = await handlers.getProjects();
		expect(result).toEqual(projects);
		expect(data.loadProjects).toHaveBeenCalledOnce();
	});

	it("returns empty array when no projects", async () => {
		vi.mocked(data.loadProjects).mockResolvedValue([]);
		const result = await handlers.getProjects();
		expect(result).toEqual([]);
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

	it("does not let a failing config migration drop the project list", async () => {
		const project = makeProject();
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(repoConfig.migrateProjectConfig).mockRejectedValue(new Error("disk gone"));

		const result = await handlers.getProjects();
		expect(result.map((p) => p.id)).toEqual([project.id]);
	});
});

describe("handlers.getResolvedProject", () => {
	beforeEach(() => vi.clearAllMocks());

	// The task header reads this to decide whether the task HAS a dev server. A
	// worktree-only resolution misses the main checkout's gitignored
	// config.local.json and shows "Setup Dev Server" for a project that starts one.
	it("resolves through the worktree+main cascade, not the worktree alone", async () => {
		const project = makeProject({ path: "/repo" });
		const task = makeTask({ worktreePath: "/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getResolvedProject({ projectId: project.id, taskId: task.id });

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(
			project,
			"/wt",
			{ foreignCode: undefined },
		);
	});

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

	it("resolves the project's own checkout when the task has no worktree yet", async () => {
		const project = makeProject({ path: "/repo" });
		const task = makeTask({ worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getResolvedProject({ projectId: project.id, taskId: task.id });

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(
			project,
			undefined,
			{ foreignCode: undefined },
		);
	});
});

describe("handlers.reorderProjects", () => {
	beforeEach(() => vi.clearAllMocks());

	it("persists and returns the reordered project list", async () => {
		const projects = [makeProject({ id: "proj-2", name: "Second" }), makeProject()];
		vi.mocked(data.reorderProjects).mockResolvedValue(projects);

		const result = await handlers.reorderProjects({ projectIds: ["proj-2", "proj-1"] });

		expect(data.reorderProjects).toHaveBeenCalledWith(["proj-2", "proj-1"]);
		expect(result).toEqual(projects);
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

	it("applies the launch priority before the task moves", async () => {
		// Issue #1496: the launch dialog's priority pick (or the inherited default)
		// goes through the dedicated setter, not the single-task patch.
		const project = makeProject();
		const task = makeTask({ id: "task-1", status: "todo", priority: "P3" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.setTaskPriority).mockResolvedValue([{ ...task, priority: "P0" }]);
		vi.mocked(data.updateTask).mockImplementation(async (_p, _id, patch) => ({ ...task, ...patch }));
		const push = vi.fn();
		setPushMessage(push);

		await launchTaskWithAgentChoice({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			choice: { variants: [{ agentId: null, configId: null }], priority: "P0" },
		});

		expect(data.setTaskPriority).toHaveBeenCalledWith(project, "task-1", "P0");
		expect(push).toHaveBeenCalledWith("taskUpdated", {
			projectId: "proj-1",
			task: expect.objectContaining({ priority: "P0" }),
		});
	});

	it("leaves the priority alone when the launch asks for the one already stored", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", status: "todo", priority: "P1" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockImplementation(async (_p, _id, patch) => ({ ...task, ...patch }));
		setPushMessage(vi.fn());

		await launchTaskWithAgentChoice({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			choice: { variants: [{ agentId: null, configId: null }], priority: "P1" },
		});

		expect(data.setTaskPriority).not.toHaveBeenCalled();
	});

	it("a reopen with saved panes keeps the picked agent off the card, a first launch writes it", async () => {
		// The saved panes run on their own agents, so the dialog's pick would only mislabel the card.
		const project = makeProject();
		const pane = { main: true, agentCmd: "claude", agentId: "builtin-claude", configId: "opus", sessionId: "s1" };
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockImplementation(async (_p, id, patch) => ({ ...makeTask({ id }), ...patch }));
		setPushMessage(vi.fn());
		const picked = { agentId: "builtin-codex", configId: "codex-default", accountId: "acct-9", bedrockProfile: "prof" };
		const patched = () => vi.mocked(data.updateTask).mock.calls.map((call) => call[2] as Record<string, unknown>);

		vi.mocked(data.getTask).mockResolvedValue(makeTask({ id: "task-1", status: "completed", agentId: "builtin-claude", sessionState: { panes: [pane] } as Task["sessionState"] }));
		await launchTaskWithAgentChoice({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", choice: { variants: [picked] } });
		expect(patched().some((patch) => "agentId" in patch && patch.agentId === "builtin-codex")).toBe(false);
		expect(patched().some((patch) => "accountId" in patch && patch.accountId === "acct-9")).toBe(false);

		vi.mocked(data.updateTask).mockClear();
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ id: "task-1", status: "completed", agentId: "builtin-claude" }));
		await launchTaskWithAgentChoice({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", choice: { variants: [picked] } });
		expect(patched().some((patch) => patch.agentId === "builtin-codex")).toBe(true);
	});

	it("writes a dev3 launch's effort onto the task, and leaves the task's own when the launch picked none (review 2680 S2)", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ id: "task-1", status: "todo", harnessThinkingLevel: "low" }));
		vi.mocked(data.updateTask).mockImplementation(async (_p, id, patch) => ({ ...makeTask({ id }), ...patch }));
		setPushMessage(vi.fn());
		const dev3 = { agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/fake-reasoning" };
		const patches = () => vi.mocked(data.updateTask).mock.calls.map((call) => call[2] as Record<string, unknown>);

		await launchTaskWithAgentChoice({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", choice: { variants: [{ ...dev3, harnessThinkingLevel: "high" }] } });
		expect(patches().some((patch) => patch.harnessThinkingLevel === "high")).toBe(true);

		vi.mocked(data.updateTask).mockClear();
		await launchTaskWithAgentChoice({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", choice: { variants: [{ ...dev3, harnessThinkingLevel: null }] } });
		expect(patches().some((patch) => "harnessThinkingLevel" in patch && patch.harnessThinkingLevel === null)).toBe(true);

		vi.mocked(data.updateTask).mockClear();
		await launchTaskWithAgentChoice({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", choice: { variants: [dev3] } });
		expect(patches().some((patch) => "harnessThinkingLevel" in patch)).toBe(false);
	});

	it("a reopen whose saved list holds only column agent entries still writes the pick onto the card", async () => {
		const project = makeProject();
		const columnPane = { main: false, columnAgent: true, agentCmd: "opencode", agentId: "builtin-opencode", configId: "v2", sessionId: "ses-1" };
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ id: "task-1", status: "completed", agentId: "builtin-claude", sessionState: { panes: [columnPane] } as Task["sessionState"] }));
		vi.mocked(data.updateTask).mockImplementation(async (_p, id, patch) => ({ ...makeTask({ id }), ...patch }));
		setPushMessage(vi.fn());

		await launchTaskWithAgentChoice({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", choice: { variants: [{ agentId: "builtin-codex", configId: "codex-default", accountId: "acct-9" }] } });

		const patches = vi.mocked(data.updateTask).mock.calls.map((call) => call[2] as Record<string, unknown>);
		expect(patches.some((patch) => patch.agentId === "builtin-codex" && patch.accountId === "acct-9")).toBe(true);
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

describe("handlers.setTaskPriority", () => {
	beforeEach(() => vi.clearAllMocks());

	it("writes the priority and pushes an update for every changed task", async () => {
		const project = makeProject();
		const changed = [
			makeTask({ id: "task-1", priority: "P0" }),
			makeTask({ id: "task-2", priority: "P0" }),
		];
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.setTaskPriority).mockResolvedValue(changed);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.setTaskPriority({ taskId: "task-1", projectId: "proj-1", priority: "P0" });

		expect(data.setTaskPriority).toHaveBeenCalledWith(project, "task-1", "P0");
		expect(push).toHaveBeenCalledTimes(2);
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: "proj-1", task: changed[0] });
		expect(result).toEqual(changed);
	});

	it("returns an empty list and pushes nothing when the value is unchanged", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.setTaskPriority).mockResolvedValue([]);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.setTaskPriority({ taskId: "task-1", projectId: "proj-1", priority: "P2" });

		expect(result).toEqual([]);
		expect(push).not.toHaveBeenCalled();
	});

	it("propagates a not-found error from the data layer", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.setTaskPriority).mockRejectedValue(new Error("Task not found: task-x"));

		await expect(
			handlers.setTaskPriority({ taskId: "task-x", projectId: "proj-1", priority: "P0" }),
		).rejects.toThrow("Task not found");
	});
});

describe("handlers.setTaskHidden", () => {
	beforeEach(() => vi.clearAllMocks());

	it("writes visibility and pushes every changed variant", async () => {
		const project = makeProject();
		const changed = [
			makeTask({ id: "task-1", hidden: true }),
			makeTask({ id: "task-2", hidden: true }),
		];
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.setTaskHidden).mockResolvedValue(changed);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.setTaskHidden({ taskId: "task-1", projectId: "proj-1", hidden: true });

		expect(data.setTaskHidden).toHaveBeenCalledWith(project, "task-1", true);
		expect(push).toHaveBeenCalledTimes(2);
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: "proj-1", task: changed[0] });
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: "proj-1", task: changed[1] });
		expect(result).toEqual(changed);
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

	it("returns error when path is not a git repo", async () => {
		vi.mocked(git.isGitRepo).mockResolvedValue(false);
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(null);

		const result = await handlers.addProject({ path: "/tmp/not-a-repo", name: "Test" });
		expect(result).toEqual({ ok: false, error: "Selected folder is not a git repository", notGitRepo: true });
		expect(data.addProject).not.toHaveBeenCalled();
	});

	it("offers to initialize git when the plain folder allows it", async () => {
		const offer = { path: "/tmp/plain", mode: "init" as const, placeholder: "create" as const, existingEntries: 3 };
		vi.mocked(git.isGitRepo).mockResolvedValue(false);
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);

		const result = await handlers.addProject({ path: "/tmp/plain" });
		expect(result).toEqual({ ok: false, error: "Selected folder is not a git repository", notGitRepo: true, gitInit: offer });
		expect(data.addProject).not.toHaveBeenCalled();
	});

	it("offers a first commit instead of registering a repo without one", async () => {
		const offer = { path: "/tmp/unborn", mode: "first-commit" as const, placeholder: "create" as const, existingEntries: 1 };
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);

		const result = await handlers.addProject({ path: "/tmp/unborn" });
		expect(result).toEqual({ ok: false, error: "This Git repository has no commits yet", gitInit: offer });
		expect(data.addProject).not.toHaveBeenCalled();
	});

	it("adds a plain folder with the git workflow off when asked to", async () => {
		const project = makeProject({ path: "/tmp" });
		vi.mocked(git.isGitRepo).mockResolvedValue(false);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(data.updateProject).mockResolvedValue({ ...project, gitWorkflow: false });

		const result = await handlers.addProject({ path: "/tmp", name: "Test", gitWorkflow: false });

		expect(result.ok).toBe(true);
		expect(data.updateProject).toHaveBeenCalledWith(project.id, { gitWorkflow: false });
		expect(git.getDefaultBranch).not.toHaveBeenCalled();
	});

	it("adds a git repository with the git workflow off when asked to, keeping its base branch", async () => {
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("trunk");
		vi.mocked(data.updateProject).mockResolvedValue({ ...project, gitWorkflow: false });

		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test", gitWorkflow: false });

		expect(result.ok).toBe(true);
		expect(data.updateProject).toHaveBeenCalledWith(project.id, { defaultBaseBranch: "trunk" });
		expect(data.updateProject).toHaveBeenCalledWith(project.id, { gitWorkflow: false });
	});

	it("leaves the git workflow alone when the caller does not turn it off", async () => {
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");

		await handlers.addProject({ path: "/tmp/test-project", name: "Test" });

		expect(data.updateProject).not.toHaveBeenCalledWith(project.id, { gitWorkflow: false });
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

	it("auto-configures only when asked, and reports the keys it wrote", async () => {
		const { autoConfigureProject } = await import("../project-autoconfig");
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);

		const plain = await handlers.addProject({ path: "/tmp/test-project", name: "Test" });
		expect(autoConfigureProject).not.toHaveBeenCalled();
		expect(plain).not.toHaveProperty("autoConfigured");

		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test", autoConfigure: true });
		expect(autoConfigureProject).toHaveBeenCalledWith(project);
		expect(result).toMatchObject({ ok: true, autoConfigured: { written: ["devScript"] } });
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

	it("still adds the project when auto-configure fails", async () => {
		const { autoConfigureProject } = await import("../project-autoconfig");
		vi.mocked(autoConfigureProject).mockRejectedValueOnce(new Error("EACCES"));
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);

		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test", autoConfigure: true });
		expect(result).toMatchObject({ ok: true, autoConfigured: { written: [], failed: true } });
	});

	it("succeeds even if default branch detection fails", async () => {
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockRejectedValue(new Error("no remote"));
		// updateProject not called because getDefaultBranch threw

		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test Project" });
		expect(result).toEqual({ ok: true, project });
	});

	it("returns error when data.addProject throws", async () => {
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockRejectedValue(new Error("disk full"));

		const result = await handlers.addProject({ path: "/tmp/test", name: "Test" });
		expect(result).toEqual({ ok: false, error: "Error: disk full" });
	});

	// The renderer keeps this exact object until the next getProjects, and
	// getProjects is not polled. A raw record left `defaultCompareRef` unresolved,
	// which the UI then rendered as `origin/<base>` in a repo with no remote.
	it("returns the new project with its config already resolved", async () => {
		const project = makeProject({ defaultBaseBranch: "main", defaultCompareRef: undefined });
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);
		vi.mocked(repoConfig.resolveProjectConfig).mockImplementationOnce(
			async (p: any) => ({ ...p, defaultCompareRef: "main" }),
		);

		const result = await handlers.addProject({ path: "/tmp/local-only", name: "Local Only" });

		expect(result.ok).toBe(true);
		expect((result as { ok: true; project: Project }).project.defaultCompareRef).toBe("main");
	});

	it("still returns the project when config resolution fails", async () => {
		const project = makeProject();
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);
		vi.mocked(repoConfig.resolveProjectConfig).mockRejectedValueOnce(new Error("bad config"));

		const result = await handlers.addProject({ path: "/tmp/test-project", name: "Test Project" });

		expect(result).toEqual({ ok: true, project });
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

describe("handlers.addVirtualProject", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates a virtual project on success", async () => {
		const project = makeProject({ id: "v1", name: "Operations", kind: "virtual" });
		vi.mocked(data.addVirtualProject).mockResolvedValue(project);

		const result = await handlers.addVirtualProject({ name: "Operations" });
		expect(result).toEqual({ ok: true, project });
		expect(data.addVirtualProject).toHaveBeenCalledWith("Operations");
	});

	it("falls back to 'Operations' for a blank name", async () => {
		const project = makeProject({ id: "v1", name: "Operations", kind: "virtual" });
		vi.mocked(data.addVirtualProject).mockResolvedValue(project);

		await handlers.addVirtualProject({ name: "   " });
		expect(data.addVirtualProject).toHaveBeenCalledWith("Operations");
	});

	it("returns error when data.addVirtualProject throws", async () => {
		vi.mocked(data.addVirtualProject).mockRejectedValue(new Error("disk full"));
		const result = await handlers.addVirtualProject({ name: "Ops" });
		expect(result).toEqual({ ok: false, error: "Error: disk full" });
	});
});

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

	it("pushes sampled cloneProgress messages when progressId is provided", async () => {
		vi.useFakeTimers();
		try {
			const project = makeProject({ path: "/base/my-repo", name: "my-repo" });
			vi.mocked(existsSync).mockReturnValue(false);
			let resolveClone!: (v: { ok: boolean; path: string }) => void;
			vi.mocked(git.cloneRepo).mockImplementation((_url, _dir, onProgress) => {
				onProgress?.(["Cloning into 'my-repo'...", "Receiving objects: 50% (5/10)"]);
				return new Promise((resolve) => { resolveClone = resolve; });
			});
			vi.mocked(git.isGitRepo).mockResolvedValue(true);
			vi.mocked(data.addProject).mockResolvedValue(project);
			vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
			vi.mocked(data.updateProject).mockResolvedValue(project);

			const push = vi.fn();
			setPushMessage(push);

			const promise = handlers.cloneAndAddProject({
				url: "https://github.com/user/my-repo.git",
				baseDir: "/base",
				repoName: "my-repo",
				progressId: "pid-1",
			});

			await vi.advanceTimersByTimeAsync(200);
			expect(push).toHaveBeenCalledWith("cloneProgress", {
				progressId: "pid-1",
				lines: ["Cloning into 'my-repo'...", "Receiving objects: 50% (5/10)"],
			});

			// Unchanged output is not re-pushed on the next tick.
			await vi.advanceTimersByTimeAsync(200);
			expect(push).toHaveBeenCalledTimes(1);

			resolveClone({ ok: true, path: "/base/my-repo" });
			await expect(promise).resolves.toEqual({ ok: true, project });
		} finally {
			vi.useRealTimers();
		}
	});

	it("returns error when clone fails", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		vi.mocked(git.cloneRepo).mockResolvedValue({
			ok: false,
			path: "/base/my-repo",
			error: "fatal: repository not found",
		});

		const result = await handlers.cloneAndAddProject({
			url: "https://github.com/user/my-repo.git",
			baseDir: "/base",
			repoName: "my-repo",
		});

		expect(result).toEqual({
			ok: false,
			error: "Clone failed: fatal: repository not found",
		});
	});

	it("reuses existing directory if it is a git repo", async () => {
		const project = makeProject({ path: "/base/my-repo" });
		vi.mocked(existsSync).mockReturnValue(true);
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
		expect(git.cloneRepo).not.toHaveBeenCalled();
	});

	it("returns error when directory exists but is not a git repo", async () => {
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(git.isGitRepo).mockResolvedValue(false);

		const result = await handlers.cloneAndAddProject({
			url: "https://github.com/user/my-repo.git",
			baseDir: "/base",
			repoName: "my-repo",
		});

		expect(result).toEqual({
			ok: false,
			error: "Directory already exists: /base/my-repo",
		});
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

	it("creates a new folder and returns its path", async () => {
		vi.mocked(existsSync).mockImplementation((p: any) => p === "/tmp/parent");
		const result = await handlers.createDirectory({ parentPath: "/tmp/parent", name: "new-folder" });
		expect(result).toEqual({ ok: true, path: "/tmp/parent/new-folder" });
		expect(mkdirSync).toHaveBeenCalledWith("/tmp/parent/new-folder", { recursive: false });
	});

	it("rejects empty names", async () => {
		const result = await handlers.createDirectory({ parentPath: "/tmp", name: "   " });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(/empty/i);
	});

	it("rejects names containing path separators", async () => {
		const result = await handlers.createDirectory({ parentPath: "/tmp", name: "a/b" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(/invalid characters/i);
	});

	it("rejects when the target already exists", async () => {
		vi.mocked(existsSync).mockReturnValue(true);
		const result = await handlers.createDirectory({ parentPath: "/tmp", name: "dupe" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(/already exists/i);
	});

	it("rejects when parent does not exist", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		const result = await handlers.createDirectory({ parentPath: "/nope", name: "x" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(/parent/i);
	});

	it("rejects relative parent paths", async () => {
		const result = await handlers.createDirectory({ parentPath: "relative/path", name: "x" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toMatch(/absolute/i);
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

	function registerSucceeds(project: Project) {
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		vi.mocked(data.addProject).mockResolvedValue(project);
		vi.mocked(git.getDefaultBranch).mockResolvedValue("main");
		vi.mocked(data.updateProject).mockResolvedValue(project);
	}

	it("passes through to addProject when the folder is already a git repo", async () => {
		const project = makeProject();
		registerSucceeds(project);

		const result = await handlers.initAndAddProject({ path: "/tmp/existing-repo", name: "Existing" });
		expect(result).toEqual({ ok: true, project });
		expect(gitInit.initGitInPlace).not.toHaveBeenCalled();
	});

	it("initializes an empty folder without asking", async () => {
		const project = makeProject({ path: "/tmp/fresh" });
		vi.mocked(gitInit.probeGitInit).mockResolvedValue({ ...offer, path: "/tmp/fresh", existingEntries: 0 });
		vi.mocked(readdirSync).mockReturnValue([".DS_Store"] as any);
		vi.mocked(gitInit.initGitInPlace).mockResolvedValue({ ok: true, offer: { ...offer, path: "/tmp/fresh" } });
		registerSucceeds(project);

		const result = await handlers.initAndAddProject({ path: "/tmp/fresh", name: "Fresh" });
		expect(result).toEqual({ ok: true, project });
		expect(gitInit.initGitInPlace).toHaveBeenCalledWith("/tmp/fresh");
		expect(data.addProject).toHaveBeenCalledWith("/tmp/fresh", "Fresh");
	});

	it("asks before touching a non-empty folder, returning what would happen", async () => {
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);
		vi.mocked(readdirSync).mockReturnValue(["src", "package.json"] as any);

		const result = await handlers.initAndAddProject({ path: "/tmp/messy", name: "Messy" });
		expect(result).toEqual({ ok: false, error: expect.stringMatching(/not empty/i), gitInit: offer });
		expect(gitInit.initGitInPlace).not.toHaveBeenCalled();
		expect(data.addProject).not.toHaveBeenCalled();
	});

	it("initializes a non-empty folder once the user confirmed", async () => {
		const project = makeProject({ path: "/tmp/messy" });
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);
		vi.mocked(readdirSync).mockReturnValue(["src", "package.json"] as any);
		vi.mocked(gitInit.initGitInPlace).mockResolvedValue({ ok: true, offer });
		registerSucceeds(project);

		const result = await handlers.initAndAddProject({ path: "/tmp/messy", name: "Messy", initNonEmpty: true });
		expect(result).toEqual({ ok: true, project, gitInit: offer });
	});

	it("auto-configures the folder it initialized when asked", async () => {
		const { autoConfigureProject } = await import("../project-autoconfig");
		const project = makeProject({ path: "/tmp/messy" });
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);
		vi.mocked(readdirSync).mockReturnValue(["src", "package.json"] as any);
		vi.mocked(gitInit.initGitInPlace).mockResolvedValue({ ok: true, offer });
		registerSucceeds(project);

		const result = await handlers.initAndAddProject({ path: "/tmp/messy", name: "Messy", initNonEmpty: true, autoConfigure: true });
		expect(autoConfigureProject).toHaveBeenCalledWith(project);
		expect(result).toMatchObject({ ok: true, autoConfigured: { written: ["devScript"] }, gitInit: offer });
	});

	it("surfaces an initialization failure and registers nothing", async () => {
		vi.mocked(gitInit.probeGitInit).mockResolvedValue(offer);
		vi.mocked(readdirSync).mockReturnValue(["src"] as any);
		vi.mocked(gitInit.initGitInPlace).mockResolvedValue({ ok: false, error: "git init failed: Permission denied" });

		const result = await handlers.initAndAddProject({ path: "/tmp/messy", initNonEmpty: true });
		expect(result).toEqual({ ok: false, error: "git init failed: Permission denied" });
		expect(data.addProject).not.toHaveBeenCalled();
	});

	it("refuses a folder git cannot vouch for", async () => {
		vi.mocked(git.isGitRepo).mockResolvedValue(false);

		const result = await handlers.initAndAddProject({ path: "/tmp/odd", initNonEmpty: true });
		expect(result.ok).toBe(false);
		expect(gitInit.initGitInPlace).not.toHaveBeenCalled();
	});

	it("rejects a path that does not exist", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		const result = await handlers.initAndAddProject({ path: "/nope", name: "X" });
		expect(result.ok).toBe(false);
	});
});

// ================================================================
// handlers.removeProject
// ================================================================

describe("handlers.removeProject", () => {
	beforeEach(() => vi.clearAllMocks());

	it("delegates to data.removeProject", async () => {
		vi.mocked(data.removeProject).mockResolvedValue(undefined);
		await handlers.removeProject({ projectId: "proj-1" });
		expect(data.removeProject).toHaveBeenCalledWith("proj-1");
	});
});

// handlers.updateProjectSettings was removed — settings now live in .dev3/config.json

// ================================================================
// handlers.getGlobalSettings / saveGlobalSettings
// ================================================================

describe("handlers.getGlobalSettings", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns settings from loadSettings", async () => {
		const settings = { updateChannel: "beta" } as unknown as GlobalSettings;
		vi.mocked(loadSettings).mockResolvedValue(settings);

		const result = await handlers.getGlobalSettings();
		expect(result).toEqual(settings);
	});
});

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

	// A remote tab left open across the update still sends the pre-split key.
	it("resolves the needs-you chimes from a pre-split snapshot without overriding stored choices", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ playSoundOnTaskReview: false } as unknown as GlobalSettings);
		await handlers.saveGlobalSettings({ playSoundOnTaskNeedsYou: true } as unknown as GlobalSettings);

		const saved = vi.mocked(saveSettings).mock.calls[0][0];
		expect(saved).toMatchObject({ playSoundOnTaskQuestions: true, playSoundOnTaskReview: false });
		expect(push).toHaveBeenCalledWith("globalSettingsUpdated", saved);
	});

	// Starring a preset in Settings has to reach the launch dialog, which keeps
	// its own copy of the settings: without the push the favorite was saved and
	// invisible everywhere but the screen it was starred on.
	it("broadcasts the settings after a favorite is toggled", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as GlobalSettings);
		await handlers.toggleFavoriteAgent({ agentId: "builtin-claude", configId: "cfg-1" });
		expect(push).toHaveBeenCalledWith(
			"globalSettingsUpdated",
			expect.objectContaining({
				favorites: [expect.objectContaining({ agentId: "builtin-claude", configId: "cfg-1" })],
			}),
		);
	});

	// `openInApp` launches these by id: an entry that names a path, an option or a built-in id never reaches
	// the file. Dropped rather than refused, so a half-filled row cannot fail an unrelated toggle.
	it("stores only the external apps that can be launched", async () => {
		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		const fork = { id: "custom-fork", name: "Fork", macAppName: "Fork" };
		await handlers.saveGlobalSettings({
			externalApps: [
				fork,
				{ id: "a", name: "A", macAppName: "/System/Applications/Utilities/Terminal.app" },
				{ id: "b", name: "B", macAppName: "--args" },
				{ id: "terminal", name: "Not Terminal", macAppName: "Script Editor" },
				{ id: "custom-fork", name: "Twin", macAppName: "Calculator" },
				{ id: "c", name: "", macAppName: "" },
				"Terminal",
			],
		} as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.calls[0][0].externalApps).toEqual([fork]);
	});

	it("clears the list when no external app can be launched", async () => {
		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		await handlers.saveGlobalSettings({ externalApps: [{ id: "x", name: "X", macAppName: "/bin/sh" }] } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.calls[0][0].externalApps).toBeUndefined();
	});

	// The Beige sliders save through setTmuxTheme, after the Settings snapshot was taken:
	// trusting the payload put the tone back on the next unrelated toggle.
	it("keeps the stored beige tone when the renderer's snapshot predates it", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", beigeDepth: 0.8, beigeWarmth: 0.9 } as GlobalSettings);

		await handlers.saveGlobalSettings({ updateChannel: "beta", beigeDepth: 0.15, beigeWarmth: 0.5 } as unknown as GlobalSettings);

		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ updateChannel: "beta", beigeDepth: 0.8, beigeWarmth: 0.9 }));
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

	// A snapshot without the key turned the beta off and hid every harness task (review W5 of <pr:2563>).
	it("keeps the stored Own harness switch unless the payload names it", async () => {
		vi.mocked(data.loadProjects).mockResolvedValue([]);
		vi.mocked(loadSettings).mockResolvedValue({ experimentalOwnHarness: true } as GlobalSettings);
		await handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].experimentalOwnHarness).toBe(true);

		await handlers.saveGlobalSettings({ updateChannel: "beta", experimentalOwnHarness: false } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].experimentalOwnHarness).toBe(false);

		vi.mocked(loadSettings).mockResolvedValue({ experimentalOwnHarness: false } as GlobalSettings);
		await handlers.saveGlobalSettings({ updateChannel: "beta", experimentalOwnHarness: undefined } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].experimentalOwnHarness).toBe(false);

		// Nobody chose: the save must not invent a choice.
		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		await handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].experimentalOwnHarness).toBeUndefined();
	});

	// The Auto default is set from the account surfaces, never from this snapshot;
	// trusting the payload switched Auto off (or back on) on the next unrelated save.
	it("keeps the stored Auto account default whatever the renderer's snapshot says", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ autoAccountDefault: { claude: true } } as GlobalSettings);
		await handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].autoAccountDefault).toEqual({ claude: true });

		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		await handlers.saveGlobalSettings({ autoAccountDefault: { codex: true } } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].autoAccountDefault).toBeUndefined();
	});

	it("keeps the stored app-wide Auto exclusions whatever the renderer's snapshot says", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ autoAccountExclusions: ["cl-1"] } as GlobalSettings);
		await handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].autoAccountExclusions).toEqual(["cl-1"]);
	});

	it("adds and removes one login's app-wide Auto exclusion", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ autoAccountExclusions: ["cl-1"] } as GlobalSettings);
		await handlers.setAutoAccountExcluded({ kind: "claude", accountId: null, excluded: true });
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].autoAccountExclusions).toEqual(["cl-1", "system:claude"]);

		await handlers.setAutoAccountExcluded({ kind: "claude", accountId: "cl-1", excluded: false });
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].autoAccountExclusions).toBeUndefined();

		await expect(handlers.setAutoAccountExcluded({ kind: "omp", accountId: "o-1", excluded: true })).rejects.toThrow();
	});

	it("takes an agy account out of Auto in every project by its id", async () => {
		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		await handlers.setAutoAccountExcluded({ kind: "agy", accountId: "agy-1", excluded: true });
		expect(vi.mocked(saveSettings).mock.lastCall?.[0].autoAccountExclusions).toEqual(["agy-1"]);
	});

	// The switch has to reach the collector in this session: a diagnostic that
	// only starts at the next launch is useless while the app is misbehaving.
	it("starts and stops the freeze collector when the stored switch changes", async () => {
		const { applyFreezeDiagnosticsSetting } = await import("../freeze-diagnostics");
		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		await handlers.saveGlobalSettings({ freezeDiagnosticsEnabled: true } as GlobalSettings);
		expect(applyFreezeDiagnosticsSetting).toHaveBeenCalledWith(true);

		vi.mocked(applyFreezeDiagnosticsSetting).mockClear();
		vi.mocked(loadSettings).mockResolvedValue({ freezeDiagnosticsEnabled: true } as GlobalSettings);
		await handlers.saveGlobalSettings({} as GlobalSettings);
		expect(applyFreezeDiagnosticsSetting).toHaveBeenCalledWith(false);
	});

	// An unrelated save must not restart a live collector (it would open a new
	// journal and reset the per-run sample budget).
	it("leaves the freeze collector alone when the switch did not change", async () => {
		const { applyFreezeDiagnosticsSetting } = await import("../freeze-diagnostics");
		vi.mocked(loadSettings).mockResolvedValue({ freezeDiagnosticsEnabled: true } as GlobalSettings);
		await handlers.saveGlobalSettings({ freezeDiagnosticsEnabled: true, updateChannel: "beta" } as unknown as GlobalSettings);
		expect(applyFreezeDiagnosticsSetting).not.toHaveBeenCalled();
	});

	describe("log retention", () => {
		it("keeps the stored retention whatever the renderer's snapshot says, and never prunes", async () => {
			const { pruneAllLogs } = await import("../log-retention");
			vi.mocked(loadSettings).mockResolvedValue({ logRetentionDays: "forever" } as GlobalSettings);
			await handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);
			expect(vi.mocked(saveSettings).mock.lastCall?.[0].logRetentionDays).toBe("forever");

			await handlers.saveGlobalSettings({ logRetentionDays: 30 } as unknown as GlobalSettings);
			expect(vi.mocked(saveSettings).mock.lastCall?.[0].logRetentionDays).toBe("forever");
			expect(pruneAllLogs).not.toHaveBeenCalled();
		});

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

		it("serializes with a snapshot save, so a stale load cannot write the old retention back", async () => {
			let stored = { logRetentionDays: 365 } as GlobalSettings;
			let release: () => void = () => {};
			const gate = new Promise<void>((resolve) => { release = resolve; });
			vi.mocked(data.loadProjects).mockResolvedValue([]);
			// The snapshot save's load is the slow one; the retention change arrives while it is in flight.
			vi.mocked(loadSettings)
				.mockImplementationOnce(async () => { const seen = { ...stored }; await gate; return seen; })
				.mockImplementationOnce(async () => ({ ...stored }));
			vi.mocked(saveSettings)
				.mockImplementationOnce(async (next) => { stored = next; })
				.mockImplementationOnce(async (next) => { stored = next; });

			const snapshotSave = handlers.saveGlobalSettings({ updateChannel: "beta" } as unknown as GlobalSettings);
			const retentionChange = handlers.setLogRetention({ value: 90, expectedCurrent: 365 });
			release();
			await Promise.all([snapshotSave, retentionChange]);

			expect(stored.logRetentionDays).toBe(90);
			expect(stored).toMatchObject({ updateChannel: "beta" });
		});

		it("rejects a value that is not a positive whole day count or forever", async () => {
			for (const value of [0, -3, 1.5, "90", null, Number.NaN]) {
				await expect(handlers.setLogRetention({ value: value as never, expectedCurrent: 365 })).rejects.toThrow();
				await expect(handlers.setLogRetention({ value: 90, expectedCurrent: value as never })).rejects.toThrow();
			}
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

		it("decides to prune from the retention the caller saw, which the lock proved is the stored one", async () => {
			const { pruneAllLogs } = await import("../log-retention");
			vi.mocked(data.loadProjects).mockResolvedValue([]);
			// A stale load says 30; the lock check against `expectedCurrent` is what vouches for "forever".
			vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
			await handlers.setLogRetention({ value: 90, expectedCurrent: "forever" });
			expect(pruneAllLogs).toHaveBeenLastCalledWith([], 90);
		});

		it("still saves and broadcasts when the immediate prune fails", async () => {
			const { pruneAllLogs } = await import("../log-retention");
			vi.mocked(pruneAllLogs).mockImplementationOnce(() => {
				throw new Error("disk");
			});
			vi.mocked(data.loadProjects).mockResolvedValue([]);
			vi.mocked(loadSettings).mockResolvedValue({ logRetentionDays: 365 } as GlobalSettings);
			await expect(handlers.setLogRetention({ value: 90, expectedCurrent: 365 })).resolves.toMatchObject({ logRetentionDays: 90 });
			expect(push).toHaveBeenCalledWith("globalSettingsUpdated", expect.objectContaining({ logRetentionDays: 90 }));
		});

		it("rejects a usage retention that is not a positive whole day count", async () => {
			const { collectLogRetentionUsage } = await import("../log-retention");
			for (const retentionDays of [0, -1, 1.5, Number.NaN, "90"]) {
				await expect(handlers.getLogRetentionUsage({ retentionDays: retentionDays as never })).rejects.toThrow(/Invalid log retention/);
			}
			expect(collectLogRetentionUsage).not.toHaveBeenCalled();
		});

		it("passes the asked retention on when reporting the usage", async () => {
			const { collectLogRetentionUsage } = await import("../log-retention");
			vi.mocked(data.loadProjects).mockResolvedValue([]);
			await expect(handlers.getLogRetentionUsage({ retentionDays: 90 })).resolves.toEqual({ days: [{ day: "2026-11-01", bytes: 10 }] });
			expect(collectLogRetentionUsage).toHaveBeenLastCalledWith([], 90);
			await handlers.getLogRetentionUsage();
			expect(collectLogRetentionUsage).toHaveBeenLastCalledWith([], undefined);
		});
	});

	it("does not release Focus Mode when an optional patch omits it", async () => {
		_resetWatchedNotificationState();
		setFocusMode(true);

		await handlers.saveGlobalSettings({ updateChannel: "stable" } as GlobalSettings);

		expect(isNotificationSuppressed()).toBe(true);
		_resetWatchedNotificationState();
	});

	// Changing the shell re-sources the tmux config, which goes through
	// applyTmuxTheme — and that call also PINS the active themed config. Reading
	// the theme off an absent `resolvedTheme` would darken a light-theme user's
	// terminals on a change that has nothing to do with the theme.
	it.skipIf(process.platform === "win32")(
		"keeps the live theme when the shell changes and the snapshot carries no resolvedTheme",
		async () => {
			vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as GlobalSettings);
			await handlers.setTmuxTheme({ theme: "light" });
			vi.mocked(pty.applyTmuxTheme).mockClear();

			await handlers.saveGlobalSettings({ updateChannel: "stable", terminalShell: "sh" } as GlobalSettings);

			// No `paneDimming`: a shell change must not override the server-wide
			// dimming choice another dev3 instance may have made since.
			expect(pty.applyTmuxTheme).toHaveBeenCalledWith("light", {});
		},
	);

	it.skipIf(process.platform === "win32")("leaves tmux alone when the shell did not change", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", terminalShell: "sh" } as GlobalSettings);

		await handlers.saveGlobalSettings({ updateChannel: "stable", terminalShell: "sh" } as GlobalSettings);

		expect(pty.applyTmuxTheme).not.toHaveBeenCalled();
	});

	// The toggle is an explicit override of the server-wide choice: it has to
	// reach the live server at once, whichever instance the user clicked in.
	it.skipIf(process.platform === "win32")("overrides the server-wide choice when pane dimming is switched off", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as GlobalSettings);

		await handlers.saveGlobalSettings({ updateChannel: "stable", dimInactivePanes: false } as GlobalSettings);

		expect(pty.applyTmuxTheme).toHaveBeenCalledWith(expect.any(String), { paneDimming: false });
	});

	it.skipIf(process.platform === "win32")("overrides the server-wide choice when pane dimming is switched back on", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", dimInactivePanes: false } as GlobalSettings);

		await handlers.saveGlobalSettings({ updateChannel: "stable", dimInactivePanes: true } as GlobalSettings);

		expect(pty.applyTmuxTheme).toHaveBeenCalledWith(expect.any(String), { paneDimming: true });
	});

	it.skipIf(process.platform === "win32")("leaves tmux alone when pane dimming stays at its default", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as GlobalSettings);

		await handlers.saveGlobalSettings({ updateChannel: "stable", dimInactivePanes: true } as GlobalSettings);

		expect(pty.applyTmuxTheme).not.toHaveBeenCalled();
	});
});

describe("handlers.setTmuxTheme", () => {
	beforeEach(() => vi.clearAllMocks());

	it("persists the theme preference and resolved theme before applying tmux theme", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
		} as GlobalSettings);

		await handlers.setTmuxTheme({ theme: "light", preference: "system" });

		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			theme: "system",
			resolvedTheme: "light",
		}));
		expect(pty.applyTmuxTheme).toHaveBeenCalledWith("light");
	});

	it("saves a new beige tone and broadcasts it so other windows follow", async () => {
		const push = vi.fn();
		setPushMessage(push);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", theme: "beige", beigeDepth: 0.15, beigeWarmth: 0.5 } as GlobalSettings);

		await handlers.setTmuxTheme({ theme: "light", preference: "beige", beigeTone: { depth: 0.6, warmth: 0.5 } });

		const saved = vi.mocked(saveSettings).mock.calls[0][0];
		expect(saved).toMatchObject({ theme: "beige", beigeDepth: 0.6, beigeWarmth: 0.5 });
		expect(push).toHaveBeenCalledWith("globalSettingsUpdated", saved);
		expect(pty.applyTmuxTheme).toHaveBeenCalledWith("beige");
	});

	it("keeps the saved tone and stays quiet when a window sends none", async () => {
		const push = vi.fn();
		setPushMessage(push);
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", beigeDepth: 0.6, beigeWarmth: 0.7 } as GlobalSettings);

		await handlers.setTmuxTheme({ theme: "light", preference: "beige" });

		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ beigeDepth: 0.6, beigeWarmth: 0.7 }));
		expect(push).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.getAgents / saveAgents
// ================================================================

describe("handlers.getAgents", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns all agents", async () => {
		const agentList = [{ id: "a1", name: "Claude" }];
		vi.mocked(agents.getAllAgents).mockResolvedValue(agentList as any);

		const result = await handlers.getAgents();
		expect(result).toEqual(agentList);
	});
});

describe("handlers.saveAgents", () => {
	beforeEach(() => vi.clearAllMocks());

	it("saves agents", async () => {
		const agentList = [{ id: "a1", name: "Claude" }];
		await handlers.saveAgents({ agents: agentList as any });
		expect(agents.saveAllAgents).toHaveBeenCalledWith(agentList);
	});

	it("never stores the virtual dev3 agent the renderer lists", async () => {
		const agentList = [{ id: "a1", name: "Claude" }, { id: "builtin-dev3", name: "dev3" }];
		await handlers.saveAgents({ agents: agentList as any });
		expect(agents.saveAllAgents).toHaveBeenCalledWith([agentList[0]]);
	});
});

// ================================================================
// handlers.getTasks
// ================================================================

describe("handlers.getTasks", () => {
	beforeEach(() => vi.clearAllMocks());

	it("loads tasks for the given project", async () => {
		const project = makeProject();
		const tasks = [makeTask(), makeTask({ id: "task-2" })];
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue(tasks);

		const result = await handlers.getTasks({ projectId: "proj-1" });
		expect(result).toEqual(tasks);
		expect(data.getProject).toHaveBeenCalledWith("proj-1");
		expect(data.loadTasks).toHaveBeenCalledWith(project);
	});

	it("sends finished tasks as cards only to a browser page that asks; the desktop app and an older page get them whole", async () => {
		const finished = makeTask({ id: "old", status: "completed", description: "long text" });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([finished]);
		const ask = { projectId: "proj-1", finishedTasks: "card" as const };

		expect(await handlers.getTasks(ask)).toEqual([finished]);
		expect(await runAsRemoteRpc(() => handlers.getTasks({ projectId: "proj-1" }))).toEqual([finished]);
		expect((await runAsRemoteRpc(() => handlers.getTasks(ask)))[0]).toMatchObject({ id: "old", description: "", cardOnly: "bare" });
		expect(await handlers.getTaskDetails({ projectId: "proj-1", taskId: "old" })).toEqual(finished);
		expect(await handlers.getTaskDetails({ projectId: "proj-1", taskId: "gone" })).toBeNull();
		expect(await handlers.getFinishedTaskDescriptions({ projectId: "proj-1" })).toEqual({ old: "long text" });
	});
});

describe("handlers.getAllProjectTasks", () => {
	beforeEach(() => vi.clearAllMocks());

	it("includes virtual (Operations) boards so active operations are surfaced", async () => {
		// Feeds the dashboard's per-project active tasks AND the working-folder
		// conflict check — both dead for operations if virtual boards are skipped.
		const git = makeProject({ id: "g1" });
		const ops = makeProject({ id: "vp1", kind: "virtual", builtin: true });
		vi.mocked(data.loadProjects).mockResolvedValue([git]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([ops]);
		vi.mocked(data.loadTasks).mockImplementation(async (project: Project) =>
			project.id === "vp1" ? [makeTask({ id: "op1", projectId: "vp1", status: "in-progress" })] : [],
		);

		const result = await handlers.getAllProjectTasks();

		const opsEntry = result.find((r) => r.projectId === "vp1");
		expect(opsEntry).toBeDefined();
		expect(opsEntry!.tasks.map((t) => t.id)).toEqual(["op1"]);
	});
});

// ================================================================
// handlers.createTask
// ================================================================

describe("handlers.createTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates a todo task without worktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null, branchName: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		const result = await handlers.createTask({
			projectId: "proj-1",
			description: "New task",
		});
		expect(result).toEqual(task);
		expect(data.addTask).toHaveBeenCalledWith(project, "New task", "todo", undefined);
		expect(git.createWorktree).not.toHaveBeenCalled();
	});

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
			{ terminalAlive: expect.any(Function) },
		);
		expect(pty.createSession).toHaveBeenCalled();
	});

	describe("Operations task with a work folder", () => {
		const vproject = () => makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });

		it("attaches the repo that contains the folder", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce("/Users/me/work/repo");
			vi.mocked(git.getDefaultBranch).mockResolvedValueOnce("trunk");

			await handlers.createTask({ projectId: "vp1", description: "ops", opsWorkDir: "/Users/me/work/repo/sub" });

			expect(git.getRepoTopLevel).toHaveBeenCalledWith("/Users/me/work/repo/sub");
			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(
				expect.objectContaining({ opsWorkDir: "/Users/me/work/repo/sub", attachedRepo: "/Users/me/work/repo", baseBranch: "trunk" }),
			);
		});

		it("worktree mode stores the repo, its default branch as base, and no opsWorkDir", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce("/Users/me/work/repo");
			vi.mocked(git.getDefaultBranch).mockResolvedValueOnce("master");

			await handlers.createTask({ projectId: "vp1", description: "ops", opsWorkDir: "/Users/me/work/repo/sub", opsWorktree: true });

			expect(git.getDefaultBranch).toHaveBeenCalledWith("/Users/me/work/repo", { local: true });
			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual({
				attachedRepo: "/Users/me/work/repo", opsWorktree: true, baseBranch: "master",
			});
		});

		it("worktree mode on a folder that is not a repo changes nothing", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce(null);

			await handlers.createTask({ projectId: "vp1", description: "ops", opsWorkDir: "/Users/me/Downloads", opsWorktree: true });

			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual({ opsWorkDir: "/Users/me/Downloads" });
		});

		it("attaches nothing for a repo inside another task's managed dir, keeping the folder", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce("/tmp/test-dev3/ops/operations/other/work/clone");

			await handlers.createTask({ projectId: "vp1", description: "ops", opsWorkDir: "/tmp/test-dev3/ops/operations/other/work/clone", opsWorktree: true });

			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual({ opsWorkDir: "/tmp/test-dev3/ops/operations/other/work/clone" });
		});

		it("attaches nothing when the folder is not inside a repo", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce(null);

			await handlers.createTask({ projectId: "vp1", description: "ops", opsWorkDir: "/Users/me/Downloads" });

			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual({ opsWorkDir: "/Users/me/Downloads" });
		});

		it("does not look for a repo without a work folder", async () => {
			vi.mocked(data.getProject).mockResolvedValue(vproject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ projectId: "vp1", status: "todo" }));

			await handlers.createTask({ projectId: "vp1", description: "ops" });

			expect(git.getRepoTopLevel).not.toHaveBeenCalled();
			expect(vi.mocked(data.addTask).mock.calls[0][3]).toBeUndefined();
		});
	});

	it("defaults to 'todo' when status is not provided", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		await handlers.createTask({ projectId: "proj-1", description: "task" });
		expect(data.addTask).toHaveBeenCalledWith(project, "task", "todo", undefined);
	});

	it("records a GUI create as the user even when the request names an origin", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.addTask).mockResolvedValue(makeTask({ status: "todo" }));

		await handlers.createTask({ projectId: "proj-1", description: "task", origin: { kind: "task", taskId: "x", projectId: "p" } } as never);
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toBeUndefined();
	});

	it("creates a terminal task directly without replaying completion effects", async () => {
		const project = makeProject();
		const task = makeTask({ status: "completed", worktreePath: null, branchName: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.createTask({
			projectId: "proj-1",
			description: "Already done",
			status: "completed",
		});

		expect(result).toBe(task);
		expect(data.addTask).toHaveBeenCalledWith(project, "Already done", "completed", undefined);
		expect(push).not.toHaveBeenCalledWith("taskSound", expect.anything());
	});

	it("passes existingBranch to addTask and createWorktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: null, existingBranch: "feature/login" });
		const updatedTask = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feature/login" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "feature/login" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		await handlers.createTask({
			projectId: "proj-1",
			description: "Continue login work",
			status: "in-progress",
			existingBranch: "feature/login",
		});
		expect(data.addTask).toHaveBeenCalledWith(project, "Continue login work", "todo", { existingBranch: "feature/login" });
		expect(git.createWorktree).toHaveBeenCalledWith(
			project,
			expect.objectContaining({ id: task.id, status: "todo", existingBranch: "feature/login" }),
			"feature/login",
			undefined,
			{ terminalAlive: expect.any(Function) },
		);
	});

	it("does not pass existingBranch when not provided", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		await handlers.createTask({ projectId: "proj-1", description: "task" });
		expect(data.addTask).toHaveBeenCalledWith(project, "task", "todo", undefined);
		expect(git.createWorktree).not.toHaveBeenCalled();
	});

	it("scratch task creates a todo task with placeholder title and scratch flag, no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		const result = await handlers.createTask({
			projectId: "proj-1",
			description: "ignored typed text",
			scratch: true,
		});

		expect(result).toEqual(task);
		const addTaskCall = vi.mocked(data.addTask).mock.calls[0];
		expect(addTaskCall[0]).toEqual(project);
		// Placeholder matches `Scratch — HH:MM` (em dash, 2-digit hours/minutes).
		expect(addTaskCall[1]).toMatch(/^Scratch \u2014 \d{2}:\d{2}$/);
		expect(addTaskCall[2]).toBe("todo");
		expect(addTaskCall[3]).toEqual({ scratch: true });
		// No worktree, no agent spawn — scratch just creates the todo row, the
		// Launch Variants modal will spawn the agent later.
		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("scratch task ignores any incoming status (always todo)", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		await handlers.createTask({
			projectId: "proj-1",
			description: "",
			scratch: true,
			status: "in-progress", // should be ignored
		});

		expect(vi.mocked(data.addTask).mock.calls[0][2]).toBe("todo");
		expect(git.createWorktree).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.listBranches / fetchBranches
// ================================================================

describe("handlers.listBranches", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns branches from git.listBranches", async () => {
		const project = makeProject();
		const branches = [
			{ name: "main", isRemote: false },
			{ name: "origin/main", isRemote: true },
		];
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.listBranches).mockResolvedValue(branches);

		const result = await handlers.listBranches({ projectId: "proj-1" });
		expect(result).toEqual(branches);
		expect(git.listBranches).toHaveBeenCalledWith(project.path);
	});
});

describe("handlers.fetchBranches", () => {
	beforeEach(() => vi.clearAllMocks());

	it("force-fetches origin (past any failure backoff) then returns branches", async () => {
		const project = makeProject();
		const branches = [
			{ name: "main", isRemote: false },
			{ name: "origin/feature", isRemote: true },
		];
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.listBranches).mockResolvedValue(branches);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);

		const result = await handlers.fetchBranches({ projectId: "proj-1" });
		expect(git.fetchOrigin).toHaveBeenCalledWith(project.path, undefined, undefined, { force: true });
		expect(git.listBranches).toHaveBeenCalledWith(project.path);
		expect(result).toEqual(branches);
	});
});

describe("handlers.getProjectCurrentBranch", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns branch, base-branch state, and dirty state", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(true);

		const result = await handlers.getProjectCurrentBranch({ projectId: "proj-1" });

		expect(result).toEqual({ branch: "feat/login", isBaseBranch: false, isDirty: true, behindOrigin: 0 });
		expect(git.getCurrentBranch).toHaveBeenCalledWith(project.path);
		expect(git.isWorktreeDirty).toHaveBeenCalledWith(project.path);
		// Behind-origin counting only applies to pullable branches (main/master)
		expect(git.getBehindOriginCount).not.toHaveBeenCalled();
	});

	it("returns behindOrigin count when on a pullable branch", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("main");
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(false);
		vi.mocked(git.getBehindOriginCount).mockResolvedValue(4);

		const result = await handlers.getProjectCurrentBranch({ projectId: "proj-1" });

		expect(result).toEqual({ branch: "main", isBaseBranch: true, isDirty: false, behindOrigin: 4 });
		expect(git.getBehindOriginCount).toHaveBeenCalledWith(project.path, "main");
	});

	it("reports behindOrigin 0 on detached HEAD", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue(null);
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(false);

		const result = await handlers.getProjectCurrentBranch({ projectId: "proj-1" });

		expect(result).toEqual({ branch: null, isBaseBranch: true, isDirty: false, behindOrigin: 0 });
		expect(git.getBehindOriginCount).not.toHaveBeenCalled();
	});

	it("shares one in-flight read between concurrent pollers, then reads afresh", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		let answer!: (branch: string) => void;
		vi.mocked(git.getCurrentBranch).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(false);

		const calls = [1, 2, 3].map(() => handlers.getProjectCurrentBranch({ projectId: "proj-1" }));
		await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
		answer("feat/x");
		const results = await Promise.all(calls);

		expect(results.map((r) => r.branch)).toEqual(["feat/x", "feat/x", "feat/x"]);
		expect(git.getCurrentBranch).toHaveBeenCalledTimes(1);

		vi.mocked(git.getCurrentBranch).mockResolvedValueOnce("feat/y");
		expect((await handlers.getProjectCurrentBranch({ projectId: "proj-1" })).branch).toBe("feat/y");
	});
});

describe("handlers.pullProjectMain", () => {
	beforeEach(() => vi.clearAllMocks());

	it("pulls on main and returns stdout", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("main");
		vi.mocked(git.pullOrigin).mockResolvedValue({
			ok: true,
			stdout: "Already up to date.",
			stderr: "",
		});

		const result = await handlers.pullProjectMain({ projectId: "proj-1" });

		expect(result).toEqual({
			ok: true,
			branch: "main",
			output: "Already up to date.",
			error: "",
		});
		expect(git.pullOrigin).toHaveBeenCalledWith(project.path, "main");
	});

	it("pulls on master", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("master");
		vi.mocked(git.pullOrigin).mockResolvedValue({
			ok: true,
			stdout: "Updating abc..def",
			stderr: "",
		});

		const result = await handlers.pullProjectMain({ projectId: "proj-1" });

		expect(result.ok).toBe(true);
		expect(result.branch).toBe("master");
		expect(git.pullOrigin).toHaveBeenCalledWith(project.path, "master");
	});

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

	it("refuses on detached HEAD", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue(null);

		const result = await handlers.pullProjectMain({ projectId: "proj-1" });

		expect(result.ok).toBe(false);
		expect(result.branch).toBeNull();
		expect(result.error).toMatch(/Detached HEAD/);
		expect(git.pullOrigin).not.toHaveBeenCalled();
	});

	it("returns stderr on pull failure", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("main");
		vi.mocked(git.pullOrigin).mockResolvedValue({
			ok: false,
			stdout: "",
			stderr: "fatal: unable to access",
		});

		const result = await handlers.pullProjectMain({ projectId: "proj-1" });

		expect(result.ok).toBe(false);
		expect(result.branch).toBe("main");
		expect(result.error).toBe("fatal: unable to access");
	});
});

// ================================================================
// handlers.moveTask
// ================================================================

/** Every tmux invocation the code made after `from`, as flat argv strings. */
function tmuxArgvSince(from: number): string[] {
	return mockSpawn.mock.calls
		.slice(from)
		.map((call) => (Array.isArray(call[0]) ? call[0].join(" ") : String(call[0])))
		.filter((argv) => /tmux/.test(argv));
}

describe("handlers.moveTask", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first" } as any);
	});

	it("calls off a guarded move on the task as it is when its turn comes, and makes one the guard allows", async () => {
		const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		mockTaskWrites(task);
		const move = { taskId: "task-1", projectId: "proj-1", newStatus: "user-questions", ifStatus: "review-by-user" } as const;

		await expect(moveTaskIf(move, (fresh) => fresh.status !== "review-by-user")).resolves.toMatchObject({ status: "review-by-user" });
		expect(data.updateTask).not.toHaveBeenCalled();
		await expect(moveTaskIf(move, (fresh) => fresh.status === "review-by-user")).resolves.toMatchObject({ status: "user-questions" });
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

	it("starts a dev3 variant with a folder and no PTY, then queues its description as the first message", async () => {
		const project = makeProject();
		const description = withPresetPrompt("Manage delivery", presetPromptForTaskType("coordinator", project, null));
		const task = makeTask({ taskType: "coordinator", description, status: "todo", worktreePath: null, agentId: "builtin-dev3", configId: "dev3-never-ask" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		expect(result.status).toBe("in-progress");
		// The description goes out once the folder exists, ahead of anything queued meanwhile (decision B).
		await vi.waitFor(() => expect(enqueueHarnessPrompt).toHaveBeenCalledWith(
			expect.objectContaining({ id: "task-1", worktreePath: "/tmp/wt" }), description, { first: true },
		));
		expect(git.createWorktree).toHaveBeenCalled();
		expect(pty.createSession).not.toHaveBeenCalled();
		// Activation lifts the hold a past teardown put on its queue (review 2574 B1).
		expect(reopenHarnessTask).toHaveBeenCalledWith("task-1");
	});

	it("starts a dev3 variant whose description could not be queued, and says so on its card (review 2574 N4)", async () => {
		const task = makeTask({ status: "todo", worktreePath: null, agentId: "builtin-dev3" });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		mockTaskWrites(task);
		vi.mocked(enqueueHarnessPrompt).mockRejectedValueOnce(new Error("disk full"));
		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		expect(result.status).toBe("in-progress");
		await vi.waitFor(() => expect(applyHarnessTurnChange).toHaveBeenCalledWith(
			{ projectId: "proj-1", taskId: "task-1" },
			{ kind: "ended", outcome: "error", error: expect.stringContaining("disk full") },
		));
	});

	it("queues nothing for a dev3 variant started with an empty description or a scratch placeholder", async () => {
		for (const description of ["  ", "Scratch — 14:32"]) {
			vi.clearAllMocks();
			const task = makeTask({ status: "todo", worktreePath: null, agentId: "builtin-dev3", description });
			vi.mocked(data.getProject).mockResolvedValue(makeProject());
			vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
			mockTaskWrites(task);
			await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
			await vi.waitFor(() => expect(vi.mocked(data.updateTask).mock.calls.some(([, , patch]) => patch.worktreePath === "/tmp/wt")).toBe(true));
			expect(enqueueHarnessPrompt).not.toHaveBeenCalled();
		}
	});

	it("makes a task with no agent a dev3 variant when dev3 is the Settings default, and never opens a terminal", async () => {
		setOwnHarnessEnabled(true);
		try {
			vi.mocked(loadSettingsSync).mockReturnValue({ defaultAgentId: "builtin-claude", defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: "dev3-ask-changes" } as any);
			vi.mocked(dev3LaunchAccount).mockResolvedValueOnce({ id: "acct-work", label: "Work" });
			const task = makeTask({ status: "todo", worktreePath: null, agentId: undefined, configId: undefined });
			vi.mocked(data.getProject).mockResolvedValue(makeProject());
			vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
			mockTaskWrites(task);
			await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
			// In the write that starts it: the only moment a task may become a dev3 variant.
			expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), "task-1", expect.objectContaining({ agentId: "builtin-dev3", configId: "dev3-ask-changes", accountId: "acct-work", accountLabel: "Work", status: "in-progress" }), { ifStatus: "todo" });
			await vi.waitFor(() => expect(enqueueHarnessPrompt).toHaveBeenCalledWith(expect.objectContaining({ agentId: "builtin-dev3" }), task.description, { first: true }));
			expect(pty.createSession).not.toHaveBeenCalled();
		} finally {
			setOwnHarnessEnabled(false);
			vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: false } as any);
		}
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

	it("passing guard (todo, --if-status-not completed): still creates worktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true,
			taskId: "task-1",
			projectId: "proj-1",
			newStatus: "in-progress",
			ifStatusNot: "completed",
		});

		expect(result.status).toBe("in-progress");
		expect(git.createWorktree).toHaveBeenCalled();
	});

	it("todo → in-progress defaults agent stop target to review-by-user when automatic review is off", async () => {
		const project = makeProject({ autoReviewEnabled: false });
		const task = makeTask({ status: "todo", worktreePath: null });
		const updatedTask = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/t" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });

		expect(setupAgentHooks).toHaveBeenCalledWith("/tmp/wt", expect.any(String), expect.objectContaining({ stopTarget: "review-by-user" }));
	});

	it("todo → in-progress uses review-by-ai stop target when automatic review is on", async () => {
		const project = makeProject({ autoReviewEnabled: true });
		const task = makeTask({ status: "todo", worktreePath: null });
		const updatedTask = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/t" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });

		expect(setupAgentHooks).toHaveBeenCalledWith("/tmp/wt", expect.any(String), expect.objectContaining({ stopTarget: "review-by-ai" }));
	});

	it("todo → in-progress with existingBranch: passes it to createWorktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null, existingBranch: "feature/login" });
		const updatedTask = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feature/login" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "feature/login" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		expect(git.createWorktree).toHaveBeenCalledWith(project, task, "feature/login", undefined, { terminalAlive: expect.any(Function) });
	});

	it("completed → in-progress (reopen): clears description for launch", async () => {
		const project = makeProject();
		const task = makeTask({ status: "completed", worktreePath: null });
		const updatedTask = makeTask({ status: "in-progress" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		expect(git.createWorktree).toHaveBeenCalled();
	});

	it("completed → in-progress (reopen): marks the merged head as already answered", async () => {
		const project = makeProject();
		const task = makeTask({ status: "completed", worktreePath: null });
		const updatedTask = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/t" });

		// Writes accumulate so the preparing runId survives into the
		// preparation-succeeded follow-up — the transition that owns the dismissal.
		let current = task;
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockImplementation(async () => current);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(git.getHeadSha).mockResolvedValue("abc123");
		vi.mocked(data.updateTask).mockImplementation(async (_project, taskId, patch) => {
			current = { ...updatedTask, ...current, ...patch, id: taskId } as Task;
			return current;
		});

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/t:abc123",
				promptedAt: expect.any(String),
				dismissedAt: expect.any(String),
				precise: true,
			},
		});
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

	it("in-progress → completed: pushes a transient shuttingDown snapshot before teardown, never persisting it", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });
		const push = vi.fn();

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(existsSync).mockReturnValue(true);
		setPushMessage(push);

		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });

		// A shuttingDown snapshot is pushed to renderers…
		const idx = push.mock.calls.findIndex(
			(call: any[]) => call[0] === "taskUpdated" && call[1]?.task?.shuttingDown === true,
		);
		expect(idx).toBeGreaterThanOrEqual(0);
		// …before the slow teardown (removeWorktree) runs.
		expect(push.mock.invocationCallOrder[idx]).toBeLessThan(
			vi.mocked(git.removeWorktree).mock.invocationCallOrder[0],
		);

		// The transient flag is NEVER written to disk (patch is data.updateTask's 3rd arg).
		for (const call of vi.mocked(data.updateTask).mock.calls) {
			expect(call[2]).not.toHaveProperty("shuttingDown");
		}
	});

	// The chime belongs to the move, not to the cleanup: teardown takes seconds
	// and aborts the effect chain when it fails, so a sound emitted at the end
	// lands long after the card left the column — or never.
	it("in-progress → completed: emits the renderer sound before teardown starts", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });
		const push = vi.fn();

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: true } as any);
		setPushMessage(push);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });

		const soundIndex = push.mock.calls.findIndex((call) => call[0] === "taskSound");
		expect(soundIndex).toBeGreaterThanOrEqual(0);
		expect(push.mock.invocationCallOrder[soundIndex]).toBeLessThan(
			vi.mocked(git.removeWorktree).mock.invocationCallOrder[0],
		);
		expect(push).toHaveBeenCalledWith("taskSound", { status: "completed", taskId: task.id });
		expect(result.status).toBe("completed");
	});

	it("emitTaskSound: pushes a renderer event when sound setting is enabled", () => {
		const push = vi.fn();
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: true } as any);
		setPushMessage(push);

		emitTaskSound("completed", "task-1");

		expect(push).toHaveBeenCalledWith("taskSound", { status: "completed", taskId: "task-1" });
	});

	it("emitTaskSound: gates the needs-you chime on its own opt-in setting", () => {
		const push = vi.fn();
		setPushMessage(push);

		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: true } as any);
		emitTaskSound("review-by-user", "task-3");
		expect(push).not.toHaveBeenCalled();

		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: false, playSoundOnTaskQuestions: true } as any);
		emitTaskSound("user-questions", "task-3");
		emitTaskSound("completed", "task-3");
		expect(push.mock.calls).toEqual([["taskSound", { status: "user-questions", taskId: "task-3" }]]);
	});

	it("emitTaskSound: stays silent when the setting is disabled", () => {
		const push = vi.fn();
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: false } as any);
		setPushMessage(push);

		emitTaskSound("cancelled", "task-2");

		expect(push).not.toHaveBeenCalledWith("taskSound", expect.anything());
	});

	// One bulk approval completes every row at once; N chimes back to back
	// sounded like an alarm (five tasks approved in one dialog → five chimes).
	it("moveTask: completions of one bulk approval batch chime once, other moves still chime each", async () => {
		const project = makeProject();
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockImplementation(async (_p, taskId) => makeTask({ id: taskId, status: "in-progress", worktreePath: "/tmp/wt" }));
		vi.mocked(data.updateTask).mockImplementation(async (_p, taskId) => makeTask({ id: taskId, status: "completed", worktreePath: null, branchName: null }));
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: true } as any);
		setPushMessage(push);
		const sounds = () => push.mock.calls.filter((call) => call[0] === "taskSound");

		await Promise.all(["batch-a1", "batch-a2", "batch-a3", "batch-a4", "batch-a5"].map((taskId) =>
			handlers.moveTask({ taskId, projectId: "proj-1", newStatus: "completed", soundBatchId: "sound-batch-one" })));
		expect(sounds()).toHaveLength(1);

		await handlers.moveTask({ taskId: "batch-b1", projectId: "proj-1", newStatus: "cancelled", soundBatchId: "sound-batch-two" });
		await handlers.moveTask({ taskId: "solo-1", projectId: "proj-1", newStatus: "completed" });
		await handlers.moveTask({ taskId: "solo-2", projectId: "proj-1", newStatus: "completed" });
		expect(sounds()).toHaveLength(4);
	});

	it("moveTask: a malformed sound batch id from a client keys nothing, so each move chimes", async () => {
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.getTask).mockImplementation(async (_p, taskId) => makeTask({ id: taskId, status: "in-progress", worktreePath: "/tmp/wt" }));
		vi.mocked(data.updateTask).mockImplementation(async (_p, taskId) => makeTask({ id: taskId, status: "completed", worktreePath: null, branchName: null }));
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: true } as any);
		setPushMessage(push);

		await Promise.all(["bad-a1", "bad-a2"].map((taskId) =>
			handlers.moveTask({ taskId, projectId: "proj-1", newStatus: "completed", soundBatchId: "x" })));

		expect(push.mock.calls.filter((call) => call[0] === "taskSound")).toHaveLength(2);
	});

	it("moveTask: a bulk move into Your Review chimes once for the batch", async () => {
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.getTask).mockImplementation(async (_p, taskId) => makeTask({ id: taskId, status: "in-progress" }));
		vi.mocked(data.updateTask).mockImplementation(async (_p, taskId) => makeTask({ id: taskId, status: "review-by-user" }));
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskReview: true } as any);
		setPushMessage(push);

		await Promise.all(["review-a1", "review-a2", "review-a3"].map((taskId) =>
			handlers.moveTask({ taskId, projectId: "proj-1", newStatus: "review-by-user", soundBatchId: "sound-batch-review" })));

		expect(push.mock.calls.filter((call) => call[0] === "taskSound")).toEqual([["taskSound", { status: "review-by-user", taskId: expect.any(String) }]]);
	});

	it("moveTask: skips the taskSound push when the client already played it (remote double-sound fix)", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });
		const push = vi.fn();

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(loadSettingsSync).mockReturnValue({ playSoundOnTaskComplete: true } as any);
		setPushMessage(push);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed", clientPlayedSound: true });

		// The UI played the sound locally; the backend must NOT broadcast a second
		// one (which a remote browser on the same machine would also play).
		expect(push).not.toHaveBeenCalledWith("taskSound", expect.anything());
		// The board still syncs via taskUpdated — only the sound push is skipped.
		expect(push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: project.id }));
		expect(result.status).toBe("completed");
	});

	it("moveTask: a hook move into user-questions raises the questions badge, a UI move does not", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "user-questions" });
		vi.mocked(loadSettingsSync).mockReturnValue({} as any);
		setPushMessage(push);

		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "user-questions" });
		expect(push).toHaveBeenCalledWith("cliAttention", { taskId: "task-1", projectId: "proj-1", reason: "", kind: "questions" });

		push.mockClear();
		noteEarlyQuestionsBadge("task-1");
		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "user-questions" });
		expect(push, "the badge went up before the move").not.toHaveBeenCalledWith("cliAttention", expect.anything());

		push.mockClear();
		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "user-questions", clientPlayedSound: true });
		expect(push).not.toHaveBeenCalledWith("cliAttention", expect.anything());
	});

	it("in-progress → cancelled: same cleanup as completed", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		const updatedTask = makeTask({ status: "cancelled", worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(existsSync).mockReturnValue(true);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "cancelled" });
		expect(result).toMatchObject({ status: "cancelled", worktreePath: null, branchName: null });
		expect(pty.destroySession).toHaveBeenCalled();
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

	it.each(["completed", "cancelled"] as const)(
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

	it("broadcasts retained cleanup metadata after Git removal fails", async () => {
		const project = makeProject({ cleanupScript: "" });
		const task = makeTask({
			status: "in-progress",
			worktreePath: "/tmp/locked-worktree",
			branchName: "dev3/task-locked",
		});
		const push = vi.fn();

		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(task);
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(git.removeWorktree).mockRejectedValueOnce(new Error("Failed to remove worktree: locked"));
		setPushMessage(push);
		await handlers.moveTask({
			taskId: task.id,
			projectId: project.id,
			newStatus: "completed",
		}).catch(() => undefined);

		expect(push).toHaveBeenLastCalledWith("taskUpdated", {
			projectId: project.id,
			task: expect.objectContaining({
				status: "in-progress",
				worktreePath: task.worktreePath,
				branchName: task.branchName,
			}),
		});
	});

	it.each(["completed", "cancelled"] as const)(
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

	it("in-progress → cancelled: kills dev server session", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", id: "abcd1234-0000-0000-0000-000000000000" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);
		vi.mocked(existsSync).mockReturnValue(true);
		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		await handlers.moveTask({ taskId: task.id, projectId: "proj-1", newStatus: "cancelled" });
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

	it("active → active: only updates status", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		const updatedTask = makeTask({ status: "review-by-user" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "review-by-user" });
		expect(result.status).toBe("review-by-user");
		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"task-1",
			expect.objectContaining({
				status: "review-by-user",
				customColumnId: null,
				runtimeState: expect.objectContaining({ runtime: "running" }),
			}),
		);
	});

	it("should NOT throw when worktree directory is missing (completed)", async () => {
		const project = makeProject({ cleanupScript: "echo cleanup" });
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/deleted-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "completed", worktreePath: null, branchName: null });
		vi.mocked(existsSync).mockReturnValue(false);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });
		expect(result.status).toBe("completed");
		expect(result.worktreePath).toBeNull();
	});

	it("should not throw when worktreePath is null and moving to completed", async () => {
		const project = makeProject({ cleanupScript: "echo cleanup" });
		const task = makeTask({ status: "in-progress", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, status: "completed", worktreePath: null, branchName: null });

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });
		expect(result.status).toBe("completed");
	});

	it("tolerates destroySession failure", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);
		vi.mocked(pty.destroySession).mockImplementation(() => { throw new Error("session not found"); });
		vi.mocked(existsSync).mockReturnValue(true);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });
		expect(result.status).toBe("completed");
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
		}));
	});

	it("todo → completed (without worktree): just updates status", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });
		const updatedTask = makeTask({ status: "completed", worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updatedTask);

		const result = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "completed" });
		expect(result.status).toBe("completed");
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(git.removeWorktree).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.deleteTask
// ================================================================

describe("handlers.deleteTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("deletes a todo task: always calls destroySession (best-effort), skips removeWorktree", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "proj-1" });
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
		expect(pty.destroySession).toHaveBeenCalledWith("task-1", undefined);
		expect(git.removeWorktree).not.toHaveBeenCalled();
	});

	it("deleteTask: tolerates destroySession failure for non-active task", async () => {
		const project = makeProject();
		const task = makeTask({ status: "completed", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => { throw new Error("session not found"); });

		await handlers.deleteTask({ taskId: "task-1", projectId: "proj-1" });
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
		expect(git.removeWorktree).not.toHaveBeenCalled();
	});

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

	it("tolerates cleanup script failure: still removes worktree and task", async () => {
		const project = makeProject({ cleanupScript: "echo cleanup" });
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		vi.mocked(git.removeWorktree).mockResolvedValue({ deleted: [], kept: [] });
		vi.mocked(existsSync).mockReturnValue(true);
		mockSpawn.mockImplementation(() => {
			throw new Error("tmux unavailable");
		});

		await handlers.deleteTask({ taskId: "task-1", projectId: "proj-1" });

		expect(git.removeWorktree).toHaveBeenCalledWith(project, task);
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

	it("propagates a guard rejection from the data layer and pushes nothing", async () => {
		const from = makeProject({ id: "from", path: "/tmp/from" });
		const to = makeProject({ id: "to", path: "/tmp/to" });
		vi.mocked(data.getProject).mockImplementation(async (id) => (id === "from" ? from : to));
		vi.mocked(data.moveTaskToProject).mockRejectedValue(new Error("Only To Do tasks can be moved between projects"));
		const push = vi.fn();
		setPushMessage(push);

		await expect(
			handlers.moveTaskToProject({ taskId: "task-1", fromProjectId: "from", toProjectId: "to" }),
		).rejects.toThrow(/Only To Do tasks/);
		expect(push).not.toHaveBeenCalled();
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

	it("an agy account launch exports its HOME in the pane script but keeps it out of the tmux session env", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);
		const home = "/accounts/agy/acc-1/home";
		const extraEnv = { HOME: home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1", DEV3_AGY_ACCOUNT_DIR: "/accounts/agy/acc-1", DEV3_AGY_ACCOUNT_ID: "acc-1", DEV3_AGY_ACCOUNT_LOGIN: ENV_UNSET };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({ command: "agy", agent: { id: "builtin-agy", baseCommand: "agy" }, extraEnv } as never);
		vi.mocked(agents.resolveCommandForProject).mockResolvedValueOnce({ command: "agy", agent: { id: "builtin-agy", baseCommand: "agy" }, extraEnv } as never);

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		const sessionEnv = vi.mocked(pty.createSession).mock.calls[0][4] as Record<string, string>;
		expect(sessionEnv.HOME).toBeUndefined();
		expect(sessionEnv.DEV3_AGY_ACCOUNT_ID).toBeUndefined();
		expect(sessionEnv.DEV3_AGY_ACCOUNT_LOGIN).toBe(ENV_UNSET);
		expect(sessionEnv.DEV3_TASK_ID).toBe("task-1");
		const scripts = privateScriptWrites().map(([, body]) => body).join("\n");
		expect(scripts).toContain(`export HOME='${home}'`);
		expect(scripts).toContain("export DEV3_AGY_ACCOUNT_ID='acc-1'");
		expect(scripts).toContain("unset DEV3_AGY_ACCOUNT_LOGIN");
	});

	it("uses a chosen fixed folder (opsWorkDir) instead of a managed dir", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null, opsWorkDir: "/Users/me/Downloads" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		expect(pty.createSession).toHaveBeenCalledWith("task-1", "vp1", "/Users/me/Downloads", expect.anything(), expect.anything(), expect.anything());
		expect(result.worktreePath).toBe("/Users/me/Downloads");
	});

	it("worktree mode: creates a worktree of the attached repo in the managed dir and stores the branch", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null, attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", branchName: "dev3/task-task-1" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		expect(git.createOpsWorktree).toHaveBeenCalledWith("/Users/me/repo", expect.objectContaining({ id: "task-1" }), "/tmp/test-dev3/ops/operations/task-1/work", "master");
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

	it("worktree mode: sparse checkout and clonePaths run from the attached repo before the agent launches", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null, attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", branchName: "dev3/task-task-1" });
		vi.mocked(repoConfig.resolveOperationalProjectConfig).mockResolvedValueOnce({
			...project, sparseCheckoutEnabled: true, sparseCheckoutPaths: ["src"], clonePaths: [".env"],
		} as Project);
		mockTaskWrites(task);

		await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		const workDir = "/tmp/test-dev3/ops/operations/task-1/work";
		expect(git.applySparseCheckout).toHaveBeenCalledWith(workDir, ["src"]);
		expect(cowClone.clonePaths).toHaveBeenCalledWith("/Users/me/repo", workDir, [".env"]);
		const cloneOrder = vi.mocked(cowClone.clonePaths).mock.invocationCallOrder[0];
		expect(cloneOrder).toBeLessThan(vi.mocked(pty.createSession).mock.invocationCallOrder[0]);
	});

	it("worktree mode: reopening a completed task re-adds the worktree on the kept branch", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "completed", worktreePath: null, branchName: null, attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", branchName: "dev3/task-task-1" });
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });

		expect(git.createOpsWorktree).toHaveBeenCalledWith("/Users/me/repo", expect.objectContaining({ id: "task-1" }), "/tmp/test-dev3/ops/operations/task-1/work", "master");
		expect(result.branchName).toBe("dev3/task-task-1");
	});

	it.each(["completed", "cancelled"] as const)("%s: a worktree-mode task loses its worktree dir, the repo is pruned, the branch is untouched", async (target) => {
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

	it("reset: a worktree-mode task loses its worktree dir like a git task, the repo is pruned and the branch is kept", async () => {
		const project = vproject();
		const wt = "/tmp/test-dev3/ops/operations/task-1/work";
		const task = makeTask({ projectId: "vp1", status: "in-progress", worktreePath: wt, attachedRepo: "/Users/me/repo", opsWorktree: true, branchName: "dev3/task-task-1", lifecycleStartedAt: "S" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		mockTaskWrites(task);

		const { task: reset } = await handlers.resetTaskToTodo({ taskId: "task-1", projectId: "vp1", consent: { worktreePath: wt, lifecycleStartedAt: "S", attachedRepo: "/Users/me/repo", approvedAttachedRepo: null } });

		expect(rm).toHaveBeenCalledWith(wt, { recursive: true, force: true });
		expect(git.pruneWorktrees).toHaveBeenCalledWith("/Users/me/repo");
		expect(git.removeWorktree).not.toHaveBeenCalled();
		expect(reset.status).toBe("todo");
		expect(reset.worktreePath).toBeNull();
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

		it("removes a clean dir and prunes", async () => {
			await deleteUnrecorded(false);

			expect(rm).toHaveBeenCalledWith(derived, { recursive: true, force: true });
			expect(git.pruneWorktrees).toHaveBeenCalledWith("/Users/me/repo");
		});
	});

	it("delete after a reset or failed preparation (no worktreePath on the record): the derived dir is still removed and pruned", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "todo", worktreePath: null, branchName: null, attachedRepo: "/Users/me/repo", opsWorktree: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "vp1" });

		expect(rm).toHaveBeenCalledTimes(1);
		expect(rm).toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/task-1/work", { recursive: true, force: true });
		expect(git.pruneWorktrees).toHaveBeenCalledWith("/Users/me/repo");
	});

	it("delete: a worktree-mode task's dir is removed and the repo's worktree list pruned, never the repo", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "completed", worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", attachedRepo: "/Users/me/repo", opsWorktree: true, branchName: "dev3/task-task-1" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "vp1" });

		expect(rm).toHaveBeenCalledTimes(1);
		expect(rm).toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/task-1/work", { recursive: true, force: true });
		expect(git.pruneWorktrees).toHaveBeenCalledWith("/Users/me/repo");
		expect(git.removeWorktree).not.toHaveBeenCalled();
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

	it("in-progress → completed: keeps work dir (no removeWorktree, worktreePath preserved)", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "in-progress", worktreePath: "/tmp/test-dev3/ops/operations/task-1/work" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});
		mockTaskWrites(task);

		await handlers.moveTask({ taskId: "task-1", projectId: "vp1", newStatus: "completed" });

		expect(git.removeWorktree).not.toHaveBeenCalled();
		expect(rm).not.toHaveBeenCalled();
		expect(git.pruneWorktrees).not.toHaveBeenCalled();
		const updateArgs = vi.mocked(data.updateTask).mock.calls.find((call) => call[2].status === "completed")?.[2] as Record<string, unknown>;
		expect(updateArgs.status).toBe("completed");
		expect("worktreePath" in updateArgs).toBe(false);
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

	it("delete: removes a MANAGED work dir under ops/", async () => {
		const project = vproject();
		const task = makeTask({ projectId: "vp1", status: "completed", worktreePath: "/tmp/test-dev3/ops/operations/task-1/work" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(pty.destroySession).mockImplementation(() => {});

		await handlers.deleteTask({ taskId: "task-1", projectId: "vp1" });

		expect(git.removeWorktree).not.toHaveBeenCalled();
		expect(rm).toHaveBeenCalledWith("/tmp/test-dev3/ops/operations/task-1/work", { recursive: true, force: true });
		expect(data.deleteTask).toHaveBeenCalledWith(project, "task-1");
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

	it("dev server status resolves config against the repo", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(wtTask());
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.getDevServerStatus({ taskId: "abcd1234-full-id", projectId: "vp1" });

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(repoRoot, "/tmp/wt", expect.anything());
	});

	it("an extra agent gets the repo as projectPath and resolves env against it", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(wtTask());
		vi.mocked(data.updateTask).mockResolvedValueOnce(wtTask());
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({ command: "claude", extraEnv: {} } as never);
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "vp1", agentId: "builtin-claude", configId: null });

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("builtin-claude", null, expect.objectContaining({ projectPath: "/Users/me/repo" }), expect.anything());
		expect(repoConfig.resolveProjectEnv).toHaveBeenCalledWith(repoRoot, "/tmp/wt", expect.anything());
	});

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

	it("re-running setup opens its tmux pane in the background: no select-pane after the split", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(wtTask());
		vi.mocked(data.loadProjects).mockResolvedValueOnce([]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValueOnce([vproject()]);
		vi.mocked(repoConfig.resolveOperationalProjectConfig).mockResolvedValueOnce({ ...vproject(), setupScript: "echo setup" } as never);
		mockSpawn.mockImplementation(() => ({ stderr: new Response("").body, stdout: new Response("%8\n").body, exited: Promise.resolve(0) }));

		await handlers.rerunSetupScript({ taskId: "abcd1234-full-id" });

		const argvs = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(argvs.some((a) => a.includes("split-window") && a.includes("-d"))).toBe(true);
		expect(argvs.some((a) => a.includes("select-pane") && !a.includes("-T"))).toBe(false);
	});

	it("a plain Operations task keeps the Operations project as root", async () => {
		const plain = makeTask({ id: "abcd1234-full-id", projectId: "vp1", status: "in-progress", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(plain);
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.getDevServerStatus({ taskId: "abcd1234-full-id", projectId: "vp1" });

		expect(repoConfig.resolveOperationalProjectConfig).toHaveBeenCalledWith(
			expect.objectContaining({ path: "/tmp/test-dev3/ops/operations" }), "/tmp/wt", expect.anything(),
		);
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
	const launchProtocolModes = () => [
		...vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.protocolMode),
		...vi.mocked(agents.resolveCommandForProject).mock.calls.map((call) => call[5]?.protocolMode),
	];

	it("todo → in-progress: runs in the project folder with its own config, no worktree", async () => {
		const project = gproject();
		const task = makeTask({ projectId: "gp1", status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		mockTaskWrites(task);

		const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "gp1", newStatus: "in-progress" });

		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(repoConfig.resolveProjectConfig).toHaveBeenCalledWith(project, "/tmp/customer-migration");
		expect(pty.createSession).toHaveBeenCalledWith("task-1", "gp1", "/tmp/customer-migration", expect.anything(), expect.anything(), expect.anything());
		expect(result.worktreePath).toBe("/tmp/customer-migration");
		expect(result.branchName).toBeNull();
		expect(launchProtocolModes()).toEqual(["shared-folder"]);
	});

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

	it("git operations refuse with a clear error", async () => {
		vi.mocked(data.getProject).mockResolvedValue(gproject());
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ projectId: "gp1", worktreePath: "/tmp/customer-migration" }));

		await expect(handlers.pushTask({ taskId: "task-1", projectId: "gp1" })).rejects.toThrow(/git workflow is off/);
		const status = await handlers.getBranchStatus({ taskId: "task-1", projectId: "gp1" });
		expect(status.ahead).toBe(0);
		expect(git.getCurrentBranch).not.toHaveBeenCalled();
	});

	describe("a task with its own worktree", () => {
		const ownTask = (overrides: Partial<Task> = {}) => makeTask({ projectId: "gp1", ownWorktree: true, ...overrides });

		it("createTask stores the flag when the folder is a repository", async () => {
			vi.mocked(data.getProject).mockResolvedValue(gproject());
			vi.mocked(git.isGitRepo).mockResolvedValue(true);
			vi.mocked(data.addTask).mockResolvedValue(ownTask({ status: "todo" }));

			await handlers.createTask({ projectId: "gp1", description: "Linux build", ownWorktree: true });

			expect(data.addTask).toHaveBeenCalledWith(expect.objectContaining({ id: "gp1" }), "Linux build", "todo", expect.objectContaining({ ownWorktree: true }));
		});

		it("createTask refuses it for a folder that is not a repository", async () => {
			vi.mocked(data.getProject).mockResolvedValue(gproject());
			vi.mocked(git.isGitRepo).mockResolvedValue(false);

			await expect(handlers.createTask({ projectId: "gp1", description: "x", ownWorktree: true }))
				.rejects.toThrow(OWN_WORKTREE_NOT_A_REPO_ERROR);
			expect(data.addTask).not.toHaveBeenCalled();
		});

		it("createTask ignores it where every task already gets a worktree", async () => {
			vi.mocked(data.getProject).mockResolvedValue(makeProject());
			vi.mocked(data.addTask).mockResolvedValue(makeTask({ status: "todo" }));

			await handlers.createTask({ projectId: "proj-1", description: "x", ownWorktree: true });

			expect(data.addTask).toHaveBeenCalledWith(expect.anything(), "x", "todo", undefined);
		});

		it("todo → in-progress: creates a worktree instead of using the project folder", async () => {
			const task = ownTask({ status: "todo", worktreePath: null });
			vi.mocked(data.getProject).mockResolvedValue(gproject());
			vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt-own", branchName: "dev3/task-1" });
			mockTaskWrites(task);

			const result = await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "gp1", newStatus: "in-progress" });

			expect(git.createWorktree).toHaveBeenCalled();
			expect(result.worktreePath).toBe("/tmp/wt-own");
			expect(result.branchName).toBe("dev3/task-1");
			expect(launchProtocolModes()).toEqual(["worktree"]);
		});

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

		it("delete: removes its worktree, never the project folder", async () => {
			vi.mocked(data.getProject).mockResolvedValue(gproject());
			vi.mocked(data.getTask).mockResolvedValue(ownTask({ status: "in-progress", worktreePath: "/tmp/wt-own" }));
			vi.mocked(pty.destroySession).mockImplementation(() => {});

			await handlers.deleteTask({ taskId: "task-1", projectId: "gp1" });

			expect(git.removeWorktree).toHaveBeenCalledWith(expect.objectContaining({ id: "gp1" }), expect.objectContaining({ worktreePath: "/tmp/wt-own" }), { branchPolicy: "unique-kept" });
			expect(rm).not.toHaveBeenCalled();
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

	it("switches off and stores false, then switches on by dropping the key", async () => {
		// Repo config off keeps the save on projects.json, the record under test.
		const project = makeProject({ useRepoConfig: false });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([]);
		vi.mocked(data.updateProject).mockResolvedValue(project);
		vi.mocked(git.isGitRepo).mockResolvedValue(true);

		await handlers.updateProjectSettings({ projectId: project.id, gitWorkflow: false });
		expect(data.updateProject).toHaveBeenLastCalledWith(project.id, expect.objectContaining({ gitWorkflow: false }));

		vi.mocked(data.getProject).mockResolvedValue({ ...project, gitWorkflow: false });
		await handlers.updateProjectSettings({ projectId: project.id, gitWorkflow: true });
		const calls = vi.mocked(data.updateProject).mock.calls;
		const updates = calls[calls.length - 1]?.[1] as Record<string, unknown>;
		expect("gitWorkflow" in updates && updates.gitWorkflow === undefined).toBe(true);
	});

	it("refuses while a task still holds a worktree", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ status: "in-progress", worktreePath: "/tmp/wt" })]);

		await expect(handlers.updateProjectSettings({ projectId: project.id, gitWorkflow: false })).rejects.toThrow(/running task/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});

	it("refuses to switch on for a folder that is not a git repository", async () => {
		const project = makeProject({ gitWorkflow: false });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([]);
		vi.mocked(git.isGitRepo).mockResolvedValue(false);

		await expect(handlers.updateProjectSettings({ projectId: project.id, gitWorkflow: true })).rejects.toThrow(/not a git repository/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});

	it("refuses on an Operations board", async () => {
		const project = makeProject({ kind: "virtual" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([]);

		await expect(handlers.updateProjectSettings({ projectId: project.id, gitWorkflow: true })).rejects.toThrow(/Operations boards/);
	});
});

describe("updateProjectSettings — storage root switch refusals", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("refuses on an Operations board", async () => {
		const project = makeProject({ kind: "virtual" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([]);
		await expect(handlers.updateProjectSettings({ projectId: project.id, storageRoot: "project" })).rejects.toThrow(/Operations boards/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});

	it("refuses while a task is preparing or running", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ preparing: true })]);
		await expect(handlers.updateProjectSettings({ projectId: project.id, storageRoot: "project" })).rejects.toThrow(/running task/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});

	it("refuses when git already tracks files under .dev3/data", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([]);
		vi.mocked(git.isGitRepo).mockResolvedValue(true);
		mockSpawn.mockReturnValue({ stdout: new Response(".dev3/data/tasks.json\n").body, stderr: null, exited: Promise.resolve(0) });
		await expect(handlers.updateProjectSettings({ projectId: project.id, storageRoot: "project" })).rejects.toThrow(/tracks files under .dev3\/data/);
		expect(data.updateProject).not.toHaveBeenCalled();
	});
});

describe("git-operations guards — virtual (Operations) tasks", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	const vproject = (overrides?: Partial<Project>) =>
		makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", ...overrides });
	const vtask = () => makeTask({ projectId: "vp1", worktreePath: "/tmp/test-dev3/ops/operations/task-1/work" });

	it("getBranchStatus returns an inert status without spawning git for a virtual task", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(vtask());

		const status = await handlers.getBranchStatus({ taskId: "task-1", projectId: "vp1" });

		expect(status.ahead).toBe(0);
		expect(status.behind).toBe(0);
		expect(status.canRebase).toBe(false);
		// The 15s renderer poll must not fire a doomed git in a non-repo dir.
		expect(git.getCurrentBranch).not.toHaveBeenCalled();
		expect(git.fetchOrigin).not.toHaveBeenCalled();
	});

	it("getTaskDiff throws a clear error (and skips git) for a virtual task", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(vtask());

		await expect(
			handlers.getTaskDiff({ taskId: "task-1", projectId: "vp1", mode: "uncommitted" }),
		).rejects.toThrow(/not available for Operations/i);
		expect(git.getTaskDiff).not.toHaveBeenCalled();
	});

	it("pushTask throws a clear error for a virtual task", async () => {
		vi.mocked(data.getProject).mockResolvedValue(vproject());
		vi.mocked(data.getTask).mockResolvedValue(vtask());

		await expect(handlers.pushTask({ taskId: "task-1", projectId: "vp1" })).rejects.toThrow(
			/not available for Operations/i,
		);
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

	it("clears the start branch: base branch back to the project default, flags and error cleared, identity untouched", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(stranded());

		const saved = await handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null });

		expect(saved.existingBranch).toBeNull();
		expect(saved.baseBranch).toBe("main");
		expect(saved.foreignCode).toBe(false);
		expect(saved.preparationError).toBeNull();
		expect(saved.reviewedPr).toBeNull();
		expect(saved).toMatchObject({ seq: 7, title: "Keep me", description: "Keep this description", id: "task-1" });
		expect(git.refExists).not.toHaveBeenCalled();
	});

	// Launch compares baseBranch against the raw record (getSourceTaskBranch), as task creation stores it.
	it("derives the base branch from the raw project record, as task creation does", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(stranded());

		const saved = await handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null });

		expect(saved.baseBranch).toBe("main");
		expect(repoConfig.resolveProjectConfig).not.toHaveBeenCalled();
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

	it("refuses a task that is not a fresh To Do task", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		mockTaskWrites(makeTask({ status: "in-progress", existingBranch: "origin/x" }));
		await expect(handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null })).rejects.toThrow(/To Do task that has not started/);

		mockTaskWrites(stranded({ worktreePath: "/tmp/old-worktree" }));
		await expect(handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null })).rejects.toThrow(/has no worktree yet/);
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("refuses a task that works in the project folder", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject({ gitWorkflow: false }));
		mockTaskWrites(stranded());

		await expect(handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null }))
			.rejects.toThrow("This task works in the project folder, so it has no start branch.");
		expect(data.updateTaskWith).not.toHaveBeenCalled();
	});

	it("refuses an Operations task, even one with its own worktree, and leaves its base branch alone", async () => {
		const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(stranded({ projectId: "vp1", baseBranch: "release", attachedRepo: "/Users/me/repo", opsWorktree: true }));

		await expect(handlers.setTaskStartBranch({ taskId: "task-1", projectId: "vp1", branch: null }))
			.rejects.toThrow("An Operations board has no repository, so its tasks have no start branch.");
		expect(data.updateTaskWith).not.toHaveBeenCalled();
	});

	it("allows a task of a no-workflow project that has its own worktree", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject({ gitWorkflow: false }));
		mockTaskWrites(stranded({ ownWorktree: true }));

		const saved = await handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null });
		expect(saved.existingBranch).toBeNull();
	});

	it("refuses a review task", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		mockTaskWrites(stranded({ taskType: "pr-review" }));

		await expect(handlers.setTaskStartBranch({ taskId: "task-1", projectId: "proj-1", branch: null }))
			.rejects.toThrow("A review task starts on its pull request; create a new review task instead.");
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

	describe("Operations drafts", () => {
		const vp = () => makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });

		it("saving a worktree-mode draft with no branch keeps the repo base, and the task then starts its worktree from it", async () => {
			const project = vp();
			const draft = makeTask({
				projectId: "vp1", status: "todo", draft: true, worktreePath: null, branchName: null,
				attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master",
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/test-dev3/ops/operations/task-1/work", branchName: "dev3/task-task-1" });
			mockTaskWrites(draft);

			const saved = await handlers.editTask({ taskId: "task-1", projectId: "vp1", description: "do it", existingBranch: null, draft: false });
			expect(saved.baseBranch).toBe("master");

			await handlers.moveTask({ explicitLaunch: true, taskId: "task-1", projectId: "vp1", newStatus: "in-progress" });
			expect(git.createOpsWorktree).toHaveBeenCalledWith("/Users/me/repo", expect.objectContaining({ id: "task-1" }), "/tmp/test-dev3/ops/operations/task-1/work", "master");
		});

		it("a draft edit that picks a repo folder stores it through the same resolution as createTask", async () => {
			const project = vp();
			const draft = makeTask({ projectId: "vp1", status: "todo", draft: true, worktreePath: null });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce("/Users/me/repo");
			vi.mocked(git.getDefaultBranch).mockResolvedValueOnce("master");
			mockTaskWrites(draft);

			const saved = await handlers.editTask({ taskId: "task-1", projectId: "vp1", opsWorkDir: "/Users/me/repo/sub", opsWorktree: true });

			expect(saved).toMatchObject({ attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });
			expect(saved.opsWorkDir).toBeFalsy();
		});

		it("without the worktree choice the folder and the repo are kept, and clearing the folder detaches both", async () => {
			const project = vp();
			const draft = makeTask({ projectId: "vp1", status: "todo", draft: true, worktreePath: null });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(git.getRepoTopLevel).mockResolvedValueOnce("/Users/me/repo");
			vi.mocked(git.getDefaultBranch).mockResolvedValueOnce("master");
			mockTaskWrites(draft);

			const attached = await handlers.editTask({ taskId: "task-1", projectId: "vp1", opsWorkDir: "/Users/me/repo", opsWorktree: false });
			expect(attached).toMatchObject({ attachedRepo: "/Users/me/repo", opsWorkDir: "/Users/me/repo", baseBranch: "master" });
			expect(attached.opsWorktree).toBeFalsy();

			const cleared = await handlers.editTask({ taskId: "task-1", projectId: "vp1", opsWorkDir: null });
			expect(cleared.attachedRepo).toBeNull();
			expect(cleared.opsWorkDir).toBeNull();
			expect(cleared.opsWorktree).toBeFalsy();
		});

		it("leaves the folder alone when the edit does not mention it", async () => {
			const project = vp();
			const draft = makeTask({ projectId: "vp1", status: "todo", draft: true, attachedRepo: "/Users/me/repo", opsWorkDir: "/Users/me/repo", baseBranch: "master" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			mockTaskWrites(draft);

			const saved = await handlers.editTask({ taskId: "task-1", projectId: "vp1", description: "changed" });

			expect(git.getRepoTopLevel).not.toHaveBeenCalled();
			expect(saved).toMatchObject({ attachedRepo: "/Users/me/repo", opsWorkDir: "/Users/me/repo", baseBranch: "master" });
		});
	});

	it("persists a role-aware automatic title without treating it as a user rename", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", draft: true, customTitle: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(task);
		await handlers.editTask({ taskId: "task-1", projectId: "proj-1", description: "You are the BOARD CLEANUP adviser.", title: "Board cleanup", customTitle: null, taskType: "board-cleanup" });
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({ title: "Board cleanup", taskType: "board-cleanup" }));
		expect(vi.mocked(data.updateTask).mock.calls[0][2]).not.toMatchObject({ titleEditedByUser: true });
	});

	it("saves a draft role with its brief and clears it when requested", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", draft: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(task);
		await handlers.editTask({ taskId: "task-1", projectId: "proj-1", taskType: "board-cleanup", description: "Audit brief" });
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({ taskType: "board-cleanup", description: "Audit brief" }));
		vi.mocked(data.getTask).mockResolvedValue({ ...task, taskType: "board-cleanup" });
		await handlers.editTask({ taskId: "task-1", projectId: "proj-1", taskType: null });
		expect(data.updateTask).toHaveBeenLastCalledWith(project, "task-1", expect.objectContaining({ taskType: null }));
	});

	it("converts a scratch task into a normal task when its description is edited", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", scratch: true, description: "Scratch — 15:50" });
		const updated = makeTask({ status: "todo", scratch: false, description: "Plan HTML artifacts" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		await handlers.editTask({
			taskId: "task-1",
			projectId: "proj-1",
			description: "Plan HTML artifacts",
		});

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			description: "Plan HTML artifacts",
			scratch: false,
		}));
	});

	it("throws when task is not in todo status", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.editTask({ taskId: "task-1", projectId: "proj-1", description: "Edit" }),
		).rejects.toThrow("Can only edit tasks in todo status");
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

	it("saves a whole draft in a single write", async () => {
		const project = makeProject({ labels: [{ id: "l1", name: "one", color: "#ef4444" }] });
		const task = makeTask({ status: "todo", draft: true, description: "" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, draft: true, description: "Half a thought" });

		await handlers.editTask({
			taskId: "task-1",
			projectId: "proj-1",
			description: "Half a thought",
			customTitle: "My draft",
			priority: "P1",
			labelIds: ["l1"],
			existingBranch: "feature/x",
			draft: true,
		});

		expect(data.updateTask).toHaveBeenCalledTimes(1);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			description: "Half a thought",
			customTitle: "My draft",
			titleEditedByUser: true,
			priority: "P1",
			labelIds: ["l1"],
			existingBranch: "feature/x",
		}));
		// Already a draft: an unchanged field is left out of the patch.
		expect(vi.mocked(data.updateTask).mock.calls[0]![2]).not.toHaveProperty("draft");
	});

	it("keeps the placeholder title of a draft that still has no description", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", draft: true, description: "", title: "Draft — 09:12" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(task);

		const result = await handlers.editTask({ taskId: "task-1", projectId: "proj-1", description: "", draft: true });

		// Everything already matches, so nothing is rewritten and the placeholder stays.
		expect(result.title).toBe("Draft — 09:12");
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("promotes a draft into a runnable task", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", draft: true, description: "" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, draft: false, description: "Now it is written" });

		const result = await handlers.editTask({
			taskId: "task-1",
			projectId: "proj-1",
			description: "Now it is written",
			draft: false,
		});

		expect(result.draft).toBe(false);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			draft: false,
			description: "Now it is written",
		}));
	});

	it("refuses to promote a draft that still has no description", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", draft: true, description: "" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.editTask({ taskId: "task-1", projectId: "proj-1", description: "   ", draft: false }),
		).rejects.toThrow(/needs a description/i);
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("refuses to turn a runnable task back into a draft", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", description: "Already runnable" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.editTask({ taskId: "task-1", projectId: "proj-1", draft: true }),
		).rejects.toThrow(/cannot be turned back into a draft/i);
		expect(data.updateTask).not.toHaveBeenCalled();
	});
});

// ================================================================
// Draft tasks — creation and scheduling guards
// ================================================================

describe("draft tasks", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates a blank draft with a readable placeholder title", async () => {
		const project = makeProject();
		const created = makeTask({ status: "todo", draft: true, description: "", title: "Draft — 09:12" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(created);

		const result = await handlers.createTask({ projectId: "proj-1", description: "", draft: true });

		expect(result).toEqual(created);
		expect(data.addTask).toHaveBeenCalledWith(project, "", "todo", expect.objectContaining({
			draft: true,
			title: expect.stringMatching(/^Draft — \d{2}:\d{2}$/),
		}));
	});

	it("refuses to create a draft straight into a running column", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());

		await expect(
			handlers.createTask({ projectId: "proj-1", description: "x", draft: true, status: "in-progress" }),
		).rejects.toThrow(/cannot be created into an active status/i);
	});

	it("refuses to schedule a deferred launch on a draft", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ status: "todo", draft: true }));

		await expect(
			handlers.scheduleTaskLaunch({
				taskId: "task-1",
				projectId: "proj-1",
				at: new Date(Date.now() + 60_000).toISOString(),
				targetStatus: "in-progress",
				variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
			}),
		).rejects.toThrow(/draft/i);
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("refuses a \"Start in\" time on a task that already waits for another task", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.getTask).mockResolvedValue(makeTask({
			status: "todo",
			launchAfter: { taskId: "task-5", seq: 5, until: "completed", armedAt: "2026-11-09T10:00:00Z" },
		}));

		await expect(
			handlers.scheduleTaskLaunch({
				taskId: "task-1",
				projectId: "proj-1",
				at: new Date(Date.now() + 60_000).toISOString(),
				targetStatus: "in-progress",
				variants: [{ agentId: "builtin-claude", configId: "claude-auto" }],
			}),
		).rejects.toThrow(/already starts after task #5/);
		expect(data.updateTask).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.renameTask
// ================================================================

describe("handlers.renameTask", () => {
	beforeEach(() => vi.clearAllMocks());

	// Re-opened #583 — the renameTask RPC is the ONLY entry point that should
	// mark a title as user-edited, because it is invoked only from the UI
	// (CreateTaskModal + InlineRename). The CLI `task.update` path must not
	// touch the flag, so later agents can still rename agent-set titles.
	it("sets titleEditedByUser=true when the UI writes a non-empty custom title", async () => {
		const project = makeProject();
		const task = makeTask();
		const updated = makeTask({ customTitle: "User picked this", titleEditedByUser: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		const result = await handlers.renameTask({
			taskId: "task-1",
			projectId: "proj-1",
			customTitle: "User picked this",
		});
		expect(result).toEqual(updated);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			customTitle: "User picked this",
			titleEditedByUser: true,
		});
	});

	it("clears titleEditedByUser when the UI resets the custom title to null", async () => {
		const project = makeProject();
		const task = makeTask({ customTitle: "Old", titleEditedByUser: true });
		const updated = makeTask({ customTitle: null, titleEditedByUser: false });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		await handlers.renameTask({ taskId: "task-1", projectId: "proj-1", customTitle: null });
		// Clearing recomputes the auto title from the description (one rule for every door).
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			customTitle: null,
			titleEditedByUser: false,
			title: "Test task description",
		});
	});

	it("clears scratch when the UI assigns a real title", async () => {
		const project = makeProject();
		const task = makeTask({ scratch: true, description: "Scratch — 15:50" });
		const updated = makeTask({
			scratch: false,
			customTitle: "Plan HTML artifacts",
			titleEditedByUser: true,
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		await handlers.renameTask({
			taskId: "task-1",
			projectId: "proj-1",
			customTitle: "Plan HTML artifacts",
		});

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			customTitle: "Plan HTML artifacts",
			titleEditedByUser: true,
			scratch: false,
		});
	});

	it("treats whitespace-only customTitle as a reset", async () => {
		const project = makeProject();
		const task = makeTask({ customTitle: "Old", titleEditedByUser: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(task);

		await handlers.renameTask({ taskId: "task-1", projectId: "proj-1", customTitle: "   " });
		// Clearing recomputes the auto title from the description (one rule for every door).
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", {
			customTitle: null,
			titleEditedByUser: false,
			title: "Test task description",
		});
	});
});

describe("activateTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("applies sparse checkout and CoW clones using the worktree-resolved config", async () => {
		const project = makeProject({
			setupScript: "project setup",
			clonePaths: ["project-cache"],
		} as any);
		const preResolved = {
			...project,
			setupScript: "project setup",
			clonePaths: ["project-cache"],
		} as Project;
		const worktreeResolved = {
			...project,
			sparseCheckoutEnabled: true,
			sparseCheckoutPaths: ["src", "tests"],
			clonePaths: ["branch-cache"],
			setupScript: "branch setup",
		} as Project;
		const task = makeTask({ worktreePath: null, branchName: null });

		vi.mocked(repoConfig.resolveProjectConfig)
			.mockResolvedValueOnce(preResolved)
			.mockResolvedValueOnce(preResolved)
			.mockResolvedValueOnce(worktreeResolved);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/task-1" });

		const result = await activateTask(project, task);

		expect(result).toEqual({ worktreePath: "/tmp/wt", branchName: "dev3/task-1" });
		expect(git.createWorktree).toHaveBeenCalledWith(preResolved, task, undefined, undefined, { terminalAlive: expect.any(Function) });
		expect(git.applySparseCheckout).toHaveBeenCalledWith("/tmp/wt", ["src", "tests"]);
		expect(cowClone.clonePaths).toHaveBeenCalledWith(project.path, "/tmp/wt", ["branch-cache"]);
		expect(pty.createSession).toHaveBeenCalledOnce();
	});

	it("clears description for reopened tasks before launching the agent", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "completed",
			description: "old task context that should not be resent",
			worktreePath: null,
			branchName: null,
		});

		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/task-1" });

		await activateTask(project, task, { isReopen: true });

		expect(agents.resolveCommandForProject).toHaveBeenCalledWith(
			expect.objectContaining({ id: project.id, path: project.path }),
			task.title,
			"",
			"/tmp/wt",
			undefined,
			expect.objectContaining({ resume: true, projectEnv: {}, protocolMode: "worktree", autoRouting: expect.objectContaining({ reservationKey: "k" }) }),
		);
	});

	it("clears the placeholder description for scratch tasks on direct launch", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "todo",
			scratch: true,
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

	it("preserves the stored agentId when reviving a completed task", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "completed",
			description: "original description",
			worktreePath: null,
			branchName: null,
			agentId: "builtin-claude",
			configId: null,
		});

		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/wt", branchName: "dev3/task-1" });

		await activateTask(project, task, { isReopen: true });

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude",
			null,
			expect.objectContaining({ worktreePath: "/tmp/wt" }),
			expect.objectContaining({ resume: true, projectEnv: {}, protocolMode: "worktree", autoRouting: expect.objectContaining({ reservationKey: "k" }) }),
		);
		expect(agents.resolveCommandForProject).not.toHaveBeenCalled();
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

	// Regression — "task create prints an id that stops resolving": launching a
	// todo task used to DELETE the source and recreate every variant under a
	// fresh UUID, so the id printed by `dev3 task create` (and any stored
	// reference to it) dangled as soon as the user launched the task. Variant #1
	// must keep the source task's id; only variants 2..N are new tasks.
	it("keeps the source task id when launching a single variant", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, worktreePath: null, branchName: null });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/task-task-1" });
		vi.mocked(data.updateTask).mockResolvedValue(makeTask({ status: "in-progress", worktreePath: "/tmp/vwt" }));

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		expect(result).toHaveLength(1);
		expect(result[0].id).toBe("task-1");
		expect(result[0].status).toBe("in-progress");
		expect(result[0].groupId).toBeTruthy();
		expect(result[0].variantIndex).toBe(1);
		expect(result[0].agentId).toBe("agent-1");
		expect(data.deleteTask).not.toHaveBeenCalled();
		expect(data.addTask).not.toHaveBeenCalled();
	});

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

	it("keeps an agent's launch request open when its dev3 account cannot run, so the dialog can offer another", async () => {
		const requests = await import("../agent-requests");
		vi.spyOn(await import("../harness/accounts"), "harnessComposerAccounts").mockReturnValueOnce({ accounts: [], activeId: null });
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ status: "todo" }));
		const { requestId } = requests.createAgentRequest("launch", "task-1", "proj-1");
		const launch = (accountId?: string) => ({ variants: [{ agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/fake-reasoning", ...(accountId ? { accountId } : {}) }] });
		await expect(handlers.respondToAgentLaunchRequest({ requestId, approved: true, launch: launch("gone") })).rejects.toThrow(/was removed/);
		expect(requests.pendingLaunchTarget(requestId)).not.toBeNull();
		await handlers.respondToAgentLaunchRequest({ requestId, approved: true, launch: launch() });
		expect(requests.pendingLaunchTarget(requestId)).toBeNull();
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

	// A scratch task launches with no prompt — "Agent is Working" would be a lie.
	// It parks in Has Questions until the user types; the agent's UserPromptSubmit
	// hook moves it to in-progress from there.
	it("parks a scratch task in user-questions instead of in-progress", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "todo",
			seq: 5,
			scratch: true,
			description: "Scratch — 14:32",
			worktreePath: null,
			branchName: null,
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/task-task-1" });
		vi.mocked(data.updateTask).mockResolvedValue(makeTask({ status: "user-questions", worktreePath: "/tmp/vwt" }));

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		expect(result[0].status).toBe("user-questions");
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

	it("saves each dev3 variant's effort on its own task, and leaves the task's alone when the launch picked none", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, worktreePath: null, branchName: null, harnessThinkingLevel: "low" });
		// Created in To Do, as addTask does: its own launch then moves it.
		const secondVariant = makeTask({ id: "variant-2", status: "todo", worktreePath: null, branchName: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v" });
		mockTaskWrites(sourceTask, secondVariant);
		const dev3 = { agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/fake-reasoning" };
		const patches = () => vi.mocked(data.updateTask).mock.calls.map((call) => call[2] as Record<string, unknown>);

		await handlers.spawnVariants({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", variants: [{ ...dev3, harnessThinkingLevel: "high" }, { ...dev3, harnessThinkingLevel: null }] });
		expect(patches().some((patch) => patch.harnessThinkingLevel === "high")).toBe(true);
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(expect.objectContaining({ variantIndex: 2, harnessThinkingLevel: null }));
		// The new variant's own launch carries it too, not only the record it was created with (review 2680 S2).
		const variantPatches = () => vi.mocked(data.updateTask).mock.calls.filter((call) => call[1] === "variant-2").map((call) => call[2] as Record<string, unknown>);
		await vi.waitFor(() => expect(variantPatches().some((patch) => "harnessThinkingLevel" in patch && patch.harnessThinkingLevel === null)).toBe(true));

		mockTaskWrites(sourceTask);
		vi.mocked(data.updateTask).mockClear();
		await handlers.spawnVariants({ taskId: "task-1", projectId: "proj-1", targetStatus: "in-progress", variants: [dev3] });
		expect(await data.getTask(project, "task-1")).toMatchObject({ status: "in-progress", harnessThinkingLevel: "low" });
		expect(patches().some((patch) => "harnessThinkingLevel" in patch)).toBe(false);
	});

	it("gives every new variant the source task's parent, so the group is one lineage node", async () => {
		const project = makeProject();
		const origin = { kind: "task", taskId: "parent-1", projectId: "proj-9" } as const;
		const sourceTask = makeTask({ status: "todo", seq: 5, worktreePath: null, branchName: null, origin, epicId: "epic-1" });
		const secondVariant = makeTask({ id: "variant-2", status: "in-progress", preparing: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v" });
		mockTaskWrites(sourceTask, secondVariant);

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }, { agentId: "agent-2", configId: null }],
		});
		// Variants also start in the source's epic; each one is edited independently after.
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(expect.objectContaining({ origin, epicId: "epic-1" }));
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

	// A pending "Start in…" schedule must not survive the launch on the
	// transformed task — the scheduler would otherwise re-fire it.
	it("clears scheduledLaunch on the transformed source task", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "todo",
			seq: 5,
			scheduledLaunch: { at: "2099-01-01T00:00:00.000Z", targetStatus: "in-progress", variants: [{ agentId: "agent-1", configId: null }] },
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v" });
		vi.mocked(data.updateTask).mockResolvedValue(makeTask({ status: "in-progress", worktreePath: "/tmp/vwt" }));

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		expect(result[0].scheduledLaunch).toBeNull();
	});

	it("throws when source task is not in todo", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.spawnVariants({
				taskId: "task-1",
				projectId: "proj-1",
				targetStatus: "in-progress",
				variants: [{ agentId: null, configId: null }],
			}),
		).rejects.toThrow("Task must be in todo status");
	});

	it("spawns variants with inactive target (no worktree)", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5 });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "todo",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		expect(result).toHaveLength(1);
		expect(result[0].id).toBe("task-1");
		expect(result[0].preparing).toBeFalsy();
		expect(data.addTask).not.toHaveBeenCalled();
		expect(data.deleteTask).not.toHaveBeenCalled();
		expect(git.createWorktree).not.toHaveBeenCalled();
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

	it("uses resolved project config for automatic AI review when launching active variants", async () => {
		const project = makeProject({ autoReviewEnabled: false });
		const resolvedProject = makeProject({ autoReviewEnabled: true });
		const sourceTask = makeTask({ status: "todo", seq: 5 });
		const updatedVariant = makeTask({ status: "in-progress", worktreePath: "/tmp/vwt" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v1" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedVariant);
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValueOnce(resolvedProject);

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		await vi.waitFor(() => {
			expect(setupAgentHooks).toHaveBeenCalledWith("/tmp/vwt", expect.any(String), expect.objectContaining({ stopTarget: "review-by-ai" }));
		});
	});

	it("inherits existingBranch from source task into single variant", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, existingBranch: "feature/login" });
		const updatedVariant = makeTask({ status: "in-progress", worktreePath: "/tmp/vwt", branchName: "feature/login" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "feature/login" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedVariant);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: null, configId: null }],
		});

		expect(result[0]).toEqual(expect.objectContaining({
			id: "task-1",
			existingBranch: "feature/login",
			preparing: true,
			preparingStage: "resolving-config",
			preparingProgress: getPreparingStageProgress("resolving-config"),
		}));
		// Background: single variant uses existing branch directly, no variantBranchName
		await vi.waitFor(() => {
			expect(git.createWorktree).toHaveBeenCalledWith(
				project,
				expect.objectContaining({
					id: "task-1",
					existingBranch: "feature/login",
					preparingStage: "resolving-config",
					preparingProgress: getPreparingStageProgress("resolving-config"),
				}),
				"feature/login",
				undefined,
				{ terminalAlive: expect.any(Function) },
			);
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

	it("resolves project config from worktree path for setup script", async () => {
		const project = makeProject({ setupScript: "" });
		const sourceTask = makeTask({ status: "todo", seq: 5 });
		const updatedVariant = makeTask({ status: "in-progress", worktreePath: "/tmp/vwt" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v1" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedVariant);

		const repoConfig = await import("../repo-config");
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValueOnce({
			...project,
			setupScript: "./scripts/dev3-setup.sh",
		});

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		await vi.waitFor(() => {
			expect(git.createWorktree).toHaveBeenCalledOnce();
		});

		// Must resolve config from the worktree path using the resolved project config
		await vi.waitFor(() => {
			expect(repoConfig.resolveProjectConfig).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "proj-1",
					setupScript: "./scripts/dev3-setup.sh",
				}),
				"/tmp/vwt",
			);
		});
	});

	it("reverts variant to todo and notifies when project config resolution fails before setup starts", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5 });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		mockTaskWrites(sourceTask);
		vi.mocked(repoConfig.resolveProjectConfig).mockImplementation(async (candidate) => {
			// Background preparation from an earlier test may still be draining. Tie
			// this failure to this test's project object so it cannot consume a shared
			// one-shot rejection before the attempt under test reaches the resolver.
			if (candidate === project) throw new Error("bad repo config");
			return candidate;
		});

		const push = vi.fn();
		setPushMessage(push);

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		// The transformed source (same id) is reverted back to todo — a failed
		// launch never strands the original task.
		await vi.waitFor(() => {
			expect(data.updateTask).toHaveBeenCalledWith(
				project,
				"task-1",
				expect.objectContaining({ status: "todo", preparing: false, worktreePath: null, branchName: null }),
			);
		});

		const failedEvent = push.mock.calls.find((c) => c[0] === "taskPreparationFailed");
		expect(failedEvent?.[1]).toMatchObject({ taskId: "task-1", projectId: project.id });
		expect(String(failedEvent?.[1].error)).toContain("bad repo config");

		expect(git.createWorktree).not.toHaveBeenCalled();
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

	it("uses worktree-resolved sparse checkout and clone paths while preparing variants", async () => {
		const project = makeProject({ clonePaths: ["project-cache"] } as any);
		const resolvedProject = { ...project, clonePaths: ["project-cache"] } as Project;
		const worktreeResolved = {
			...project,
			sparseCheckoutEnabled: true,
			sparseCheckoutPaths: ["src", "tests"],
			clonePaths: ["branch-cache"],
		} as Project;
		const sourceTask = makeTask({ status: "todo", seq: 5 });
		const updatedVariant = makeTask({ status: "in-progress", worktreePath: "/tmp/vwt" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v1" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedVariant);
		vi.mocked(repoConfig.resolveProjectConfig)
			.mockResolvedValueOnce(resolvedProject)
			.mockResolvedValueOnce(resolvedProject)
			.mockResolvedValueOnce(worktreeResolved);

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		await vi.waitFor(() => {
			expect(git.applySparseCheckout).toHaveBeenCalledWith("/tmp/vwt", ["src", "tests"]);
		});
		expect(cowClone.clonePaths).toHaveBeenCalledWith(project.path, "/tmp/vwt", ["branch-cache"]);
	});

	it("blanks the placeholder prompt when launching a scratch variant", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, scratch: true, description: "Scratch — 14:52" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTransformSource(sourceTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/vwt", branchName: "dev3/v1" });
		mockTaskWrites(sourceTask);

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		await vi.waitFor(() => {
			expect(agents.resolveCommandForAgent).toHaveBeenCalled();
		});
		const ctxArg = vi.mocked(agents.resolveCommandForAgent).mock.calls[0][2];
		expect(ctxArg.taskDescription).toBe("");
	});

	it("preserves a meaningful prompt when launching variants from an edited scratch task", async () => {
		const project = makeProject();
		const description = "Design an embedded HTML artifact viewer";
		const sourceTask = makeTask({ status: "todo", seq: 5, scratch: true, description });
		const secondVariant = makeTask({ id: "variant-2", status: "in-progress", preparing: true, scratch: true, description });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValueOnce(secondVariant);
		vi.mocked(git.createWorktree)
			.mockResolvedValueOnce({ worktreePath: "/tmp/vwt-1", branchName: "dev3/v1" })
			.mockResolvedValueOnce({ worktreePath: "/tmp/vwt-2", branchName: "dev3/v2" });
		vi.mocked(data.updateTask).mockImplementation(async (_project, taskId) => (
			makeTask({
				id: taskId,
				status: "in-progress",
				worktreePath: taskId === "task-1" ? "/tmp/vwt-1" : "/tmp/vwt-2",
				scratch: true,
				description,
			})
		));

		await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "in-progress",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-1", configId: null },
			],
		});

		await vi.waitFor(() => {
			expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(2);
		});
		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[2].taskDescription))
			.toEqual([description, description]);
	});

	// Issue #583 — spawnVariants used to drop the user-edited customTitle from
	// the source task. Variant #1 keeps it by transforming in place; the sibling
	// variants must inherit it so the title the user typed in the Create-Task
	// modal survives "Save and Run" on every card of the group.
	it("preserves customTitle and titleEditedByUser from the source task on sibling variants", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, customTitle: "User-set title", titleEditedByUser: true });
		const secondVariant = makeTask({ id: "variant-2", status: "todo", customTitle: "User-set title", titleEditedByUser: true });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "todo",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		expect(result[0]).toEqual(expect.objectContaining({ id: "task-1", customTitle: "User-set title", titleEditedByUser: true }));
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({ customTitle: "User-set title", titleEditedByUser: true }),
		);
	});

	// Labels chosen in the Create-Task modal are stored on the source task, which
	// becomes variant #1 in place — sibling variants must inherit labelIds too
	// (labels belong to the whole group), otherwise "Create and Run" with several
	// agents silently drops the labels from every card but the first.
	it("preserves labelIds from the source task on sibling variants", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, labelIds: ["lbl-1", "lbl-2"] });
		const secondVariant = makeTask({ id: "variant-2", status: "todo", labelIds: ["lbl-1", "lbl-2"] });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "todo",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		expect(result[0].labelIds).toEqual(["lbl-1", "lbl-2"]);
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({ labelIds: ["lbl-1", "lbl-2"] }),
		);
	});

	// The priority the user picks in the Create-Task modal is stored on the
	// source task, which becomes variant #1 in place — sibling variants must
	// start at it, otherwise a P0 launch would spawn P3 siblings.
	it("preserves priority from the source task on sibling variants", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "todo", seq: 5, priority: "P0" });
		const secondVariant = makeTask({ id: "variant-2", status: "todo", priority: "P0" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "todo",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		expect(result[0].priority).toBe("P0");
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({ priority: "P0" }),
		);
	});

	// A task can sit in To Do and accumulate notes + an overview before being
	// launched with variants. Variant #1 keeps them by transforming in place;
	// sibling variants get copies because each variant's agent reads its OWN
	// task — without the copy variants 2..N would launch blind to that context.
	it("preserves notes and overview from the source task on sibling variants", async () => {
		const project = makeProject();
		const notes = [
			{ id: "n1", content: "important context", source: "user" as const, createdAt: "2026-04-15T00:00:00Z", updatedAt: "2026-04-15T00:00:00Z" },
		];
		const sourceTask = makeTask({
			status: "todo",
			seq: 5,
			notes,
			overview: "agent overview",
			userOverview: "user overview",
		});
		const secondVariant = makeTask({ id: "variant-2", status: "todo", notes });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		mockTransformSource(sourceTask);
		vi.mocked(data.addTask).mockResolvedValue(secondVariant);

		const result = await handlers.spawnVariants({
			taskId: "task-1",
			projectId: "proj-1",
			targetStatus: "todo",
			variants: [
				{ agentId: "agent-1", configId: null },
				{ agentId: "agent-2", configId: null },
			],
		});

		expect(result[0].notes).toEqual(notes);
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({ notes, overview: "agent overview", userOverview: "user overview" }),
		);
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

		it("persists and pushes the same launch error when an Operations PTY fails", async () => {
			const project = makeProject({ id: "vp-fail", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
			const sourceTask = makeTask({ id: "src-fail", projectId: project.id, status: "todo" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			mockTransformSource(sourceTask);
			mockTaskWrites(sourceTask);
			vi.mocked(pty.createSession).mockImplementation((taskId) => {
				if (taskId === sourceTask.id) throw new Error("operations tmux boom");
			});
			const push = vi.fn();
			setPushMessage(push);

			await handlers.spawnVariants({
				taskId: sourceTask.id,
				projectId: project.id,
				targetStatus: "in-progress",
				variants: [{ agentId: "agent-1", configId: null }],
			});

			await vi.waitFor(() => {
				expect(data.updateTask).toHaveBeenCalledWith(
					project,
					sourceTask.id,
					expect.objectContaining({ status: "todo", preparationError: "operations tmux boom" }),
				);
			});
			expect(push).toHaveBeenCalledWith("taskPreparationFailed", expect.objectContaining({
				taskId: sourceTask.id,
				error: "operations tmux boom",
			}));
		});

		it("an attached-only master-based source gives its sibling variants the repo and master as base", async () => {
			const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
			const sourceTask = makeTask({ id: "src", projectId: "vp1", status: "todo", seq: 5, opsWorkDir: "/Users/me/repo", attachedRepo: "/Users/me/repo", baseBranch: "master" });
			const secondVariant = makeTask({ id: "variant-2", projectId: "vp1", status: "todo" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(sourceTask);
			mockTransformSource(sourceTask);
			vi.mocked(data.addTask).mockResolvedValue(secondVariant);
			mockTaskWrites(sourceTask, secondVariant);

			await handlers.spawnVariants({
				taskId: "src", projectId: "vp1", targetStatus: "in-progress",
				variants: [{ agentId: "agent-1", configId: null }, { agentId: "agent-2", configId: null }],
			});

			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(expect.objectContaining({
				attachedRepo: "/Users/me/repo", opsWorkDir: "/Users/me/repo", baseBranch: "master",
			}));
		});

		it("a worktree-mode task on a master-based repo is never launched with existingBranch", async () => {
			const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", defaultBaseBranch: "main" });
			const sourceTask = makeTask({ id: "src", projectId: "vp1", status: "todo", seq: 5, worktreePath: null, attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(sourceTask);
			vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/test-dev3/ops/operations/src/work", branchName: "dev3/task-src" });
			mockTransformSource(sourceTask);
			mockTaskWrites(sourceTask);

			const [launched] = await handlers.spawnVariants({
				taskId: "src", projectId: "vp1", targetStatus: "in-progress", variants: [{ agentId: "agent-1", configId: null }],
			});

			expect(launched.existingBranch).toBeUndefined();
		});

		it("carries the chosen opsWorkDir from the source task onto each variant", async () => {
			const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
			const sourceTask = makeTask({ id: "src", projectId: "vp1", status: "todo", seq: 5, opsWorkDir: "/Users/me/Downloads" });
			const secondVariant = makeTask({ id: "variant-2", projectId: "vp1", status: "todo", opsWorkDir: "/Users/me/Downloads" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(sourceTask);
			mockTransformSource(sourceTask);
			vi.mocked(data.addTask).mockResolvedValue(secondVariant);
			mockTaskWrites(sourceTask, secondVariant);

			await handlers.spawnVariants({
				taskId: "src",
				projectId: "vp1",
				targetStatus: "in-progress",
				variants: [
					{ agentId: "agent-1", configId: null },
					{ agentId: "agent-2", configId: null },
				],
			});

			// The transformed source keeps its own opsWorkDir; the sibling variant
			// gets a copy so its worktree-less launch targets the same folder.
			expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(
				expect.objectContaining({ opsWorkDir: "/Users/me/Downloads" }),
			);
			await vi.waitFor(() => {
				expect(pty.createSession).toHaveBeenCalledWith(
					"src", "vp1", "/Users/me/Downloads",
					expect.anything(), expect.anything(), expect.anything(),
				);
			});
			await vi.waitFor(() => {
				expect(pty.createSession).toHaveBeenCalledWith(
					"variant-2", "vp1", "/Users/me/Downloads",
					expect.anything(), expect.anything(), expect.anything(),
				);
			});
			expect(git.createWorktree).not.toHaveBeenCalled();
		});
	});
});

describe("handlers.addAttempts", () => {
	retryPreparedSavesAtOnce();
	beforeEach(() => vi.clearAllMocks());

	it("gives each added dev3 attempt its own effort, on the new task and on its launch (review 2680 S2)", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "in-progress", seq: 5, groupId: "group-1", variantIndex: 1, harnessThinkingLevel: "low" });
		const attemptTask = makeTask({ id: "attempt-2", status: "in-progress", groupId: "group-1", variantIndex: 2, preparing: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "dev3/a2" });
		vi.mocked(data.updateTask).mockImplementation(async (_p, id, patch) => ({ ...attemptTask, id, ...patch }));
		const dev3 = { agentId: "builtin-dev3", configId: "dev3-never-ask|model=fake/fake-reasoning" };

		await handlers.addAttempts({ taskId: "task-1", projectId: "proj-1", variants: [{ ...dev3, harnessThinkingLevel: "high" }] });
		expect(vi.mocked(data.addTask).mock.calls[0][3]).toEqual(expect.objectContaining({ harnessThinkingLevel: "high" }));
		await vi.waitFor(() => expect(vi.mocked(data.updateTask).mock.calls.some((call) => call[1] === "attempt-2" && (call[2] as Record<string, unknown>).harnessThinkingLevel === "high")).toBe(true));

		vi.mocked(data.addTask).mockClear();
		await handlers.addAttempts({ taskId: "task-1", projectId: "proj-1", variants: [dev3] });
		expect(vi.mocked(data.addTask).mock.calls[0][3]).not.toHaveProperty("harnessThinkingLevel");
	});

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
				{ terminalAlive: expect.any(Function) },
			);
		});
	});

	// Added attempts belong to the same group as the source task, so they
	// must carry the same labelIds — otherwise re-running a labeled task
	// produces unlabeled attempts.
	it("inherits labelIds from the source task into added attempts", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "in-progress",
			seq: 5,
			groupId: "group-1",
			variantIndex: 1,
			labelIds: ["lbl-1", "lbl-2"],
		});
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "in-progress",
			groupId: "group-1",
			variantIndex: 2,
			labelIds: ["lbl-1", "lbl-2"],
			preparing: true,
		});
		const updatedAttempt = makeTask({
			...attemptTask,
			worktreePath: "/tmp/attempt-2",
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "dev3/v2" });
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
			expect.objectContaining({ labelIds: ["lbl-1", "lbl-2"] }),
		);
	});

	// Added attempts belong to the same group as the source task, so they must
	// start at the same priority — re-running a P0 task must not spawn a P3
	// sibling.
	it("inherits priority from the source task into added attempts", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "in-progress",
			seq: 5,
			groupId: "group-1",
			variantIndex: 1,
			priority: "P0",
		});
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "in-progress",
			groupId: "group-1",
			variantIndex: 2,
			priority: "P0",
			preparing: true,
		});
		const updatedAttempt = makeTask({
			...attemptTask,
			worktreePath: "/tmp/attempt-2",
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "dev3/v2" });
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
			expect.objectContaining({ priority: "P0" }),
		);
	});

	it("propagates the scratch flag and blanks the placeholder prompt for added attempts", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "in-progress",
			seq: 5,
			groupId: "group-1",
			variantIndex: 1,
			scratch: true,
			description: "Scratch — 14:52",
		});
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "in-progress",
			groupId: "group-1",
			variantIndex: 2,
			scratch: true,
			description: "Scratch — 14:52",
			preparing: true,
		});
		const updatedAttempt = makeTask({ ...attemptTask, worktreePath: "/tmp/attempt-2" });

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "dev3/a2" });
		vi.mocked(data.updateTask).mockResolvedValue(updatedAttempt);

		await handlers.addAttempts({
			taskId: "task-1",
			projectId: "proj-1",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		// The new attempt must be persisted with the scratch flag …
		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({ scratch: true }),
		);

		// … and the agent must be launched with an empty prompt, not the placeholder.
		await vi.waitFor(() => {
			expect(agents.resolveCommandForAgent).toHaveBeenCalled();
		});
		const ctxArg = vi.mocked(agents.resolveCommandForAgent).mock.calls[0][2];
		expect(ctxArg.taskDescription).toBe("");
	});

	it("falls back to source task baseBranch when existingBranch is missing", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "in-progress",
			seq: 5,
			groupId: "group-1",
			variantIndex: 1,
			baseBranch: "feature/login",
		});
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "in-progress",
			groupId: "group-1",
			variantIndex: 2,
			existingBranch: "feature/login",
			baseBranch: "feature/login",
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
				{ terminalAlive: expect.any(Function) },
			);
		});
	});

	// Issue #583 — same root cause as the spawnVariants case: addAttempts must
	// carry the user-edited customTitle from the source task onto every new
	// attempt, otherwise re-running a task throws away the title the user typed.
	it("preserves customTitle and titleEditedByUser from the source task on added attempts", async () => {
		const project = makeProject();
		const sourceTask = makeTask({
			status: "in-progress",
			seq: 5,
			groupId: "group-1",
			variantIndex: 1,
			customTitle: "User-set title",
			titleEditedByUser: true,
		});
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "in-progress",
			groupId: "group-1",
			variantIndex: 2,
			customTitle: "User-set title",
			titleEditedByUser: true,
			preparing: true,
		});

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		vi.mocked(git.createWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "dev3/x" });
		vi.mocked(data.updateTask).mockResolvedValue(attemptTask);

		await handlers.addAttempts({
			taskId: "task-1",
			projectId: "proj-1",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		expect(data.addTask).toHaveBeenCalledWith(
			project,
			sourceTask.description,
			"todo",
			expect.objectContaining({ customTitle: "User-set title", titleEditedByUser: true }),
		);
	});

	describe("Operations source tasks", () => {
		async function addAttemptTo(sourceOverrides: Partial<Task>) {
			const project = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
			const sourceTask = makeTask({ projectId: "vp1", status: "in-progress", seq: 5, groupId: "group-1", variantIndex: 1, ...sourceOverrides });
			const attemptTask = makeTask({ id: "attempt-2", projectId: "vp1", status: "todo", groupId: "group-1", variantIndex: 2 });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(sourceTask);
			vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
			vi.mocked(data.addTask).mockResolvedValue(attemptTask);
			vi.mocked(data.updateTask).mockResolvedValue(attemptTask);
			vi.mocked(git.createOpsWorktree).mockResolvedValue({ worktreePath: "/tmp/attempt-2", branchName: "dev3/task-attempt-2" });

			await handlers.addAttempts({ taskId: "task-1", projectId: "vp1", variants: [{ agentId: "agent-1", configId: null }] });
			return vi.mocked(data.addTask).mock.calls[0][3];
		}

		it("worktree-mode source: the attempt gets the repo, worktree mode and base, and no checkout ref", async () => {
			const extras = await addAttemptTo({ attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" });

			expect(extras).toEqual(expect.objectContaining({ attachedRepo: "/Users/me/repo", opsWorktree: true, baseBranch: "master" }));
			expect(extras).not.toHaveProperty("opsWorkDir");
			expect(extras?.existingBranch).toBeUndefined();
		});

		it("attached-only source: the attempt gets the folder and the repo, not worktree mode", async () => {
			const extras = await addAttemptTo({ attachedRepo: "/Users/me/repo", opsWorkDir: "/Users/me/repo", baseBranch: "master" });

			expect(extras).toEqual(expect.objectContaining({ attachedRepo: "/Users/me/repo", opsWorkDir: "/Users/me/repo", baseBranch: "master" }));
			expect(extras).not.toHaveProperty("opsWorktree");
			expect(extras?.existingBranch).toBeUndefined();
		});
	});

	it("reverts attempt to todo and notifies when project config resolution fails before setup starts", async () => {
		const project = makeProject();
		const sourceTask = makeTask({ status: "in-progress", seq: 5, groupId: "group-1", variantIndex: 1 });
		const attemptTask = makeTask({
			id: "attempt-2",
			status: "todo",
			groupId: "group-1",
			variantIndex: 2,
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask)
			.mockResolvedValueOnce(sourceTask)
			.mockResolvedValueOnce(sourceTask);
		vi.mocked(data.loadTasks).mockResolvedValue([sourceTask]);
		vi.mocked(data.addTask).mockResolvedValue(attemptTask);
		mockTaskWrites(sourceTask, attemptTask);
		vi.mocked(repoConfig.resolveProjectConfig).mockImplementation(async (candidate) => {
			if (candidate === project) throw new Error("bad repo config");
			return candidate;
		});

		const push = vi.fn();
		setPushMessage(push);

		await handlers.addAttempts({
			taskId: "task-1",
			projectId: "proj-1",
			variants: [{ agentId: "agent-1", configId: null }],
		});

		// A failed preparation must not strand the task in-progress: it is moved
		// back to todo (status: "todo", worktree/branch cleared).
		await vi.waitFor(() => {
			expect(data.updateTask).toHaveBeenCalledWith(
				project,
				"attempt-2",
				expect.objectContaining({
					status: "todo",
					preparing: false,
					worktreePath: null,
					branchName: null,
					preparationError: "bad repo config",
				}),
			);
		});

		// The real error is surfaced to the renderer as a toast.
		const failedEvent = push.mock.calls.find((c) => c[0] === "taskPreparationFailed");
		expect(failedEvent).toBeDefined();
		expect(failedEvent?.[1]).toMatchObject({ taskId: "attempt-2", projectId: project.id });
		expect(String(failedEvent?.[1].error)).toContain("bad repo config");

		expect(git.createWorktree).not.toHaveBeenCalled();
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
	it("returns the stored base branch for a normal task", () => {
		expect(
			resolveTaskCompareBaseBranch(
				{ baseBranch: "main", branchName: "dev3/feature" },
				{ defaultBaseBranch: "main" },
			),
		).toBe("main");
	});

	it("keeps a custom base branch that differs from the task branch", () => {
		expect(
			resolveTaskCompareBaseBranch(
				{ baseBranch: "develop", branchName: "feat/x" },
				{ defaultBaseBranch: "main" },
			),
		).toBe("develop");
	});

	it("falls back to the project base when base collapses onto the task branch", () => {
		// PR-review / existing-branch task: baseBranch === branchName.
		expect(
			resolveTaskCompareBaseBranch(
				{ baseBranch: "codex/pr-head", branchName: "codex/pr-head" },
				{ defaultBaseBranch: "main" },
			),
		).toBe("main");
	});

	it("falls back to the project base for a fork-qualified existing branch", () => {
		const task = makeTask({
			baseBranch: "contributor/fix/ctrl-o",
			branchName: "fix/ctrl-o",
			existingBranch: "contributor/fix/ctrl-o",
		});

		expect(resolveTaskCompareBaseBranch(task, { defaultBaseBranch: "main" })).toBe("main");
	});

	it("keeps the existing branch as the base for a variant branch", () => {
		const task = makeTask({
			baseBranch: "feature/source",
			branchName: "feature/source-v2",
			existingBranch: "feature/source",
		});

		expect(resolveTaskCompareBaseBranch(task, { defaultBaseBranch: "main" })).toBe("feature/source");
	});

	it("defaults the project base to main when unset", () => {
		expect(
			resolveTaskCompareBaseBranch(
				{ baseBranch: "feat/x", branchName: "feat/x" },
				{ defaultBaseBranch: "" },
			),
		).toBe("main");
	});
});

describe("handlers.getTaskDiff base branch resolution", () => {
	beforeEach(() => vi.clearAllMocks());

	const branchDiffResponse: TaskDiffResponse = {
		mode: "branch",
		compareRef: "origin/main",
		compareLabel: "origin/main",
		fallbackReason: null,
		recentCount: null,
		summary: { files: 0, insertions: 0, deletions: 0 },
		files: [],
		skippedFiles: [],
	};

	it("resolves a PR-review task's diff base to the project base, not the branch itself", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			worktreePath: "/tmp/wt",
			branchName: "codex/pr-head",
			baseBranch: "codex/pr-head",
			prNumber: 16484,
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getTaskDiff).mockResolvedValue(branchDiffResponse);

		await handlers.getTaskDiff({ taskId: task.id, projectId: project.id, mode: "branch" });

		// Fetch and diff against the real base — never the branch compared to itself.
		expect(git.fetchCompareRef).toHaveBeenCalledWith(project.path, "main", undefined, { priority: true });
		expect(git.getTaskDiff).toHaveBeenCalledWith(
			"/tmp/wt",
			"branch",
			expect.objectContaining({ baseBranch: "main" }),
		);
	});

	it("resolves a fork PR-review task's diff base to the project base", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			worktreePath: "/tmp/wt",
			branchName: "fix/ctrl-o",
			baseBranch: "contributor/fix/ctrl-o",
			existingBranch: "contributor/fix/ctrl-o",
			prNumber: 1193,
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getTaskDiff).mockResolvedValue(branchDiffResponse);

		await handlers.getTaskDiff({ taskId: task.id, projectId: project.id, mode: "branch" });

		expect(git.getTaskDiff).toHaveBeenCalledWith(
			"/tmp/wt",
			"branch",
			expect.objectContaining({ baseBranch: "main" }),
		);
	});

	it("resolves a fork PR-review task's recent-commit base to the project base", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			worktreePath: "/tmp/wt",
			branchName: "fix/ctrl-o",
			baseBranch: "contributor/fix/ctrl-o",
			existingBranch: "contributor/fix/ctrl-o",
			prNumber: 1193,
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getTaskDiff).mockResolvedValue({
			...branchDiffResponse,
			mode: "recent",
			compareRef: "HEAD~1",
			compareLabel: "HEAD~1",
			recentCount: 1,
		});

		await handlers.getTaskDiff({ taskId: task.id, projectId: project.id, mode: "recent", count: 1 });

		expect(git.getTaskDiff).toHaveBeenCalledWith(
			"/tmp/wt",
			"recent",
			expect.objectContaining({ baseBranch: "main", count: 1 }),
		);
	});

	it("leaves a normal task's diff base untouched", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/feature", baseBranch: "main" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getTaskDiff).mockResolvedValue(branchDiffResponse);

		await handlers.getTaskDiff({ taskId: task.id, projectId: project.id, mode: "branch" });

		expect(git.getTaskDiff).toHaveBeenCalledWith(
			"/tmp/wt",
			"branch",
			expect.objectContaining({ baseBranch: "main" }),
		);
	});
});

describe("handlers.getBranchStatus", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Implementations survive clearAllMocks, so a PR mocked by an earlier test in
		// this file would otherwise leak into every later one.
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });
	});

	it("returns zeros when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });
		expect(result).toEqual({ ahead: 0, behind: 0, baseUnreachable: false, canRebase: false, insertions: 0, deletions: 0, unpushed: 0, preservedOutsideBranch: false, mergedByContent: false, diffFiles: 0, diffInsertions: 0, diffDeletions: 0, diffFileStats: [], prNumber: null, prUrl: null, prState: null, mergeCompletionFingerprint: null, hasRemote: false, remoteIsGitHub: false, remoteAhead: 0 });
	});

	// A project added from a local folder has no `origin`. Comparing against
	// `origin/<base>` there fails every 15s and reported "0 files changed".
	it("compares against the local base branch when the repo has no remote", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.hasOriginRemote).mockResolvedValueOnce(false);
		vi.mocked(git.detectDefaultCompareRef).mockResolvedValueOnce("main");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 2, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(-1);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 1, insertions: 5, deletions: 0, fileStats: [] });
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

		expect(result.hasRemote).toBe(false);
		expect(git.getBranchStatus).toHaveBeenCalledWith("/tmp/wt", "main");
		expect(git.getBranchDiffStats).toHaveBeenCalledWith("/tmp/wt", "main");
	});

	it("reports hasRemote and keeps origin/<base> when the repo has a remote", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.hasOriginRemote).mockResolvedValueOnce(true);
		vi.mocked(git.detectDefaultCompareRef).mockResolvedValueOnce("origin/main");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(1);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 1, insertions: 1, deletions: 0, fileStats: [] });
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

		expect(result.hasRemote).toBe(true);
		expect(git.getBranchStatus).toHaveBeenCalledWith("/tmp/wt", "origin/main");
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

	it("sets canRebase=false when not behind", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });
		expect(result.canRebase).toBe(false);
		expect(git.canRebaseCleanly).not.toHaveBeenCalled();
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

		it("reports NOT merged for a brand-new branch sitting on the base tip", async () => {
			const project = makeProject();
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockAheadZero(0);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.mergedByContent).toBe(false);
			expect(github.isPullRequestMerged).not.toHaveBeenCalled();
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

		it("reports NOT merged when the task's PR exists but is not merged", async () => {
			const project = makeProject();
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t", prNumber: 42, prUrl: "https://gh/pr/42" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockAheadZero(3);
			vi.mocked(github.isPullRequestMerged).mockResolvedValue(false);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.mergedByContent).toBe(false);
		});

		it("reports merged with no PR at all when the local check proves the work landed", async () => {
			const project = makeProject();
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockAheadZero(0);
			vi.mocked(git.isContentMergedInto).mockResolvedValue(true);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.mergedByContent).toBe(true);
			expect(github.isPullRequestMerged).not.toHaveBeenCalled();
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

			it("reports merged once the reviewed PR merged", async () => {
				vi.mocked(data.getProject).mockResolvedValue(makeProject());
				vi.mocked(data.getTask).mockResolvedValue(reviewTask());
				mockAheadZero(0);
				vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));

				const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

				expect(result.mergedByContent).toBe(true);
				expect(result.mergeCompletionFingerprint).toBe("v1:dev3/t:abc123:pr2672");
			});

			// Otherwise completion would skip the "unmerged commits" warning for work
			// the merged PR never carried.
			it("reports NOT merged when the task has commits the merged PR does not", async () => {
				vi.mocked(data.getProject).mockResolvedValue(makeProject());
				vi.mocked(data.getTask).mockResolvedValue(reviewTask());
				mockAheadZero(0);
				vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 2, behind: 0, baseUnreachable: false });
				vi.mocked(git.isRefMergedInto).mockResolvedValue(false);
				vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));

				const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

				expect(result.mergedByContent).toBe(false);
				expect(git.isContentMergedInto).toHaveBeenCalled();
			});
		});

		it("still uses the content strategies when the branch has commits of its own", async () => {
			const project = makeProject();
			const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/t", prNumber: 42, prUrl: "https://gh/pr/42" });
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockAheadZero(0);
			vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 2, behind: 0, baseUnreachable: false });
			vi.mocked(git.isContentMergedInto).mockResolvedValue(true);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.mergedByContent).toBe(true);
			expect(git.isContentMergedInto).toHaveBeenCalled();
			expect(github.isPullRequestMerged).not.toHaveBeenCalled();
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

		it("keeps the badge when the stored PR is this branch's own merged PR", async () => {
			const project = makeProject();
			const task = makeTask({
				worktreePath: "/tmp/wt", branchName: "fix/mine", prNumber: 1300, prUrl: "https://gh/pr/1300",
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockClean();
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue({ state: "MERGED", headRefName: "fix/mine" });
			vi.mocked(github.isPullRequestMerged).mockResolvedValue(true);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.prNumber).toBe(1300);
			expect(result.prState).toBe("MERGED");
			expect(result.mergedByContent).toBe(true);
		});

		it("shows the saved merged PR of this branch without asking GitHub about it", async () => {
			const project = makeProject();
			const task = makeTask({
				worktreePath: "/tmp/wt", branchName: "fix/mine", prNumber: 1300, prUrl: "https://gh/pr/1300",
				prStatusCache: {
					number: 1300, url: "https://gh/pr/1300", ciStatus: null, reviewState: null, unresolvedCount: 0,
					mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "MERGED" }, checks: [], prTitle: "PR", isDraft: false,
					headRefName: "fix/mine", cachedAt: "2026-09-28T00:00:00.000Z",
				},
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockClean();
			vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 3, baseUnreachable: false });
			vi.mocked(github.getPullRequestSnapshot).mockClear();
			vi.mocked(github.isPullRequestMerged).mockClear();
			vi.mocked(github.findOpenPullRequest).mockClear();

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.prNumber).toBe(1300);
			expect(result.prState).toBe("MERGED");
			expect(result.mergedByContent).toBe(true);
			expect(github.getPullRequestSnapshot).not.toHaveBeenCalled();
			expect(github.isPullRequestMerged).not.toHaveBeenCalled();
			expect(github.findOpenPullRequest).toHaveBeenCalledWith(project, "/tmp/wt", "fix/mine", expect.objectContaining({ prNumber: null }));
		});

		it("keeps the stored badge when GitHub cannot answer at all (offline)", async () => {
			const project = makeProject();
			const task = makeTask({
				worktreePath: "/tmp/wt", branchName: "fix/mine", prNumber: 1300, prUrl: "https://gh/pr/1300",
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockClean();
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(null);

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.prNumber).toBe(1300);
			expect(result.prState).toBeNull();
		});

		it("reports an open PR found for the branch as OPEN", async () => {
			const project = makeProject();
			const task = makeTask({
				worktreePath: "/tmp/wt", branchName: "fix/mine", prNumber: 1400, prUrl: "https://gh/pr/1400",
			});
			vi.mocked(data.getProject).mockResolvedValue(project);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockClean();
			vi.mocked(github.findOpenPullRequest).mockResolvedValueOnce({
				pr: { number: 1400, url: "https://gh/pr/1400", title: null, author: null }, isGitHub: true,
			});

			const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(result.prNumber).toBe(1400);
			expect(result.prState).toBe("OPEN");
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

		it("falls back to the project base when the base ref no longer resolves", async () => {
			const { project } = mockVariantTask();
			vi.mocked(git.refExists).mockResolvedValue(false);

			await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { baseBranch: "main" });
			expect(git.isRefMergedInto).not.toHaveBeenCalled();
		});

		it("keeps a live base branch that has not landed yet", async () => {
			mockVariantTask();
			vi.mocked(git.refExists).mockResolvedValue(true);
			vi.mocked(git.isRefMergedInto).mockResolvedValue(false);

			await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			expect(data.updateTask).not.toHaveBeenCalled();
			// A task-specific base is LOCAL — the branch it forked from lives in this
			// repo and may never have been pushed. Same rule the git bar labels with,
			// and the same one merge's rebase guard uses.
			expect(git.getBranchStatus).toHaveBeenCalledWith("/tmp/wt", "feature/source");
		});

		it("does not probe anything for a task on the project base", async () => {
			mockVariantTask();
			vi.mocked(data.getTask).mockResolvedValue(makeTask({
				worktreePath: "/tmp/wt", branchName: "dev3/t", baseBranch: "main",
			}));
			vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");

			await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

			// Only the fetch helper's origin/<branch> probe; nothing about the base.
			expect(git.refExists).not.toHaveBeenCalledWith(expect.anything(), "main");
			expect(git.isRefMergedInto).not.toHaveBeenCalled();
		});
	});

	it("compares a fork PR-review task against the project base, not its remote-qualified head", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			worktreePath: "/tmp/wt",
			branchName: "fix/ctrl-o",
			baseBranch: "contributor/fix/ctrl-o",
			existingBranch: "contributor/fix/ctrl-o",
			prNumber: 1193,
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("fix/ctrl-o");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 5, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 3, insertions: 30, deletions: 10, fileStats: [] });
		vi.mocked(github.runGitHub).mockResolvedValue({ ok: true, stdout: "[]", stderr: "", code: 0 });

		await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });

		expect(git.getBranchStatus).toHaveBeenCalledWith("/tmp/wt", "origin/main");
		expect(git.getBranchDiffStats).toHaveBeenCalledWith("/tmp/wt", "origin/main");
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

		it("the poll swallows a failing background fetch", async () => {
			const { project, task } = setup();
			vi.mocked(git.fetchOriginBranches).mockRejectedValue(new Error("network down"));

			await expect(handlers.getBranchStatus({ taskId: task.id, projectId: project.id })).resolves.toMatchObject({ behind: 2 });
		});

		it("fetches base and a pushed task branch in one priority call", async () => {
			const { project, task } = setup({ pushed: true });

			await handlers.getBranchStatus({ taskId: task.id, projectId: project.id, refresh: true });

			expect(git.fetchOriginBranches).toHaveBeenCalledTimes(1);
			expect(git.fetchOriginBranches).toHaveBeenCalledWith(
				project.path, ["main", "dev3/t"], undefined, { force: true, priority: true },
			);
			expect(git.fetchCompareRef).not.toHaveBeenCalled();
		});

		it("does not fetch a task branch that was never pushed", async () => {
			const { project, task } = setup({ pushed: false });

			await handlers.getBranchStatus({ taskId: task.id, projectId: project.id, refresh: true });

			expect(git.fetchOriginBranches).toHaveBeenCalledWith(
				project.path, ["main"], undefined, { force: true, priority: true },
			);
		});

		it("the poll passes force false with priority", async () => {
			const { project, task } = setup();

			await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });

			await vi.waitFor(() => expect(git.fetchOriginBranches).toHaveBeenCalledWith(
				project.path, ["main", "dev3/t"], undefined, { force: false, priority: true },
			));
		});

		it("a fork base keeps its own fetchCompareRef call", async () => {
			const { project, task } = setup();
			vi.mocked(data.getTask).mockResolvedValue({ ...task, baseBranch: "arditti/feat/x" });
			vi.mocked(git.forkRemoteOf).mockResolvedValue("arditti");

			await handlers.getBranchStatus({ taskId: task.id, projectId: project.id, refresh: true });

			expect(git.fetchCompareRef).toHaveBeenCalledWith(
				project.path, "arditti/feat/x", undefined, { force: true, priority: true },
			);
			expect(git.fetchOriginBranches).toHaveBeenCalledWith(
				project.path, ["dev3/t"], undefined, { force: true, priority: true },
			);
		});

		it("a refresh waits for the fetch before answering", async () => {
			const { project, task } = setup();
			let release: (ok: boolean) => void = () => {};
			vi.mocked(git.fetchOriginBranches).mockImplementation(() => new Promise<boolean>((resolve) => { release = resolve; }));

			let settled = false;
			const pending = handlers.getBranchStatus({ taskId: task.id, projectId: project.id, refresh: true })
				.then(() => { settled = true; });
			await new Promise((r) => setTimeout(r, 20));
			expect(settled).toBe(false);

			release(true);
			await pending;
			expect(settled).toBe(true);
		});

		it("a refresh does not reuse an in-flight poll", async () => {
			const { project, task } = setup();
			let releasePoll: () => void = () => {};
			vi.mocked(git.getBranchStatus).mockImplementationOnce(
				() => new Promise((resolve) => {
					releasePoll = () => resolve({ ahead: 0, behind: 2, baseUnreachable: false });
				}),
			);

			const poll = handlers.getBranchStatus({ taskId: task.id, projectId: project.id });
			await new Promise((r) => setTimeout(r, 20));
			await handlers.getBranchStatus({ taskId: task.id, projectId: project.id, refresh: true });

			expect(git.fetchOriginBranches).toHaveBeenCalledWith(
				project.path, expect.any(Array), undefined, { force: true, priority: true },
			);
			releasePoll();
			await poll;
		});
	});

	it("auto-syncs stored branchName when live branch differs", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/task-aaaa" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, branchName: "dev3/fix-login" });
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/fix-login");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });

		const push = vi.fn();
		setPushMessage(push);

		await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

		// Should have synced the stored branchName
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { branchName: "dev3/fix-login" });
		// Should pass live branch name to getUnpreservedCount
		expect(git.getUnpreservedCount).toHaveBeenCalledWith("/tmp/wt", "dev3/fix-login");
		// Must notify the renderer so the header/cards re-render with the new
		// branch instead of showing the stale name until a reload.
		expect(push).toHaveBeenCalledWith("taskUpdated", {
			projectId: "proj-1",
			task: expect.objectContaining({ branchName: "dev3/fix-login" }),
		});
	});

	it("does not update branchName when live matches stored", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "dev3/task-aaaa" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-aaaa");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });

		const push = vi.fn();
		setPushMessage(push);

		await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });

		expect(data.updateTask).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalledWith("taskUpdated", expect.anything());
	});

	it("returns prNumber when gh pr list finds an open non-draft PR", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "feat/login" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 42, url: "", title: null, author: null }, isGitHub: true });

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });
		expect(result.prNumber).toBe(42);
	});

	it("publishes fresh rich PR status from the branch poll without waiting for a second timer", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/login", prNumber: 42, prUrl: "https://github.com/test/repo/pull/42", prWatches: [{ id: "watch", until: "ci", prNumber: 42, headSha: "sha", createdAt: "2026-10-26T00:00:00.000Z" }] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockImplementation(async (_project, _id, updates) => Object.assign(task, updates));
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 42, url: task.prUrl!, title: null, author: null }, isGitHub: true, status: { checkedAt: 1234,
			number: 42, url: task.prUrl!, title: "Change", state: "OPEN", headRefName: "feat/login", headRefOid: "sha", isDraft: false,
			autoMergeRequest: null, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, author: null,
			statusCheckRollup: [{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }], unresolvedCount: 0,
		} });
		const push = vi.fn(); setPushMessage(push);
		vi.mocked(runPrWatches).mockClear();
		await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });
		expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ ciStatus: "success" }));
		expect(runPrWatches).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ number: 42 }), task.prUrl, 1234, false);
		vi.mocked(data.updateTask).mockClear(); push.mockClear();
		await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });
		expect(data.updateTask).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalledWith("taskPrStatus", expect.anything());
	});

	it.each(["settings read", "status publication"])("keeps a discovered PR when %s fails", async (failure) => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/login" });
		const prUrl = "https://github.com/test/repo/pull/42";
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, prNumber: 42, prUrl });
		vi.mocked(loadSettings).mockResolvedValue({} as GlobalSettings);
		if (failure === "settings read") vi.mocked(loadSettings).mockRejectedValueOnce(new Error("Settings unavailable"));
		else vi.mocked(data.loadTasks).mockRejectedValueOnce(new Error("Task status unavailable"));
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({
			pr: { number: 42, url: prUrl, title: null, author: null }, isGitHub: true,
			status: { checkedAt: Date.now(),
				number: 42, url: prUrl, title: "Change", state: "OPEN", headRefName: "feat/login", headRefOid: "sha", isDraft: false,
				autoMergeRequest: null, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null, author: null,
				statusCheckRollup: [], unresolvedCount: 0,
			},
		});

		await expect(handlers.getBranchStatus({ taskId: task.id, projectId: project.id })).resolves.toMatchObject({
			prNumber: 42, prUrl, prState: "OPEN",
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

	// One handler-level case now: an empty list, a gh failure and unparsable output
	// all reach here as the same "no open PR" probe. Which gh answers produce it is
	// findOpenPullRequest's own contract, pinned in github.test.ts.
	it("returns prNumber=null when there is no open PR", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "feat/login" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });
		expect(result.prNumber).toBeNull();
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

		const result = await handlers.getBranchStatus({ taskId: task.id, projectId: project.id });

		expect(result.prNumber).toBe(42);
		expect(result.prUrl).toBe(task.prUrl);
	});



	it("returns prNumber for draft PRs (drafts are included)", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", branchName: "feat/login" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/login");
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 0, baseUnreachable: false });
		vi.mocked(git.getUncommittedChanges).mockResolvedValue({ insertions: 0, deletions: 0 });
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(0);
		vi.mocked(git.getBranchDiffStats).mockResolvedValue({ files: 0, insertions: 0, deletions: 0, fileStats: [] });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 10, url: "", title: null, author: null }, isGitHub: true });

		const result = await handlers.getBranchStatus({ taskId: "task-1", projectId: "proj-1" });
		expect(result.prNumber).toBe(10);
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

	it("keeps the never-pushed sentinel when nothing is preserved", async () => {
		setup();
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(-1);

		const result = await handlers.getUnsavedWork({ taskId: "task-1", projectId: "proj-1" });
		expect(result).toEqual({ insertions: 0, deletions: 0, unpushed: -1, preservedOutsideBranch: false, ahead: 3, baseUnreachable: false });
	});

	it("carries the reachability sweep's answer through to the dialog", async () => {
		setup();
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(-1);
		vi.mocked(git.isPreservedOutsideBranch).mockResolvedValue(true);

		const result = await handlers.getUnsavedWork({ taskId: "task-1", projectId: "proj-1" });

		expect(git.isPreservedOutsideBranch).toHaveBeenCalledWith("/tmp/wt", "dev3/t");
		expect(result.preservedOutsideBranch).toBe(true);
	});

	it("passes a partial count through", async () => {
		setup();
		vi.mocked(git.getUnpreservedCount).mockResolvedValue(2);

		const result = await handlers.getUnsavedWork({ taskId: "task-1", projectId: "proj-1" });
		expect(result).toEqual({ insertions: 0, deletions: 0, unpushed: 2, preservedOutsideBranch: false, ahead: 3, baseUnreachable: false });
	});
});

describe("handlers.getProjectPRs", () => {
	beforeEach(() => vi.clearAllMocks());

	it("persists PR identities matched to task branches, including terminal records", async () => {
		const project = makeProject();
		const task = makeTask({ status: "completed", branchName: "feat/login" });
		const prUrl = "https://github.com/test/repo/pull/42";
		const persisted = { ...task, prNumber: 42, prUrl };
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(data.updateTask).mockResolvedValue(persisted);
		vi.mocked(github.listOpenPullRequests).mockResolvedValue([{ number: 42, headRefName: task.branchName!, url: prUrl }]);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.getProjectPRs({ projectId: project.id });

		expect(result).toEqual([{ number: 42, headRefName: task.branchName, url: prUrl }]);
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, {
			prNumber: 42,
			prUrl,
			pullRequests: [{ number: 42, url: prUrl, firstSeenAt: expect.any(String) }],
		});
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task: persisted });
	});
});

// ================================================================
// handlers.resolvePrUrl
// ================================================================

describe("handlers.resolvePrUrl", () => {
	beforeEach(() => vi.clearAllMocks());

	const PR_URL = "https://github.com/test/repo/pull/42";

	it("resolves a same-repo PR to origin/<head> and fetches origin", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(github.runGitHub).mockResolvedValue({
			ok: true,
			stdout: JSON.stringify({ number: 42, title: "My PR", headRefName: "feat/login", isCrossRepository: false, headRepositoryOwner: { login: "test" } }),
			stderr: "",
			code: 0,
		});

		const result = await handlers.resolvePrUrl({ projectId: "proj-1", url: PR_URL });

		expect(result).toEqual({ ok: true, branch: "origin/feat/login", number: 42, title: "My PR", isFork: false, error: null });
		expect(git.fetchOrigin).toHaveBeenCalledWith(project.path, "feat/login", undefined, { force: true, priority: true });
		expect(git.fetchFork).not.toHaveBeenCalled();
		// The full URL is passed straight to gh pr view.
		expect(vi.mocked(github.runGitHub).mock.calls[0][2]).toContain(PR_URL);
	});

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

	it("returns an error when gh pr view fails", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(github.runGitHub).mockResolvedValue({ ok: false, stdout: "", stderr: "could not resolve to a PullRequest", code: 1 });

		const result = await handlers.resolvePrUrl({ projectId: "proj-1", url: PR_URL });

		expect(result.ok).toBe(false);
		expect(result.branch).toBeNull();
		expect(result.error).toBe("could not resolve to a PullRequest");
	});

	it("returns an error when the fork fetch fails", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(git.fetchFork).mockResolvedValue(false);
		vi.mocked(github.runGitHub).mockResolvedValue({
			ok: true,
			stdout: JSON.stringify({ number: 7, title: "Fork PR", headRefName: "fix/bug", isCrossRepository: true, headRepositoryOwner: { login: "contributor" } }),
			stderr: "",
			code: 0,
		});

		const result = await handlers.resolvePrUrl({ projectId: "proj-1", url: PR_URL });

		expect(result.ok).toBe(false);
		expect(result.isFork).toBe(true);
		expect(result.error).toContain("fix/bug");
	});

	it("returns an error on invalid JSON from gh", async () => {
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(github.runGitHub).mockResolvedValue({ ok: true, stdout: "not json", stderr: "", code: 0 });

		const result = await handlers.resolvePrUrl({ projectId: "proj-1", url: PR_URL });

		expect(result.ok).toBe(false);
		expect(result.error).toBeTruthy();
	});
});

// ================================================================
// handlers.getTaskDiff
// ================================================================

describe("handlers.getTaskDiff", () => {
	beforeEach(() => vi.clearAllMocks());


	it("throws when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.getTaskDiff({ taskId: "task-1", projectId: "proj-1", mode: "branch" }),
		).rejects.toThrow("Task has no worktree");
	});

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

	it("skips origin fetch for uncommitted diffs", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", baseBranch: "main" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getTaskDiff).mockResolvedValue({
			mode: "uncommitted",
			compareRef: null,
			compareLabel: "Working tree",
			fallbackReason: null,
			recentCount: null,
			summary: { files: 0, insertions: 0, deletions: 0 },
			files: [],
			skippedFiles: [],
		});

		await handlers.getTaskDiff({ taskId: "task-1", projectId: "proj-1", mode: "uncommitted" });

		expect(git.fetchOrigin).not.toHaveBeenCalled();
		expect(git.getTaskDiff).toHaveBeenCalledWith("/tmp/wt", "uncommitted", {
			baseBranch: "main",
			compareRef: undefined,
			compareLabel: undefined,
		});
	});

	it("skips origin fetch for recent diffs and forwards the commit count", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: "/tmp/wt", baseBranch: "main" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getTaskDiff).mockResolvedValue({
			mode: "recent",
			compareRef: "HEAD~3",
			compareLabel: "HEAD~3",
			fallbackReason: null,
			recentCount: 3,
			summary: { files: 1, insertions: 1, deletions: 0 },
			files: [],
			skippedFiles: [],
		});

		await handlers.getTaskDiff({ taskId: "task-1", projectId: "proj-1", mode: "recent", count: 3 });

		// `recent` is purely local — no network fetch — and `count` reaches git.getTaskDiff.
		expect(git.fetchOrigin).not.toHaveBeenCalled();
		expect(git.getTaskDiff).toHaveBeenCalledWith("/tmp/wt", "recent", {
			baseBranch: "main",
			compareRef: undefined,
			compareLabel: undefined,
			count: 3,
		});
	});
});

// ================================================================
// handlers.getPtyUrl
// ================================================================

describe("handlers.getPtyUrl", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns URL directly when session exists", async () => {
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: ptyWsUrl(9999, "task-1") });
	});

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

	describe("on a native task whose process outlived the app", () => {
		const arrangeNative = () => {
			const project = makeProject();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", terminalBackend: "native" });
			vi.mocked(pty.hasSession).mockReturnValue(false);
			vi.mocked(pty.getPtyPort).mockReturnValue(9999);
			vi.mocked(data.loadProjects).mockResolvedValue([project]);
			vi.mocked(data.getTask).mockResolvedValue(task);
			mockNativePanes.nativeTaskPanesAlive.mockResolvedValueOnce(true);
			dispatch = vi.spyOn(lifecycleService, "dispatchLifecycleEvent");
			return dispatch;
		};
		let dispatch: ReturnType<typeof vi.spyOn> | undefined;

		afterEach(() => {
			dispatch?.mockRestore();
			dispatch = undefined;
		});

		it("marks the terminal attached once the first pane is rebound", async () => {
			const spy = arrangeNative();
			vi.mocked(pty.reattachNativeTaskSession).mockResolvedValueOnce(true);
			await handlers.getPtyUrl({ taskId: "task-1" });
			expect(spy).toHaveBeenCalledWith(expect.anything(), expect.anything(), { type: "terminalAttached" }, expect.anything());
		});

		it("does not mark it attached when the first pane is gone while others live", async () => {
			const spy = arrangeNative();
			vi.mocked(pty.reattachNativeTaskSession).mockResolvedValueOnce(false);
			await handlers.getPtyUrl({ taskId: "task-1" });
			expect(pty.reattachNativeTaskSession).toHaveBeenCalled();
			expect(spy).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), { type: "terminalAttached" }, expect.anything());
		});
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

	it("launches fresh when no tmux session and no sessionState", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).toHaveBeenCalled();
	});

	it("launches nothing and raises no error for a harness task, whose view may ask before it knows the task's host", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", agentId: "builtin-dev3" });
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		const push = vi.fn();
		setPushMessage(push);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();
	});

	it("restores a VIRTUAL (Operations) task's dead session — scans virtual boards, skips git config", async () => {
		// Regression: findTaskAcrossProjects scanned only git projects, so an active
		// operation whose tmux session died could never be restored ("[session ended]").
		const vproject = makeProject({ id: "vp1", kind: "virtual", path: "/tmp/test-dev3/ops/operations" });
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/test-dev3/ops/operations/task-1/work" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		mockSpawn.mockReturnValue({ exited: Promise.resolve(0) });
		vi.mocked(data.loadProjects).mockResolvedValue([]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([vproject]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });

		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).toHaveBeenCalledWith(
			"task-1", "vp1", "/tmp/test-dev3/ops/operations/task-1/work",
			expect.anything(), expect.anything(), expect.anything(),
		);
		// Virtual boards have no git repo config — it must be skipped.
		expect(repoConfig.resolveProjectConfig).not.toHaveBeenCalled();
	});

	it("returns recoverable when tmux is dead but sessionState exists", async () => {
		const project = makeProject();
		const sessionState = { panes: [{ agentCmd: "claude", sessionId: "sid-123", agentId: "builtin-claude", configId: "config-1" }] };
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", sessionState });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ recoverable: true, sessionState });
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
			["without stored panes", undefined],
		])("answers ended for a gone terminal %s, restoring and launching nothing", async (_label, sessionState) => {
			arrange({ sessionState });
			expect(await handlers.getPtyUrl({ taskId: "task-1" })).toEqual({ ended: true });
			expect(pty.createSession).not.toHaveBeenCalled();
		});

		it("still attaches to a live tmux session", async () => {
			arrange({}, true);
			expect(await handlers.getPtyUrl({ taskId: "task-1" })).toEqual({ url: expect.stringContaining("session=task-1") });
		});

		it("restores as before when the harness is off, so the terminal is primary again", async () => {
			arrange({});
			setOwnHarnessEnabled(false);
			expect(await handlers.getPtyUrl({ taskId: "task-1" })).toEqual({ url: expect.stringContaining("session=task-1") });
			expect(pty.createSession).toHaveBeenCalled();
		});

		it("lets an explicit resume through", async () => {
			arrange({});
			expect(await handlers.getPtyUrl({ taskId: "task-1", resume: true })).toEqual({ url: expect.stringContaining("session=task-1") });
		});
	});

	describe("a terminal that never appears", () => {
		useAutoClock();
		it.each([
			["reconnecting to a live tmux session", true, expect.stringContaining("/gone")],
			["launching a fresh session", false, expect.any(String)],
		])("shows the user why the terminal is dead when %s fails", async (_label, tmuxAlive, message) => {
			const project = makeProject();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
			const push = vi.fn();
			setPushMessage(push);
			vi.mocked(pty.hasSession).mockReturnValue(false);
			vi.mocked(pty.tmuxSessionExists).mockResolvedValue(tmuxAlive);
			vi.mocked(pty.createSession).mockImplementation(() => {}); // the session never appears
			vi.mocked(pty.getPtyPort).mockReturnValue(9999);
			vi.mocked(data.loadProjects).mockResolvedValue([project]);
			vi.mocked(data.getTask).mockResolvedValue(task);
			vi.mocked(repoConfig.resolveProjectConfig).mockRejectedValueOnce(new Error("Custom executable for agent \"Claude Code\" not found or not executable: /gone"));

			await handlers.getPtyUrl({ taskId: "task-1" });

			expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({
				taskId: task.id,
				level: "error",
				message,
			}));
		});
	});

	it("resolves project config before restoring a PTY session", async () => {
		const project = makeProject({ autoReviewEnabled: false });
		const resolvedProject = makeProject({ autoReviewEnabled: true });
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValueOnce(resolvedProject);

		await handlers.getPtyUrl({ taskId: "task-1" });

		expect(repoConfig.resolveProjectConfig).toHaveBeenCalledWith(project, "/tmp/wt");
	});

	it("does not crash when worktree is missing during restore", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/deleted" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(existsSync).mockReturnValue(false);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
	});

	it("handles task not found across projects", async () => {
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getTask).mockRejectedValue(new Error("not found"));

		const result = await handlers.getPtyUrl({ taskId: "task-unknown" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-unknown") });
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

	it("destroys dead sessions when tmux is gone (stale check)", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		// hasSession true (in map), hasDeadSession true (proc null), tmux gone
		vi.mocked(pty.hasDeadSession).mockReturnValue(true);
		// hasSession: true (log), true (stale check), false (after destroy)
		vi.mocked(pty.hasSession).mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValueOnce(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getPtyUrl({ taskId: "task-1" });

		expect(pty.destroySessionAwaited).toHaveBeenCalledWith("task-1");
	});

	it("passes task agentId and configId when restoring session", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "in-progress",
			worktreePath: "/tmp/wt",
			agentId: "agent-claude",
			configId: "config-opus",
		});

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getPtyUrl({ taskId: "task-1" });

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"agent-claude",
			"config-opus",
			expect.any(Object),
			expect.any(Object),
		);
	});

	it("passes resume option to agent command resolution", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "in-progress",
			worktreePath: "/tmp/wt",
			agentId: "agent-claude",
			configId: "config-opus",
		});

		vi.mocked(pty.hasDeadSession).mockReturnValue(true);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getPtyUrl({ taskId: "task-1", resume: true });

		// Should launch fresh (no sessionState, no tmux) — not resume
		expect(pty.createSession).toHaveBeenCalled();
	});

	it("uses resolveCommandForProject when task has no agentId", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "in-progress",
			worktreePath: "/tmp/wt",
			agentId: null,
			configId: null,
		});

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await handlers.getPtyUrl({ taskId: "task-1", resume: true });

		expect(agents.resolveCommandForProject).toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("does not crash when loadProjects throws", async () => {
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockRejectedValue(new Error("disk error"));

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
	});

	it("does not crash when launchTaskPty throws during restore", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(agents.resolveCommandForProject).mockRejectedValueOnce(new Error("agent resolution failed"));

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
	});

	it("skips restore when task has active status but null worktreePath", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: null });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("finds task in second project when first has no match", async () => {
		const project1 = makeProject({ id: "proj-1" });
		const project2 = makeProject({ id: "proj-2" });
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project1, project2]);
		vi.mocked(data.getTask)
			.mockRejectedValueOnce(new Error("not found"))
			.mockResolvedValueOnce(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1" });
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).toHaveBeenCalled();
	});

	it("resume=true with no dead session and no live session restores normally", async () => {
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });

		vi.mocked(pty.hasDeadSession).mockReturnValue(false);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.getPtyPort).mockReturnValue(9999);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const result = await handlers.getPtyUrl({ taskId: "task-1", resume: true });

		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(result).toEqual({ url: expect.stringContaining("session=task-1") });
		expect(pty.createSession).toHaveBeenCalled();
	});
});

// ================================================================
// handlers.getTerminalPreview
// ================================================================

describe("handlers.getTerminalPreview", () => {
	beforeEach(() => vi.clearAllMocks());

	it("delegates to pty.capturePane", async () => {
		vi.mocked(pty.capturePane).mockResolvedValue("terminal output");
		const result = await handlers.getTerminalPreview({ taskId: "task-1" });
		expect(result).toBe("terminal output");
		expect(pty.capturePane).toHaveBeenCalledWith("task-1");
	});

	it("returns null when no session", async () => {
		vi.mocked(pty.capturePane).mockResolvedValue(null);
		const result = await handlers.getTerminalPreview({ taskId: "task-1" });
		expect(result).toBeNull();
	});
});

describe("handlers.copyTerminalSelection", () => {
	beforeEach(() => {
		vi.mocked(systemClipboard.writeSystemClipboard).mockReset();
		vi.mocked(systemClipboard.writeSystemClipboard).mockReturnValue("pbcopy");
		delete process.env.DEV3_HEADLESS;
	});

	it("writes terminal selections through the system clipboard helper", async () => {
		const result = await handlers.copyTerminalSelection({
			taskId: "home",
			text: "selected terminal text",
			mouseTracking: false,
		});

		expect(systemClipboard.writeSystemClipboard).toHaveBeenCalledWith("selected terminal text");
		expect(result).toEqual({ ok: true, tool: "pbcopy" });
	});

	it("does not write host clipboard from headless mode", async () => {
		process.env.DEV3_HEADLESS = "1";

		const result = await handlers.copyTerminalSelection({
			taskId: "home",
			text: "remote browser text",
			mouseTracking: false,
		});

		expect(systemClipboard.writeSystemClipboard).not.toHaveBeenCalled();
		expect(result).toEqual({ ok: false, tool: null });
		delete process.env.DEV3_HEADLESS;
	});
});

// ================================================================
// handlers.listDirectory
// ================================================================

describe("handlers.listDirectory", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(readdirSync).mockReturnValue([] as any);
		vi.mocked(statSync).mockReturnValue({ isDirectory: () => true, size: 0 } as any);
	});

	it("defaults to the home directory when no path is provided", async () => {
		const result = await handlers.listDirectory();
		expect(result.path.length).toBeGreaterThan(0);
		expect(result.home.length).toBeGreaterThan(0);
		expect(result.path).toBe(result.home);
	});

	it("filters out hidden entries by default and returns directories first", async () => {
		vi.mocked(readdirSync).mockReturnValue([".hidden", "zeta.txt", "alpha", "Beta"] as any);
		vi.mocked(statSync).mockImplementation((p: any) => {
			const name = String(p).split("/").pop();
			return { isDirectory: () => name === "alpha" || name === "Beta", size: 0 } as any;
		});
		const result = await handlers.listDirectory({ path: "/tmp/test" });
		expect(result.entries.map((e) => e.name)).toEqual(["alpha", "Beta"]);
		expect(result.entries.every((e) => e.isDir)).toBe(true);
	});

	it("includes hidden entries when showHidden is true", async () => {
		vi.mocked(readdirSync).mockReturnValue([".hidden", "visible"] as any);
		const result = await handlers.listDirectory({ path: "/tmp/test", showHidden: true });
		expect(result.entries.map((e) => e.name)).toContain(".hidden");
	});

	it("includes files when includeFiles is true", async () => {
		vi.mocked(readdirSync).mockReturnValue(["dir", "file.txt"] as any);
		vi.mocked(statSync).mockImplementation((p: any) => {
			const name = String(p).split("/").pop();
			return { isDirectory: () => name === "dir", size: 0 } as any;
		});
		const result = await handlers.listDirectory({ path: "/tmp/test", includeFiles: true });
		expect(result.entries.map((e) => ({ name: e.name, isDir: e.isDir }))).toEqual([
			{ name: "dir", isDir: true },
			{ name: "file.txt", isDir: false },
		]);
	});

	it("returns a null parent for the filesystem root", async () => {
		const result = await handlers.listDirectory({ path: "/" });
		expect(result.path).toBe("/");
		expect(result.parent).toBeNull();
	});

	it("returns an error (not a throw) when the requested path does not exist", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		const result = await handlers.listDirectory({ path: "/no/such/place" });
		expect(result.entries).toEqual([]);
		expect(result.error).toBeTruthy();
	});

	it("skips entries where statSync throws (permission denied / broken symlinks)", async () => {
		vi.mocked(readdirSync).mockReturnValue(["ok", "denied"] as any);
		vi.mocked(statSync).mockImplementation((p: any) => {
			if (String(p).endsWith("/denied")) throw new Error("EACCES");
			return { isDirectory: () => true, size: 0 } as any;
		});
		const result = await handlers.listDirectory({ path: "/tmp/test" });
		expect(result.entries.map((e) => e.name)).toEqual(["ok"]);
	});
});

// ================================================================
// handlers.quitApp
// ================================================================

describe("handlers.quitApp", () => {
	beforeEach(() => vi.clearAllMocks());

	it("calls Utils.quit", async () => {
		await handlers.quitApp();
		expect(Utils.quit).toHaveBeenCalledOnce();
	});

	it("does not persist skipQuitDialog when dontShowAgain is absent", async () => {
		await handlers.quitApp();
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("persists skipQuitDialog=true when dontShowAgain is set", async () => {
		await handlers.quitApp({ dontShowAgain: true });
		expect(saveSettings).toHaveBeenCalledWith(
			expect.objectContaining({ skipQuitDialog: true }),
		);
		expect(Utils.quit).toHaveBeenCalledOnce();
	});
});

// ================================================================
// handlers.requestQuit
// ================================================================

describe("handlers.requestQuit", () => {
	beforeEach(() => vi.clearAllMocks());

	it("triggers Utils.quit so the before-quit gate runs (renderer Cmd+Q path)", async () => {
		await handlers.requestQuit();
		expect(Utils.quit).toHaveBeenCalledOnce();
	});

	it("does not persist any setting or confirm the quit itself", async () => {
		await handlers.requestQuit();
		// requestQuit only starts the quit; confirmation/persistence happens in
		// quitApp after the dialog. So no settings write here.
		expect(saveSettings).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.openNewWindow
// ================================================================

describe("handlers.openNewWindow", () => {
	beforeEach(() => vi.clearAllMocks());

	it("invokes the registered window-manager openNewWindow callback", async () => {
		const wm = await import("../window-manager");
		const spy = vi.fn();
		wm.setOpenNewWindow(spy);
		await handlers.openNewWindow();
		expect(spy).toHaveBeenCalledOnce();
		wm.setOpenNewWindow(() => {});
	});
});

// ================================================================
// handlers.consumePendingQuitDialog
// ================================================================

describe("handlers.consumePendingQuitDialog", () => {
	it("returns true once when a quit is pending, then false", async () => {
		const { markQuitDialogPending, __resetQuitConfirmedForTests } = await import("../quit-manager");
		__resetQuitConfirmedForTests();
		markQuitDialogPending();
		expect(await handlers.consumePendingQuitDialog()).toBe(true);
		expect(await handlers.consumePendingQuitDialog()).toBe(false);
	});

	it("returns false when nothing is pending", async () => {
		const { __resetQuitConfirmedForTests } = await import("../quit-manager");
		__resetQuitConfirmedForTests();
		expect(await handlers.consumePendingQuitDialog()).toBe(false);
	});
});

// ================================================================
// handlers.resolveDeepLinkNav
// ================================================================

describe("handlers.resolveDeepLinkNav", () => {
	it("finds a task in whichever project holds it, so a link across projects opens", async () => {
		const data = await import("../data");
		(data.loadProjects as any).mockResolvedValue([{ id: "proj-a" }, { id: "proj-b" }]);
		(data.loadTasks as any).mockImplementation(async (project: any) =>
			project.id === "proj-b" ? [{ id: "task-9", status: "in-progress" }] : [],
		);
		expect(await handlers.resolveDeepLinkNav({ url: "dev3://task/task-9" })).toEqual({
			kind: "task",
			taskId: "task-9",
			projectId: "proj-b",
		});
	});

	it("returns null for a task that does not exist and for a URL of an unknown kind", async () => {
		const data = await import("../data");
		(data.loadProjects as any).mockResolvedValue([{ id: "proj-a" }]);
		(data.loadTasks as any).mockResolvedValue([]);
		expect(await handlers.resolveDeepLinkNav({ url: "dev3://task/ghost" })).toBeNull();
		expect(await handlers.resolveDeepLinkNav({ url: "dev3://bogus/x" })).toBeNull();
		expect(await handlers.resolveDeepLinkNav({ url: "https://example.com" })).toBeNull();
	});
});

// ================================================================
// handlers.hideApp
// ================================================================

describe("handlers.hideApp", () => {
	beforeEach(() => vi.clearAllMocks());

	it("calls [NSApp hide:nil] via Objective-C FFI", async () => {
		await handlers.hideApp();

		// Step 1: get NSApplication class
		expect(mockObjcGetClass).toHaveBeenCalledOnce();

		// Step 2: register selectors
		expect(mockSelRegisterName).toHaveBeenCalledTimes(2);

		// Step 3: objc_msgSend called twice
		expect(mockObjcMsgSend).toHaveBeenCalledTimes(2);
		const calls = mockObjcMsgSend.mock.calls as unknown[][];
		// First call: [NSApplication sharedApplication]
		expect(calls[0][0]).toBe("NSApplication_ptr");
		expect(calls[0][1]).toBe("sel_sharedApplication");
		// Second call: [app hide:nil] — app is return value of first call
		expect(calls[1][0]).toBe("NSApp_instance");
		expect(calls[1][1]).toBe("sel_hide:");
	});
});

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

	it("returns installed status for each requirement", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/usr/bin/git") });

		const results = await handlers.checkSystemRequirements();
		expect(results).toHaveLength(2);
		expect(results[0].id).toBe("git");
		expect(results[0].installed).toBe(true);
		expect(results[1].id).toBe("tmux");
		expect(results[1].installed).toBe(true);
	});

	it("marks missing requirements when which fails and no fallback paths exist", async () => {
		mockSpawnSync
			.mockReturnValueOnce({ exitCode: 0, stdout: new TextEncoder().encode("/usr/bin/git") })  // git found
			.mockReturnValueOnce({ exitCode: 1 });  // tmux not found via which
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/usr/bin/git"); // git exists; no tmux candidates do

		const results = await handlers.checkSystemRequirements();
		expect(results[0].installed).toBe(true);
		expect(results[1].installed).toBe(false);
		expect(results[1].installHint).toBe("requirements.installTmux");
	});

	it("finds tmux via fallback homebrew path when which fails", async () => {
		mockSpawnSync
			.mockReturnValueOnce({ exitCode: 0, stdout: new TextEncoder().encode("/usr/bin/git") })
			.mockReturnValueOnce({ exitCode: 1 });  // tmux not found via which
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/opt/homebrew/bin/tmux");

		const results = await handlers.checkSystemRequirements();
		expect(results[1].installed).toBe(true);
		expect(results[1].resolvedPath).toBe("/opt/homebrew/bin/tmux");
	});

	it("uses custom binary path from settings", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ customBinaryPaths: { tmux: "/custom/path/tmux" } } as any);
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/usr/bin/git") });
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/custom/path/tmux");

		const results = await handlers.checkSystemRequirements();
		expect(results[1].installed).toBe(true);
		expect(results[1].resolvedPath).toBe("/custom/path/tmux");
	});

	it("prefers the vendored tmux@3.6 keg over the PATH tmux", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/opt/homebrew/bin/tmux") });
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/opt/homebrew/opt/tmux@3.6/bin/tmux");

		const results = await handlers.checkSystemRequirements();
		expect(results[1].installed).toBe(true);
		expect(results[1].resolvedPath).toBe("/opt/homebrew/opt/tmux@3.6/bin/tmux");
		expect(tmux.selectBinary).toHaveBeenCalledWith(
			"/opt/homebrew/opt/tmux@3.6/bin/tmux",
			expect.arrayContaining(["/opt/homebrew/bin/tmux"]),
		);
	});

	it("dereferences the PATH shim in fallback candidates (ELOOP regression)", async () => {
		// Without the tmux@3.6 keg, PATH starts with our own ~/.dev3.0/bin/tmux
		// shim — it must never survive as a fallback
		// candidate, or the shim ends up symlinked onto itself.
		const originalPath = process.env.PATH;
		const SHIM = "/mock/dev3-home/bin/tmux";
		process.env.PATH = "/mock/dev3-home/bin:/usr/bin";
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode(SHIM) });
		vi.mocked(existsSync).mockImplementation((p) => String(p) === SHIM); // valid shim; vendored keg not installed

		try {
			await handlers.checkSystemRequirements();
			expect(tmux.dereferenceShim).toHaveBeenCalledWith(SHIM);
			const fallbacks = vi.mocked(tmux.selectBinary).mock.calls[0][1] as string[];
			expect(fallbacks).toContain("/opt/homebrew/bin/tmux");
			expect(fallbacks).not.toContain(SHIM);
		} finally {
			process.env.PATH = originalPath;
		}
	});

	it("rejects a PATH tmux shim that resolves to a directory", async () => {
		const SHIM = "/mock/dev3-home/bin/tmux";
		mockSpawnSync
			.mockReturnValueOnce({ exitCode: 0, stdout: new TextEncoder().encode("/usr/bin/git") })
			.mockReturnValueOnce({ exitCode: 0, stdout: new TextEncoder().encode(SHIM) });
		vi.mocked(existsSync).mockImplementation((p) => ["/usr/bin/git", SHIM].includes(String(p)));
		vi.mocked(statSync).mockImplementation(((p: string) => ({ isFile: () => String(p) !== SHIM })) as any);

		const results = await handlers.checkSystemRequirements();

		expect(results[1].installed).toBe(false);
		expect(results[1].customPathError).toBe(false);
		expect(tmux.selectBinary).not.toHaveBeenCalled();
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

	it("rejects a directory without persisting it", async () => {
		vi.mocked(statSync).mockReturnValue({ isFile: () => false } as any);

		const result = await handlers.setCustomBinaryPath({ requirementId: "tmux", path: "/Users/tester" });

		expect(result).toEqual({ ok: false });
		expect(saveSettings).not.toHaveBeenCalled();
		expect(tmux.probeVersion).not.toHaveBeenCalled();
	});

	it("rejects an executable that is not tmux without persisting it", async () => {
		vi.mocked(tmux.probeVersion).mockResolvedValue(undefined);

		const result = await handlers.setCustomBinaryPath({ requirementId: "tmux", path: "/usr/bin/true" });

		expect(result).toEqual({ ok: false });
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("persists a validated tmux binary and preserves other custom paths", async () => {
		const result = await handlers.setCustomBinaryPath({ requirementId: "tmux", path: "  /opt/homebrew/bin/tmux  " });

		expect(result).toEqual({ ok: true });
		expect(tmux.probeVersion).toHaveBeenCalledWith("/opt/homebrew/bin/tmux");
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			customBinaryPaths: {
				git: "/known/good/git",
				tmux: "/opt/homebrew/bin/tmux",
			},
		}));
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

	it("resolves and commits the vendored keg at startup", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/opt/homebrew/opt/tmux@3.6/bin/tmux");

		const { resolveTmuxBinaryAtStartup } = await import("../rpc-handlers/settings-config");
		const chosen = await resolveTmuxBinaryAtStartup();
		expect(chosen).toBe("/opt/homebrew/opt/tmux@3.6/bin/tmux");
		expect(tmux.selectBinary).toHaveBeenCalled();
	});

	it("keeps tmux binaries after the dev3 PATH shim as live-server fallbacks", async () => {
		const originalPath = process.env.PATH;
		const shim = "/mock/dev3-home/bin/tmux";
		const preferred = "/opt/homebrew/opt/tmux@3.6/bin/tmux";
		const legacyPathTmux = "/opt/homebrew/bin/tmux";
		const dereferenceMock = vi.mocked(tmux.dereferenceShim);
		const originalDereference = dereferenceMock.getMockImplementation();
		process.env.PATH = "/mock/dev3-home/bin:/opt/homebrew/bin:/usr/bin";
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode(`${shim}\n`) });
		vi.mocked(existsSync).mockImplementation((path) => [shim, preferred, legacyPathTmux].includes(String(path)));
		dereferenceMock.mockImplementation((path) => {
			if (path === shim) return preferred;
			if (path === preferred || path === legacyPathTmux) return path;
			return undefined;
		});

		try {
			const { resolveTmuxBinaryAtStartup } = await import("../rpc-handlers/settings-config");
			await resolveTmuxBinaryAtStartup();

			expect(tmux.selectBinary).toHaveBeenCalledWith(
				preferred,
				expect.arrayContaining([legacyPathTmux]),
			);
		} finally {
			process.env.PATH = originalPath;
			if (originalDereference) dereferenceMock.mockImplementation(originalDereference);
		}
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

	it("returns undefined when tmux is not found anywhere", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		vi.mocked(existsSync).mockReturnValue(false);

		const { resolveTmuxBinaryAtStartup } = await import("../rpc-handlers/settings-config");
		const chosen = await resolveTmuxBinaryAtStartup();
		expect(chosen).toBeUndefined();
		expect(tmux.selectBinary).not.toHaveBeenCalled();
	});
});

// ================================================================
// handlers.checkForUpdate / downloadUpdate / applyUpdate / getAppVersion
// ================================================================

describe("handlers.checkForUpdate", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns update check result", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "beta" } as any);
		vi.mocked(updater.checkForUpdateWithChannel).mockResolvedValue({
			updateAvailable: true,
			version: "1.2.3",
		});

		const result = await handlers.checkForUpdate();
		expect(result).toEqual({ updateAvailable: true, version: "1.2.3" });
		expect(updater.checkForUpdateWithChannel).toHaveBeenCalledWith("beta");
	});
});

describe("handlers.downloadUpdate", () => {
	beforeEach(() => vi.clearAllMocks());

	it("downloads update for configured channel", async () => {
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable" } as any);
		vi.mocked(updater.downloadUpdateForChannel).mockResolvedValue({ ok: true, replacedReady: false });

		const result = await handlers.downloadUpdate();
		expect(result).toEqual({ ok: true });
		expect(updater.downloadUpdateForChannel).toHaveBeenCalledWith("stable", expect.any(Function));
	});
});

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
		expect(await handlers.applyUpdate()).toEqual({ restarting: false, waiting: 2, drafts: 0 });
		// The countdown's own request joins it: still one restart.
		expect(await handlers.applyUpdate({ automatic: true })).toEqual({ restarting: false, waiting: 2, drafts: 0 });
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

	it("reports a restart that failed after its wait, and takes work again", async () => {
		const { restartGate } = await import("../restart-gate");
		const push = vi.fn();
		setPushMessage(push);
		vi.mocked(updater.applyUpdate).mockRejectedValueOnce(new Error("swap failed"));
		const turn = restartGate.admit("harness:p1:t1")!;
		await handlers.applyUpdate();
		turn.release();
		await vi.waitFor(() => expect(push).toHaveBeenCalledWith("restartWaitChanged", expect.objectContaining({ phase: "idle", failure: expect.objectContaining({ message: "swap failed" }) })));
		expect(restartGate.admit("harness:p1:t1")).not.toBeNull();
	});

	it("delegates to updater.applyUpdate", async () => {
		await handlers.applyUpdate();
		expect(updater.applyUpdate).toHaveBeenCalledOnce();
	});

	it("clears the download indicator when the apply fails", async () => {
		const push = vi.fn();
		setPushMessage(push);
		vi.mocked(updater.applyUpdate).mockRejectedValueOnce(new Error("swap failed"));

		await expect(handlers.applyUpdate()).rejects.toThrow("swap failed");

		expect(push).toHaveBeenCalledWith("updateDownloadProgress", { status: "idle" });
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

describe("handlers.getAppVersion", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns version info", async () => {
		vi.mocked(updater.getLocalVersion).mockResolvedValue({
			version: "0.3.0",
			hash: "abc123",
			channel: "dev",
			buildOrder: 1234,
		});
		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "beta" } as any);

		const result = await handlers.getAppVersion();
		expect(result).toEqual({
			version: "0.3.0",
			channel: "beta",
			buildChannel: "dev",
		});
	});
});

// ================================================================
// handlers.createLabel
// ================================================================

describe("handlers.createLabel", () => {
	beforeEach(() => vi.clearAllMocks());

	it("creates a label with auto-picked color", async () => {
		const project = makeProject({ labels: [] });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const label = await handlers.createLabel({ projectId: "proj-1", name: " My Label " });
		expect(label.name).toBe("My Label");
		expect(label.id).toBeTruthy();
		expect(label.color).toBeTruthy();
		expect(data.updateProjectWith).toHaveBeenCalledTimes(1);
	});

	it("uses provided color when specified", async () => {
		const project = makeProject({ labels: [] });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const label = await handlers.createLabel({ projectId: "proj-1", name: "Bug", color: "#ff0000" });
		expect(label.color).toBe("#ff0000");
	});

	it("skips already-used colors when auto-picking", async () => {
		const project = makeProject({
			labels: [{ id: "l1", name: "L1", color: "#ef4444" }],
		});
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const label = await handlers.createLabel({ projectId: "proj-1", name: "L2" });
		expect(label.color).not.toBe("#ef4444");
	});
});

// ================================================================
// handlers.updateLabel
// ================================================================

describe("handlers.updateLabel", () => {
	beforeEach(() => vi.clearAllMocks());

	it("updates label name", async () => {
		const project = makeProject({
			labels: [{ id: "l1", name: "Old", color: "#ef4444" }],
		});
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.updateLabel({ projectId: "proj-1", labelId: "l1", name: " New " });
		expect(result.name).toBe("New");
		expect(result.color).toBe("#ef4444");
	});

	it("updates label color", async () => {
		const project = makeProject({
			labels: [{ id: "l1", name: "Bug", color: "#ef4444" }],
		});
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.updateLabel({ projectId: "proj-1", labelId: "l1", color: "#00ff00" });
		expect(result.color).toBe("#00ff00");
	});

	it("throws when label not found", async () => {
		const project = makeProject({ labels: [] });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => mutator(project) as any);

		await expect(
			handlers.updateLabel({ projectId: "proj-1", labelId: "nonexistent" }),
		).rejects.toThrow("Label not found");
	});
});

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

describe("handlers.setTaskLabels", () => {
	beforeEach(() => vi.clearAllMocks());

	it("sets label IDs on a task", async () => {
		const project = makeProject({ labels: [{ id: "l1", name: "one", color: "#ef4444" }, { id: "l2", name: "two", color: "#14b8a6" }] });
		const updated = makeTask({ labelIds: ["l1", "l2"] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ labelIds: [] }));
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		const result = await handlers.setTaskLabels({ taskId: "task-1", projectId: "proj-1", labelIds: ["l1", "l2"] });
		expect(result.labelIds).toEqual(["l1", "l2"]);
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { labelIds: ["l1", "l2"], userLabelIds: ["l1", "l2"] });
	});
});

describe("handlers.markTaskSharedItemsRead", () => {
	beforeEach(() => vi.clearAllMocks());

	it("marks only the requested images as read and leaves legacy items read", async () => {
		const project = makeProject();
		const task = makeTask({
			sharedImages: [
				{ id: "new", isUnread: true },
				{ id: "other", isUnread: true },
				{ id: "legacy" },
			] as Task["sharedImages"],
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.markTaskSharedItemsRead({
			taskId: "task-1",
			projectId: "proj-1",
			kind: "images",
			itemIds: ["new", "legacy"],
		});

		expect(result.sharedImages?.map((image) => image.isUnread)).toEqual([false, true, undefined]);
	});

	it("marks images and clips read from one viewer call, each in its own list", async () => {
		const project = makeProject();
		const task = makeTask({
			sharedImages: [{ id: "shot", isUnread: true }] as Task["sharedImages"],
			sharedVideos: [{ id: "clip", isUnread: true }, { id: "later", isUnread: true }] as Task["sharedVideos"],
			sharedAudio: [{ id: "track", isUnread: true }, { id: "unopened", isUnread: true }] as Task["sharedAudio"],
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.markTaskSharedItemsRead({ taskId: "task-1", projectId: "proj-1", kind: "images", itemIds: ["shot", "clip", "track"] });

		expect(result.sharedImages?.map((item) => [item.id, item.isUnread])).toEqual([["shot", false]]);
		expect(result.sharedVideos?.map((item) => [item.id, item.isUnread])).toEqual([["clip", false], ["later", true]]);
		expect(result.sharedAudio?.map((item) => [item.id, item.isUnread])).toEqual([["track", false], ["unopened", true]]);
	});

	it("does not invent a sharedVideos or sharedAudio field on a task that never had clips", async () => {
		const project = makeProject();
		const task = makeTask({ sharedImages: [{ id: "shot", isUnread: true }] as Task["sharedImages"] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		let written: Partial<Task> = {};
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			written = updates;
			return { task: { ...task, ...updates }, result };
		});
		await handlers.markTaskSharedItemsRead({ taskId: "task-1", projectId: "proj-1", kind: "images", itemIds: ["shot"] });
		expect("sharedVideos" in written).toBe(false);
		expect("sharedAudio" in written).toBe(false);
	});

	it("marks only the requested artifacts as read", async () => {
		const project = makeProject();
		const task = makeTask({
			sharedArtifacts: [
				{ id: "seen", isUnread: true },
				{ id: "later", isUnread: true },
			] as Task["sharedArtifacts"],
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.markTaskSharedItemsRead({
			taskId: "task-1",
			projectId: "proj-1",
			kind: "artifacts",
			itemIds: ["seen"],
		});

		expect(result.sharedArtifacts?.map((artifact) => artifact.isUnread)).toEqual([false, true]);
	});
});

// ================================================================
// handlers.addTaskNote / updateTaskNote / deleteTaskNote
// ================================================================

describe("handlers.addTaskNote", () => {
	beforeEach(() => vi.clearAllMocks());

	it("adds a note with default source 'user'", async () => {
		const project = makeProject();
		const task = makeTask({ notes: [] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.addTaskNote({ taskId: "task-1", projectId: "proj-1", content: "Hello" });
		expect(result.notes).toHaveLength(1);
		expect(result.notes?.[0].content).toBe("Hello");
		expect(result.notes?.[0].source).toBe("user");
	});

	it("adds a note with explicit source 'ai'", async () => {
		const project = makeProject();
		const task = makeTask({ notes: [] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.addTaskNote({ taskId: "task-1", projectId: "proj-1", content: "AI note", source: "ai" });
		expect(result.notes?.[0].source).toBe("ai");
	});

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

	it("drops the oldest note once the task is at the retention cap", async () => {
		const full = Array.from({ length: MAX_TASK_NOTES_KEPT }, (_, i) => ({
			id: `n${i}`, content: `Old ${i}`, source: "user" as const, createdAt: "", updatedAt: "",
		}));
		const project = makeProject();
		const task = makeTask({ notes: full });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.addTaskNote({ taskId: "task-1", projectId: "proj-1", content: "Newest" });
		expect(result.notes).toHaveLength(MAX_TASK_NOTES_KEPT);
		expect(result.notes?.map((n) => n.id)).not.toContain("n0");
		expect(result.notes?.[0].id).toBe("n1");
		expect(result.notes?.[MAX_TASK_NOTES_KEPT - 1].content).toBe("Newest");
	});
});

describe("handlers.updateTaskNote", () => {
	beforeEach(() => vi.clearAllMocks());

	it("updates the content of a specific note", async () => {
		const note = { id: "n1", content: "Old", source: "user" as const, createdAt: "2024-01-01", updatedAt: "2024-01-01" };
		const project = makeProject();
		const task = makeTask({ notes: [note] });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const { updates, result } = await mutator(task);
			return { task: { ...task, ...updates }, result };
		});

		const result = await handlers.updateTaskNote({ taskId: "task-1", projectId: "proj-1", noteId: "n1", content: "Updated" });
		expect(result.notes?.[0].content).toBe("Updated");
		expect(result.notes?.[0].id).toBe("n1");
	});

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

	it("also kills associated dev server session after killing task session", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		await handlers.killTmuxSession({ sessionName: "dev3-abc12345" });

		const calls = mockSpawn.mock.calls.map((c) => c[0]);
		expect(calls.some((a) => a.includes("kill-session") && a.includes("dev3-abc12345"))).toBe(true);
		expect(calls.some((a) => a.includes("kill-session") && a.includes("dev3-dev-abc12345"))).toBe(true);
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

	it("throws when tmux kill fails", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response("session not found"),
			exited: Promise.resolve(1),
		});

		await expect(
			handlers.killTmuxSession({ sessionName: "dev3-dead1234" }),
		).rejects.toThrow("Failed to kill session");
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

	it("throws when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ branchName: "dev3/t", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Task has no worktree");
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

	it("surfaces gh's own refusal when the PR is not mergeable", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 7, url: "", title: null, author: null }, isGitHub: true });
		vi.mocked(github.runGitHub).mockResolvedValue({
			ok: false, stdout: "", stderr: "Pull request #7 is not mergeable: the base branch policy prohibits the merge", code: 1,
		});

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1", expectRoute: "pull-request" }),
		).rejects.toThrow(/not mergeable/);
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

	it("refuses a PR click once the PR is gone", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1", expectRoute: "pull-request" }),
		).rejects.toThrow(/No open pull request/);
	});

	it("stays local when the project has no remote", async () => {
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
		vi.mocked(git.hasOriginRemote).mockResolvedValue(false);
		mockSpawn.mockReturnValue({ stdout: new Response("%42\n"), stderr: new Response(""), exited: Promise.resolve(0) });

		try {
			await handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" });

			const call = writeSpy.mock.calls.find(([p]) => String(p).endsWith("-git-merge.sh"));
			expect(String(call?.[1] ?? "")).not.toContain("'push'");
		} finally {
			writeSpy.mockRestore();
			intervalSpy.mockRestore();
			timeoutSpy.mockRestore();
		}
	});

	it("throws when task has no branch (both live and stored are null)", async () => {
		const project = makeProject();
		const task = makeTask({ branchName: null, worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue(null);

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Task has no branch");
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

	it("uses local branch ref for rebase check on task-specific base branches", async () => {
		const project = makeProject();
		const task = makeTask({ branchName: "dev3/t", worktreePath: "/tmp/wt", baseBranch: "feature/abc" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 1, behind: 2, baseUnreachable: false });

		await expect(
			handlers.mergeTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Branch is not rebased");

		expect(git.getBranchStatus).toHaveBeenCalledWith(task.worktreePath, "feature/abc");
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

describe("handlers.rebaseTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("throws when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.rebaseTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Task has no worktree");
	});
});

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

	it("throws when the task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.rebaseTaskViaAgent({ taskId: "task-1", projectId: project.id }),
		).rejects.toThrow("Task has no worktree");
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

	it("types the commit prompt into the pinned pane", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		const result = await handlers.commitTaskViaAgent({ taskId: "task-1", projectId: project.id });
		expect(result).toEqual({ delivery: { status: "delivered" } });
		expect(typedText(guardedSends()[0])).toContain("commit the current changes");
	});

	it("never asks the agent to push", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.commitTaskViaAgent({ taskId: "task-1", projectId: project.id });
		expect(typedText(guardedSends()[0])).toContain("Do not push");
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

		const result = await handlers.commitTaskViaAgent({ taskId: "task-1", projectId: project.id });
		expect(result.delivery.status).toBe("not-delivered");
		expect(guardedSends()).toHaveLength(0);
	});

	it("throws when the task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.commitTaskViaAgent({ taskId: "task-1", projectId: project.id }),
		).rejects.toThrow("Task has no worktree");
	});
});

// ================================================================
// handlers.pushTask
// ================================================================

describe("handlers.pushTask", () => {
	beforeEach(() => vi.clearAllMocks());

	it("throws when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.pushTask({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Task has no worktree");
	});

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

	it("pushes plainly when the branch has not diverged", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", branchName: "dev3/t", worktreePath: "/tmp/wt" });
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		const intervalSpy = vi.spyOn(globalThis, "setInterval").mockReturnValue(0 as any);
		const timeoutSpy = vi.spyOn(globalThis, "setTimeout").mockReturnValue(0 as any);

		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/t");
		vi.mocked(git.hasOriginRemote).mockResolvedValue(true);
		vi.mocked(git.getBehindOriginCount).mockResolvedValue(0);
		mockSpawn.mockReturnValue({ stdout: new Response("%42\n"), stderr: new Response(""), exited: Promise.resolve(0) });

		try {
			await handlers.pushTask({ taskId: "task-1", projectId: "proj-1" });

			const call = writeSpy.mock.calls.find(([p]) => String(p).endsWith("-git-push.sh"));
			const script = String(call?.[1] ?? "");
			expect(script).not.toContain("force");
			expect(script).toContain("'git' 'push' '-u' 'origin' 'HEAD'");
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

	it("kills the targeted pane by id when more than one pane exists", async () => {
		mockSpawn
			.mockReturnValueOnce({ stdout: "%1\n%2\n", stderr: new Response(""), exited: Promise.resolve(0) }) // count
			.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) }); // kill-pane

		const res = await tmuxKillPane({ taskId: "task-1", paneId: "%2" });

		expect(res).toEqual({ killed: true });
		const kill = killPaneCall();
		expect(kill).toBeDefined();
		expect(kill!).toContain("%2");
	});

	it("refuses to kill the last pane without force", async () => {
		mockSpawn.mockReturnValueOnce({ stdout: "%1\n", stderr: new Response(""), exited: Promise.resolve(0) }); // count → 1

		const res = await tmuxKillPane({ taskId: "task-1", paneId: "%1" });

		expect(res).toEqual({ killed: false });
		expect(killPaneCall()).toBeUndefined();
	});

	it("force-kills the last pane (bypasses the count guard)", async () => {
		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		const res = await tmuxKillPane({ taskId: "task-1", paneId: "%1", force: true });

		expect(res).toEqual({ killed: true });
		expect(killPaneCall()).toBeDefined();
		// No list-panes count call when forced.
		expect(mockSpawn.mock.calls.some((c) => (c[0] as string[]).includes("list-panes"))).toBe(false);
	});

	it("rejects a malformed pane id without spawning tmux", async () => {
		const res = await tmuxKillPane({ taskId: "task-1", paneId: "; rm -rf /" });

		expect(res).toEqual({ killed: false });
		expect(mockSpawn).not.toHaveBeenCalled();
	});
});

describe("handlers.runDevServer", () => {
	beforeEach(() => vi.clearAllMocks());

	it("throws when no dev script configured", async () => {
		const project = makeProject({ devScript: "" });
		const task = makeTask({ worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.runDevServer({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("No dev script configured");
	});

	it("throws when task has no worktree", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.runDevServer({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("Task has no worktree");
	});

	it("resolves devScript from worktree config", async () => {
		const project = makeProject({ devScript: "" });
		const task = makeTask({ worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		const repoConfig = await import("../repo-config");
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValueOnce({
			...project,
			devScript: "bun run dev",
		});

		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		// Should NOT throw — devScript comes from worktree config
		await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		expect(repoConfig.resolveProjectConfig).toHaveBeenCalledWith(project, "/tmp/wt");
	});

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

	it("passes DEV3_TASK_ID and DEV3_WORKTREE_ROOT via -e to both new-session and viewer split-window", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const taskId = "abcd1234-0000-0000-0000-000000000000";
		const task = makeTask({ worktreePath: "/tmp/wt", id: taskId });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });

		await handlers.runDevServer({ taskId, projectId: "proj-1" });

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		const newSessionCall = calls.find((a) => a.includes("new-session") && a.includes("-d"));
		expect(newSessionCall).toBeDefined();
		expect(newSessionCall!).toContain(`DEV3_TASK_ID=${taskId}`);
		expect(newSessionCall!).toContain(`DEV3_WORKTREE_ROOT=/tmp/wt`);

		const viewerSplitCall = calls.find((a) => a.includes("split-window") && a.some((s) => s.includes("attach-session")));
		expect(viewerSplitCall).toBeDefined();
		expect(viewerSplitCall!).toContain(`DEV3_TASK_ID=${taskId}`);
		expect(viewerSplitCall!).toContain(`DEV3_WORKTREE_ROOT=/tmp/wt`);
	});

	it("returns session and process details after start", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		const portPool = await import("../port-pool");
		vi.spyOn(portPool, "getPortAssignments").mockReturnValue([50001, 55930, 55937]);
		const portScanner = await import("../port-scanner");
		portScanner.clearProcessInfoCache();
		// Route by argv — the spawn sequence now includes async port/process
		// scans and is not stable enough for positional mockReturnValueOnce.
		let hasSessionCalls = 0;
		mockSpawn.mockImplementation((args: string[]) => {
			const proc = (stdout: string, code = 0) => ({ stdout, stderr: new Response(""), exited: Promise.resolve(code) });
			// First has-session (isDevServerRunning) → not running; later ones
			// (buildDevServerStatus after start) → running.
			if (args.includes("has-session")) return proc("", hasSessionCalls++ === 0 ? 1 : 0);
			if (args.includes("split-window")) return proc("%17\n");
			if (args.includes("list-panes") && args.includes("dev3-dev-abcd1234")) return proc("81231\n");
			if (args.includes("list-panes") && args.includes("dev3-abcd1234")) return proc("81230\n");
			if (args[0] === "lsof") return proc("p81231\ncbun\nn*:5173\n");
			if (args[0] === "ps") return proc("81231 1 0 0.0\n");
			return proc("");
		});

		const result = await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		expect(result.running).toBe(true);
		expect(result.servers).toHaveLength(1);
		expect(result.servers[0].name).toBe("dev");
		expect(result.servers[0].devSessionName).toBe("dev3-dev-abcd1234");
		expect(result.servers[0].viewerPaneId).toBe("%17");
		expect(result.servers[0].panePids).toEqual([81231]);
		expect(result.assignedPorts).toEqual([50001, 55930, 55937]);
		expect(result.ports).toEqual([{ port: 5173, pid: 81231, processName: "bun" }]);
	});

	it("reports assigned task ports separately from detected listeners", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		const portPool = await import("../port-pool");
		vi.spyOn(portPool, "getPortAssignments").mockReturnValue([50001, 55930, 55937]);
		mockSpawn
			.mockReturnValueOnce({ stdout: "", stderr: new Response(""), exited: Promise.resolve(1) }) // has-session -> not running
			.mockReturnValueOnce({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) }) // new-session
			.mockReturnValueOnce({ stdout: "%17\n", stderr: new Response(""), exited: Promise.resolve(0) }) // split-window
			.mockReturnValueOnce({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) }) // has-session in buildDevServerStatus
			.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(0) });
		mockSpawnSync.mockImplementation((args: string[]) => {
			if (args.includes("list-panes") && args.includes("dev3-dev-abcd1234")) {
				return { exitCode: 0, stdout: Buffer.from("81231\n"), stderr: Buffer.from("") };
			}
			if (args.includes("list-panes") && args.includes("dev3-abcd1234")) {
				return { exitCode: 0, stdout: Buffer.from("71230\n"), stderr: Buffer.from("") };
			}
			return { exitCode: 1, stdout: Buffer.from(""), stderr: Buffer.from("") };
		});
		const portScanner = await import("../port-scanner");
		vi.spyOn(portScanner, "getPortsForTask").mockReturnValue([
			{ port: 50001, pid: 81232, processName: "bun" },
			{ port: 55930, pid: 81232, processName: "bun" },
			{ port: 55937, pid: 81232, processName: "bun" },
			{ port: 56206, pid: 62042, processName: "bun" },
		]);

		const result = await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		expect(result.assignedPorts).toEqual([50001, 55930, 55937]);
		expect(result.ports).toEqual([
			{ port: 50001, pid: 81232, processName: "bun" },
			{ port: 55930, pid: 81232, processName: "bun" },
			{ port: 55937, pid: 81232, processName: "bun" },
			{ port: 56206, pid: 62042, processName: "bun" },
		]);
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

	it("kills viewer pane via list-panes fallback when map is empty (after app restart)", async () => {
		// Simulate app restart: map is empty, but the task session has a pane running attach-session
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// has-session → running; the TASK session's list-panes returns a pane
		// running attach-session for dev3-dev-abcd1234 (the viewer). The dev
		// session's own list-panes (tree-pid snapshot) returns nothing.
		// Routed by argv — positional sequencing breaks with async scans.
		const portScanner = await import("../port-scanner");
		portScanner.clearProcessInfoCache();
		mockSpawn.mockImplementation((args: string[]) => {
			const proc = (stdout: string, code = 0) => ({ stdout, stderr: new Response(""), exited: Promise.resolve(code) });
			if (args.includes("has-session")) return proc(""); // running
			if (args.includes("list-panes") && args.includes("dev3-abcd1234")) {
				return proc("%99\tTMUX= tmux attach-session -t dev3-dev-abcd1234\n");
			}
			return proc("");
		});

		await handlers.runDevServer({ taskId: task.id, projectId: "proj-1" });

		const calls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		const killPaneIdx = calls.findIndex((a) => a.includes("kill-pane") && a.includes("%99"));
		const killSessionIdx = calls.findIndex((a) => a.includes("kill-session") && a.includes("dev3-dev-abcd1234"));
		expect(killPaneIdx).toBeGreaterThanOrEqual(0);
		expect(killSessionIdx).toBeGreaterThanOrEqual(0);
		expect(killPaneIdx).toBeLessThan(killSessionIdx);
	});


	it("throws when tmux new-session fails", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		mockSpawn
			.mockReturnValueOnce({ stdout: new Response(""), stderr: new Response(""), exited: Promise.resolve(1) }) // has-session → not running
			.mockReturnValue({ stdout: new Response(""), stderr: new Response("port in use"), exited: Promise.resolve(1) });

		await expect(
			handlers.runDevServer({ taskId: task.id, projectId: "proj-1" }),
		).rejects.toThrow("tmux new-session failed");
	});
});

// ================================================================
// handlers.getDevServerStatus
// ================================================================

describe("handlers.getDevServerStatus", () => {
	beforeEach(() => vi.clearAllMocks());

	it("degrades gracefully when tmux fails to launch (no crash, carries diagnostic)", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// isDevServerRunning's tmux spawn throws synchronously (Bun.spawn ENOENT)
		// — e.g. macOS Full Disk Access lost mid-session. The client wraps the
		// raw throw into a typed TmuxSpawnError.
		mockSpawn.mockImplementationOnce(() => {
			throw new Error("ENOENT: posix_spawn '/opt/homebrew/bin/tmux'");
		});

		const status = await handlers.getDevServerStatus({ taskId: task.id, projectId: "proj-1" });

		expect(status.tmuxError).toBeDefined();
		expect(status.tmuxError).toContain("tmux failed to spawn");
		// Live state is unknown, not authoritatively "running", and tmux-derived
		// fields are empty rather than throwing.
		expect(status.running).toBe(false);
		expect(status.taskId).toBe(task.id);
		expect(status.servers[0].devSessionName).toBe("dev3-dev-abcd1234");
		expect(status.servers[0].panePids).toEqual([]);
		expect(status.ports).toEqual([]);
	});

	it("rethrows non-tmux errors (a data-layer failure is not masked)", async () => {
		vi.mocked(data.getProject).mockRejectedValue(new Error("db error"));

		await expect(
			handlers.getDevServerStatus({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("db error");
	});

	it("reports a clean stopped status (no tmuxError) when tmux launches fine", async () => {
		const project = makeProject({ devScript: "bun run dev" });
		const task = makeTask({ worktreePath: "/tmp/wt", id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		// has-session exits non-zero → not running; every other spawn is empty.
		mockSpawn.mockReturnValue({ stdout: "", stderr: new Response(""), exited: Promise.resolve(1) });

		const status = await handlers.getDevServerStatus({ taskId: task.id, projectId: "proj-1" });

		expect(status.tmuxError).toBeUndefined();
		expect(status.running).toBe(false);
	});
});

// ================================================================
// handlers.checkDevServer
// ================================================================

describe("handlers.checkDevServer", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns { running: true } when has-session exits 0", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		mockSpawn.mockReturnValue({ stdout: new Response(""), stderr: new Response(""), exited: Promise.resolve(0) });

		const result = await handlers.checkDevServer({ taskId: task.id, projectId: "proj-1" });
		expect(result).toEqual({ running: true });
		expect(mockSpawn).toHaveBeenCalledWith(
			expect.arrayContaining(["has-session", "-t", "dev3-dev-abcd1234"]),
			expect.any(Object),
		);
	});

	it("returns { running: false } when has-session exits non-zero", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-0000-0000-0000-000000000000" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		mockSpawn.mockReturnValue({ stdout: new Response(""), stderr: new Response(""), exited: Promise.resolve(1) });

		const result = await handlers.checkDevServer({ taskId: task.id, projectId: "proj-1" });
		expect(result).toEqual({ running: false });
	});

	it("returns { running: false } on exception", async () => {
		vi.mocked(data.getProject).mockRejectedValue(new Error("db error"));

		const result = await handlers.checkDevServer({ taskId: "task-1", projectId: "proj-1" });
		expect(result).toEqual({ running: false });
	});
});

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

	it("throws when kill-session fails", async () => {
		const project = makeProject();
		const task = makeTask();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		mockSpawn.mockReturnValue({ stdout: new Response(""), stderr: new Response("not found"), exited: Promise.resolve(1) });

		// kill-session exit code is ignored (best-effort), so it should not throw
		await expect(
			handlers.stopDevServer({ taskId: task.id, projectId: "proj-1" }),
		).resolves.toMatchObject({ running: false, taskId: task.id });
	});

	it("throws when data lookup fails", async () => {
		vi.mocked(data.getProject).mockRejectedValue(new Error("not found"));

		await expect(
			handlers.stopDevServer({ taskId: "task-1", projectId: "proj-1" }),
		).rejects.toThrow("not found");
	});
});

// ================================================================
// handlers.listTmuxSessions (dev server filtering)
// ================================================================

describe("handlers.listTmuxSessions", () => {
	beforeEach(() => vi.clearAllMocks());

	it("does not load projects or tasks when tmux server is unavailable", async () => {
		mockSpawn.mockReturnValue({
			stdout: "",
			stderr: new Response("failed to connect to server"),
			exited: Promise.resolve(1),
		});

		const result = await handlers.listTmuxSessions();

		expect(result).toEqual([]);
		expect(data.loadProjects).not.toHaveBeenCalled();
		expect(data.loadTasks).not.toHaveBeenCalled();
	});

	it("skips task loading when only project terminal sessions exist", async () => {
		const project = makeProject({ id: "a1c9fe4e-full-uuid", name: "dev-3.0" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		mockSpawn.mockReturnValue({
			stdout: "dev3-pt-a1c9fe4e\t1\t1700000001\t/tmp/project",
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		const result = await handlers.listTmuxSessions();

		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			name: "dev3-pt-a1c9fe4e",
			projectId: "a1c9fe4e-full-uuid",
			projectName: "dev-3.0",
			isProjectTerminal: true,
		});
		expect(data.loadProjects).toHaveBeenCalledOnce();
		expect(data.loadTasks).not.toHaveBeenCalled();
	});

	it("filters out dev3-dev-* sessions", async () => {
		vi.mocked(data.loadProjects).mockResolvedValue([]);
		// stdout must be a plain string — new Response(Response) does not propagate the body
		mockSpawn.mockReturnValue({
			stdout: "dev3-abc12345\t1\t1700000001\t/tmp/wt\ndev3-dev-abc12345\t1\t1700000002\t/tmp/wt\ndev3-xyz99999\t1\t1700000000\t/tmp/wt",
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		const result = await handlers.listTmuxSessions();
		const names = result.map((s) => s.name);
		expect(names).toContain("dev3-abc12345");
		expect(names).toContain("dev3-xyz99999");
		expect(names).not.toContain("dev3-dev-abc12345");
	});

	it("uses customTitle over auto-generated title when present", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "abc12345-full-uuid-here",
			title: "Auto-generated title from description",
			customTitle: "Short custom title",
		});
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		mockSpawn.mockReturnValue({
			stdout: "dev3-abc12345\t1\t1700000001\t/tmp/wt",
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		const result = await handlers.listTmuxSessions();
		expect(result).toHaveLength(1);
		expect(result[0].taskTitle).toBe("Short custom title");
	});

	it("falls back to auto-generated title when customTitle is not set", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "abc12345-full-uuid-here",
			title: "Auto-generated title",
			customTitle: null,
		});
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		mockSpawn.mockReturnValue({
			stdout: "dev3-abc12345\t1\t1700000001\t/tmp/wt",
			stderr: new Response(""),
			exited: Promise.resolve(0),
		});

		const result = await handlers.listTmuxSessions();
		expect(result).toHaveLength(1);
		expect(result[0].taskTitle).toBe("Auto-generated title");
	});
});

// ================================================================
// handlers.setResourceMonitorBoost
// ================================================================

describe("handlers.setResourceMonitorBoost", () => {
	afterEach(() => clearResourceMonitorBoost());

	it("turns the fast resource tick on and off", async () => {
		await handlers.setResourceMonitorBoost({ active: true });
		expect(isResourceMonitorBoosted()).toBe(true);

		await handlers.setResourceMonitorBoost({ active: false });
		expect(isResourceMonitorBoosted()).toBe(false);
	});
});

// ================================================================
// tmuxAction
// ================================================================

describe("tmuxAction", () => {
	beforeEach(() => vi.clearAllMocks());

	it("sends split-window -v for splitH action", async () => {
		mockSpawn.mockImplementation(() => ({
			stderr: new Response(""),
			stdout: new Response("%5\n").body,
			exited: Promise.resolve(0),
		}));

		await tmuxAction({ taskId: "abcd1234-full-id", action: "splitH" });
		// -c must carry a session_path fallback: tmux 3.7 on macOS sometimes
		// reports an empty pane_current_path (unreadable foreground cwd), and a
		// bare #{pane_current_path} then expands to "" — tmux falls back to the
		// split CLIENT's cwd, i.e. the app bundle dir, opening the pane there.
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "split-window", "-d", "-v", "-P", "-F", "#{pane_id}", "-t", "dev3-abcd1234", "-c", "#{?pane_current_path,#{pane_current_path},#{session_path}}"],
			expect.any(Object),
		);
		// A user split is a background split plus an explicit select of the new pane.
		expect(mockSpawn).toHaveBeenCalledWith(["tmux", "-L", "dev3", "select-pane", "-t", "%5"], expect.any(Object));
	});

	it("sends split-window -h for splitV action", async () => {
		mockSpawn.mockImplementation(() => ({
			stderr: new Response(""),
			stdout: new Response("%5\n").body,
			exited: Promise.resolve(0),
		}));

		await tmuxAction({ taskId: "abcd1234-full-id", action: "splitV" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "split-window", "-d", "-h", "-P", "-F", "#{pane_id}", "-t", "dev3-abcd1234", "-c", "#{?pane_current_path,#{pane_current_path},#{session_path}}"],
			expect.any(Object),
		);
		expect(mockSpawn).toHaveBeenCalledWith(["tmux", "-L", "dev3", "select-pane", "-t", "%5"], expect.any(Object));
	});

	it("sends even-vertical layout for layoutEvenH action", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response(""),
			stdout: new Response(""),
			exited: Promise.resolve(0),
		});

		await tmuxAction({ taskId: "abcd1234-full-id", action: "layoutEvenH" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "select-layout", "-t", "dev3-abcd1234", "even-vertical"],
			expect.any(Object),
		);
	});

	it("sends even-horizontal layout for layoutEvenV action", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response(""),
			stdout: new Response(""),
			exited: Promise.resolve(0),
		});

		await tmuxAction({ taskId: "abcd1234-full-id", action: "layoutEvenV" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "select-layout", "-t", "dev3-abcd1234", "even-horizontal"],
			expect.any(Object),
		);
	});

	it("sends resize-pane -Z for zoom action", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response(""),
			stdout: new Response(""),
			exited: Promise.resolve(0),
		});

		await tmuxAction({ taskId: "abcd1234-full-id", action: "zoom" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "resize-pane", "-Z", "-t", "dev3-abcd1234"],
			expect.any(Object),
		);
	});

	it("throws when tmux command fails", async () => {
		mockSpawn.mockReturnValue({
			stderr: new Response("no session"),
			stdout: new Response(""),
			exited: Promise.resolve(1),
		});

		await expect(
			tmuxAction({ taskId: "abcd1234-full-id", action: "zoom" }),
		).rejects.toThrow("tmux zoom failed");
	});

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

	it("killPane proceeds normally when more than one pane exists", async () => {
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("list-panes")) {
				return {
					stderr: new Response("").body,
					stdout: new Response("%1\n%2\n").body,
					exited: Promise.resolve(0),
				};
			}
			if (args.includes("display-message")) {
				return {
					stderr: new Response("").body,
					stdout: new Response("%2\n").body,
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

		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "kill-pane", "-t", "%2"],
			expect.any(Object),
		);
	});

	it("killPane with force=true kills even the last remaining pane and skips the pane-count check", async () => {
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("display-message")) {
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

		await tmuxAction({ taskId: "abcd1234-full-id", action: "killPane", force: true });

		const spawnCalls = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(spawnCalls.some((a) => a.includes("list-panes"))).toBe(false);
		expect(spawnCalls.some((a) => a.includes("kill-pane"))).toBe(true);
	});
});

// ================================================================
// tmuxPaneCount
// ================================================================

describe("tmuxPaneCount", () => {
	beforeEach(() => vi.clearAllMocks());

	it("returns the number of panes reported by list-panes", async () => {
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("list-panes")) {
				return {
					stderr: new Response("").body,
					stdout: new Response("%1\n%2\n%3\n").body,
					exited: Promise.resolve(0),
				};
			}
			return {
				stderr: new Response("").body,
				stdout: new Response("").body,
				exited: Promise.resolve(1),
			};
		});

		const result = await tmuxPaneCount({ taskId: "abcd1234-full-id" });
		expect(result).toEqual({ count: 3 });
	});

	it("returns 1 when only one pane exists", async () => {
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
				exited: Promise.resolve(1),
			};
		});

		const result = await tmuxPaneCount({ taskId: "abcd1234-full-id" });
		expect(result).toEqual({ count: 1 });
	});

	it("returns 0 when list-panes fails", async () => {
		mockSpawn.mockImplementation(() => ({
			stderr: new Response("session not found").body,
			stdout: new Response("").body,
			exited: Promise.resolve(1),
		}));

		const result = await tmuxPaneCount({ taskId: "abcd1234-full-id" });
		expect(result).toEqual({ count: 0 });
	});
});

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

	it("reports true when any pane of the task session is in copy-mode", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		routeListPanes("%0\t0\n%1\t1\n");
		await expect(handlers.tmuxPanesInMode({ taskId: "abcd1234-full-id" })).resolves.toEqual({ inMode: true });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "list-panes", "-s", "-t", "dev3-abcd1234", "-F", "#{pane_id}\t#{pane_in_mode}"],
			expect.any(Object),
		);
	});

	it("reports false when every pane is live, and touches nothing", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		routeListPanes("%0\t0\n");
		await expect(handlers.tmuxPanesInMode({ taskId: "abcd1234-full-id" })).resolves.toEqual({ inMode: false });
		expect(mockSpawn).not.toHaveBeenCalledWith(expect.arrayContaining(["send-keys"]), expect.any(Object));
	});

	it("also sees a dev-server pane in copy-mode — that is the window users scroll", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		routeListPanes("%0\t0\n", 0, { devSession: "%99\t1\n" });
		await expect(handlers.tmuxPanesInMode({ taskId: "abcd1234-full-id" })).resolves.toEqual({ inMode: true });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "list-panes", "-s", "-t", "dev3-dev-abcd1234", "-F", "#{pane_id}\t#{pane_in_mode}"],
			expect.any(Object),
		);
	});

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

	it("reports false for a task without a tmux session (native backend) — no pane is listed", async () => {
		routeListPanes("", 0, { ownMissing: true });
		await expect(handlers.tmuxPanesInMode({ taskId: "abcd1234-full-id" })).resolves.toEqual({ inMode: false });
		expect(mockSpawn).not.toHaveBeenCalledWith(expect.arrayContaining(["list-panes"]), expect.any(Object));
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

	it("also cleans the dev-server session (dev3-dev-<id>)", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		setupSpawnRouter({
			hasSession: 0, // dev-server IS running
			listTaskPanes: { exit: 0, out: "%10\t0\temacs\n" },
			listDevPanes: { exit: 0, out: "%99\t1\temacs\n" }, // dev-server pane in copy-mode
		});

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id" });

		expect(result).toEqual({ panesExited: 1, panesKept: 0 });
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "list-panes", "-s", "-t", "dev3-dev-abcd1234", "-F", "#{pane_id}\t#{pane_in_mode}\t#{mode-keys}"],
			expect.any(Object),
		);
		expect(mockSpawn).toHaveBeenCalledWith(
			["tmux", "-L", "dev3", "send-keys", "-t", "%99", "-X", "cancel"],
			expect.any(Object),
		);
	});

	it("no-op when neither task nor dev-server session exists", async () => {
		setupSpawnRouter({ hasSession: 1, ownMissing: true });

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id" });

		expect(result).toEqual({ panesExited: 0, panesKept: 0 });
		// Only the has-session check (for dev-server) was spawned; no list-panes
		expect(mockSpawn).not.toHaveBeenCalledWith(
			expect.arrayContaining(["list-panes"]),
			expect.any(Object),
		);
	});

	it("returns zero when no pane is in copy-mode", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		setupSpawnRouter({
			hasSession: 1,
			listTaskPanes: { exit: 0, out: "%0 0\n%1 0\n" },
		});

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id" });

		expect(result).toEqual({ panesExited: 0, panesKept: 0 });
		expect(mockSpawn).not.toHaveBeenCalledWith(
			expect.arrayContaining(["send-keys"]),
			expect.any(Object),
		);
	});

	it("returns zero when list-panes fails", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		setupSpawnRouter({
			hasSession: 1,
			listTaskPanes: { exit: 1, out: "" },
		});

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id" });

		expect(result).toEqual({ panesExited: 0, panesKept: 0 });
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

	it("still leaves copy-mode-vi for a click or paste", async () => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		setupSpawnRouter({
			hasSession: 1,
			listTaskPanes: { exit: 0, out: "%0\t1\tvi\n" },
		});

		const result = await handlers.exitCopyModeAllPanes({ taskId: "abcd1234-full-id" });

		expect(result).toEqual({ panesExited: 1, panesKept: 0 });
		expect(mockSpawn).toHaveBeenCalledWith(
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

	it("reuses existing session without creating a new one", async () => {
		const project = makeProject();
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.hasDeadSession).mockReturnValue(false);

		const attach = await handlers.getProjectPtyUrl({ projectId: project.id });

		expect(pty.createSession).not.toHaveBeenCalled();
		expect(attach.created).toBe(false);
	});

	it("reports an attach, not a start, when tmux still holds the shell the PTY map forgot", async () => {
		const project = makeProject({ path: "/tmp/proj" });
		(data.getProject as any).mockResolvedValue(project);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.hasDeadSession).mockReturnValue(false);
		vi.mocked(existsSync).mockReturnValue(true);
		routeProjectTerminalTmux({ hasSessionExits: [0] });

		const attach = await handlers.getProjectPtyUrl({ projectId: project.id });

		expect(pty.createSession).toHaveBeenCalled();
		expect(attach.created).toBe(false);
		expect(tmuxCallsFor("has-session")).toHaveLength(1);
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

	it("destroys the project terminal session", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [1] });
		await handlers.destroyProjectTerminal({ projectId: "proj-123" });
		expect(pty.destroySession).toHaveBeenCalledWith("project-proj-123");
	});

	it("resolves only after tmux stops listing the dev3-pt session", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [0, 0, 1] });
		await handlers.destroyProjectTerminal({ projectId: "abcdef12-3456" });
		const probes = tmuxCallsFor("has-session");
		expect(probes).toHaveLength(3);
		expect(probes[0]).toContain("=dev3-pt-abcdef12");
	});
});

describe("handlers.isProjectTerminalRunning", () => {
	beforeEach(() => vi.clearAllMocks());

	it("answers from one exact has-session probe, with no pane or process read", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [0] });
		expect(await handlers.isProjectTerminalRunning({ projectId: "abcdef12-3456" })).toBe(true);
		expect(tmuxCallsFor("has-session")[0]).toContain("=dev3-pt-abcdef12");
		expect(tmuxCallsFor("list-panes")).toHaveLength(0);
		expect(mockSpawn.mock.calls.some((call) => (call[0] as string[])[0] === "ps")).toBe(false);
	});

	it("is false when tmux has no session", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [1] });
		expect(await handlers.isProjectTerminalRunning({ projectId: "abcdef12-3456" })).toBe(false);
	});
});

describe("handlers.getProjectTerminalState", () => {
	beforeEach(() => vi.clearAllMocks());

	it("reports no session when tmux has none", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [1] });
		expect(await handlers.getProjectTerminalState({ projectId: "abcdef12-3456" })).toEqual({ running: false, busyCommands: [] });
		expect(tmuxCallsFor("list-panes")).toHaveLength(0);
	});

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

	it("reports an unknown pane state when ps returns nothing for a shell pane", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [0], listPanes: { exit: 0, out: "11\tzsh\n" }, ps: "" });
		expect(await handlers.getProjectTerminalState({ projectId: "abcdef12-3456" })).toEqual({ running: true, busyCommands: null });
	});

	it("reports an unknown pane state when list-panes fails", async () => {
		routeProjectTerminalTmux({ hasSessionExits: [0], listPanes: { exit: 1, out: "" } });
		expect(await handlers.getProjectTerminalState({ projectId: "abcdef12-3456" })).toEqual({ running: true, busyCommands: null });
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

describe("createAutomationTask self-completion", () => {
	beforeEach(() => vi.clearAllMocks());

	async function addTaskExtras(automation: { selfCompletion?: boolean }) {
		const { createAutomationTask } = await import("../rpc-handlers/task-lifecycle");
		const project = makeProject();
		const created = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(created);
		mockTaskWrites(created);
		await createAutomationTask(project, { id: "auto-1", name: "Nightly", prompt: "Run it", ...automation }, { agentId: null, configId: null });
		return vi.mocked(data.addTask).mock.calls[0][3];
	}

	it("stamps the opt-in onto the task of an opted-in automation", async () => {
		expect(await addTaskExtras({ selfCompletion: true })).toEqual(expect.objectContaining({ selfCompletion: true }));
	});

	it("leaves the task without the opt-in by default", async () => {
		expect(await addTaskExtras({})).not.toHaveProperty("selfCompletion");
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

	it("creates a NEW op every call — no singleton reuse of an existing one", async () => {
		const project = makeProject({ id: "ops1", kind: "virtual", path: "/tmp/test-dev3/ops/operations", builtin: true });
		const existing = makeTask({ id: "old", projectId: "ops1", status: "in-progress", scratch: true });
		const created = makeTask({ id: "fresh", projectId: "ops1", status: "todo", worktreePath: null, scratch: true });
		vi.mocked(data.ensureBuiltinOperationsBoard).mockResolvedValue(project);
		vi.mocked(data.loadTasks).mockResolvedValue([existing]);
		vi.mocked(data.addTask).mockResolvedValue(created);
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(created);

		const result = await handlers.openQuickShell({});

		expect(data.addTask).toHaveBeenCalled();
		expect(result.id).toBe("fresh");
	});
});

describe("addVirtualShellPane — the agent pane keeps focus", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("has-session")) return { exited: Promise.resolve(0) };
			if (args.includes("split-window")) return { stdout: "%9", stderr: "", exited: Promise.resolve(0) };
			return { stdout: "", stderr: "", exited: Promise.resolve(0) };
		});
	});

	it("splits in the background and only titles the shell pane, never selecting a pane", async () => {
		const task = makeTask({ id: "abcdef12-0000-0000-0000-000000000000", projectId: "ops1" });
		await addVirtualShellPane(task, "/tmp/work", "dev3", "/bin/zsh");

		const argvs = mockSpawn.mock.calls.map((c) => c[0] as string[]);
		expect(argvs.find((a) => a.includes("split-window"))).toContain("-d");
		// `select-pane -T` titles without moving focus; any select-pane without -T would move it.
		const selectCalls = argvs.filter((a) => a.includes("select-pane"));
		expect(selectCalls).toHaveLength(1);
		expect(selectCalls[0]).toEqual(expect.arrayContaining(["-t", "%9", "-T", "Shell"]));
	});
});

describe("addVirtualShellPane — the shell pane goes through the main-half layout", () => {
	it("splits off the agent and cuts main to the left half instead of a 40% split", async () => {
		const task = makeTask({ id: "abcdef12-0000-0000-0000-000000000000", projectId: "ops1" });
		const project = makeProject({ id: "ops1" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		const original = mockSpawn.getMockImplementation();
		let split = false;
		const row = (paneId: string, index: number, layout: string, stored = "") => ["@1", "1", index, paneId, index === 0 ? 1 : 0, 0, stored, "", layout].join("\t");
		const single = "0000,220x50,0,0,1";
		const pair = "0000,220x50,0,0{132x50,0,0,1,87x50,133,0,2}";
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("has-session")) return { exited: Promise.resolve(0) };
			if (args.includes("display-message")) return { stdout: new TextEncoder().encode("%1"), stderr: "", exited: Promise.resolve(0) };
			if (args.includes("split-window")) {
				split = true;
				return { stdout: new TextEncoder().encode("%2"), stderr: "", exited: Promise.resolve(0) };
			}
			if (args.includes("list-panes")) {
				const text = split ? [row("%1", 0, pair), row("%2", 1, pair)] : [row("%1", 0, single)];
				return { stdout: new TextEncoder().encode(text.join("\n")), stderr: "", exited: Promise.resolve(0) };
			}
			return { stdout: "", stderr: "", exited: Promise.resolve(0) };
		});

		try {
			await addVirtualShellPane(task, "/tmp/work", "dev3", "/bin/zsh");

			const argvs = mockSpawn.mock.calls.map((call) => call[0] as string[]);
			expect(argvs.find((argv) => argv.includes("split-window"))).not.toContain("-l");
			const expected = planMainHalfLayout({ width: 220, height: 50, paneIds: ["%1", "%2"] })!.layout;
			expect(argvs.some((argv) => argv.includes("select-layout") && argv.includes(expected))).toBe(true);
			expect(argvs.some((argv) => argv.includes("set-option") && argv.includes("@dev3_main_half_layout") && argv.includes(expected))).toBe(true);
		} finally {
			if (original) mockSpawn.mockImplementation(original);
			else mockSpawn.mockReset();
		}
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
			.rejects.toThrow("dev3 Agent stays this task's primary agent");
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

		it("splits locally, with no re-cut, when the user rearranged the window", async () => {
			const dragged = window200("150x50,0,0,1", "49x50,151,0[49x30,151,0,2,49x19,151,31,6]");
			arrangeSpawn(["%1", "%2"], [[rowText("%1", 0, dragged, mainHalf("%1", "%2", "%6")), rowText("%2", 1, dragged, mainHalf("%1", "%2", "%6")), rowText("%6", 2, dragged, mainHalf("%1", "%2", "%6"))]]);
			await spawn();

			expect(tmuxCalls("split-window")[0]).toEqual(expect.arrayContaining(["-t", "%2"]));
			expect(tmuxCalls("split-window")[0]).not.toContain("-f");
			expect(tmuxCalls("select-layout")).toHaveLength(0);
			expect(tmuxCalls("resize-pane")).toHaveLength(0);
		});

		it("splits the last pane of the right half and re-cuts every pane into even rows, a pane run included", async () => {
			const before = mainHalf("%1", "%2", "%6");
			const skewed = window200("100x50,0,0,1", "99x50,101,0[99x25,101,0,2,99x12,101,26,7,99x12,101,39,6]");
			arrangeSpawn(["%1", "%2"], [
				[rowText("%1", 0, before, before), rowText("%2", 1, before, before), rowText("%6", 2, before, before)],
				[rowText("%1", 0, skewed, before), rowText("%2", 1, skewed, before), rowText("%6", 2, skewed, before), rowText("%7", 3, skewed, before)],
			]);
			await spawn();

			expect(tmuxCalls("split-window")[0]).toEqual(expect.arrayContaining(["-v", "-t", "%6"]));
			expect(tmuxCalls("select-layout")).toHaveLength(1);
			expect(tmuxCalls("select-layout")[0].slice(-3)).toEqual(["-t", "@1", mainHalf("%1", "%2", "%6", "%7")]);
			expect(tmuxCalls("resize-pane")).toHaveLength(0);
		});
	});

	it("a spawn with no AWS profile pick runs on the task's own; an explicit None stays None", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", bedrockProfile: "og" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(data.updateTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });
		await handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: "claude-bedrock", configId: "c" });
		expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith("claude-bedrock", "c", expect.anything(), expect.objectContaining({ bedrockProfile: "og" }));
		await handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: "claude-bedrock", configId: "c", bedrockProfile: null });
		expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith("claude-bedrock", "c", expect.anything(), expect.objectContaining({ bedrockProfile: null }));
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

	it("uses resolveCommandForProject when agentId is null", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForProject as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: null, configId: null });

		expect(agents.resolveCommandForProject).toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("throws when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: null });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);

		await expect(
			handlers.spawnAgentInTask({ taskId: "task-1", projectId: "proj-1", agentId: null, configId: null }),
		).rejects.toThrow("Task has no worktree");
	});

	it("throws when tmux split-window fails", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response("no session"), stdout: new Response(""), exited: Promise.resolve(1) });

		await expect(
			handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: null }),
		).rejects.toThrow("Failed to spawn agent");
	});

	// Regression: the primary launch path re-patches ~/.codex/config.toml via
	// ensureCodexTrust before every codex launch (strips the legacy
	// [profiles.dev3-*] tables codex ≥0.134 rejects). Spawning an extra Codex
	// agent used to skip that step, so the pane crashed with
	// "--profile dev3-dark cannot be used while config.toml contains legacy profile".
	it("ensures Codex trust before spawning a Codex agent", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/codex-wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({
			command: "codex -p dev3-dark",
			extraEnv: {},
			config: { baseCommandOverride: "codex" },
		});
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-codex", configId: null });

		expect(agents.ensureCodexTrust).toHaveBeenCalledWith("/tmp/codex-wt");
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

	describe("ensureAgentTrust account id", () => {
		const TRUST_ARGS = ["/tmp/wt", "/tmp/proj"] as const;

		it("does not hand a non-Claude account id to the Claude trust lookup", async () => {
			await ensureAgentTrust(...TRUST_ARGS, "agy", "agy-account-1", false, "agy");
			expect(agents.ensureClaudeTrust).toHaveBeenCalledWith("/tmp/wt", "/tmp/proj", null, undefined);
		});

		it("keeps the account id for a Claude launch", async () => {
			vi.mocked(agents.isClaudeCommand).mockImplementation(((cmd: string) => cmd === "claude") as never);
			try {
				await ensureAgentTrust(...TRUST_ARGS, "claude", "claude-account-1", false, "claude");
				expect(agents.ensureClaudeTrust).toHaveBeenCalledWith("/tmp/wt", "/tmp/proj", "claude-account-1", undefined);
			} finally {
				vi.mocked(agents.isClaudeCommand).mockImplementation((() => false) as never);
			}
		});

		it("leaves an unset account id unset for any agent", async () => {
			await ensureAgentTrust(...TRUST_ARGS, "agy", undefined, false, "agy");
			expect(agents.ensureClaudeTrust).toHaveBeenCalledWith("/tmp/wt", "/tmp/proj", undefined, undefined);
		});
		it("names the launching task to the Claude folder checks of a Claude launch", async () => {
			vi.mocked(agents.isClaudeCommand).mockImplementation(((cmd: string) => cmd === "claude") as never);
			try {
				const project = makeProject({ id: "proj-1", name: "Shop" });
				const env = { FOO: "1" };
				const task = makeTask({ id: "task-1", seq: 7, title: "Fix login", projectId: "proj-1" });
				await ensureAgentTrust(...TRUST_ARGS, "claude", undefined, false, "claude", env, { project, task });
				const target = { taskId: "task-1", taskSeq: 7, taskTitle: "Fix login", projectId: "proj-1", projectName: "Shop" };
				expect(agents.ensureClaudeConfigDir).toHaveBeenCalledWith(env, "/tmp/wt", process.platform, target);
				expect(repoConfig.noticeRefusedProjectClaudeFolder).toHaveBeenCalledWith(project, env, target);
			} finally {
				vi.mocked(agents.isClaudeCommand).mockImplementation((() => false) as never);
			}
		});
	});

	// The tmux pane registry is what recovery reconciles against live tmux panes,
	// so the tmux path must keep appending to it (the native path must not).
	it("appends the new pane to sessionState on a tmux task", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: "%7\n", exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default" });

		const write = (data.updateTask as any).mock.calls.find((c: any[]) => c[2]?.sessionState);
		expect(write).toBeDefined();
		expect(write[2].sessionState.panes).toHaveLength(1);
		expect(write[2].sessionState.panes[0]).toMatchObject({ paneId: "%7", agentId: "builtin-claude", configId: "claude-default" });
		expect(write[2].sessionState.panes[0]).toHaveProperty("main", false);
	});

	it("puts the new pane first as the only main agent when it takes over", async () => {
		const project = makeProject();
		const main = { paneId: "%1", main: true, agentCmd: "claude", sessionId: "s1", agentId: "builtin-claude", configId: "claude-default" };
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: [main] } as never });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "codex", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: "%7\n", exited: Promise.resolve(0) });

		const result = await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-codex", configId: null, asMain: true });

		expect(result).toMatchObject({ main: true, closingSource: null });
		const write = (data.updateTask as any).mock.calls.find((c: any[]) => c[2]?.sessionState);
		expect(write[2].sessionState.panes.map((p: any) => [p.paneId, p.main])).toEqual([["%7", true], ["%1", false]]);
	});

	it("drops a chat's pending promotion when the new pane takes over", async () => {
		const project = makeProject();
		const main = { paneId: "%1", main: true, agentCmd: "claude", sessionId: "s1", agentId: "builtin-claude", configId: "claude-default" };
		const chat = { id: "c", configId: "x", accountId: "a", accountLabel: "A", promoteOnHandoff: { from: null } };
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: [main] } as never, harnessChats: [chat] } as never);
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "codex", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: "%7\n", exited: Promise.resolve(0) });

		await handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: "builtin-codex", configId: null, asMain: true });

		const write = (data.updateTask as any).mock.calls.find((c: any[]) => c[2]?.sessionState);
		expect(write[2].harnessChats).toEqual([{ id: "c", configId: "x", accountId: "a", accountLabel: "A" }]);
	});

	it("clears the chat's role from what is stored at write time, not from the row read at the start", async () => {
		const project = makeProject();
		const main = { paneId: "%1", main: true, agentCmd: "claude", sessionId: "s1", agentId: "builtin-claude", configId: "claude-default" };
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: [main] } as never });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "codex", extraEnv: {} });
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: "%7\n", exited: Promise.resolve(0) });
		const writes: any[] = [];
		// A chat took the role while the pane was opening.
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _taskId, mutator) => {
			const current = { ...task, primaryChatId: "c" };
			const { updates, result } = await mutator(current);
			writes.push(updates);
			return { task: { ...current, ...updates }, result };
		});

		await handlers.spawnAgentInTask({ taskId: task.id, projectId: "proj-1", agentId: "builtin-codex", configId: null, asMain: true });

		expect(writes.find((updates) => updates.sessionState)).toMatchObject({ primaryChatId: null });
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

	it("flags the lone agent a closed main pane left behind as main before the new one joins, and splits beside it", async () => {
		const project = makeProject();
		const lone = { paneId: "%4", main: false, agentCmd: "claude", sessionId: "s-lone", agentId: "builtin-claude", configId: "claude-default" };
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: [lone] } });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		vi.mocked(splitExtraAgentPane).mockResolvedValueOnce({ backend: "tmux", paneId: "%7" });
		try {
			await handlers.spawnAgentInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default" });
			expect(splitExtraAgentPane).toHaveBeenCalledWith(expect.objectContaining({ mainPaneId: "%4", extraPaneIds: [] }));
			const write = (data.updateTask as any).mock.calls.find((c: any[]) => c[2]?.sessionState);
			expect(write[2].sessionState.panes).toEqual([{ ...lone, main: true }, expect.objectContaining({ paneId: "%7", main: false })]);
		} finally {
			vi.mocked(splitExtraAgentPane).mockReset();
		}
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

	// "+ Agent" from the UI: the user asked for the pane, so focus moves to it on both backends.
	it("leaves the new agent pane focused when the UI asks for it", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();

		await spawn(true);

		expect(set.activePaneId()).toBe("pane-2");
		expect(mockNativePanes.focusNativeTaskPane).not.toHaveBeenCalled();
	});

	it("keeps the previous pane active when nothing asks for focus (CLI spawn)", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();

		await spawn();

		expect(set.paneIds()).toEqual(["pane-1", "pane-2"]);
		expect(set.activePaneId()).toBe("pane-1");
		expect(mockNativePanes.focusNativeTaskPane).not.toHaveBeenCalled();
	});

	// sessionState.panes is reconciled against live TMUX panes, so a native entry
	// there would be a phantom no pane can ever match.
	it("records the launched agent without writing a phantom tmux pane", async () => {
		arrangeNativeTask();
		arrangeNativePaneSet();

		await spawn();

		const writes = (data.updateTask as any).mock.calls;
		expect(writes).toHaveLength(1);
		expect(writes[0][2]).toEqual({ agentId: "builtin-claude", configId: "claude-default" });
		expect(writes[0][2].sessionState).toBeUndefined();
	});

	it("reports honestly when the native terminal is not running", async () => {
		arrangeNativeTask();
		mockNativePanes.nativeTaskPanesState.mockResolvedValue(null as any);

		await expect(spawn()).rejects.toThrow("the task terminal is not running");
		expect(mockNativePanes.splitNativeTaskPane).not.toHaveBeenCalled();
		expect(mockSpawn).not.toHaveBeenCalled();
		expect(data.updateTask).not.toHaveBeenCalled();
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

	it("launches a hunter in a shared-folder task with the shared-folder protocol", async () => {
		const project = makeProject({ path: "/tmp/wt", gitWorkflow: false });
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		makeSplitMock(["%10"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 1 }),
			1,
		);

		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.protocolMode)).toEqual(["shared-folder"]);
	});

	it("opens the first hunter last in the right half of a window dev3 laid out, not beside the agent", async () => {
		const project = makeProject({ path: "/tmp/wt", gitWorkflow: false });
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt", sessionState: { panes: [{ paneId: "%1", main: true }] } } as any);
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		const layout = planMainHalfLayout({ width: 200, height: 50, paneIds: ["%1", "%2", "%3"] })!.layout;
		const rows = ["%1", "%2", "%3"].map((paneId, index) => ["@1", "1", index, paneId, index === 0 ? 1 : 0, 0, layout, "", layout].join("\t"));
		const server = makeSplitMock(["%10"], { mainWindowRows: rows });

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 1 }),
			1,
		);

		expect(server.splitTargets()).toEqual(["%3"]);
	});

	it("uses the managed password for both OpenCode TUI variables in a hunter", async () => {
		const project = makeProject({ path: "/tmp/wt", gitWorkflow: false });
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({
			command: "opencode",
			extraEnv: { OPENCODE_PASSWORD: "inherited-primary-password" },
			agent: { id: "builtin-opencode", baseCommand: "opencode", opencodeProtocol: "v2" },
			config: { id: "v2" },
			agentFamily: "opencode",
			openCodeLaunch: { prompt: "investigate", additionalArgs: [] },
		});
		makeSplitMock(["%10"]);

		const opencode = await import("../opencode-server");
		const prepare = vi.spyOn(opencode, "prepareOpenCodeLaunch").mockResolvedValue({
			command: "opencode --server http://127.0.0.1 --session ses_hunter",
			sessionId: "ses_hunter",
			passwordEnv: { OPENCODE_PASSWORD: "managed-password", OPENCODE_SERVER_PASSWORD: "managed-password" },
		});
		const write = vi.spyOn(opencode, "writeOpenCodeLaunchScript").mockResolvedValue(undefined);
		const start = vi.spyOn(opencode, "startOpenCodePrompt").mockResolvedValue(undefined);

		try {
			await runLaunch(
				handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-opencode", configId: "v2", count: 1 }),
				1,
			);

			const script = write.mock.calls[0]?.[3] ?? "";
			expect(script).toContain("OPENCODE_PASSWORD='managed-password'");
			expect(script).toContain("OPENCODE_SERVER_PASSWORD='managed-password'");
			expect(script).not.toContain("inherited-primary-password");
			expect(start).toHaveBeenCalledWith("abcd1234-full-id", "ses_hunter", "investigate");
		} finally {
			prepare.mockRestore();
			write.mockRestore();
			start.mockRestore();
			(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		}
	});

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

	it("preserves the task assignment while attributing the hunter pane", async () => {
		const project = makeProject();
		let persistedTask = makeTask({
			id: "abcd1234-full-id",
			worktreePath: "/tmp/wt",
			agentId: "primary-agent",
			configId: "primary-config",
		});
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockImplementation(async () => persistedTask);
		(data.updateTask as any).mockImplementation(async (_project: Project, _taskId: string, patch: Partial<Task>) => {
			persistedTask = { ...persistedTask, ...patch };
			return persistedTask;
		});
		(agents.resolveCommandForAgent as any).mockResolvedValue({
			command: "claude",
			extraEnv: {},
			agent: { id: "hunter-agent", baseCommand: "claude" },
			config: { id: "hunter-config" },
		});
		makeSplitMock(["%10"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({
				taskId: persistedTask.id,
				projectId: project.id,
				agentId: "hunter-agent",
				configId: "hunter-config",
				count: 1,
			}),
			1,
		);

		expect(persistedTask).toMatchObject({
			agentId: "primary-agent",
			configId: "primary-config",
			sessionState: {
				panes: [
					expect.objectContaining({
						main: false,
						hunter: true,
						paneId: "%10",
						agentId: "hunter-agent",
						configId: "hunter-config",
					}),
				],
			},
		});
	});

	it("pastes the `$dev3-bug-hunter` prefix for Codex agents", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "codex", extraEnv: {}, agent: { baseCommand: "codex" } });
		const server = makeSplitMock(["%10", "%11"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-codex", configId: "codex-default", count: 2 }),
			2,
		);

		const pasteCalls = server.sends.filter((send) => send.text !== "");
		expect(pasteCalls).toHaveLength(2);
		for (const { text: prompt } of pasteCalls) {
			expect(prompt).toContain("$dev3-bug-hunter");
			expect(prompt).not.toContain("/dev3-bug-hunter");
		}
	});

	it("honors the project's configured compareRef in the hunter prompt", async () => {
		const project = makeProject({ defaultCompareRef: "upstream/release" });
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		const server = makeSplitMock(["%10"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 1 }),
			1,
		);

		const pasteCalls = server.sends.filter((send) => send.text !== "");
		expect(pasteCalls).toHaveLength(1);
		const prompt = pasteCalls[0].text;
		expect(prompt).toContain("git merge-base upstream/release HEAD");
		expect(prompt).not.toContain("origin/main");
	});

	it("falls back to the detected ref when the configured compareRef is missing", async () => {
		const project = makeProject({ defaultCompareRef: "origin/master" });
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		(git.refExists as any).mockImplementation(async (_path: string, ref: string) => ref !== "origin/master");
		const server = makeSplitMock(["%10"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 1 }),
			1,
		);

		const prompt = server.sends.filter((send) => send.text !== "")[0].text;
		expect(prompt).toContain("git merge-base origin/main HEAD");
		expect(prompt).not.toContain("origin/master");
		(git.refExists as any).mockResolvedValue(true);
	});

	it("uses local base branch when defaultCompareRefMode is 'local'", async () => {
		const project = makeProject({ defaultCompareRefMode: "local" });
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		const server = makeSplitMock(["%10"]);

		await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: "claude-default", count: 1 }),
			1,
		);

		const prompt = server.sends.filter((send) => send.text !== "")[0].text;
		expect(prompt).toContain("git merge-base main HEAD");
		expect(prompt).not.toContain("origin/main");
	});

	it("clamps count to 1..6", async () => {
		const project = makeProject();
		const task = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);
		(agents.resolveCommandForProject as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		makeSplitMock(["%1", "%2", "%3", "%4", "%5", "%6", "%7"]);

		const result = await runLaunch(
			handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: null, configId: null, count: 99 }),
			6,
		);

		expect(result.spawned).toBe(6);
		const splitCalls = mockSpawn.mock.calls.map((c) => c[0] as string[]).filter((args) => args.includes("split-window"));
		expect(splitCalls).toHaveLength(6);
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

	it("rolls the tmux launch back when a hunter pane is not on the server any more", async () => {
		arrangeTmuxHunterTask();
		const server = makeSplitMock(["%10", "%11"], { unlistedPanes: ["%10"] });

		await expect(launchTmuxHunters(2)).rejects.toThrow(/never reached %10 \(pane-absent\)/);

		// An absent pane is refused by the pin, so NOTHING was sent to it — that is
		// what tells this apart from the guard refusing a pane that does exist.
		expect(server.sendsTo("%10")).toHaveLength(0);
		expect(server.sendsTo("%11")).toHaveLength(2);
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

	// Measured live against a real tmux server: killing the pane answers pane-absent,
	// killing the whole SERVER answers backend-failure with "no server running". Two
	// different facts about the world, and the message must not merge them.
	it("says the server could not answer, rather than that the pane is gone", async () => {
		arrangeTmuxHunterTask();
		const server = makeSplitMock(["%10"], { listPanesFails: true });

		await expect(launchTmuxHunters(1)).rejects.toThrow(/never reached %10 \(backend-failure\)/);

		// Nothing was sent: the pin could not be taken, so no guarded send ever ran.
		expect(server.sendsTo("%10")).toHaveLength(0);
	});

	it("names the tmux panes the rollback could not close", async () => {
		arrangeTmuxHunterTask();
		const server = makeSplitMock(["%10", "%11"], { guardRefuses: ["%10", "%11"], killFails: true });

		await expect(launchTmuxHunters(2)).rejects.toThrow(
			/the rollback could not close %10, %11 — those panes are still open, close them by hand\./,
		);

		expect(server.killed()).toEqual([]);
	});

	it("retires a rolled-back tmux pane from sessionState", async () => {
		const project = makeProject();
		let persistedTask = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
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

		// kill-pane fires no pane-exited hook, so the entry this launch appended has to
		// be gone by hand — otherwise the next prompt can be aimed at a dead pane.
		expect(persistedTask.sessionState?.panes ?? []).toEqual([]);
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

	it("writes `main: false` on the hunter pane entry", async () => {
		const project = makeProject();
		let persistedTask = makeTask({ id: "abcd1234-full-id", worktreePath: "/tmp/wt" });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockImplementation(async () => persistedTask);
		(data.updateTask as any).mockImplementation(async (_project: Project, _taskId: string, patch: Partial<Task>) => {
			persistedTask = { ...persistedTask, ...patch };
			return persistedTask;
		});
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		makeSplitMock(["%10"]);

		await launchTmuxHunters(1);

		expect(persistedTask.sessionState?.panes).toEqual([expect.objectContaining({ paneId: "%10" })]);
		expect(persistedTask.sessionState?.panes?.[0]).toHaveProperty("main", false);
	});

	it("throws when task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ worktreePath: null });
		(data.getProject as any).mockResolvedValue(project);
		(data.getTask as any).mockResolvedValue(task);

		await expect(
			handlers.spawnBugHuntersInTask({ taskId: "task-1", projectId: "proj-1", agentId: null, configId: null, count: 3 }),
		).rejects.toThrow("no worktree");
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

	/** Pane heights in whole percent, so a third reads as 33 rather than 0.3333…. */
	function heightPercents(rects: Map<string, { height: number }>): Record<string, number> {
		const out: Record<string, number> = {};
		for (const [paneId, rect] of rects) out[paneId] = Math.round(rect.height * 100);
		return out;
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

	// A bare chain of SplitTree splits lands at 50/25/25, while tmux deliberately
	// produces equal thirds. The launch re-publishes the ratios of its own splits.
	it("leaves the hunter column in equal parts, like the tmux path, and does not move the agent's pane", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();

		await launchHunters(3);

		const rects = set.rects();
		expect(rects.get("pane-1")).toEqual({ x: 0, y: 0, width: 0.5, height: 1 });
		expect(heightPercents(rects)).toEqual({ "pane-1": 100, "pane-2": 33, "pane-3": 33, "pane-4": 33 });
		expect([...rects].filter(([id]) => id !== "pane-1").map(([id, r]) => [id, Math.round(r.y * 100), Math.round(r.x * 100)])).toEqual([
			["pane-2", 0, 50],
			["pane-3", 33, 50],
			["pane-4", 67, 50],
		]);
	});

	it("evens out a full column of six hunters too", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();

		const result = await launchHunters(6);

		expect(result).toEqual({ spawned: 6 });
		const rects = set.rects();
		expect(rects.get("pane-1")).toEqual({ x: 0, y: 0, width: 0.5, height: 1 });
		expect(heightPercents(rects)).toEqual({
			"pane-1": 100, "pane-2": 17, "pane-3": 17, "pane-4": 17, "pane-5": 17, "pane-6": 17, "pane-7": 17,
		});
	});

	it("delivers the hunter prompt through the native pane, not through send-keys", async () => {
		arrangeNativeTask();
		arrangeNativePaneSet();

		await launchHunters(2);

		expect(mockSendPromptToNativePane).toHaveBeenCalledTimes(2);
		const [, paneId, prompt] = mockSendPromptToNativePane.mock.calls[0] as any[];
		expect(paneId).toBe("pane-2");
		expect(prompt).toContain("/dev3-bug-hunter");
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	it("fails the launch when a prompt is reported undelivered", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet();
		mockSendPromptToNativePane
			.mockResolvedValueOnce({ status: "unconfirmed", reason: "unacknowledged" } as any)
			.mockResolvedValueOnce({ status: "not-delivered", reason: "owner-unknown" } as any);

		// Not "only 2 of 2 could be started" — the panes DID open, the prompt did not land.
		await expect(launchHunters(2)).rejects.toThrow(
			"All 2 hunter panes opened, but the hunt prompt never reached pane-3 (owner-unknown); launch rolled back.",
		);

		expect(set.paneIds()).toEqual(["pane-1"]);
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

	// "Rolled back" must never be printed over panes that are still on screen.
	it("names the panes it could not close when the rollback itself fails", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet({ failAtSplit: 3, closeAlwaysFails: true });

		await expect(launchHunters(4)).rejects.toThrow(
			/the rollback could not close pane-2, pane-3 — those panes are still open, close them by hand\./,
		);

		expect(set.paneIds()).toEqual(["pane-1", "pane-2", "pane-3"]);
		expect(set.activePaneId()).toBe("pane-1");
	});

	// The layout is a courtesy around the launch: the hunters are open and prompted
	// whether or not it could be applied.
	it("keeps the hunters when the layout cannot be read back", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet({ layoutUnreadable: true });

		await expect(launchHunters(3)).resolves.toEqual({ spawned: 3 });
		expect(set.paneIds()).toHaveLength(4);
	});

	it("keeps the hunters when the layout cannot be published", async () => {
		arrangeNativeTask();
		const set = arrangeNativePaneSet({ publishFails: true });

		await expect(launchHunters(3)).resolves.toEqual({ spawned: 3 });
		expect(set.paneIds()).toHaveLength(4);
	});

	it("in a window dev3 never cut, splits off the agent as before and evens only the hunters' own column", async () => {
		arrangeNativeTask();
		// A dev-server pane below the agent, at a ratio nobody ever set through dev3: the window is the user's.
		let seed = splitPane(createSplitTree(), "pane-1", "vertical");
		seed = setSplitRatio(seed, (seed.root as { id: string }).id, 0.7);
		seed = activatePane(seed, "pane-1");
		const set = arrangeNativePaneSet({ seed });

		await launchHunters(3);

		const rects = set.rects();
		expect(rects.get("pane-2")).toEqual({ x: 0, y: 0.7, width: 1, height: expect.closeTo(0.3, 10) });
		const hunters = ["pane-3", "pane-4", "pane-5"].map((id) => rects.get(id)!);
		for (const rect of hunters) {
			expect(rect.x).toBe(0.5);
			expect(rect.height).toBeCloseTo(0.7 / 3, 10);
		}
	});

	it("reports honestly when the native terminal is not running", async () => {
		arrangeNativeTask();
		mockNativePanes.nativeTaskPanesState.mockResolvedValue(null as any);

		await expect(launchHunters(3)).rejects.toThrow("the task terminal is not running");
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	it("writes no tmux pane entry into sessionState", async () => {
		arrangeNativeTask();
		arrangeNativePaneSet();

		await launchHunters(2);

		const sessionStateWrites = (data.updateTask as any).mock.calls.filter((c: any[]) => c[2]?.sessionState);
		expect(sessionStateWrites).toHaveLength(0);
	});

	it("leaves an attribution sidecar next to each hunter's launch script", async () => {
		arrangeNativeTask();
		arrangeNativePaneSet();

		await launchHunters(2);

		const { writeNativeAgentAttribution } = await import("../native-agent-attribution");
		const scripts = (mockNativePanes.splitNativeTaskPane.mock.calls as any[][]).map((call) => call[3].launch.argv.at(-1) as string);
		expect(scripts).toHaveLength(2);
		for (const scriptPath of scripts) {
			expect(scriptPath).toContain("bughunt-");
			expect(writeNativeAgentAttribution).toHaveBeenCalledWith(
				scriptPath,
				expect.objectContaining({ agentCmd: "claude" }),
				{ required: false },
			);
		}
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

	it("repairs the persisted pointer so the next resume is clean", async () => {
		seedStore([`${LIVE}.jsonl`]);
		arrangeTask(DEAD);

		await handlers.resumeTask({ taskId: "task-1" });

		expect(data.updateTask).toHaveBeenCalledWith(
			expect.anything(),
			"task-1",
			expect.objectContaining({
				sessionState: { panes: [expect.objectContaining({ sessionId: LIVE })] },
			}),
		);
	});

	it("keeps a stored session id that still has its transcript", async () => {
		seedStore([`${LIVE}.jsonl`, `${DEAD}.jsonl`]);
		arrangeTask(DEAD);

		await handlers.resumeTask({ taskId: "task-1" });

		expect(resumeOptions()).toMatchObject({ resume: true, sessionId: DEAD });
	});

	it("falls back to agent-latest when the store holds no transcript", async () => {
		seedStore([]);
		arrangeTask(DEAD);

		await handlers.resumeTask({ taskId: "task-1" });

		expect(resumeOptions()).toMatchObject({ resume: true });
		expect(resumeOptions().sessionId).toBeUndefined();
	});

	it("passes a stored id through untouched when the store is absent (unverifiable)", async () => {
		seedStore([], false);
		arrangeTask(DEAD);

		await handlers.resumeTask({ taskId: "task-1" });

		expect(resumeOptions()).toMatchObject({ resume: true, sessionId: DEAD });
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

	it("refuses a harness that cannot resume — it would start over — even when the latest is allowed", async () => {
		const task = arrange(["generic-1"], []);
		task.sessionState!.panes[0] = { ...task.sessionState!.panes[0], agentCmd: "/opt/tools/my-wrapper", agentFamily: null };
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);

		const refused = resumeTaskSession("task-1", { refuseLive: true, refuseFresh: true, requireSessionIds: false });
		await expect(refused).rejects.toMatchObject({ reason: "harness-cannot-resume", panes: [expect.objectContaining({ mode: "fresh", sessionId: null, storedSessionId: "generic-1" })] });
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("never restores a saved column-agent pane as a generic task agent", async () => {
		const task = arrange([LIVE], [`${LIVE}.jsonl`]);
		task.sessionState!.panes[0]!.columnAgent = true;
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);

		await expect(resumeTaskSession("task-1", { refuseLive: true, requireSessionIds: true }))
			.rejects.toMatchObject({ reason: "no-saved-session" });
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("judges the harness by the pane's agent record, the way the relaunch does", async () => {
		const task = arrange(["wrapped-1"], []);
		task.sessionState!.panes[0] = { ...task.sessionState!.panes[0], agentCmd: "/opt/tools/my-wrapper", agentFamily: null };
		vi.mocked(agents.getAllAgents).mockResolvedValueOnce([{ id: "builtin-claude", name: "Wrapped", baseCommand: "/opt/tools/my-wrapper", agentFamily: "claude", configurations: [] }] as any);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false);

		const outcome = await resumeTaskSession("task-1", { refuseLive: true, refuseFresh: true, requireSessionIds: false });
		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [expect.objectContaining({ mode: "unverified", sessionId: "wrapped-1" })] } });
	});

	it("still lets the button resume the harness's latest, as it always did", async () => {
		arrange([DEAD], []);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false);

		await expect(handlers.resumeTask({ taskId: "task-1" })).resolves.toContain("session=task-1");
		expect((agents.resolveCommandForAgent as any).mock.calls[0][3].sessionId).toBeUndefined();
	});

	it("reports which conversation each pane resumed and how it was chosen", async () => {
		arrange([DEAD], [`${LIVE}.jsonl`], { seq: 42 } as Partial<Task>);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false);

		const outcome = await resumeTaskSession("task-1", { refuseLive: true, requireSessionIds: true });
		expect(outcome).toMatchObject({
			kind: "resumed",
			result: {
				taskId: "task-1", seq: 42, backend: "tmux", woke: false,
				tmux: { session: "dev3-task-1" },
				panes: [{ index: 0, agentId: "builtin-claude", configId: "claude-default", storedSessionId: DEAD, sessionId: LIVE, mode: "substituted", status: "resumed" }],
			},
		});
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

	it("checks the task's own workspace before a restart, so an own worktree gets its .git link checked", async () => {
		const task = arrange([LIVE], [`${LIVE}.jsonl`], { ownWorktree: true });
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		(pty.hasSession as any).mockReturnValue(true);

		await handlers.resumeTask({ taskId: task.id, restart: true });

		expect(workspaceGuard.assertTaskWorkspacePresent).toHaveBeenNthCalledWith(1, expect.anything(), WORKTREE, expect.objectContaining({ ownWorktree: true }));
	});

	it.each(["alive", "unknown"] as const)("rechecks a watchdog restart inside the resume flight and refuses a %s agent", async (liveness) => {
		arrange([LIVE], [`${LIVE}.jsonl`]);
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		const probe = vi.spyOn(await import("../scheduled-message-author"), "taskMainAgentLiveness").mockResolvedValue(liveness);
		try {
			await expect(resumeTaskSession("task-1", { restart: "if-exited" })).resolves.toEqual({ kind: "already-running", backend: "tmux" });
			expect(probe).toHaveBeenCalledTimes(1);
			expect(pty.destroySession).not.toHaveBeenCalled();
			expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
		} finally { probe.mockRestore(); }
	});

	it("restarts an exited agent when the watchdog recheck confirms it", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`]);
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		const probe = vi.spyOn(await import("../scheduled-message-author"), "taskMainAgentLiveness").mockResolvedValue("exited");
		try {
			await expect(resumeTaskSession("task-1", { restart: "if-exited" })).resolves.toMatchObject({ kind: "resumed" });
			expect(pty.destroySession).toHaveBeenCalledTimes(1);
			expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1);
		} finally { probe.mockRestore(); }
	});

	it("honors an explicit restart that joined a watchdog probe which left the live agent alone", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`]);
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		const probe = vi.spyOn(await import("../scheduled-message-author"), "taskMainAgentLiveness").mockResolvedValue("alive");
		try {
			const [automatic, explicit] = await Promise.all([
				resumeTaskSession("task-1", { restart: "if-exited" }),
				handlers.resumeTask({ taskId: "task-1", restart: true }),
			]);
			expect(automatic.kind).toBe("already-running");
			expect(explicit).toContain("session=task-1");
			expect(pty.destroySession).toHaveBeenCalledTimes(1);
			expect(agents.resolveCommandForAgent).toHaveBeenCalledTimes(1);
		} finally { probe.mockRestore(); }
	});

	it.each([
		["missing", [DEAD], []],
		["substituted", [DEAD], [`${LIVE}.jsonl`]],
		["fresh extra", [LIVE, DEAD], [`${LIVE}.jsonl`]],
	] as const)("refuses a %s conversation before stopping the live terminal", async (_name, ids, files) => {
		arrange([...ids], [...files]);
		(pty.hasSession as any).mockReturnValue(true);
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("Nothing was stopped");
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it.each([{ status: "todo" }, { hibernated: true }, { preparing: true }, { shuttingDown: true }])("refuses restart when the task cannot run: %j", async (state) => {
		arrange([LIVE], [`${LIVE}.jsonl`], state as Partial<Task>);
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("task must be active");
		expect(pty.destroySession).not.toHaveBeenCalled();
	});

	it.each([["pane-1", "pane-2"], ["pane-2"]])("refuses unsaved native extra panes, including a lone auxiliary pane: %j", async (...paneIds) => {
		arrange([LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		mockNativePanes.nativeTaskPaneCommandsStrict.mockResolvedValueOnce({ kind: "read", panes: paneIds.map((paneId) => ({ paneId })) as any[], unreadable: [] });
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("extra panes");
		expect(pty.destroySessionAwaited).not.toHaveBeenCalled();
		expect(mockNativePanes.stopNativeTaskPanes).not.toHaveBeenCalled();
	});

	it("refuses an unreadable native pane set before teardown", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		mockNativePanes.nativeTaskPaneCommandsStrict.mockRejectedValueOnce(new Error("cannot read pane identity"));
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("cannot read pane identity");
		expect(mockNativePanes.stopNativeTaskPanes).not.toHaveBeenCalled();
	});

	it("restarts a single native pane on its saved conversation", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		mockNativePanes.nativeTaskPaneCommandsStrict.mockResolvedValueOnce({ kind: "read", panes: [{ paneId: "pane-1" }] as any[], unreadable: [] });
		mockNativePanes.nativeTaskPanesAlive.mockResolvedValueOnce(false);
		await handlers.resumeTask({ taskId: "task-1", restart: true });
		expect(mockNativePanes.stopNativeTaskPanes).toHaveBeenCalledWith("task-1");
		expect((agents.resolveCommandForAgent as any).mock.calls[0][3]).toMatchObject({ resume: true, sessionId: LIVE });
	});

	// Keep-alive revives an agent that already died the way a plain resume would; the strict user-restart guards do not apply.
	it.each([
		["agent-latest", [DEAD], [], (_t: Task) => {}],
		["substituted", [DEAD], [`${LIVE}.jsonl`], (_t: Task) => {}],
		["fresh-session", [LIVE, DEAD], [`${LIVE}.jsonl`], (_t: Task) => {}],
		["fresh", ["generic-1"], [], (t: Task) => { t.sessionState!.panes[0] = { ...t.sessionState!.panes[0], agentCmd: "/opt/tools/my-wrapper", agentFamily: null, agentId: null }; }],
	] as const)("revives an exited agent in %s mode through the watchdog restart", async (mode, ids, files, tweak) => {
		const task = arrange([...ids], [...files]);
		tweak(task);
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		const probe = vi.spyOn(await import("../scheduled-message-author"), "taskMainAgentLiveness").mockResolvedValue("exited");
		try {
			const outcome = await resumeTaskSession("task-1", { restart: "if-exited" });
			expect(outcome).toMatchObject({ kind: "resumed" });
			if (outcome.kind === "resumed") expect(outcome.result.panes.map((pane) => pane.mode)).toContain(mode);
			expect(pty.destroySession).toHaveBeenCalledTimes(1);
		} finally { probe.mockRestore(); }
	});

	it("revives the main agent of a native terminal with extra panes through the watchdog restart", async () => {
		arrange([LIVE, LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		vi.mocked(pty.hasSession).mockReturnValue(true);
		mockNativePanes.nativeTaskPanesAlive.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
		const probe = vi.spyOn(await import("../scheduled-message-author"), "taskMainAgentLiveness").mockResolvedValue("exited");
		try {
			await expect(resumeTaskSession("task-1", { restart: "if-exited" })).resolves.toMatchObject({ kind: "resumed" });
			expect(pty.destroySessionAwaited).toHaveBeenCalledTimes(1);
			expect(agents.resolveCommandForAgent).toHaveBeenCalled();
		} finally { probe.mockRestore(); }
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

	it("keeps the old pane identity when native teardown fails", async () => {
		const task = arrange([LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		const priorState = task.sessionState;
		mockNativePanes.stopNativeTaskPanes.mockRejectedValueOnce(new Error("still running"));
		await expect(handlers.resumeTask({ taskId: task.id, restart: true })).rejects.toThrow("still running");
		expect(data.updateTask).toHaveBeenLastCalledWith(expect.anything(), task.id, { sessionState: priorState });
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("does not launch into a native terminal that survived teardown", async () => {
		arrange([LIVE], [`${LIVE}.jsonl`], { terminalBackend: "native" });
		mockNativePanes.nativeTaskPanesAlive.mockResolvedValueOnce(true);
		await expect(handlers.resumeTask({ taskId: "task-1", restart: true })).rejects.toThrow("previous terminal has not stopped");
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});

	it("reports an extra pane launch failure and keeps its saved conversation", async () => {
		const task = arrange([LIVE, DEAD], [`${LIVE}.jsonl`, `${DEAD}.jsonl`]);
		vi.mocked(pty.hasSession).mockReturnValue(true);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
		vi.mocked(splitExtraAgentPane).mockRejectedValueOnce(new Error("split failed"));
		await expect(handlers.resumeTask({ taskId: task.id, restart: true })).rejects.toThrow("some agent panes could not be restored");
		expect(vi.mocked(data.updateTask).mock.calls.some((call) => call[2].sessionState?.panes[1]?.sessionId === DEAD)).toBe(true);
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

	it("resumes every pane of a shared-folder task with the shared-folder protocol", async () => {
		seedStore([NEWEST, MAIN]);
		(data.loadProjects as any).mockResolvedValue([makeProject({ gitWorkflow: false })]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), claudePane(NEWEST), claudePane("never-prompted")] },
		}));

		await handlers.resumeTask({ taskId: "task-1" });

		const modes = (agents.resolveCommandForAgent as any).mock.calls.map((call: any[]) => call[3]?.protocolMode);
		expect(modes).toEqual(["shared-folder", "shared-folder", "shared-folder"]);
	});

	it("reports a pane that started over as `fresh-session`, and resumes it for the CLI too", async () => {
		// `dev3 agent resume` refuses `agent-latest` because the harness would pick
		// somebody's conversation; this pane is handed one dev3 minted, so it is safe.
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
		seedStore([NEWEST, MAIN]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), claudePane(NEWEST), claudePane("never-prompted")] },
		}));

		const outcome = await resumeTaskSession("task-1", { requireSessionIds: true });

		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [
			expect.objectContaining({ index: 0, mode: "exact", sessionId: MAIN }),
			expect.objectContaining({ index: 1, mode: "exact", sessionId: NEWEST }),
			expect.objectContaining({ index: 2, mode: "fresh-session", storedSessionId: "never-prompted", status: "resumed" }),
		] } });
		const minted = (agents.resolveCommandForAgent as any).mock.calls[2][3].sessionId;
		expect((outcome as { result: { panes: { sessionId: string | null }[] } }).result.panes[2].sessionId).toBe(minted);
	});

	it("does not store the minted id for an agent that cannot take a pre-assigned one", async () => {
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
		seedStore([NEWEST]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane("never-prompted-main"), claudePane(NEWEST)] },
		}));
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(false);
		await resumeTaskSession("task-1", { requireSessionIds: true });
		const persisted = (data.updateTask as any).mock.calls.find((call: any[]) => call[2]?.sessionState)[2];
		expect(persisted.sessionState.panes[0].sessionId).toBeNull();
	});

	it("any new launch of the task cancels a reopen still waiting to add its extra agents", async () => {
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
		seedStore([NEWEST]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			sessionState: { panes: [claudePane(MAIN), claudePane(NEWEST)] },
		}));
		const token = beginSetupRestore("task-1");
		await resumeTaskSession("task-1", { requireSessionIds: true });
		expect(setupRestoreIsCurrent("task-1", token)).toBe(false);
	});

	it("tearing the task's terminal state down cancels a reopen still waiting to add its extra agents", () => {
		const token = beginSetupRestore("task-1");
		cleanupTaskTmuxState("task-1");
		expect(setupRestoreIsCurrent("task-1", token)).toBe(false);
	});

	it("starts a main pane with nothing of its own on a new conversation, without the brief", async () => {
		// Its `--continue` would open NEWEST, which pane 1 is resuming at the same time.
		const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
		seedStore([NEWEST]);
		(data.getTask as any).mockResolvedValue(makeTask({
			worktreePath: WORKTREE,
			description: "the original brief",
			// The third pane uses up the second split id beforeEach queued.
			sessionState: { panes: [claudePane("never-prompted-main"), claudePane(NEWEST), claudePane("never-prompted-extra")] },
		}));

		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(true);
		const outcome = await resumeTaskSession("task-1", { requireSessionIds: true });
		vi.mocked(agents.supportsPreAssignedSessionId).mockReturnValue(false);

		const [mainCall] = (agents.resolveCommandForAgent as any).mock.calls;
		expect(mainCall[3].resume).toBeUndefined();
		expect(mainCall[3].sessionId).toMatch(/^[0-9a-f-]{36}$/);
		expect(mainCall[3].sessionId).not.toBe(NEWEST);
		expect(mainCall[2].taskDescription).toBe("");
		expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [
			expect.objectContaining({ index: 0, mode: "fresh-session", sessionId: mainCall[3].sessionId }),
			expect.objectContaining({ index: 1, mode: "exact", sessionId: NEWEST }),
			expect.objectContaining({ index: 2, mode: "fresh-session" }),
		] } });
		const persisted = (data.updateTask as any).mock.calls.find((call: any[]) => call[2]?.sessionState)[2];
		expect(persisted.sessionState.panes[0].sessionId).toBe(mainCall[3].sessionId);
	});

	it("persists the id each extra pane actually resumed", async () => {
		seedStore([NEWEST, MAIN]);

		await handlers.resumeTask({ taskId: "task-1" });

		const fresh = (agents.resolveCommandForAgent as any).mock.calls[1][3].sessionId;
		const fresh2 = (agents.resolveCommandForAgent as any).mock.calls[2][3].sessionId;
		const last = (data.updateTask as any).mock.calls.filter((call: any[]) => call[2]?.sessionState).at(-1)[2];
		expect(last.sessionState.panes.slice(1).map((p: any) => [p.paneId, p.sessionId])).toEqual([["%2", fresh], ["%3", fresh2]]);
	});

	it("surfaces a main-pane launch error instead of starting the saved command", async () => {
		seedStore([MAIN]);
		(data.getTask as any).mockResolvedValue(makeTask({ worktreePath: WORKTREE, sessionState: { panes: [claudePane(MAIN)] } }));
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation()!;
		resolve.mockRejectedValue(new Error("Custom executable for agent \"Claude\" not found or not executable: /gone"));
		vi.mocked(pty.createSession).mockClear();
		try {
			await expect(handlers.resumeTask({ taskId: "task-1" })).rejects.toThrow("Custom executable for agent");
			expect(pty.createSession).not.toHaveBeenCalled();
		} finally {
			resolve.mockImplementation(original);
		}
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

describe("restartTask (start fresh) floors the Codex scan", () => {
	beforeEach(() => vi.clearAllMocks());

	it("writes codexScanFloorAt in the same update that clears the session state", async () => {
		const project = makeProject();
		const task = makeTask({ sessionState: { panes: [{ agentCmd: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId: null }] } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		const before = Date.now();
		await handlers.restartTask({ taskId: task.id });
		const clear = vi.mocked(data.updateTask).mock.calls.find((call) => call[2].sessionState === null)?.[2];
		expect(Date.parse(clear?.codexScanFloorAt ?? "")).toBeGreaterThanOrEqual(before);
		expect(clear?.lifecycleStartedAt).toBeUndefined();
	});
});

describe("restartTask (start fresh) replaces every agent of the task", () => {
	beforeEach(() => vi.clearAllMocks());

	it("forgets the waits and remembered lanes of the agy panes it replaces", async () => {
		const { addAgyPending, agyPendingSessionsOf } = await import("../agy-session-state");
		const { getApprovalResumeStatus, rememberResumeStatus } = await import("../approval-resume-status");
		const task = makeTask({ sessionState: { panes: [{ agentCmd: "agy", agentId: "builtin-agy", configId: "agy-auto-neon-high", sessionId: "conv-old", paneId: "%1" }] } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		addAgyPending(task.id, "conv-old", Date.now(), "%1");
		rememberResumeStatus(`${task.id}:conv-old`, "in-progress");

		await handlers.restartTask({ taskId: task.id });

		expect(agyPendingSessionsOf(task.id).size).toBe(0);
		expect(getApprovalResumeStatus(`${task.id}:conv-old`)).toBeUndefined();
	});
});

describe("restartTask clears the agent-exited mark", () => {
	beforeEach(() => vi.clearAllMocks());
	const FLAG = "2026-11-13T10:00:00.000Z";

	function arrangeRestart(task: Task): void {
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
	}

	it("clears the flag on the current row once the agent is relaunched", async () => {
		const task = makeTask({ agentExitedAt: FLAG, sessionState: { panes: [{ agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: null }] } });
		arrangeRestart(task);
		await handlers.restartTask({ taskId: task.id });
		expect(vi.mocked(data.updateTask).mock.calls.some((call) => "agentExitedAt" in call[2] && call[2].agentExitedAt === undefined)).toBe(true);
		expect((await data.getTask(makeProject(), task.id)).agentExitedAt).toBeUndefined();
	});

	it("writes nothing when the current row carries no flag", async () => {
		const task = makeTask({ sessionState: { panes: [{ agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: null }] } });
		arrangeRestart(task);
		await handlers.restartTask({ taskId: task.id });
		expect(vi.mocked(data.updateTask).mock.calls.some((call) => "agentExitedAt" in call[2])).toBe(false);
	});

	it("does not fail a successful relaunch when the clear fails", async () => {
		const task = makeTask({ agentExitedAt: FLAG, sessionState: { panes: [{ agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: null }] } });
		arrangeRestart(task);
		vi.mocked(data.updateTaskWith).mockImplementation(async (project, taskId, mutator) => {
			const { updates } = await mutator(await data.getTask(project, taskId));
			if ("agentExitedAt" in updates) throw new Error("disk full");
			return { task: await data.getTask(project, taskId), result: undefined as never };
		});
		await expect(handlers.restartTask({ taskId: task.id })).resolves.toEqual(expect.any(String));
	});
});

describe("restartTask with a pane that ran the global default", () => {
	beforeEach(() => vi.clearAllMocks());

	it("resolves the current default instead of pinning the one that ran", async () => {
		const project = makeProject();
		const task = makeTask({ sessionState: { panes: [{ agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: null, agentFromDefault: true }] } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);

		await handlers.restartTask({ taskId: task.id });

		expect(agents.resolveCommandForProject).toHaveBeenCalled();
		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
	});
});

describe("column agents and the AWS profile", () => {
	beforeEach(() => vi.clearAllMocks());

	it.each([
		["inherits the task's pick when the column sets none", undefined, "og"],
		["uses the column's own pick", "sandbox", "sandbox"],
		["keeps the column's explicit None", null, null],
	])("launchColumnAgent %s", async (_name, columnPick, expected) => {
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp", bedrockProfile: "og" });
		const project = makeProject();
		(agents.resolveCommandForAgent as any).mockResolvedValue({ command: "claude", extraEnv: {} });
		const config = { agentId: "claude-bedrock", configId: "c", prompt: "review", ...(columnPick !== undefined ? { bedrockProfile: columnPick } : {}) };
		await launchColumnAgent(project, task, config as never, { paneTitle: "AI Review" }).catch(() => undefined);
		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("claude-bedrock", "c", expect.anything(), expect.objectContaining({ bedrockProfile: expected }));
	});
});

it("launchColumnAgent names every agent's session, so a message to it can find how it was launched", async () => {
	vi.clearAllMocks();
	vi.mocked(agents.resolveCommandForAgent).mockResolvedValue({ command: "claude", extraEnv: {} } as never);
	const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp" });
	for (let i = 0; i < 2; i++) await launchColumnAgent(makeProject(), task, { agentId: "builtin-claude", configId: "c", prompt: "review" } as never, { paneTitle: "AI Review" }).catch(() => undefined);
	const ids = vi.mocked(agents.resolveCommandForAgent).mock.calls.map((call) => call[3]?.sessionId);
	expect(ids).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/), expect.stringMatching(/^[0-9a-f-]{36}$/)]);
	expect(new Set(ids).size).toBe(2);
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

	it("a profile removed from the agent keeps its name on the pane and tells the user", async () => {
		const project = makeProject();
		const panes = [{ agentCmd: "claude", agentFamily: "claude", agentId: "claude-bedrock", configId: "claude-default", sessionId: "00000000-0000-4000-8000-00000000b3d3", bedrockProfile: "kort" }];
		const task = makeTask({ bedrockProfile: "kort", sessionState: { panes: panes as any } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		const push = vi.fn();
		setPushMessage(push);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: {}, agentFamily: "claude", resolvedBedrockProfile: "kort", bedrockProfileMissing: "kort" } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			await resumeTaskSession(task.id, {});
			const writes = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]);
			expect(writes.some((u) => u.bedrockProfile === null)).toBe(false);
			expect(writes.filter((u) => u.sessionState).pop()!.sessionState!.panes[0].bedrockProfile).toBe("kort");
			expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({ taskId: task.id, messageKey: "kanban.launchAwsProfileMissing" }));
		} finally {
			resolve.mockImplementation(original!);
		}
	});

	it("an older pane with no profile falls back to the task's pick", async () => {
		const project = makeProject();
		const panes = [{ agentCmd: "claude", agentFamily: "claude", agentId: "claude-bedrock", configId: "claude-default", sessionId: "00000000-0000-4000-8000-00000000b3d2" }];
		const task = makeTask({ bedrockProfile: "kort", sessionState: { panes: panes as any } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: {}, agentFamily: "claude", resolvedBedrockProfile: "kort" } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			await resumeTaskSession(task.id, {});
			expect(resolve).toHaveBeenCalledWith("claude-bedrock", "claude-default", expect.anything(), expect.objectContaining({ bedrockProfile: "kort" }));
		} finally {
			resolve.mockImplementation(original!);
		}
	});
});

describe("resume keeps a pane on the project folder's own login", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(splitExtraAgentPane).mockResolvedValue({ backend: "tmux", paneId: "%6" });
	});
	afterEach(() => vi.mocked(splitExtraAgentPane).mockReset());

	it("passes the pane's mark to every resumed pane and keeps it on the panes", async () => {
		const project = makeProject();
		const pane = { agentCmd: "claude", agentFamily: "claude", agentId: "builtin-claude", configId: "claude-default", projectLogin: true };
		const panes = [{ ...pane, main: true, sessionId: "00000000-0000-4000-8000-00000000a201" }, { ...pane, sessionId: "00000000-0000-4000-8000-00000000a202" }];
		const task = makeTask({ sessionState: { panes: panes as any } });
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: {}, agentFamily: "claude", projectLoginKept: true } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			await resumeTaskSession(task.id, {});
			expect(resolve.mock.calls.length).toBe(2);
			for (const call of resolve.mock.calls) expect(call[3]).toMatchObject({ projectLogin: true });
			const last = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]).filter((u) => u.sessionState).pop()!;
			expect(last.sessionState!.panes.map((p) => p.projectLogin)).toEqual([true, true]);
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

	it("resume marks the stored account as such, tells the user when it was dropped, and records the account actually used", async () => {
		const { task } = arrange();
		const push = vi.fn();
		setPushMessage(push);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: {}, agentFamily: "claude", resolvedAccountId: null, staleAccountDropped: true } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			const outcome = await resumeTaskSession(task.id, {});
			expect(outcome).toMatchObject({ kind: "resumed", result: { panes: [expect.objectContaining({ index: 0, accountId: null })] } });
			expect(resolve).toHaveBeenCalledWith("builtin-claude", "claude-default", expect.anything(), expect.objectContaining({ accountId: "removed-account", accountFromStore: true }));
			expect(push).toHaveBeenCalledWith("cliToast", expect.objectContaining({ taskId: task.id, level: "info", messageKey: "kanban.launchAccountRemoved" }));
			const last = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]).filter((u) => u.sessionState).pop()!;
			expect(last.sessionState!.panes[0].accountId).toBeNull();
			// The task drops the removed id and follows the default again (null would pin the system login).
			const cleared = vi.mocked(data.updateTask).mock.calls.find((call) => "accountId" in call[2])?.[2];
			expect(cleared).toBeDefined();
			expect(cleared!.accountId).toBeUndefined();
			expect(vi.mocked(data.updateTask).mock.calls.some((call) => call[2].accountId === null)).toBe(false);
		} finally {
			resolve.mockImplementation(original!);
		}
	});

	it("resume records no account on a pane that kept the project's own Claude folder", async () => {
		const { project, task } = arrange();
		await data.updateTask(project, task.id, { sessionState: { panes: [claudePanes[0], { ...claudePanes[0], sessionId: null, paneId: "%5" }] as any } });
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: {}, agentFamily: "claude", resolvedAccountId: undefined, projectLoginKept: true } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			await resumeTaskSession(task.id, {});
			const last = vi.mocked(data.updateTask).mock.calls.map((call) => call[2]).filter((u) => u.sessionState).pop()!;
			expect(last.sessionState!.panes.map((pane) => pane.accountId)).toEqual([undefined, undefined]);
		} finally {
			resolve.mockImplementation(original!);
		}
	});

	it("resume shows one removed-account notice per task, however many panes carried that account", async () => {
		const { project, task } = arrange();
		await data.updateTask(project, task.id, { sessionState: { panes: [claudePanes[0], { ...claudePanes[0], sessionId: null, paneId: "%5" }, { ...claudePanes[0], sessionId: null, paneId: "%6" }] as any } });
		const push = vi.fn();
		setPushMessage(push);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockResolvedValue({ command: "claude", extraEnv: {}, agentFamily: "claude", resolvedAccountId: null, staleAccountDropped: true } as any);
		try {
			const { resumeTaskSession } = await import("../rpc-handlers/tmux-pty");
			await resumeTaskSession(task.id, {});
			expect(resolve.mock.calls.length).toBeGreaterThanOrEqual(3);
			expect(push.mock.calls.filter((call) => call[0] === "cliToast" && call[1]?.messageKey === "kanban.launchAccountRemoved")).toHaveLength(1);
		} finally {
			resolve.mockImplementation(original!);
		}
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

	it("keeps Codex resumable after restart and a later hibernation wake", async () => {
		const { project, task } = arrange();
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-b" : undefined);
		chose([0, sessionId, home]);
		try {
			vi.mocked(pty.hasSession).mockReturnValue(true);
			vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
			await handlers.resumeTask({ taskId: task.id, restart: true });
			expect((await data.getTask(project, task.id)).sessionState?.panes[0]).toMatchObject({ sessionId, accountId: "account-b" });
			await data.updateTask(project, task.id, { hibernated: true });
			vi.mocked(pty.hasSession).mockReturnValue(false);
			await handlers.resumeTask({ taskId: task.id });
			expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
			expect((await data.getTask(project, task.id)).sessionState?.panes[0]).toMatchObject({ sessionId, accountId: "account-b" });
		} finally { accountSpy.mockRestore(); }
	});

	it("keeps both panes' chosen ids and accounts across repeated resumes", async () => {
		const { task, project } = arrange();
		const secondId = "00000000-0000-4000-8000-0000c0de2705";
		await data.updateTask(project, task.id, { sessionState: { panes: [task.sessionState!.panes[0], { ...task.sessionState!.panes[0], sessionId: secondId, paneId: "%5" }] } });
		chose([0, sessionId, home], [1, secondId, "/tmp/account-c"]);
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-b" : "account-c");
		try {
			for (let attempt = 0; attempt < 2; attempt++) {
				vi.mocked(data.updateTask).mockClear();
				await handlers.resumeTask({ taskId: task.id });
				const initial = vi.mocked(data.updateTask).mock.calls.find((call) => call[2].sessionState)?.[2].sessionState;
				expect(initial?.panes[1].paneId).toBeNull();
				const saved = (await data.getTask(project, task.id)).sessionState!.panes;
				expect(saved).toHaveLength(2);
				expect(saved[0]).toMatchObject({ sessionId, accountId: "account-b" });
				expect(saved[1]).toMatchObject({ sessionId: secondId, accountId: "account-c", paneId: "%6" });
				expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith("builtin-codex", "codex-default", expect.anything(), expect.objectContaining({ sessionId: secondId, accountId: "account-c" }));
			}
		} finally { accountSpy.mockRestore(); }
	});

	it("resumes a newly chosen id on an extra pane, not the snapshot's null", async () => {
		const { task, project } = arrange();
		const chosen = "00000000-0000-4000-8000-0000c0de2706";
		await data.updateTask(project, task.id, { sessionState: { panes: [task.sessionState!.panes[0], { ...task.sessionState!.panes[0], sessionId: null, paneId: "%5" }] } });
		chose([0, sessionId, home], [1, chosen, home]);
		await handlers.resumeTask({ taskId: task.id });
		expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith("builtin-codex", "codex-default", expect.anything(), expect.objectContaining({ sessionId: chosen }));
		expect((await data.getTask(project, task.id)).sessionState!.panes[1]).toMatchObject({ sessionId: chosen });
	});

	it.each([
		"Cannot resume Codex: No Codex conversation of this task's worktree was found for this pane.",
		"Cannot resume Codex: Codex conversation x is the newest in this worktree, but another Codex pane of this task is still open.",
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
	const home = "/tmp/account-original";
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

	it("re-cuts the main window after an extra pane exited, with the surviving panes in the right half", async () => {
		const main = { ...stalePane, paneId: "%1", main: true };
		const extra = { ...stalePane, paneId: "%3", sessionId: "extra-session", main: false };
		const { task } = arrange([main, extra]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%1", "%3"]);
		const stored = planMainHalfLayout({ width: 200, height: 50, paneIds: ["%1", "%2", "%3"] })!.layout;
		const current = "0000,200x50,0,0{100x50,0,0,1,99x50,101,0,3}";
		const original = mockSpawn.getMockImplementation();
		mockSpawn.mockImplementation((args: string[]) => ({
			stderr: new Response(""),
			stdout: new TextEncoder().encode(args.includes("list-panes") ? ["@1\t1\t0\t%1\t1\t0\t" + stored + "\t\t" + current, "@1\t1\t1\t%3\t0\t0\t" + stored + "\t\t" + current].join("\n") : ""),
			exited: Promise.resolve(0),
		}));

		try {
			await handlePaneExited(task.id, "%2");

			const expected = planMainHalfLayout({ width: 200, height: 50, paneIds: ["%1", "%3"] })!.layout;
			expect(mockSpawn.mock.calls.map((call) => call[0] as string[]).some((argv) => argv.includes("set-option") && argv.includes("@dev3_main_half_layout") && argv.includes(expected))).toBe(true);
		} finally {
			if (original) mockSpawn.mockImplementation(original);
			else mockSpawn.mockReset();
		}
	});

	it("re-cuts the main window of a task whose pane was killed inside tmux, and skips a hibernated one", async () => {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-codex", configId: "codex-default", terminalBackend: "native", sessionState: { panes: [] } } as any);
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		mockNativePanes.nativeTaskPaneLayout.mockClear();
		await routePaneKilled(task.id);
		expect(mockNativePanes.nativeTaskPaneLayout).toHaveBeenCalledWith(task.id);

		mockNativePanes.nativeTaskPaneLayout.mockClear();
		const sleeping = makeTask({ id: "sleeper", hibernated: true, terminalBackend: "native", sessionState: { panes: [] } } as any);
		mockTaskWrites(sleeping);
		await routePaneKilled(sleeping.id);
		expect(mockNativePanes.nativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("re-cuts a native task's window too after a pane exit", async () => {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-codex", configId: "codex-default", terminalBackend: "native", sessionState: { panes: [] } } as any);
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		mockNativePanes.nativeTaskPaneLayout.mockClear();
		await handlePaneExited(task.id, "pane-2");
		expect(mockNativePanes.nativeTaskPaneLayout).toHaveBeenCalledWith(task.id);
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

	it("promotes no extra when the main pane exits with two agents left beside it", async () => {
		const main = { ...stalePane, paneId: "%1", main: true };
		const first = { ...stalePane, paneId: "%2", sessionId: "extra-1", main: false };
		const second = { ...stalePane, paneId: "%3", sessionId: "extra-2", main: false };
		const { project, task } = arrange([main, first, second]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%2", "%3"]);
		await handlePaneExited(task.id, "%1");
		const panes = (await data.getTask(project, task.id)).sessionState!.panes;
		expect(panes).toEqual([first, second]);
		expect(mainPaneEntry(panes)).toBeUndefined();
	});

	it("heals a task already left with one unflagged agent on the next pane exit, a shell's included", async () => {
		const lone = { ...stalePane, paneId: "%2", sessionId: "extra-session", main: false };
		const { project, task } = arrange([lone]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%2"]);
		await handlePaneExited(task.id, "%9");
		expect((await data.getTask(project, task.id)).sessionState!.panes).toEqual([{ ...lone, main: true }]);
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

	it("clears the exited pane's `dev3 agent exit` state and no other pane's", async () => {
		const { task } = arrange([stalePane]);
		lastTurn.set(`${task.id}:%5`, { event: "Stop", at: 1 });
		lastTurn.set(`${task.id}:%6`, { event: "Stop", at: 1 });
		await handlePaneExited(task.id, "%5");
		expect([...lastTurn.keys()]).toEqual([`${task.id}:%6`]);
		lastTurn.clear();
	});

	it("a hook from %6 moves the entry there, so %5's exit keeps it and a later wake resumes it under its own store", async () => {
		const { project, task } = arrange([stalePane]);
		const followed = placePaneSession([stalePane], "%6", sessionId, null);
		await data.updateTask(project, task.id, { sessionState: { panes: followed! }, hibernated: true });

		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([expect.objectContaining({ paneId: "%6", sessionId })]);

		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-original" : undefined);
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId, codexHome: home }]]));
		try {
			await handlers.resumeTask({ taskId: task.id });
			expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
			expect((await data.getTask(project, task.id)).sessionState?.panes[0]).toMatchObject({ sessionId, accountId: "account-original" });
		} finally { accountSpy.mockRestore(); }
	});

	it("an entry recreated after the list emptied is resumed the same way", async () => {
		const { project, task } = arrange([]);
		const main = { agentCmd: "codex", sessionId: null, agentId: "builtin-codex", configId: "codex-default", agentFamily: "codex" as const };
		await data.updateTask(project, task.id, { sessionState: { panes: placePaneSession([], "%6", sessionId, main)! } });
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId, codexHome: home }]]));
		await handlers.resumeTask({ taskId: task.id });
		expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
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

	it("still reconciles the pane's owner when the session is unknown", async () => {
		const { project } = arrange();
		await routePaneExited(null, "%7");
		expect((await data.getTask(project, "task-b")).sessionState?.panes).toEqual([mainB]);
	});

	it("reconciles a task once when the session task and the pane owner are the same", async () => {
		arrange();
		await routePaneExited("task-b", "%7");
		expect(pty.listPaneIds).toHaveBeenCalledTimes(1);
		expect(pty.listPaneIds).toHaveBeenCalledWith("task-b", expect.any(String));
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

		it("uses the default socket when the session is unknown", async () => {
			arrangeOwners(makeTask({ id: "session-task", sessionState: { panes: [mainA] } }));
			await routePaneExited(null, "%7");
			expect(reconciled()).toEqual(["active-same"]);
		});

		it("follows the session task's own socket", async () => {
			arrangeOwners(makeTask({ id: "session-task", tmuxSocket: "dev3-side", sessionState: { panes: [mainA] } }));
			await routePaneExited("session-task", "%7");
			expect(reconciled()).toEqual(["other-socket", "session-task"]);
		});
	});

	it("still reconciles the session's task when the owner lookup fails", async () => {
		arrange();
		vi.mocked(data.loadTasks).mockRejectedValue(new Error("disk"));
		await routePaneExited("task-b", "%7");
		expect(pty.listPaneIds).toHaveBeenCalledWith("task-b", expect.any(String));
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

	it("puts the surviving pane's agent back on the task when the extra pane dies", async () => {
		const { project, task } = arrange([main, extra], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
	});

	it("adopts a null-pane entry although a shell of an extra tab is also live", async () => {
		const unplaced = { ...main, paneId: null };
		const { project, task } = arrange([unplaced], "claude-opus", ["%1", "%9"]);
		vi.mocked(pty.listPaneWindows).mockResolvedValue([{ paneId: "%1", windowId: "@1" }, { paneId: "%9", windowId: "@4" }]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...unplaced, paneId: "%1" }]);
	});

	it("adopts the main pane in the initial window although the only recorded live pane is an agent in a tab", async () => {
		const unplaced = { ...main, paneId: null };
		const tabbed = { ...extra, paneId: "%12", window: "Agents" };
		const { project, task } = arrange([unplaced, tabbed], "claude-opus", ["%1", "%12", "%9"]);
		vi.mocked(pty.listPaneWindows).mockResolvedValue([{ paneId: "%1", windowId: "@1" }, { paneId: "%12", windowId: "@4" }, { paneId: "%9", windowId: "@6" }]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...unplaced, paneId: "%1" }, tabbed]);
	});

	it("does not adopt a null-pane entry when a second unmatched pane lives in the same window", async () => {
		const unplaced = { ...main, paneId: null };
		const { project, task } = arrange([unplaced], "claude-opus", ["%1", "%9"]);
		vi.mocked(pty.listPaneWindows).mockResolvedValue([{ paneId: "%1", windowId: "@1" }, { paneId: "%9", windowId: "@1" }]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([unplaced]);
	});

	it("does not adopt when the pane-to-window map is unknown and several panes are live", async () => {
		const unplaced = { ...main, paneId: null };
		const { project, task } = arrange([unplaced], "claude-opus", ["%1", "%9"]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([unplaced]);
	});

	it("adopts a null-pane entry when it is the only live pane", async () => {
		const unplaced = { ...main, paneId: null };
		const { project, task } = arrange([unplaced], "claude-opus", ["%1"]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...unplaced, paneId: "%1" }]);
	});

	it("keeps both entries when a shell pane exits in window 0 while an agent runs in another window", async () => {
		const tabbed = { ...extra, paneId: "%12", window: "Agents" };
		const { project, task } = arrange([main, tabbed], "claude-opus", ["%0", "%12"]);
		await handlePaneExited(task.id, "%5");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([main, tabbed]);
		expect(pty.listPaneIds).toHaveBeenCalledWith(task.id, expect.any(String));
	});

	it("does not list the pane-to-window map on an exit with no unplaced entry", async () => {
		const { task } = arrange([main, extra], "claude-opus", ["%0", "%1", "%9"]);
		await handlePaneExited(task.id, "%5");
		expect(pty.listPaneWindows).not.toHaveBeenCalled();
	});

	it("drops only the agent of the window that exited", async () => {
		const tabbed = { ...extra, paneId: "%12", window: "Agents" };
		const { project, task } = arrange([main, tabbed], "claude-opus", ["%0"]);
		await handlePaneExited(task.id, "%12");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([main]);
	});

	it("pushes the restored agent to the renderer", async () => {
		const push = vi.fn();
		setPushMessage(push);
		const { project, task } = arrange([main, extra], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(push).toHaveBeenCalledWith("taskUpdated", {
			projectId: project.id,
			task: expect.objectContaining({ id: task.id, agentId: "builtin-claude", configId: "claude-opus" }),
		});
	});

	it("does not push when the task agent is left alone", async () => {
		const push = vi.fn();
		setPushMessage(push);
		const { task } = arrange([extra, main], "claude-opus", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(push).not.toHaveBeenCalledWith("taskUpdated", expect.anything());
	});

	it("leaves the task agent alone when no pane survives", async () => {
		const { project, task } = arrange([extra], "claude-kimi", []);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...extra, paneId: null, parked: true }]);
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-kimi" });
	});

	it("does not rewrite the agent when the survivor already matches the task", async () => {
		const { task } = arrange([extra, main], "claude-opus", ["%0"]);
		await handlePaneExited(task.id, "%1");
		const updates = vi.mocked(data.updateTask).mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
	});

	it("keeps the task agent when a bug-hunter pane exits and the task's own pane is alive", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter" };
		const { task } = arrange([main, { ...hunter, paneId: "%1" }, { ...hunter, paneId: "%2" }], "claude-opus", ["%0", "%1"]);
		await handlePaneExited(task.id, "%2");
		const updates = vi.mocked(data.updateTask).mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
	});

	it("restores the main pane's agent, not a bug-hunter's, when an extra pane exits beside hunters", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter" };
		const panes = [main, { ...extra, paneId: "%1" }, { ...hunter, paneId: "%2" }, { ...hunter, paneId: "%3" }];
		const { project, task } = arrange(panes, "claude-kimi", ["%0", "%2", "%3"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
	});

	it("returns the task to no agent when the main pane has none", async () => {
		const bare = { ...main, agentId: null, configId: null } as any;
		const { project, task } = arrange([bare, extra], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: null, configId: null });
	});

	it("takes the main pane even when it has no agent and a later pane does", async () => {
		const bare = { ...main, agentId: null, configId: null } as any;
		const other = { ...main, main: undefined, paneId: "%2" };
		const { project, task } = arrange([bare, other, extra], "claude-kimi", ["%0", "%2"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: null, configId: null });
	});

	it("skips a parked entry when picking the main pane", async () => {
		const parked = { agentCmd: "claude", agentId: "p-agent", configId: "p-config", sessionId: "s-parked", paneId: null, parked: true };
		const { project, task } = arrange([parked, main, extra], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
	});

	it("does not hand the task to a bug-hunter when the main pane itself exits", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter", paneId: "%1" };
		const { task } = arrange([main, hunter], "claude-opus", ["%1"]);
		await handlePaneExited(task.id, "%0");
		const updates = vi.mocked(data.updateTask).mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
	});

	it("keeps the extra pane's agent when main exits and only extra and a hunter remain", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter", paneId: "%2" };
		const { task } = arrange([main, extra, hunter], "claude-kimi", ["%1", "%2"]);
		await handlePaneExited(task.id, "%0");
		const updates = vi.mocked(data.updateTask).mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
	});

	it("keeps the task agent through a second exit once main is gone (hunters only)", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter" };
		const { project, task } = arrange([main, { ...hunter, paneId: "%2" }, { ...hunter, paneId: "%3" }], "claude-opus", ["%2", "%3"]);
		await handlePaneExited(task.id, "%0");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%2"]);
		await handlePaneExited(task.id, "%3");
		const after = await data.getTask(project, task.id);
		expect(after.sessionState?.panes).toHaveLength(1);
		expect(after).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
	});

	it("leaves the task agent when the extra pane exits and only hunters remain", async () => {
		const hunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter", paneId: "%2" };
		const { project, task } = arrange([extra, hunter], "claude-kimi", ["%2"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-kimi" });
	});

	it("does not hand the task to a legacy hunter entry without any flag", async () => {
		const legacyHunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter", paneId: "%2" };
		const { task } = arrange([main, legacyHunter], "claude-opus", ["%2"]);
		await handlePaneExited(task.id, "%0");
		const updates = vi.mocked(data.updateTask).mock.calls[0][2];
		expect(updates).not.toHaveProperty("agentId");
		expect(updates).not.toHaveProperty("configId");
	});

	it("restores from a main pane adopted in the same call", async () => {
		const unassigned = { ...main, paneId: null };
		const { project, task } = arrange([unassigned, extra], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		const after = await data.getTask(project, task.id);
		expect(after.sessionState?.panes).toEqual([expect.objectContaining({ paneId: "%0" })]);
		expect(after).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
	});

	it("does not hand the task to a legacy hunter after main exits, an extra is spawned and then exits", async () => {
		const legacyHunter = { agentCmd: "codex", agentId: "builtin-codex", configId: "codex-x", sessionId: "s-hunter", paneId: "%2" };
		const { project, task } = arrange([main, legacyHunter], "claude-opus", ["%2"]);
		await handlePaneExited(task.id, "%0");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });

		// spawnAgentInTask: the new pane's agent becomes the task's agent.
		const panes = (await data.getTask(project, task.id)).sessionState!.panes;
		await data.updateTask(project, task.id, { agentId: "builtin-claude", configId: "claude-kimi", sessionState: { panes: [...panes, { ...extra, paneId: "%5" }] } });
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%2"]);
		await handlePaneExited(task.id, "%5");

		const after = await data.getTask(project, task.id);
		expect(after.sessionState?.panes).toEqual([legacyHunter]);
		expect(after).toMatchObject({ agentId: "builtin-claude", configId: "claude-kimi" });
	});

	it("leaves the task agent when the main entry predates the main flag", async () => {
		const legacyMain = { ...main, main: undefined };
		const { project, task } = arrange([legacyMain, extra], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-kimi" });
	});

	it("does not count a parked entry as a live match for the task agent", async () => {
		const parked = { ...extra, paneId: null, parked: true, sessionId: "s-parked" };
		const { project, task } = arrange([parked, main, { ...extra, paneId: "%1" }], "claude-kimi", ["%0"]);
		await handlePaneExited(task.id, "%1");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-opus" });
	});
});

describe("native handlePaneExited OpenCode lookup", () => {
	it("includes dead panes when resolving the exited pane's server owner", async () => {
		const project = makeProject();
		const task = makeTask({ terminalBackend: "native" } as any);
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);

		await handlePaneExited(task.id, "native-pane");

		expect(listNativeTaskAgents).toHaveBeenCalledWith(task, { includeDead: true });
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

	it("parks a null-id entry as well, because the id may be filled in later", async () => {
		const { project, task } = arrange([{ ...agentA, sessionId: null }]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, sessionId: null, paneId: null, parked: true }]);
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

	it("a parked extra waiting for a reopened task's agent pane is neither dropped nor adopted when the setup pane exits", async () => {
		const parkedExtra = { ...agentB, paneId: null, parked: true };
		const { project, task } = arrange([{ ...agentA, paneId: null }, parkedExtra]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%7"]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, paneId: "%7" }, parkedExtra]);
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

	it("drops the pane that just exited even when its id was stored after the live panes were listed", async () => {
		const { task } = arrange([agentA, { ...agentB, paneId: null, parked: true }]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0"]);
		const writes: Array<Partial<Task>> = [];
		vi.mocked(data.updateTaskWith).mockImplementation((async (_p: unknown, _id: string, mutator: (current: Task) => { updates: Partial<Task>; result: unknown }) => {
			const { updates, result } = mutator({ ...task, sessionState: { panes: [agentA, { ...agentB, paneId: "%9" }] } } as Task);
			writes.push(updates);
			return { task, result };
		}) as never);
		await handlePaneExited(task.id, "%9");
		expect(writes[0].sessionState?.panes).toEqual([agentA]);
	});

	it("drops a closed agent while another lives, parks the survivor when it exits later, and Resume continues that one", async () => {
		const { project, task } = arrange([agentA, agentB]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%1"]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([agentB]);

		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentB, paneId: null, parked: true }]);

		await handlers.resumeTask({ taskId: task.id });
		const resolveCalls = vi.mocked(agents.resolveCommandForAgent).mock.calls;
		expect(resolveCalls[resolveCalls.length - 1][3]).toMatchObject({ resume: true, sessionId: idB });
	});

	it("a hunter that is the last pane to exit is dropped, not parked", async () => {
		const hunter = { ...agentB, hunter: true };
		const { project, task } = arrange([agentA, hunter]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, paneId: null, parked: true }]);
	});

	it("main exits while a hunter lives, then the hunter exits: main ends parked, the hunter is dropped", async () => {
		const hunter = { ...agentB, hunter: true };
		const { project, task } = arrange([agentA, hunter]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%1"]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, paneId: null, parked: true }, hunter]);

		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%1");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, paneId: null, parked: true }]);
	});

	it("a plain shell keeps the tmux session alive: the main entry's dead pane is parked, not adopted onto the shell", async () => {
		const { project, task } = arrange([agentA]);
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%7"]);
		await handlePaneExited(task.id, "%0");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([{ ...agentA, paneId: null, parked: true }]);
	});

	it("does not hand the task agent to a parked copy", async () => {
		const { project, task } = arrange([{ ...agentA, configId: "claude-opus" }], { configId: "claude-kimi" });
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%0");
		expect(await data.getTask(project, task.id)).toMatchObject({ agentId: "builtin-claude", configId: "claude-kimi" });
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

	it("opening the terminal after the pane exit reports the parked pane as recoverable instead of launching fresh", async () => {
		const { project, task } = arrange([agentA]);
		vi.mocked(pty.listPaneIds).mockResolvedValue([]);
		await handlePaneExited(task.id, "%0");
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		const result = await handlers.getPtyUrl({ taskId: task.id });
		expect(result).toEqual({ recoverable: true, sessionState: { panes: [{ ...agentA, paneId: null, parked: true }] } });
		expect((await data.getTask(project, task.id)).sessionState?.panes[0]).toMatchObject({ sessionId: idA, parked: true });
		expect(pty.createSession).not.toHaveBeenCalled();
	});
});

// PR #2049 review: the saved panes kept the dead session's paneIds, so closing one
// split in the woken shell dropped every saved conversation (before 2, after 0).
describe("wakeTaskShell parks the saved panes", () => {
	useAutoClock();
	beforeEach(() => vi.clearAllMocks());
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
		await handlers.wakeTaskShell({ taskId: task.id });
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

		await handlers.resumeTask({ taskId: task.id });
		const resumed = (await data.getTask(project, task.id)).sessionState?.panes ?? [];
		expect(resumed).toHaveLength(2);
		expect(resumed.filter((pane) => pane.parked)).toEqual([]);
	});

	it("an unparked entry beside parked ones is reconciled on its own and parked when it was the last agent", async () => {
		const { project, task } = arrange();
		await handlers.wakeTaskShell({ taskId: task.id });
		const spawned = { agentCmd: "claude", agentId: "builtin-claude", configId: "claude-default", sessionId: "s-new", paneId: "%3" };
		const parked = (await data.getTask(project, task.id)).sessionState!.panes;
		await data.updateTask(project, task.id, { sessionState: { panes: [...parked, spawned] } });
		vi.mocked(pty.listPaneIds).mockResolvedValue(["%0"]);
		await handlePaneExited(task.id, "%3");
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([...parked, { ...spawned, paneId: null, parked: true }]);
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
	// The terminal died with the reboot; only the restore probe sees it gone.
	const openTerminal = (taskId: string) => {
		vi.mocked(pty.tmuxSessionExists).mockResolvedValueOnce(false);
		return handlers.getPtyUrl({ taskId });
	};

	it("offers Resume on the wake screen without writing anything", async () => {
		const { project, task } = arrange();
		const result = await openTerminal(task.id);
		expect(result).toMatchObject({ recoverable: true, hibernated: true, sessionState: { panes: [expect.objectContaining({ sessionId, agentId: "builtin-codex" })] } });
		expect(chooseTaskCodexConversations).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ worktreePath: "/tmp/wt-lost" }), [expect.objectContaining({ sessionId: null, main: true })], "explicit-resume", { persist: false });
		expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([]);
	});

	it("resumes that conversation under the store that holds it, not the default account, and records the pair", async () => {
		const { project, task } = arrange();
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-original" : undefined);
		try {
			await handlers.resumeTask({ taskId: task.id });
			expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
			expect((await data.getTask(project, task.id)).sessionState?.panes).toEqual([expect.objectContaining({ sessionId, accountId: "account-original" })]);
		} finally { accountSpy.mockRestore(); }
	});

	it("offers recovery instead of a fresh launch for a non-hibernated task after its terminal died", async () => {
		const { task } = arrange({ hibernated: false, status: "in-progress" });
		const result = await openTerminal(task.id);
		expect(result).toMatchObject({ recoverable: true, sessionState: { panes: [expect.objectContaining({ sessionId })] } });
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("keeps the old behaviour when no conversation of this worktree exists", async () => {
		const { task } = arrange();
		vi.mocked(chooseTaskCodexConversations).mockRejectedValue(new Error("Cannot resume Codex: No Codex conversation of this task's worktree was found for this pane."));
		expect(await openTerminal(task.id)).toEqual({ recoverable: true, hibernated: true, sessionState: { panes: [] } });
		await expect(handlers.resumeTask({ taskId: task.id })).rejects.toThrow("no stored pane sessions");
	});

	it("never looks up a conversation for a task whose agent is not Codex", async () => {
		const { task } = arrange({ agentId: "builtin-claude" });
		override(agents.getAllAgents, async () => [{ id: "builtin-claude", baseCommand: "claude", configurations: [] } as any]);
		await expect(handlers.resumeTask({ taskId: task.id })).rejects.toThrow("no stored pane sessions");
		expect(chooseTaskCodexConversations).not.toHaveBeenCalled();
	});

	it("offers Resume for an unclear choice, and the resume then says why instead of guessing", async () => {
		const { task } = arrange();
		const why = "Cannot resume Codex: Codex conversation x is the newest in this worktree, but matching conversations exist under more than one account.";
		vi.mocked(chooseTaskCodexConversations).mockRejectedValue(new Error(why));
		expect(await openTerminal(task.id)).toMatchObject({ recoverable: true, sessionState: { panes: [expect.objectContaining({ sessionId: null })] } });
		await expect(handlers.resumeTask({ taskId: task.id })).rejects.toThrow(why);
		expect(pty.createSession).not.toHaveBeenCalled();
	});

	it("leaves a task that still has pane records to its recorded ids", async () => {
		const recorded = "00000000-0000-4000-8000-0000c0de2704";
		const { task } = arrange({ sessionState: { panes: [{ agentCmd: "codex", agentFamily: "codex", agentId: "builtin-codex", configId: "codex-default", sessionId: recorded }] } });
		vi.mocked(chooseTaskCodexConversations).mockResolvedValue(new Map([[0, { sessionId: recorded, codexHome: home }]]));
		await handlers.resumeTask({ taskId: task.id });
		expect(chooseTaskCodexConversations).toHaveBeenCalledTimes(1);
		expect(chooseTaskCodexConversations).toHaveBeenCalledWith(expect.anything(), expect.anything(), [expect.objectContaining({ sessionId: recorded })], "explicit-resume", expect.objectContaining({ persist: false }));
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

	it("snapshots the effective managed Codex home before the default changes", async () => {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-codex", configId: "codex-default" });
		const home = "/tmp/test-managed-codex/account-b";
		const accountSpy = vi.spyOn(agentAccounts, "codexAccountIdForHome").mockImplementation((value) => value === home ? "account-b" : undefined);
		const resolve = vi.mocked(agents.resolveCommandForAgent);
		const original = resolve.getMockImplementation();
		resolve.mockImplementation(async (_agentId, _configId, _ctx, options) => ({
			command: "codex",
			extraEnv: { CODEX_HOME: options?.accountId === "account-b" ? home : "/tmp/test-managed-codex/account-a" },
			agentFamily: "codex",
		}) as any);
		resolve.mockResolvedValueOnce({ command: "codex", extraEnv: { CODEX_HOME: home }, agentFamily: "codex" } as any);
		mockTaskWrites(task);
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(pty.hasSession).mockReturnValue(false);
		try {
			await launchTaskPty(project, task, task.worktreePath!, task.agentId, task.configId);
			const saved = await data.getTask(project, task.id);
			expect(saved.sessionState?.panes[0].accountId).toBe("account-b");
			const sessionId = "00000000-0000-4000-8000-0000c0de2704";
			await data.updateTask(project, task.id, { sessionState: { panes: [{ ...saved.sessionState!.panes[0], sessionId }] } });
			await handlers.resumeTask({ taskId: task.id });
			expect(resolve).toHaveBeenLastCalledWith("builtin-codex", "codex-default", expect.anything(), expect.objectContaining({ accountId: "account-b", sessionId, resume: true }));
			expect(pty.createSession).toHaveBeenLastCalledWith(task.id, project.id, task.worktreePath, expect.any(String), expect.objectContaining({ CODEX_HOME: home }), expect.any(String));
		} finally {
			accountSpy.mockRestore();
			resolve.mockImplementation(original!);
		}
	});

	it.each([
		{ taskAccountId: "account-a", paneAccountId: "account-b", expectedAccountId: "account-b" },
		{ taskAccountId: "account-a", paneAccountId: null, expectedAccountId: null },
		{ taskAccountId: "account-a", paneAccountId: undefined, expectedAccountId: "account-a" },
		{ taskAccountId: undefined, paneAccountId: undefined, expectedAccountId: undefined },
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

		it("returns even when a post-session task write never settles", async () => {
			(await import("../rpc-handlers/tmux-pty/task-launch")).setPostSessionTailBudgetForTests(50);
			vi.mocked(data.updateTaskWith).mockImplementation(() => new Promise(() => {}));

			const outcome = await settleWithin(launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default"), 1_500);

			expect(pty.createSession).toHaveBeenCalledTimes(1);
			expect(outcome).toBe("returned");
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

		it("a post-session tmux timeout never fails a launch whose agent is already running", async () => {
			const portPool = await import("../port-pool");
			const ports = vi.spyOn(portPool, "getPortAssignments").mockReturnValue([50001]);
			const { TmuxTimeoutError } = await import("../tmux");
			const setEnvironment = vi.spyOn(tmux, "setEnvironment").mockRejectedValue(new TmuxTimeoutError(["set-environment"], 10_000));
			try {
				const outcome = await settleWithin(launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default"), 1_500);

				expect(setEnvironment).toHaveBeenCalled();
				expect(outcome).toBe("returned");
			} finally {
				setEnvironment.mockRestore();
				ports.mockRestore();
			}
		});

		it("finishes a step that ran past the budget in the background, then the steps after it", async () => {
			(await import("../rpc-handlers/tmux-pty/task-launch")).setPostSessionTailBudgetForTests(20);
			let releaseBind: () => void = () => {};
			vi.mocked(data.updateTaskWith).mockImplementationOnce(() => new Promise((resolve) => {
				releaseBind = () => resolve({ task: makeTask(), result: true } as never);
			}));
			const portPool = await import("../port-pool");
			const ports = vi.spyOn(portPool, "getPortAssignments").mockReturnValue([50001]);
			const setEnvironment = vi.spyOn(tmux, "setEnvironment").mockResolvedValue(undefined);
			try {
				expect(await settleWithin(launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default"), 1_500)).toBe("returned");
				expect(setEnvironment).not.toHaveBeenCalled();

				releaseBind();
				await vi.waitFor(() => expect(setEnvironment).toHaveBeenCalledWith("dev3-task-1", "DEV3_PORT0", "50001", expect.anything()));
			} finally {
				setEnvironment.mockRestore();
				ports.mockRestore();
			}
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

	it("injects the absolute task-local artifact starter path into the session", async () => {
		const project = makeProject();
		const task = makeTask();

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");

		expect(pty.createSession).toHaveBeenCalledWith(
			task.id,
			project.id,
			"/tmp/wt",
			expect.any(String),
			expect.objectContaining({
				DEV3_ARTIFACT_TEMPLATE_DIR: "/tmp/test-dev3/artifact-template-v1",
			}),
			expect.any(String),
		);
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

	it("marks a pane that kept the project folder's own login, and a resume passes the mark back", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: "acct-a" });
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: undefined, projectLoginKept: true,
		} as never);
		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");
		const pane = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState)!.sessionState!.panes[0];
		expect(pane.accountId).toBeUndefined();
		expect(pane.projectLogin).toBe(true);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1", projectLogin: true });
		expect(agents.resolveCommandForAgent).toHaveBeenLastCalledWith(
			"builtin-claude", "claude-default", expect.anything(), expect.objectContaining({ resume: true, projectLogin: true }),
		);
	});

	it("hands a resume the routing context", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: "acct-a" });

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1" });

		const options = vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];
		expect(options).toMatchObject({ accountId: "acct-a", resume: true, autoRouting: { reservationKey: "k" } });
	});

	it("hands neither a reconnect nor a plain-shell launch the routing context", async () => {
		const project = makeProject();
		const task = makeTask();

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1", skipSessionPersist: true });
		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3]).not.toHaveProperty("autoRouting");

		await launchTaskPty(project, task, "/tmp/wt", null, null, false, false, { shellNotice: "parked" });
		expect(accountRouter.autoRoutingContext).not.toHaveBeenCalled();
		expect(vi.mocked(agents.resolveCommandForAgent)).toHaveBeenCalledTimes(1);
	});

	it("pins Auto's pick for a resume whose stored account was removed", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: "acct-gone" });
		const reason = { code: "lowest-short" as const, short: 20, nextShort: 60 };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: "acct-b", staleAccountDropped: true,
			accountPick: { accountId: "acct-b", label: "B", reason },
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1", accountId: "acct-gone" });

		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).toMatchObject({ accountId: "acct-b", accountPick: { reason } });
		expect(patch?.sessionState?.panes[0].accountId).toBe("acct-b");
	});

	it("keeps the system login of a resume as null", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: null });
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: null,
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1", accountId: null });

		expect(vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3]).toMatchObject({ accountId: null });
		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).not.toHaveProperty("accountPick");
		expect(patch?.sessionState?.panes[0].accountId).toBeNull();
	});

	it("routes a conversation-less fresh session like a first launch, whatever the agent", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: undefined });
		const reason = { code: "lowest-short" as const, short: 20, nextShort: 60 };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "codex", extraEnv: {}, agent: { baseCommand: "codex" }, resolvedAccountId: "acct-c",
			accountPick: { accountId: "acct-c", label: "C", reason },
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-codex", "codex-default", false, true, { freshSessionId: "new-id" });

		const options = vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];
		expect(options).toMatchObject({ sessionId: "new-id", autoRouting: { reservationKey: "k" } });
		expect(options).not.toHaveProperty("resume");
		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).toMatchObject({ accountId: "acct-c", accountPick: { reason } });
		expect(patch?.sessionState?.panes[0].accountId).toBe("acct-c");
	});

	it("pins Auto's pick for a resume that had no account, on the task and the pane", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: undefined });
		const reason = { code: "lowest-short" as const, short: 20, nextShort: 60 };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: "acct-b",
			accountPick: { accountId: "acct-b", label: "B", reason },
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1", accountId: undefined });

		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).toMatchObject({ accountId: "acct-b", accountPick: { reason } });
		expect(patch?.sessionState?.panes[0].accountId).toBe("acct-b");
	});

	it("keeps the saved account on a resume that Auto did not route", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: "acct-a" });
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: "acct-a",
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1", accountId: "acct-a" });

		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).not.toHaveProperty("accountPick");
		expect(patch?.sessionState?.panes[0].accountId).toBe("acct-a");
	});

	it("releases the reservation when a resume's routing fails", async () => {
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("no eligible account"));

		await expect(launchTaskPty(makeProject(), makeTask(), "/tmp/wt", "builtin-claude", "claude-default", false, true, { sessionId: "s-1" })).rejects.toThrow("no eligible account");

		expect(accountRouter.releaseAccountReservation).toHaveBeenCalledWith(expect.stringMatching(/^task-/));
	});

	it("routes a never-started relaunch like a first launch and pins the new pick on the pane", async () => {
		const project = makeProject();
		const task = makeTask({ accountId: "acct-a", accountPick: { reason: { code: "lowest-short", short: 90, nextShort: 95 }, at: "2026-11-19T10:00:00Z" } } as never);
		const reason = { code: "lowest-short" as const, short: 20, nextShort: 60 };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "claude", extraEnv: {}, agent: { baseCommand: "claude" }, resolvedAccountId: "acct-b",
			accountPick: { accountId: "acct-b", label: "B", reason },
		} as never);

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", false, true, { accountId: "auto", freshSessionId: "new-id", freshWithTaskPrompt: true });

		const options = vi.mocked(agents.resolveCommandForAgent).mock.calls[0][3];
		expect(options).toMatchObject({ accountId: "auto", sessionId: "new-id", autoRouting: expect.objectContaining({ reservationKey: "k" }) });
		const patch = vi.mocked(data.updateTask).mock.calls.map(([, , updates]) => updates).find((u) => u.sessionState);
		expect(patch).toMatchObject({ accountId: "acct-b", accountPick: { reason } });
		expect(patch?.sessionState?.panes[0].accountId).toBe("acct-b");
	});

	it("does not append manual review instructions for Claude launches when automatic review is enabled", async () => {
		const project = makeProject({ autoReviewEnabled: true });
		const task = makeTask({ description: "Touch a text file and say hello world" });

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude",
			"claude-default",
			expect.objectContaining({
				taskDescription: "Touch a text file and say hello world",
			}),
			expect.objectContaining({ sessionId: expect.any(String) }),
		);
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

	it("behind a setup script, only the agent script exports the agy account HOME", async () => {
		const project = makeProject({ setupScript: "bun install" });
		const task = makeTask();
		const home = "/accounts/agy/acc-1/home";
		const extraEnv = { HOME: home, DEV3_AGY_ACCOUNT_DIR: "/accounts/agy/acc-1", DEV3_AGY_ACCOUNT_ID: "acc-1" };
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({ command: "agy", agent: { id: "builtin-agy", baseCommand: "agy" }, extraEnv } as never);
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);

		try {
			await launchTaskPty(project, task, "/tmp/wt", "builtin-agy", null, true);

			const bodies = [...privateScriptWrites().map(([, body]) => body), ...writeSpy.mock.calls.map(([, body]) => String(body))];
			const withHome = bodies.filter((body) => body.includes(`export HOME='${home}'`));
			expect(withHome).toHaveLength(1);
			expect(withHome[0]).toContain("agy");
			expect(bodies.some((body) => body.includes("export DEV3_TASK_ID") && !body.includes("DEV3_AGY_ACCOUNT_ID"))).toBe(true);
		} finally {
			writeSpy.mockRestore();
		}
	});

	it("opens the agent pane immediately in parallel mode", async () => {
		process.env.SHELL = "/bin/zsh";
		const project = makeProject({
			setupScript: "bun install",
			...( { setupScriptLaunchMode: "parallel" } as any ),
		});
		const task = makeTask();
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);

		try {
			await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default", true);

			const startupCall = writeSpy.mock.calls.find(([path]) => String(path).endsWith("-startup.sh"));
			const script = String(startupCall?.[1] ?? "");
			const splitIndex = script.indexOf("tmux split-window -d -v -b");
			const setupIndex = script.indexOf(`'${process.env.SHELL}' '${process.env.DEV3_TEST_ROOT}/dev3-task-1-setup.sh'`);

			expect(splitIndex).toBeGreaterThanOrEqual(0);
			expect(setupIndex).toBeGreaterThanOrEqual(0);
			expect(splitIndex).toBeLessThan(setupIndex);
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

	it("persists the initial Codex pane ID before its first lifecycle hook", async () => {
		const project = makeProject();
		const task = makeTask({ agentId: "builtin-codex", configId: "codex-default" });
		(agents.resolveCommandForAgent as any).mockResolvedValueOnce({
			command: "codex --model gpt-test",
			extraEnv: {},
			agent: { baseCommand: "codex" },
			config: {},
		});
		vi.mocked(pty.listPaneIds).mockResolvedValueOnce(["%42"]);

		await launchTaskPty(project, task, "/tmp/codex-wt", "builtin-codex", "codex-default");

		expect(data.updateTask).toHaveBeenLastCalledWith(project, task.id, {
			sessionState: {
				panes: [{
					main: true,
					paneId: "%42",
					agentCmd: "codex",
					sessionId: null,
					agentId: "builtin-codex",
					configId: "codex-default",
				}],
			},
		});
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

	it("swaps the managed --settings file for the one setupAgentHooks built", async () => {
		const project = makeProject();
		const task = makeTask();
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		mockSpawnSync.mockReturnValue({
			exitCode: 0,
			stdout: new TextEncoder().encode("/usr/local/bin/claude\n"),
			stderr: new Uint8Array(),
		});
		(agents.resolveCommandForAgent as any).mockResolvedValueOnce({
			command: `claude --settings ${CLAUDE_STATUSLINE_SETTINGS_PATH} -- 'Run the task'`,
			extraEnv: {},
			agent: { baseCommand: "claude" },
			config: {},
		});
		vi.mocked(setupAgentHooks).mockResolvedValueOnce({ claudeSettingsFile: "/home/me/.dev3.0/data/agent-hooks/claude-folder-settings-abc.json" });

		try {
			await launchTaskPty(project, task, "/home/me/notes", "builtin-claude", "claude-default");

			expect(setupAgentHooks).toHaveBeenCalledWith("/home/me/notes", "claude", expect.objectContaining({ claudeSettingsFile: CLAUDE_STATUSLINE_SETTINGS_PATH }));
			const runCall = privateScriptWrites().find(([path]) => path.endsWith("-run.sh"));
			const script = runCall?.[1] ?? "";
			expect(script).toContain("claude --settings /home/me/.dev3.0/data/agent-hooks/claude-folder-settings-abc.json -- 'Run the task'");
			expect(script).not.toContain(CLAUDE_STATUSLINE_SETTINGS_PATH);
		} finally {
			writeSpy.mockRestore();
		}
	});

	it("places the Codex hook-trust flag before the resume subcommand", async () => {
		const project = makeProject();
		const task = makeTask();
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		mockSpawnSync.mockReturnValue({
			exitCode: 0,
			stdout: new TextEncoder().encode("/usr/local/bin/codex\n"),
			stderr: new Uint8Array(),
		});
		(agents.resolveCommandForAgent as any).mockResolvedValueOnce({
			command: "codex resume 00000000-0000-4000-8000-0000c0de2704 --model gpt-test",
			extraEnv: {},
			agent: { baseCommand: "codex" },
			config: {},
		});
		vi.mocked(setupAgentHooks).mockResolvedValueOnce({ flag: "--dangerously-bypass-hook-trust" });

		try {
			await launchTaskPty(project, task, "/tmp/codex-wt", "builtin-codex", "codex-default", false, true);

			const runCall = privateScriptWrites().find(([path]) => path.endsWith("-run.sh"));
			expect(runCall?.[1] ?? "").toContain("codex --dangerously-bypass-hook-trust resume 00000000-0000-4000-8000-0000c0de2704 --model gpt-test");
		} finally {
			writeSpy.mockRestore();
		}
	});

	// This write replaces pane[0] wholesale, so it is the one place an origin
	// store can silently disappear — after which resume resolves the id against
	// an empty worktree store and starts a brand new conversation instead.
	describe("sessionOriginCwd across the sessionState rewrite", () => {
		const ORIGIN = "/Users/dev/code/my-app";
		const withOrigin = () => makeTask({
			sessionState: {
				panes: [{
					agentCmd: "claude",
					sessionId: "from-elsewhere",
					agentId: "builtin-claude",
					configId: "claude-default",
					sessionOriginCwd: ORIGIN,
				}],
			},
		});
		const persistedPane = () => {
			const call = vi.mocked(data.updateTask).mock.calls.find(([, , updates]) => (updates as any)?.sessionState);
			return (call?.[2] as any)?.sessionState?.panes?.[0];
		};

		it("carries the origin store forward when the same id is resumed", async () => {
			const task = withOrigin();
			mockTaskWrites(task);

			await launchTaskPty(makeProject(), task, "/tmp/wt", "builtin-claude", "claude-default", false, true, {
				sessionId: "from-elsewhere",
			});

			expect(persistedPane()).toMatchObject({ sessionId: "from-elsewhere", sessionOriginCwd: ORIGIN });
		});

		it("drops the origin store when the resolver substituted a different id", async () => {
			const task = withOrigin();
			mockTaskWrites(task);

			await launchTaskPty(makeProject(), task, "/tmp/wt", "builtin-claude", "claude-default", false, true, {
				sessionId: "healed-local",
			});

			expect(persistedPane()).toMatchObject({ sessionId: "healed-local" });
			expect(persistedPane()?.sessionOriginCwd).toBeUndefined();
		});

		it("leaves a fresh launch without an origin store", async () => {
			const task = withOrigin();
			mockTaskWrites(task);

			await launchTaskPty(makeProject(), task, "/tmp/wt", "builtin-claude", "claude-default");

			expect(persistedPane()?.sessionOriginCwd).toBeUndefined();
		});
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

	it("rejects a launch when the tmux client exits without creating a session", async () => {
		vi.useFakeTimers();
		const project = makeProject();
		const task = makeTask();
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.createSession).mockImplementation(() => {}); // the session never appears

		try {
			const launch = launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");
			const rejection = expect(launch).rejects.toThrow(
				"tmux started but did not create session dev3-task-1",
			);
			await vi.runAllTimersAsync();
			await rejection;
			expect(pty.tmuxSessionExists).toHaveBeenCalledTimes(10);
		} finally {
			vi.useRealTimers();
			vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		}
	});

	it("explains how to recover when the selected tmux cannot attach to the running server", async () => {
		vi.useFakeTimers();
		const project = makeProject();
		const task = makeTask();
		vi.mocked(pty.tmuxSessionExists).mockResolvedValue(false);
		vi.mocked(pty.createSession).mockImplementation(() => {}); // the session never appears
		const mismatchSpy = vi.spyOn(tmux, "serverVersionMismatch").mockReturnValue({
			clientVersion: "3.6a",
			serverVersion: "3.7a",
		});

		try {
			const launch = launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");
			const rejection = expect(launch).rejects.toThrow(
				"tmux 3.6a cannot attach to the running tmux 3.7a server",
			);
			await vi.runAllTimersAsync();
			await rejection;
			await expect(launch).rejects.toThrow("choose Kill All, then retry");
		} finally {
			mismatchSpy.mockRestore();
			vi.useRealTimers();
			vi.mocked(pty.tmuxSessionExists).mockResolvedValue(true);
		}
	});

	it("continues launching when ensureClaudeTrust fails", async () => {
		const project = makeProject();
		const task = makeTask();
		vi.mocked(agents.ensureClaudeTrust).mockRejectedValueOnce(new Error("trust boom"));

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");

		expect(pty.createSession).toHaveBeenCalledOnce();
	});

	it("continues launching when setupAgentHooks throws", async () => {
		const project = makeProject();
		const task = makeTask();
		vi.mocked(setupAgentHooks).mockImplementationOnce(() => {
			throw new Error("hooks boom");
		});

		await launchTaskPty(project, task, "/tmp/wt", "builtin-claude", "claude-default");

		expect(pty.createSession).toHaveBeenCalledOnce();
	});
});

describe("reorderColumns", () => {
	const colA = { id: "col-aaa", name: "Alpha", color: "#ff0000", llmInstruction: "" };
	const colB = { id: "col-bbb", name: "Beta", color: "#00ff00", llmInstruction: "" };
	const colC = { id: "col-ccc", name: "Gamma", color: "#0000ff", llmInstruction: "" };

	beforeEach(() => {
		vi.clearAllMocks();
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });
	});

	it("reorders custom columns and stores full columnOrder", async () => {
		const project = makeProject({ customColumns: [colA, colB, colC] });
		const newOrder = ["todo", "in-progress", "col-ccc", "col-aaa", "col-bbb", "completed"];
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.reorderColumns({
			projectId: "proj-1",
			columnOrder: newOrder,
		});

		expect(data.updateProjectWith).toHaveBeenCalledTimes(1);
		expect(result.customColumns).toEqual([colC, colA, colB]);
	});

	it("ignores unknown IDs in columnOrder for custom column extraction", async () => {
		const project = makeProject({ customColumns: [colA, colB] });
		const newOrder = ["todo", "col-bbb", "col-aaa", "col-unknown", "completed"];
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		await handlers.reorderColumns({
			projectId: "proj-1",
			columnOrder: newOrder,
		});

		expect(data.updateProjectWith).toHaveBeenCalledTimes(1);
	});
});

describe("reorderLabels", () => {
	const labA = { id: "lab-aaa", name: "Alpha", color: "#ff0000" };
	const labB = { id: "lab-bbb", name: "Beta", color: "#00ff00" };
	const labC = { id: "lab-ccc", name: "Gamma", color: "#0000ff" };

	beforeEach(() => {
		vi.clearAllMocks();
		mockSpawn.mockReturnValue({ stderr: new Response(""), stdout: new Response(""), exited: Promise.resolve(0) });
	});

	it("reorders labels to match labelOrder", async () => {
		const project = makeProject({ labels: [labA, labB, labC] });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.reorderLabels({
			projectId: "proj-1",
			labelOrder: ["lab-ccc", "lab-aaa", "lab-bbb"],
		});

		expect(data.updateProjectWith).toHaveBeenCalledTimes(1);
		expect(result.labels).toEqual([labC, labA, labB]);
	});

	it("appends labels missing from labelOrder and skips unknown IDs", async () => {
		const project = makeProject({ labels: [labA, labB, labC] });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		// Only mentions B (+ an unknown id); A and C must survive, appended in original order.
		const result = await handlers.reorderLabels({
			projectId: "proj-1",
			labelOrder: ["lab-bbb", "lab-unknown"],
		});

		expect(result.labels).toEqual([labB, labA, labC]);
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

	it("moves active task to custom column without worktree changes", async () => {
		const col = { id: "col-aaa", name: "Alpha", color: "#ff0000", llmInstruction: "" };
		const project = makeProject({ customColumns: [col] });
		const task = makeTask({ status: "in-progress", customColumnId: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(task);

		const result = await handlers.moveTaskToCustomColumn({ taskId: "task-1", projectId: "proj-1", customColumnId: "col-aaa" });

		expect(git.createWorktree).not.toHaveBeenCalled();
		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"task-1",
			expect.objectContaining({
				customColumnId: "col-aaa",
				runtimeState: expect.objectContaining({ runtime: "running" }),
			}),
		);
		expect(result.customColumnId).toBe("col-aaa");
	});

	it("changes only the status of a card kept in its custom column, and clears the column without keepCustomColumn", async () => {
		const col = { id: "col-aaa", name: "Alpha", color: "#ff0000", llmInstruction: "" };
		const project = makeProject({ customColumns: [col] });
		vi.mocked(data.getProject).mockResolvedValue(project);

		mockTaskWrites(makeTask({ status: "in-progress", customColumnId: "col-aaa" }));
		const kept = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "review-by-user", keepCustomColumn: true });
		expect(kept).toMatchObject({ status: "review-by-user", customColumnId: "col-aaa" });

		mockTaskWrites(makeTask({ status: "in-progress", customColumnId: "col-aaa" }));
		const cleared = await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "review-by-user" });
		expect(cleared).toMatchObject({ status: "review-by-user", customColumnId: null });
	});

	it("resumes completed task when moved to custom column", async () => {
		const col = { id: "col-aaa", name: "Alpha", color: "#ff0000", llmInstruction: "" };
		const project = makeProject({ customColumns: [col] });
		const task = makeTask({ status: "completed", worktreePath: null, branchName: null, customColumnId: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(task);

		const result = await handlers.moveTaskToCustomColumn({ taskId: "task-1", projectId: "proj-1", customColumnId: "col-aaa" });

		expect(git.createWorktree).toHaveBeenCalledWith(project, task, undefined, undefined, { terminalAlive: expect.any(Function) });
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

	it("resumes cancelled task when moved to custom column", async () => {
		const col = { id: "col-aaa", name: "Alpha", color: "#ff0000", llmInstruction: "" };
		const project = makeProject({ customColumns: [col] });
		const task = makeTask({ status: "cancelled", worktreePath: null, branchName: null, customColumnId: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		mockTaskWrites(task);

		await handlers.moveTaskToCustomColumn({ taskId: "task-1", projectId: "proj-1", customColumnId: "col-aaa" });

		expect(git.createWorktree).toHaveBeenCalled();
		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", expect.objectContaining({
			status: "in-progress",
			customColumnId: "col-aaa",
		}));
	});

	it("throws when custom column not found", async () => {
		const project = makeProject({ customColumns: [] });
		const task = makeTask({ status: "in-progress" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.moveTaskToCustomColumn({ taskId: "task-1", projectId: "proj-1", customColumnId: "col-unknown" }),
		).rejects.toThrow("Custom column not found");
	});

	it("clears customColumnId when passing null", async () => {
		const project = makeProject({ customColumns: [] });
		const task = makeTask({ status: "in-progress", customColumnId: "col-old" });
		const updated = { ...task, customColumnId: null };
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);

		const result = await handlers.moveTaskToCustomColumn({ taskId: "task-1", projectId: "proj-1", customColumnId: null });

		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			"task-1",
			expect.objectContaining({
				customColumnId: null,
				runtimeState: expect.objectContaining({ runtime: "running" }),
			}),
		);
		expect(result.customColumnId).toBeNull();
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

	it("hands the polled PR to the PR watches of a task that has one", async () => {
		const { project, task } = setup({ prWatches: [{ id: "w", until: "ci", prNumber: 42, headSha: "abc", createdAt: "2026-10-22T10:00:00.000Z" }] });
		const checks = [{ name: "lint", status: "COMPLETED", conclusion: "SUCCESS" }];
		vi.mocked(github.readTaskPullRequest).mockResolvedValue({ ...answer({ url: "https://github.com/a/b/pull/42", headRefOid: "def", statusCheckRollup: checks }), checkedAt: 1234 });
		vi.mocked(runPrWatches).mockClear();

		await checkOpenPRsForPromotion();

		expect(runPrWatches).toHaveBeenCalledWith(
			project,
			task.id,
			{ number: 42, state: "OPEN", headRefOid: "def", checks: [{ ...checks[0], detailsUrl: null }] },
			"https://github.com/a/b/pull/42",
			1234,
			false,
		);
	});

	it("reads a PR followed with --pr by number for a task without a PR of its own, and leaves its identity alone", async () => {
		const pinned = { id: "w", until: "ci" as const, prNumber: 2111, headSha: "fork-head", createdAt: "2026-10-31T10:00:00.000Z", pinned: true as const };
		const { project, task } = setup({ status: "in-progress", prNumber: null, prUrl: null, prWatches: [pinned] });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue({
			...answer({ number: 2111, url: "https://github.com/a/b/pull/2111", headRefName: "contrib/fix", headRefOid: "fork-head-2" }), checkedAt: 99,
		});
		vi.mocked(runPrWatches).mockClear();

		await checkOpenPRsForPromotion();

		expect(github.readTaskPullRequest).toHaveBeenCalledTimes(1);
		expect(vi.mocked(github.readTaskPullRequest).mock.calls[0].slice(2, 4)).toEqual(["", 2111]);
		expect(runPrWatches).toHaveBeenCalledWith(
			project, task.id, { number: 2111, state: "OPEN", headRefOid: "fork-head-2", checks: [] }, "https://github.com/a/b/pull/2111", 99, false, 2111,
		);
		expect(data.updateTask).not.toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prNumber: 2111 }));
	});

	it("backs off a followed PR that keeps failing to read, and reads it again once the backoff ends", async () => {
		vi.useFakeTimers();
		try {
			const pinned = { id: "w", until: "ci" as const, prNumber: 2111, headSha: "x", createdAt: "2026-10-31T10:00:00.000Z", pinned: true as const };
			setup({ status: "in-progress", prNumber: null, prUrl: null, prWatches: [pinned] });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(null);
			// Ticks 15 s apart like the real poller: a longer gap reads as a wake from sleep.
			const tick = async (ms: number) => {
				for (let left = ms; left > 0; left -= 15_000) { vi.setSystemTime(Date.now() + Math.min(15_000, left)); await checkOpenPRsForPromotion(); }
			};

			for (let i = 0; i < 3; i++) await tick(61_000);
			expect(github.readTaskPullRequest).toHaveBeenCalledTimes(3);
			await tick(61_000);
			await tick(61_000);
			expect(github.readTaskPullRequest).toHaveBeenCalledTimes(3);
			await tick(5 * 60_000);
			expect(github.readTaskPullRequest).toHaveBeenCalledTimes(4);
		} finally { vi.useRealTimers(); }
	});

	it("polls the task's own PR and a followed PR side by side, each with its own watches", async () => {
		const own = { id: "own", until: "ci" as const, prNumber: 42, headSha: "abc", createdAt: "2026-10-31T10:00:00.000Z" };
		const pinned = { id: "pin", until: "merged" as const, prNumber: 7, headSha: "x", createdAt: "2026-10-31T10:00:00.000Z", pinned: true as const };
		setup({ prWatches: [own, pinned] });
		vi.mocked(github.readTaskPullRequest).mockImplementation(async (_p, _cwd, _branch, prNumber) => (
			prNumber === 7 ? answer({ number: 7, url: "https://github.com/a/b/pull/7", headRefName: "other", state: "MERGED" }) : answer()
		));
		vi.mocked(runPrWatches).mockClear();

		await checkOpenPRsForPromotion();

		const scopes = vi.mocked(runPrWatches).mock.calls.map((call) => [call[2].number, call[6]]);
		expect(scopes).toEqual(expect.arrayContaining([[42, undefined], [7, 7]]));
		expect(vi.mocked(runPrWatches).mock.calls.find((call) => call[2].number === 42)).toHaveLength(6);
		expect(scopes).toHaveLength(2);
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

		it("offers the merge once the hold is over", async () => {
			setup(watched);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
			const push = vi.fn(); setPushMessage(push);

			await checkOpenPRsForPromotion();

			expect(push).toHaveBeenCalledWith("branchMerged", expect.anything());
		});

		// The reviewed PR's merge belongs to the merge watcher; this path offering it
		// too would be a second offer naming the branch instead of the PR.
		it.each([
			["leaves the reviewed PR to the merge watcher", 42, false],
			["offers a PR of the task's own", 7, true],
		])("for a review task: %s", async (_name, reviewedNumber, offered) => {
			setup({
				taskType: "pr-review", foreignCode: true, prNumber: 42,
				reviewedPr: { number: reviewedNumber, url: `https://github.com/test/repo/pull/${reviewedNumber}` },
			});
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
			const push = vi.fn(); setPushMessage(push);

			await checkOpenPRsForPromotion();

			if (offered) expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ branchName: "dev3/my-feature" }));
			else expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		});

		it("tells the runner when the worktree has work the merged PR does not cover", async () => {
			setup(watched);
			vi.mocked(git.isWorktreeDirty).mockResolvedValue(true);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));

			await checkOpenPRsForPromotion();

			expect(runPrWatches).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(), false);
		});

		it("tells the runner a merged historical PR of another branch covers nothing", async () => {
			setup(watched);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED", headRefName: "earlier/branch" }));

			await checkOpenPRsForPromotion();

			expect(runPrWatches).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything(), false);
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

		it("holds the offer through the real hold for a watched task with a receivable agent", async () => {
			const actual = await vi.importActual<typeof import("../pr-watch-runner")>("../pr-watch-runner");
			actual._resetPrWatchRunnerState();
			vi.mocked(mergeOfferHeld).mockImplementation(actual.mergeOfferHeld);
			setup({ ...watched, sessionState: { panes: [{ id: "%1" }] } } as unknown as Partial<Task>);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
			const push = vi.fn(); setPushMessage(push);

			await checkOpenPRsForPromotion();

			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
			actual._resetPrWatchRunnerState();
		});

		it("offers an unwatched merged PR at once", async () => {
			setup({ prNumber: 42 });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED" }));
			const push = vi.fn(); setPushMessage(push);

			await checkOpenPRsForPromotion();

			expect(runPrWatches).not.toHaveBeenCalled();
			expect(push).toHaveBeenCalledWith("branchMerged", expect.anything());
		});
	});

	it("polls a watched task every minute even in a background project, an unwatched one every five minutes", async () => {
		vi.useFakeTimers(); vi.setSystemTime(1000);
		try {
			const { lifecycleActorRuntime } = await import("../lifecycle/service");
			setAppForeground(false); setActiveContext({ projectId: null, taskId: null });
			const nextPollIn = async (overrides: Partial<Task>) => {
				const { task } = setup(overrides);
				vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
				_resetPRPollerState();
				_setScheduleRandomForTest(() => 0);
				await checkOpenPRsForPromotion();
				return lifecycleActorRuntime(task.id).prNextDue! - Date.now();
			};

			expect(await nextPollIn({ prWatches: [{ id: "w", until: "ci", prNumber: 42, headSha: "abc", createdAt: "2026-10-22T10:00:00.000Z" }] })).toBe(60_000);
			expect(await nextPollIn({})).toBe(300_000);
		} finally { vi.useRealTimers(); }
	});

	it("leaves the PR watches alone for a task without one", async () => {
		setup();
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
		vi.mocked(runPrWatches).mockClear();

		await checkOpenPRsForPromotion();

		expect(runPrWatches).not.toHaveBeenCalled();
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

	it("does not rewrite the task when a poll reads the same PR state again", async () => {
		const { project } = setup({ status: "review-by-colleague", prNumber: 42, prUrl: "https://github.com/test/repo/pull/42" });
		let stored = (await data.getTask(project, "")) as Task;
		vi.mocked(data.loadTasks).mockImplementation(async () => [stored]);
		vi.mocked(data.getTask).mockImplementation(async () => stored);
		vi.mocked(data.updateTask).mockImplementation(async (_project, _taskId, updates) => {
			stored = JSON.parse(JSON.stringify({ ...stored, ...updates }));
			return stored;
		});
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
		const cacheWrites = () => vi.mocked(data.updateTask).mock.calls.filter(([, , updates]) => "prStatusCache" in updates).length;

		await handlers.refreshTaskPrStatus({ taskId: stored.id, projectId: project.id });
		expect(cacheWrites()).toBe(1);
		await handlers.refreshTaskPrStatus({ taskId: stored.id, projectId: project.id });
		expect(cacheWrites()).toBe(1);

		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }] }));
		await handlers.refreshTaskPrStatus({ taskId: stored.id, projectId: project.id });
		expect(cacheWrites()).toBe(2);
		expect(stored.prStatusCache?.ciStatus).toBe("failure");
	});

	it("still re-saves an unchanged PR state once its cachedAt is 15 minutes old", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			vi.setSystemTime(new Date("2026-12-04T10:00:00.000Z"));
			const { project } = setup({ status: "review-by-colleague", prNumber: 42, prUrl: "https://github.com/test/repo/pull/42" });
			let stored = (await data.getTask(project, "")) as Task;
			vi.mocked(data.loadTasks).mockImplementation(async () => [stored]);
			vi.mocked(data.getTask).mockImplementation(async () => stored);
			vi.mocked(data.updateTask).mockImplementation(async (_project, _taskId, updates) => {
				stored = JSON.parse(JSON.stringify({ ...stored, ...updates }));
				return stored;
			});
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			const poll = () => handlers.refreshTaskPrStatus({ taskId: stored.id, projectId: project.id });

			await poll();
			vi.setSystemTime(new Date("2026-12-04T10:14:59.000Z"));
			await poll();
			expect(stored.prStatusCache?.cachedAt).toBe("2026-12-04T10:00:00.000Z");
			vi.setSystemTime(new Date("2026-12-04T10:15:00.000Z"));
			await poll();
			expect(stored.prStatusCache?.cachedAt).toBe("2026-12-04T10:15:00.000Z");
		} finally {
			vi.useRealTimers();
		}
	});

	it.each([
		[{ worktreePath: null }, {}], [{ status: "in-progress" }, {}], [{}, { peerReviewEnabled: false }],
	])("skips tasks without a PR watch: %j %j", async (task, project) => {
		setup(task as Partial<Task>, project);
		await checkOpenPRsForPromotion();
		expect(github.readTaskPullRequest).not.toHaveBeenCalled();
	});

	it("skips a branch never pushed when there is no saved PR", async () => {
		setup();
		vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
		await checkOpenPRsForPromotion();
		expect(github.readTaskPullRequest).not.toHaveBeenCalled();
	});

	it.each([null, { pr: null, isGitHub: true, checkedAt: 0 }, { pr: null, isGitHub: false, checkedAt: 0 }])("does not change tasks when GitHub returns %j", async (result) => {
		setup();
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(result);
		await checkOpenPRsForPromotion();
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("keeps a saved PR polling in progress even with promotion disabled", async () => {
		const { project, task } = setup({ status: "in-progress", prNumber: 42 }, { peerReviewEnabled: false });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
		const push = vi.fn(); setPushMessage(push);
		await checkOpenPRsForPromotion();
		expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ taskId: task.id, prNumber: 42 }));
		expect(data.updateTask).not.toHaveBeenCalledWith(project, task.id, { status: "review-by-colleague" });
	});

	it.each(["OPEN", "MERGED", "CLOSED"])("refreshes historical %s PR without promotion, attention, or completion", async (state) => {
		const { project, task } = setup({ prNumber: 42 });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state, headRefName: "earlier/branch", statusCheckRollup: [{ status: "COMPLETED", conclusion: "SUCCESS" }] }));
		const push = vi.fn(); setPushMessage(push);
		expect(await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id })).toEqual({ outcome: "updated" });
		expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ mergeState: expect.objectContaining({ state }), ciStatus: "success" }));
		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		expect(push).not.toHaveBeenCalledWith("cliAttention", expect.anything());
		expect(data.updateTask).not.toHaveBeenCalledWith(project, task.id, expect.objectContaining({ status: expect.anything() }));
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

	it.each(["dirty", "new commits"])("keeps a merged badge without completion over %s", async (reason) => {
		const { project, task } = setup({ prNumber: 42 });
		vi.mocked(git.isWorktreeDirty).mockResolvedValue(reason === "dirty");
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED", headRefOid: "old-head" }));
		const push = vi.fn(); setPushMessage(push);
		await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });
		expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ mergeState: expect.objectContaining({ state: "MERGED" }) }));
		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	it("offers completion once the branch has no remaining commits", async () => {
		setup({ prNumber: 42 });
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, baseUnreachable: false } as any);
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ state: "MERGED", headRefOid: "old-head" }));
		const push = vi.fn(); setPushMessage(push);
		await checkOpenPRsForPromotion();
		expect(push).toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	it("moves a replaced PR into the ledger", async () => {
		const { project, task } = setup({ prNumber: 41, prUrl: "https://github.com/test/repo/pull/41", prStatusCache: {
			number: 41, url: "https://github.com/test/repo/pull/41", ciStatus: null, reviewState: null, unresolvedCount: 0,
			mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "MERGED" }, checks: [], prTitle: "First PR", isDraft: false, cachedAt: "2026-09-28T00:00:00.000Z",
		} });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ isDraft: true }));
		await checkOpenPRsForPromotion();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prNumber: 42, pullRequests: [
			expect.objectContaining({ number: 41, state: "MERGED" }), expect.objectContaining({ number: 42, state: "OPEN" }),
		] }));
	});

	describe("earlier PRs a follow-up replaced", () => {
		const url = (n: number) => `https://github.com/test/repo/pull/${n}`;
		const ledger = [
			{ number: 39, url: url(39), state: "MERGED", firstSeenAt: "2026-09-20T00:00:00.000Z" },
			{ number: 40, url: url(40), state: "CLOSED", firstSeenAt: "2026-09-21T00:00:00.000Z" },
			{ number: 41, url: url(41), state: "OPEN", firstSeenAt: "2026-09-22T00:00:00.000Z" },
			{ number: 42, url: url(42), state: "OPEN", firstSeenAt: "2026-09-23T00:00:00.000Z" },
		];
		const states = (entries: [number, string][]) => new Map(entries.map(([number, state]) => [number, { number, url: url(number), title: null, state: state as "OPEN" }]));

		beforeEach(() => { vi.mocked(github.readPullRequestStates).mockReset().mockResolvedValue(new Map()); });

		it("Refresh PR status saves an earlier PR's merge and tells the renderer", async () => {
			const { project, task } = setup({ prNumber: 42, prUrl: url(42), pullRequests: ledger });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			vi.mocked(github.readPullRequestStates).mockResolvedValue(states([[40, "CLOSED"], [41, "MERGED"]]));
			const push = vi.fn(); setPushMessage(push);

			await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });

			// One read for every earlier PR that can still change; never MERGED, never the current PR.
			const saved = [ledger[0], ledger[1], { ...ledger[2], state: "MERGED" }, ledger[3]];
			await vi.waitFor(() => expect(data.updateTask).toHaveBeenCalledWith(project, task.id, { pullRequests: saved }));
			expect(github.readPullRequestStates).toHaveBeenCalledTimes(1);
			expect(github.readPullRequestStates).toHaveBeenCalledWith(project, task.worktreePath, [40, 41]);
			expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task: expect.objectContaining({ pullRequests: saved }) });
		});

		it("the background poll re-reads only OPEN earlier PRs, and not on every tick", async () => {
			const { task } = setup({ prNumber: 42, prUrl: url(42), pullRequests: ledger });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			await checkOpenPRsForPromotion();
			await vi.waitFor(() => expect(github.readPullRequestStates).toHaveBeenCalledTimes(1));
			expect(github.readPullRequestStates).toHaveBeenLastCalledWith(expect.anything(), task.worktreePath, [41]);

			// The task's own PR is due again at once; its earlier PRs are not.
			delete lifecycleService.lifecycleActorRuntime(task.id).prNextDue;
			await checkOpenPRsForPromotion();
			await vi.waitFor(() => expect(github.readTaskPullRequest).toHaveBeenCalledTimes(2));
			await new Promise((resolve) => setTimeout(resolve, 20));
			expect(github.readPullRequestStates).toHaveBeenCalledTimes(1);
		});

		it("neither Refresh PR status nor the poll waits for a slow earlier-PR read", async () => {
			const { project, task } = setup({ prNumber: 42, prUrl: url(42), pullRequests: ledger });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			vi.mocked(github.readPullRequestStates).mockReturnValue(new Promise(() => {}));

			expect(await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id })).toEqual({ outcome: "updated" });
			delete lifecycleService.lifecycleActorRuntime(task.id).prNextDue;
			await checkOpenPRsForPromotion();
			expect(github.readTaskPullRequest).toHaveBeenCalledTimes(2);
		});

		it("asks again once the interval has passed, and a forced refresh never waits for it", async () => {
			const { refreshEarlierPullRequests, EARLIER_PR_REFRESH_INTERVAL_MS } = await import("../lifecycle/earlier-pr-refresh");
			const { project, task } = setup({ prNumber: 42, prUrl: url(42), pullRequests: ledger });
			const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
			try {
				await refreshEarlierPullRequests(project, task);
				await refreshEarlierPullRequests(project, task);
				expect(github.readPullRequestStates).toHaveBeenCalledTimes(1);
				await refreshEarlierPullRequests(project, task, { force: true });
				expect(github.readPullRequestStates).toHaveBeenCalledTimes(2);
				now.mockReturnValue(1_000_000 + EARLIER_PR_REFRESH_INTERVAL_MS);
				await refreshEarlierPullRequests(project, task);
				expect(github.readPullRequestStates).toHaveBeenCalledTimes(3);
			} finally {
				now.mockRestore();
			}
		});

		it("asks GitHub nothing when every earlier PR is already merged", async () => {
			const { project, task } = setup({ prNumber: 42, prUrl: url(42), pullRequests: [ledger[0], ledger[3]] });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });
			expect(github.readPullRequestStates).not.toHaveBeenCalled();
		});
	});

	describe("a saved PR that is already merged", () => {
		const mergedCache = (overrides: Record<string, unknown> = {}) => ({
			number: 41, url: "https://github.com/test/repo/pull/41", ciStatus: null, reviewState: null, unresolvedCount: 0,
			mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "MERGED" }, checks: [], prTitle: "First PR", isDraft: false,
			headRefName: "dev3/my-feature", cachedAt: "2026-09-28T00:00:00.000Z", ...overrides,
		});
		const savedPr = { prNumber: 41, prUrl: "https://github.com/test/repo/pull/41" };

		it("is not read again, only the branch is searched for a new PR", async () => {
			const { project, task } = setup({ ...savedPr, prStatusCache: mergedCache() });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue({ isGitHub: true, checkedAt: 1, pr: null });
			await checkOpenPRsForPromotion();
			expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", null, expect.anything());
			expect(data.updateTask).not.toHaveBeenCalled();
		});

		it("still searches the branch for a new PR when origin/<branch> is missing (fork PR)", async () => {
			const { project, task } = setup({ ...savedPr, prStatusCache: mergedCache() });
			vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			await checkOpenPRsForPromotion();
			expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", null, expect.anything());
			expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prNumber: 42 }));
		});

		it("still reports a new open PR found on the branch", async () => {
			const { project, task } = setup({ ...savedPr, prStatusCache: mergedCache() });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
			await checkOpenPRsForPromotion();
			expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prNumber: 42 }));
		});

		it.each([
			["CLOSED", { mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "CLOSED" } }],
			["OPEN", { mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "OPEN" } }],
			["cached without a head branch", { headRefName: undefined }],
			["cached for another branch", { headRefName: "other/branch" }],
		])("is still read by number when %s", async (_name, cache) => {
			const { project, task } = setup({ ...savedPr, prStatusCache: mergedCache(cache) });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ number: 41, state: "OPEN" }));
			await checkOpenPRsForPromotion();
			expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", 41, expect.anything());
		});

		it("is still read by number while a pr watch is active", async () => {
			const { project, task } = setup({
				...savedPr, prStatusCache: mergedCache(),
				prWatches: [{ id: "w", until: "merged", prNumber: 41, headSha: "abc", createdAt: "2026-10-22T10:00:00.000Z" }],
			});
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ number: 41, state: "MERGED" }));
			await checkOpenPRsForPromotion();
			expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", 41, expect.anything());
		});

		it("is still read by number while a merge-offer hold is pending", async () => {
			const { project, task } = setup({ ...savedPr, prStatusCache: mergedCache() });
			vi.mocked(hasMergeOfferHold).mockReturnValueOnce(true);
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ number: 41, state: "MERGED" }));
			await checkOpenPRsForPromotion();
			expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", 41, expect.anything());
		});

		it("is still read by number on an explicit refresh", async () => {
			const { project, task } = setup({ ...savedPr, prStatusCache: mergedCache() });
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({ number: 41, state: "MERGED" }));
			await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id });
			expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", 41, expect.objectContaining({ force: true }));
		});
	});

	it("persists the head branch of the polled PR in the cache", async () => {
		const { project, task } = setup();
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
		await checkOpenPRsForPromotion();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prStatusCache: expect.objectContaining({ headRefName: "dev3/my-feature" }) }));
	});

	it("persists full CI and review diagnostics from the shared read", async () => {
		const { project, task } = setup({ status: "review-by-colleague" });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer({
			autoMergeRequest: { enabledAt: "2026-07-15T18:00:00Z" }, reviewDecision: "REVIEW_REQUIRED", unresolvedCount: 2,
			mergeable: "CONFLICTING", mergeStateStatus: "DIRTY",
			statusCheckRollup: [{ name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/build" }],
		}));
		const push = vi.fn(); setPushMessage(push);
		await checkOpenPRsForPromotion();
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, expect.objectContaining({ prStatusCache: expect.objectContaining({
			ciStatus: "failure", autoMergeEnabled: true, unresolvedCount: 2, reviewDecision: "review_required",
		}) }));
		expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ checks: [{ name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/build" }] }));
	});

	it.each([true, false])("uses force=%s for explicit versus periodic refresh", async (force) => {
		const { project, task } = setup({ prNumber: 42 });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(answer());
		await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id, ...(force ? {} : { force: false }) });
		expect(github.readTaskPullRequest).toHaveBeenCalledWith(project, task.worktreePath, "dev3/my-feature", 42, expect.objectContaining({ force }));
	});

	it("reports unavailable without clearing the saved state", async () => {
		const { project, task } = setup({ prNumber: 42 });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(null);
		expect(await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id })).toEqual({ outcome: "unavailable" });
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("skips finished tasks on explicit refresh", async () => {
		const { project, task } = setup({ status: "completed", prNumber: 42 });
		expect(await handlers.refreshTaskPrStatus({ taskId: task.id, projectId: project.id })).toEqual({ outcome: "skipped" });
		expect(github.readTaskPullRequest).not.toHaveBeenCalled();
	});

	it("polls an active board every minute with nonzero scheduling jitter", async () => {
		vi.useFakeTimers();
		try {
			setup({ status: "in-progress", prNumber: 42 });
			_setScheduleRandomForTest(() => 0.5);
			setAppForeground(true); setActiveContext({ projectId: "proj-1", taskId: null });
			vi.mocked(github.readTaskPullRequest).mockImplementation(async () => answer());
			vi.setSystemTime(0); await checkOpenPRsForPromotion();
			for (let now = 15_000; now <= 120_000; now += 15_000) { vi.setSystemTime(now); await checkOpenPRsForPromotion(); }
			expect(github.readTaskPullRequest).toHaveBeenCalledTimes(3);
		} finally { setAppForeground(false); setActiveContext({ projectId: null, taskId: null }); vi.useRealTimers(); }
	});

	it("schedules the next board read from cache expiry instead of delaying it another minute", async () => {
		vi.useFakeTimers();
		try {
			setup({ status: "in-progress", prNumber: 42 });
			setAppForeground(true); setActiveContext({ projectId: "proj-1", taskId: null });
			vi.mocked(github.readTaskPullRequest).mockResolvedValueOnce({ ...answer(), checkedAt: 500 }).mockResolvedValue({ ...answer(), checkedAt: 75_500 });
			vi.setSystemTime(0); await checkOpenPRsForPromotion();
			for (let now = 15_000; now <= 75_000; now += 15_000) { vi.setSystemTime(now); await checkOpenPRsForPromotion(); }
			expect(github.readTaskPullRequest).toHaveBeenCalledTimes(2);
		} finally { setAppForeground(false); setActiveContext({ projectId: null, taskId: null }); vi.useRealTimers(); }
	});

	it.each([[true, "MERGED", 60_000], [true, "CLOSED", 60_000], [false, "MERGED", 300_000], [false, "CLOSED", 300_000]] as const)(
		"updates a board PR with foreground=%s to %s in %s ms", async (foreground, state, delay) => {
			vi.useFakeTimers();
			try {
				setup({ status: "in-progress", prNumber: 42, manualCompletion: true });
				vi.mocked(git.isWorktreeDirty).mockResolvedValue(true);
				let currentState = "OPEN";
				vi.mocked(github.readTaskPullRequest).mockImplementation(async () => answer({ state: currentState, statusCheckRollup: [{ status: "COMPLETED", conclusion: currentState === "OPEN" ? "FAILURE" : "SUCCESS" }] }));
				const push = vi.fn(); setPushMessage(push);
				setAppForeground(foreground); setActiveContext({ projectId: "proj-1", taskId: null });
				vi.setSystemTime(0); await checkOpenPRsForPromotion();
				expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ ciStatus: "failure" }));
				currentState = state;
				for (let now = 15_000; now <= delay; now += 15_000) { vi.setSystemTime(now); await checkOpenPRsForPromotion(); }
				expect(push).toHaveBeenCalledWith("taskPrStatus", expect.objectContaining({ ciStatus: "success", mergeState: expect.objectContaining({ state }) }));
			} finally {
				setAppForeground(false); setActiveContext({ projectId: null, taskId: null }); vi.useRealTimers();
			}
		},
	);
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

	it("does not stack a new poll on a task whose timed-out poll is still pending", async () => {
		setupTasks({ worktreePath: "/wt-hung" }, { worktreePath: "/wt-ok" });
		vi.mocked(git.getCurrentBranch).mockImplementation(async (path) => (path === "/wt-hung" ? never<string>() : "dev3/my-feature"));
		const first = checkOpenPRsForPromotion();
		await vi.advanceTimersByTimeAsync(PR_TASK_POLL_TIMEOUT_MS);
		await first;

		// 15 s steps: one big jump would read as host sleep and re-spread instead of polling.
		for (let i = 0; i < 24; i++) { vi.setSystemTime(Date.now() + 15_000); await checkOpenPRsForPromotion(); }

		expect(vi.mocked(git.getCurrentBranch).mock.calls.filter(([path]) => path === "/wt-hung")).toHaveLength(1);
		expect(readPaths().length).toBeGreaterThan(1);
		expect(readPaths().every((path) => path === "/wt-ok")).toBe(true);
		expect(pollerLog.warn).toHaveBeenCalledWith("PR check skipped: the previous poll of this task has not finished", expect.objectContaining({ stage: "current-branch" }));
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

	it("logs a heartbeat with its counters", async () => {
		setupTasks({ worktreePath: "/wt" });
		await runPRDetectionTick();
		expect(pollerLog.info).not.toHaveBeenCalledWith("PR detection poller heartbeat", expect.anything());
		vi.setSystemTime(Date.now() + PR_POLLER_HEARTBEAT_MS);
		await runPRDetectionTick();
		expect(pollerLog.info).toHaveBeenCalledWith("PR detection poller heartbeat", expect.objectContaining({ ticks: 1, tasksPolled: 1, taskTimeouts: 0 }));
	});

	it("does not wait for PR watch delivery inside the poll", async () => {
		setupTasks({ worktreePath: "/wt", prWatches: [{ id: "w", until: "ci", prNumber: 42, headSha: "abc", createdAt: "2026-10-22T10:00:00.000Z" }] });
		vi.mocked(runPrWatches).mockClear().mockImplementation(() => never());

		const tick = checkOpenPRsForPromotion();
		let done = false;
		void tick.then(() => { done = true; });
		await vi.advanceTimersByTimeAsync(0);

		expect(runPrWatches).toHaveBeenCalledTimes(1);
		expect(done).toBe(true);
		expect(pollerLog.warn).not.toHaveBeenCalledWith("PR check timed out for task", expect.anything());
	});
});
// ================================================================
// getChangelogs
// ================================================================

describe("getChangelogs", () => {
	beforeEach(() => {
		vi.mocked(existsSync).mockReset();
		mockBundledChangelog.length = 0;
	});

	it("returns empty array when no change-logs dir, no JSON file, and no bundled data (reproduces production bug)", async () => {
		// Simulate Electrobun 1.14+ production: no vite.config.ts, no change-logs/,
		// no changelog.json on disk (resources inside tar archive)
		vi.mocked(existsSync).mockReturnValue(false);

		const result = await handlers.getChangelogs();
		expect(result).toEqual([]);
	});

	it("returns bundled data when filesystem paths are inaccessible (Electrobun 1.14+ fix)", async () => {
		// Simulate production: all filesystem checks fail
		vi.mocked(existsSync).mockReturnValue(false);

		// But bundled data is available (inlined at build time)
		mockBundledChangelog.push(
			{ date: "2026-03-09", type: "fix", slug: "test-fix", title: "A test fix" },
			{ date: "2026-03-08", type: "feature", slug: "test-feat", title: "A test feature" },
		);

		const result = await handlers.getChangelogs();
		expect(result).toHaveLength(2);
		expect(result[0]).toEqual({ date: "2026-03-09", type: "fix", slug: "test-fix", title: "A test fix" });
	});

	it("reads from JSON file when it exists on disk", async () => {
		const fakeEntries = [{ date: "2026-03-01", type: "fix", slug: "s", title: "T" }];
		// existsSync: false for vite.config.ts (20 calls), false for change-logs/,
		// then true for prodJson path
		const calls: string[] = [];
		vi.mocked(existsSync).mockImplementation((p: any) => {
			calls.push(String(p));
			if (String(p).endsWith("changelog.json")) return true;
			return false;
		});

		// Mock Bun.file().text() to return JSON
		(globalThis as any).Bun.file = vi.fn(() => ({
			text: () => Promise.resolve(JSON.stringify(fakeEntries)),
			exists: () => Promise.resolve(true),
			json: () => Promise.resolve(fakeEntries),
		}));

		const result = await handlers.getChangelogs();
		expect(result).toEqual(fakeEntries);
	});
});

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

	it("can be stopped after starting", () => {
		startMergeDetectionPoller();
		// Should not throw
		stopMergeDetectionPoller();
	});

	it("stopMergeDetectionPoller is a no-op when not started", () => {
		// Should not throw
		stopMergeDetectionPoller();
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

	it("skips a tick while the previous one is still waiting on git", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-colleague", worktreePath: "/tmp/test-worktree", branchName: "dev3/task-test" });
		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.isWorktreeDirty).mockReturnValue(new Promise(() => {}));
		setPushMessage(vi.fn());

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(5 * 60_000);

		expect(git.isWorktreeDirty).toHaveBeenCalledTimes(1);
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

	it("notifies about merged PR Review tasks on the first 60-second poll", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-colleague",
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
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", {
			taskId: task.id,
			projectId: project.id,
			taskTitle: task.title,
			branchName: "dev3/task-test",
			fingerprint: "v1:dev3/task-test:abc123",
			subject: buildTaskDialogSubject(task, project),
		});
	});

	it.each([
		["manual task flag", { manualCompletion: true }, undefined, false],
		["global setting", {}, { suggestCompletingTasksAfterMerge: false }, true],
	])("emits the expected notice-only merge event for %s", async (_name, taskOverrides, settingsOverride, shouldNotify) => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			...taskOverrides,
		});
		const push = vi.fn();
		if (settingsOverride) {
			vi.mocked(loadSettings).mockResolvedValue({
				updateChannel: "stable",
				taskSortOrder: "oldest-first",
				...settingsOverride,
			} as GlobalSettings);
		}

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({
			taskId: task.id,
			shouldPrompt: false,
			shouldNotify,
		}));
		expect(data.updateTask).not.toHaveBeenCalled();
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

	it("offers completion again once the reopened task merges new work", async () => {
		const project = makeProject();
		const dismissedAt = new Date().toISOString();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			// Dismissed for the head the task was reopened on; HEAD has moved since.
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:oldhead",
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

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({
			taskId: task.id,
			fingerprint: "v1:dev3/task-test:abc123",
		}));
	});

	it("compares PR-review tasks against the project base branch, not the reviewed branch itself", async () => {
		// PR-review tasks are created from an existing branch; deriveTaskBaseBranch
		// sets their baseBranch to that same branch. Comparing the branch against
		// origin/<itself> is trivially "merged" and produced a false prompt. The
		// poller must instead compare against the project's real base branch.
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			status: "review-by-colleague",
			worktreePath: "/tmp/test-worktree",
			baseBranch: "fix/deepseek-reasoning-dsml-recovery",
			branchName: "fix/deepseek-reasoning-dsml-recovery",
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("fix/deepseek-reasoning-dsml-recovery");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		// Not merged into the real base — no prompt.
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		expect(git.isContentMergedInto).toHaveBeenCalledWith(
			"/tmp/test-worktree",
			"origin/main",
			project,
		);
	});

	it("still notifies a PR-review task when its branch is genuinely merged into the project base", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			status: "review-by-colleague",
			worktreePath: "/tmp/test-worktree",
			baseBranch: "fix/deepseek-reasoning-dsml-recovery",
			branchName: "fix/deepseek-reasoning-dsml-recovery",
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("fix/deepseek-reasoning-dsml-recovery");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		// Merged into origin/main — the reviewed PR actually landed.
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(git.isContentMergedInto).toHaveBeenCalledWith(
			"/tmp/test-worktree",
			"origin/main",
			project,
		);
		expect(push).toHaveBeenCalledWith("branchMerged", {
			taskId: task.id,
			projectId: project.id,
			taskTitle: task.title,
			branchName: "fix/deepseek-reasoning-dsml-recovery",
			fingerprint: "v1:fix/deepseek-reasoning-dsml-recovery:abc123",
			subject: buildTaskDialogSubject(task, project),
		});
	});

	it("skips merge detection when the task branch is the project base branch itself", async () => {
		const project = makeProject({ defaultBaseBranch: "main" });
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			baseBranch: "main",
			branchName: "main",
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("main");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		expect(git.isContentMergedInto).not.toHaveBeenCalled();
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

		it("offers completion naming the reviewed PR once it merged", async () => {
			const task = reviewTask();
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({
				taskId: task.id,
				branchName: "#2672 Hold the wall deadline",
				fingerprint: `v1:${REVIEW_BRANCH}:abc123:pr2672`,
			}));
		});

		it("offers nothing when the reviewed PR was closed without merging", async () => {
			const task = reviewTask();
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("CLOSED"));
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		});

		// Under the old code a user could answer "not now" to the premature offer.
		// The review branch's HEAD never moves, so that answer must not also silence
		// the real offer once the PR merges.
		it("still offers once the PR merged when the premature offer was dismissed", async () => {
			const dismissedAt = new Date().toISOString();
			const task = reviewTask({
				mergeCompletionPrompt: { fingerprint: `v1:${REVIEW_BRANCH}:abc123`, promptedAt: dismissedAt, dismissedAt, precise: true },
			});
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ branchName: "#2672 Hold the wall deadline" }));
		});

		// A `--branch` takeover can carry commits the PR never got: the PR merging
		// does not deliver them, so its own branch decides like any other task's.
		it("lets the branch decide once the task has commits the PR does not", async () => {
			const task = reviewTask();
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			vi.mocked(git.isRefMergedInto).mockResolvedValue(false);
			vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
			vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(false);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(git.isContentMergedInto).toHaveBeenCalled();
			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
		});

		it("offers nothing while GitHub gives no answer about the PR", async () => {
			const task = reviewTask();
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
			expect(git.isContentMergedInto).not.toHaveBeenCalled();
		});

		it("keeps the branch checks for a review task with no linked PR", async () => {
			const task = reviewTask({ reviewedPr: null });
			const push = vi.fn();
			mockEmptyBranchThatLooksMerged(task);
			setPushMessage(push);

			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);

			expect(github.getPullRequestSnapshot).not.toHaveBeenCalled();
			expect(git.isContentMergedInto).toHaveBeenCalled();
			expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ branchName: REVIEW_BRANCH }));
		});
	});

	it("notifies about merged Has Questions tasks on the first 60-second poll", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "task-user-questions",
			status: "user-questions",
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
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", {
			taskId: task.id,
			projectId: project.id,
			taskTitle: task.title,
			branchName: "dev3/task-test",
			fingerprint: "v1:dev3/task-test:abc123",
			subject: buildTaskDialogSubject(task, project),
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

	it("notifies again when the task branch head changes", async () => {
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
		vi.mocked(git.getHeadSha).mockResolvedValue("def456");
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", {
			taskId: task.id,
			projectId: project.id,
			taskTitle: task.title,
			branchName: "dev3/task-test",
			fingerprint: "v1:dev3/task-test:def456",
			subject: buildTaskDialogSubject(task, project),
		});
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, {
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:def456",
				promptedAt: expect.any(String),
				dismissedAt: null,
				precise: true,
			},
		});
	});

	it("suppresses fallback fingerprints for one hour", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: {
				fingerprint: "fallback:dev3/task-test",
				promptedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
				dismissedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
				precise: false,
			},
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(0);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		vi.mocked(git.getHeadSha).mockResolvedValue(null);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	it("does not notify about merged AI Review tasks", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-ai",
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
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).not.toHaveBeenCalled();
		expect(git.isContentMergedInto).not.toHaveBeenCalled();
	});

	it("re-prompts a precise prompt that was reserved over an hour ago but never answered", async () => {
		// App restart / undelivered push leaves promptedAt set with dismissedAt
		// null — the popup was lost and must come back, not be muted forever.
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:abc123",
				promptedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
				dismissedAt: null,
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

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({
			taskId: task.id,
			fingerprint: "v1:dev3/task-test:abc123",
		}));
	});

	it("re-prompts a recently-reserved unanswered prompt, but only once per session (in-memory throttle)", async () => {
		// Option B: an unanswered prompt (dismissedAt null) is never time-muted —
		// even one reserved 30 min ago must re-offer completion when the task is
		// eligible (e.g. it flipped to in-progress and back to review-by-user).
		// The in-memory reservation still prevents the 60s poller from re-pushing
		// every tick within the same session.
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:abc123",
				promptedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
				dismissedAt: null,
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

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({
			taskId: task.id,
			fingerprint: "v1:dev3/task-test:abc123",
		}));

		// Second tick without any status change: the in-memory reservation
		// throttles the re-push, so the user is not spammed every minute.
		await vi.advanceTimersByTimeAsync(60_000);
		expect(push.mock.calls.filter((c) => c[0] === "branchMerged")).toHaveLength(1);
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

	it("checks suppression before running expensive merge detection for dismissed prompts", async () => {
		// Dismissed tasks must not burn git/gh calls on every 60s tick.
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			mergeCompletionPrompt: {
				fingerprint: "v1:dev3/task-test:abc123",
				promptedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
				dismissedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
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

		expect(git.isContentMergedInto).not.toHaveBeenCalled();
		expect(git.getUnpushedCount).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalledWith("branchMerged", expect.anything());
	});

	it("falls back to the GitHub merged-PR check when the remote branch is gone (unpushed === -1)", async () => {
		// delete_branch_on_merge prunes origin/<branch> after the PR lands;
		// getUnpushedCount then returns -1 and the merged task was silently skipped.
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
		vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(git.isBranchMergedViaGitHubPR).toHaveBeenCalledWith("/tmp/test-worktree", project);
		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({
			taskId: task.id,
			fingerprint: "v1:dev3/task-test:abc123",
		}));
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

	// A local-only project never pushes, so origin/<branch> is absent for every
	// task — the PR proof can never fire there. The local merge check is the only
	// thing that can, and it is safe now that a branch with no commits of its own
	// no longer reads as merged.
	it("prompts when the remote branch is gone but the branch was merged locally", async () => {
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
		vi.mocked(git.isContentMergedInto).mockResolvedValue(true);
		vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(false);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ taskId: task.id }));
	});

	it("prompts when the remote branch is gone and the task's own PR merged, even though HEAD moved off the PR head (squash + rebase)", async () => {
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
		vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(false);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 4, baseUnreachable: false });
		vi.mocked(github.isPullRequestMerged).mockResolvedValue(true);
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ taskId: task.id }));
	});

	it("trusts the saved merged PR of this branch without asking GitHub", async () => {
		const project = makeProject();
		const task = makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/test-worktree",
			branchName: "dev3/task-test",
			prNumber: 1077,
			prUrl: "https://gh/pr/1077",
			prStatusCache: {
				number: 1077, url: "https://gh/pr/1077", ciStatus: null, reviewState: null, unresolvedCount: 0,
				mergeState: { mergeable: "UNKNOWN", status: "UNKNOWN", state: "MERGED" }, checks: [], prTitle: "PR", isDraft: false,
				headRefName: "dev3/task-test", cachedAt: "2026-09-28T00:00:00.000Z",
			},
		});
		const push = vi.fn();

		vi.mocked(data.loadProjects).mockResolvedValue([project]);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.fetchOrigin).mockResolvedValue(true);
		vi.mocked(git.getCurrentBranch).mockResolvedValue("dev3/task-test");
		vi.mocked(git.getUnpushedCount).mockResolvedValue(-1);
		vi.mocked(git.isContentMergedInto).mockResolvedValue(false);
		vi.mocked(git.isBranchMergedViaGitHubPR).mockResolvedValue(false);
		vi.mocked(git.getBranchStatus).mockResolvedValue({ ahead: 0, behind: 4, baseUnreachable: false });
		vi.mocked(github.isPullRequestMerged).mockClear();
		vi.mocked(git.isBranchMergedViaGitHubPR).mockClear();
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(github.isPullRequestMerged).not.toHaveBeenCalled();
		expect(git.isBranchMergedViaGitHubPR).not.toHaveBeenCalled();
		expect(push).toHaveBeenCalledWith("branchMerged", expect.objectContaining({ taskId: task.id }));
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

	it("re-prompts in the same session when an unanswered in-memory reservation expires", async () => {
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
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(push).toHaveBeenCalledTimes(1);

		// loadTasks keeps returning the task without persisted prompt state,
		// so only the in-memory reservation suppresses re-prompts here.
		await vi.advanceTimersByTimeAsync(62 * 60_000);
		expect(push).toHaveBeenCalledTimes(2);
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

	it("returns an unanswered offer whose head is still the merged one", async () => {
		const task = offeredTask();
		await reserve(task);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		const offers = await handlers.listPendingMergeOffers();
		expect(offers).toEqual([expect.objectContaining({ taskId: task.id, projectId: project.id, branchName: "dev3/task-test", fingerprint: FINGERPRINT })]);
	});

	it("drops the offer once new commits move the head", async () => {
		const task = offeredTask();
		await reserve(task);
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		vi.mocked(git.getHeadSha).mockResolvedValue("def456");
		expect(await handlers.listPendingMergeOffers()).toEqual([]);
	});

	it("drops a dismissed offer", async () => {
		const dismissed = offeredTask({ mergeCompletionPrompt: { fingerprint: FINGERPRINT, promptedAt: "2026-06-01T08:00:00.000Z", dismissedAt: "2026-06-01T08:01:00.000Z", precise: true } });
		await reserve(dismissed);
		vi.mocked(data.loadTasks).mockResolvedValue([dismissed]);
		expect(await handlers.listPendingMergeOffers()).toEqual([]);
	});

	// A lifecycle move or an app restart clears the in-memory reservation; the
	// persisted, undismissed prompt still waits for the user and must come back.
	it("returns an unanswered offer the poller has not reserved in this run", async () => {
		_resetMergePollerState();
		vi.mocked(data.loadTasks).mockResolvedValue([offeredTask()]);
		expect(await handlers.listPendingMergeOffers()).toEqual([expect.objectContaining({ fingerprint: FINGERPRINT })]);
	});

	it("returns nothing for a manually or self-completed task or with merge offers turned off", async () => {
		const manual = offeredTask({ manualCompletion: true });
		await reserve(manual);
		vi.mocked(data.loadTasks).mockResolvedValue([manual]);
		expect(await handlers.listPendingMergeOffers()).toEqual([]);

		const selfCompleting = offeredTask({ selfCompletion: true });
		await reserve(selfCompleting);
		vi.mocked(data.loadTasks).mockResolvedValue([selfCompleting]);
		expect(await handlers.listPendingMergeOffers()).toEqual([]);

		vi.mocked(loadSettings).mockResolvedValue({ updateChannel: "stable", taskSortOrder: "oldest-first", suggestCompletingTasksAfterMerge: false } as any);
		vi.mocked(data.loadTasks).mockResolvedValue([offeredTask()]);
		expect(await handlers.listPendingMergeOffers()).toEqual([]);
	});
	describe("for a review task", () => {
		const REVIEW_FINGERPRINT = `${FINGERPRINT}:pr2672`;
		const reviewOffer = (fingerprint = REVIEW_FINGERPRINT) => offeredTask({
			taskType: "pr-review",
			foreignCode: true,
			reviewedPr: { number: 2672, url: "https://github.com/o/r/pull/2672" },
			mergeCompletionPrompt: { fingerprint, promptedAt: "2026-06-01T08:00:00.000Z", dismissedAt: null, precise: true },
		});
		const prState = (state: string) => ({ state, headRefName: "fix/x", title: "Fix x", headRefOid: "abc123" });
		beforeEach(() => {
			vi.mocked(git.isRefMergedInto).mockResolvedValue(true);
		});
		afterEach(() => {
			vi.mocked(github.getPullRequestSnapshot).mockReset().mockResolvedValue(null);
			vi.mocked(git.isRefMergedInto).mockReset().mockResolvedValue(false);
		});

		it("withdraws an offer while the reviewed PR is not merged", async () => {
			vi.mocked(data.loadTasks).mockResolvedValue([reviewOffer()]);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("OPEN"));
			expect(await handlers.listPendingMergeOffers()).toEqual([]);
		});

		it("returns the offer naming the reviewed PR once it merged", async () => {
			vi.mocked(data.loadTasks).mockResolvedValue([reviewOffer()]);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));
			expect(await handlers.listPendingMergeOffers()).toEqual([expect.objectContaining({ branchName: "#2672 Fix x", fingerprint: REVIEW_FINGERPRINT })]);
		});

		// Older versions stored the offer for the empty review branch itself.
		it("withdraws an offer stored for the review branch before the fix", async () => {
			vi.mocked(data.loadTasks).mockResolvedValue([reviewOffer(FINGERPRINT)]);
			vi.mocked(github.getPullRequestSnapshot).mockResolvedValue(prState("MERGED"));
			expect(await handlers.listPendingMergeOffers()).toEqual([]);
		});

		it("asks GitHub about every pending review offer at once", async () => {
			const tasks = [reviewOffer(), { ...reviewOffer(), id: "task-2" }, { ...reviewOffer(), id: "task-3" }];
			vi.mocked(data.loadTasks).mockResolvedValue(tasks);
			let inFlight = 0;
			let peak = 0;
			vi.mocked(github.getPullRequestSnapshot).mockImplementation(async () => {
				peak = Math.max(peak, ++inFlight);
				await new Promise((resolve) => setTimeout(resolve, 5));
				inFlight--;
				return prState("MERGED");
			});
			expect(await handlers.listPendingMergeOffers()).toHaveLength(3);
			expect(peak).toBe(3);
		});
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

	it("suppresses a dismissed precise head on a normal (non-forced) check", async () => {
		vi.mocked(data.getTask).mockResolvedValue(dismissedTask());
		const res = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
		});
		expect(res.shouldPrompt).toBe(false);
		expect(data.updateTask).not.toHaveBeenCalled();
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

	it("keeps the offer back while a watching agent handles the merge, without reserving, and force bypasses it", async () => {
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ status: "review-by-user" }));
		vi.mocked(mergeOfferHeld).mockReturnValue(true);
		const params = { taskId: "task-1", projectId: "proj-1", fingerprint: FINGERPRINT };

		expect(await handlers.prepareMergeCompletionPrompt(params)).toEqual({ shouldPrompt: false, shouldNotify: false, fingerprint: FINGERPRINT });
		expect(data.updateTask).not.toHaveBeenCalled();

		vi.mocked(mergeOfferHeld).mockReturnValue(false);
		expect((await handlers.prepareMergeCompletionPrompt(params)).shouldPrompt).toBe(true);

		vi.mocked(mergeOfferHeld).mockReturnValue(true);
		expect((await handlers.prepareMergeCompletionPrompt({ ...params, force: true })).shouldPrompt).toBe(true);
	});

	it("force bypasses the in-memory reservation that mutes back-to-back non-forced checks", async () => {
		// A fresh, never-dismissed merged head.
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ status: "review-by-user" }));

		const first = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
		});
		expect(first.shouldPrompt).toBe(true);

		// A second non-forced check is throttled by the in-memory reservation.
		const second = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
		});
		expect(second.shouldPrompt).toBe(false);

		// Forcing it re-offers despite the reservation.
		const forced = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
			force: true,
		});
		expect(forced.shouldPrompt).toBe(true);
	});

	it("returns a notice-only decision for a manually completed task", async () => {
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ manualCompletion: true }));
		const first = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
		});
		const second = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
		});

		expect(first).toEqual({ shouldPrompt: false, shouldNotify: false, fingerprint: FINGERPRINT });
		expect(second).toEqual({ shouldPrompt: false, shouldNotify: false, fingerprint: FINGERPRINT });
		expect(data.updateTask).not.toHaveBeenCalled();
	});

	it("returns a notice-only decision when the global suggestion is off", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			updateChannel: "stable",
			taskSortOrder: "oldest-first",
			suggestCompletingTasksAfterMerge: false,
		} as GlobalSettings);
		vi.mocked(data.getTask).mockResolvedValue(makeTask());

		const result = await handlers.prepareMergeCompletionPrompt({
			taskId: "task-1",
			projectId: "proj-1",
			fingerprint: FINGERPRINT,
		});

		expect(result).toEqual({ shouldPrompt: false, shouldNotify: true, fingerprint: FINGERPRINT });
	});
});

describe("dismissMergeCompletionPrompt broadcast", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		_resetMergePollerState();
	});

	afterEach(() => {
		_resetMergePollerState();
	});

	it("broadcasts mergePromptResolved so other clients close their open dialog", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-user", branchName: "dev3/task-test" });
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockImplementation(async (_p: Project, _id: string, patch: Partial<Task>) => makeTask(patch));
		setPushMessage(push);

		await handlers.dismissMergeCompletionPrompt({
			taskId: task.id,
			projectId: project.id,
			fingerprint: "v1:dev3/task-test:abc123",
		});

		expect(push).toHaveBeenCalledWith("mergePromptResolved", {
			taskId: task.id,
			projectId: project.id,
			fingerprint: "v1:dev3/task-test:abc123",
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

	it("opts the task in to self-completion when the agent becomes the owner", async () => {
		expect(await ownerPatch(makeTask(), "agent")).toEqual(expect.objectContaining({ selfCompletion: true }));
	});

	it("withdraws the opt-in when the user takes completion back", async () => {
		expect(await ownerPatch(makeTask({ selfCompletion: true }), "user")).toEqual(
			expect.objectContaining({ selfCompletion: false, manualCompletion: true }),
		);
	});
});

describe("setTaskManualCompletion", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		_resetMergePollerState();
	});

	it("persists the task policy and broadcasts the task update", async () => {
		const project = makeProject();
		const task = makeTask({ manualCompletion: false });
		const updated = { ...task, manualCompletion: true, mergeCompletionPrompt: null };
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(data.updateTask).mockResolvedValue(updated);
		setPushMessage(push);

		const result = await handlers.setTaskManualCompletion({
			taskId: task.id,
			projectId: project.id,
			manualCompletion: true,
		});

		expect(result).toEqual(updated);
		// No stored merge prompt to reset, so the patch carries only the policy.
		expect(data.updateTask).toHaveBeenCalledWith(project, task.id, { manualCompletion: true });
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task: updated });
		expect(push).not.toHaveBeenCalledWith("manualCompletionChanged", expect.anything());
	});
});

describe("startPRDetectionPoller / stopPRDetectionPoller", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		stopPRDetectionPoller();
		_resetPRPollerState();
		_setScheduleRandomForTest(() => 0);
	});

	afterEach(() => {
		stopPRDetectionPoller();
		_resetPRPollerState();
		vi.useRealTimers();
	});

	it("can be stopped after starting", () => {
		startPRDetectionPoller();
		stopPRDetectionPoller();
	});

	it("stopPRDetectionPoller is a no-op when not started", () => {
		stopPRDetectionPoller();
	});

	it("does not stack intervals when called multiple times", () => {
		const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
		const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

		startPRDetectionPoller();
		startPRDetectionPoller();
		startPRDetectionPoller();

		expect(setIntervalSpy).toHaveBeenCalledTimes(3);
		expect(clearIntervalSpy).toHaveBeenCalledTimes(2);

		setIntervalSpy.mockRestore();
		clearIntervalSpy.mockRestore();
	});
});

// ================================================================
// renameBuiltinColumn
// ================================================================

describe("renameBuiltinColumn", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("sets a custom label for a built-in status", async () => {
		const project = makeProject();
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.renameBuiltinColumn({ projectId: "proj-1", status: "todo", name: "Backlog" });

		expect(result.customStatusLabels).toEqual({ todo: "Backlog" });
	});

	it("clears a custom label when name is null", async () => {
		const project = makeProject({ customStatusLabels: { todo: "Backlog" } });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.renameBuiltinColumn({ projectId: "proj-1", status: "todo", name: null });
		expect(result.customStatusLabels).toBeUndefined();
	});

	it("clears a custom label when name is empty string", async () => {
		const project = makeProject({ customStatusLabels: { todo: "Backlog", "in-progress": "Doing" } });
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.renameBuiltinColumn({ projectId: "proj-1", status: "todo", name: "" });
		expect(result.customStatusLabels).toEqual({ "in-progress": "Doing" });
	});

	it("trims whitespace from the custom name", async () => {
		const project = makeProject();
		vi.mocked(data.updateProjectWith).mockImplementation(async (_projectId, mutator) => {
			const { updates, result } = await mutator(project);
			return { project: { ...project, ...updates }, result };
		});

		const result = await handlers.renameBuiltinColumn({ projectId: "proj-1", status: "todo", name: "  Backlog  " });
		expect(result.customStatusLabels).toEqual({ todo: "Backlog" });
	});
});

// ---- resolveBinaryPath ----

describe("resolveBinaryPath", () => {
	beforeEach(() => {
		mockSpawnSync.mockReset();
		vi.mocked(existsSync).mockReset().mockReturnValue(false);
		vi.mocked(statSync).mockReset().mockReturnValue({ isFile: () => true, mode: 0o755 } as any);
		vi.mocked(accessSync).mockReset().mockImplementation(() => undefined);
	});

	it("returns custom path when it exists", () => {
		vi.mocked(existsSync).mockReturnValue(true);
		const result = resolveBinaryPath("claude", "/custom/bin/claude");
		expect(result.resolvedPath).toBe("/custom/bin/claude");
		expect(result.customPathError).toBe(false);
	});

	it("returns customPathError when custom path does not exist", () => {
		vi.mocked(existsSync).mockReturnValue(false);
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		const result = resolveBinaryPath("claude", "/bad/path/claude");
		expect(result.customPathError).toBe(true);
		expect(result.resolvedPath).toBeUndefined();
	});

	it("rejects an existing directory configured as a custom binary path", () => {
		vi.mocked(existsSync).mockReturnValue(true);
		vi.mocked(statSync).mockReturnValue({ isDirectory: () => true, isFile: () => false, size: 0 } as any);
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });

		const result = resolveBinaryPath("tmux", "/Users/tester");

		expect(result.customPathError).toBe(true);
		expect(result.resolvedPath).toBeUndefined();
	});

	it("finds binary via which when no custom path", () => {
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/usr/local/bin/claude") });
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/usr/local/bin/claude");
		const result = resolveBinaryPath("claude");
		expect(result.resolvedPath).toBe("/usr/local/bin/claude");
		expect(result.customPathError).toBe(false);
	});

	it("finds binary via fallback paths when which fails", () => {
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		vi.mocked(existsSync).mockImplementation((path: any) => {
			return path === "/opt/homebrew/bin/claude";
		});
		const result = resolveBinaryPath("claude");
		expect(result.resolvedPath).toBe("/opt/homebrew/bin/claude");
	});

	it("returns undefined when binary not found anywhere", () => {
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		vi.mocked(existsSync).mockReturnValue(false);
		const result = resolveBinaryPath("nonexistent-binary");
		expect(result.resolvedPath).toBeUndefined();
		expect(result.customPathError).toBe(false);
	});

	it("prefers custom path over which", () => {
		vi.mocked(existsSync).mockReturnValue(true);
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/usr/bin/claude") });
		const result = resolveBinaryPath("claude", "/my/custom/claude");
		expect(result.resolvedPath).toBe("/my/custom/claude");
	});

	it("prefers an existing vendored path over which", () => {
		vi.mocked(existsSync).mockImplementation((path: any) => path === "/opt/homebrew/opt/tmux@3.6/bin/tmux");
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/opt/homebrew/bin/tmux") });
		const result = resolveBinaryPath("tmux", undefined, ["/opt/homebrew/opt/tmux@3.6/bin/tmux"]);
		expect(result.resolvedPath).toBe("/opt/homebrew/opt/tmux@3.6/bin/tmux");
	});

	it("prefers custom path over vendored paths", () => {
		vi.mocked(existsSync).mockReturnValue(true);
		const result = resolveBinaryPath("tmux", "/my/custom/tmux", ["/opt/homebrew/opt/tmux@3.6/bin/tmux"]);
		expect(result.resolvedPath).toBe("/my/custom/tmux");
	});

	it("falls through to which when no vendored path exists", () => {
		vi.mocked(existsSync).mockImplementation((p) => String(p) === "/opt/homebrew/bin/tmux");
		mockSpawnSync.mockReturnValue({ exitCode: 0, stdout: new TextEncoder().encode("/opt/homebrew/bin/tmux") });
		const result = resolveBinaryPath("tmux", undefined, ["/opt/homebrew/opt/tmux@3.6/bin/tmux"]);
		expect(result.resolvedPath).toBe("/opt/homebrew/bin/tmux");
	});
});

// ---- bundledTmuxCandidates (decisions/137) ----

describe("bundledTmuxCandidates", () => {
	it("maps the app-bundle layout: Contents/MacOS → Resources/app/tmux/tmux", () => {
		const candidates = bundledTmuxCandidates("darwin", "/Applications/dev-3.0.app/Contents/MacOS");
		expect(candidates).toContain("/Applications/dev-3.0.app/Contents/Resources/app/tmux/tmux");
	});

	it("maps the CLI tarball/libexec layout: tmux/tmux next to the binary", () => {
		const candidates = bundledTmuxCandidates("darwin", "/opt/homebrew/Cellar/dev3/1.36.0/libexec");
		expect(candidates).toContain("/opt/homebrew/Cellar/dev3/1.36.0/libexec/tmux/tmux");
	});

	it("returns nothing on non-macOS platforms", () => {
		expect(bundledTmuxCandidates("linux", "/usr/lib/dev3")).toEqual([]);
	});

	it("returns nothing when the real exec dir is unknown", () => {
		expect(bundledTmuxCandidates("darwin", undefined)).toEqual([]);
	});
});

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

	it("returns availability for all agents", async () => {
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });
		const results = await handlers.checkAgentAvailability();
		expect(results).toHaveLength(4);
		expect(results[0].agentId).toBe("builtin-claude");
		expect(results[0].installed).toBe(false);
		expect(results[0].installCommand).toBe("brew install claude-code");
	});

	it("detects installed agent via which", async () => {
		vi.mocked(existsSync).mockImplementation((path) => String(path) === "/usr/local/bin/claude");
		mockSpawnSync.mockImplementation((args: string[]) => {
			if (args[0] === "which" && args[1] === "claude") {
				return { exitCode: 0, stdout: new TextEncoder().encode("/usr/local/bin/claude") };
			}
			return { exitCode: 1, stdout: null };
		});
		const results = await handlers.checkAgentAvailability();
		const claude = results.find((r) => r.agentId === "builtin-claude");
		expect(claude?.installed).toBe(true);
		expect(claude?.resolvedPath).toBe("/usr/local/bin/claude");
	});

	it("uses saved custom path for agent", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentBinaryPaths: { "builtin-codex": "/custom/codex" },
		});
		vi.mocked(existsSync).mockImplementation((path: any) => path === "/custom/codex");
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });

		const results = await handlers.checkAgentAvailability();
		const codex = results.find((r) => r.agentId === "builtin-codex");
		expect(codex?.installed).toBe(true);
		expect(codex?.resolvedPath).toBe("/custom/codex");
	});

	it("auto-saves resolved paths when found", async () => {
		vi.mocked(existsSync).mockImplementation((path) => String(path) === "/opt/homebrew/bin/claude");
		mockSpawnSync.mockImplementation((args: string[]) => {
			if (args[0] === "which" && args[1] === "claude") {
				return { exitCode: 0, stdout: new TextEncoder().encode("/opt/homebrew/bin/claude") };
			}
			return { exitCode: 1, stdout: null };
		});

		await handlers.checkAgentAvailability();
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			agentBinaryPaths: expect.objectContaining({ "builtin-claude": "/opt/homebrew/bin/claude" }),
		}));
	});

	it("ignores a saved path once the base command was edited to another binary", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude-codex", isDefault: true, configurations: [] },
		] as any);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentBinaryPaths: { "builtin-claude": "/usr/local/bin/claude" },
		});
		vi.mocked(existsSync).mockImplementation((path) => String(path) === "/usr/local/bin/claude");
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });

		const results = await handlers.checkAgentAvailability();
		const claude = results.find((r) => r.agentId === "builtin-claude");
		expect(claude?.installed).toBe(false);
		expect(claude?.resolvedPath).toBeUndefined();
		expect(claude?.customPathError).toBe(false);
	});

	it("keeps a user-chosen path whose file name differs from the base command", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude", isDefault: true, configurations: [] },
		] as any);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentCustomBinaryPaths: { "builtin-claude": "/opt/wrappers/claude-wrapper" },
		});
		vi.mocked(existsSync).mockImplementation((path) => String(path) === "/opt/wrappers/claude-wrapper");
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });

		const results = await handlers.checkAgentAvailability();
		const claude = results.find((r) => r.agentId === "builtin-claude");
		expect(claude?.installed).toBe(true);
		expect(claude?.resolvedPath).toBe("/opt/wrappers/claude-wrapper");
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

	it("reports a gone pre-strict custom path as stale, not broken, and finds the CLI on PATH", async () => {
		vi.mocked(agents.getAllAgents).mockResolvedValue([
			{ id: "builtin-claude", name: "Claude", baseCommand: "claude", isDefault: true, configurations: [] },
		] as any);
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentCustomBinaryPaths: { "builtin-claude": "/old/nvm/bin/claude" },
			agentBinaryPaths: { "builtin-claude": "/old/nvm/bin/claude" },
		});
		vi.mocked(existsSync).mockImplementation((path) => String(path) === "/usr/local/bin/claude");
		mockSpawnSync.mockImplementation((args: string[]) => {
			if (args[0] === "which" && args[1] === "claude") {
				return { exitCode: 0, stdout: new TextEncoder().encode("/usr/local/bin/claude") };
			}
			return { exitCode: 1, stdout: null };
		});

		const claude = (await handlers.checkAgentAvailability()).find((r) => r.agentId === "builtin-claude");
		expect(claude).toMatchObject({ installed: true, resolvedPath: "/usr/local/bin/claude", customPathError: false, customPathStale: true, customPath: "/old/nvm/bin/claude" });
	});

	it("reports customPathError when saved path no longer exists", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentBinaryPaths: { "builtin-claude": "/deleted/path/claude" },
		});
		vi.mocked(existsSync).mockReturnValue(false);
		mockSpawnSync.mockReturnValue({ exitCode: 1, stdout: null });

		const results = await handlers.checkAgentAvailability();
		const claude = results.find((r) => r.agentId === "builtin-claude");
		expect(claude?.installed).toBe(false);
		expect(claude?.customPathError).toBe(true);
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

	it("saves the binary path for an agent", async () => {
		await handlers.setAgentBinaryPath({ agentId: "builtin-claude", path: "/usr/local/bin/claude" });
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			agentBinaryPaths: { "builtin-claude": "/usr/local/bin/claude" },
		}));
	});

	it("records the path as user-chosen and strict, not only as a cache entry", async () => {
		await handlers.setAgentBinaryPath({ agentId: "builtin-claude", path: "/opt/wrappers/claude-wrapper" });
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			agentCustomBinaryPaths: { "builtin-claude": "/opt/wrappers/claude-wrapper" },
			strictAgentCustomBinaryPaths: { "builtin-claude": "/opt/wrappers/claude-wrapper" },
		}));
	});

	it("throws when path does not exist", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		await expect(handlers.setAgentBinaryPath({ agentId: "builtin-claude", path: "/bad/path" }))
			.rejects.toThrow("File not found");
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

	it("keeps an auto-found cache path that differs from the custom one", async () => {
		vi.mocked(loadSettings).mockResolvedValue({
			defaultAgentId: "builtin-claude",
			defaultConfigId: "claude-default",
			taskSortOrder: "oldest-first",
			updateChannel: "stable",
			agentCustomBinaryPaths: { "builtin-claude": "/opt/w/claude" },
			agentBinaryPaths: { "builtin-claude": "/usr/local/bin/claude" },
		});
		vi.mocked(saveSettings).mockClear();
		await handlers.clearAgentBinaryPath({ agentId: "builtin-claude" });
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({
			agentCustomBinaryPaths: {},
			agentBinaryPaths: { "builtin-claude": "/usr/local/bin/claude" },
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

	it("uses DEFAULT_REVIEW_PROMPT when builtinColumnAgents is absent", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });

		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude",
			"claude-auto-opus56-xhigh",
			expect.objectContaining({
				taskDescription: expect.stringContaining("Review all changes on this branch"),
			}),
			expect.anything(),
		);
	});

	it.each([
		["EU, never configured", "eu", undefined, "claude-auto-opus5-xhigh"],
		["Japan, never configured", "jp", undefined, "claude-auto-opus48-xhigh"],
		["US, never configured", "us", undefined, "claude-auto-opus5-xhigh"],
		["EU, Opus 5.6 picked by hand", "eu", "claude-auto-opus56-xhigh", "claude-auto-opus56-xhigh"],
	] as const)("picks the AI Review preset for Bedrock: %s", async (_name, geo, configId, expected) => {
		mockedGetAllAgents.mockReturnValue(DEFAULT_AGENTS.map((a) => (a.id === "builtin-claude" ? { ...a, llmProvider: "bedrock", providerConfig: { bedrock: { geo } } } : a)));
		const project = makeProject(configId ? { builtinColumnAgents: { "review-by-ai": { agentId: "builtin-claude", configId, prompt: "" } } } : {});
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
		try {
			await triggerColumnAgentIfNeeded("review-by-ai", project, makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" }));
			expect(agents.resolveCommandForAgent).toHaveBeenCalledWith("builtin-claude", expected, expect.anything(), expect.anything());
		} finally {
			mockedGetAllAgents.mockReturnValue([]);
		}
	});

	it("uses custom prompt when provided", async () => {
		const customPrompt = "Custom review: check for security issues only";
		const project = makeProject({
			builtinColumnAgents: {
				"review-by-ai": { agentId: "builtin-claude", configId: "claude-bypass-sonnet", prompt: customPrompt },
			},
		});
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });

		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude",
			"claude-bypass-sonnet",
			expect.objectContaining({
				taskDescription: customPrompt,
			}),
			expect.anything(),
		);
	});

	it("adds the Codex hook-trust flag to a review agent", async () => {
		const project = makeProject({
			autoReviewEnabled: true,
			builtinColumnAgents: {
				"review-by-ai": { agentId: "builtin-codex", configId: "codex-default", prompt: "Review" },
			},
		});
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });
		const writeSpy = vi.spyOn(Bun, "write").mockResolvedValue(undefined as never);
		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
		vi.mocked(agents.resolveCommandForAgent).mockResolvedValueOnce({
			command: "codex 'Review'",
			agent: { id: "builtin-codex", name: "Codex", baseCommand: "codex", configurations: [], defaultConfigId: "" } as any,
			config: undefined,
			extraEnv: {},
			agentFamily: undefined,
			launchModel: undefined,
		});
		vi.mocked(setupAgentHooks).mockResolvedValueOnce({ flag: "--dangerously-bypass-hook-trust" });

		try {
			await triggerColumnAgentIfNeeded("review-by-ai", project, task);

			const scriptCall = privateScriptWrites().find(([path]) => path.endsWith("-col-agent.sh"));
			expect(scriptCall?.[1] ?? "").toContain("codex --dangerously-bypass-hook-trust 'Review'");
		} finally {
			writeSpy.mockRestore();
		}
	});

	it("defaults agentId and configId when config has empty values", async () => {
		const project = makeProject({
			builtinColumnAgents: {
				"review-by-ai": { agentId: "", configId: "", prompt: "" },
			},
		});
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });

		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		expect(agents.resolveCommandForAgent).toHaveBeenCalledWith(
			"builtin-claude",
			"claude-auto-opus56-xhigh",
			expect.anything(),
			expect.anything(),
		);
	});

	it("skips when builtinColumnAgents exists but review-by-ai key is absent", async () => {
		const project = makeProject({
			builtinColumnAgents: {},
		});
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });

		vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		expect(agents.resolveCommandForAgent).not.toHaveBeenCalled();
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

		it("opens a real native pane and touches no tmux at all", async () => {
			const before = mockSpawn.mock.calls.length;
			const project = makeProject();
			vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);

			await triggerColumnAgentIfNeeded("review-by-ai", project, nativeTask());

			const [, anchor, orientation, viewSpec] = mockNativePanes.splitNativeTaskPane.mock.calls[0] as any[];
			expect(anchor).toBe("pane-1");
			expect(orientation).toBe("horizontal");
			expect(viewSpec.launch.argv[0]).toContain("col-agent.sh");
			// The tmux client is real over the shared spawn mock, so "no tmux" is
			// provable at the process level: no tmux argv at all, hence no socket.
			expect(tmuxArgvSince(before)).toEqual([]);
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

		it("refuses to launch when the pane it closed is still present afterwards", async () => {
			const project = makeProject();
			vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
			const task = nativeTask();
			// Close resolves, but the pane set still lists it — a silent survivor.
			mockNativePanes.nativeTaskPaneCommands.mockResolvedValue([
				{ paneId: "pane-9", sessionId: "s9", command: ["/bin/bash", dev3TaskTempPath(task.id, "col-agent.sh")], shellPid: 3, alive: true },
			] as any);
			mockNativePanes.closeNativeTaskPane.mockResolvedValue({ sessionTornDown: false, state: null } as any);
			mockTaskWrites(task);
			const push = vi.fn();
			setPushMessage(push);

			await triggerColumnAgentIfNeeded("review-by-ai", project, task);

			expect(mockNativePanes.splitNativeTaskPane).not.toHaveBeenCalled();
			const payload = push.mock.calls.find((call) => call[0] === "columnAgentFailed")?.[1];
			expect(String(payload.error)).toContain("still present");
		});

		it("clears every duplicate pane a previous run left behind, not just the first", async () => {
			const project = makeProject();
			vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
			const task = nativeTask();
			const owned = new Set(["pane-8", "pane-9"]);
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

			expect(mockNativePanes.closeNativeTaskPane).toHaveBeenCalledWith(task.id, "pane-8");
			expect(mockNativePanes.closeNativeTaskPane).toHaveBeenCalledWith(task.id, "pane-9");
			expect(mockNativePanes.splitNativeTaskPane).toHaveBeenCalledTimes(1);
		});

		it("reports terminal-not-running instead of silently doing nothing when the terminal is down", async () => {
			const before = mockSpawn.mock.calls.length;
			const project = makeProject();
			vi.mocked(repoConfig.resolveProjectConfig).mockResolvedValue(project);
			mockNativePanes.nativeTaskPanesState.mockResolvedValue(null as any);
			mockTaskWrites(nativeTask());
			const push = vi.fn();
			setPushMessage(push);

			await triggerColumnAgentIfNeeded("review-by-ai", project, nativeTask());

			const payload = push.mock.calls.find((call) => call[0] === "columnAgentFailed")?.[1];
			expect(payload).toMatchObject({ reason: "terminal-not-running", movedTo: "review-by-user" });
			expect(tmuxArgvSince(before)).toEqual([]);
		});
	});

	it("keeps review-agent launch failure best-effort when its fallback move cannot persist", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("agent unavailable"));
		vi.mocked(data.updateTask).mockRejectedValueOnce(new Error("task write failed"));

		await expect(triggerColumnAgentIfNeeded("review-by-ai", project, task)).resolves.toBeUndefined();

		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			task.id,
			expect.objectContaining({
				status: "review-by-user",
				customColumnId: null,
				runtimeState: expect.objectContaining({ runtime: "running" }),
			}),
			{ ifStatus: "review-by-ai" },
		);
	});

	it("tells the user when the AI Review agent cannot launch, alongside the fallback move", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(new Error("boom: review agent missing"));
		mockTaskWrites(task);
		const push = vi.fn();
		setPushMessage(push);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		const payload = push.mock.calls.find((call) => call[0] === "columnAgentFailed")?.[1];
		expect(payload).toMatchObject({
			taskId: task.id,
			projectId: project.id,
			column: { kind: "builtin", status: "review-by-ai" },
			movedTo: "review-by-user",
		});
		expect(String(payload.error)).toContain("boom");
		// An unrecognised failure carries no reason code — the renderer then shows the
		// error string as diagnostics instead of claiming to know what happened.
		expect(payload.reason).toBeUndefined();
		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			task.id,
			expect.objectContaining({ status: "review-by-user", customColumnId: null }),
			{ ifStatus: "review-by-ai" },
		);
	});

	it("carries terminal-not-running as a structured reason so the toast can be localized", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });
		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(
			new AuxPaneUnavailableError("terminal-not-running"),
		);
		mockTaskWrites(task);
		const push = vi.fn();
		setPushMessage(push);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		const payload = push.mock.calls.find((call) => call[0] === "columnAgentFailed")?.[1];
		expect(payload).toMatchObject({
			column: { kind: "builtin", status: "review-by-ai" },
			reason: "terminal-not-running",
			movedTo: "review-by-user",
		});
	});

	it("falls back to review-by-user when review-agent configuration cannot resolve", async () => {
		const project = makeProject();
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/wt" });
		vi.mocked(repoConfig.resolveProjectConfig).mockRejectedValueOnce(new Error("invalid review config"));
		mockTaskWrites(task);

		await triggerColumnAgentIfNeeded("review-by-ai", project, task);

		expect(data.updateTask).toHaveBeenCalledWith(
			project,
			task.id,
			expect.objectContaining({ status: "review-by-user", customColumnId: null }),
			{ ifStatus: "review-by-ai" },
		);
	});

	it("notifies the user via pushMessage when a custom-column agent fails to launch", async () => {
		// Bug M7·Y: review-by-ai has a fallback path, but a custom-column agent
		// failure would previously leave the task silently parked with no agent
		// and no notification.
		const project = makeProject();
		const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
		const customColumn: any = {
			id: "col-1",
			name: "Security Review",
			color: "#abcdef",
			agentConfig: { agentId: "builtin-claude", configId: "claude-bypass-sonnet", prompt: "audit" },
		};

		vi.mocked(agents.resolveCommandForAgent).mockRejectedValueOnce(
			new Error("boom: agent binary missing"),
		);

		const push = vi.fn();
		setPushMessage(push);

		await triggerColumnAgentIfNeeded(customColumn.id, project, task, { customColumn });

		const events = push.mock.calls.map((c) => c[0]);
		expect(events).toContain("columnAgentFailed");
		const payload = push.mock.calls.find((c) => c[0] === "columnAgentFailed")?.[1];
		expect(payload).toMatchObject({
			taskId: task.id,
			projectId: project.id,
			column: { kind: "custom", name: "Security Review" },
		});
		expect(String(payload.error)).toContain("boom");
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

	it("skips notification when task is not watched", () => {
		const task = makeTask({ watched: false });
		notifyWatchedTaskStatusChange(task, "in-progress", "review-by-user", "MyProject");
		expect(Utils.showNotification).not.toHaveBeenCalled();
	});

	it("skips notification when watched is undefined", () => {
		const task = makeTask();
		notifyWatchedTaskStatusChange(task, "in-progress", "review-by-user", "MyProject");
		expect(Utils.showNotification).not.toHaveBeenCalled();
	});

	it("skips notification when old and new status are the same", () => {
		const task = makeTask({ watched: true });
		notifyWatchedTaskStatusChange(task, "in-progress", "in-progress", "MyProject");
		expect(Utils.showNotification).not.toHaveBeenCalled();
	});

	it.each([true, false])("shows the banner and never pushes task navigation (app foreground: %s)", (foreground) => {
		const push = vi.fn();
		setPushMessage(push);
		setAppForeground(foreground);
		const task = makeTask({ watched: true, projectId: "proj-nav" });
		notifyWatchedTaskStatusChange(task, "in-progress", "review-by-user", "MyProject");

		expect(Utils.showNotification).toHaveBeenCalledTimes(1);
		expect(push.mock.calls.map(([name]) => name)).toEqual(["webNotification"]);
		setPushMessage(() => {});
	});

	it("queues watched-task notifications until terminal focus ends", () => {
		const push = vi.fn();
		setPushMessage(push);
		setTerminalFocus(true);
		const task = makeTask({ watched: true, projectId: "proj-focus" });

		notifyWatchedTaskStatusChange(task, "in-progress", "review-by-user", "MyProject");

		expect(Utils.showNotification).not.toHaveBeenCalled();
		expect(push).not.toHaveBeenCalled();

		setTerminalFocus(false);

		expect(Utils.showNotification).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledWith("webNotification", expect.objectContaining({ taskId: task.id }));
	});
});

describe("dropQueuedAttention (dev3 attention --clear)", () => {
	afterEach(() => {
		setTerminalFocus(false);
		setPushMessage(() => {});
	});

	it("drops a task's queued badges so the flush cannot resurrect them", () => {
		const push = vi.fn();
		setPushMessage(push);
		setTerminalFocus(true);
		pushCliAttention({ taskId: "task-cleared", projectId: "proj-1", reason: "blocked" });
		pushCliAttention({ taskId: "task-cleared", projectId: "proj-1", reason: "second" });
		pushCliAttention({ taskId: "task-other", projectId: "proj-1", reason: "still waiting" });

		dropQueuedAttention("task-cleared");
		setTerminalFocus(false);

		expect(push).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledWith("cliAttention", expect.objectContaining({ taskId: "task-other" }));
	});
});

describe("dropQueuedAttentionReason (a closed question's badge)", () => {
	afterEach(() => {
		setTerminalFocus(false);
		setPushMessage(() => {});
	});

	it("drops only that task's queued badge with that reason", () => {
		const push = vi.fn();
		setPushMessage(push);
		setTerminalFocus(true);
		pushCliAttention({ taskId: "task-a", projectId: "proj-1", reason: "The agent asks: Which db?" });
		pushCliAttention({ taskId: "task-a", projectId: "proj-1", reason: "CI failed" });
		pushCliAttention({ taskId: "task-b", projectId: "proj-1", reason: "The agent asks: Which db?" });

		dropQueuedAttentionReason("task-a", "The agent asks: Which db?");
		setTerminalFocus(false);

		expect(push.mock.calls.map(([, payload]) => [payload.taskId, payload.reason])).toEqual([
			["task-a", "CI failed"],
			["task-b", "The agent asks: Which db?"],
		]);
	});
});

describe("dropQueuedQuestionsAttention (task left User questions)", () => {
	afterEach(() => {
		setTerminalFocus(false);
		setPushMessage(() => {});
	});

	it("a questions badge queued in Focus Mode is dropped once the task leaves User questions; other badges flush", async () => {
		const project = makeProject();
		const working = makeTask({ status: "in-progress" });
		const asking = { ...working, status: "user-questions" as const };
		const push = vi.fn();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(loadSettingsSync).mockReturnValue({} as any);
		setPushMessage(push);
		setTerminalFocus(true);

		vi.mocked(data.getTask).mockResolvedValue(working);
		vi.mocked(data.updateTask).mockResolvedValue(asking);
		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "user-questions" });
		pushCliAttention({ taskId: "task-1", projectId: "proj-1", reason: "blocked" });

		vi.mocked(data.getTask).mockResolvedValue(asking);
		vi.mocked(data.updateTask).mockResolvedValue(working);
		await handlers.moveTask({ taskId: "task-1", projectId: "proj-1", newStatus: "in-progress" });
		setTerminalFocus(false);

		const attention = push.mock.calls.filter(([message]) => message === "cliAttention").map(([, payload]) => payload);
		expect(attention).toEqual([{ taskId: "task-1", projectId: "proj-1", reason: "blocked" }]);
	});
});

describe("web notification push (remote/browser mode mirror)", () => {
	beforeEach(() => {
		vi.mocked(Utils.showNotification).mockClear();
		_resetWatchedNotificationState();
	});

	afterEach(() => {
		setPushMessage(() => {});
	});

	it("pushes webNotification alongside the native banner on a watched status change", () => {
		const push = vi.fn();
		setPushMessage(push);
		const task = makeTask({ watched: true, seq: 7, customTitle: "Fix bug", projectId: "proj-x" });
		notifyWatchedTaskStatusChange(task, "in-progress", "review-by-user", "MyProject");

		expect(push).toHaveBeenCalledWith("webNotification", {
			taskId: task.id,
			projectId: "proj-x",
			title: "#7 Fix bug",
			body: "In Progress → Review By User",
			level: "info",
			taskSeq: 7,
			taskTitle: "Fix bug",
			projectName: "MyProject",
		});
	});

	it("does not push when the status did not actually change", () => {
		const push = vi.fn();
		setPushMessage(push);
		const task = makeTask({ watched: true });
		notifyWatchedTaskStatusChange(task, "in-progress", "in-progress", "MyProject");
		expect(push).not.toHaveBeenCalled();
	});

	it("pushes webNotification for a CLI --desktop notification", () => {
		const push = vi.fn();
		setPushMessage(push);
		const task = makeTask({ seq: 3, customTitle: "Ship it", projectId: "proj-y" });
		notifyFromCliDesktop({ task, body: "build done", projectName: "MyProject" });

		expect(push).toHaveBeenCalledWith("webNotification", {
			taskId: task.id,
			projectId: "proj-y",
			title: "#3 Ship it",
			body: "build done",
			level: "info",
			taskSeq: 3,
			taskTitle: "Ship it",
			projectName: "MyProject",
		});
	});

	it("pushes webNotification for a watched task event", () => {
		const push = vi.fn();
		setPushMessage(push);
		const task = makeTask({ watched: true, seq: 9, customTitle: "CI run", projectId: "proj-z" });
		notifyWatchedTaskEvent(task, "CI passed", "MyProject");

		expect(push).toHaveBeenCalledWith("webNotification", expect.objectContaining({
			taskId: task.id,
			title: "#9 CI run",
			body: "CI passed",
			level: "info",
		}));
	});

	it("does not push a watched event for an unwatched task", () => {
		const push = vi.fn();
		setPushMessage(push);
		const task = makeTask({ watched: false });
		notifyWatchedTaskEvent(task, "CI passed", "MyProject");
		expect(push).not.toHaveBeenCalled();
	});
});

describe("setAppForeground / isAppForeground", () => {
	beforeEach(() => {
		_resetWatchedNotificationState();
	});

	it("defaults to false after reset and toggles with setAppForeground", () => {
		expect(isAppForeground()).toBe(false);
		setAppForeground(true);
		expect(isAppForeground()).toBe(true);
		setAppForeground(false);
		expect(isAppForeground()).toBe(false);
	});

	it("handlers.setWindowForeground forwards the renderer's focus state", async () => {
		await handlers.setWindowForeground({ focused: true });
		expect(isAppForeground()).toBe(true);
		await handlers.setWindowForeground({ focused: false });
		expect(isAppForeground()).toBe(false);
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

	it("can mark an own task as foreign again", async () => {
		const project = makeProject();
		const task = makeTask({ foreignCode: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockResolvedValue(task);

		const result = await handlers.setTaskForeignCode({ taskId: "task-1", projectId: project.id, foreignCode: true });

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { foreignCode: true });
		expect(result.foreignCode).toBe(true);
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

	it("leaves the flag off for the user's own work", async () => {
		const project = makeProject();
		const task = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		await handlers.createTask({ projectId: project.id, description: "My own task" });

		const extras = vi.mocked(data.addTask).mock.calls[0]?.[3];
		expect(extras?.foreignCode).toBeUndefined();
	});

	// A virtual ("Operations") project has no git at all — asking git about a ref
	// there is meaningless, and the answer must never be "foreign".
	it("never asks git for a virtual project", async () => {
		const project = makeProject({ kind: "virtual" });
		const task = makeTask({ status: "todo", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(task);

		await handlers.createTask({ projectId: project.id, description: "An operation" });

		expect(git.isForeignBranchRef).not.toHaveBeenCalled();
	});
});

// ================================================================
// createTask — a review task's identity on the board
// ================================================================

/**
 * Every assertion here is about the TITLE A REVIEW TASK ENDS UP WITH, not about
 * the string builder: the whole complaint was that N review cards read the same,
 * and only the create path decides that.
 */
describe("createTask review title", () => {
	function titleOf(): string | undefined {
		return vi.mocked(data.addTask).mock.calls[0]?.[3]?.title;
	}

	beforeEach(() => {
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.addTask).mockReset();
		vi.mocked(git.isForeignBranchRef).mockResolvedValue(false);
		vi.mocked(git.localBranchNameForRef).mockImplementation(async (_p, ref) => ref.replace(/^origin\//, ""));
		vi.mocked(git.refAuthorAndSubject).mockResolvedValue({ author: null, subject: null });
		vi.mocked(github.findPullRequestForHead).mockReset();
		vi.mocked(github.findPullRequestForHead).mockResolvedValue(null);
		const project = makeProject();
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.addTask).mockResolvedValue(makeTask({ status: "todo", worktreePath: null }));
	});

	it("names the task after the pull request, its author and what it changes", async () => {
		vi.mocked(github.findPullRequestForHead).mockResolvedValue({ number: 493, url: "u", title: "fix: pin tmux to a vendored keg (#493)", author: "Arseny Pavlenko" });

		await handlers.createTask({
			projectId: "proj-1",
			description: "Review the code changes on this branch. Your task is to perform a thorough review",
			existingBranch: "origin/fix/tmux",
			taskType: "pr-review",
		});

		expect(titleOf()).toBe("Review of #493 from Arseny Pavlenko about pin tmux to a vendored");
	});

	it("gives two review tasks on different branches two different titles", async () => {
		vi.mocked(github.findPullRequestForHead)
			.mockResolvedValueOnce({ number: 1, url: "u", title: "Add remote mode", author: "Ann" })
			.mockResolvedValueOnce({ number: 2, url: "u", title: "Drop the shim", author: "Bo" });
		const description = "Review the code changes on this branch.";

		await handlers.createTask({ projectId: "proj-1", description, existingBranch: "origin/a", taskType: "pr-review" });
		const first = titleOf();
		vi.mocked(data.addTask).mockClear();
		await handlers.createTask({ projectId: "proj-1", description, existingBranch: "origin/b", taskType: "pr-review" });

		expect(first).toBe("Review of #1 from Ann about Add remote mode");
		expect(titleOf()).toBe("Review of #2 from Bo about Drop the shim");
		expect(titleOf()).not.toBe(first);
	});

	it("falls back to the branch and its commit tip when there is no pull request", async () => {
		vi.mocked(git.refAuthorAndSubject).mockResolvedValue({ author: "Jane Doe", subject: "Rework the parser" });

		await handlers.createTask({
			projectId: "proj-1", description: "Review", existingBranch: "yanive/feat/x", taskType: "pr-review",
		});

		expect(titleOf()).toBe("Review of yanive/feat/x from Jane Doe about Rework the parser");
	});

	// The negative case that must not read as "from unknown": no PR, no readable
	// author. A shorter honest title still tells the cards apart.
	it("drops the author clause when nobody can be named", async () => {
		await handlers.createTask({
			projectId: "proj-1", description: "Review", existingBranch: "origin/feat/x", taskType: "pr-review",
		});

		expect(titleOf()).toBe("Review of feat/x");
	});

	it("keeps the review title even when the caller derived one from the description", async () => {
		vi.mocked(github.findPullRequestForHead).mockResolvedValue({ number: 7, url: "u", title: "Speed up boot", author: "Ann" });

		await handlers.createTask({
			projectId: "proj-1", description: "Review", title: "look at the migration path",
			existingBranch: "origin/feat/x", taskType: "pr-review",
		});

		expect(titleOf()).toBe("Review of #7 from Ann about Speed up boot");
	});

	it("leaves a non-review task's title alone", async () => {
		await handlers.createTask({
			projectId: "proj-1", description: "My own work", title: "My own work", existingBranch: "origin/feat/x",
		});

		expect(titleOf()).toBe("My own work");
		expect(github.findOpenPullRequest).not.toHaveBeenCalled();
	});

	it("keeps the derived title when gh and git both fail, instead of a broken one", async () => {
		vi.mocked(github.findPullRequestForHead).mockRejectedValue(new Error("gh exploded"));

		await handlers.createTask({
			projectId: "proj-1", description: "Review", title: "derived", existingBranch: "origin/feat/x",
			taskType: "pr-review",
		});

		expect(titleOf()).toBe("derived");
	});

	// The other half of the same invariant, guarded from this side: dev3 must write
	// the draft into `title` only. Claiming a user edit here would make the CLI
	// guard refuse the agent's rename, and the prompt's title step would be dead.
	it("writes the draft as a plain title and never claims a user edit", async () => {
		vi.mocked(github.findPullRequestForHead).mockResolvedValue({ number: 7, url: "u", title: "Speed up boot", author: "Ann" });

		await handlers.createTask({
			projectId: "proj-1", description: "Review", existingBranch: "origin/feat/x", taskType: "pr-review",
		});

		const extras = vi.mocked(data.addTask).mock.calls[0]?.[3];
		expect(extras?.title).toBe("Review of #7 from Ann about Speed up boot");
		expect(extras?.titleEditedByUser).toBeUndefined();
		expect(extras?.customTitle).toBeUndefined();
	});

	it("never asks GitHub for a review task with no branch to review", async () => {
		await handlers.createTask({ projectId: "proj-1", description: "Review", taskType: "pr-review" });

		expect(github.findPullRequestForHead).not.toHaveBeenCalled();
	});

	// The reviewed PR is the canonical identity every surface links; the title
	// reads "#N" from the same lookup, so the two can never disagree.
	it("stores the reviewed PR from the same lookup that names the task", async () => {
		vi.mocked(github.findPullRequestForHead).mockResolvedValue({
			number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067", title: "Start the tmux server", author: "Ann",
		});

		await handlers.createTask({ projectId: "proj-1", description: "Review", existingBranch: "origin/fix/x", taskType: "pr-review" });

		const extras = vi.mocked(data.addTask).mock.calls[0]?.[3];
		expect(extras?.reviewedPr).toEqual({ number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067", title: "Start the tmux server" });
		expect(extras?.title).toBe("Review of #2067 from Ann about Start the tmux server");
	});

	it("asks for the fork's own PR when the ref came from a fork remote", async () => {
		vi.mocked(git.forkRemoteOf).mockResolvedValueOnce("mcaldas");
		vi.mocked(git.localBranchNameForRef).mockResolvedValueOnce("fix/x");

		await handlers.createTask({ projectId: "proj-1", description: "Review", existingBranch: "mcaldas/fix/x", taskType: "pr-review" });

		expect(github.findPullRequestForHead).toHaveBeenCalledWith(expect.anything(), expect.any(String), "fix/x", expect.objectContaining({ forkOwner: "mcaldas" }));
	});

	it("stores no reviewed PR without a PR, or without a link to open", async () => {
		await handlers.createTask({ projectId: "proj-1", description: "Review", existingBranch: "origin/fix/x", taskType: "pr-review" });
		expect(vi.mocked(data.addTask).mock.calls[0]?.[3]?.reviewedPr).toBeUndefined();

		vi.mocked(data.addTask).mockClear();
		vi.mocked(github.findPullRequestForHead).mockResolvedValue({ number: 5, url: "", title: null, author: null });
		await handlers.createTask({ projectId: "proj-1", description: "Review", existingBranch: "origin/fix/x", taskType: "pr-review" });
		expect(vi.mocked(data.addTask).mock.calls[0]?.[3]?.reviewedPr).toBeUndefined();
	});
});

describe("resolveReviewedPr", () => {
	const reviewed = { number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067" };
	const legacyReview = () => makeTask({ taskType: "pr-review", foreignCode: true, existingBranch: "mcaldas/fix/x" });

	beforeEach(() => {
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.getTask).mockReset();
		vi.mocked(data.updateTask).mockReset();
		vi.mocked(github.findPullRequestForHead).mockReset();
		vi.mocked(github.findPullRequestForHead).mockResolvedValue(null);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
	});

	it("looks the PR up once for a legacy review task, stores it and pushes the task", async () => {
		const task = legacyReview();
		vi.mocked(data.getTask).mockResolvedValue(task);
		// The title is kept too: the merge offer names the reviewed PR by it.
		const stored = { ...reviewed, title: "t" };
		vi.mocked(data.updateTask).mockResolvedValue({ ...task, reviewedPr: stored });
		vi.mocked(github.findPullRequestForHead).mockResolvedValue({ ...reviewed, title: "t", author: "a" });
		const push = vi.fn();
		setPushMessage(push);

		const [first, second] = await Promise.all([
			handlers.resolveReviewedPr({ projectId: "proj-1", taskId: task.id }),
			handlers.resolveReviewedPr({ projectId: "proj-1", taskId: task.id }),
		]);

		expect(first).toEqual(stored);
		expect(second).toEqual(stored);
		expect(github.findPullRequestForHead).toHaveBeenCalledTimes(1);
		expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), task.id, { reviewedPr: stored });
		expect(push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ task: expect.objectContaining({ reviewedPr: stored }) }));
	});

	it("returns the stored PR without asking GitHub", async () => {
		vi.mocked(data.getTask).mockResolvedValue({ ...legacyReview(), reviewedPr: reviewed });

		await expect(handlers.resolveReviewedPr({ projectId: "proj-1", taskId: "t" })).resolves.toEqual(reviewed);
		expect(github.findPullRequestForHead).not.toHaveBeenCalled();
	});

	it("writes nothing when no PR is found, and never asks for an ordinary task", async () => {
		vi.mocked(data.getTask).mockResolvedValue(legacyReview());
		await expect(handlers.resolveReviewedPr({ projectId: "proj-1", taskId: "t" })).resolves.toBeNull();
		expect(data.updateTask).not.toHaveBeenCalled();

		vi.mocked(github.findPullRequestForHead).mockClear();
		vi.mocked(data.getTask).mockResolvedValue(makeTask({ existingBranch: "origin/feat/x" }));
		await expect(handlers.resolveReviewedPr({ projectId: "proj-1", taskId: "t" })).resolves.toBeNull();
		expect(github.findPullRequestForHead).not.toHaveBeenCalled();
	});
});

describe("toggleTaskWatch", () => {
	const push = vi.fn();

	beforeEach(() => {
		vi.mocked(data.getProject).mockReset();
		vi.mocked(data.updateTask).mockReset();
		push.mockClear();
		setPushMessage(push);
	});

	it("sets watched to true", async () => {
		const project = makeProject();
		const task = makeTask({ watched: true });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockResolvedValue(task);
		vi.mocked(saveSettings).mockClear();

		const result = await handlers.toggleTaskWatch({
			taskId: "task-1",
			projectId: project.id,
			watched: true,
		});

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { watched: true });
		expect(saveSettings).not.toHaveBeenCalled();
		expect(result.watched).toBe(true);
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task });
	});

	it("sets watched to false", async () => {
		const project = makeProject();
		const task = makeTask({ watched: false });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.updateTask).mockResolvedValue(task);
		vi.mocked(saveSettings).mockClear();

		const result = await handlers.toggleTaskWatch({
			taskId: "task-1",
			projectId: project.id,
			watched: false,
		});

		expect(data.updateTask).toHaveBeenCalledWith(project, "task-1", { watched: false });
		expect(saveSettings).not.toHaveBeenCalled();
		expect(result.watched).toBe(false);
		expect(push).toHaveBeenCalledWith("taskUpdated", { projectId: project.id, task });
	});
});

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

	/**
	 * `gh` is the only forge client dev3 speaks. Offering Create PR on a GitLab or
	 * Gitea origin hands the agent a `gh pr create` it cannot run, and the failure
	 * lands in the terminal minutes later looking like the agent's fault.
	 */
	it("refuses when origin is not a GitHub remote", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		vi.mocked(github.isGitHubRepo).mockResolvedValueOnce(false);

		await expect(
			handlers.createPullRequest({ taskId: "task-1", projectId: project.id }),
		).rejects.toThrow(/GitHub remote/);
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

	it("sends the PR prompt to the active pane of the task session", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		const result = await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });
		expect(result).toEqual({ delivery: { status: "delivered" } });

		// Two stages, both guarded and both aimed at the pinned pane: the text, then Enter.
		const sends = guardedSends();
		expect(sends).toHaveLength(2);
		expect(typedText(sends[0])).toContain("dev3 pr create");
		expect(sends[1]?.join(" ")).toContain("send-keys -t %3 Enter");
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

	// A newline reaches the pane as a raw byte and can submit the prompt early on an
	// agent that reads it as Enter, so the whole handoff stays on one line.
	it("sends a single-line prompt", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		expect(typedText(guardedSends()[0])).not.toContain("\n");
	});

	/**
	 * The footer, its platform gate and the user's `prOriginTaskLink` preference all
	 * live inside `dev3 pr create` now (covered by src/cli/__tests__/pr.test.ts). The
	 * handoff must therefore carry no footer text at all — and must not read settings,
	 * because a second copy of that decision is a second thing to get wrong.
	 */
	it("carries no footer text and reads no settings", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		const prompt = typedText(guardedSends()[0]);
		expect(prompt).not.toContain("dev3://task/task-1");
		expect(prompt).not.toContain("open.html?task=task-1");
		expect(loadSettings).not.toHaveBeenCalled();
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("asks for auto-merge through the command's own flag when autoMerge is set", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: "/tmp/test-worktree" });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes();

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id, autoMerge: true });

		const prompt = typedText(guardedSends()[0]);
		expect(prompt).toContain("dev3 pr create");
		expect(prompt).toContain("--auto-merge");
		// On an unprotected base --auto merges ahead of CI, so the click alone must not arm it there.
		expect(prompt).toContain("check that the base branch has required status checks");
		expect(prompt).toContain("leave out --auto-merge");
		expect(prompt).toContain("gh pr merge --squash --match-head-commit <SHA>");
		expect(prompt).not.toContain("gh pr merge --auto");
		expect(prompt).not.toContain("\n");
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

	// Issue #609: with a single agent pane the prompt must land in that pane even
	// when a different (non-agent) pane is focused — the active pane must NOT win.
	it("routes to the sole agent pane, ignoring a different active pane", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "task-1",
			worktreePath: "/tmp/test-worktree",
			sessionState: { panes: [{ paneId: "%5", agentCmd: "claude", sessionId: null, agentId: null, configId: null }] },
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes(["%3", "%5"], "%3");

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		const sends = guardedSends();
		expect(sends).toHaveLength(2);
		expect(sends[0]?.join(" ")).toMatch(/paste-buffer -d -p -r -b \S+ -t %5/);
		expect(sends[1]?.join(" ")).toContain("send-keys -t %5 Enter");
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

	it("routes to the live agent pane when the Codex main pane id is not persisted", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "task-1",
			worktreePath: "/tmp/test-worktree",
			sessionState: {
				panes: [
					{ paneId: null, agentCmd: "codex", sessionId: null, agentId: "builtin-codex", configId: null },
					{ paneId: "%7", agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: null },
				],
			},
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes(["%3", "%7"], "%3");

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		expect(guardedSends()[0]?.join(" ")).toMatch(/paste-buffer -d -p -r -b \S+ -t %7/);
	});

	it("routes a legacy Codex main pane before a focused shell split", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "task-1",
			worktreePath: "/tmp/test-worktree",
			sessionState: {
				panes: [{ paneId: null, agentCmd: "codex", sessionId: null, agentId: "builtin-codex", configId: null }],
			},
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes(["%5", "%3"], "%3");

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		expect(guardedSends()[0]?.join(" ")).toMatch(/paste-buffer -d -p -r -b \S+ -t %5/);
	});

	// A registered agent pane that no longer exists must not hijack the routing —
	// fall back to the active pane (preserves the legacy behavior).
	it("falls back to the active pane when the recorded agent pane is dead", async () => {
		const project = makeProject();
		const task = makeTask({
			id: "task-1",
			worktreePath: "/tmp/test-worktree",
			sessionState: { panes: [{ paneId: "%5", agentCmd: "claude", sessionId: null, agentId: null, configId: null }] },
		});
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);
		tmuxWithLivePanes(["%3"], "%3");

		await handlers.createPullRequest({ taskId: "task-1", projectId: project.id });

		expect(guardedSends()[0]?.join(" ")).toMatch(/paste-buffer -d -p -r -b \S+ -t %3/);
	});

	it("throws when the task has no worktree", async () => {
		const project = makeProject();
		const task = makeTask({ id: "task-1", worktreePath: null });
		vi.mocked(data.getProject).mockResolvedValue(project);
		vi.mocked(data.getTask).mockResolvedValue(task);

		await expect(
			handlers.createPullRequest({ taskId: "task-1", projectId: project.id }),
		).rejects.toThrow("Task has no worktree");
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

	it("opens a path in Finder via `open <path>`", async () => {
		await handlers.openInApp({ appId: "finder", path: "/tmp/work" });
		expect(mockSpawn).toHaveBeenCalledWith(["open", "/tmp/work"], expect.anything());
	});

	it("opens non-Zed editors via `open -a <app> <path>`", async () => {
		await handlers.openInApp({ appId: "vscode", path: "/tmp/work" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["open", "-a", "Visual Studio Code", "/tmp/work"],
			expect.anything(),
		);
	});

	it("still opens an app the user added in Settings", async () => {
		await handlers.openInApp({ appId: "custom-fork", path: "/tmp/work" });
		expect(mockSpawn).toHaveBeenCalledWith(["open", "-a", "Fork", "/tmp/work"], expect.anything());
	});

	it("opens Zed in a NEW window via the bundled Zed CLI `-n` flag", async () => {
		// Only the bundled cli inside the app exists (no `zed` on PATH).
		vi.mocked(existsSync).mockImplementation(
			(p) => p === "/Applications/Zed.app/Contents/MacOS/cli",
		);
		await handlers.openInApp({ appId: "zed", path: "/tmp/work" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["/Applications/Zed.app/Contents/MacOS/cli", "-n", "/tmp/work"],
			expect.anything(),
		);
	});

	it("prefers a Zed CLI on PATH over the app bundle", async () => {
		// All candidates exist → the first (PATH binary) wins.
		vi.mocked(existsSync).mockReturnValue(true);
		await handlers.openInApp({ appId: "zed", path: "/tmp/work" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["/usr/local/bin/zed", "-n", "/tmp/work"],
			expect.anything(),
		);
	});

	it("falls back to `open -a Zed` when no Zed CLI is found", async () => {
		vi.mocked(existsSync).mockReturnValue(false);
		await handlers.openInApp({ appId: "zed", path: "/tmp/work" });
		expect(mockSpawn).toHaveBeenCalledWith(
			["open", "-a", "Zed", "/tmp/work"],
			expect.anything(),
		);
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
		["a bare app name", "Visual Studio Code"],
		["an absolute path", "/Applications/Calculator.app"],
		["a path-like name", "../evil"],
		["an empty id", ""],
	])("refuses %s without spawning", async (_what, appId) => {
		await expect(handlers.openInApp({ appId, path: "/tmp/work" })).rejects.toThrow("Unknown app");
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	// An older dev3 on the machine writes settings.json without checking these, so launch filters them again.
	it.each([
		["a path", { id: "sneaky", name: "Sneaky", macAppName: "/tmp/evil.app" }],
		["an option", { id: "sneaky", name: "Sneaky", macAppName: "-n" }],
		["a control character", { id: "sneaky", name: "Sneaky", macAppName: "Fork\n" }],
		["no app name", { id: "sneaky", name: "Sneaky", macAppName: "  " }],
		["a non-string app name", { id: "sneaky", name: "Sneaky", macAppName: ["Terminal"] }],
	])("refuses a stored user app whose app name is %s", async (_what, app) => {
		vi.mocked(loadSettings).mockResolvedValue({ externalApps: [app] } as any);
		await expect(handlers.openInApp({ appId: "sneaky", path: "/tmp/work" })).rejects.toThrow("Unknown app");
		expect(mockSpawn).not.toHaveBeenCalled();
	});
});

describe("handlers.getProjectPtyUrl — virtual board guard", () => {
	beforeEach(() => {
		vi.mocked(pty.hasSession).mockReturnValue(false);
		vi.mocked(pty.hasDeadSession).mockReturnValue(false);
	});

	it("rejects a virtual (Operations) board instead of opening a doomed terminal", async () => {
		// A virtual board's synthetic path is created lazily per-task; without the
		// guard getProjectPtyUrl threw "Project path does not exist" (or opened a
		// shell in dev3's internal data dir). Now it rejects with a clear message.
		vi.mocked(data.getProject).mockResolvedValue(
			makeProject({ kind: "virtual", path: "/Users/x/.dev3.0/ops/operations" }),
		);
		await expect(handlers.getProjectPtyUrl({ projectId: "vproj-1" })).rejects.toThrow(/Operations boards/);
	});

	it("opens a project terminal for a normal git project (guard does not over-fire)", async () => {
		vi.mocked(data.getProject).mockResolvedValue(makeProject({ path: "/tmp/real-repo" }));
		vi.mocked(existsSync).mockReturnValue(true);
		const { url } = await handlers.getProjectPtyUrl({ projectId: "proj-1" });
		expect(url).toContain("session=project-proj-1");
	});
});


// ----------------------------------------------------------------------------
// tmuxPaneNavigate (narrow-viewport pane carousel)
// ----------------------------------------------------------------------------
describe("tmuxPaneNavigate", () => {
	const TASK_ID = "abcd1234-0000-0000-0000-000000000000";
	const SESSION = "dev3-abcd1234";
	const SEP = "\t";
	const HOST = "mac";

	// One list-panes row: id, active, zoom, current_command, host_short, title.
	// Title defaults to the hostname (tmux default) so labels fall back to cmd.
	function row(id: string, active: string, zoom: string, cmd: string, title: string = HOST): string {
		return [id, active, zoom, cmd, HOST, title].join(SEP);
	}
	const lay = (...rows: string[]) => rows.join("\n");

	// list-panes output is FIFO: each readPaneLayout consumes the next layout,
	// falling back to the last. Every other tmux command exits 0.
	function mockLayouts(layouts: string[]) {
		const queue = [...layouts];
		mockSpawn.mockReset();
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("list-panes")) {
				const out = queue.length > 1 ? queue.shift()! : queue[0] ?? "";
				return { stdout: out, stderr: new Response(""), exited: Promise.resolve(0) };
			}
			return { stdout: "", stderr: new Response(""), exited: Promise.resolve(0) };
		});
	}

	const calls = () => mockSpawn.mock.calls.map((c) => c[0] as string[]);
	const called = (needle: string) => calls().some((a) => a.join(" ").includes(needle));

	it("zoom-on-entry: zooms a multi-pane window that is not yet zoomed", async () => {
		mockLayouts([lay(row("%1", "1", "0", "claude"), row("%2", "0", "0", "bash"), row("%3", "0", "0", "zsh"))]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, zoom: true });
		expect(res).toEqual({ count: 3, activeIndex: 0, zoomed: true, labels: ["claude", "bash", "zsh"] });
		expect(called("resize-pane -Z")).toBe(true);
		expect(called("select-pane")).toBe(false);
	});

	it("labels prefer an explicitly-set pane title over the command", async () => {
		mockLayouts([lay(row("%1", "1", "0", "node", "Agent"), row("%2", "0", "0", "node", "Dev Server"))]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, zoom: true });
		expect(res.labels).toEqual(["Agent", "Dev Server"]);
	});

	it("step next + keep-zoom: selects the next pane then re-zooms it", async () => {
		mockLayouts([
			lay(row("%1", "1", "0", "claude"), row("%2", "0", "0", "bash"), row("%3", "0", "0", "zsh")), // before
			lay(row("%1", "0", "0", "claude"), row("%2", "1", "0", "bash"), row("%3", "0", "0", "zsh")), // after select (active moved, auto-unzoomed)
		]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, step: "next", zoom: true });
		expect(res).toEqual({ count: 3, activeIndex: 1, zoomed: true, labels: ["claude", "bash", "zsh"] });
		expect(called(`select-pane -t ${SESSION}:.+`)).toBe(true);
		expect(called("resize-pane -Z")).toBe(true);
	});

	it("absolute index: selects that pane by its id", async () => {
		mockLayouts([
			lay(row("%1", "1", "0", "claude"), row("%2", "0", "0", "bash"), row("%3", "0", "0", "zsh")),
			lay(row("%1", "0", "0", "claude"), row("%2", "0", "0", "bash"), row("%3", "1", "0", "zsh")),
		]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, index: 2, zoom: true });
		expect(res.activeIndex).toBe(2);
		expect(called("select-pane -t %3")).toBe(true);
	});

	it("single pane: no navigation, no zoom, hides nothing to switch", async () => {
		mockLayouts([lay(row("%1", "1", "0", "claude"))]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, step: "next", zoom: true });
		expect(res).toEqual({ count: 1, activeIndex: 0, zoomed: false, labels: ["claude"] });
		expect(called("select-pane")).toBe(false);
		expect(called("resize-pane")).toBe(false);
	});

	it("idempotent zoom: already zoomed + zoom:true is a no-op", async () => {
		mockLayouts([lay(row("%1", "1", "1", "claude"), row("%2", "0", "1", "bash"), row("%3", "0", "1", "zsh"))]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, zoom: true });
		expect(res).toEqual({ count: 3, activeIndex: 0, zoomed: true, labels: ["claude", "bash", "zsh"] });
		expect(called("resize-pane")).toBe(false);
	});

	it("zoom:false unzooms a zoomed window (pager unmount / restore split)", async () => {
		mockLayouts([lay(row("%1", "1", "1", "claude"), row("%2", "0", "1", "bash"))]);
		const res = await tmuxPaneNavigate({ taskId: TASK_ID, zoom: false });
		expect(res).toEqual({ count: 2, activeIndex: 0, zoomed: false, labels: ["claude", "bash"] });
		expect(called("resize-pane -Z")).toBe(true);
	});
});

// ----------------------------------------------------------------------------
// handlers.tmuxWindowNavigate (window navigator: desktop rail/tabs + narrow switcher)
// ----------------------------------------------------------------------------
describe("handlers.tmuxWindowNavigate", () => {
	const TASK_ID = "abcd1234-0000-0000-0000-000000000000";
	const SESSION = "dev3-abcd1234";
	const SEP = "\t";
	const HOST = "mybox";

	// One list-windows row: window_id, index, active, panes, activity, bell, host_short, host, window_name, @dev3_window_name, window_layout, pane_title.
	function row(id: string, active: string, name: string, title = HOST, extra: { panes?: number; activity?: number; bell?: string; customName?: string; layout?: string } = {}): string {
		const index = id.slice(1);
		return [id, index, active, String(extra.panes ?? 1), String(extra.activity ?? 100), extra.bell ?? "0", HOST, HOST, name, extra.customName ?? "", extra.layout ?? "0000,80x24,0,0,1", title].join(SEP);
	}
	const lay = (...rows: string[]) => rows.join("\n");

	// list-windows output is FIFO: each read consumes the next layout, falling back
	// to the last. list-panes answers with `agentPanes`; every other command exits 0.
	function mockLayouts(layouts: string[], agentPanes = "", lastAgentPane = "") {
		const queue = [...layouts];
		mockSpawn.mockReset();
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("list-windows")) {
				const out = queue.length > 1 ? queue.shift()! : queue[0] ?? "";
				return { stdout: out, stderr: new Response(""), exited: Promise.resolve(0) };
			}
			if (args.includes("list-panes")) return { stdout: agentPanes, stderr: new Response(""), exited: Promise.resolve(0) };
			if (args.includes("show-options")) return { stdout: lastAgentPane, stderr: new Response(""), exited: Promise.resolve(0) };
			return { stdout: "", stderr: new Response(""), exited: Promise.resolve(0) };
		});
	}

	const calls = () => mockSpawn.mock.calls.map((c) => c[0] as string[]);
	const called = (needle: string) => calls().some((a) => a.join(" ").includes(needle));
	const ids = (res: { windows: { windowId: string }[] }) => res.windows.map((w) => w.windowId);
	const activeId = (res: { windows: { windowId: string; active: boolean }[] }) => res.windows.find((w) => w.active)?.windowId;

	it("read-only (no step/id) returns the windows and never selects", async () => {
		mockLayouts([lay(row("@1", "1", "claude"), row("@2", "0", "zsh"), row("@3", "0", "logs"))]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID });
		expect(ids(res)).toEqual(["@1", "@2", "@3"]);
		expect(activeId(res)).toBe("@1");
		expect(called("select-window")).toBe(false);
	});

	it("labels: a real pane title wins, a hostname title falls back to the window name, a status glyph is stripped", async () => {
		mockLayouts([lay(row("@1", "1", "2.1.3", "✳ Fix auth race"), row("@2", "0", "zsh"), row("@3", "0", "build", "Dev Server"))]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID });
		expect(res.windows.map((w) => w.label)).toEqual(["Fix auth race", "zsh", "Dev Server"]);
	});

	it("carries a user-given window name beside the automatic label, and omits it when unset", async () => {
		mockLayouts([lay(row("@1", "1", "claude", "✳ Fix auth", { customName: "Builder" }), row("@2", "0", "zsh"))]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID });
		expect(res.windows[0]).toMatchObject({ label: "Fix auth", customName: "Builder" });
		expect(res.windows[1]).not.toHaveProperty("customName");
	});

	it("marks the window holding the last-focused agent pane as home", async () => {
		mockLayouts(
			[lay(row("@1", "0", "a"), row("@2", "1", "b"), row("@3", "0", "c"))],
			lay(["@1", "0", "%1", "1"].join(SEP), ["@2", "1", "%2", ""].join(SEP), ["@3", "0", "%3", "1"].join(SEP)),
			"%3",
		);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID });
		expect(res.windows.filter((w) => w.home).map((w) => w.windowId)).toEqual(["@3"]);
		expect(res.windows.map((w) => w.paneIds)).toEqual([["%1"], ["%2"], ["%3"]]);
	});

	it("passes background signals through (panes, activity, bell)", async () => {
		mockLayouts([lay(row("@1", "1", "a"), row("@2", "0", "b", HOST, { panes: 3, activity: 555, bell: "1" }))]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID });
		expect(res.windows[1]).toMatchObject({ panes: 3, activity: 555, bell: true, index: 2 });
	});

	it.each([
		["a single pane", "b25d,220x50,0,0,1", false],
		["stacked panes", "0000,220x50,0,0[220x25,0,0,1,220x24,0,26,2]", false],
		["panes side by side", "0000,220x50,0,0{132x50,0,0,1,87x50,133,0,2}", true],
		["a side-by-side split nested in a stack", "0000,220x50,0,0[220x25,0,0,1,220x24,0,26{110x24,0,26,2,109x24,111,26,3}]", true],
		["a single pane (tmux 3.8)", '{"V":2,"L":{"t":"p","w":200,"h":50,"x":0,"y":0,"a":true,"i":0,"I":"%0"}}', false],
		["stacked panes (tmux 3.8)", '{"V":2,"L":{"t":"v","w":200,"h":50,"x":0,"y":0,"c":[{"t":"p","w":200,"h":25,"x":0,"y":0,"l":0,"i":0,"I":"%0"},{"t":"p","w":200,"h":24,"x":0,"y":26,"a":true,"i":1,"I":"%1"}]}}', false],
		["a nested side-by-side split (tmux 3.8)", '{"V":2,"L":{"t":"v","w":200,"h":50,"x":0,"y":0,"c":[{"t":"p","w":200,"h":25,"x":0,"y":0,"l":1,"i":0,"I":"%0"},{"t":"h","w":200,"h":24,"x":0,"y":26,"c":[{"t":"p","w":100,"h":24,"x":0,"y":26,"l":0,"i":1,"I":"%1"},{"t":"p","w":99,"h":24,"x":101,"y":26,"a":true,"i":2,"I":"%2"}]}]}}', true],
	])("reports whether %s sit left and right, from the zoom-independent layout", async (_name, layout, sideBySide) => {
		mockLayouts([lay(row("@1", "1", "a", HOST, { layout }))]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID });
		expect(res.windows[0].sideBySide).toBe(sideBySide);
		expect(calls().find((argv) => argv.includes("list-windows"))?.join(" ")).toContain("#{window_layout}");
	});

	it("step next: selects the next window then re-reads", async () => {
		mockLayouts([
			lay(row("@1", "1", "claude"), row("@2", "0", "shell")),
			lay(row("@1", "0", "claude"), row("@2", "1", "shell")),
		]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID, step: "next" });
		expect(activeId(res)).toBe("@2");
		expect(called(`select-window -t ${SESSION}:+`)).toBe(true);
	});

	it("step prev: selects the previous window", async () => {
		mockLayouts([
			lay(row("@1", "0", "claude"), row("@2", "1", "shell")),
			lay(row("@1", "1", "claude"), row("@2", "0", "shell")),
		]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID, step: "prev" });
		expect(activeId(res)).toBe("@1");
		expect(called(`select-window -t ${SESSION}:-`)).toBe(true);
	});

	it("by window id: selects exactly that window", async () => {
		mockLayouts([
			lay(row("@1", "1", "claude"), row("@2", "0", "shell"), row("@3", "0", "logs")),
			lay(row("@1", "0", "claude"), row("@2", "0", "shell"), row("@3", "1", "logs")),
		]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID, windowId: "@3" });
		expect(activeId(res)).toBe("@3");
		expect(called("select-window -t @3")).toBe(true);
	});

	it("an unknown window id (closed meanwhile) selects nothing", async () => {
		mockLayouts([lay(row("@1", "1", "claude"), row("@2", "0", "shell"))]);
		await handlers.tmuxWindowNavigate({ taskId: TASK_ID, windowId: "@9" });
		expect(called("select-window")).toBe(false);
	});

	it("single window: no navigation even when a step is requested", async () => {
		mockLayouts([lay(row("@1", "1", "claude"))]);
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID, step: "next" });
		expect(ids(res)).toEqual(["@1"]);
		expect(called("select-window")).toBe(false);
	});

	it("no session / tmux error: returns no windows", async () => {
		mockSpawn.mockReset();
		mockSpawn.mockImplementation((args: string[]) => {
			if (args.includes("list-windows")) {
				return { stdout: "", stderr: new Response("no server"), exited: Promise.resolve(1) };
			}
			return { stdout: "", stderr: new Response(""), exited: Promise.resolve(0) };
		});
		const res = await handlers.tmuxWindowNavigate({ taskId: TASK_ID, step: "next" });
		expect(res).toEqual({ windows: [] });
		expect(called("select-window")).toBe(false);
	});
});

describe("handlers.getLastRoute / saveLastRoute — fresh-start (dev) mode", () => {
	const ORIGINAL_FRESH = process.env.DEV3_FRESH_START;

	beforeEach(() => {
		vi.mocked(data.loadLastRoute).mockReset();
		vi.mocked(data.saveLastRoute).mockReset();
	});

	afterEach(() => {
		if (ORIGINAL_FRESH === undefined) delete process.env.DEV3_FRESH_START;
		else process.env.DEV3_FRESH_START = ORIGINAL_FRESH;
	});

	it("normally restores the persisted route", async () => {
		delete process.env.DEV3_FRESH_START;
		vi.mocked(data.loadLastRoute).mockResolvedValue(JSON.stringify({ screen: "project", projectId: "p1" }));
		const res = await handlers.getLastRoute();
		expect(res).toEqual({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
		expect(data.loadLastRoute).toHaveBeenCalledTimes(1);
	});

	it("returns no route in fresh-start mode (always land on dashboard)", async () => {
		process.env.DEV3_FRESH_START = "1";
		vi.mocked(data.loadLastRoute).mockResolvedValue(JSON.stringify({ screen: "project", projectId: "p1" }));
		const res = await handlers.getLastRoute();
		expect(res).toEqual({ route: null });
		// Must not even read the persisted route.
		expect(data.loadLastRoute).not.toHaveBeenCalled();
	});

	it("normally persists the route", async () => {
		delete process.env.DEV3_FRESH_START;
		await handlers.saveLastRoute({ route: JSON.stringify({ screen: "dashboard" }) });
		expect(data.saveLastRoute).toHaveBeenCalledWith(JSON.stringify({ screen: "dashboard" }));
	});

	it("does not persist the route in fresh-start mode (never clobbers shared state)", async () => {
		process.env.DEV3_FRESH_START = "1";
		await handlers.saveLastRoute({ route: JSON.stringify({ screen: "project", projectId: "p1" }) });
		expect(data.saveLastRoute).not.toHaveBeenCalled();
	});
});

describe("handlers.previewUpdatePopover", () => {
	// Under vitest `import.meta.dir` is empty, so the repo-root walk finds no
	// change-logs dir — the handler must degrade to a safe unavailable result
	// rather than throw. The git-window computation itself is unit-tested via the
	// shared resolvePrevTag / changedKeysFromPaths / selectReleaseWindow helpers.
	it("degrades to a safe unavailable result when no repo root is resolvable", async () => {
		const res = await handlers.previewUpdatePopover();
		expect(res.available).toBe(false);
		expect(res.changelog).toBeNull();
		expect(res.diagnostics.includesUncommitted).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// handlers.saveAgents
// ---------------------------------------------------------------------------

describe("handlers.saveAgents", () => {
	it("tells every open surface about the new presets, so no launch picker keeps the old ones", async () => {
		const push = vi.fn();
		setPushMessage(push);
		const merged = [{ id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations: [{ id: "c1", name: "OpenRouter" }] }];
		vi.mocked(agents.getAllAgents).mockResolvedValue(merged as any);

		await handlers.saveAgents({ agents: [] as any });

		const call = push.mock.calls.find((c) => c[0] === "agentsUpdated");
		expect(call).toBeTruthy();
		// The merged list, not the caller's payload: overrides only exist merged.
		expect(call?.[1]).toBe(merged);
	});
});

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
		["no stored session", undefined],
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

	it("launchColumnAgent: the column agent never launches", async () => {
		const task = makeTask({ status: "review-by-ai", worktreePath: "/tmp/gone" });
		const project = stub(task);
		await expect(launchColumnAgent(project, task, { agentId: "builtin-claude", configId: null, prompt: "review" } as never, { paneTitle: "AI Review" }))
			.rejects.toThrow(workspaceGuard.TaskWorkspaceUnavailableError);
		expect(agents.ensureClaudeTrust).not.toHaveBeenCalled();
		expect(mockSpawn.mock.calls.some(([cmd]) => Array.isArray(cmd) && cmd.includes("split-window"))).toBe(false);
	});

	it("rerunSetupScript refuses too", async () => {
		stub(makeTask({ status: "in-progress", worktreePath: "/tmp/gone" }));
		await expect(handlers.rerunSetupScript({ taskId: "task-1" })).rejects.toThrow(workspaceGuard.TaskWorkspaceUnavailableError);
	});

	it("spawnBugHuntersInTask: no hunter pane, no trust write", async () => {
		stub(makeTask({ id: "abcd1234-full-id", status: "in-progress", worktreePath: "/tmp/gone" }));
		await expect(handlers.spawnBugHuntersInTask({ taskId: "abcd1234-full-id", projectId: "proj-1", agentId: "builtin-claude", configId: null, count: 2 }))
			.rejects.toThrow();
		expect(agents.ensureClaudeTrust).not.toHaveBeenCalled();
		expect(mockSpawn.mock.calls.some(([cmd]) => Array.isArray(cmd) && cmd.includes("split-window"))).toBe(false);
	});

	it("runScript (task script pane): nothing starts", async () => {
		stub(makeTask({ status: "in-progress", worktreePath: "/tmp/gone" }));
		await expect(handlers.runScript({ taskId: "task-1", projectId: "proj-1", scriptName: "build", source: "package", placement: "right" } as never))
			.rejects.toThrow(workspaceGuard.TaskWorkspaceUnavailableError);
		expect(mockSpawn.mock.calls.some(([cmd]) => Array.isArray(cmd) && (cmd.includes("split-window") || cmd.includes("new-window")))).toBe(false);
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

	it("leaves out dev3 Agent work, which it lists as chats instead", async () => {
		const { restartGate } = await import("../restart-gate");
		restartGate.resetForTests();
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.loadVirtualProjects).mockResolvedValue([]);
		vi.mocked(data.loadTasks).mockResolvedValue([
			makeTask({ id: "terminal", status: "in-progress" }),
			makeTask({ id: "own", status: "in-progress", agentId: "builtin-dev3" }),
			makeTask({ id: "led-by-chat", status: "in-progress", primaryChatId: "c1" }),
		]);
		const turn = restartGate.admit("harness:proj-1:led-by-chat_chat_c1");
		const delivery = restartGate.hold("pane-turn:terminal:%1");

		expect(await handlers.getUpdateRestartContext()).toMatchObject({ workingTasks: 1, chats: [{ projectId: "proj-1", taskId: "led-by-chat", chatId: "c1" }] });
		turn?.release();
		delivery.release();
	});
});

describe("handlers.rendererHeartbeat", () => {
	it("feeds the focus tracker, and a goodbye removes the client from it", async () => {
		const { resetClientBeats, sampleClients } = await import("../focus-tracker");
		resetClientBeats();
		await handlers.rendererHeartbeat({
			clientId: "remote-tab", sinceLastBeatMs: 2_000, visible: true, hiddenSinceLastBeat: false, terminals: 0,
			frameErrorPanes: 0, desktop: false, focused: true, inputIdleMs: 0, projectId: "proj-1", taskId: "task-1",
		});
		expect(sampleClients(Date.now())).toEqual([expect.objectContaining({ focused: true, desktop: false, projectId: "proj-1", taskId: "task-1" })]);

		await handlers.rendererHeartbeatStop({ clientId: "remote-tab" });
		expect(sampleClients(Date.now())).toEqual([]);
	});
});

describe("replayed agent-request dialogs", () => {
	it("keep the asking task's id, so a variant's link opens that variant after a reload", async () => {
		const { createAgentRequest, resolveAgentRequest, _resetAgentRequestsForTests } = await import("../agent-requests");
		_resetAgentRequestsForTests();
		const requester = { taskId: "asker-7-2", seq: 7, title: "Asker", senderId: null, variantIndex: 2, projectId: "proj-1", sameBoard: true };
		const subject = buildTaskDialogSubject(makeTask({ id: "task-1" }), makeProject());
		const { requestId } = createAgentRequest("cancel", "task-1", "proj-1", { dialog: { taskTitle: "t", subject, requester } });
		const [replayed] = await handlers.listPendingCancellationRequests();
		expect(replayed.requester).toEqual({ seq: 7, title: "Asker", taskId: "asker-7-2", variantIndex: 2, projectId: "proj-1", sameBoard: true });
		resolveAgentRequest(requestId, { approved: false });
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

	it("offers nothing for a task whose agent's ask was just approved", async () => {
		const task = parked();
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		const push = vi.fn();
		setPushMessage(push);

		const approved = agentRequests.createAgentRequest("complete", task.id, "proj-1");
		agentRequests.resolveAgentRequest(approved.requestId, { approved: true });
		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(branchMergedPushes(push)).toHaveLength(0);
	});

	it("leaves a pending cancel ask alone: only a completion ask asks the same question", async () => {
		const task = parked();
		vi.mocked(data.loadTasks).mockResolvedValue([task]);
		agentRequests.createAgentRequest("cancel", task.id, "proj-1");
		const push = vi.fn();
		setPushMessage(push);

		startMergeDetectionPoller();
		await vi.advanceTimersByTimeAsync(60_000);

		expect(branchMergedPushes(push)).toHaveLength(1);
	});

	it("tells the info panel not to prompt, even on a forced re-check, while the ask waits", async () => {
		vi.mocked(data.getTask).mockResolvedValue(parked());
		const { requestId } = agentRequests.createAgentRequest("complete", "task-1", "proj-1");
		const params = { taskId: "task-1", projectId: "proj-1", fingerprint: FINGERPRINT };

		expect(await handlers.prepareMergeCompletionPrompt(params)).toMatchObject({ shouldPrompt: false });
		expect(await handlers.prepareMergeCompletionPrompt({ ...params, force: true })).toMatchObject({ shouldPrompt: false });
		// The absorbed offer is recorded, so the decline can answer it.
		expect(data.updateTask).toHaveBeenCalledWith(expect.anything(), "task-1", {
			mergeCompletionPrompt: { fingerprint: FINGERPRINT, promptedAt: expect.any(String), dismissedAt: null, precise: true },
		});

		agentRequests.resolveAgentRequest(requestId, { approved: false });
		// Held while the decline is judged against the merge, free once that is over.
		expect(await handlers.prepareMergeCompletionPrompt({ ...params, force: true })).toMatchObject({ shouldPrompt: false });
		agentRequests.endDeclineSettling("task-1", requestId);
		_resetMergePollerState();
		expect(await handlers.prepareMergeCompletionPrompt({ ...params, force: true })).toMatchObject({ shouldPrompt: true });
	});

	it("replays no merge offer for a task whose agent's ask waits, and replays it once nothing asks", async () => {
		const offered = parked({ mergeCompletionPrompt: { fingerprint: FINGERPRINT, promptedAt: "2026-12-21T08:00:00.000Z", dismissedAt: null, precise: true } });
		vi.mocked(data.loadTasks).mockResolvedValue([offered]);
		const { requestId } = agentRequests.createAgentRequest("complete", offered.id, "proj-1");

		expect(await handlers.listPendingMergeOffers()).toEqual([]);

		agentRequests._resetAgentRequestsForTests();
		expect(await handlers.listPendingMergeOffers()).toEqual([expect.objectContaining({ taskId: offered.id, fingerprint: FINGERPRINT })]);
		void requestId;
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

		// Negative control: the same head merging after the decline is a new event.
		it("still asks about a merge of the same head that landed after the decline", async () => {
			track(parked());
			const push = vi.fn();
			setPushMessage(push);
			vi.mocked(git.isContentMergedInto).mockImplementation(async (_wt: string, ref: string) => ref !== "base-at-decline");
			const requestId = decline();
			expect(await activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt)).toBe("not-merged");
			expect(stored.mergeCompletionPrompt).toBeUndefined();

			stored = { ...stored, status: "review-by-user" };
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(branchMergedPushes(push).map(([, p]) => p.fingerprint)).toEqual([FINGERPRINT]);
		});

		it("dismisses a merge offer recorded before the decline, without looking at git", async () => {
			track(parked({ mergeCompletionPrompt: { fingerprint: FINGERPRINT, promptedAt: "2026-12-21T09:59:00.000Z", dismissedAt: null, precise: true } }));
			const push = vi.fn();
			setPushMessage(push);
			const requestId = decline();
			expect(await activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt)).toBe("dismissed-offer");
			expect(git.commitOnRefAsOf).not.toHaveBeenCalled();
			expect(push).toHaveBeenCalledWith("mergePromptResolved", expect.objectContaining({ taskId: stored.id, fingerprint: FINGERPRINT }));
		});

		// Race: the poller ticks while the decline is being judged.
		it("holds a poll that lands during the check, then offers it when the merge came after the decline", async () => {
			track(parked());
			const push = vi.fn();
			setPushMessage(push);
			let finishCheck!: (sha: string) => void;
			vi.mocked(git.commitOnRefAsOf).mockReturnValue(new Promise((resolve) => { finishCheck = resolve; }));
			vi.mocked(git.isContentMergedInto).mockImplementation(async (_wt: string, ref: string) => ref !== "base-at-decline");
			stored = { ...stored, status: "review-by-user" };
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(50_000);
			const requestId = decline();
			const settled = activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, Date.now());

			// The poll at 60 s lands 10 s into the check.
			await vi.advanceTimersByTimeAsync(10_000);
			expect(git.isContentMergedInto).toHaveBeenCalledWith("/tmp/test-worktree", "origin/main", expect.anything());
			expect(branchMergedPushes(push)).toHaveLength(0);
			// Recorded unanswered after the decline: the check must not take it for the declined one.
			expect(stored.mergeCompletionPrompt).toMatchObject({ dismissedAt: null });

			finishCheck("base-at-decline");
			expect(await settled).toBe("not-merged");
			await vi.advanceTimersByTimeAsync(60_000);
			expect(branchMergedPushes(push)).toHaveLength(1);
		});

		it.each([
			["fails", () => Promise.reject(new Error("git exploded")), "failed"],
			["never answers", () => new Promise<string | null>(() => {}), "timed-out"],
		] as const)("releases the held merge offer when the check %s", async (_label, check, outcome) => {
			track(parked());
			const push = vi.fn();
			setPushMessage(push);
			vi.mocked(git.commitOnRefAsOf).mockImplementation(check);
			const requestId = decline();
			const settled = activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt);
			expect(agentRequests.completionAskAbsorbsMergeOffer(stored.id)).toBe(true);
			await vi.advanceTimersByTimeAsync(activities.DECLINE_MERGE_CHECK_TIMEOUT_MS);
			expect(await settled).toBe(outcome);
			expect(agentRequests.completionAskAbsorbsMergeOffer(stored.id)).toBe(false);

			stored = { ...stored, status: "review-by-user" };
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(branchMergedPushes(push)).toHaveLength(1);
		});

		it("lets the hold lapse on its own if nobody ever judges the decline", async () => {
			track(parked());
			decline();
			expect(agentRequests.completionAskAbsorbsMergeOffer(stored.id)).toBe(true);
			vi.setSystemTime(declinedAt + agentRequests.DECLINE_MERGE_SETTLE_MAX_MS);
			expect(agentRequests.completionAskAbsorbsMergeOffer(stored.id)).toBe(false);
		});

		// Re-review N1: an offer left unanswered for an earlier merge of this branch is no answer for its new head.
		it("still judges the current head when the offer recorded before the decline is an older merge's", async () => {
			const OLD = "v1:dev3/task-test:old999";
			track(parked({ mergeCompletionPrompt: { fingerprint: OLD, promptedAt: "2026-12-20T09:00:00.000Z", dismissedAt: null, precise: true } }));
			const push = vi.fn();
			setPushMessage(push);
			const requestId = decline();
			expect(await activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt)).toBe("merged-at-decline");
			expect(stored.mergeCompletionPrompt).toMatchObject({ fingerprint: FINGERPRINT, dismissedAt: expect.any(String) });

			stored = { ...stored, status: "review-by-user" };
			startMergeDetectionPoller();
			await vi.advanceTimersByTimeAsync(60_000);
			expect(branchMergedPushes(push)).toHaveLength(0);
		});

		// Re-review N3: a check that finishes after its timeout already released the offer, so it must not dismiss it.
		it("dismisses nothing when a timed-out check finishes late", async () => {
			track(parked());
			let finishCheck!: (sha: string) => void;
			vi.mocked(git.commitOnRefAsOf).mockReturnValue(new Promise((resolve) => { finishCheck = resolve; }));
			const requestId = decline();
			const settled = activities.settleDeclinedCompletionMerge("proj-1", stored.id, requestId, declinedAt);
			await vi.advanceTimersByTimeAsync(activities.DECLINE_MERGE_CHECK_TIMEOUT_MS);
			expect(await settled).toBe("timed-out");
			finishCheck("base-at-decline");
			await vi.advanceTimersByTimeAsync(10);
			expect(git.isContentMergedInto).not.toHaveBeenCalledWith("/tmp/test-worktree", "base-at-decline", expect.anything());
			expect(stored.mergeCompletionPrompt).toBeUndefined();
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
