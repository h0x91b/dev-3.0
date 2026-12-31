import { installAgentKillGuard } from "./agent-kill-guard";
import { restartGate } from "./restart-gate";
import { recordHarnessQuit } from "./harness/run-turn";
import { noteHarnessQuit } from "./harness/harness-thread";
import { stopAgentMessageLogWatches } from "./agent-message-log-watch";
import { startBoardCopy, stopBoardCopy } from "./board-copy";
import { startAutoHibernate, stopAutoHibernate } from "./auto-hibernate";
import { claudeSessionWatches } from "./claude-session-watch";
import { codexTurnWatches } from "./codex-turn-watch";
/**
 * Headless entry point for `dev3 remote`.
 *
 * This is a mirror of `src/bun/index.ts` that skips everything GUI-specific
 * (BrowserWindow, ApplicationMenu, Screen, Electrobun.events, auto-update UI).
 * The RPC handler surface, PTY server, CLI socket, git pollers, port scanner,
 * and resource monitor are identical — only the shell is replaced by the
 * remote-access HTTP/WS server which any browser can connect to.
 *
 * IMPORTANT: the DEV3_HEADLESS=1 env flag must be set BEFORE this module is
 * imported — ES module imports hoist so you can't set it here. `dev3 remote`
 * (`src/cli/commands/remote.ts → handleRemote`) takes care of it: it sets the
 * flag and THEN does `await import("../../bun/headless-entry")`. Because
 * `await import()` is a statement (not a hoisted declaration) the flag is
 * guaranteed to be in place before this module — and the electrobun-platform
 * shim it pulls in — evaluates. Never import this module statically from the
 * CLI, or the heavy backend lands in every `dev3` invocation's startup graph.
 * Booting on import keeps the process alive via its own open handles.
 */

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { initWorkHistory } from "./work-history";
import { handlers, setPushMessage, getPushMessage, setAppForeground, handleBellAutoStatus, startMergeDetectionPoller, startPRDetectionPoller, routePaneExited, routePaneKilled, setFocusMode } from "./rpc-handlers";
import { closeAwsSignIns, parkCommandsForQuit } from "./rpc-handlers/harness-conversation";
import { createLogger, getLogPath, writeLogOffThread, writeLogOnTheSpot } from "./logger";
import { applySavedTmuxPanePreferences } from "./tmux/config";
import { DEV3_HOME } from "./paths";
import { ensureDev3CliSymlink } from "./cli-self-install";
import { managedCliWriteAllowed } from "./managed-cli-guard";
import { applyFullShellEnvToProcess, getUserShell, resolveShellEnv } from "./shell-env";
import { resetEnvFromDev3Pane } from "./pane-launch-env";
import { takeHttpRequestLimit } from "../shared/http-request-limit";
import { startSocketServer, stopSocketServer } from "./cli-socket-server";
import { restoreCompletionRequests } from "./completion-request-restore";
import { startRemoteAccessServer, pushToBrowserClients, getServerPort, getAccessUrl, getStaticCode } from "./remote-access-server";
import { startTunnel, stopTunnel, isTunnelBinaryAvailable, cloudflaredInstallCommand, getTunnelUrl, retryMainTunnel } from "./cloudflare-tunnel";
import { renderHeadlessBanner, startQrAutoRefresh, stopQrAutoRefresh, markQrConsumed, printExposedPortsLive } from "./remote-console";
import { writeRemoteState, clearRemoteStateIfOwnedBy, readRemoteHandoff, readRemoteState, carriedOverState } from "./remote-state";
import { BUILD_COMMIT, BUILD_TIME, BUILD_VERSION } from "../shared/build-info.generated";
import { describeViewsDir, headlessViewsCandidates, readBundleSidecarViewsDir, resolveHeadlessViews, type HeadlessViews } from "./headless-views";
import { rehydrateTaskLifecycles } from "./lifecycle/rehydrate";
import { startSelfUpdateWatch, stopSelfUpdateWatch } from "./self-update-watch";
import { UPDATE_RESTART_EXIT_CODE, VIEWS_DIR_AUTO_ENV } from "./self-update";
import { configureAgentUsageWorker } from "./agent-usage-scan-runner";
import { configureHandoffWorker } from "./conversation-handoff-runner";
import { configureHistorySearchWorker } from "./harness/history-search";
import { configureCommandThread } from "./harness/command-thread";
import { configureClonefileWorker } from "./cow-clone";
import { configureSpawnThreads } from "./spawn-thread";
import { configureWorktreeCleanupWorker } from "./worktree-cleanup-scheduler";
import { cardMovesSettled } from "./pending-card-moves";
import { flushUnsentTextNow } from "./unsent-text-service";
import { flushUsageReadingsNow } from "./harness/usage-readings";
import { startBackgroundSchedulers, stopBackgroundSchedulers } from "./background-schedulers";
import { scheduleStartupHostImagePrune } from "./native-host-image-prune-schedule";
import { scheduleBrokenUploadCleanup } from "./uploaded-files";
import { startMemoryLog } from "./memory-log";
import { setOwnHarnessEnabled } from "./harness-visibility";
import { ownHarnessOn } from "../shared/own-harness";
import { autostartModelSidecar, killModelSidecarNow } from "./model-sidecar";
import { configureHarnessRuntime, harnessWorkerHeapsHereMb, harnessWorkerHeapsMb } from "./harness/runner";

