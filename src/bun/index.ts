import { recordHarnessQuit } from "./harness/run-turn";
import { noteHarnessQuit } from "./harness/harness-thread";
import { flushUsageReadingsNow } from "./harness/usage-readings";
import { flushUnsentTextNow } from "./unsent-text-service";
import { stopAgentMessageLogWatches } from "./agent-message-log-watch";
import { probeDevServer, resolveMainViewUrl } from "./main-view-url";
import { startBoardCopy, stopBoardCopy } from "./board-copy";
import { startAutoHibernate, stopAutoHibernate } from "./auto-hibernate";
import { claudeSessionWatches } from "./claude-session-watch";
import { codexTurnWatches } from "./codex-turn-watch";
import Electrobun, {
	ApplicationMenu,
	PATHS,
	Screen,
	Updater,
	Utils,
} from "electrobun/bun";
import { startDisplayWatch } from "./display-watch";
import { handlers, setPushMessage, getPushMessage, handleBellAutoStatus, startMergeDetectionPoller, startPRDetectionPoller, routePaneExited, routePaneKilled, setAppForeground, isAppForeground, setFocusMode, getActiveContext } from "./rpc-handlers";
import { applyFreezeDiagnosticsSetting, configureFreezeDiagnostics, recordFreezeDiagnostic, stopFreezeDiagnostics } from "./freeze-diagnostics";
import { startPageMemorySampler } from "./page-memory";
import { startMemoryLog } from "./memory-log";
import { resolve } from "node:path";
import { startRendererWatchdog } from "./renderer-watchdog";
import { hostInputIdleMs } from "./host-input-idle";
import { applyArtifactFreezeRecovery, markArtifactFreezeRecovered, recordArtifactFreezeEvidence } from "./artifact-freeze-recovery";
import {
	startAutoCheck,
	checkForUpdateWithChannel,
	getLocalVersion,
	downloadUpdateForChannel,
	isUpdateAlreadyReady,
	onUpdaterDownloadProgress,
	attachUpdaterStatusFeed,
	shouldAnnounceDownload,
	updatesDisabled,
} from "./updater";
import { loadSettings, loadSettingsSync } from "./settings";
import { setOwnHarnessEnabled } from "./harness-visibility";
import { ownHarnessOn } from "../shared/own-harness";
import { configureHarnessRuntime, harnessWorkerHeapsHereMb, harnessWorkerHeapsMb } from "./harness/runner";
import { applySavedTmuxPanePreferences } from "./tmux/config";
import { telemetryBootstrapScript, telemetryOptOutSync } from "./analytics-identity";
import { claimThanksPage, openInDefaultBrowser } from "./thanks-page";
import { initWorkHistory } from "./work-history";
import { shouldAutoOpenDevTools } from "./devtools-auto-open";
import { holdQuitForCardMoves, installSignalQuitConfirmation, isQuitConfirmed, isUpdateRelaunch, markQuitConfirmed, markQuitDialogPending, quitDialogAckTimeoutMs } from "./quit-manager";
import { installSignalQuitWatch } from "./signal-quit-watch";
import { initNativeNotifications } from "./native-notifications";
import { adoptNativeWindowsMenu } from "./native-window-menu";
import { initNativeMouseNav } from "./native-mouse-nav";
import { initNativeSessionEnd } from "./native-session-end";
import { quitForSessionEnd, requestQuit } from "./quit-request";
import { restartGate } from "./restart-gate";
import { handleNotificationClick } from "./notification-click";
import { markPendingDeepLinkNav } from "./deep-link-nav";
import { resolveDeepLink } from "./deep-link";
import { parseDeepLink } from "../shared/deep-link";
import { createLogger, getLogFile, getLogPath, writeLogOffThread, writeLogOnTheSpot } from "./logger";
import { showWindowsLaunchFailure, webView2Missing, windowsLaunchMessage } from "./windows-launch";
import { redirectHostStderr, scheduleReportPreviousHostCrashes } from "./host-crash-capture";
import { dropTaskEnvFromOsLaunch, readParentPid } from "./launch-origin";
import { writeAppReadyMarker } from "./app-ready-marker";
import {
	buildRendererUnavailableDiagnostic,
	createRendererReadinessWatchdog,
	resolveRendererReadyTimeoutMs,
} from "./renderer-readiness";
import { hardExit } from "./hard-exit";
import { CLI_EXIT_CODE_RENDERER_UNAVAILABLE } from "../shared/cli-exit-codes";
import { DEV3_HOME, freshDataHome } from "./paths";
import { resolveAccountHome, resolveUserHome } from "../shared/user-home";
import { normalizeEnvPath } from "../shared/env-path";
import { applyFullShellEnvToProcess, getShellRcFiles, getUserShell, resolveShellEnv } from "./shell-env";
import { resetEnvFromDev3Pane } from "./pane-launch-env";
import { takeHttpRequestLimit } from "../shared/http-request-limit";
import { startSocketServer, stopSocketServer } from "./cli-socket-server";
import { restoreCompletionRequests } from "./completion-request-restore";
import { startRemoteAccessServerGuarded, setRemoteAccessStatusHook } from "./remote-access-server";
import { writeSystemClipboard } from "./system-clipboard";
import { stopTunnel } from "./cloudflare-tunnel";
import { killModelSidecarNow } from "./model-sidecar";
import { closeAwsSignIns, parkCommandsForQuit } from "./rpc-handlers/harness-conversation";
import { installAgentSkills } from "./agent-skills";
import { installAgentKillGuard } from "./agent-kill-guard";
import { retireLowBattery } from "./low-battery";
import { managedCliWriteAllowed } from "./managed-cli-guard";
import { healClaudeAccountDirs, syncCodexAccountRules } from "./agent-accounts";
import { ensureCodexConfigFile } from "./codex-config";
import { ensureWindowsShortcuts } from "./windows-shortcuts";
import { reconcileLinuxDesktopEntry } from "./linux-desktop-entry";
import { runningLinuxBundleRoot } from "./linux-update/apply";
import { buildSourceLabel, makeTitle } from "./app-utils";
import { buildApplicationMenu, getMenuContext, MENU_ACTIONS, onMenuContextChange, type MenuContext } from "../shared/application-menu";
import { openLogsDirectory } from "./menu-actions";
import { disableAppNap } from "./app-nap";
import { startLoopMonitor } from "./loop-monitor";
import { startStallWatch } from "./stall-watch";
import { bindThreadScheduling, raiseAppThread } from "./thread-scheduling";
import { configureAgentUsageWorker } from "./agent-usage-scan-runner";
import { configureHandoffWorker } from "./conversation-handoff-runner";
import { configureHistorySearchWorker } from "./harness/history-search";
import { configureCommandThread } from "./harness/command-thread";
import { configureClonefileWorker } from "./cow-clone";
import { configureSpawnThreads } from "./spawn-thread";
import { configureWorktreeCleanupWorker } from "./worktree-cleanup-scheduler";
import { configureClipboardImageWorker } from "./clipboard-image-reader";
import { shouldOpenLaunchWindowInBackground } from "./fresh-start";
import { createAppWindow, focusFocusedWindow, getFocusedWindow, getWindowCount, handleDisplayConfigurationChange, loadWindowSession, replaceWindow, sendToFocusedWindow, setOpenNewWindow, flushWindowState } from "./window-manager";
import { setExtensionsKillSwitch } from "./extensions";
import type { WindowState } from "./window-state";
import { pushEverywhere } from "./push-targets";
import electrobunConfig, { cliBinaryName } from "../../electrobun.config";
import { BUILD_BRANCH, BUILD_CHANNEL, BUILD_COMMIT, BUILD_TIME, UPDATES_DISABLED } from "../shared/build-info.generated";
import { installManagedCli } from "./managed-cli-install";
import { existsSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { rehydrateTaskLifecycles } from "./lifecycle/rehydrate";
import { decideLaunchActivation, handOffToRunningInstance, isWarnableMacPeer, requestOverUnixSocket, setLaunchActivationHost, setRunningPeerNotice, shouldTryLaunchHandoff } from "./launch-handoff";
import { discoverPeerSockets } from "./instance-broadcast";
import { scheduleStartupHostImagePrune } from "./native-host-image-prune-schedule";
import { scheduleBrokenUploadCleanup } from "./uploaded-files";

const log = createLogger("main");
writeLogOffThread();

// ── Global crash handlers ──
// Catch any unhandled exceptions/rejections BEFORE they kill the process.
// These are the last line of defense — if we get here, something is very wrong.
process.on("uncaughtException", (err) => {
	log.error("UNCAUGHT EXCEPTION — process will crash", {
		error: String(err),
		stack: err?.stack ?? "no stack",
		name: err?.name ?? "unknown",
	});
	console.error("UNCAUGHT EXCEPTION:", err);
});

process.on("unhandledRejection", (reason) => {
	const err = reason instanceof Error ? reason : new Error(String(reason));
	log.error("UNHANDLED REJECTION — promise rejected without .catch()", {
		error: String(err),
		stack: err?.stack ?? "no stack",
		name: err?.name ?? "unknown",
	});
	console.error("UNHANDLED REJECTION:", reason);
});

const APP_VERSION = electrobunConfig.app.version;
/** What the macOS handoff compares (a replaced bundle keeps its path); the time covers an "unknown" commit. */
const LAUNCH_BUILD = `${APP_VERSION}+${BUILD_COMMIT}@${BUILD_TIME}`;

let lastBuildTime = BUILD_TIME;

log.info(`=== dev-3.0 starting [${lastBuildTime}] ===`);
log.info("All data at", { dir: DEV3_HOME });
log.info("Log files", { dir: getLogPath() });

// Before starting background work or opening any window, including a restored one.
if (process.platform === "win32" && await webView2Missing()) await failDesktopLaunch("missing-webview2");

const httpRequestLimit = takeHttpRequestLimit(process.env);
log.info("HTTP requests at once", { limit: httpRequestLimit });

// Claimed before the launch env is cleaned below; sent only once a renderer is up (readiness below).
const sendThanksPage = claimThanksPage({
	freshDataHome,
	dev3Home: DEV3_HOME,
	buildChannel: BUILD_CHANNEL,
	platform: process.platform,
	env: { ...process.env },
	accountHome: resolveAccountHome(),
	optedOut: () => telemetryOptOutSync() !== null,
	open: (page) => openInDefaultBrowser(page, process.platform, Utils.openExternal),
});

// First: before skills install into the Claude config dir, any tmux server start, or any env read.
{
	const removed = resetEnvFromDev3Pane(process.env);
	if (removed.length > 0) log.info("Started inside a dev3 pane: dropped its launch env", { removed });
}

// ── macOS: an app `open`ed from a dev3 pane is not that task's guest ──
// First, before the socket sidecar, launch handoff or any other DEV3_TASK_ID read.
{
	const removed = dropTaskEnvFromOsLaunch(process.env, { platform: process.platform, ppid: process.ppid, parentOf: readParentPid });
	if (removed.length > 0) log.info("Launched by the OS: dropped the task env inherited from a dev3 pane", { removed });
}

// ── Linux and macOS: a relaunch hands off to the running instance (issue #2039) ──
// Before anything writes shared state: a window-less instance left behind by
// a closed window opens a window instead of a second backend starting.
if (shouldTryLaunchHandoff({ platform: process.platform, env: process.env })) {
	const handoff = await handOffToRunningInstance({
		peers: discoverPeerSockets,
		request: requestOverUnixSocket,
		bundle: PATHS.VIEWS_FOLDER,
		build: LAUNCH_BUILD,
		isWarnablePeer: process.platform === "darwin" ? isWarnableMacPeer : undefined,
	});
	if (handoff.takenOverBy) {
		log.info("A running instance opened its window for this launch - exiting", { endpoint: handoff.takenOverBy });
		writeLogOnTheSpot();
		await hardExit(0);
	}
	if (handoff.conflicts.length > 0 && process.platform === "darwin") {
		log.warn("Another dev3 build is running on the same data - warning the user", { conflicts: handoff.conflicts });
		setRunningPeerNotice(handoff.conflicts);
	}
}

// ── macOS: this thread answers every click, key and terminal, so it must not wait behind agents' work ──
const threadScheduling = await bindThreadScheduling(process.platform);
raiseAppThread(threadScheduling);

// After the handoff: a relaunch that exits there must not add a crash file or prune a real crashed run's.
await redirectHostStderr({ appBuild: LAUNCH_BUILD });
scheduleReportPreviousHostCrashes();

// ── Search PATH, before ANY binary lookup ──
// Windows spells the variable `Path`; a JS env object need not fold the case, and
// on a real Windows run `process.env.PATH` was undefined while other variables
// read fine — so git resolved to "not found" despite being installed.
{
	const result = normalizeEnvPath(process.env);
	if (result.outcome === "aliased") {
		log.info("Search PATH aliased to the canonical key", { fromKey: result.fromKey, length: result.length });
	} else if (result.outcome === "missing") {
		// Names only, never values: enough to identify who trimmed the environment.
		log.error("No search PATH in this process environment — binary lookups will fail", {
			envKeys: result.envKeys.join(","),
		});
	}
}

// NOTE: We deliberately do NOT process.chdir() away from the .app bundle.
// electrobun resolves native resources and the `views://` protocol relative to
// process.cwd(), so moving cwd blanks the desktop window ("Resource not found").
// The brew-upgrade/in-app-update ENOENT hazard it was meant to fix — a child
// inheriting a since-deleted bundle cwd — is instead handled in spawn.ts, which
// pins cwd-less children to DEV3_HOME without ever moving the process. See
// decisions/2026/07/06/no-chdir-pin-child-cwd.md.

// ── CLI binary + agent skills + shell PATH (FIRST — before any async work) ──
// These must run before resolveShellEnv() because existing tmux sessions
// (from a previous app instance) may already have agents trying to use the CLI.
// resolveShellEnv() can take 5-30s on machines with heavy .zshrc — installing
// the CLI after it means agents hit "no such file or directory" on startup.
{
	const { existsSync: fExists, readFileSync: fRead, appendFileSync: fAppend } = await import("node:fs");
	const { resolve: fResolve } = await import("node:path");

	// Copy the compiled CLI binary from the app bundle to ~/.dev3.0/bin/, plus the
	// sidecar its `dev3 remote` uses to find this bundle's UI (managed-cli-install.ts).
	// A single binary ships: `dev3` is both the CLI and — via `dev3 remote` — the
	// headless server (the server is bundled behind a dynamic import; see
	// src/cli/commands/remote.ts). Overwritten on every start so it always
	// matches the running app version.
	// Production: PATHS.VIEWS_FOLDER (<bundle>/Resources/app/views/) → ../cli/<name>
	// Dev fallback: import.meta.dir (src/bun/) → ../cli/<name>
	const cliBinDir = `${DEV3_HOME}/bin`;

	// Windows ships `dev3.exe`; the bundle name is owned by electrobun.config so
	// the copy map and this install path can never disagree.
	//
	// A dev-channel build (`bun run dev`) is deliberately not allowed here: this
	// copy owns the CLI every agent on the machine runs, and a worktree build
	// landing on it silently swaps everyone onto an unmerged branch. See
	// managed-cli-guard.ts.
	if (managedCliWriteAllowed(PATHS.VIEWS_FOLDER, DEV3_HOME)) {
		const name = cliBinaryName();
		installManagedCli({
			name,
			binDir: cliBinDir,
			sources: [fResolve(PATHS.VIEWS_FOLDER, "..", "cli", name), fResolve(import.meta.dir, "..", "cli", name)],
			viewsDir: PATHS.VIEWS_FOLDER,
			commit: BUILD_COMMIT,
		}, log);
		installAgentKillGuard();
	}

	// Install dev3 skill into all supported AI agent directories (~/.claude, ~/.codex, etc.).
	// Overwritten on every start to match the running app version (same pattern as CLI binary).
	await installAgentSkills({ configureCodex: false });
	await retireLowBattery(homedir());

	// Append ~/.dev3.0/bin to the user's shell rc files (idempotent).
	// This makes `dev3` available in all terminals, not just worktree tmux
	// sessions. For bash this targets both the login profile and .bashrc — see
	// getShellRcFiles for why login bash (macOS / tmux) needs the former.
	const shell = getUserShell();
	process.env.SHELL = shell;
	const home = resolveUserHome();
	const marker = ".dev3.0/bin";
	const rcFiles = getShellRcFiles(shell, home, fExists);
	if (rcFiles.length === 0) {
		log.warn("Skipping shell profile PATH update for unsupported shell", { shell });
	} else {
		for (const rcFile of rcFiles) {
			try {
				const content = fExists(rcFile) ? fRead(rcFile, "utf-8") : "";
				if (!content.includes(marker)) {
					fAppend(rcFile, `\n# dev3.0 CLI\nexport PATH="$HOME/.dev3.0/bin:$PATH"\n`, "utf-8");
					log.info("Shell profile updated with dev3 PATH", { rcFile });
				} else {
					log.info("Shell profile already contains dev3 PATH", { rcFile });
				}
			} catch (err) {
				log.warn("Failed to update shell profile (non-fatal)", { rcFile, error: String(err) });
			}
		}
	}
}

// ── Resolve user's shell environment (PATH + LANG + key gh config vars) ──
// macOS .app bundles inherit a minimal env: PATH=/usr/bin:/bin:/usr/sbin:/sbin,
// no LANG. Without LANG, tmux replaces non-ASCII chars (Cyrillic, etc.) with
// underscores. Resolve both from the user's login shell BEFORE starting the PTY.
const originalPath = process.env.PATH;
const originalLang = process.env.LANG;
const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
const originalGhConfigDir = process.env.GH_CONFIG_DIR;
const originalSshAuthSock = process.env.SSH_AUTH_SOCK;
const shellEnv = await resolveShellEnv();
if (shellEnv.path) {
	process.env.PATH = shellEnv.path;
	log.info("Shell PATH resolved", {
		original: originalPath,
		resolved: shellEnv.path,
	});
} else {
	log.warn("Could not resolve shell PATH, using original", { path: originalPath });
}

// Ensure well-known user binary directories are in PATH.
// Some shells/configs don't add these, but tools like pip, pipx, and
// Claude CLI install binaries there. Append missing dirs that exist on disk.
{
	const home = process.env.HOME;
	if (home) {
		const userBinDirs = [
			`${home}/.local/bin`,
			`${home}/bin`,
		];
		for (const dir of userBinDirs) {
			if (!process.env.PATH?.includes(dir) && existsSync(dir)) {
				process.env.PATH = `${process.env.PATH}:${dir}`;
				log.info("Appended user bin dir to PATH", { dir });
			}
		}
	}
}

// Codex profile migration depends on `codex --version`. Run it only after the
// user's shell PATH is available; the app bundle starts with a minimal PATH.
await ensureCodexConfigFile(homedir());
syncCodexAccountRules();
healClaudeAccountDirs();

// Windows has no other entry point: nothing but the unpublished Setup extractor
// ever writes a .lnk, so without this a zip user cannot start dev3 after a reboot.
// The channel decides the shortcut's name, so a wrong one would leave two icons.
if (process.platform === "win32") {
	getLocalVersion()
		.then(({ channel }) =>
			ensureWindowsShortcuts({
				identifier: electrobunConfig.app.identifier,
				channel,
			}),
		)
		.catch((err) => log.warn("Skipping Windows shortcuts: the local channel is unknown", { error: String(err) }));
}

// An updater older than #2553 installed into a second bundle; the entry must follow the one running.
if (process.platform === "linux") {
	Promise.all([getLocalVersion(), Updater.appDataFolder()])
		.then(([{ version, channel }, appDataFolder]) => {
			if (updatesDisabled(channel)) return;
			const runningRoot = runningLinuxBundleRoot(PATHS.VIEWS_FOLDER);
			const result = reconcileLinuxDesktopEntry({
				home: resolveUserHome(),
				runningRoot,
				runningVersion: version,
				updaterAppRoot: resolve(appDataFolder, "app"),
				hostTaskId: process.env.DEV3_TASK_ID || null,
			});
			log.info("Linux desktop entry reconciled", { result, runningRoot });
		})
		.catch((err) => log.warn("Could not reconcile the Linux desktop entry", { error: String(err) }));
}

if (shellEnv.lang) {
	process.env.LANG = shellEnv.lang;
	log.info("Shell LANG resolved", {
		original: originalLang,
		resolved: shellEnv.lang,
	});
} else if (!process.env.LANG) {
	// Fallback: ensure UTF-8 even if the shell doesn't export LANG
	process.env.LANG = "en_US.UTF-8";
	log.info("LANG not found in shell, using fallback", { lang: "en_US.UTF-8" });
}

if (shellEnv.xdgConfigHome) {
	process.env.XDG_CONFIG_HOME = shellEnv.xdgConfigHome;
	log.info("Shell XDG_CONFIG_HOME resolved", {
		original: originalXdgConfigHome,
		resolved: shellEnv.xdgConfigHome,
	});
}

if (shellEnv.ghConfigDir) {
	process.env.GH_CONFIG_DIR = shellEnv.ghConfigDir;
	log.info("Shell GH_CONFIG_DIR resolved", {
		original: originalGhConfigDir,
		resolved: shellEnv.ghConfigDir,
	});
}

if (shellEnv.sshAuthSock) {
	process.env.SSH_AUTH_SOCK = shellEnv.sshAuthSock;
	log.info("Shell SSH_AUTH_SOCK resolved", {
		original: originalSshAuthSock,
		resolved: shellEnv.sshAuthSock,
	});
}

const shellSettings = await loadSettings();
applyFullShellEnvToProcess(shellEnv, shellSettings.importShellEnv !== false);
if (process.platform === "win32") await (await import("./windows-git")).configureWindowsGit(shellSettings);

// ── CLI socket server ──
// Unix domain socket on POSIX, loopback-only TCP plus an endpoint record on
// Windows (see src/bun/cli-listener.ts).
const cliSocketPath = startSocketServer();
// Same synchronous step: another dev3 sees this one alive, and no call is handled before the requests are back.
restoreCompletionRequests();
log.info("CLI socket server ready", { path: cliSocketPath });

// User-state safety snapshots: hourly copies (72 kept) of every file in the
// registry — projects, virtual projects, spaces, agents, settings, the model
// catalog — plus the daily projects.json .bak files (7 kept).
//
// The timer is the point of this block. Both schemes fired only on a save or at
// startup, so an app left running for days snapshotted nothing — 28-30 Aug 2026
// have no copy for exactly that reason, while the board was edited all three
// days. Ticking below the hourly bucket gives every hour the app is alive one,
// and it is the ONLY trigger the files outside data.ts have.
{
	// Half the hourly bucket, so no bucket can be skipped by drift.
	const STATE_BACKUP_TICK_MS = 30 * 60 * 1000;
	const { backupProjectsDaily } = await import("./data");
	const { snapshotProtectedState } = await import("./state-backup");
	const snapshotUserState = () => {
		backupProjectsDaily().catch((err) => log.warn("Daily projects backup failed (non-fatal)", { err }));
		snapshotProtectedState().catch((err) => log.warn("Hourly state backup failed (non-fatal)", { err }));
	};
	snapshotUserState();
	setInterval(snapshotUserState, STATE_BACKUP_TICK_MS).unref?.();
}

// Exclude the worktrees root from OS backups (Time Machine) once at startup.
// Best-effort; no-op on Linux and when disabled in settings.
{
	const { ensureWorktreesBackupExclusion } = await import("./backup-exclusion");
	ensureWorktreesBackupExclusion().catch((err) => {
		log.warn("Startup backup exclusion failed (non-fatal)", { err });
	});
}

// Drop agent trust registrations left by app versions that never pruned them:
// worktrees are disposable, so every dead entry is one task that already ended.
{
	const { sweepStaleWorktreeTrust } = await import("./worktree-trust");
	sweepStaleWorktreeTrust();
}

// tmux never unlinks a socket file when its server dies, and every pid-keyed
// socket name is one file that would otherwise stay forever. Conservative:
// dev3-prefixed, ours, no live server behind it, older than a minute.
{
	const { sweepDeadTmuxSockets } = await import("./tmux");
	sweepDeadTmuxSockets().catch((err) => {
		log.warn("Startup tmux socket sweep failed (non-fatal)", { err: String(err) });
	});
}

// Side-effect: starts the PTY WebSocket server (dynamic import so PATH is patched first)
const { setOnPtyDied, setOnBell, setOnPaneExited, setOnPaneKilled, setOnOsc52Copy, getActiveSessionIds, getPtyPort, registerBackpressureProbe, refreshStalePaneHooks } = await import("./pty-server");
const { setNativeDevServerProbe, setNativePaneRecordsReader, startPortScanPoller, stopPortScanPoller } = await import("./port-scanner");
const { startResourceMonitor, stopResourceMonitor } = await import("./resource-monitor");
const { startRateLimitMonitor, stopRateLimitMonitor } = await import("./rate-limit-monitor");

// Pin the tmux binary before any poller talks to the tmux server — the bare
// PATH `tmux` may be a version the running server rejects, or missing entirely
// (keg-only tmux@3.6 install). Fire-and-forget: the renderer's requirements
// check re-runs the same selection later, and both are idempotent.
{
	const { resolveTmuxBinaryAtStartup } = await import("./rpc-handlers/settings-config");
	resolveTmuxBinaryAtStartup().catch((err) => {
		log.warn("Startup tmux binary resolution failed (non-fatal)", { err: String(err) });
	});
}

// --- Main Window ---

async function getMainViewUrl(): Promise<string> {
	const channel = await Updater.localInfo.channel();
	log.info("App channel", { channel });
	return resolveMainViewUrl({
		channel,
		env: process.env,
		probe: probeDevServer,
		log: { info: (msg) => log.info(msg), warn: (msg) => log.warn(msg) },
	});
}

const url = await getMainViewUrl();
log.info("Loading URL", { url });
configureHandoffWorker(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "conversation-handoff-worker.js"));
configureClonefileWorker(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "clonefile-worker.js"));
configureClipboardImageWorker(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "clipboard-image-worker.js"));
configureWorktreeCleanupWorker(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "worktree-cleanup-worker.js"));
configureHarnessRuntime(resolve(PATHS.VIEWS_FOLDER, ".."));
configureHistorySearchWorker(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "harness-search-worker.js"));
configureSpawnThreads(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "spawn-worker.js"));
configureCommandThread(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "background-commands-worker.js"));
configureAgentUsageWorker(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "agent-usage-worker.js"));
configureFreezeDiagnostics({
	workerPath: resolve(PATHS.VIEWS_FOLDER, "..", "freeze-diagnostics", "worker.ts"),
	version: APP_VERSION, build: lastBuildTime,
});
// The saved switch decides, so a Finder launch behaves like a terminal one.
applyFreezeDiagnosticsSetting(loadSettingsSync().freezeDiagnosticsEnabled === true);
// Local page-memory log for h0x91b/dev-3.0#2370 — macOS only, never leaves the machine.
void startPageMemorySampler();
startMemoryLog(harnessWorkerHeapsHereMb);

