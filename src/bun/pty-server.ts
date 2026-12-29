import { access } from "node:fs/promises";
import { getTaskTitle, type TmuxLayout, type TmuxWindowInfo, type TmuxPaneInfo } from "../shared/types";
import { ENV_UNSET } from "../shared/agent-accounts";
import { parseLayoutCells } from "../shared/main-half-layout";
import type { TerminalBackendIdentity } from "../shared/terminal-backend-identity";
import {
	encodeSizingNotice,
	isResizeSequence,
	isViewerSignal,
	parseResizeSequence,
	parseViewerSignal,
	pickSizingViewer,
	type ViewerSignal,
} from "../shared/resize-protocol";
import {
	attachMessage,
	decodeNativeStreamMessage,
	outputMessage,
	parseSinceParam,
	roleMessage,
	NATIVE_STREAM_SINCE_PARAM,
} from "../shared/native-terminal-stream";
import type { NativeStreamRole } from "../shared/native-terminal-stream";
import { NativeBridgeJournal, NativeClientLease } from "./native-terminal-bridge";
import { randomUUID } from "node:crypto";
import { forgetTaskExitState } from "./extra-agent-exit-state";
import { createLogger } from "./logger";
import { SHARED_MEDIA_ROUTE, serveSharedMedia } from "./shared-media-stream";
import { FILE_LINK_ROUTE, serveFileLink } from "./file-links";
import { PTY_SERVER_HOST, hasPtyAccessToken, isLoopbackAddress, ptyHttpUrl } from "./pty-server-access";
import { spawn } from "./spawn";
import { getUserShell } from "./shell-env";
import {
	bindNativeTaskPane,
	type NativeTaskTerminal,
} from "./native-task-terminal";
import {
	startNativeTaskPanes,
	recoverNativeTaskPanes,
	stopNativeTaskPanes,
	nativeTaskPanesState,
} from "./native-task-panes";
import { paneSessionKey, parsePaneSessionKey } from "../shared/pane-session-key";
import { deferHeldAgentMessagesForTask, flushHeldAgentMessagesForTask } from "./agent-message-hold";
import { recordTaskActivity } from "./task-activity";
import { scanHumanTerminalInput } from "../shared/human-terminal-input";
import { batchWindowMs, isBackedUp } from "./pty-backpressure";
import { forgetSession, noteBytesIn, noteFlush, noteQueued, noteWindow } from "./pty-throughput";
import { ptyOutputRecorder } from "./freeze-diagnostics/pty-output";
import { PTY_WS_CLOSE } from "../shared/pty-ws-close-codes";
import { DEFAULT_PTY_SIZE } from "../shared/terminal-size";
import { NATIVE_FIRST_PANE_ID } from "../shared/split-tree";
import { nativeTaskSessionId, type TerminalLaunchSpec } from "./task-terminal-backend";
import {
	tmux,
	DEFAULT_TMUX_SOCKET,
	TmuxError,
	taskSessionName,
	projectTerminalSessionName,
	activeTmuxConfigPath,
	setActiveTmuxTheme,
	type TmuxTheme,
	TMUX_PANE_DIMMING_OPTION,
	TMUX_PANE_TITLES_OPTION,
	PANE_ID_FORMAT,
	WINDOW_OVERVIEW_FORMAT,
	WINDOW_NAME_FORMAT,
	PANE_WINDOW_FORMAT,
	SESSION_OVERVIEW_FORMAT,
	parseDev3SessionName,
	PANE_GEOMETRY_FORMAT,
	STATUS_GEOMETRY_FORMAT,
	TMUX_TASK_TITLE_OPTION,
} from "./tmux";

const log = createLogger("pty");

// All tmux mechanics (binary/shim selection, config generation, session
// naming, format parsing) live in ./tmux — this module owns PTY sessions:
// spawning attached tmux clients, the renderer WebSocket bridge, and
// per-session lifecycle state.

/**
 * Apply a tmux theme (dark/light) to all active dev3 tmux sessions.
 * Sources the corresponding config file, which re-sets all theme variables
 * and re-applies every setting that depends on them.
 */
/**
 * `paneDimming` and `paneTitles` are explicit toggles: each overrides the
 * server-wide choice before the config is re-sourced. Without one the server keeps
 * whatever the last toggle — from this or another dev3 instance — set.
 */
export async function applyTmuxTheme(theme: TmuxTheme, opts: { paneDimming?: boolean; paneTitles?: boolean } = {}): Promise<void> {
	const configPath = setActiveTmuxTheme(theme);
	// Source the themed config on every known socket (typically just "dev3")
	const sockets = new Set<string>();
	for (const session of sessions.values()) {
		sockets.add(session.tmuxSocket);
	}
	// Always include the default socket even if no sessions exist yet
	sockets.add(DEFAULT_TMUX_SOCKET);
	await Promise.all(
		Array.from(sockets).map(async (socket) => {
			try {
				if (opts.paneDimming !== undefined) {
					await tmux.setGlobalOption(TMUX_PANE_DIMMING_OPTION, opts.paneDimming ? "on" : "off", { socket, bestEffort: true });
				}
				if (opts.paneTitles !== undefined) {
					await tmux.setGlobalOption(TMUX_PANE_TITLES_OPTION, opts.paneTitles ? "on" : "off", { socket, bestEffort: true });
				}
				await tmux.sourceFile(configPath, { socket, bestEffort: true });
				log.info("tmux theme applied", { theme, socket, configPath, paneDimming: opts.paneDimming, paneTitles: opts.paneTitles });
			} catch (err) {
				log.warn("Failed to apply tmux theme", { theme, socket, error: String(err) });
			}
		}),
	);
}

let tmuxBinaryLogged = false;

export function _resetTmuxBinaryLoggedForTests(): void {
	tmuxBinaryLogged = false;
}

function logTmuxBinaryOnce(taskId: string): void {
	if (tmuxBinaryLogged) return;
	tmuxBinaryLogged = true;
	// Fire-and-forget — purely diagnostic, never block the spawn path on it.
	(async () => {
		try {
			const proc = spawn(["which", "tmux"], { stdout: "pipe", stderr: "pipe" });
			const stdout = await new Response(proc.stdout).text();
			const exitCode = await proc.exited;
			log.info("tmux binary found", {
				taskId: shortId(taskId),
				path: stdout.trim(),
				exitCode,
			});
		} catch (err) {
			log.error("tmux binary NOT found — this will crash", {
				taskId: shortId(taskId),
				error: String(err),
			});
		}
	})();
}

let ptyWsPort = 0;

// ── PTY data batching ──────────────────────────────────────────────
// AI agents (Claude Code, Codex) generate 4,000–6,700 scroll events/sec.
// Forwarding every PTY byte chunk individually to WebSocket causes massive
// rendering overhead in the frontend terminal emulator. Instead, we batch
// data and flush at ~60fps (16ms intervals). This reduces WS message count
// by 10-100x while maintaining perceptual smoothness.
//
// The window is a CEILING on the message rate, not a delay every chunk pays:
// the chunk that opens it is sent at once (see enqueuePtyData), so an idle
// terminal echoing a plain keystroke is never held back. Chunks that start a
// TUI redraw (unclosed DEC mode 2026 or CSI erase) defer that leading edge by
// a short debounce so erase + repaint arrive in one message, then open the
// same rate-limiting window afterwards.
const PTY_BATCH_INTERVAL_MS = 16;
/** Short trailing debounce used to coalesce multi-chunk TUI redraws (erase + paint). */
const PTY_REDRAW_COALESCE_MS = 3;
const DEC_SYNC_START = "\x1b[?2026h";
const DEC_SYNC_END = "\x1b[?2026l";
// CSI Erase in Display (J) / Erase in Line (K): inline TUIs (e.g. Cursor CLI)
// clear footer rows before repainting them in the next PTY read.
const CSI_ERASE_RE = /\x1b\[[0-3]?[JK]/;

/**
 * Returns true when flushing this chunk immediately on the leading edge would
 * likely split a TUI redraw across a 16 ms batch boundary and cause a visible
 * blank-frame blink (either an unclosed DEC mode 2026 synchronized update or
 * a CSI line/screen erase that precedes the replacement rows).
 */
export function shouldDeferLeadingEdgeFlush(data: string): boolean {
	const syncStart = data.lastIndexOf(DEC_SYNC_START);
	if (syncStart !== -1 && syncStart > data.lastIndexOf(DEC_SYNC_END)) return true;
	return CSI_ERASE_RE.test(data);
}

export type PtySessionType = "task" | "project";

interface PtySession {
	taskId: string;
	projectId: string;
	cwd: string;
	tmuxCommand: string;
	env: Record<string, string>;
	/** Which backend owns this session's shell. `tmux` uses `proc`, `native` uses `native`. */
	backend: TerminalBackendIdentity;
	proc: ReturnType<typeof Bun.spawn> | null;
	/** The app's single writer binding to a native host, when `backend` is native. */
	native: NativeTaskTerminal | null;
	/**
	 * The key this session is registered under. Auxiliary panes use `taskId~paneId`, so
	 * anything that unregisters a session MUST use this rather than the bare taskId —
	 * deleting `taskId` for pane 2 would drop pane 1 instead.
	 */
	registryKey: string;
	lastOutputAt: number;
	/** Guards against two concurrent reattach attempts for one native session. */
	nativeAttaching: boolean;
	/** The host binding is being replaced; no viewer may be told it is the writer. */
	nativeRecovering: boolean;
	/** Bounded mirror of broadcast output, so a late/reconnecting viewer sees the screen. */
	nativeStream: NativeBridgeJournal | null;
	/** Which viewer may type into the shell. Native only — tmux arbitrates its own clients. */
	nativeLease: NativeClientLease<any> | null;
	/** All currently connected WebSocket clients. PTY output is broadcast to all. */
	clients: Set<any>;
	tmuxSocket: string;
	tmuxSessionName: string;
	sessionType: PtySessionType;
	/** Streaming decoder that buffers incomplete multi-byte UTF-8 sequences
	 *  across PTY data chunks, preventing U+FFFD replacement characters. */
	decoder: TextDecoder;
	/** Accumulator for PTY data batching — flushed at PTY_BATCH_INTERVAL_MS. */
	pendingData: string;
	/** Timer handle for the batch flush interval. */
	batchTimer: ReturnType<typeof setTimeout> | null;
	/** Start timestamp (ms) of an active redraw-coalescing debounce burst. */
	batchStartedAt?: number;
	/** True while the current batchTimer is a short trailing debounce for a redraw chunk. */
	coalescingRedraw?: boolean;
	/** Timer handle for the deferred post-spawn configureTmux() call.
	 *  Cleared on destroy so a torn-down session never sources its tmux
	 *  config 200ms later (also prevents stale spawns leaking across tests). */
	configureTimer: ReturnType<typeof setTimeout> | null;
	/** Partial OSC 52 clipboard sequence buffered across PTY chunks. */
	osc52Buffer: string;
	/** Size last applied to the shared PTY. Used to detect same-size resizes
	 *  that need a forced redraw — see applyClientSizes. */
	appliedCols?: number;
	appliedRows?: number;
}

const sessions = new Map<string, PtySession>();

/** A viewer socket as an external session sees it. */
export interface ExternalPtyViewer {
	sendText(text: string): void;
	close(code?: number, reason?: string): void;
}

/**
 * A PTY owned outside this module (an account sign-in terminal) and viewed through
 * the same WebSocket, so the remote proxy reaches it with no transport of its own.
 * It never joins `sessions`: idle, bell and tmux bookkeeping are not its business.
 */
export interface ExternalPtySession {
	attach(viewer: ExternalPtyViewer): void;
	input(viewer: ExternalPtyViewer, data: string): void;
	resize(viewer: ExternalPtyViewer, cols: number, rows: number): void;
	detach(viewer: ExternalPtyViewer): void;
}

const externalSessions = new Map<string, ExternalPtySession>();

/** Serve `key` from `session`; the returned function unregisters it. */
export function registerExternalPtySession(key: string, session: ExternalPtySession): () => void {
	externalSessions.set(key, session);
	return () => {
		if (externalSessions.get(key) === session) externalSessions.delete(key);
	};
}

/** Session key → sockets outside this module that carry the session's output. */
const backpressureProbes = new Map<string, Set<() => number>>();

/**
 * Report how many bytes a socket this module cannot see still owes a viewer.
 *
 * The remote proxy's browser-facing socket is the only one that ever backs up:
 * every socket in `session.clients` is loopback. Returns an unregister function.
 */
export function registerBackpressureProbe(sessionKey: string, probe: () => number): () => void {
	let probes = backpressureProbes.get(sessionKey);
	if (!probes) {
		probes = new Set();
		backpressureProbes.set(sessionKey, probes);
	}
	probes.add(probe);
	return () => {
		const current = backpressureProbes.get(sessionKey);
		if (!current) return;
		current.delete(probe);
		if (current.size === 0) backpressureProbes.delete(sessionKey);
	};
}
let onPtyDiedCallback: ((taskId: string) => void) | null = null;
let onBellCallback: ((taskId: string) => void) | null = null;
let onPaneExitedCallback: ((taskId: string | null, paneId: string) => void) | null = null;
let onPaneKilledCallback: ((taskId: string) => void) | null = null;
let onOsc52CopyCallback: ((payload: { taskId: string; text: string; len: number }) => void) | null = null;

export function setOnPtyDied(fn: (taskId: string) => void): void {
	onPtyDiedCallback = fn;
}

export function setOnBell(fn: (taskId: string) => void): void {
	onBellCallback = fn;
}

export function setOnPaneExited(fn: (taskId: string | null, paneId: string) => void): void {
	onPaneExitedCallback = fn;
}

export function setOnPaneKilled(fn: (taskId: string) => void): void {
	onPaneKilledCallback = fn;
}

export function setOnOsc52Copy(fn: (payload: { taskId: string; text: string; len: number }) => void): void {
	onOsc52CopyCallback = fn;
}


/** Session-key prefix the renderer uses for a project (quick shell) terminal. */
export const PROJECT_SESSION_KEY_PREFIX = "project-";

/** Compute the tmux session name for a given session key and type. */
function computeTmuxSessionName(key: string, type: PtySessionType): string {
	if (type === "project") {
		const projectId = key.startsWith(PROJECT_SESSION_KEY_PREFIX)
			? key.slice(PROJECT_SESSION_KEY_PREFIX.length)
			: key;
		return projectTerminalSessionName(projectId);
	}
	return taskSessionName(key);
}

/**
 * Prefix a pane command with `env -u` for each key: a new session's first pane
 * starts from the server-global env, and `-e` can set a variable but never remove it.
 */
export function withUnsetEnv(command: string, keys: readonly string[]): string {
	const names = keys.filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key));
	if (names.length === 0) return command;
	return `env ${names.map((key) => `-u ${key}`).join(" ")} ${command}`;
}