const log = createLogger("headless");
writeLogOffThread();

// ── Global crash handlers ─────────────────────────────────────────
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

log.info(`=== dev-3.0 headless starting [${BUILD_TIME}] v${BUILD_VERSION} ===`);
log.info("All data at", { dir: DEV3_HOME });
log.info("Log files", { dir: getLogPath() });
log.info("HTTP requests at once", { limit: takeHttpRequestLimit(process.env) });
{
	const removed = resetEnvFromDev3Pane(process.env);
	if (removed.length > 0) log.info("Started inside a dev3 pane: dropped its launch env", { removed });
}

// ── Options (from DEV3_REMOTE_* env, set by the `dev3 remote` CLI command) ──
// Cloudflare tunnel is opt-out: start one unless DEV3_REMOTE_NO_TUNNEL=1
// (set by `dev3 remote --no-tunnel`). `cloudflared` is a brew dependency so
// it should always be available on a Homebrew install.
const wantTunnel = process.env.DEV3_REMOTE_NO_TUNNEL !== "1";

// ── Inherit the port and the tunnel from a server we are replacing ──
//
// A self-update restart must be invisible from the browser, and the quick tunnel
// is what makes that hard: its `*.trycloudflare.com` hostname is random per
// cloudflared process and the session cookie is bound to that host. So the dying
// server leaves its still-running cloudflared alive, records it, and we re-bind
// the SAME port and adopt the SAME process — the URL and the session both survive
// and the browser's own reconnect backoff restores the session with no user action.
//
// The port comes from the record rather than a flag on purpose: a box started
// without --port picked a random one, and cloudflared is pointed at exactly that.
// If we cannot have it back, the tunnel is worthless and gets killed (below).
// Read BEFORE the state file is rewritten below, or the explanation is lost.
const carriedOver = carriedOverState(readRemoteState());
let handoff = readRemoteHandoff();
// AN EXPLICIT PORT OUTRANKS A LEFTOVER RECORD. A handoff survives whenever a
// successor died before writing its own state, and taking its port unconditionally
// meant the next ordinary start — a systemd unit or a Docker CMD carrying
// `--port 8080` that the host maps — silently bound something else, breaking the
// mapping with nothing but an info log to explain it.
const requestedPort = Number(process.env.DEV3_REMOTE_PORT || 0);
if (handoff && requestedPort > 0 && requestedPort !== handoff.port) {
	log.warn("Discarding a handoff that disagrees with the port this start was given", {
		handoffPort: handoff.port,
		requestedPort,
	});
	if (handoff.tunnel) {
		try { process.kill(handoff.tunnel.pid, "SIGTERM"); } catch { /* already gone */ }
	}
	handoff = null;
}
if (handoff) {
	log.info("Found a handoff from the server we are replacing", {
		fromPid: handoff.fromPid,
		port: handoff.port,
		tunnelPid: handoff.tunnel?.pid ?? null,
	});
	if (await isPortFree(handoff.port)) {
		process.env.DEV3_REMOTE_PORT = String(handoff.port);
	} else {
		// Someone else took the port while we were starting. The inherited tunnel
		// points at THAT port, so it would now proxy a stranger — kill it and start
		// clean on a random port. The public URL is lost; the box is not.
		log.warn("Handoff port is occupied — discarding the handoff and starting fresh", { port: handoff.port });
		if (handoff.tunnel) {
			try { process.kill(handoff.tunnel.pid, "SIGTERM"); } catch { /* already gone */ }
		}
		handoff = null;
	}
}