// --- Application Menu ---

// Every rebuild must also re-register the Window menu with AppKit — see
// native-window-menu.ts. Keep both calls together here.
function installApplicationMenu(ctx: MenuContext): void {
	ApplicationMenu.setApplicationMenu(buildApplicationMenu(ctx));
	adoptNativeWindowsMenu();
}

installApplicationMenu(getMenuContext());

// Rebuild the menu whenever the renderer pushes a new context (route change).
// Items that require a task / project / terminal toggle their enabled state.
onMenuContextChange((ctx) => {
	log.debug("Menu context changed, rebuilding native menu", { hasTask: ctx.hasTask, hasProject: ctx.hasProject, hasTerminal: ctx.hasTerminal });
	installApplicationMenu(ctx);
});

// --- Main Window ---

// A created window is not a renderer: on Windows the WebView2 controller can
// fail AFTER the window exists (HRESULT 0x80070578 with no interactive desktop)
// with no JS error and a non-null window pointer. Everything below that needs a
// live webview hangs off the first `dom-ready`; silence for the whole budget
// means this launch has no UI and must leave. See renderer-readiness.ts.
const readiness = createRendererReadinessWatchdog({
	timeoutMs: resolveRendererReadyTimeoutMs(),
	onArmed: (timeoutMs) => log.info("Waiting for the renderer to report dom-ready", { timeoutMs }),
	onReady: (source, elapsedMs) => {
		log.info("Renderer ready", { source, elapsedMs });
		// Window, RPC, push transport AND a live renderer — only now is the app
		// genuinely usable, so this is where the automated packaged-build proof
		// gets its marker, carrying the measurement the budget is set against.
		// No-op without DEV3_READY_MARKER_FILE.
		writeAppReadyMarker(APP_VERSION, elapsedMs, httpRequestLimit);
		// Not before: the page says dev3 is open, and a launch with no window must not.
		sendThanksPage?.();
	},
	onTimeout: (timeoutMs) => failDesktopLaunch(timeoutMs),
});