/**
 * Does this session key address a project (quick shell) terminal rather than a
 * task? Keeps key-shape knowledge here, with the rest of the naming: a project
 * key has no dev-server sibling and no `dev3-<short>` task session.
 */
export function isProjectSessionKey(key: string): boolean {
	return getSessionType(key) === "project" || key.startsWith(PROJECT_SESSION_KEY_PREFIX);
}

export function createSession(
	taskId: string,
	projectId: string,
	cwd: string,
	tmuxCommand: string,
	extraEnv: Record<string, string> = {},
	tmuxSocket: string = DEFAULT_TMUX_SOCKET,
	sessionType: PtySessionType = "task",
): void {
	log.info("Creating PTY session", { taskId: taskId.slice(0, 8), cwd, tmuxCommand, tmuxSocket, sessionType });
	const tmuxSessionName = computeTmuxSessionName(taskId, sessionType);
	const session: PtySession = {
		taskId,
		projectId,
		cwd,
		tmuxCommand,
		env: extraEnv,
		backend: "tmux",
		proc: null,
		native: null,
		registryKey: taskId,
		lastOutputAt: Date.now(),
		nativeAttaching: false,
		nativeRecovering: false,
		nativeStream: null,
		nativeLease: null,
		clients: new Set(),
		tmuxSocket,
		tmuxSessionName,
		sessionType,
		decoder: new TextDecoder("utf-8", { fatal: false }),
		pendingData: "",
		batchTimer: null,
		configureTimer: null,
		osc52Buffer: "",
	};
	sessions.set(taskId, session);
	// Spawn immediately in the background — don't wait for WS connection
	try {
		spawnPty(session, DEFAULT_PTY_SIZE.cols, DEFAULT_PTY_SIZE.rows);
	} catch (err) {
		// A session that never spawned must not look recoverable/alive to callers.
		// Propagate the launch failure so task preparation can revert to To Do and
		// surface the actual cause instead of silently emitting only `ptyDied`.
		sessions.delete(taskId);
		throw err;
	}
}

/** Feed one chunk of PTY bytes through the same pipeline both backends share. */
function ingestPtyOutput(session: PtySession, data: string | Uint8Array): void {
	const str = typeof data === "string" ? data : session.decoder.decode(data, { stream: true });
	if (session.backend === "native") {
		session.lastOutputAt = Date.now();
		recordTaskActivity(session.taskId, session.lastOutputAt);
	}
	const cleaned = handleOsc52(str, session);
	checkForBell(cleaned, session.taskId);
	if (!cleaned) return;
	// Counted before the batcher can hide it: this is the only place that sees the
	// shell's real production rate, which is what "are we behind" is measured against.
	noteBytesIn(session.registryKey, cleaned.length);
	// A native session always enqueues: the batch lands in its bounded journal even
	// with no viewer attached, which is what lets a remote tab attach to a running
	// shell and see the screen. tmux replays its own pane, so it stays as it was.
	if (session.backend === "native" || session.clients.size > 0) enqueuePtyData(session, cleaned);
}

/**
 * One death path for both create and reattach, so their bookkeeping cannot drift.
 *
 * `ptyDied` is the task's terminal reporting itself over: the renderer replaces
 * the WHOLE terminal with the "session ended" screen, so publishing it while
 * other panes are alive hides running work behind a dead-looking task (seq 1744).
 * Pane 1 is bound under the bare taskId, which is what made closing it — or its
 * shell simply exiting — read as the task ending. So the pane set decides, not
 * the pane's key: death is published only when this pane was the last one.
 * A surviving pane set instead drops the stale binding; survivors keep their
 * composite keys, and the bare key belongs to pane-1 alone.
 */
function markNativeClosed(session: PtySession): void {
	const closedPaneId = session.native?.paneId ?? null;
	session.native = null;
	session.appliedCols = undefined;
	session.appliedRows = undefined;
	log.info("Native PTY session closed", { taskId: shortId(session.taskId), paneId: closedPaneId });
	void publishNativeDeathIfLastPane(session, closedPaneId);
	if (closedPaneId) onPaneExitedCallback?.(session.taskId, closedPaneId);
}

/**
 * Publish `ptyDied` only when no pane of the task survives this one.
 *
 * The pane-set read races the close it reacts to — the coordinator may not have
 * republished the record yet — so the CLOSED pane is discounted by id rather
 * than trusted to be absent. An unreadable pane set is treated as no panes: the
 * honest end state for a task whose terminal cannot be found at all.
 */
async function publishNativeDeathIfLastPane(session: PtySession, closedPaneId: string | null): Promise<void> {
	const taskId = session.taskId;
	let survivors = 0;
	try {
		const state = await nativeTaskPanesState(taskId);
		survivors = (state?.panes ?? []).filter((pane) => pane.paneId !== closedPaneId).length;
	} catch (err) {
		log.warn("Could not read the pane set after a native pane closed; treating the task as ended", {
			taskId: shortId(taskId),
			error: String(err),
		});
	}
	if (survivors === 0) {
		onPtyDiedCallback?.(taskId);
		return;
	}
	log.info("A native pane closed while others remain; the task's terminal stays alive", {
		taskId: shortId(taskId),
		paneId: closedPaneId,
		survivors,
	});
	// The bare-key entry now points at a pane that is gone. Left in place, the
	// first pane's URL still resolves to this dead session and renders as a dead
	// pane while its shell runs. Dropping it makes the next attach rebind.
	dropStaleNativeBinding(session);
}

/** Forget a native session whose pane is gone, leaving sibling panes untouched. */
function dropStaleNativeBinding(session: PtySession): void {
	if (sessions.get(session.registryKey) !== session) return;
	if (session.batchTimer) {
		clearTimeout(session.batchTimer);
		session.batchTimer = null;
	}
	session.pendingData = "";
	for (const client of session.clients) {
		try {
			client.close();
		} catch {
			// already closed
		}
	}
	session.clients.clear();
	forgetSession(session.registryKey);
	sessions.delete(session.registryKey);
}

/**
 * True while a native session is being created or reattached. Callers that probe
 * the backend for liveness must treat this as alive: the host has not written its
 * record yet, so a probe would report "gone" and tear down a session that is
 * still coming up — and the relaunch that follows would race the real one.
 */
export function isNativeSessionSettling(taskId: string): boolean {
	return sessions.get(taskId)?.nativeAttaching === true;
}

/**
 * Create the task's PRIMARY terminal on the native backend.
 *
 * Deliberately not a branch inside {@link createSession}: this path creates no
 * tmux session, never probes one, and takes a structured launch instead of a
 * shell string, so keeping it separate makes "tmux was not involved" checkable by
 * reading the call sites. Only a task marked `terminalBackend: "native"` reaches
 * it (see `task-terminal-backend.ts`).
 */
export async function createNativeTaskSession(
	taskId: string,
	projectId: string,
	cwd: string,
	launch: TerminalLaunchSpec,
	extraEnv: Record<string, string> = {},
	size: { cols: number; rows: number } = DEFAULT_PTY_SIZE,
): Promise<void> {
	log.info("Creating native PTY session", {
		taskId: taskId.slice(0, 8),
		cwd,
		executable: launch.executable,
		argv: launch.argv.length,
	});
	const session: PtySession = {
		taskId,
		projectId,
		cwd,
		tmuxCommand: "",
		env: extraEnv,
		backend: "native",
		proc: null,
		native: null,
		registryKey: taskId,
		lastOutputAt: Date.now(),
		nativeAttaching: false,
		nativeRecovering: false,
		nativeStream: new NativeBridgeJournal(),
		nativeLease: new NativeClientLease(),
		clients: new Set(),
		tmuxSocket: "",
		tmuxSessionName: "",
		sessionType: "task",
		decoder: new TextDecoder("utf-8", { fatal: false }),
		pendingData: "",
		batchTimer: null,
		configureTimer: null,
		osc52Buffer: "",
		appliedCols: size.cols,
		appliedRows: size.rows,
	};
	session.nativeAttaching = true;
	sessions.set(taskId, session);
	try {
		const env = Object.fromEntries(
			Object.entries(extraEnv).filter(([, value]) => value !== ENV_UNSET),
		);
		const panesState = await startNativeTaskPanes({
			taskId,
			cwd,
			env,
			launch,
			cols: size.cols,
			rows: size.rows,
		});
		// Bind pane-1 under the bare taskId key (all existing paths stay unchanged).
		// By stable id: a swap changes the order, never which pane is the first one.
		const firstPane = panesState.panes.find((pane) => pane.paneId === NATIVE_FIRST_PANE_ID);
		if (!firstPane) throw new Error("coordinator created zero panes");
		session.native = await bindNativeTaskPane(
			firstPane.sessionId,
			{
				onOutput: (bytes) => ingestPtyOutput(session, bytes),
				onClosed: () => markNativeClosed(session),
				onRoleChange: () => broadcastNativeRoles(session),
				onGeometry: (size) => applyNativeGeometry(session, size),
			},
			firstPane.paneId,
		);
		if (!session.native) throw new Error(`pane ${firstPane.paneId} vanished right after creation`);
	} catch (err) {
		sessions.delete(taskId);
		// Anything that failed AFTER the coordinator spawned panes would otherwise leak
		// a detached host and shell that no caller has a handle to: this function either
		// returns a bound session or leaves nothing running (seq 1407).
		await stopNativeTaskPanes(taskId).catch((cleanupErr) =>
			log.error("Native session rollback failed — a host may have leaked", {
				taskId: taskId.slice(0, 8),
				error: String(cleanupErr),
			}),
		);
		throw err;
	} finally {
		session.nativeAttaching = false;
	}
	log.info("Native PTY session ready", {
		taskId: shortId(taskId),
		hostPid: session.native.hostPid,
		shellPid: session.native.shellPid,
	});
}

/**
 * Rebind a native session that this app process did not create — the app
 * restarted while the host and shell kept running. Returns false when there is
 * no owned session to reattach to; never spawns a replacement.
 */
export async function reattachNativeTaskSession(taskId: string, projectId: string, cwd: string): Promise<boolean> {
	const existing = sessions.get(taskId);
	if (existing?.native) return true;
	const session: PtySession = existing ?? {
		taskId,
		projectId,
		cwd,
		tmuxCommand: "",
		env: {},
		backend: "native",
		proc: null,
		native: null,
		registryKey: taskId,
		lastOutputAt: Date.now(),
		nativeAttaching: false,
		nativeRecovering: false,
		nativeStream: new NativeBridgeJournal(),
		nativeLease: new NativeClientLease(),
		clients: new Set(),
		tmuxSocket: "",
		tmuxSessionName: "",
		sessionType: "task",
		decoder: new TextDecoder("utf-8", { fatal: false }),
		pendingData: "",
		batchTimer: null,
		configureTimer: null,
		osc52Buffer: "",
	};
	if (session.nativeAttaching) return true;
	session.nativeAttaching = true;
	sessions.set(taskId, session);
	try {
		const panesState = await recoverNativeTaskPanes(taskId);
		if (!panesState) {
			if (!existing) sessions.delete(taskId);
			return false;
		}
		const firstPane = panesState.panes.find((pane) => pane.paneId === NATIVE_FIRST_PANE_ID);
		if (!firstPane) {
			if (!existing) sessions.delete(taskId);
			return false;
		}
		const native = await bindNativeTaskPane(
			firstPane.sessionId,
			{
				onOutput: (bytes) => ingestPtyOutput(session, bytes),
				onClosed: () => markNativeClosed(session),
				onRoleChange: () => broadcastNativeRoles(session),
				onGeometry: (size) => applyNativeGeometry(session, size),
			},
			firstPane.paneId,
		);
		if (!native) {
			if (!existing) sessions.delete(taskId);
			return false;
		}
		// The session may have been torn down while we were attaching.
		if (sessions.get(taskId) !== session) {
			native.detach();
			log.info("Native reattach landed on a torn-down session; released the client", {
				taskId: shortId(taskId),
			});
			return false;
		}
		session.native = native;
		applyClientSizes(session);
		// The host has now ruled on who may type; viewers attached during the bind
		// were told the optimistic role and need the real one.
		broadcastNativeRoles(session);
		return true;
	} finally {
		session.nativeAttaching = false;
	}
}