/** Can we bind `port` right now? Answered by actually binding it, then letting go. */
async function isPortFree(port: number): Promise<boolean> {
	const net = await import("node:net");
	return new Promise((resolve) => {
		const probe = net.createServer();
		probe.once("error", () => resolve(false));
		probe.listen({ port, host: "0.0.0.0" }, () => {
			probe.close(() => resolve(true));
		});
	});
}

// ── Resolve DEV3_VIEWS_DIR if not already set ──
// remote-access-server uses PATHS.VIEWS_FOLDER (backed by DEV3_VIEWS_DIR env in
// headless mode) to serve the UI. The candidates and both layouts (flat Vite
// `dist/` vs the desktop app's `views/mainview/`) live in headless-views.ts.
//
// `process.execPath` resolves to the on-disk binary even when launched via a
// symlink (e.g. brew's bin → libexec). `import.meta.dir` is virtual inside
// bun-compiled bundles, so it only matters in dev mode.
let headlessViews: HeadlessViews | null = null;
if (process.env.DEV3_VIEWS_DIR) {
	const dir = process.env.DEV3_VIEWS_DIR;
	headlessViews = describeViewsDir(dir) ?? { viewsDir: dir, workersDir: resolve(dir, "workers") };
} else {
	let execDir = "";
	try {
		execDir = dirname(realpathSync(process.execPath));
	} catch { /* unreadable execPath — skip and rely on the other candidates */ }
	const candidates = headlessViewsCandidates({
		execDir,
		sidecarViewsDir: execDir ? readBundleSidecarViewsDir(execDir, BUILD_COMMIT) : null,
		moduleDir: import.meta.dir,
		cwd: process.cwd(),
	});
	headlessViews = resolveHeadlessViews(candidates);
	if (headlessViews) {
		process.env.DEV3_VIEWS_DIR = headlessViews.viewsDir;
		// Mark it as OUR guess, not an operator's choice: a self-update restart must
		// not pass this path to the successor (a brew upgrade puts the new build in a
		// new keg), so `spawnDetached` blanks it when this marker is present.
		process.env[VIEWS_DIR_AUTO_ENV] = "1";
		log.info("DEV3_VIEWS_DIR resolved", { dir: headlessViews.viewsDir });
	} else {
		log.warn("Could not locate the UI bundle (index.html or mainview/index.html)", { candidates });
	}
}
// Headless serves the UI itself, and the worker bundles ship with it.
if (headlessViews) {
	const { workersDir } = headlessViews;
	configureHandoffWorker(resolve(workersDir, "conversation-handoff-worker.js"));
	configureClonefileWorker(resolve(workersDir, "clonefile-worker.js"));
	configureWorktreeCleanupWorker(resolve(workersDir, "worktree-cleanup-worker.js"));
	configureHarnessRuntime(resolve(workersDir, ".."));
	configureHistorySearchWorker(resolve(workersDir, "harness-search-worker.js"));
	configureSpawnThreads(resolve(workersDir, "spawn-worker.js"));
	configureCommandThread(resolve(workersDir, "background-commands-worker.js"));
	configureAgentUsageWorker(resolve(workersDir, "agent-usage-worker.js"));
}