/**
 * The desktop launch produced no renderer. Print the diagnostic, tear down
 * everything this process owns, and leave with the documented code.
 *
 * `markQuitConfirmed()` first: the `before-quit` handler below asks the renderer to
 * confirm, and there is no renderer to answer — without this the app would sit
 * alive forever (proven on Windows, decision 174).
 */
async function failDesktopLaunch(reason: number | "missing-webview2"): Promise<void> {
	const diagnostic = buildRendererUnavailableDiagnostic(reason);
	writeLogOnTheSpot();
	log.error(diagnostic);
	// Synchronous, because hardExit() below skips any buffered flush.
	try { writeSync(2, `${diagnostic}\n`); } catch { /* stderr is closed — the log file still has it */ }
	markQuitConfirmed();
	if (process.platform === "win32") {
		await showWindowsLaunchFailure(windowsLaunchMessage(reason === "missing-webview2", resolve(getLogFile())));
	}
	if (reason !== "missing-webview2") {
		try { runGlobalQuitCleanup(); }
		catch (err) { log.error("Cleanup failed after an unusable desktop launch", { error: String(err) }); }
	}
	await hardExit(CLI_EXIT_CODE_RENDERER_UNAVAILABLE);
}

async function openMainWindow(restore?: WindowState, background = false) {
	const buildChannel = await Updater.localInfo.channel();
	return createAppWindow({
		restore,
		background,
		title: makeTitle(
			APP_VERSION,
			lastBuildTime,
			buildChannel,
			buildSourceLabel(BUILD_BRANCH, BUILD_COMMIT, UPDATES_DISABLED || buildChannel === "dev"),
		),
		url,
		handlers: handlers as unknown as Record<string, (...args: unknown[]) => unknown>,
		// The telemetry verdict and, when telemetry may run, the install's identity —
		// handed over before posthog-js boots, which happens at module import. Later
		// is too late: the renderer would mint its own id and send its first events.
		preload: telemetryBootstrapScript(),
		onDomReady: async (win) => {
			// dom-ready is the readiness contract: it only fires once a webview
			// actually rendered, so it is the one signal that proves a renderer.
			// The first report writes the proof marker (see the watchdog's onReady).
			readiness.markReady("dom-ready");
			if (buildChannel === "dev" && shouldAutoOpenDevTools()) {
				win.webview.openDevTools();
			}
			log.info(`DOM ready [${lastBuildTime}]`);
		},
		onExternalLink: (externalUrl) => {
			log.info("Opening external URL", { url: externalUrl });
			Utils.openExternal(externalUrl);
		},
		onFocus: () => {
			// A window gaining key focus means the app is foreground. The renderer
			// also reports this via setWindowForeground, but the native focus event
			// is the authoritative source and never races renderer mount timing.
			setAppForeground(true);
		},
	});
}