/**
 * Register (or reuse) a PtySession for a NON-first native pane under its
 * composite key (`${taskId}~${paneId}`). Each additional pane gets its own
 * NativeBridgeJournal and NativeClientLease so writer isolation holds per-pane.
 * The task's pane set must already be live (created or recovered) before calling.
 */
export async function ensureNativePanePtySession(
	taskId: string,
	paneId: string,
	paneSessionId: string,
	projectId: string,
	cwd: string,
): Promise<void> {
	const key = paneSessionKey(taskId, paneId);
	const existing = sessions.get(key);
	if (existing) return; // already registered

	const session: PtySession = {
		taskId,
		projectId,
		cwd,
		tmuxCommand: "",
		env: {},
		backend: "native",
		proc: null,
		native: null,
		registryKey: key,
		lastOutputAt: Date.now(),
		nativeAttaching: false,
		nativeRecovering: false,
		nativeStream: new NativeBridgeJournal(),
		nativeLease: new NativeClientLease(),
		clients: new Set(),
		tmuxSocket: "",
		tmuxSessionName: "",
		sessionType: "task",
		decoder: new TextDecoder("utf-8", { fatal: false }),
		pendingData: "",
		batchTimer: null,
		configureTimer: null,
		osc52Buffer: "",
	};
	session.nativeAttaching = true;
	sessions.set(key, session);
	try {
		session.native = await bindNativeTaskPane(
			paneSessionId,
			{
				onOutput: (bytes) => ingestPtyOutput(session, bytes),
				onRoleChange: () => broadcastNativeRoles(session),
				onGeometry: (size) => applyNativeGeometry(session, size),
				// Same rule as pane 1 since seq 1744: the PANE SET decides whether the
				// task's terminal is over, not which key the closing pane happened to
				// hold. An aux pane closing beside live siblings publishes nothing; the
				// last pane of the set does, whichever pane that turns out to be.
				onClosed: () => markNativeClosed(session),
			},
			paneId,
		);
		if (!session.native) sessions.delete(key);
		else broadcastNativeRoles(session);
	} finally {
		session.nativeAttaching = false;
	}
}

export function destroySession(taskId: string, fallbackSocket?: string): void {
	forgetTaskExitState(taskId);
	const session = sessions.get(taskId);

	// A native session owns a host + shell tree instead of a tmux session; tearing
	// it down must not touch tmux at all, and must leave every other session alone.
	if (session?.backend === "native") {
		destroyNativeSession(session);
		return;
	}

	const socket = session?.tmuxSocket ?? fallbackSocket ?? DEFAULT_TMUX_SOCKET;

	log.info("Destroying PTY session", {
		taskId: taskId.slice(0, 8),
		hasPid: !!session?.proc,
		inMap: !!session,
		socket,
	});

	// A Repo key not in the map (app restarted since it opened) still names a `dev3-pt-` session.
	const fallbackType: PtySessionType = taskId.startsWith(PROJECT_SESSION_KEY_PREFIX) ? "project" : "task";
	const tmuxSessionName = session?.tmuxSessionName ?? computeTmuxSessionName(taskId, fallbackType);

	// Clean up local state synchronously FIRST so callers (e.g. hasSession,
	// reconnect logic) see a consistent empty slot immediately. The tmux
	// server cleanup happens in the background — blocking the event loop on
	// `tmux kill-session` was the cause of UI freezes when moving tasks to
	// done (see fix/dev3-unblock-task-lifecycle).
	if (session) {
		if (session.batchTimer) {
			clearTimeout(session.batchTimer);
			session.batchTimer = null;
		}
		if (session.configureTimer) {
			clearTimeout(session.configureTimer);
			session.configureTimer = null;
		}
		session.pendingData = "";
		if (session.proc) {
			session.proc.terminal?.close();
			session.proc.kill();
		}
		for (const client of session.clients) {
			try {
				client.close();
			} catch {
				// already closed
			}
		}
		session.clients.clear();
		forgetSession(session.registryKey);
		sessions.delete(taskId);
	}

	// Kill the tmux session asynchronously — proc.kill() above only closes
	// our attached client; the tmux server keeps the session alive until
	// `kill-session` lands. Fire-and-forget with logging.
	tmux.killSession(tmuxSessionName, { socket })
		.then(() => {
			log.info("tmux kill-session succeeded", { taskId: taskId.slice(0, 8), tmuxSessionName });
		})
		.catch((err) => {
			if (err instanceof TmuxError) {
				log.warn("tmux kill-session exited non-zero", {
					taskId: taskId.slice(0, 8),
					exitCode: err.exitCode,
					stderr: err.stderr,
				});
			} else {
				log.warn("tmux kill-session spawn failed (best-effort)", {
					taskId: taskId.slice(0, 8),
					error: String(err),
				});
			}
		});
}

/** Drop OUR side of a native session: timers, writer client, renderer clients. */
function releaseNativeSession(session: PtySession): void {
	log.info("Destroying native PTY session", {
		taskId: shortId(session.taskId),
		attached: !!session.native,
	});
	if (session.batchTimer) {
		clearTimeout(session.batchTimer);
		session.batchTimer = null;
	}
	session.pendingData = "";
	session.native?.detach();
	session.native = null;
	for (const client of session.clients) {
		try {
			client.close();
		} catch {
			// already closed
		}
	}
	session.clients.clear();
	forgetSession(session.registryKey);
	sessions.delete(session.taskId);
	// Release all composite-keyed PtySession entries for additional panes of this task.
	sweepNativePaneSessions(session.taskId);
}

/** Remove all composite-keyed PtySession entries for non-first panes of a task. */
function sweepNativePaneSessions(taskId: string): void {
	for (const [key, s] of sessions) {
		const parsed = parsePaneSessionKey(key);
		if (parsed?.taskId === taskId) {
			if (s.batchTimer) clearTimeout(s.batchTimer);
			s.pendingData = "";
			forgetSession(s.registryKey);
			s.native?.detach();
			s.native = null;
			for (const client of s.clients) {
				try { client.close(); } catch { /* already closed */ }
			}
			s.clients.clear();
			sessions.delete(key);
		}
	}
}

/** Tear down a native session's own tree — never tmux, never a sibling session. */
function destroyNativeSession(session: PtySession): Promise<void> {
	releaseNativeSession(session);
	// Stopping the host tree is I/O; like tmux kill-session it must not block the
	// lifecycle event loop. Callers that relaunch the same task await the outcome
	// via destroySessionAwaited instead.
	return stopNativeTaskPanes(session.taskId).catch((err) => {
		log.warn("Native session teardown failed (best-effort)", {
			taskId: shortId(session.taskId),
			error: String(err),
		});
	});
}

/**
 * Tear down a task's native session and WAIT for its owned tree, even when this
 * app process never attached to it (an app restart between launch and
 * completion). Routed by the task's persisted identity, so a native task never
 * reaches the tmux teardown path.
 *
 * Our own client state is released immediately, but the promise settles only once
 * the host/shell/descendant tree is verified gone: the lifecycle must not run a
 * cleanup script or remove the worktree under a still-live process tree. An
 * unconfirmed teardown rejects; a missing or already-stopped session is a success
 * that spawns and adopts nothing, so retries stay idempotent.
 */
export async function destroyNativeTaskSession(taskId: string): Promise<void> {
	forgetTaskExitState(taskId);
	const session = sessions.get(taskId);
	if (session?.backend === "native") {
		releaseNativeSession(session);
	} else if (session) {
		// The record says native but memory holds a tmux session — an inconsistent
		// state we tear down on BOTH sides rather than leaving half a session behind.
		log.warn("Native teardown found a tmux session in memory; tearing down both", {
			taskId: shortId(taskId),
		});
		destroySession(taskId);
	} else {
		log.info("Destroying unattached native session", { taskId: shortId(taskId) });
		sweepNativePaneSessions(taskId);
	}
	await stopNativeTaskPanes(taskId);
}

/**
 * Destroy a session and, for the native backend, WAIT until its owned tree is
 * gone. Relaunching a native task must not race its own teardown: the session id
 * is deterministic, so a still-dying host would make the fresh `openSession` fail
 * with `session-exists`. The tmux path keeps its exact fire-and-forget timing.
 */
export async function destroySessionAwaited(taskId: string, fallbackSocket?: string): Promise<void> {
	const session = sessions.get(taskId);
	if (session?.backend !== "native") {
		destroySession(taskId, fallbackSocket);
		return;
	}
	forgetTaskExitState(taskId);
	releaseNativeSession(session);
	// Unconfirmed teardown propagates on purpose: the caller is about to relaunch
	// this exact session id, and failing here beats a confusing `session-exists`.
	await stopNativeTaskPanes(taskId);
}

export function hasSession(taskId: string): boolean {
	return sessions.has(taskId);
}

/**
 * This process's live binding to one native pane, or null when it holds none.
 *
 * A binding is NOT permission to write — the host grants the writer lease to a
 * single client across all app processes. Pass the result to
 * `resolvePaneOwner` (native-pane-owner.ts) before delivering anything.
 *
 * The task's first pane lives under the bare task key and the rest under
 * composite keys, so both are checked and the pane identity is verified rather
 * than assumed from the key.
 */
export function nativePaneTerminal(taskId: string, paneId?: string): NativeTaskTerminal | null {
	const keys = paneId ? [paneSessionKey(taskId, paneId), taskId] : [taskId];
	for (const key of keys) {
		const session = sessions.get(key);
		if (session?.backend !== "native" || !session.native) continue;
		if (paneId && session.native.paneId !== paneId) continue;
		return session.native;
	}
	return null;
}

/** Which backend owns a registered session, or null when there is none. */
export function getSessionBackend(taskId: string): TerminalBackendIdentity | null {
	return sessions.get(taskId)?.backend ?? null;
}

/** Returns true if the session is registered but its shell is gone. */
export function hasDeadSession(taskId: string): boolean {
	const session = sessions.get(taskId);
	if (!session) return false;
	if (session.backend === "native") return session.native === null && !session.nativeAttaching;
	return session.proc === null;
}

export async function capturePane(taskId: string): Promise<string | null> {
	const session = sessions.get(taskId);
	// A native session has no tmux pane to capture; callers already treat null as
	// "no capture available".
	if (session?.backend === "native") return null;
	const socket = session?.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	const tmuxSessionName = session?.tmuxSessionName ?? computeTmuxSessionName(taskId, "task");
	try {
		const stdout = await tmux.capturePane({ target: tmuxSessionName, escapes: true, socket });
		if (stdout.length > 0) {
			return stdout;
		}
	} catch {
		// Non-critical
	}
	return null;
}

export function getSessionProjectId(taskId: string): string | null {
	return sessions.get(taskId)?.projectId ?? null;
}

export function getSessionSocket(taskId: string): string {
	return sessions.get(taskId)?.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
}

export function getPtyPort(): number {
	return ptyWsPort;
}

/** Returns active session info for port scanning; native sessions carry an empty `tmuxSocket`. */
export function getActiveSessionIds(): Array<{ taskId: string; tmuxSocket: string }> {
	const result: Array<{ taskId: string; tmuxSocket: string }> = [];
	const nativeTaskIds = new Set<string>();
	for (const session of sessions.values()) {
		if (session.proc) {
			result.push({ taskId: session.taskId, tmuxSocket: session.tmuxSocket });
		} else if (session.backend === "native" && session.native) {
			nativeTaskIds.add(session.taskId);
		}
	}
	// An empty socket marks a native session; extra panes share their task's id.
	for (const taskId of nativeTaskIds) result.push({ taskId, tmuxSocket: "" });
	return result;
}

export function getSessionTmuxName(key: string): string {
	return sessions.get(key)?.tmuxSessionName ?? computeTmuxSessionName(key, "task");
}

/** Detached native sessions have no observable output clock in this process. */
export function getNativeTaskOutputTime(taskId: string, paneIds: string[]): number | null {
	const native = [...sessions.values()].filter(session => session.taskId === taskId && session.backend === "native" && session.native && !session.nativeAttaching);
	if (!paneIds.length || paneIds.some(id => !native.some(session => session.native?.paneId === id))) return null;
	return native.length ? Math.max(...native.map(session => session.lastOutputAt)) : null;
}

export function getSessionType(key: string): PtySessionType | null {
	return sessions.get(key)?.sessionType ?? null;
}

function shortId(taskId: string): string {
	return taskId.slice(0, 8);
}

/**
 * Which pane a WS session key belongs to. `shortId` truncates a composite key to
 * its task prefix, so a line carrying only `taskId` cannot tell two panes of one
 * task apart — which is what made a connect/disconnect imbalance unreadable in the
 * logs (seq 1407). Log it next to the task id on every native viewer transition.
 */
function paneIdOfSessionKey(key: string): string {
	return parsePaneSessionKey(key)?.paneId ?? "pane-1";
}

// ── Pane helpers ─────────────────────────────────────────────────────

/**
 * List all pane IDs in a tmux session.
 * Returns an array of pane IDs (e.g. ["%0", "%5"]), or empty on failure / session gone.
 */
export async function listPaneIds(taskId: string, socket: string = DEFAULT_TMUX_SOCKET): Promise<string[]> {
	return (await readPaneIds(taskId, socket)) ?? [];
}