// ── Ensure ~/.dev3.0/bin/dev3 resolves to this binary ──
// Agent hooks, the injected dev3 skill, and lifecycle onExit commands all call
// the CLI by that absolute path (agent-hooks.ts `DEV3_CLI`). The GUI keeps it
// current; a headless `dev3 remote` box otherwise inherits a stale/dangling
// entry, so every hook fails with "…/.dev3.0/bin/dev3: not found".
//
// Not from a source checkout, though: there `process.execPath` IS the `bun`
// binary, so this used to aim the shared name at bun and every `dev3` command
// on the machine died with `Script not found "tasks"`. See managed-cli-guard.ts.
if (managedCliWriteAllowed(process.execPath, DEV3_HOME)) {
	ensureDev3CliSymlink(DEV3_HOME, process.execPath);
	installAgentKillGuard();
}

// ── Resolve shell PATH + LANG + key gh config vars (same as GUI entry) ──
process.env.SHELL = getUserShell();
const originalPath = process.env.PATH;
const originalLang = process.env.LANG;
const originalXdgConfigHome = process.env.XDG_CONFIG_HOME;
const originalGhConfigDir = process.env.GH_CONFIG_DIR;
const shellEnv = await resolveShellEnv();
if (shellEnv.path) {
	process.env.PATH = shellEnv.path;
	log.info("Shell PATH resolved", { original: originalPath, resolved: shellEnv.path });
} else {
	log.warn("Could not resolve shell PATH, using original", { path: originalPath });
}

{
	const home = process.env.HOME;
	if (home) {
		const userBinDirs = [`${home}/.local/bin`, `${home}/bin`];
		for (const dir of userBinDirs) {
			if (!process.env.PATH?.includes(dir) && existsSync(dir)) {
				process.env.PATH = `${process.env.PATH}:${dir}`;
				log.info("Appended user bin dir to PATH", { dir });
			}
		}
	}
}

if (shellEnv.lang) {
	process.env.LANG = shellEnv.lang;
	log.info("Shell LANG resolved", { original: originalLang, resolved: shellEnv.lang });
} else if (!process.env.LANG) {
	process.env.LANG = "en_US.UTF-8";
}

if (shellEnv.xdgConfigHome) {
	process.env.XDG_CONFIG_HOME = shellEnv.xdgConfigHome;
	log.info("Shell XDG_CONFIG_HOME resolved", { original: originalXdgConfigHome, resolved: shellEnv.xdgConfigHome });
}

if (shellEnv.ghConfigDir) {
	process.env.GH_CONFIG_DIR = shellEnv.ghConfigDir;
	log.info("Shell GH_CONFIG_DIR resolved", { original: originalGhConfigDir, resolved: shellEnv.ghConfigDir });
}

const { loadSettings } = await import("./settings");
const shellSettings = await loadSettings();
applyFullShellEnvToProcess(shellEnv, shellSettings.importShellEnv !== false);
if (process.platform === "win32") await (await import("./windows-git")).configureWindowsGit(shellSettings);

// ── dev3 skills + agent settings, same as the GUI entry ──
// After PATH resolution, because the Codex half probes the `codex` binary.
{
	try {
		const { installAgentSkills } = await import("./agent-skills");
		await installAgentSkills();
		const { retireLowBattery } = await import("./low-battery");
		await retireLowBattery(homedir());
	} catch (err) {
		console.error("[headless] dev3 skill install failed (non-fatal):", err);
	}
	try {
		const { syncCodexAccountRules } = await import("./agent-accounts");
		syncCodexAccountRules();
	} catch (err) {
		console.error("[headless] Codex account rules sync failed (non-fatal):", err);
	}
	try {
		const { healClaudeAccountDirs } = await import("./agent-accounts");
		healClaudeAccountDirs();
	} catch (err) {
		console.error("[headless] Claude account dir heal failed (non-fatal):", err);
	}
}

// ── CLI socket server (required — CLI tool talks to the app over this) ──
// Unlike the GUI entry, headless mode has no other control surface: `dev3 remote
// status/url/stop` reach this process only over this transport.
const cliSocketPath = startSocketServer();
// Same synchronous step: another dev3 sees this one alive, and no call is handled before the requests are back.
restoreCompletionRequests();
log.info("CLI socket server ready", { path: cliSocketPath });