// Let RPC handlers (renderer Cmd+Shift+N) open a new window without importing
// this module.
setOpenNewWindow(() => {
	void openMainWindow();
});

// The other half of the launch handoff above: a newcomer of this same install
// asks us for a window. Bring one back if none is open, else raise the focused one.
setLaunchActivationHost((bundle, build) => {
	const decision = decideLaunchActivation({
		platform: process.platform,
		bundle,
		ownBundle: PATHS.VIEWS_FOLDER,
		build,
		ownBuild: LAUNCH_BUILD,
		hostTaskId: process.env.DEV3_TASK_ID || null,
		devLaunch: process.env.DEV3_FRESH_START === "1",
		windowCount: getWindowCount(),
	});
	if (decision.activated) {
		log.info("Launch handoff accepted", { opening: decision.open === true });
		if (decision.open) void openMainWindow();
		else focusFocusedWindow();
	}
	return { activated: decision.activated, reason: decision.reason, build: decision.build };
});

// Reopen every window the last session ended with, each on its own saved
// screen/geometry. A first run (or fresh-start dev mode) has no session and
// gets the usual single window.
// Before any window loads, or the first artifact of this session reopens in the
// presentation the previous session froze with. Consumes at most one piece of
// evidence and writes at most one setting; a healthy launch does neither.
try {
	const outcome = await applyArtifactFreezeRecovery();
	if (outcome.enabled) log.warn("Artifacts switched to the popup after a frozen session", { freezeAt: outcome.freezeAt });
} catch (err) {
	log.warn("Artifact freeze recovery failed (non-fatal)", { error: String(err) });
}