/** Like {@link listPaneIds}, but null when tmux gave no answer: that says nothing about which panes are closed. */
export async function readPaneIds(taskId: string, socket: string = DEFAULT_TMUX_SOCKET): Promise<string[] | null> {
	const tmuxSessionName = computeTmuxSessionName(taskId, "task");
	try {
		const rows = await tmux.listPanes(PANE_ID_FORMAT, { target: tmuxSessionName, scope: "session", socket });
		return rows.map((row) => row.paneId).filter(Boolean);
	} catch {
		return null;
	}
}

/** Pane id and window id of every pane of a task's session; [] on failure or a gone session. */
export async function listPaneWindows(taskId: string, socket: string = DEFAULT_TMUX_SOCKET): Promise<Array<{ paneId: string; windowId: string }>> {
	try {
		return await tmux.listPanes(PANE_WINDOW_FORMAT, { target: computeTmuxSessionName(taskId, "task"), scope: "session", socket });
	} catch {
		return [];
	}
}

/**
 * The pane-exited hook command: tell the app over HTTP that a pane exited, so its dead
 * entry leaves sessionState. `#{hook_pane}` is the exited pane (`#{pane_id}` would be the
 * active one); the quotes keep the shell off the `&`, `|| true` covers a closing app.
 */
function paneExitedHookCommand(tmuxSessionName: string): string {
	return `run-shell "curl -s '${ptyHttpUrl(ptyWsPort, `/pane-exited?session=${tmuxSessionName}&pane=#{hook_pane}`)}' || true"`;
}

/**
 * The after-kill-pane hook command: a pane the user killed inside tmux (prefix + x) fires no pane-exited, so
 * the app is told over HTTP to re-cut the window. The session name is baked in: the hook formats are empty.
 */
function paneKilledHookCommand(tmuxSessionName: string): string {
	return `run-shell "curl -s '${ptyHttpUrl(ptyWsPort, `/pane-killed?session=${tmuxSessionName}`)}' || true"`;
}

/**
 * Give the session its pane hooks. after-kill-pane is a session-scope hook in tmux 3.6, one set call. Then
 * give EVERY window the pane-exited hook: tmux resolves it from the CURRENT window,
 * so one unhooked tab silences it. `window-linked` covers windows that appear later (any command);
 * the loop covers those that exist. Why: decisions/2026/11/29/tmux-pane-exited-hook-every-window.md
 */
export async function installPaneHooks(tmuxSessionName: string, socket: string): Promise<void> {
	const command = paneExitedHookCommand(tmuxSessionName);
	try {
		await tmux.setSessionHook(tmuxSessionName, "after-kill-pane", paneKilledHookCommand(tmuxSessionName), { socket, bestEffort: true });
		await tmux.setSessionHook(tmuxSessionName, "window-linked", `set-hook -w pane-exited "${command.replace(/["\\]/g, "\\$&")}"`, { socket, bestEffort: true });
		const windows = await tmux.listWindows(WINDOW_NAME_FORMAT, { target: tmuxSessionName, socket });
		for (const { windowId } of windows) {
			await tmux.setWindowHook(windowId, "pane-exited", command, { socket, bestEffort: true });
		}
	} catch (err) {
		log.warn("Failed to set pane-exited hooks (non-fatal)", { tmuxSession: tmuxSessionName, error: String(err) });
	}
}

/** `#{hook_pane}` reaches the URL unescaped, so a decoder turns "%10" into a control character: read it raw. */
export function rawPaneIdParam(search: string): string | null {
	return search.match(/[?&]pane=(%\d+)(?:&|$)/)?.[1] ?? null;
}

const HOOK_PORT = /:\/\/[^/:'"\s]+:(\d+)\/pane-exited/;

/** A dev3 app answers a bare GET /pane-exited with "ok" and does nothing. */
async function pingPaneExitedPort(port: number): Promise<boolean> {
	try {
		const res = await fetch(ptyHttpUrl(port, "/pane-exited"), { signal: AbortSignal.timeout(300) });
		return res.ok && (await res.text()) === "ok";
	} catch {
		return false;
	}
}

/** The app port a session's hook names: its `window-linked` hook, or else the first window hook (older apps set only that). */
async function hookPortOf(session: string, socket: string): Promise<number> {
	const fromSession = HOOK_PORT.exec(await tmux.showHooks(session, { socket }))?.[1];
	if (fromSession) return Number(fromSession);
	for (const { windowId } of await tmux.listWindows(WINDOW_NAME_FORMAT, { target: session, socket })) {
		const fromWindow = HOOK_PORT.exec(await tmux.showHooks(windowId, { socket, window: true }))?.[1];
		if (fromWindow) return Number(fromWindow);
	}
	return 0;
}

/**
 * tmux runs the hook of its best session, so a task or project-terminal session with no hook or one on a dead
 * app port can swallow another task's exit. Re-point such sessions at this app; a live
 * foreign instance keeps its own. `skipSession` was just refreshed by the caller. Best-effort.
 */
export async function refreshStalePaneHooks(socket: string = DEFAULT_TMUX_SOCKET, skipSession?: string): Promise<void> {
	const alive = new Map<number, Promise<boolean>>();
	const rows = await tmux.listSessions(SESSION_OVERVIEW_FORMAT, { socket }).catch(() => []);
	for (const { name } of rows) {
		const kind = parseDev3SessionName(name)?.kind;
		if (name === skipSession || (kind !== "task" && kind !== "project-terminal")) continue;
		try {
			const port = await hookPortOf(name, socket);
			if (port === ptyWsPort) continue;
			if (port) {
				if (!alive.has(port)) alive.set(port, pingPaneExitedPort(port));
				if (await alive.get(port)) continue;
			}
			await installPaneHooks(name, socket);
		} catch (err) {
			log.warn("Failed to check a session's pane-exited hook (non-fatal)", { tmuxSession: name, error: String(err) });
		}
	}
}

/**
 * Snapshot the tmux layout for a task's session: its windows and every pane's
 * geometry/command. Used by `dev3 ui state` to render an ASCII map for agents
 * and by the narrow-viewport pane-map sheet. Pane geometry comes from each
 * window's zoom-independent `window_layout` (see `parseLayoutCells`), so
 * the map stays correct even while the carousel keeps the window zoomed.
 * Returns `exists: false` (empty windows/panes) when the session is gone.
 */
export async function getTmuxLayout(taskId: string, socket: string = DEFAULT_TMUX_SOCKET): Promise<TmuxLayout> {
	const sessionName = computeTmuxSessionName(taskId, "task");
	const empty: TmuxLayout = { sessionName, exists: false, windows: [], panes: [] };

	// Per-window true geometry, keyed by pane id — used to override the zoom-
	// collapsed per-pane fields below.
	const geomByWindow = new Map<number, ReadonlyMap<string, { left: number; top: number; width: number; height: number }>>();
	let windows: TmuxWindowInfo[];
	try {
		const windowRows = await tmux.listWindows(WINDOW_OVERVIEW_FORMAT, { target: sessionName, socket });
		windows = windowRows.map((row) => {
			geomByWindow.set(row.index, parseLayoutCells(row.layout)?.panes ?? new Map());
			return {
				index: row.index,
				name: row.name,
				active: row.active,
				panes: row.panes,
				zoomed: row.zoomed,
			};
		});
	} catch {
		return empty;
	}

	let panes: TmuxPaneInfo[] = [];
	try {
		const paneRows = await tmux.listPanes(PANE_GEOMETRY_FORMAT, { target: sessionName, scope: "session", socket });
		panes = paneRows.map((row) => {
			// Prefer the zoom-independent layout geometry; fall back to the per-pane
			// fields if the layout could not be parsed for this pane.
			const geom = geomByWindow.get(row.windowIndex)?.get(row.paneId);
			return {
				windowIndex: row.windowIndex,
				paneId: row.paneId,
				active: row.active,
				left: geom?.left ?? row.left,
				top: geom?.top ?? row.top,
				width: geom?.width ?? row.width,
				height: geom?.height ?? row.height,
				command: row.command,
				title: row.title,
			};
		});
	} catch {
		panes = [];
	}

	const { statusLines, statusAtTop } = await readTmuxStatusGeometry(sessionName, socket);

	return { sessionName, exists: windows.length > 0, windows, panes, statusLines, statusAtTop };
}

/**
 * Status-bar reservation: pane geometry is WINDOW-relative (excludes the tmux
 * status bar), but the rendered canvas includes it. `client_height -
 * window_height` is the total reserved rows (robust to multi-line status); fall
 * back to the `status` option (off → 0, numeric → that many, on → 1) when no
 * client is attached to read a height from.
 */
export async function readTmuxStatusGeometry(
	sessionName: string,
	socket: string,
): Promise<{ statusLines: number; statusAtTop: boolean }> {
	try {
		const status = await tmux.displayMessage(STATUS_GEOMETRY_FORMAT, { target: sessionName, socket });
		if (!status) return { statusLines: 0, statusAtTop: false };
		const statusAtTop = status.statusPosition.trim() === "top";
		const statusOpt = status.status.trim();
		if (statusOpt === "off") return { statusLines: 0, statusAtTop };
		if (status.clientHeight > status.windowHeight) {
			return { statusLines: status.clientHeight - status.windowHeight, statusAtTop };
		}
		const n = Number(statusOpt);
		return { statusLines: Number.isFinite(n) && n > 0 ? n : 1, statusAtTop };
	} catch {
		// Session vanished mid-read — keep the zero status reservation.
		return { statusLines: 0, statusAtTop: false };
	}
}

/** The task title as a tmux option value: one line, and no `#[` so it cannot restyle the bar. */
export function tmuxTaskTitleValue(title: string): string {
	return title.replace(/\s+/g, " ").replaceAll("#[", "# [").trim();
}

/** Write the task title into the task's tmux session, when dev3 has one open. */
export async function syncTmuxTaskTitle(taskId: string, title: string): Promise<void> {
	const session = sessions.get(taskId);
	if (!session || session.backend !== "tmux" || session.sessionType !== "task") return;
	await tmux.setOption(`=${session.tmuxSessionName}:`, TMUX_TASK_TITLE_OPTION, tmuxTaskTitleValue(title), {
		socket: session.tmuxSocket,
		bestEffort: true,
	});
}

/**
 * A task terminal shows its windows in the app's own navigator, so its tmux
 * window bar goes. Runs after configureTmux clears stale overrides; no hook
 * turns a session's bar back on, so this per-session `off` holds.
 */
async function hideTmuxWindowBar(session: PtySession): Promise<void> {
	const target = `=${session.tmuxSessionName}:`;
	const opts = { socket: session.tmuxSocket, bestEffort: true };
	await tmux.setOption(target, "status", "off", opts);
}

/** Seed the title on attach — the session may predate dev3 knowing it (app restart, resume). */
async function syncTmuxTaskTitleFromBoard(session: PtySession): Promise<void> {
	try {
		// Lazy: the board store pulls a large import graph this module must not load eagerly.
		const data = await import("./data");
		const task = await data.getTask(await data.getProject(session.projectId), session.taskId);
		await syncTmuxTaskTitle(session.taskId, getTaskTitle(task));
	} catch (err) {
		log.debug("tmux task title sync skipped", { taskId: shortId(session.taskId), error: String(err) });
	}
}

/**
 * Check if a tmux session exists on the given socket.
 */
export async function tmuxSessionExists(taskId: string, socket: string = DEFAULT_TMUX_SOCKET): Promise<boolean> {
	const tmuxSessionName = computeTmuxSessionName(taskId, "task");
	try {
		return await tmux.hasSession(tmuxSessionName, { socket });
	} catch {
		return false;
	}
}

const OSC52_PREFIX = "\x1b]52;";
const OSC52_RE = /^\x1b\]52;[^;]*;([A-Za-z0-9+/=]*|\?)(?:\x07|\x1b\\)$/;
// Matches any OSC sequence terminated by BEL or ST — used to strip them
// before checking for standalone BEL (\x07)
const OSC_ANY_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

function findOscTerminator(data: string, start: number): { index: number; length: number } | null {
	const bel = data.indexOf("\x07", start);
	const st = data.indexOf("\x1b\\", start);
	if (bel === -1 && st === -1) return null;
	if (bel !== -1 && (st === -1 || bel < st)) return { index: bel, length: 1 };
	return { index: st, length: 2 };
}

function trailingOsc52PrefixLength(data: string): number {
	const max = Math.min(OSC52_PREFIX.length - 1, data.length);
	for (let len = max; len > 0; len--) {
		if (data.endsWith(OSC52_PREFIX.slice(0, len))) return len;
	}
	return 0;
}

function emitOsc52(seq: string, taskId: string): void {
	const match = OSC52_RE.exec(seq);
	const b64 = match?.[1];
	if (!b64 || b64 === "?") return;
	try {
		const text = Buffer.from(b64, "base64").toString("utf-8");
		onOsc52CopyCallback?.({ taskId, text, len: text.length });
		log.info("OSC 52: forwarded clipboard payload to client", {
			taskId: shortId(taskId),
			len: text.length,
		});
	} catch {
		// ignore malformed clipboard payloads
	}
}

function handleOsc52(data: string, session: PtySession): string {
	let input = session.osc52Buffer + data;
	session.osc52Buffer = "";
	let output = "";

	while (input.length > 0) {
		const start = input.indexOf(OSC52_PREFIX);
		if (start === -1) {
			const trailing = trailingOsc52PrefixLength(input);
			if (trailing > 0) {
				output += input.slice(0, -trailing);
				session.osc52Buffer = input.slice(-trailing);
			} else {
				output += input;
			}
			break;
		}

		output += input.slice(0, start);
		const terminator = findOscTerminator(input, start + OSC52_PREFIX.length);
		if (!terminator) {
			session.osc52Buffer = input.slice(start);
			break;
		}

		const end = terminator.index + terminator.length;
		emitOsc52(input.slice(start, end), session.taskId);
		input = input.slice(end);
	}

	return output;
}