// Exclude the worktrees root from OS backups (Time Machine) once at startup.
// Best-effort; no-op on Linux and when disabled in settings.
{
	const { ensureWorktreesBackupExclusion } = await import("./backup-exclusion");
	ensureWorktreesBackupExclusion().catch((err) => {
		log.warn("Startup backup exclusion failed (non-fatal)", { err });
	});
}

// ── PTY / port scanner / resource monitor (dynamic import so PATH is patched first) ──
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

initWorkHistory();

// ── Wire push messages (browser clients only — no Electrobun webview here) ──
setPushMessage((name, payload) => {
	if (name === "qrTokenConsumed") {
		markQrConsumed();
	}
	pushToBrowserClients(name, payload);
});

// Initialize the backend gate before remote pollers and CLI requests can raise
// agent notifications for a browser session.
const startupSettings = await loadSettings();
setFocusMode(startupSettings.focusMode === true);
setOwnHarnessEnabled(ownHarnessOn(startupSettings));
applySavedTmuxPanePreferences(startupSettings);

// Port-tunnels module needs the same broadcast hook for `exposedPortsChanged`
// events so connected browsers see new public URLs appear in real time.
const { setPortTunnelsPushHook, exposeTaskPort, cleanupAllTunnels, HEADLESS_TASK_ID } = await import("./port-tunnels");
const { setAccountLoginPush, accountLogins } = await import("./account-login-terminal");
setAccountLoginPush((name, payload) => pushToBrowserClients(name, payload));
setPortTunnelsPushHook((name, payload) => {
	pushToBrowserClients(name, payload);
	// Reprint the URL list in the headless console — keeps users who ran
	// `dev3 remote --expose-ports=...` or the GUI Expose button from having
	// to scroll up to find their fresh URL.
	if (name === "exposedPortsChanged") printExposedPortsLive();
});

// ── Remote-access HTTP + WebSocket server ──
try {
	await startRemoteAccessServer({
		rpcHandler: async (method: string, params: unknown) => {
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const handler = (handlers as any)[method];
			if (!handler) throw new Error(`Unknown RPC method: ${method}`);
			return await handler(params);
		},
		getPtyPort,
		registerBackpressureProbe,
		onQrTokenConsumed: () => {
			getPushMessage()?.("qrTokenConsumed", {});
		},
		// A tab killed or a phone locked while focused never reports blur; without
		// this the focus tracker would credit the last viewed task indefinitely.
		onLastRpcClientGone: () => setAppForeground(false),
	});
} catch (err) {
	// The free-port probe above is several awaits old by now, so somebody can still
	// have taken it. We are about to die; the inherited cloudflared must not outlive
	// us as an orphan pointing at a port nobody is serving.
	if (handoff?.tunnel) {
		log.warn("Bind failed after adopting a handoff — killing the inherited tunnel", { pid: handoff.tunnel.pid });
		try { process.kill(handoff.tunnel.pid, "SIGTERM"); } catch { /* already gone */ }
	}
	throw err;
}

// The port we actually got must be the one the inherited cloudflared points at.
// Anything else and the tunnel would proxy a stranger's port, so it is killed
// rather than adopted.
if (handoff?.tunnel && getServerPort() !== handoff.port) {
	log.warn("Bound a different port than the handoff recorded — killing the inherited tunnel", {
		handoffPort: handoff.port,
		boundPort: getServerPort(),
	});
	try { process.kill(handoff.tunnel.pid, "SIGTERM"); } catch { /* already gone */ }
	handoff = null;
}

// ── Persist lifecycle state so `dev3 remote status/stop/url` (a separate
// process, e.g. a fresh SSH session) can find and control this server. This
// MUST happen BEFORE the (potentially slow / network-blocked) Cloudflare tunnel
// start — otherwise a box with outbound 443 blocked leaves the tunnel hanging,
// the `--detach` parent times out its readiness poll, and the very-much-alive
// server is invisible to status/url/stop (F3). The state needs only pid/port/
// socket; the tunnel URL is fetched live over the CLI socket, never stored. ──
try {
	writeRemoteState({
		pid: process.pid,
		port: getServerPort(),
		socketPath: cliSocketPath,
		tunnelRequested: wantTunnel,
		staticCode: getStaticCode(),
		logFile: process.env.DEV3_REMOTE_LOG_FILE || null,
		startedAt: new Date().toISOString(),
		version: BUILD_VERSION,
		// The handoff is consumed — clear it so a later restart cannot re-adopt a
		// tunnel that is long dead by then. `lastUpdate` is deliberately CARRIED
		// FORWARD, together with the self-update attempt counter — see `carriedOverState`.
		handoff: null,
		...carriedOver,
	});
	log.info("Remote lifecycle state written", { port: getServerPort(), pid: process.pid });
} catch (err) {
	log.warn("Failed to write remote lifecycle state (non-fatal)", { err: String(err) });
}