const restoreSession = loadWindowSession();
if (restoreSession.length > 1) log.info("Restoring window session", { windows: restoreSession.length });
// A dev launch (`bun run dev` / the task dev server) must not pull the user out
// of whatever they are doing: the window opens minimized without activating the
// app. Only these launch windows — a window the user opens later comes to the front.
const launchInBackground = shouldOpenLaunchWindowInBackground();
initWorkHistory();
const primaryWindow = await openMainWindow(restoreSession[0], launchInBackground);
log.info("Main window created", { background: launchInBackground });
for (const state of restoreSession.slice(1)) await openMainWindow(state, launchInBackground);
// Creation order decides key focus, so hand it back to the primary window.
if (restoreSession.length > 1) {
	try { primaryWindow.focus(); } catch (err) { log.debug("Focusing the restored primary window failed", { error: String(err) }); }
}
readiness.arm();

// Wire push messages. Every push in this file goes through `pushEverywhere`, so
// an open window and an attached browser always hear the same events.
setPushMessage((name, payload) => {
	log.debug("Push to renderer", { name });
	pushEverywhere(name, payload);
});

// Initialize the backend gate before background pollers and CLI requests can
// raise agent notifications. Queued entries flush when Focus Mode is disabled.
setFocusMode(loadSettingsSync().focusMode === true);
// Before any poller or CLI request reads a board: harness tasks stay hidden while dev3 Agent is off.
setOwnHarnessEnabled(ownHarnessOn(loadSettingsSync()));

applySavedTmuxPanePreferences(loadSettingsSync());

// `exposedPortsChanged` rides its own hook because port-tunnels lives below
// rpc-handlers — same broadcast target as above.
import("./port-tunnels").then(({ setPortTunnelsPushHook }) => {
	setPortTunnelsPushHook(pushEverywhere);
}).catch((err) => log.warn("port-tunnels push hook setup failed", { error: String(err) }));
import("./account-login-terminal").then(({ setAccountLoginPush }) => {
	setAccountLoginPush(pushEverywhere);
}).catch((err) => log.warn("account-login push hook setup failed", { error: String(err) }));

// Start remote access server (serves UI + RPC + PTY proxy on LAN, or on loopback
// only when the localNetworkAccess setting is off).
//
// Guarded, and that guard is load-bearing: `Bun.serve` throws synchronously on a
// taken port, and this is a top-level await, so an unguarded throw skips every
// line below it — lifecycle rehydration and all nine background schedulers — and
// Electrobun kills the worker outright a millisecond after the window appeared.
// A failure here is a failure of remote access ALONE; it never costs the app.
setRemoteAccessStatusHook((status) => {
	pushEverywhere("remoteAccessStatusChanged", status);
});
await startRemoteAccessServerGuarded({
	rpcHandler: async (method: string, params: any) => {
		const handler = (handlers as any)[method];
		if (!handler) throw new Error(`Unknown RPC method: ${method}`);
		return await handler(params);
	},
	getPtyPort,
	registerBackpressureProbe,
	onQrTokenConsumed: () => {
		getPushMessage()?.("qrTokenConsumed", {});
	},
});

// Agents live in this process: a hidden window must not slow them down.
void disableAppNap();

// Diagnostic: log whenever the Bun event loop is blocked for 200 ms or more.
// Silent during normal operation — only fires on stalls (e.g. accidental
// sync I/O, GC pauses, runaway regex).
startLoopMonitor(threadScheduling);
// macOS: another thread saves this thread's stack while it is stuck.
startStallWatch(resolve(PATHS.VIEWS_FOLDER, "..", "workers", "stall-watch-worker.js"), threadScheduling?.threadId);