function checkForBell(data: string, taskId: string): void {
	// Strip all OSC sequences (they use \x07 as terminator, not as bell)
	const withoutOsc = data.replace(OSC_ANY_RE, "");
	if (withoutOsc.includes("\x07")) {
		log.info("BEL detected in PTY data stream", { taskId: taskId.slice(0, 8) });
		onBellCallback?.(taskId);
	}
}

/**
 * The session's live write/resize surface, whichever backend owns it. Both are
 * the SAME shape on purpose: the WebSocket bridge, geometry negotiation, and
 * batching above this line stay backend-agnostic.
 */
function sessionShell(session: PtySession): { write(data: string): void; resize(cols: number, rows: number): void } | null {
	if (session.backend === "native") {
		const native = session.native;
		return native ? { write: (data) => native.write(data), resize: (cols, rows) => native.resize(cols, rows) } : null;
	}
	const term = session.proc?.terminal as { write(data: string): void; resize(cols: number, rows: number): void } | undefined;
	return term ?? null;
}

/** Everything a viewer is sent goes through here or the broadcast in `flushPendingData`. */
function sendText(client: any, text: string): void {
	client.sendText(text);
	ptyOutputRecorder.record(client, client.sessionId ?? "", text);
}

function sendToClient(client: any, text: string): void {
	try {
		sendText(client, text);
	} catch {
		// dead client — dropped on its close event
	}
}

/**
 * Hand a newly connected viewer its role and the screen, before it joins the
 * live broadcast. `since` is the watermark it last applied (null on a first
 * attach), so a reconnect replays only the missing tail; a watermark that fell
 * off the bounded journal is answered with the whole tail and an explicit reset
 * rather than a silently corrupt screen.
 */
/**
 * The role a viewer really has: our own lease decides which of THIS app's
 * viewers may type, but the host decides whether this app process may type at
 * all. Another dev3 instance holding the lease makes every local viewer an
 * observer, and saying otherwise produces a terminal that looks live and
 * silently eats keystrokes.
 */
/**
 * What the host granted THIS app process, or null while that is not yet known —
 * no binding, or a binding that predates the role being reported. Callers stay
 * optimistic on null: the usual case is that we own the pane, and every viewer
 * is corrected by broadcastNativeRoles once the bind lands. Forcing "read-only"
 * on an unknown would flash the strip on every launch.
 */
function nativeHostRole(session: PtySession): NativeStreamRole | null {
	const native = session.native;
	if (!native || typeof native.hostRole !== "function") return null;
	return native.hostRole();
}

function effectiveNativeRole(session: PtySession, ws: any): NativeStreamRole {
	const lease = session.nativeLease;
	if (!lease) return "observer";
	if (lease.roleOf(ws) !== "writer") return "observer";
	// Recovery is never optimistic: the binding is being replaced, so no viewer may be
	// told it can type until authoritative state is back.
	if (session.nativeRecovering) return "observer";
	const hostRole = nativeHostRole(session);
	if (hostRole === "writer") return "writer";
	// `null` means two opposite things and must not be collapsed. While a bind is in
	// FLIGHT it means "not known yet", and optimism avoids flashing the strip on every
	// launch (decision 191). Once no bind is pending it means "no binding at all" — a
	// detached or dead host — and claiming `writer` there promises a shell that is gone.
	if (hostRole === null) return session.nativeAttaching ? "writer" : "observer";
	return "observer";
}

/**
 * A human just typed into one of this task's terminals, and his keystrokes decide what
 * happens to every `dev3 message` held for it.
 *
 * A plain Enter means he submitted his own line: the input box is his no longer, so the
 * held messages land right away and he watches them arrive instead of wondering where
 * they went. Anything else — including Shift+Enter, which is a newline he is still
 * writing — only pushes the hold back, so nothing is ever typed mid-word. Mouse and
 * focus reports alone do neither: a click into the pane starts no draft.
 *
 * The bracketed-paste flag rides on the client, because a paste large enough to be
 * split across frames would otherwise have its content read as keypresses.
 */
export function noteHumanTerminalInput(session: PtySession, ws: any, data: string): void {
	recordTaskActivity(session.taskId);
	const scan = scanHumanTerminalInput(data, ws.inBracketedPaste === true);
	ws.inBracketedPaste = scan.inPaste;
	if (scan.submitted) flushHeldAgentMessagesForTask(session.taskId);
	else if (scan.typed) deferHeldAgentMessagesForTask(session.taskId);
}

/**
 * The PTY's current size, which an observer renders at instead of its own —
 * the bytes are laid out for the writer's width, so reflowing them locally
 * mangles every line that reaches the right edge.
 */
function nativePtyGeometry(session: PtySession): { cols?: number; rows?: number; writerAttached?: boolean } {
	const attached = session.native?.hostWriterAttached?.();
	// Whose number is the truth depends on who owns the lease. We own it → our applied
	// size IS the PTY's, and the host's cache may lag our newest resize because the host
	// skips the sender when it broadcasts. We do NOT own it → the resize happened in
	// another process, so only the host's number is real; `appliedCols` here is just
	// whatever our own local viewer asked for and would reflow the stream at our width.
	const host = session.native?.hostPtyGeometry?.();
	const ownsLease = nativeHostRole(session) === "writer";
	const cols = (ownsLease ? session.appliedCols ?? host?.cols : host?.cols ?? session.appliedCols);
	const rows = (ownsLease ? session.appliedRows ?? host?.rows : host?.rows ?? session.appliedRows);
	return {
		...(cols && rows ? { cols, rows } : {}),
		...(typeof attached === "boolean" ? { writerAttached: attached } : {}),
	};
}

/**
 * The writer — in this process or another one — published a new canonical grid.
 * Every local viewer has to be told: an observer renders AT that grid, and a stale
 * one wraps every line the writer's bytes push past its own right edge.
 */
function applyNativeGeometry(session: PtySession, size: { cols: number; rows: number }): void {
	if (session.appliedCols === size.cols && session.appliedRows === size.rows) return;
	session.appliedCols = size.cols;
	session.appliedRows = size.rows;
	broadcastNativeRoles(session);
}

/** Re-issue every viewer's role after the host's verdict becomes known. */
function broadcastNativeRoles(session: PtySession): void {
	const extra = nativePtyGeometry(session);
	for (const client of session.clients) {
		sendToClient(client, roleMessage(effectiveNativeRole(session, client), false, extra));
	}
}

function attachNativeClient(session: PtySession, ws: any, since: number | null): void {
	const journal = session.nativeStream;
	const lease = session.nativeLease;
	if (!journal || !lease) return;
	settleNativeStream(session);
	lease.attach(ws);
	const role = effectiveNativeRole(session, ws);
	const replay = journal.replayFrom(since);
	// sessionId always identifies the TASK coordinator (no -pane-N suffix);
	// paneId carries the logical pane identity so callers can distinguish panes.
	const sessionId = nativeTaskSessionId(session.taskId);
	sendToClient(
		ws,
		attachMessage(
			{
				seq: replay.seq,
				role,
				sessionId,
				paneId: session.native?.paneId ?? "pane-1",
				hostPid: session.native?.hostPid ?? -1,
				shellPid: session.native?.shellPid ?? -1,
				resumed: replay.resumed,
				...(replay.reset ? { reset: replay.reset } : {}),
				...nativePtyGeometry(session),
			},
			replay.data,
		),
	);
	log.info("Native viewer attached", {
		taskId: shortId(session.taskId),
		paneId: session.native?.paneId ?? "pane-1",
		sessionId,
		role,
		since,
		seq: replay.seq,
		resumed: replay.resumed,
		reset: replay.reset ?? "none",
		viewers: lease.size,
	});
}

/** Move the writer lease between viewers and tell both sides, in one step. */
function handleNativeOwnership(session: PtySession, ws: any, action: "claim" | "release", hostSettled = false): void {
	const lease = session.nativeLease;
	if (!lease) return;
	// Taking control inside this app is worthless while the host's lease belongs to
	// another dev3 process, so move that one first. `Take control` is an explicit
	// user gesture, so it TAKES OVER rather than claiming a vacant slot: the host
	// swaps the lease atomically and tells the displaced process it is now an
	// observer. Ordinary attachment still only claims, and so never steals.
	// EVERY explicit gesture asks the host — even when our own cache says we are already
	// the writer. That cache can be stale (another process may have taken the lease and
	// our demotion frame may still be in flight), and skipping the request would make an
	// explicit click silently do nothing. The host's takeover is idempotent for the true
	// current writer, so asking always is free.
	if (action === "claim" && !hostSettled && session.native?.takeoverHostWriter) {
		const paneKey = nativePaneKey(session);
		if (nativeTakeoverInFlight.has(paneKey)) {
			log.debug("A host takeover is already in flight for this pane; not starting another", {
				taskId: shortId(session.taskId),
			});
			return;
		}
		nativeTakeoverInFlight.add(paneKey);
		// The key is released only AFTER the continuation finishes. Releasing it first (a
		// `.finally` chained BEFORE `.then`) would let the continuation re-enter and the
		// bound would be no bound at all.
		void session.native.takeoverHostWriter().then(async (result) => {
			// Branch on the DISCRIMINANT, never on a role: a cached role can say `writer`
			// while the host has already moved the lease, which read as success and skipped
			// compensation altogether.
			if (!result.ok) {
				log.warn("Take control did not transfer the host lease", {
					taskId: shortId(session.taskId),
					reason: result.refusal,
				});
				// A TIMEOUT is ambiguous in a way a refusal is not: the host may still commit
				// the takeover after we gave up. Compensation is AWAITED, so the pane's
				// in-flight guard is still held while it releases, detaches and rebinds —
				// otherwise a second gesture could overlap the recovery. The refusal is
				// published by compensation's final verdict, not before it.
				if (result.timedOut) {
					await compensateHostOwnership(session, "request-timed-out", ws, result.refusal);
					return;
				}
				if (session.clients.has(ws)) {
					sendToClient(ws, roleMessage("observer", true, { refusedReason: result.refusal }));
				}
				return;
			}
			// The host round trip is async, so the viewer that asked may have closed its
			// tab meanwhile. We now hold the host lease on its behalf: giving it to a
			// detached socket would leave every surviving viewer a local observer with the
			// lease stranded in this process, and nobody able to type anywhere.
			// `hostSettled` — the host lease is already ours, so this pass only moves the
			// LOCAL lease. Without it the continuation re-enters this same branch and asks
			// the host again forever, never reaching the local move.
			if (session.clients.has(ws)) {
				handleNativeOwnership(session, ws, "claim", true);
				// A vacant-slot takeover changes `writerAttached` for everyone without changing
				// anyone's role, so a role-change-driven publish reaches nobody and other local
				// viewers keep showing the slot as free. Publish the full snapshot to ALL of them
				// after every settlement, not only to the requester.
				broadcastNativeRoles(session);
				return;
			}
			const survivor = session.clients.values().next().value;
			if (survivor) {
				log.info("Take control requester left; handing the lease to a surviving viewer", {
					taskId: shortId(session.taskId),
				});
				promoteLocalWriter(session, survivor);
				return;
			}
			// Nobody left to receive it: hand it back rather than hold a lease this process
			// cannot use, which locks every other dev3 window out. Awaited, so the pane's
			// in-flight guard covers release, detach and rebind and no second gesture overlaps.
			await compensateHostOwnership(session, "requester-gone", null);
		}).finally(() => nativeTakeoverInFlight.delete(paneKey));
		return;
	}
	const change = action === "claim" ? lease.claim(ws) : lease.release(ws);
	if (!change) {
		// Already the local writer and now the host writer too: confirm the upgrade.
		if (action === "claim" && effectiveNativeRole(session, ws) === "writer") {
			sendToClient(ws, roleMessage("writer"));
		}
		return;
	}
	if (change.previous) sendToClient(change.previous, roleMessage(effectiveNativeRole(session, change.previous)));
	if (change.writer) sendToClient(change.writer, roleMessage(effectiveNativeRole(session, change.writer)));
	if (action === "release") sendToClient(ws, roleMessage(effectiveNativeRole(session, ws)));
	// The new writer's viewport now owns the PTY geometry.
	applyClientSizes(session);
	log.info("Native writer lease moved", { taskId: shortId(session.taskId), action, viewers: lease.size });
}

/**
 * Give the local lease to `client` and publish the result. Always publishes the
 * EFFECTIVE role: announcing a raw `writer` while this process is only a host observer
 * would tell a viewer it can type when the host will drop everything it sends.
 */
function promoteLocalWriter(session: PtySession, client: any): void {
	session.nativeLease?.claim(client);
	// One FULL snapshot to every viewer: a per-viewer reply would omit `writerAttached` and
	// geometry from the others, leaving them stale about a slot that is no longer free.
	broadcastNativeRoles(session);
	applyClientSizes(session);
}

/**
 * Compensate for an ownership request we can no longer complete honestly.
 *
 * Two entries, one exit: the requester vanished mid-round-trip, or its request timed out
 * while the host may still commit it. Either way this process may hold — or be about to
 * hold — a lease with no viewer able to use it. Holding it locks every other dev3 window
 * out of the pane; guessing is worse, because a late commit would arrive unobserved.
 *
 * The ambiguous connection is closed and immediately REBOUND, so authoritative state is
 * obtained by construction rather than inferred. `retainedContext` is the local viewer
 * that initiated the gesture: if the rebind lands as writer, that success is published to
 * THAT viewer, never silently handed to whoever happens to be first in the lease.
 */