// ── Cloudflare tunnel (default-on; opt out with --no-tunnel → DEV3_REMOTE_NO_TUNNEL=1) ──
// An inherited cloudflared with nobody to own it must not be left running: this
// process was started with --no-tunnel, so nothing here would ever stop it.
if (handoff?.tunnel && !wantTunnel) {
	log.info("Inherited a tunnel but this server runs with --no-tunnel — stopping it", {
		pid: handoff.tunnel.pid,
	});
	try { process.kill(handoff.tunnel.pid, "SIGTERM"); } catch { /* already gone */ }
}

if (wantTunnel && handoff?.tunnel) {
	// Inherited tunnel: same hostname, same session cookie, no new cloudflared.
	const { adoptMainTunnel } = await import("./cloudflare-tunnel");
	adoptMainTunnel({ ...handoff.tunnel, targetPort: getServerPort() });
	console.log(`[dev3 remote] Kept the tunnel from the previous build: ${handoff.tunnel.url}`);
} else if (wantTunnel) {
	if (!isTunnelBinaryAvailable()) {
		console.error("\n[dev3 remote] The tunnel binary is not installed — skipping public tunnel.");
		console.error(`              Built-in provider: \`${cloudflaredInstallCommand()}\`. A custom tunnel`);
		console.error("              command is configured in Settings → System → Tunnel provider.");
		console.error("              Or pass --no-tunnel to silence this warning.\n");
	} else {
		console.log("[dev3 remote] Starting public tunnel...");
		const tunnelUrl = await startTunnel(getServerPort());
		if (tunnelUrl) {
			console.log(`[dev3 remote] Tunnel ready: ${tunnelUrl}`);
			// The predecessor stopped a stable-hostname tunnel expecting this one to
			// land on the same URL. Say so either way: an equal URL means every open
			// browser session survived the update, a different one means the QR is stale.
			if (handoff?.stableTunnelUrl) {
				const survived = handoff.stableTunnelUrl === tunnelUrl;
				log.info("Compared the respawned tunnel against the URL the previous build served", {
					expected: handoff.stableTunnelUrl,
					actual: tunnelUrl,
					sessionsSurvived: survived,
				});
				if (!survived) {
					console.error("[dev3 remote] The tunnel hostname changed across the restart — re-scan the QR to reconnect.");
				}
			}
		} else {
			const retrying = retryMainTunnel(getServerPort());
			console.error(
				retrying
					? "[dev3 remote] Tunnel failed to start — serving the local-only URL and retrying in the background"
					: "[dev3 remote] Tunnel command is misconfigured — serving the local-only URL; fix it in Settings → System → Tunnel provider",
			);
		}
	}
}

// ── --expose-ports retry loop ────────────────────────────────────────
//
// DEV3_REMOTE_EXPOSE_PORTS=3000,5173 schedules a Cloudflare quick tunnel
// per port at startup. Ports often aren't listening yet when we run (the
// user's dev server starts after their tmux session boots), so we poll
// `lsof -nP -iTCP -sTCP:LISTEN` every 2 s until the port shows up — or
// give up after 60 s with a warning. Uses HEADLESS_TASK_ID so the
// port-scan poller's liveness logic does NOT auto-kill the tunnel later.
const exposePortsRaw = process.env.DEV3_REMOTE_EXPOSE_PORTS;
if (exposePortsRaw) {
	const exposeList = exposePortsRaw
		.split(",")
		.map((s) => Number.parseInt(s.trim(), 10))
		.filter((n) => Number.isFinite(n) && n >= 1 && n <= 65535);
	for (const port of exposeList) {
		startPortExposeRetry(port).catch((err) => {
			log.warn("expose-port retry loop failed", { port, error: String(err) });
		});
	}
}