// The renderer half of the same idea: a wedged window cannot report itself, so we
// judge the silence between its heartbeats from here. See renderer-watchdog.ts.
startRendererWatchdog({
	context: () => {
		const { projectId, taskId } = getActiveContext();
		return { activeProject: projectId?.slice(0, 8) ?? null, activeTask: taskId?.slice(0, 8) ?? null };
	},
	// A window that goes quiet with an artifact in it leaves a record on disk, so
	// the next launch can put artifacts in the popup instead. See
	// artifact-freeze-recovery.ts — association, not a proven cause.
	// Written synchronously: the app may be force-quit seconds from now, and a
	// write that has not landed by then is the same as no evidence at all.
	onFreezeEvidence: recordArtifactFreezeEvidence,
	onFreezeRecovered: markArtifactFreezeRecovered,
	hostInputIdleMs,
});

// Reconcile persisted lifecycle hints before background activity starts.
await rehydrateTaskLifecycles();
startAutoHibernate();

// Start background merge detection poller
startMergeDetectionPoller();
startBoardCopy();

// Start background PR detection poller (auto-moves review-by-user → review-by-colleague)
startPRDetectionPoller();

// The board's dev-server read needs the native aux pane, which lives behind
// `bun:ffi` — injected here instead of imported by the poller (see
// `setNativeDevServerProbe`).
const nativeScanReaders = await import("./native-scan-readers");
setNativeDevServerProbe(nativeScanReaders.probeNativeDevServer);
setNativePaneRecordsReader(nativeScanReaders.nativePaneRecordsReader);

// Start background port scan poller (detects listening TCP ports per task)
startPortScanPoller(
	(name, payload) => {
		try {
			pushEverywhere(name, payload);
		} catch (err) {
			log.error("Failed to push port update", { error: String(err) });
		}
	},
	getActiveSessionIds,
);

// Watch the display layout (no such event exists in Electrobun — see display-watch).
// Logs both sides of the geometry after a resolution change or a wake, and pulls a
// window back if the new layout left part of it on no screen.
startDisplayWatch({
	getDisplays: () => Screen.getAllDisplays(),
	onChange: ({ reason, displays }) => {
		recordFreezeDiagnostic({ kind: "display", reason });
		handleDisplayConfigurationChange(reason, displays);
	},
});

// Start background resource usage monitor (discovers tmux sessions directly, not via pty-server)
startResourceMonitor((name, payload) => {
	try {
		pushEverywhere(name, payload);
	} catch (err) {
		log.error("Failed to push resource usage update", { error: String(err) });
	}
}, harnessWorkerHeapsMb);

// Bring the model-catalog proxy up before anything asks for it, so an agent
// launched right after boot does not wait on a cold start. Detached and delayed
// for the same reason as the scan below: the first paint comes first.
setTimeout(() => {
	import("./model-sidecar")
		.then(({ autostartModelSidecar }) => autostartModelSidecar())
		.catch((err) => log.warn("Model proxy autostart could not be scheduled", { error: String(err) }));
}, 1500);

scheduleStartupHostImagePrune();
scheduleBrokenUploadCleanup();

// Report processes earlier versions leaked out of finished task worktrees. Detect
// only, never kill: ending a user's process needs a click (PRODUCT_UX_BIBLE §12.6).
// Detached so a slow lsof cannot delay the window, and delayed so it does not
// compete with the first paint.
setTimeout(() => {
	void (async () => {
		try {
			const { scanWorktreeOrphans } = await import("./rpc-handlers/agent-usage");
			const groups = await scanWorktreeOrphans();
			if (groups.length === 0) return;
			log.warn("Leftover processes found in finished tasks' worktrees", {
				tasks: groups.length,
				processes: groups.reduce((sum, group) => sum + group.processCount, 0),
				rss: groups.reduce((sum, group) => sum + group.rss, 0),
				shortIds: groups.map((group) => group.shortId),
			});
		} catch (err) {
			log.warn("Startup orphan-process scan failed", { error: String(err) });
		}
	})();
}, 5_000);

// Start background agent rate-limit monitor (Claude dump / Codex rollouts + monthly credits)
startRateLimitMonitor((name, payload) => {
	try {
		pushEverywhere(name, payload);
	} catch (err) {
		log.error("Failed to push rate-limit update", { error: String(err) });
	}
});

// Every clock-driven background job (automations, "Start in", "Send later", keep-alive,
// worktree cleanup, focus tracking). headless-entry.ts starts the same set the same way.
const { startBackgroundSchedulers, stopBackgroundSchedulers } = await import("./background-schedulers");
startBackgroundSchedulers();

// Wire PTY death notifications. This is what replaces a dead terminal with the
// "session ended" screen, so it has to reach an attached browser too — without it
// a phone keeps rendering a terminal that exited minutes ago.
setOnPtyDied((sessionKey) => {
	try {
		if (sessionKey.startsWith("project-")) {
			const projectId = sessionKey.slice(8);
			log.info("Project terminal died, notifying clients", { projectId: projectId.slice(0, 8) });
			pushEverywhere("projectPtyDied", { projectId });
		} else {
			log.info("PTY died, notifying clients", { taskId: sessionKey.slice(0, 8) });
			pushEverywhere("ptyDied", { taskId: sessionKey });
			// A dev3 task's terminal held only agents that joined it: with it gone the task is its own agent's again.
			void import("./rpc-handlers/tmux-pty/dev3-terminal").then((m) => m.forgetEndedDev3Terminal(sessionKey));
		}
	} catch (err) {
		log.error("Failed to notify clients about PTY death", {
			sessionKey: sessionKey.slice(0, 8),
			error: String(err),
			stack: (err as Error)?.stack ?? "no stack",
		});
	}
});

// Wire terminal bell notifications
setOnBell((sessionKey) => {
	try {
		// Project terminals are plain shells — skip bell/auto-status logic
		if (sessionKey.startsWith("project-")) return;

		log.debug("Terminal bell", { taskId: sessionKey.slice(0, 8) });
		// Auto-move task from "in-progress" to "user-questions" on bell
		handleBellAutoStatus(sessionKey).catch((err) => {
			log.error("handleBellAutoStatus unhandled error", { error: String(err) });
		});
	} catch (err) {
		log.error("Failed to handle terminal bell", {
			taskId: sessionKey.slice(0, 8),
			error: String(err),
			stack: (err as Error)?.stack ?? "no stack",
		});
	}
});

setOnOsc52Copy((payload) => {
	// Write directly to the host clipboard. The renderer cannot do this
	// reliably — navigator.clipboard.writeText() in Electrobun WKWebView
	// requires a user gesture, and an async WS message is not one.
	const tool = writeSystemClipboard(payload.text);
	if (tool) {
		log.info("OSC 52 written to host clipboard", {
			taskId: payload.taskId.slice(0, 8),
			len: payload.len,
			tool,
		});
	}
	// Still forward to renderer (diagnostics) and remote browser clients
	// (where the user's clipboard is the browser, not the host).
	try {
		pushEverywhere("osc52Clipboard", payload);
	} catch (err) {
		log.error("Failed to forward OSC 52 clipboard payload", {
			taskId: payload.taskId.slice(0, 8),
			error: String(err),
		});
	}
});

// Wire pane-exited notifications — remove dead pane entries from sessionState
setOnPaneExited((taskId, paneId) => {
	routePaneExited(taskId, paneId).catch((err) => {
		log.error("routePaneExited unhandled error", { error: String(err) });
	});
});

setOnPaneKilled((sessionName) => {
	routePaneKilled(sessionName).catch((err) => {
		log.error("routePaneKilled unhandled error", { error: String(err) });
	});
});