async function compensateHostOwnership(
	session: PtySession,
	reason: "requester-gone" | "request-timed-out",
	retainedContext: any | null,
	/** Told to the retained viewer once recovery settles — never before its verdict. */
	pendingRefusal?: "host-too-old" | "transfer-failed",
): Promise<void> {
	const paneSessionId = session.native?.sessionId ?? null;
	const paneId = session.native?.paneId ?? "pane-1";
	log.info("Compensating an ambiguous host ownership request", {
		taskId: shortId(session.taskId),
		reason,
		hasRetainedContext: retainedContext !== null,
	});

	// DEMOTE FIRST. From here the binding is about to be replaced, so nobody may hold a
	// writer role: input accepted against a doomed connection would vanish silently. A
	// viewer arriving mid-recovery gets the same honest observer snapshot, because
	// `nativeRecovering` blocks the optimistic-writer path in effectiveNativeRole.
	session.nativeRecovering = true;
	session.nativeLease?.release(retainedContext ?? session.clients.values().next().value);
	broadcastNativeRoles(session);

	// A timed-out request is ambiguous whatever our cached role says, so the release is
	// ALWAYS attempted and its outcome decides whether the socket must go.
	const released = await session.native?.releaseHostWriter?.();
	if (released !== false) {
		session.nativeRecovering = false;
		publishCompensationVerdict(session, retainedContext, pendingRefusal);
		return;
	}

	log.warn("Host never confirmed the release; dropping the connection so the lease cannot stay stranded", {
		taskId: shortId(session.taskId),
	});
	try {
		session.native?.detach();
	} catch { /* already gone */ }
	session.native = null;

	// NO viewers left: stop here. Rebinding would re-acquire a lease nobody is watching,
	// which is the hidden ownership acquisition this must not perform.
	if (!paneSessionId || session.clients.size === 0) {
		session.nativeRecovering = false;
		log.info("Compensation finished with no viewers; no rebind and no claim performed", {
			taskId: shortId(session.taskId),
		});
		// A registered session with no binding can never be rebound by a later WS open, so
		// drop it: the next open then rebuilds the session through the normal path.
		if (session.clients.size === 0) {
			// The EXACT registered key: an auxiliary pane lives under `taskId~paneId`, and
			// deleting the bare taskId here would unregister pane 1 while leaving pane 2's
			// dead entry in place.
			sessions.delete(session.registryKey);
			log.info("Dropped the bindingless session so a later viewer rebuilds it", {
				taskId: shortId(session.taskId),
				registryKey: session.registryKey,
			});
		}
		return;
	}

	// Viewers remain, so rebind BEFORE publishing any role — otherwise a viewer would be
	// told `writer` off a null binding, promising a shell that is not there.
	session.nativeAttaching = true;
	try {
		session.native = await bindNativeTaskPane(
			paneSessionId,
			{
				onOutput: (bytes) => ingestPtyOutput(session, bytes),
				onClosed: () => markNativeClosed(session),
				onRoleChange: () => broadcastNativeRoles(session),
				onGeometry: (size) => applyNativeGeometry(session, size),
			},
			paneId,
			// The bridge journal survived the detach, so the host's replay is a duplicate.
			{ discardReplay: true },
		);
	} catch (err) {
		log.error("Rebind after compensation failed; the pane has no binding", {
			taskId: shortId(session.taskId),
			error: String(err),
		});
	} finally {
		session.nativeAttaching = false;
	}

	// Authoritative status, then ONE full snapshot to every viewer. A rebind may have
	// legitimately taken a vacant slot; that success belongs to the viewer that asked for
	// control, never to whoever the local lease happens to point at.
	session.nativeRecovering = false;
	const ownsAfterRebind = session.native?.hostRole?.() === "writer";
	if (ownsAfterRebind && retainedContext && session.clients.has(retainedContext)) {
		promoteLocalWriter(session, retainedContext);
		return;
	}
	publishCompensationVerdict(session, retainedContext, pendingRefusal);
}

/**
 * One snapshot to everyone, and the refusal only now. Publishing it before recovery ran
 * told the viewer why it failed and then immediately cleared that with the next snapshot.
 */
function publishCompensationVerdict(
	session: PtySession,
	retainedContext: any | null,
	pendingRefusal?: "host-too-old" | "transfer-failed",
): void {
	broadcastNativeRoles(session);
	if (!pendingRefusal || !retainedContext || !session.clients.has(retainedContext)) return;
	sendToClient(
		retainedContext,
		roleMessage(effectiveNativeRole(session, retainedContext), true, {
			...nativePtyGeometry(session),
			refusedReason: pendingRefusal,
		}),
	);
}

/** The native writer's last reported viewport, or null while it has not sent one. */
function writerClientSize(session: PtySession): { cols: number; rows: number } | null {
	const writer = session.nativeLease?.writer as { ptyCols?: number; ptyRows?: number } | null | undefined;
	if (!writer?.ptyCols || !writer.ptyRows) return null;
	return { cols: writer.ptyCols, rows: writer.ptyRows };
}

/** The geometry each native pane has asked the host for and not yet heard back on. */
const nativeResizeInFlight = new Map<string, string>();

/**
 * Panes with a host takeover already in flight.
 *
 * The `hostSettled` parameter stops the success continuation re-entering the request, but
 * it is one boolean an edit can drop — and when it was dropped the loop ran at ~12k
 * takeovers/second and buried the log under 540k lines in three minutes. This makes the
 * bound structural: a second gesture for the same pane cannot start another round trip
 * while one is outstanding, which also absorbs a user clicking the button repeatedly.
 */
const nativeTakeoverInFlight = new Set<string>();

/** Identifies a pane INCARNATION, so two panes of one task never share a key. */
function nativePaneKey(session: PtySession): string {
	return `${session.taskId}::${session.native?.sessionId ?? "unbound"}::${session.native?.paneId ?? "pane-1"}`;
}

/** How many takeovers are outstanding — the invariant tests assert on this. */
export function _nativeTakeoversInFlightForTests(): number {
	return nativeTakeoverInFlight.size;
}

/** Orders viewer gestures across every session; only relative order matters. */
let viewerActivitySeq = 0;

/** Record a viewer's presence signal on its socket, where applyClientSizes reads it. */
function noteViewerSignal(ws: any, signal: ViewerSignal): void {
	if (signal === "hidden") {
		ws.ptyHidden = true;
		return;
	}
	ws.ptyHidden = false;
	ws.ptyActiveAt = ++viewerActivitySeq;
}

/** The tmux viewer the shared PTY is sized for — see pickSizingViewer. */
function sizingClient(session: PtySession): any | null {
	const picked = pickSizingViewer(
		Array.from(session.clients, (client: any) => ({
			client,
			cols: client.ptyCols,
			rows: client.ptyRows,
			hidden: client.ptyHidden,
			activeAt: client.ptyActiveAt,
		})),
	);
	return picked?.client ?? null;
}

/** Tell each tmux viewer the PTY's size and whether it is the one sizing it. */
function publishSharedSizing(session: PtySession, sizer: any): void {
	const { appliedCols: cols, appliedRows: rows } = session;
	if (!cols || !rows) return;
	for (const client of session.clients as Set<any>) {
		const notice = encodeSizingNotice({ cols, rows, sizing: client === sizer });
		if (client.lastSizingNotice === notice) continue;
		client.lastSizingNotice = notice;
		sendToClient(client, notice);
	}
}

/**
 * Size the single shared PTY for one viewer.
 *
 * One PTY (one tmux attach client) is shared by every viewer of a session —
 * app windows plus remote/browser tabs — and can only be one size. tmux: the
 * most recently ACTIVE visible viewer wins (`pickSizingViewer`), and every
 * other viewer is told to render at that geometry. Native: the writer wins.
 *
 * `repaintUnchanged` asks for a same-size client redraw when the size does not
 * change — wanted for a socket's first resize report (a new viewer needs its
 * first paint), not for later reports or presence signals.
 */
function applyClientSizes(session: PtySession, repaintUnchanged = true): void {
	const term = sessionShell(session);
	if (!term) return;
	// Only the process holding the HOST lease may size the shared PTY. Without this a
	// non-owning process both fired a resize the host refuses AND recorded its own
	// viewer's width in `appliedCols`, which every local viewer then rendered at.
	if (session.backend === "native" && nativeHostRole(session) !== "writer") return;
	// Native: the WRITER alone sizes the PTY. A native host has no client-size
	// negotiation of its own, so clamping to the smallest viewer would let any
	// remote tab (a phone in portrait, say) shrink the writer's shell out from
	// under it. Observers letterbox instead — their zoom stays client-local.
	const sizer = session.backend === "native" ? null : sizingClient(session);
	const target = session.backend === "native"
		? writerClientSize(session)
		: sizer && { cols: sizer.ptyCols as number, rows: sizer.ptyRows as number };
	if (!target) return;
	const { cols: minCols, rows: minRows } = target;

	if (session.appliedCols === minCols && session.appliedRows === minRows) {
		// A native viewer is repainted from the journal on attach.
		if (session.backend === "native") return;
		// A fresh viewer needs its first paint: reinitialize the attached client,
		// including mouse modes, at the SAME size. Unlike resizing its PTY, this
		// does not send SIGWINCH to the pane's app.
		if (repaintUnchanged && session.proc) {
			try {
				session.proc.kill("SIGWINCH");
			} catch (err) {
				log.warn("tmux viewer redraw failed", { error: String(err) });
			}
		}
		publishSharedSizing(session, sizer);
		return;
	}

	// Native: the host is the authority, and its verdict is asynchronous. Publishing the
	// size we merely ASKED for would broadcast a refused or stale-generation resize as
	// canonical — the exact poisoning the ack exists to prevent. tmux keeps the direct
	// path: it has no ack and resizes synchronously.
	if (session.backend === "native") {
		const native = session.native;
		if (!native?.resizeAwaited) return;
		// The applied size is now written by the ACK callback, so the dedup guard above no
		// longer sees an in-flight request and every repeat would fire another host round
		// trip for a size already on its way. Track the target we are asking for.
		const target = `${minCols}x${minRows}`;
		// Keyed by pane INCARNATION: keying by taskId let two panes of one task collide, so
		// an equal-size resize on the second pane was silently dropped.
		const resizeKey = nativePaneKey(session);
		if (nativeResizeInFlight.get(resizeKey) === target) return;
		nativeResizeInFlight.set(resizeKey, target);
		void native.resizeAwaited(minCols, minRows).then(
			(applied) => {
				if (nativeResizeInFlight.get(resizeKey) === target) nativeResizeInFlight.delete(resizeKey);
				session.appliedCols = applied.cols;
				session.appliedRows = applied.rows;
				broadcastNativeRoles(session);
			},
			(err) => {
				if (nativeResizeInFlight.get(resizeKey) === target) nativeResizeInFlight.delete(resizeKey);
				// Refused or unanswered: the old canonical size stands, and viewers keep
				// rendering at a grid the PTY actually has.
				log.debug("Native resize was not applied; canonical geometry unchanged", {
					taskId: shortId(session.taskId),
					error: String(err),
				});
			},
		);
		return;
	}

	session.appliedCols = minCols;
	session.appliedRows = minRows;
	try {
		term.resize(minCols, minRows);
	} catch (err) {
		log.debug("applyClientSizes resize failed", { error: String(err) });
	}
	publishSharedSizing(session, sizer);
}

/**
 * Flush accumulated PTY data to all connected WebSocket clients in one batch.
 *
 * A native session records the batch into its bounded journal first and tags the
 * message with the resulting watermark, so a viewer that drops can resume from
 * exactly where it stopped. tmux sessions send the bare text they always have.
 */
function flushPendingData(session: PtySession): void {
	if (session.batchTimer) {
		clearTimeout(session.batchTimer);
		session.batchTimer = null;
	}
	session.batchStartedAt = undefined;
	session.coalescingRedraw = false;
	if (!session.pendingData) return;
	if (session.backend !== "native") {
		if (session.clients.size === 0) return;
		const data = session.pendingData;
		session.pendingData = "";
		noteQueued(session.registryKey, 0);
		noteFlush(session.registryKey, data.length, session.clients.size);
		for (const client of session.clients) {
			try { sendText(client, data); } catch { /* dead client */ }
		}
		return;
	}
	const data = session.pendingData;
	session.pendingData = "";
	noteQueued(session.registryKey, 0);
	// Journal FIRST and unconditionally: with no viewer attached (remote-only use,
	// or every tab closed) this tail is the entire screen the next one will get.
	const seq = session.nativeStream?.push(data) ?? 0;
	if (session.clients.size === 0) return;
	const framed = outputMessage(seq, data);
	noteFlush(session.registryKey, framed.length, session.clients.size);
	for (const client of session.clients) {
		try { sendText(client, framed); } catch { /* dead client */ }
	}
}

/**
 * Bring the journal level with everything already broadcast, so a client
 * attaching right now replays a tail that ends exactly where the live stream
 * resumes. Called before an attach — the ordering guarantee, not an optimisation.
 */
function settleNativeStream(session: PtySession): void {
	if (session.backend !== "native" || !session.pendingData) return;
	flushPendingData(session);
}