async function startPortExposeRetry(port: number): Promise<void> {
	const RETRY_INTERVAL_MS = 2_000;
	const MAX_RETRIES = 30; // 60 s total
	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		if (await isPortListening(port)) {
			log.info("expose-port: port is listening, starting tunnel", { port, attempt });
			try {
				const exposed = await exposeTaskPort(HEADLESS_TASK_ID, port);
				console.log(`[dev3 remote] Exposed port ${port}: ${exposed.url ?? "(failed)"}`);
			} catch (err) {
				log.error("expose-port: tunnel start failed", { port, error: String(err) });
			}
			return;
		}
		await new Promise((r) => setTimeout(r, RETRY_INTERVAL_MS));
	}
	console.error(`[dev3 remote] --expose-ports: port ${port} never started listening within 60 s — giving up`);
}

async function isPortListening(port: number): Promise<boolean> {
	const { spawnSync } = await import("./spawn");
	try {
		// `lsof -i :PORT -sTCP:LISTEN -nP -t` prints PIDs (empty when nothing).
		const result = spawnSync(["lsof", "-i", `:${port}`, "-sTCP:LISTEN", "-nP", "-t"]);
		const stdout = result.stdout ? new TextDecoder().decode(result.stdout) : "";
		return stdout.trim().length > 0;
	} catch {
		return false;
	}
}

// ── Banner + QR + auto-refresh ──
await renderHeadlessBanner({
	port: getServerPort(),
	tunnelUrl: getTunnelUrl(),
	tunnelRequested: wantTunnel,
	accessUrl: await getAccessUrl(),
	staticCode: getStaticCode(),
});
// The URL always carries a one-time QR token now — a static code never rides
// in it — so the rolling refresh runs regardless of whether a code is set.
startQrAutoRefresh(() => getAccessUrl());

// ── Background pollers ──
await rehydrateTaskLifecycles();
startAutoHibernate();

startMergeDetectionPoller();
startBoardCopy();
startPRDetectionPoller();

const nativeScanReaders = await import("./native-scan-readers");
setNativeDevServerProbe(nativeScanReaders.probeNativeDevServer);
setNativePaneRecordsReader(nativeScanReaders.nativePaneRecordsReader);

startPortScanPoller(
	(name, payload) => {
		pushToBrowserClients(name, payload);
	},
	getActiveSessionIds,
);

startResourceMonitor((name, payload) => {
	pushToBrowserClients(name, payload);
}, harnessWorkerHeapsMb);

// ── Self-update watch ──
// A headless box is the one place where "there is an update, press restart" never
// gets pressed — nobody opens a terminal on it. This checks on the same 30-minute
// cadence as the GUI and installs the update itself once the box is quiet.
startSelfUpdateWatch((name, payload) => {
	pushToBrowserClients(name, payload);
});

scheduleStartupHostImagePrune();
scheduleBrokenUploadCleanup();
startMemoryLog(harnessWorkerHeapsHereMb);

// ── Model proxy: the catalog's providers are served as in the desktop app ──
// On every exit, a self-update's included: an orphan would keep the user's provider keys in memory.
process.on("exit", killModelSidecarNow);
process.on("exit", (code) => {
	if (code === 0 || code === UPDATE_RESTART_EXIT_CODE) parkCommandsForQuit();
	flushUnsentTextNow();
	flushUsageReadingsNow();
});
void autostartModelSidecar();

// ── Agent rate-limit monitor (Claude dump / Codex rollouts + monthly credits) ──
startRateLimitMonitor((name, payload) => {
	pushToBrowserClients(name, payload);
});

// ── Background jobs (automations, "Start in", "Send later", keep-alive, cleanup, focus) ──
// Same call as index.ts. The clock-driven ones step aside while a desktop app (or any
// other dev3 process) shares this ~/.dev3.0, so nothing fires twice.
startBackgroundSchedulers({ yieldToPeers: true });