// Task sessions outlive the app: re-point those whose pane-exited hook is missing or on a dead port.
void refreshStalePaneHooks().catch((err) => log.warn("Refreshing stale pane-exited hooks failed", { error: String(err) }));

function runGlobalQuitCleanup(): void {
	writeLogOnTheSpot();
	// First: nothing below may keep typed text from the disk, and an update's restart comes this way too.
	flushUnsentTextNow();
	flushUsageReadingsNow();
	restartGate.commitPaused();
	recordHarnessQuit();
	noteHarnessQuit(isUpdateRelaunch() ? "app-update" : "app-quit");
	log.info("App is quitting, running global cleanup");
	stopFreezeDiagnostics();
	stopAgentMessageLogWatches();
	stopBoardCopy();
	claudeSessionWatches.close();
	codexTurnWatches.close();
	// Snapshot window geometry so an update restart reopens on the same screen.
	try { flushWindowState(); } catch (err) { log.warn("flushWindowState failed", { error: String(err) }); }
	stopAutoHibernate();
	try { stopPortScanPoller(); } catch (err) { log.warn("stopPortScanPoller failed", { error: String(err) }); }
	try { void stopBackgroundSchedulers(); } catch (err) { log.warn("stopBackgroundSchedulers failed", { error: String(err) }); }
	try { stopResourceMonitor(); } catch (err) { log.warn("stopResourceMonitor failed", { error: String(err) }); }
	try { stopRateLimitMonitor(); } catch (err) { log.warn("stopRateLimitMonitor failed", { error: String(err) }); }
	try { stopSocketServer(); } catch (err) { log.warn("stopSocketServer failed", { error: String(err) }); }
	// Tear down every per-task cloudflared process spawned by the GUI's
	// `Expose port` button or by `--expose-ports`. Leaving them running
	// would orphan tunnels (and trycloudflare quotas) on app exit.
	import("./port-tunnels").then(({ cleanupAllTunnels }) => cleanupAllTunnels()).catch(() => { /* shutdown — best-effort */ });
	try { stopTunnel(); } catch (err) { log.warn("stopTunnel failed", { error: String(err) }); }
	// A sign-in terminal is ours alone: stop it and release its staged dir.
	import("./account-login-terminal").then(({ accountLogins }) => accountLogins.closeAll()).catch(() => { /* shutdown — best-effort */ });
	// Sync: the runtime exits without returning to JS, so nothing awaited here would run.
	try { closeAwsSignIns(); } catch (err) { log.warn("closeAwsSignIns failed", { error: String(err) }); }
	// The model-catalog proxy dies with the app — an orphan would keep holding a
	// loopback port and the user's provider keys in memory.
	try { killModelSidecarNow(); } catch (err) { log.warn("killModelSidecarNow failed", { error: String(err) }); }
}

// Terminal/OS signals (Ctrl+C, kill) bypass the quit dialog below. A runtime that
// delivers them to JS hits the listener; on macOS they arrive as a native quit request.
installSignalQuitConfirmation();
const signalQuitWatch = await installSignalQuitWatch();

// Single quit gate for EVERY quit trigger: Cmd+Q, menu Quit, dock Quit, updater restart. Fires once per attempt.
//
// A quit nobody confirmed is cancelled and decided in `requestQuit` (quit-request.ts): at once when nothing works, else
// a window asks. A confirmed one tears down and exits.
//
// With `exitOnLastWindowClosed: false`, closing the last window keeps the app alive in the dock and is no quit. If a
// window is open we focus it (a dock right-click → Quit does not activate the app, so the dialog would sit hidden
// behind other apps) and push the dialog to it; if none is, we reopen one and let it PULL the pending flag on mount: a
// push would race the not-yet-mounted renderer and get lost.
Electrobun.events.on("before-quit", (e: { response?: { allow: boolean } }) => {
	const signal = signalQuitWatch?.consume();
	if (signal && !isQuitConfirmed()) {
		log.info("Quit requested by a signal - skipping the confirmation dialog", { signal });
		markQuitConfirmed();
	}
	if (!isQuitConfirmed()) {
		e.response = { allow: false };
		void requestQuit({
			quit: () => Utils.quit(),
			ask: () => {
				if (getFocusedWindow()) {
					log.info("Quit intercepted: agents work, asking in the focused window");
					focusFocusedWindow();
					sendToFocusedWindow("showQuitDialog");
				} else {
					log.info("Quit intercepted with no window: reopening one to ask");
					markQuitDialogPending();
					void openMainWindow();
				}
			},
			ackTimeoutMs: quitDialogAckTimeoutMs(!!getFocusedWindow()),
		});
		return;
	}
	if (holdQuitForCardMoves(() => Utils.quit())) {
		log.info("Quit waits for card moves that have not landed yet");
		e.response = { allow: false };
		return;
	}
	parkCommandsForQuit();
	runGlobalQuitCleanup();
});

// A macOS logout, restart or shutdown: never asked about and never held up.
initNativeSessionEnd(() => quitForSessionEnd(() => {
	parkCommandsForQuit();
	runGlobalQuitCleanup();
	// `Utils.quit()` would wait 5 s for an event loop that macOS holds until the app is gone.
	void hardExit(0);
}));

// A native notification click (macOS shim) only brings the window forward —
// see src/bun/notification-click.ts. Platforms without the shim get no click
// callback at all, and app focus/reopen events never imply a click.
const nativeNotificationClicks = initNativeNotifications(() => {
	const outcome = handleNotificationClick({ getWindowCount, openMainWindow, isAppForeground, focusFocusedWindow });
	log.info("[notif] native notification click", { outcome });
});
log.info(`[notif] click channel: ${nativeNotificationClicks ? "native delegate (foreground only)" : "none"}`);

// Mouse Back/Forward buttons that the driver sends as swipes (Logi Options+).
initNativeMouseNav((action) => sendToFocusedWindow("menuAction", { action }));

// Inbound `dev3://…` deep links (macOS only — Electrobun registers the scheme
// via CFBundleURLTypes, requires the app to live in /Applications). We resolve
// the target against on-disk data, then navigate: push to the open window, or
// (window-less in the dock) stash it and let
// the reopened renderer pull it on mount. See decisions/2026/08/04/dev3-url-scheme-deep-links.md.
Electrobun.events.on("open-url", async (e: { data: { url: string } }) => {
	const raw = e.data?.url ?? "";
	log.info("[deep-link] open-url received", { url: raw });
	const target = parseDeepLink(raw);
	if (!target) {
		log.warn("[deep-link] unrecognized URL — ignoring", { url: raw });
		return;
	}
	let nav;
	try {
		nav = await resolveDeepLink(target);
	} catch (err) {
		log.error("[deep-link] resolution failed", { error: String(err), kind: target.kind });
		return;
	}
	if (!nav) {
		log.warn("[deep-link] target not found — ignoring", { kind: target.kind });
		return;
	}
	if (getWindowCount() === 0) {
		markPendingDeepLinkNav(nav);
		void openMainWindow();
		return;
	}
	focusFocusedWindow();
	sendToFocusedWindow("openDeepLink", nav);
});

Electrobun.events.on("reopen", () => {
	// With `exitOnLastWindowClosed: false` the app can sit window-less in the
	// dock. A dock-icon click (reopen) should bring a window back, like any mac
	// app.
	if (getWindowCount() === 0) {
		log.info("Reopen with no window — opening a fresh window");
		void openMainWindow();
	}
});