/**
 * Bytes still queued in the slowest socket that carries this session's output.
 *
 * `session.clients` are all loopback sockets (the desktop renderer, or the
 * remote proxy), so their own buffers stay near zero however slow the viewer is.
 * The tunnel-facing socket lives in remote-access-server and reports itself
 * through a probe — see registerBackpressureProbe.
 */
function bufferedBytesFor(session: PtySession): number {
	let worst = 0;
	for (const client of session.clients) {
		const buffered = typeof client?.getBufferedAmount === "function" ? Number(client.getBufferedAmount()) : 0;
		if (Number.isFinite(buffered) && buffered > worst) worst = buffered;
	}
	for (const probe of backpressureProbes.get(session.registryKey) ?? []) {
		try {
			const buffered = Number(probe());
			if (Number.isFinite(buffered) && buffered > worst) worst = buffered;
		} catch { /* probe owner is gone; close() will unregister it */ }
	}
	return worst;
}

/**
 * Flush a coalesced redraw burst and open a normal rate-limiting window so
 * treating the redraw hold as the leading edge preserves the 16 ms message-rate
 * ceiling for sustained output.
 */
function flushRedrawAndOpenWindow(session: PtySession): void {
	flushPendingData(session);
	const buffered = bufferedBytesFor(session);
	noteQueued(session.registryKey, session.pendingData.length);
	const windowMs = batchWindowMs(buffered, PTY_BATCH_INTERVAL_MS);
	noteWindow(session.registryKey, buffered, windowMs);
	session.batchTimer = setTimeout(() => flushPendingData(session), windowMs);
}

/**
 * Enqueue PTY data for delivery to the WebSocket.
 *
 * The chunk that OPENS a window normally goes out immediately, and everything
 * that arrives while the window is open is coalesced into one trailing flush.
 * That keeps the message rate an agent's output produces bounded (Claude Code
 * would otherwise push thousands of tiny frames per second) without making a
 * lone plain keystroke echo wait out the full 16 ms.
 *
 * When the opening chunk looks like the start of a TUI redraw (an unclosed DEC
 * mode 2026 update or a CSI erase sequence — including line-editing echoes that
 * emit CSI K), the leading-edge send is held for a short trailing debounce
 * (PTY_REDRAW_COALESCE_MS, capped at PTY_BATCH_INTERVAL_MS) so the erase and
 * repaint land in one WebSocket message, after which a normal rate-limiting
 * window opens.
 *
 * While a viewer's socket is behind, both immediate sends and redraw debouncing
 * are skipped and the window widens instead: a backed-up socket is exactly what
 * cannot absorb an immediate send. Nothing is ever dropped — the ANSI stream is
 * stateful.
 */
function enqueuePtyData(session: PtySession, data: string): void {
	session.pendingData += data;
	if (session.batchTimer) {
		noteQueued(session.registryKey, session.pendingData.length);
		if (!session.coalescingRedraw) return;
		// Extend the short redraw-coalescing debounce until the burst settles,
		// bounded by PTY_BATCH_INTERVAL_MS so continuous output never starves.
		const now = Date.now();
		const remaining = PTY_BATCH_INTERVAL_MS - (now - (session.batchStartedAt ?? now));
		if (remaining <= 0) {
			flushRedrawAndOpenWindow(session);
			return;
		}
		clearTimeout(session.batchTimer);
		const delay = Math.min(PTY_REDRAW_COALESCE_MS, remaining);
		session.batchTimer = setTimeout(() => flushRedrawAndOpenWindow(session), delay);
		return;
	}

	const buffered = bufferedBytesFor(session);
	if (!isBackedUp(buffered) && shouldDeferLeadingEdgeFlush(session.pendingData)) {
		session.batchStartedAt = Date.now();
		session.coalescingRedraw = true;
		noteQueued(session.registryKey, session.pendingData.length);
		noteWindow(session.registryKey, buffered, PTY_REDRAW_COALESCE_MS);
		session.batchTimer = setTimeout(() => flushRedrawAndOpenWindow(session), PTY_REDRAW_COALESCE_MS);
		return;
	}

	if (!isBackedUp(buffered)) flushPendingData(session);
	// What the flush LEFT: nothing on the happy path, everything while the socket is
	// backed up — which is the backlog this gauge exists to show. Sampling before the
	// flush instead froze it at the last chunk's size, so an idle session reported a
	// permanent multi-KB queue.
	noteQueued(session.registryKey, session.pendingData.length);
	const windowMs = batchWindowMs(buffered, PTY_BATCH_INTERVAL_MS);
	noteWindow(session.registryKey, buffered, windowMs);
	session.batchTimer = setTimeout(() => flushPendingData(session), windowMs);
}

async function configureTmux(tmuxSessionName: string, socket: string): Promise<void> {
	// Re-source the config in case the tmux server was already running
	// (the -f flag on new-session only applies when starting a fresh server)
	try {
		await tmux.sourceFile(activeTmuxConfigPath(), { socket, bestEffort: true });
	} catch (err) {
		log.warn("tmux source-file failed (non-fatal)", { tmuxSession: tmuxSessionName, error: String(err) });
	}

	// A session from an older config can carry its own `status off`, which hides
	// the always-on window bar. Drop it so the session inherits the global value.
	await tmux.unsetOption(`=${tmuxSessionName}:`, "status", { socket, bestEffort: true });

	await installPaneHooks(tmuxSessionName, socket);

	log.info("tmux config applied", { tmuxSession: tmuxSessionName, configPath: activeTmuxConfigPath() });
}

/**
 * Create a 2×2 pane grid for project and home terminals.
 * Only runs if the session currently has exactly one pane (i.e. freshly created).
 * Uses `select-layout tiled` to avoid pane-index arithmetic.
 */
async function setupTiledLayout(session: PtySession): Promise<void> {
	const s = session.tmuxSessionName;
	const sock = session.tmuxSocket;
	try {
		const paneCount = (await tmux.listPanes(PANE_ID_FORMAT, { target: s, socket: sock })).length;
		if (paneCount !== 1) {
			log.info("Tiled layout: session already has multiple panes, skipping", { tmuxSession: s, paneCount });
			return;
		}
		// Create 3 more panes (4 total), then apply tiled layout for 2×2 grid.
		// Each split targets the previously created pane (a split never moves
		// focus), so pane order matches creation order and pane-base-index is moot.
		// -c sets the working directory — without it, new panes inherit the
		// tmux server's start dir (e.g. /Applications/dev-3.0.app/Contents/MacOS/).
		let splitTarget = s;
		for (let i = 0; i < 3; i++) {
			// A single failed split is ignored (as before) — the layout below
			// still tiles whatever panes were created.
			try {
				const { paneId } = await tmux.splitWindow({ target: splitTarget, orientation: "vertical", printPaneId: true, cwd: session.cwd, socket: sock });
				if (paneId) splitTarget = paneId;
			} catch (err) {
				if (!(err instanceof TmuxError)) throw err;
			}
		}
		// tiled layout arranges 4 panes as a 2×2 grid automatically
		await tmux.selectLayout(s, "tiled", { socket: sock, bestEffort: true });
		log.info("Tiled 2×2 layout created", { tmuxSession: s, sessionType: session.sessionType });
	} catch (err) {
		log.error("Failed to create tiled terminal layout", {
			tmuxSession: s,
			error: String(err),
		});
	}
}

/**
 * True when `cwd` exists and is reachable. A PTY's cwd is always a DIRECTORY
 * (worktree / project path / ops work dir). Do NOT use `Bun.file(cwd).exists()`
 * here: Bun.file has file semantics and returns `false` for directories, so it
 * reported a bogus "PTY cwd missing" for every valid dir. `fs.access` resolves
 * directories correctly. See decisions/2026/06/27/pty-cwd-exists-fs-access.md.
 */
export async function cwdExists(cwd: string): Promise<boolean> {
	try {
		await access(cwd);
		return true;
	} catch {
		return false;
	}
}

function spawnPty(session: PtySession, cols: number, rows: number): void {
	const tmuxSessionName = session.tmuxSessionName;
	const tmuxCmd = session.tmuxCommand || getUserShell();

	// cwd existence is checked asynchronously (best-effort log) — if cwd is
	// missing, the child fork will fail and `proc.exited` will fire with a
	// non-zero exit, triggering onPtyDiedCallback. We do NOT block here.
	cwdExists(session.cwd).then((exists) => {
		if (!exists) {
			log.error("PTY cwd missing", { taskId: shortId(session.taskId), cwd: session.cwd });
		}
	}).catch(() => {});

	log.info("Spawning PTY process", {
		tmuxSession: tmuxSessionName,
		command: tmuxCmd,
		cwd: session.cwd,
		cols,
		rows,
	});

	// Diagnostic: log the resolved tmux binary path once per app run.
	logTmuxBinaryOnce(session.taskId);

	let proc: ReturnType<typeof Bun.spawn>;
	const spawnStartedAt = Date.now();
	let firstOutputLogged = false;
	try {
		// Pass session env vars to tmux via `-e KEY=VAL` so they land in
		// session-environment atomically at new-session time. Without this,
		// the tmux server's global env (set by whichever task started the
		// server first) leaks into new panes/windows of unrelated sessions
		// — most visibly, DEV3_TASK_ID from task A appearing in task B's
		// split-windows. The post-spawn `set-environment` loop below stays
		// as a fallback for the `-A` (attach to existing) path.
		const envFlags: Record<string, string> = {};
		const unsetKeys: string[] = [];
		for (const [key, value] of Object.entries(session.env)) {
			// ENV_UNSET entries can't ride on `-e` (it only sets): the first pane
			// drops them through `env -u`, later panes via `set-environment -r` below.
			if (value === ENV_UNSET) {
				unsetKeys.push(key);
				continue;
			}
			envFlags[key] = value;
		}
		envFlags.DEV3_WORKTREE_ROOT = session.cwd;
		log.debug("PTY: calling Bun.spawn", { taskId: shortId(session.taskId), tmuxSession: tmuxSessionName });
		// The pane cwd MUST be an explicit `-c` — it cannot ride on the client
		// process cwd, because the client is deliberately spawned from DEV3_HOME
		// (see tmuxClientCwd) so a task worktree never becomes the tmux server's
		// permanent working directory.
		proc = tmux.spawnAttachedSession({
			socket: session.tmuxSocket,
			configFile: activeTmuxConfigPath(),
			sessionName: tmuxSessionName,
			cwd: session.cwd,
			attachIfExists: true,
			envFlags,
			command: withUnsetEnv(tmuxCmd, unsetKeys),
			terminal: {
				cols,
				rows,
				data(_terminal: unknown, data: string | Uint8Array) {
					try {
						if (!firstOutputLogged) {
							firstOutputLogged = true;
							log.info("PTY first output", {
								taskId: shortId(session.taskId),
								msSinceSpawn: Date.now() - spawnStartedAt,
								bytes: typeof data === "string" ? data.length : data.byteLength,
							});
						}
						ingestPtyOutput(session, data);
					} catch (err) {
						log.error("PTY data callback error", {
							taskId: shortId(session.taskId),
							error: String(err),
							stack: (err as Error)?.stack ?? "no stack",
						});
					}
				},
			},
		});
		log.debug("PTY: Bun.spawn returned", { taskId: shortId(session.taskId), pid: proc.pid, msSinceSpawn: Date.now() - spawnStartedAt });
	} catch (err) {
		log.error("Bun.spawn FAILED for tmux", {
			taskId: shortId(session.taskId),
			tmuxSession: tmuxSessionName,
			command: tmuxCmd,
			cwd: session.cwd,
			error: String(err),
			stack: (err as Error)?.stack ?? "no stack",
		});
		// spawnAttachedSession already wraps launch failures in TmuxSpawnError.
		throw err;
	}

	session.proc = proc;
	// Same-size reports request a redraw; only a changed size may resize the PTY.
	session.appliedCols = cols;
	session.appliedRows = rows;

	proc.exited.then((code) => {
		log.info("PTY process exited", { taskId: shortId(session.taskId), exitCode: code });
		session.proc = null;
		session.appliedCols = undefined;
		session.appliedRows = undefined;
		onPtyDiedCallback?.(session.taskId);
	}).catch((err) => {
		log.error("PTY process .exited promise rejected", {
			taskId: shortId(session.taskId),
			error: String(err),
			stack: (err as Error)?.stack ?? "no stack",
		});
		session.proc = null;
		onPtyDiedCallback?.(session.taskId);
	});

	log.info("PTY process started", { taskId: shortId(session.taskId), pid: proc.pid });

	// Configure tmux (clipboard + bell pass-through) after session is ready.
	// Session env vars are now passed atomically via `-e KEY=VAL` flags on
	// new-session above. The set-environment loop below stays as a safety
	// net for the `-A` (attach to existing session) path, where `-e` is
	// ignored by tmux.
	if (session.configureTimer) clearTimeout(session.configureTimer);
	session.configureTimer = setTimeout(() => {
		session.configureTimer = null;
		(async () => {
			try {
				await configureTmux(tmuxSessionName, session.tmuxSocket);
				if (session.sessionType === "task") {
					void syncTmuxTaskTitleFromBoard(session);
					void hideTmuxWindowBar(session);
				}
				const sessionSocket = session.tmuxSocket;
				tmux.setEnvironment(tmuxSessionName, "DEV3_WORKTREE_ROOT", session.cwd, { socket: sessionSocket }).catch(() => {});
				const envKeys = Object.keys(session.env);
				for (const [key, value] of Object.entries(session.env)) {
					if (value === ENV_UNSET) {
						// `-r` marks the var as removed in the session env, hiding a
						// stale server-global value from new panes/windows.
						tmux.removeEnvironment(tmuxSessionName, key, { socket: sessionSocket }).catch(() => {});
					} else {
						tmux.setEnvironment(tmuxSessionName, key, value, { socket: sessionSocket }).catch(() => {});
					}
				}
				if (envKeys.length > 0) {
					log.info("tmux session env vars set (post-spawn safety net)", { tmuxSession: tmuxSessionName, keys: envKeys });
				}
				if (session.sessionType === "project") {
					await setupTiledLayout(session);
				}
			} catch (err) {
				log.error("configureTmux failed", {
					taskId: shortId(session.taskId),
					tmuxSession: tmuxSessionName,
					error: String(err),
					stack: (err as Error)?.stack ?? "no stack",
				});
			}
			// Minted once the session exists, so this never starts an empty server on the
			// socket. The INVARIANT that keeps a pin honest is elsewhere: every observation
			// reads the token in the same sighting as the pane, so ordering here is hygiene.
			const token = await initializeServerToken(session.tmuxSocket);
			log.debug("tmux session setup finished", { taskId: shortId(session.taskId), pinnable: token !== null });
		})();
	}, 200);
}