// ── PTY event wiring (no mainWindow.webview.rpc — just push to browser) ──
setOnPtyDied((sessionKey) => {
	try {
		if (sessionKey.startsWith("project-")) {
			const projectId = sessionKey.slice(8);
			log.info("Project terminal died", { projectId: projectId.slice(0, 8) });
			pushToBrowserClients("projectPtyDied", { projectId });
		} else {
			log.info("PTY died", { taskId: sessionKey.slice(0, 8) });
			pushToBrowserClients("ptyDied", { taskId: sessionKey });
			// A dev3 task's terminal held only agents that joined it: with it gone the task is its own agent's again.
			void import("./rpc-handlers/tmux-pty/dev3-terminal").then((m) => m.forgetEndedDev3Terminal(sessionKey));
		}
	} catch (err) {
		log.error("Failed to notify about PTY death", { sessionKey: sessionKey.slice(0, 8), error: String(err) });
	}
});

setOnBell((sessionKey) => {
	try {
		if (sessionKey.startsWith("project-")) return;
		log.debug("Terminal bell", { taskId: sessionKey.slice(0, 8) });
		handleBellAutoStatus(sessionKey).catch((err) => {
			log.error("handleBellAutoStatus failed", { error: String(err) });
		});
	} catch (err) {
		log.error("Failed to handle terminal bell", { taskId: sessionKey.slice(0, 8), error: String(err) });
	}
});

setOnOsc52Copy((payload) => {
	try {
		pushToBrowserClients("osc52Clipboard", payload);
	} catch (err) {
		log.error("Failed to forward OSC 52 clipboard payload", {
			taskId: payload.taskId.slice(0, 8),
			error: String(err),
		});
	}
});

setOnPaneExited((taskId, paneId) => {
	routePaneExited(taskId, paneId).catch((err) => {
		log.error("routePaneExited failed", { error: String(err) });
	});
});

setOnPaneKilled((sessionName) => {
	routePaneKilled(sessionName).catch((err) => {
		log.error("routePaneKilled failed", { error: String(err) });
	});
});

// Task sessions outlive the app: re-point those whose pane-exited hook is missing or on a dead port.
void refreshStalePaneHooks().catch((err) => log.warn("Refreshing stale pane-exited hooks failed", { error: String(err) }));

// ── Graceful shutdown ──
const SHUTDOWN_FLUSH_TIMEOUT_MS = 2_000;

let shuttingDown = false;

async function exitAfterShutdown(pending: Promise<unknown> = Promise.resolve()): Promise<void> {
	try {
		await pending;
		process.exit(0);
	} catch (err) {
		log.error("Headless shutdown could not finish its pending work", { error: String(err) });
	}
}

function shutdown(signal: string): void {
	// A second Ctrl-C while the last write is pending means "now".
	if (shuttingDown) {
		void exitAfterShutdown();
		return;
	}
	shuttingDown = true;
	writeLogOnTheSpot();
	restartGate.commitPaused();
	recordHarnessQuit();
	noteHarnessQuit("app-quit");
	log.info(`Received ${signal}, shutting down`);
	stopAgentMessageLogWatches();
	stopBoardCopy();
	claudeSessionWatches.close();
	codexTurnWatches.close();
	stopQrAutoRefresh();
	stopPortScanPoller();
	stopAutoHibernate();
	stopResourceMonitor();
	stopRateLimitMonitor();
	const focusFlushed = stopBackgroundSchedulers();
	stopSelfUpdateWatch();
	stopSocketServer();
	clearRemoteStateIfOwnedBy(process.pid);
	cleanupAllTunnels();
	accountLogins.closeAll();
	closeAwsSignIns();
	stopTunnel();
	// Give the focus tracker's last write a moment; never let a stuck disk hold the exit.
	const focusDone = Promise.race([focusFlushed, new Promise((resolve) => setTimeout(resolve, SHUTDOWN_FLUSH_TIMEOUT_MS))]).catch(() => {});
	void exitAfterShutdown(Promise.all([focusDone, cardMovesSettled()]));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

log.info("=== dev-3.0 headless ready ===");