// Helper to push update progress to the renderer
const sendUpdateProgress = (status: string, progress?: number) => {
	pushEverywhere("updateDownloadProgress", { status, progress });
};

onUpdaterDownloadProgress(sendUpdateProgress);
attachUpdaterStatusFeed();

// --- Menu Event Handlers ---

Electrobun.events.on("application-menu-clicked", async (e) => {
	// Most menu actions target the currently focused window; a few (update
	// progress, broadcast notifications) reach all windows via broadcast.
	const focused = getFocusedWindow();

	if (e.data.action === MENU_ACTIONS.newWindow) {
		log.info("Menu: open new window");
		await openMainWindow();
		return;
	}

	if (e.data.action === MENU_ACTIONS.hardRefresh) {
		log.info("Hard refresh — navigating to home page");
		focused?.webview.loadURL(url);
	} else if (e.data.action === MENU_ACTIONS.reloadExtensionsOff) {
		log.info("Menu: reload with extensions off");
		await setExtensionsKillSwitch(false).catch((err) => log.warn("Could not save the extensions switch", { error: String(err) }));
		await replaceWindow(focused, (restore) => openMainWindow(restore));
	} else if (e.data.action === MENU_ACTIONS.featureFlags) {
		sendToFocusedWindow("showFeatureFlags", {});
	} else if (e.data.action === MENU_ACTIONS.terminalPerfOverlay) {
		sendToFocusedWindow("toggleTerminalPerf", {});
	} else if (e.data.action === MENU_ACTIONS.about) {
		// The channel BAKED INTO THE BUNDLE, not the one selected in Settings: About answers
		// "which build am I running", and those two disagree for as long as a switch is
		// pending. `getLocalVersion` reads it from the bundle's version.json.
		const local = await getLocalVersion().catch(() => null);
		sendToFocusedWindow("showAbout", { version: APP_VERSION, buildChannel: local?.channel });
	} else if (e.data.action === MENU_ACTIONS.openSettings) {
		sendToFocusedWindow("navigateToSettings");
	} else if (e.data.action === MENU_ACTIONS.openNewTask) {
		sendToFocusedWindow("openCreateTaskModal");
	} else if (e.data.action === MENU_ACTIONS.openAddProject) {
		sendToFocusedWindow("openAddProjectModal");
	} else if (e.data.action === MENU_ACTIONS.gaugeDemo) {
		sendToFocusedWindow("navigateToGaugeDemo");
	} else if (e.data.action === MENU_ACTIONS.viewportLab) {
		sendToFocusedWindow("navigateToViewportLab");
	} else if (e.data.action === MENU_ACTIONS.checkForUpdates) {
		// Mirror the silent auto-update flow: check, then download in the background.
		// A ready update surfaces as the existing header "Update ready" plaque
		// (`updateAvailable`); "up to date" / errors surface as in-app toasts
		// (`updateCheckOutcome`). No native message boxes — works in remote mode too.
		try {
			const settings = await loadSettings();
			sendUpdateProgress("checking");
			const result = await checkForUpdateWithChannel(settings.updateChannel);

			if (result.devBuild) {
				sendUpdateProgress("idle");
				sendToFocusedWindow("updateCheckOutcome", { status: "dev" });
			} else if (result.error) {
				sendUpdateProgress("idle");
				sendToFocusedWindow("updateCheckOutcome", { status: "error", detail: result.error });
			} else if (result.updateAvailable) {
				// Already downloaded — answer instantly with the ready prompt instead
				// of downloading the same tar again (issue #1072).
				if (isUpdateAlreadyReady(result.hash)) {
					sendUpdateProgress("idle");
					pushEverywhere("updateAvailable", {
						version: result.version,
						changelog: result.changelog,
					});
					return;
				}
				sendUpdateProgress("downloading", 0);
				const dlResult = await downloadUpdateForChannel(settings.updateChannel, sendUpdateProgress);
				if (dlResult.ok) {
					pushEverywhere("updateAvailable", { version: result.version, changelog: result.changelog });
				} else {
					sendUpdateProgress("error");
					sendToFocusedWindow("updateCheckOutcome", { status: "error", detail: dlResult.error || "Download failed" });
				}
			} else {
				sendUpdateProgress("idle");
				sendToFocusedWindow("updateCheckOutcome", { status: "none", version: (await getLocalVersion()).version });
			}
		} catch (err) {
			sendUpdateProgress("idle");
			log.error("Menu check-for-updates failed", { error: String(err) });
			sendToFocusedWindow("updateCheckOutcome", { status: "error", detail: String(err) });
		}
	} else if (e.data.action === "terminal-soft-reset") {
		sendToFocusedWindow("terminalSoftReset");
	} else if (e.data.action === "terminal-hard-reset") {
		sendToFocusedWindow("terminalHardReset");
	} else if (e.data.action === "toggle-devtools") {
		focused?.webview.openDevTools();
	} else if (e.data.action === "open-logs-directory") {
		openLogsDirectory();
	} else if (e.data.action === "zoom-in") {
		sendToFocusedWindow("zoomIn");
	} else if (e.data.action === "zoom-out") {
		sendToFocusedWindow("zoomOut");
	} else if (e.data.action === "zoom-reset") {
		sendToFocusedWindow("zoomReset");
	} else if (e.data.action === "show-remote-qr") {
		try {
			// Fetch only the local QR (no blocking tunnel handshake) so the
			// modal opens instantly; the renderer brings the tunnel up next.
			const remoteAccess = await handlers.getRemoteAccessQR({ tunnel: false });
			sendToFocusedWindow("showRemoteAccessQR", { ...remoteAccess, autoStartTunnel: true });
		} catch (err) {
			log.error("Failed to generate QR code", { error: String(err) });
		}
	} else if (e.data.action === MENU_ACTIONS.helpGithub) {
		Utils.openExternal("https://github.com/h0x91b/dev-3.0");
	} else if (e.data.action === MENU_ACTIONS.helpReportBug) {
		Utils.openExternal("https://github.com/h0x91b/dev-3.0/issues/new");
	} else if (e.data.action === MENU_ACTIONS.helpDocumentation) {
		Utils.openExternal("https://h0x91b.github.io/dev-3.0/");
	} else {
		// Everything else (task / project / view / terminal actions that the
		// renderer is responsible for) goes through the universal `menuAction`
		// push channel. The renderer's `menuRouter` (App.tsx listener) decides
		// what to do based on its current state.
		log.debug("Routing menu action to renderer", { action: e.data.action });
		sendToFocusedWindow("menuAction", { action: e.data.action });
	}
});

// --- Auto-Update Check ---

startAutoCheck(
	() => loadSettings().then((s) => s.updateChannel),
	async (version, changelog) => {
		log.info("Auto-check found update, downloading silently...", { version });
		const settings = await loadSettings();
		sendUpdateProgress("downloading", 0);
		const dlResult = await downloadUpdateForChannel(settings.updateChannel, sendUpdateProgress);
		if (dlResult.ok) {
			log.info("Auto-download complete, notifying renderer", { version });
			const silent = !shouldAnnounceDownload(dlResult.replacedReady);
			pushEverywhere("updateAvailable", silent ? { version, changelog, silent: true } : { version, changelog });
		} else {
			log.error("Auto-download failed", { error: dlResult.error });
			sendUpdateProgress("error");
		}
	},
	(version, changelog) => {
		log.info("Re-prompting for the downloaded update", { version });
		pushEverywhere("updateAvailable", { version, changelog });
	},
);

log.info("=== dev-3.0 ready ===");