/** Attempts and pause used to mint the generation token; a fresh server may not answer yet. */
const SERVER_TOKEN_ATTEMPTS = 3;
const SERVER_TOKEN_RETRY_MS = 150;

/**
 * Give this tmux server its generation token, once. Failure is not fatal: a server without
 * a token cannot be pinned at all, so pane input refuses honestly instead of writing blind.
 */
async function initializeServerToken(socket: string): Promise<string | null> {
	for (let attempt = 1; attempt <= SERVER_TOKEN_ATTEMPTS; attempt += 1) {
		try {
			return await tmux.ensureServerToken({ socket, candidate: randomUUID() });
		} catch (err) {
			if (attempt === SERVER_TOKEN_ATTEMPTS) {
				log.warn("tmux server has no dev3 generation token; its panes cannot be pinned", {
					socket,
					error: String(err),
				});
				return null;
			}
			await new Promise((resolve) => setTimeout(resolve, SERVER_TOKEN_RETRY_MS));
		}
	}
	return null;
}

/** Reverse lookup: find the taskId that owns a given tmux session name. */
function findTaskIdByTmuxSession(tmuxSessionName: string): string | null {
	for (const session of sessions.values()) {
		if (session.tmuxSessionName === tmuxSessionName) return session.taskId;
	}
	return null;
}

const ptyServer = Bun.serve({
	hostname: PTY_SERVER_HOST,
	port: 0,
	fetch(req, server) {
		try {
			const url = new URL(req.url, "http://localhost");

			// The bind is already loopback; this holds the line if that ever changes.
			if (!isLoopbackAddress(server.requestIP(req)?.address)) return new Response("Forbidden", { status: 403 });

			// Handle pane-exited notifications from tmux hook
			if (url.pathname === "/pane-exited") {
				const sessionName = url.searchParams.get("session");
				const paneId = rawPaneIdParam(url.search);
				if (sessionName && paneId) {
					// tmux resolves the hook from the current window, so the session may be absent or
					// another task's: the pane id is routed on its own.
					const taskId = findTaskIdByTmuxSession(sessionName);
					log.info("Pane exited", { taskId: taskId ? shortId(taskId) : null, paneId, sessionName });
					onPaneExitedCallback?.(taskId, paneId);
				}
				return new Response("ok");
			}

			// A pane killed from inside tmux: the neighbour kept the freed room, so the window is re-cut.
			if (url.pathname === "/pane-killed") {
				const sessionName = url.searchParams.get("session");
				const taskId = sessionName ? findTaskIdByTmuxSession(sessionName) : null;
				if (taskId) onPaneKilledCallback?.(taskId);
				return new Response("ok");
			}

			if (url.pathname.startsWith(SHARED_MEDIA_ROUTE)) {
				// The desktop page is a different origin (views://); CORS lets its download fetch read the bytes.
				return serveSharedMedia(req, url.pathname, { "Access-Control-Allow-Origin": "*" }).catch((err) => {
					log.error("Shared media stream failed", { error: String(err) });
					return new Response("Internal error", { status: 500 });
				});
			}

			if (url.pathname.startsWith(FILE_LINK_ROUTE)) {
				// The desktop preview's audio/video: media only (never a page on this origin).
				return serveFileLink(req, url, { mediaOnly: true });
			}

			// A tunnel or local proxy makes any caller look like loopback, and a task id is
			// no secret (PR footers carry it): the terminal itself needs this launch's token.
			if (!hasPtyAccessToken(url)) {
				log.warn("PTY upgrade refused: missing or wrong access token", { path: url.pathname });
				return new Response("Unauthorized", { status: 401 });
			}

			log.debug("PTY server fetch", { session: url.searchParams.get("session")?.slice(0, 8) ?? "none" });
			if (server.upgrade(req, { data: { url } } as any)) return;
			return new Response("PTY WebSocket server", { status: 200 });
		} catch (err) {
			log.error("PTY server fetch handler error", {
				url: req.url.split("?")[0], // the query carries the access token
				error: String(err),
				stack: (err as Error)?.stack ?? "no stack",
			});
			return new Response("Internal error", { status: 500 });
		}
	},
	websocket: {
		open(ws) {
			try {
				const url = (ws.data as any)?.url as URL | undefined;
				const sessionId = url?.searchParams.get("session");

				log.debug("WS open handler called", {
					hasUrl: !!url,
					sessionId: sessionId?.slice(0, 8) ?? "none",
					totalSessions: sessions.size,
				});

				if (!sessionId) {
					log.warn("WS connection without session param");
					ws.close(PTY_WS_CLOSE.MISSING_SESSION, "Missing session parameter");
					return;
				}

				const external = externalSessions.get(sessionId);
				if (external) {
					(ws as any).sessionId = sessionId;
					(ws as any).externalSession = external;
					external.attach(ws as unknown as ExternalPtyViewer);
					return;
				}

				const session = sessions.get(sessionId);
				if (!session) {
					log.warn("WS connection to unknown session", {
						sessionId: sessionId.slice(0, 8),
						knownSessions: Array.from(sessions.keys()).map((k) => k.slice(0, 8)),
					});
					ws.close(PTY_WS_CLOSE.UNKNOWN_SESSION, "Unknown session");
					return;
				}

				log.info("WS connected", {
					taskId: shortId(sessionId),
					paneId: paneIdOfSessionKey(sessionId),
					hasExistingProc: !!session.proc,
					procPid: session.proc?.pid ?? null,
					cwd: session.cwd,
				});

				(ws as any).sessionId = sessionId;

				// Native attaches BEFORE joining the broadcast set: the replay tail must
				// end exactly where this client's live stream begins, or the screen it
				// rebuilds is missing (or double-printing) the frames in between.
				if (session.backend === "native") {
					attachNativeClient(session, ws, parseSinceParam(url?.searchParams.get(NATIVE_STREAM_SINCE_PARAM)));
				}

				// Add this client to the session's broadcast set
				session.clients.add(ws as any);

				const cols = 80;
				const rows = 24;

				// Existing tmux clients redraw on the viewer's first size report.
				// Replaying capture-pane here would race that redraw at a stale width.
				if (session.backend === "native") {
					// Never spawn from here: a native session's host is created by the
					// launch path and rediscovered by reattach. A missing one means the
					// shell is gone, which the ptyDied path already reports.
					if (!session.native && !session.nativeAttaching) {
						// For composite keys (non-first panes), use ensureNativePanePtySession.
						// For the bare task key (first pane), use the normal reattach path.
						const parsed = parsePaneSessionKey(sessionId);
						if (parsed) {
							// Non-first pane: bind by session id (already in sessions map from ensureNativePanePtySession).
							// If it's not bound yet, log a warning — the renderer opened the pane before the
							// backend had a chance to register it.
							log.warn("Non-first pane session missing native binding on WS open", {
								taskId: shortId(parsed.taskId),
								paneId: parsed.paneId,
							});
						} else {
							void reattachNativeTaskSession(sessionId, session.projectId, session.cwd).then((ok) => {
								if (!ok) log.warn("Native session is gone; nothing to reattach", { taskId: shortId(sessionId) });
							}).catch((err) => {
								log.error("Native session reattach failed", { taskId: shortId(sessionId), error: String(err) });
							});
						}
					}
				} else if (!session.proc) {
					log.info("No proc, spawning new PTY", { taskId: shortId(sessionId) });
					spawnPty(session, cols, rows);
				} else {
					log.info("Reconnecting to existing PTY, tmux will redraw on size report", {
						taskId: shortId(sessionId),
					});
				}
			} catch (err) {
				log.error("WS open handler CRASHED", {
					error: String(err),
					stack: (err as Error)?.stack ?? "no stack",
				});
			}
		},
		message(ws, message) {
			try {
				const sessionId = (ws as any).sessionId as string | undefined;
				if (!sessionId) return;
				const external = (ws as any).externalSession as ExternalPtySession | undefined;
				if (external) {
					const text = typeof message === "string" ? message : new TextDecoder().decode(message);
					const size = isResizeSequence(text) ? parseResizeSequence(text) : null;
					if (size) external.resize(ws as unknown as ExternalPtyViewer, size.cols, size.rows);
					else if (!isResizeSequence(text) && !isViewerSignal(text)) external.input(ws as unknown as ExternalPtyViewer, text);
					return;
				}
				const session = sessions.get(sessionId);
				if (!session) return;
				const shell = sessionShell(session);
				if (!shell) return;

				const data =
					typeof message === "string"
						? message
						: new TextDecoder().decode(message);

				if (session.backend === "native") {
					const control = decodeNativeStreamMessage(data);
					if (control) {
						if (control.header.t === "claim" || control.header.t === "release") {
							handleNativeOwnership(session, ws, control.header.t);
						}
						return;
					}
					// Native sizing follows the writer lease, not presence.
					if (isViewerSignal(data)) return;
					// Every viewer reports its own viewport; only the writer's reaches the
					// PTY (see applyClientSizes), so an observer's zoom stays client-local.
					if (isResizeSequence(data)) {
						const size = parseResizeSequence(data);
						if (size) {
							(ws as any).ptyCols = size.cols;
							(ws as any).ptyRows = size.rows;
							applyClientSizes(session);
						}
						return;
					}
					// Both leases must agree: ours picks the viewer, the host's decides
					// whether this app process may type at all. Say so explicitly —
					// silently swallowed keystrokes read as a hung shell.
					if (effectiveNativeRole(session, ws) !== "writer") {
						sendToClient(ws, roleMessage("observer", true));
						return;
					}
					shell.write(data);
					noteHumanTerminalInput(session, ws, data);
					return;
				}

				if (isViewerSignal(data)) {
					const signal = parseViewerSignal(data);
					if (signal) {
						noteViewerSignal(ws, signal);
						applyClientSizes(session, false);
					}
					return;
				}

				// Record this client's viewport; the shared PTY follows whichever
				// viewer was active last (applyClientSizes). Only a socket's first
				// report needs a repaint — a follower re-reporting its own viewport
				// renders at the shared grid and needs no redraw.
				if (isResizeSequence(data)) {
					const size = parseResizeSequence(data);
					if (size && (size.cols !== (ws as any).ptyCols || size.rows !== (ws as any).ptyRows)) {
						const firstReport = (ws as any).ptyCols === undefined;
						(ws as any).ptyCols = size.cols;
						(ws as any).ptyRows = size.rows;
						applyClientSizes(session, firstReport);
					}
					return;
				}

				// Keystrokes from a viewer are the only human input that reaches a pane;
				// our own `dev3 message` text goes in through tmux/the native writer.
				shell.write(data);
				noteHumanTerminalInput(session, ws, data);
			} catch (err) {
				log.error("WS message handler error", {
					error: String(err),
					stack: (err as Error)?.stack ?? "no stack",
				});
			}
		},
		close(ws) {
			try {
				ptyOutputRecorder.forget(ws);
				const sessionId = (ws as any).sessionId as string | undefined;
				if (!sessionId) return;
				const external = (ws as any).externalSession as ExternalPtySession | undefined;
				if (external) {
					external.detach(ws as unknown as ExternalPtyViewer);
					return;
				}

				log.info("WS disconnected", {
					taskId: shortId(sessionId),
					paneId: paneIdOfSessionKey(sessionId),
				});

				const session = sessions.get(sessionId);
				if (session) {
					// Remove this client — don't kill the PTY. For native that also means
					// the host, shell, and every sibling viewer keep running; a browser tab
					// closing only releases its own lease.
					const promoted = session.nativeLease?.detach(ws as any) ?? null;
					session.clients.delete(ws as any);
					// EFFECTIVE role, never a raw `writer`: another app process may hold the host
					// lease, and telling this viewer it can type means it discovers otherwise
					// only when its first keystroke is refused.
					if (promoted?.writer) {
						sendToClient(
							promoted.writer,
							roleMessage(effectiveNativeRole(session, promoted.writer), false, nativePtyGeometry(session)),
						);
					}
					// A viewer left: if it was the sizer, the next most recently
					// active viewer takes the size over. Nobody new needs a first paint.
					applyClientSizes(session, false);
				}
			} catch (err) {
				log.error("WS close handler error", {
					error: String(err),
					stack: (err as Error)?.stack ?? "no stack",
				});
			}
		},
	},
});

ptyWsPort = ptyServer.port ?? 0;
log.info(`PTY WebSocket server running on ws://${PTY_SERVER_HOST}:${ptyWsPort}`);
