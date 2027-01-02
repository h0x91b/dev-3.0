import { useCallback, useEffect, useRef, useState } from "react";
import { openTmuxWindow } from "./terminal-window-nav";
import { runPaneAction } from "./pane-state-bus";
import { Terminal, FitAddon } from "ghostty-web";
import { useT } from "./i18n";
import { toast } from "./toast";
import { api, isElectrobun } from "./rpc";
import { getTerminalKeyOverride } from "./terminal-key-overrides";
import { getOptionCharacter } from "./option-key-characters";
import { createSelectionQuoteGesture, SELECTION_QUOTE_WINDOW_MS, selectionQuoteLines } from "../shared/selection-quote";
import { pasteIntoTerminal, terminalBracketsPaste } from "./terminal-paste";
import { inputTypesText, keyTypesText } from "./terminal-history-input";
import { writeHoldingViewport } from "./terminal-scroll-hold";
import { debugLog } from "./debug-log";
import SharedSizeNotice from "./components/SharedSizeNotice";
import {
	encodeResizeSequence,
	encodeViewerSignal,
	isSizingNotice,
	parseSizingNotice,
	type SizingNotice,
	type ViewerSignal,
} from "../shared/resize-protocol";
import {
	claimMessage,
	decodeNativeStreamMessage,
	ptyUrlWithSince,
	type NativeStreamHeader,
	type NativeStreamRole,
	type NativeViewerStatus,
} from "../shared/native-terminal-stream";
import { redactPtyUrl } from "../shared/pty-url";
// TEMP DIAGNOSTIC: remove these imports after the terminal copy bug is fixed.
import type { TerminalCopyDiagnostics } from "./terminal-copy-diagnostics";
import { installTerminalCopyDiagnostics } from "./terminal-copy-diagnostics";
import { getEffectiveZoom, ZOOM_CHANGED_EVENT } from "./zoom";
import {
	effectiveTerminalFontSize,
	terminalFontScale,
	terminalFontStack,
	TERMINAL_FONT_CHANGED_EVENT,
} from "./terminal-font";
import {
	getTerminalBidiEnabled,
	TERMINAL_BIDI_CHANGED_EVENT,
} from "./terminal-bidi/flag";
import { installBidiRender, uninstallBidiRender } from "./terminal-bidi/proxy";
import { installCursorVisibilityGate, type CursorVisibilityGate } from "./terminal-cursor-focus";
import { installHistoryFrameSkip, type HistoryFrameSkip } from "./terminal-history-frame-skip";
import { installRenderGuard, type RenderGuard } from "./terminal-render-guard";
import { session } from "./terminal-session-stats";
import { createTerminalLatencyProbe, registerLatencyProbe } from "./terminal-latency";
import { createBreadcrumbTrail } from "./terminal-breadcrumbs";
import { installCellLineBox, type CellLineBox } from "./terminal-cell-metrics";
import { installGlyphCellFit, type GlyphCellFit } from "./terminal-glyph-cell-fit";
import { installGlyphAtlas, type GlyphAtlasHandle } from "./terminal-glyph-atlas";
import { installNativeTerminalText, prepareTerminalFontRasterizer } from "./terminal-font-rasterizer";
import { getScrollThreshold } from "./scroll-speed";
import { createWheelPacer, WHEEL_DRAIN_INTERVAL_MS } from "./wheel-pacer";
import type { TaskPaneAction } from "../shared/task-panes";
import type { SplitDirection } from "../shared/split-tree";
import { matchesShortcut } from "./keymap";
import { closeFocusedPane } from "./close-pane-shortcut";
import { uploadDroppedFile } from "./utils/uploadDroppedFile";
import type { PathShell } from "../shared/terminal-paths";
import { terminalPaths, uploadOrHostPath } from "./utils/droppedFiles";
import { writeClipboardText } from "./utils/clipboard-write";
import { isLargeTextPaste, uploadPastedText } from "./utils/uploadPastedText";
import { imageFilesFromClipboard } from "./utils/clipboardImageFiles";
import { readHostClipboardImage, shouldReadHostClipboardImage } from "./utils/hostClipboardImage";
import { createAnsiThemeFilter } from "./utils/ansi-theme-adapt";
import { submitPastedText } from "./terminal-submit";
import { spaceDroppedPaths } from "./terminal-drop-spacing";
import { createOsc8Tracker } from "./terminal-osc8-links";
import { cellFromMouseEvent } from "./terminal-cell-hit";
import { installFilePathUnderlines, type FilePathUnderlinesHandle } from "./terminal-link-underlines";
import { installTerminalLinks, type TerminalLinksHandle } from "./terminal-links/host";
import { installTouchLinkTap, type TouchLink } from "./terminal-touch-links";
import TerminalLinkSheet from "./components/TerminalLinkSheet";
import { isRemote } from "./utils/platform";
import { paneHighlightRect, type PaneRectPct } from "./utils/paneHighlight";
import TerminalSearchBar, { type TerminalSearchBarHandle } from "./components/TerminalSearchBar";
import { isFinalPtyCloseCode, PTY_WS_CLOSE } from "../shared/pty-ws-close-codes";
import { terminalThemeFor } from "./terminal-themes";
import { installTerminalRefHover, type TerminalRefHover } from "./terminal-ref-hover";
import { TaskRefFloatingPreview } from "./components/TaskRefPreviewCard";
import { reloadPage } from "./tab-close-guard";
import { isCompletionHandOffTarget } from "./completion-offers";

/** How long past the claim window a Shift drag may still produce its copy before "nothing was copied" shows. */
const QUOTE_NOTHING_COPIED_GRACE_MS = 2_500;

/**
 * What ghostty is told: the user's size, narrowed to the reference font's cell if
 * this family is wider, then scaled by app zoom.
 *
 * A trimmed font keeps its exact fractional size. Rounding it hands the trim
 * straight back — ghostty's cell is `ceil(measureText("M").width)`, so `round`
 * erased the clamp entirely at sizes like 15 and 20 and the terminal came out one
 * pixel per column wider than the reference after all. An untrimmed font (scale 1,
 * nine of the fifteen) still rounds exactly as it always did.
 */
function scaledTerminalFontSize(zoom: number = getEffectiveZoom()): number {
	const exact = effectiveTerminalFontSize() * zoom;
	return terminalFontScale() < 1 ? exact : Math.round(exact);
}
/**
 * A terminal teardown longer than this blocked the renderer for that long: every
 * dispose on the path is synchronous. One frame at 60 Hz is 16 ms, so 50 ms is
 * already three dropped frames — worth a line, while staying quiet in normal use.
 */
const TERMINAL_DISPOSE_BUDGET_MS = 50;
/** Rebuilds allowed per mounted pane before we stop and ask for a window reload. */
const MAX_RENDERER_RECOVERIES = 3;
/** A pane healthy for this long earns its rebuild budget back. */
const RECOVERY_BUDGET_RESET_MS = 60_000;

/**
 * How long the sync gate waits for the first repaint before lifting itself.
 * A session that emits nothing after attach (idle shell, refused socket) must
 * not stay blurred forever, so the gate is a hint with a deadline — not a lock.
 */
export const TERMINAL_SYNC_GATE_TIMEOUT_MS = 2_500;

// ghostty-web 0.4.0 FitAddon reserves 15px on width for a native scrollbar
// that never appears — ghostty draws its scrollbar overlaid on the canvas.
// The reservation eats ~2 columns of usable terminal width. This drop-in
// replacement mirrors the upstream logic minus that subtraction.
function proposeDimensionsWithoutScrollbarReserve(
	this: FitAddon,
): { cols: number; rows: number } | undefined {
	const self = this as unknown as {
		_terminal?: {
			element?: HTMLElement;
			renderer?: { getMetrics: () => { width: number; height: number } | null };
		};
	};
	const terminal = self._terminal;
	const renderer = terminal?.renderer;
	const element = terminal?.element;
	if (!terminal || !renderer || !element || typeof renderer.getMetrics !== "function") return undefined;
	const metrics = renderer.getMetrics();
	if (!metrics || metrics.width === 0 || metrics.height === 0) return undefined;
	const cw = element.clientWidth;
	const ch = element.clientHeight;
	if (cw === 0 || ch === 0) return undefined;
	const styles = window.getComputedStyle(element);
	const padTop = parseInt(styles.getPropertyValue("padding-top"), 10) || 0;
	const padBot = parseInt(styles.getPropertyValue("padding-bottom"), 10) || 0;
	const padLeft = parseInt(styles.getPropertyValue("padding-left"), 10) || 0;
	const padRight = parseInt(styles.getPropertyValue("padding-right"), 10) || 0;
	const availW = cw - padLeft - padRight;
	const availH = ch - padTop - padBot;
	const cols = Math.max(2, Math.floor(availW / metrics.width));
	const rows = Math.max(1, Math.floor(availH / metrics.height));
	return { cols, rows };
}

/** Explicit Hard Reset nudges the shell; ordinary redraws must not change geometry. */
export function buildResizeDance(cols: number, rows: number): [string, string] {
	const nudgeRows = rows + 1;
	return [
		encodeResizeSequence(cols, nudgeRows),
		encodeResizeSequence(cols, rows),
	];
}

/**
 * iTerm2-style Alt/Option-click cursor move. Given the current readline cursor
 * cell and the clicked cell (both 1-indexed, viewport-relative), return the
 * plain CSI arrow sequence that walks the cursor horizontally to the target.
 *
 * v1 is horizontal-only and confined to the cursor's own row:
 * - A cross-row click returns "" (no-op). In a shell, Up/Down map to command
 *   history, not cursor motion, and a different row usually means a different
 *   tmux pane, scrollback, or a wrapped/multi-line buffer we cannot resolve
 *   unambiguously — so we deliberately do nothing.
 * - A zero horizontal delta returns "".
 *
 * Otherwise it emits |Δcol| of \x1b[C (right) or \x1b[D (left). Plain arrows
 * (no modifier) are emitted on purpose: Alt+Arrow is the shell's word motion and
 * Alt+Shift+Arrow is tmux's prefix-free `select-pane` binding.
 *
 * Exported for unit testing — keeps the delta→sequence mapping pinned.
 */
export function buildCursorMoveSequence(
	fromCol: number,
	fromRow: number,
	toCol: number,
	toRow: number,
): string {
	if (fromRow !== toRow) return "";
	const dCol = toCol - fromCol;
	if (dCol === 0) return "";
	return (dCol > 0 ? "\x1b[C" : "\x1b[D").repeat(Math.abs(dCol));
}

// Normalize pasted line endings to lone CR, matching xterm.js. A real Enter is
// CR (\r), so a paste carrying CRLF (Windows) or LF (Unix) must collapse to CR;
// otherwise the stray bytes read as extra line breaks (or, on the raw paste
// path, as a submit after the first line). Exported for unit testing.
export function normalizePastedText(text: string): string {
	return text.replace(/\r\n|\r|\n/g, "\r");
}

// ghostty-web 0.4.0 never invalidates the selection when the terminal content
// changes. A selection goes stale whenever the app OWNS THE SCREEN and repaints
// cells in place instead of scrolling the buffer — the highlight is anchored to
// a viewport row whose text is rewritten under it, leaving a stale overlay over
// the wrong characters. Two cases:
//   • Alternate screen (vim, htop, less): no scrollback, repaint in place.
//   • Primary screen WITH mouse tracking (Claude Code and other inline TUIs):
//     they render on the primary buffer (isAlternateScreen()===false) with SGR
//     mouse mode on, and repaint the same rows on every keystroke/scroll while
//     viewportY stays put. Confirmed via runtime logs: alt:false, mouseTracking:
//     true, viewportY:0, selStartY frozen across repaints (decision 077 update).
// Clear the selection on a write in either case. A plain primary-screen
// scrollback selection (no mouse tracking) is left untouched — it is anchored to
// an absolute buffer row and correctly scrolls away with its text.
export function clearStaleSelectionOnWrite(term: {
	isAlternateScreen?: () => boolean;
	hasMouseTracking?: () => boolean;
	hasSelection?: () => boolean;
	clearSelection?: () => void;
}): void {
	try {
		const appOwnsScreen =
			(term.isAlternateScreen?.() ?? false) ||
			(term.hasMouseTracking?.() ?? false);
		if (appOwnsScreen && term.hasSelection?.()) {
			term.clearSelection?.();
		}
	} catch {
		// Selection bridge is best effort; ghostty may be disposed.
	}
}

export interface TerminalHandle {
	readonly pathShell: PathShell;
	sendInput: (data: string) => void;
	/** Paste text as one bracketed paste (DEC 2004) when the app asked for it — see pasteIntoTerminal(). */
	paste: (data: string) => void;
	/** Paste text and submit once, settling unbracketed paste bursts first. */
	submit: (data: string) => void;
	focus: () => void;
	blur: () => void;
	/** Native backend only: take the writer lease from whoever holds it. No-op on tmux. */
	claimWriter: () => void;
	/** Return to the live tail: leave tmux copy-mode, or scroll ghostty's own buffer to the bottom. */
	scrollToBottom: () => void;
	/** Upload files and type their paths, as a drop on the canvas does. */
	dropFiles: (files: File[]) => void;
}

/** Set once the user has seen the one-time "select text to copy" hint toast. */
const TERMINAL_COPY_HINT_SEEN_KEY = "dev3-terminal-copy-hint-seen";

interface TerminalViewProps {
	taskOwnsOsc52Clipboard?: boolean;
	ptyUrl: string;
	taskId: string;
	projectId: string;
	onReady?: (handle: TerminalHandle) => void;
	/**
	 * Native backend only: this viewer's write role, and whether the server just
	 * refused something it typed. Never fires for a tmux session.
	 */
	onNativeStatus?: (status: NativeViewerStatus) => void;
	/** The task runs on the native backend (known before the first stream frame). */
	native?: boolean;
	/**
	 * The app refused this socket outright (missing/unknown session). Supplying it
	 * hands recovery to the owner, which renders one shared exited state; without
	 * it the terminal keeps printing the refusal into the canvas, which is what
	 * every tmux session still does.
	 */
	onSessionLost?: (reason: string) => void;
	/**
	 * The app forgot a session this view was streaming (a server restart). Re-register
	 * it with the app and resolve true to reconnect once; false falls through to the
	 * refusal handling above.
	 */
	onSessionUnknown?: () => Promise<boolean>;
	/**
	 * Touch compose mode (mobile/tablet in browser mode): the terminal must NOT
	 * summon the on-screen keyboard — taps neither focus the hidden textarea nor
	 * forward touch→mouse to the canvas. Text entry goes through TerminalComposer;
	 * the ⌨ raw toggle on ExtraKeyBar flips this off for direct typing.
	 */
	touchComposeMode?: boolean;
	/**
	 * Fires when the pane enters or leaves scrolled-into-history (tmux copy-mode
	 * after a wheel-up / drag, or ghostty `viewportY > 0`). Hosts render the
	 * touch scroll-to-latest button from it, and pass it ONLY on touch input:
	 * its presence is what arms the copy-mode poll, so a pointer host (where a
	 * click already leaves copy-mode) costs no tmux calls at all.
	 */
	onScrolledIntoHistory?: (scrolledUp: boolean) => void;
	/**
	 * Native backend only: move focus to the neighbouring pane. Native focus is
	 * client-local, so the host moves it; without this the server's tmux pane moves.
	 */
	onFocusDirection?: (direction: SplitDirection) => void;
	/** What the fit works with, on change only: the cell width, and whether the grid is another viewer's. */
	onFitMetrics?: (metrics: TerminalFitMetrics) => void;
	/** The most columns this viewer asks for, whatever its box would hold. */
	maxColumns?: number;
}

export interface TerminalFitMetrics {
	cellWidth: number;
	foreignGrid: boolean;
}

/** tmux's default prefix, ⌃B — the dev3 server never changes it (tmux/config.ts). */
const TMUX_PREFIX = "\x02";

const PANE_FOCUS_SHORTCUTS: [string, SplitDirection][] = [
	["pane-focus-left", "left"],
	["pane-focus-right", "right"],
	["pane-focus-up", "up"],
	["pane-focus-down", "down"],
];

/** How often to ask tmux whether the pane is still in copy-mode while we believe it is. */
const COPY_MODE_POLL_MS = 1500;

const REFIT_DEBOUNCE_MS = 100;
let refitDebounceMs = REFIT_DEBOUNCE_MS;

/** The first socket waits for the first debounced refit; renderer tests skip the wait. */
export function _setRefitDebounceForTests(ms: number = REFIT_DEBOUNCE_MS): void {
	refitDebounceMs = ms;
}

/**
 * How long after its press a plain click waits before it leaves tmux history. tmux turns a second
 * press inside 300 ms (KEYC_CLICK_TIMEOUT) into a double-click; the rest is slack for the wire.
 */
const TMUX_MULTI_CLICK_MS = 350;

/**
 * ghostty-web's `scrollback` is a byte cap (default 10 KB ≈ 600 rows); tmux keeps its own
 * history, a native pane has only this one. 50 MB ≈ 33k rows at 120 cols, allocated as output arrives.
 */
const NATIVE_SCROLLBACK_BYTES = 50_000_000;

function TerminalView({ taskOwnsOsc52Clipboard = false, ptyUrl, taskId, projectId, onReady, onNativeStatus, native, onSessionLost, onSessionUnknown, touchComposeMode, onScrolledIntoHistory, onFocusDirection, onFitMetrics, maxColumns }: TerminalViewProps) {
	const t = useT();
	// Rebuild budget for a dead ghostty renderer (see recoverFromRendererCrash).
	const [terminalGeneration, setTerminalGeneration] = useState(0);
	const recoveryAttemptsRef = useRef(0);
	const lastRecoveryAtRef = useRef(0);
	const recoverFromRendererCrashRef = useRef<((reason: string, error: string) => void) | null>(null);
	// Mirror t in a ref so the long-lived terminal-setup effect's closures
	// (e.g. the select-to-copy hint) always read the latest translator.
	const tRef = useRef(t);
	tRef.current = t;
	const containerRef = useRef<HTMLDivElement>(null);
	const wrapperRef = useRef<HTMLDivElement>(null);
	const searchBarRef = useRef<TerminalSearchBarHandle | null>(null);
	const [searchOpen, setSearchOpen] = useState(false);
	// Native backend: the bar searches ghostty's own buffer (no tmux copy-mode).
	const [searchTerm, setSearchTerm] = useState<Terminal | null>(null);
	// True while the native search bar's highlight is the terminal's selection.
	const searchOwnsSelectionRef = useRef(false);
	// The link a touch user tapped — rendered as the Open / Copy sheet.
	const [touchLink, setTouchLink] = useState<TouchLink | null>(null);
	const [refHover, setRefHover] = useState<TerminalRefHover | null>(null);
	// The pane the search resolved to, and its %-rect over the terminal canvas —
	// drawn as a frame so a multi-pane layout shows WHICH pane is being searched.
	const [searchPaneId, setSearchPaneId] = useState<string | null>(null);
	const [searchPaneRect, setSearchPaneRect] = useState<PaneRectPct | null>(null);
	const termRef = useRef<Terminal | null>(null);
	const fitAddonRef = useRef<FitAddon | null>(null);
	const wsRef = useRef<WebSocket | null>(null);
	// Mirrored in a ref so the long-lived setup effect's touch/blur closures see
	// mode flips without re-creating the terminal.
	const touchComposeModeRef = useRef(touchComposeMode ?? false);
	touchComposeModeRef.current = touchComposeMode ?? false;
	const copyDiagnosticsRef = useRef<TerminalCopyDiagnostics | null>(null);
	/** Hides the cursor while input would not reach this terminal. */
	const cursorGateRef = useRef<CursorVisibilityGate | null>(null);
	const renderGuardRef = useRef<RenderGuard | null>(null);
	/** Skips idle frames while the view is scrolled into history. */
	const historyFrameSkipRef = useRef<HistoryFrameSkip | null>(null);
	/** Gives the cell the height the font was designed to be set at. */
	const cellLineBoxRef = useRef<CellLineBox | null>(null);
	/** Keeps block, box-drawing and powerline glyphs on the cell background's box. */
	const glyphFitRef = useRef<GlyphCellFit | null>(null);
	const glyphAtlasRef = useRef<GlyphAtlasHandle | null>(null);
	const nativeTextRef = useRef<{ dispose(): void } | null>(null);
	// Native backend only. The watermark is what a reconnect resumes from, so it
	// must survive the socket — a tmux session never sets either of these.
	const pathShellRef = useRef<PathShell>(native ? "unknown" : "posix");
	const nativeSeqRef = useRef<number | null>(null);
	const nativeRoleRef = useRef<NativeStreamRole | null>(null);
	/** The socket delivered bare (unframed) output, which only a tmux session sends. */
	const tmuxStreamRef = useRef(false);
	/** The PTY's size, which an observer renders at instead of its container's. */
	const ptyGeometryRef = useRef<{ cols: number; rows: number } | null>(null);
	/** tmux: the shared PTY's size and whether this viewer is the one it follows. */
	const sharedSizeRef = useRef<SizingNotice | null>(null);
	/** tmux: the shared terminal is sized for another viewer right now (drives the notice). */
	const [sizedElsewhere, setSizedElsewhere] = useState(false);
	const sendViewerSignal = useCallback((signal: ViewerSignal) => {
		const ws = wsRef.current;
		if (ws?.readyState === WebSocket.OPEN) ws.send(encodeViewerSignal(signal));
	}, []);
	/** A user gesture here takes the shared size back — only sent while another viewer has it. */
	const noteViewerActivity = useCallback(() => {
		if (sharedSizeRef.current?.sizing === false) sendViewerSignal("active");
	}, [sendViewerSignal]);
	/** Set by the terminal-setup effect; re-runs the fit after geometry or role changes. */
	const refitRef = useRef<(() => void) | null>(null);
	/** Re-fit on a settled layout — see the assignment for why two frames are needed. */
	const refitAfterLayoutRef = useRef<(() => void) | null>(null);
	const onNativeStatusRef = useRef(onNativeStatus);
	const onFitMetricsRef = useRef(onFitMetrics);
	onFitMetricsRef.current = onFitMetrics;
	const maxColumnsRef = useRef(maxColumns);
	maxColumnsRef.current = maxColumns;
	// A follower's box does not change with the cap, so its reported size would go stale.
	useEffect(() => refitRef.current?.(), [maxColumns]);
	const onFocusDirectionRef = useRef(onFocusDirection);
	onFocusDirectionRef.current = onFocusDirection;
	onNativeStatusRef.current = onNativeStatus;
	const onSessionLostRef = useRef(onSessionLost);
	onSessionLostRef.current = onSessionLost;
	const onSessionUnknownRef = useRef(onSessionUnknown);
	onSessionUnknownRef.current = onSessionUnknown;
	// Mouse-copy keeps tmux copy mode alive so the scrollback viewport does not
	// jump to live output. Remember when that mode may be active so the next
	// plain click can return to live input without requiring Escape.
	const tmuxCopyModeMayBeActiveRef = useRef(false);
	const tmuxHistoryKeyboardRef = useRef(false);
	// Scrolled-into-history signal for the host (touch scroll-to-latest button).
	// tmux cannot tell us when a swipe reaching the bottom ended copy-mode, so
	// while the flag is up we poll pane_in_mode and drop it when tmux did.
	const onScrolledIntoHistoryRef = useRef(onScrolledIntoHistory);
	onScrolledIntoHistoryRef.current = onScrolledIntoHistory;
	const scrolledIntoHistoryRef = useRef(false);
	const copyModePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
	const stopCopyModePoll = useCallback(() => {
		if (copyModePollRef.current) clearInterval(copyModePollRef.current);
		copyModePollRef.current = null;
	}, []);
	const setScrolledIntoHistory = useCallback((scrolledUp: boolean) => {
		if (!scrolledUp) stopCopyModePoll();
		if (scrolledIntoHistoryRef.current === scrolledUp) return;
		scrolledIntoHistoryRef.current = scrolledUp;
		onScrolledIntoHistoryRef.current?.(scrolledUp);
	}, [stopCopyModePoll]);
	const markTmuxCopyModeMayBeActive = useCallback(() => {
		tmuxCopyModeMayBeActiveRef.current = true;
		tmuxHistoryKeyboardRef.current = false;
		// No host listening (pointer input) → no signal and no poll. The flag above
		// still matters: it is what the desktop click-to-leave-copy-mode path reads.
		if (!onScrolledIntoHistoryRef.current) return;
		setScrolledIntoHistory(true);
		if (copyModePollRef.current) return;
		copyModePollRef.current = setInterval(() => {
			api.request.tmuxPanesInMode({ taskId }).then(({ inMode }) => {
				if (inMode || !tmuxCopyModeMayBeActiveRef.current) return;
				tmuxCopyModeMayBeActiveRef.current = false;
				setScrolledIntoHistory(false);
			}).catch(() => {
				// Best effort — a missing session just leaves the button until the next tick.
			});
		}, COPY_MODE_POLL_MS);
	}, [setScrolledIntoHistory, taskId]);
	useEffect(() => stopCopyModePoll, [stopCopyModePoll]);
	// A cancel already on the wire. Held so a second send inside that round trip
	// awaits the SAME request instead of reading the already-cleared flag and
	// taking the synchronous path — its keys would still land in copy-mode.
	const copyModeExitRef = useRef<Promise<void> | null>(null);
	/** True while a scroll-up is unresolved: either the flag is up or a cancel is in flight. */
	const copyModePending = useCallback(
		() => tmuxCopyModeMayBeActiveRef.current || copyModeExitRef.current !== null,
		[],
	);
	/**
	 * Leave tmux copy-mode if a scroll may have entered it; resolves once tmux has been told.
	 * `typedKey`: tmux keeps copy-mode-vi panes in history, where that key is a command.
	 */
	const exitCopyModeIfNeeded = useCallback((typedKey = false): Promise<void> => {
		if (copyModeExitRef.current) return copyModeExitRef.current;
		if (!tmuxCopyModeMayBeActiveRef.current) return Promise.resolve();
		tmuxCopyModeMayBeActiveRef.current = false;
		tmuxHistoryKeyboardRef.current = false;
		setScrolledIntoHistory(false);
		const pending = api.request.exitCopyModeAllPanes(typedKey ? { taskId, typedKey } : { taskId })
			.then(({ panesKept }) => {
				if (!panesKept) return;
				markTmuxCopyModeMayBeActive();
				tmuxHistoryKeyboardRef.current = true;
			})
			// Best effort — the pane may already have returned to live input.
			.catch(() => undefined)
			.finally(() => { copyModeExitRef.current = null; });
		copyModeExitRef.current = pending;
		return pending;
	}, [markTmuxCopyModeMayBeActive, setScrolledIntoHistory, taskId]);
	/**
	 * Route one input against tmux copy-mode: typed text leaves history first, while cancel,
	 * navigation and search input — and text after such a command — stays with tmux.
	 */
	const prepareInputForHistory = useCallback((typesText: boolean) => {
		if (!copyModePending()) return;
		if (!typesText) tmuxHistoryKeyboardRef.current = true;
		// A history command may open a tmux search prompt that owns subsequent text.
		else if (!tmuxHistoryKeyboardRef.current) void exitCopyModeIfNeeded(true);
	}, [copyModePending, exitCopyModeIfNeeded]);
	/** Input on a native pane returns to live output, like any terminal; tmux leaves history itself. */
	const followLiveOutput = useCallback(() => {
		if (tmuxStreamRef.current) return;
		try { termRef.current?.scrollToBottom(); } catch { /* disposed */ }
	}, []);
	const sendUserInput = useCallback((data: string) => {
		const send = () => {
			if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(data);
		};
		followLiveOutput();
		prepareInputForHistory(inputTypesText(data));
		if (copyModeExitRef.current) void copyModeExitRef.current.then(send);
		else send();
	}, [followLiveOutput, prepareInputForHistory]);
	/** A dropped path or attachment always leaves history first, like a paste. */
	const sendPlacedInput = useCallback((data: string) => {
		const send = () => {
			if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(data);
		};
		followLiveOutput();
		if (copyModePending()) void exitCopyModeIfNeeded().then(send);
		else send();
	}, [copyModePending, exitCopyModeIfNeeded, followLiveOutput]);
	const mouseGestureDraggedRef = useRef(false);
	// Shift held when a selection starts: its copy is also quoted into the agent prompt.
	const selectionQuoteRef = useRef(createSelectionQuoteGesture());
	// A native Shift drag selects in ghostty even when the app tracks the mouse; app repaints must not clear it mid-drag.
	const shiftSelectBypassRef = useRef(false);
	const quoteSelection = useCallback((text: string) => {
		const unavailable = () => toast.info(tRef.current("terminal.quoteUnavailable"), { taskId });
		if (tmuxStreamRef.current) {
			const run = () => {
				api.request.quoteTerminalSelection({ taskId, text })
					.then((result) => {
						if (result.delivered || result.reason === "empty") return;
						if (result.reason === "partial") toast.info(tRef.current("terminal.quotePartial"), { taskId });
						else if (result.reason === "not-an-agent") toast.info(tRef.current("terminal.quoteNoAgent"), { taskId });
						else unavailable();
					})
					.catch(unavailable);
			};
			if (copyModePending()) void exitCopyModeIfNeeded().then(run);
			else run();
			return;
		}
		// A native view IS one pane. Without bracketed paste every newline would run as a command.
		const term = termRef.current;
		const lines = selectionQuoteLines(text);
		if (!term || lines.length === 0) return;
		try {
			if (!term.hasBracketedPaste()) {
				unavailable();
				return;
			}
			followLiveOutput();
			for (const line of lines) term.paste(line);
			term.focus();
		} catch { /* disposed */ }
	}, [copyModePending, exitCopyModeIfNeeded, followLiveOutput, taskId]);
	// A double- or triple-click selects in tmux history, so none of its clicks may leave it.
	const lastPressAtRef = useRef(Number.NEGATIVE_INFINITY);
	const pressContinuesMultiClickRef = useRef(false);
	const clickExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const cancelClickExit = useCallback(() => {
		if (clickExitTimerRef.current) clearTimeout(clickExitTimerRef.current);
		clickExitTimerRef.current = null;
	}, []);
	useEffect(() => cancelClickExit, [cancelClickExit]);
	const [resolvedTheme, setResolvedTheme] = useState<"dark" | "light">(
		() => (document.documentElement.dataset.theme as "dark" | "light") || "dark",
	);
	// Beige palette + tone: changes the terminal background while resolvedTheme stays "light".
	const [paletteKey, setPaletteKey] = useState("");
	const resolvedThemeRef = useRef(resolvedTheme);
	resolvedThemeRef.current = resolvedTheme;
	// Window focus is tracked separately from DOM focus: activeElement stays put
	// when the app goes to the background, so only this tells the two apart.
	const windowFocusedRef = useRef(document.hasFocus());

	// ── Sync gate (remote mode only) ──────────────────────────────────────────
	// Over a tunnel the redraw that fills this canvas arrives hundreds of ms after
	// the attach, so whatever the canvas held until then reads as live output —
	// either the screen this same viewer had before a resume, or nothing at all.
	// Blur it and say "syncing" until the first batch lands. Desktop never arms it:
	// locally the redraw is one frame away and a flash of overlay is the worse bug.
	const [syncing, setSyncing] = useState(() => isRemote());
	const syncingRef = useRef(syncing);
	const syncGateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	function clearSyncGateTimer() {
		if (syncGateTimerRef.current === null) return;
		clearTimeout(syncGateTimerRef.current);
		syncGateTimerRef.current = null;
	}

	/** Raise the gate for a socket that is about to (re)fill the canvas. */
	function armSyncGate() {
		if (!isRemote()) return;
		clearSyncGateTimer();
		syncGateTimerRef.current = setTimeout(releaseSyncGate, TERMINAL_SYNC_GATE_TIMEOUT_MS);
		if (syncingRef.current) return;
		syncingRef.current = true;
		setSyncing(true);
	}

	/** The canvas now shows this session's own output — or the wait timed out. */
	function releaseSyncGate() {
		clearSyncGateTimer();
		if (!syncingRef.current) return;
		syncingRef.current = false;
		setSyncing(false);
	}

	/**
	 * Would a keystroke right now reach this terminal? Touch compose mode is
	 * exempt — there the composer owns the keyboard by design and the terminal
	 * never holds focus, so gating on focus would hide the cursor forever.
	 */
	function inputReachesTerminal() {
		if (touchComposeModeRef.current) return true;
		if (!windowFocusedRef.current) return false;
		const container = containerRef.current;
		const active = document.activeElement;
		if (!container || !active) return false;
		return active === container || container.contains(active);
	}

	/**
	 * Narrow renderer→backend diagnostic (decision 199). Same-bridge limitation
	 * applies: if the RPC bridge is dead these lines never arrive, so the console
	 * mirror at each call site is what a post-mortem actually reads. The sink is what
	 * survives a RESTART, which the console does not.
	 */
	function logDiagnostic(
		tag: string,
		level: "debug" | "info" | "warn" | "error",
		message: string,
		extra?: Record<string, string | number | boolean | null>,
	) {
		// The whole invocation is guarded, not just the promise: cleanup calls this
		// FIRST, so a synchronous throw here would abort every disposer after it and
		// leak the terminal, its sockets and its listeners. Diagnostics must never be
		// able to break the thing they describe.
		try {
			const request = api.request.logRendererDiagnostic({
				level,
				tag,
				message,
				extra: { taskId: taskId.slice(0, 8), ...(extra ?? {}) },
			});
			if (request && typeof (request as Promise<void>).catch === "function") {
				request.catch(() => {});
			}
		} catch {
			/* diagnostics only */
		}
	}

	function logCopyEvent(
		level: "debug" | "info" | "warn" | "error",
		message: string,
		extra?: Record<string, string | number | boolean | null>,
	) {
		logDiagnostic("terminal-copy", level, message, extra);
	}

	/**
	 * Rebuild the terminal after ghostty-web's renderer died.
	 *
	 * `startRenderLoop` schedules the next frame only AFTER a successful render and
	 * is private, so a single throw inside `render()` stops the terminal forever:
	 * the pane goes blank, the PTY and tmux keep running, and neither a resize nor a
	 * fullscreen toggle can bring it back — only a fresh Terminal can. Both crashes
	 * seen in the field arrive through `term.resize` (a JS `RangeError` from an
	 * unguarded `String.fromCodePoint` in the draw path, and a WASM
	 * `Out of bounds memory access`), which is why this hangs off that one catch.
	 *
	 * Bumping the generation re-runs the terminal effect: full dispose, fresh
	 * Terminal, fresh WASM handle, and tmux repaints into it on attach.
	 */
	const recoverFromRendererCrash = useCallback((reason: string, error: string) => {
		// The budget guards against a rebuild loop, not against a second crash an hour
		// later — so a pane that has been healthy for a while starts over with a full
		// budget instead of silently losing the ability to heal itself.
		const now = Date.now();
		if (now - lastRecoveryAtRef.current > RECOVERY_BUDGET_RESET_MS) recoveryAttemptsRef.current = 0;
		lastRecoveryAtRef.current = now;
		const attempt = recoveryAttemptsRef.current + 1;
		// A rebuild that instantly dies again means the shared WASM module itself is
		// corrupt — no number of retries fixes that, so stop and hand the user the
		// one action that does (reloading the window; tmux keeps the session alive).
		if (attempt > MAX_RENDERER_RECOVERIES) {
			logDiagnostic("terminal-recover", "error", "giving up on terminal recovery", {
				reason,
				error,
				attempt,
				liveTerminals: session.liveTerminals,
				sessionCrashes: session.crashes,
			});
			toast.error(t("terminal.rendererCrashed"), { background: true, taskId, onClick: () => reloadPage() });
			return;
		}
		recoveryAttemptsRef.current = attempt;
		session.crashes += 1;
		logDiagnostic("terminal-recover", "warn", "rebuilding the terminal after a renderer crash", {
			reason,
			error,
			attempt,
			liveTerminals: session.liveTerminals,
			sessionCrashes: session.crashes,
		});
		setTerminalGeneration((generation) => generation + 1);
	}, [t, taskId]);
	recoverFromRendererCrashRef.current = recoverFromRendererCrash;

	useEffect(() => {
		const observer = new MutationObserver(() => {
			const { theme, palette, beigeTone } = document.documentElement.dataset;
			setResolvedTheme((theme as "dark" | "light") || "dark");
			setPaletteKey(`${palette ?? ""}:${beigeTone ?? ""}`);
		});
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-palette", "data-beige-tone"] });
		return () => observer.disconnect();
	}, []);

	// ── Terminal reset via app menu (View > Soft/Hard Reset Terminal) ──
	useEffect(() => {
		function handleSoftReset() {
			const ws = wsRef.current;
			if (ws?.readyState !== WebSocket.OPEN) return;
			// \x0f       = Shift In (select G0 charset)
			// \x1b(B     = Designate G0 as US-ASCII
			// \x1b)B     = Designate G1 as US-ASCII
			// \x1b[!p    = DECSTR (Soft Terminal Reset)
			ws.send("\x0f\x1b(B\x1b)B\x1b[!p");
			debugLog("terminal", "[TerminalView] Soft reset sent");
		}

		function handleHardReset() {
			const term = termRef.current;
			const ws = wsRef.current;

			// 1. Full frontend reset (recreates WASM terminal)
			if (term) {
				try {
					term.reset();
					term.renderer?.remeasureFont();
				} catch { /* disposed */ }
				debugLog("terminal", "[TerminalView] Hard reset: term.reset() + remeasureFont()");
			}

			if (ws?.readyState !== WebSocket.OPEN) return;

			// A reset is a gesture in this viewer, so it repaints at this viewer's size.
			ws.send(encodeViewerSignal("active"));
			// 2. Send RIS (Reset to Initial State) to PTY/tmux
			ws.send("\x1bc");

			// Explicit Hard Reset also nudges the shell; ordinary opens never do.
			if (term) {
				try {
					// A follower's grid is the shared size; the server wants our own viewport.
					const own = sharedSizeRef.current?.sizing === false ? fitAddonRef.current?.proposeDimensions() : undefined;
					const [nudge, correct] = buildResizeDance(own?.cols ?? term.cols, own?.rows ?? term.rows);
					ws.send(nudge);
					setTimeout(() => {
						if (ws.readyState === WebSocket.OPEN) {
							ws.send(correct);
						}
					}, 50);
				} catch { /* disposed */ }
			}
			debugLog("terminal", "[TerminalView] Hard reset sent");
		}

		window.addEventListener("rpc:terminalSoftReset", handleSoftReset);
		window.addEventListener("rpc:terminalHardReset", handleHardReset);
		return () => {
			window.removeEventListener("rpc:terminalSoftReset", handleSoftReset);
			window.removeEventListener("rpc:terminalHardReset", handleHardReset);
		};
	}, []);

	useEffect(() => {
		function handleOsc52Clipboard(event: Event) {
			const detail = (event as CustomEvent<{ taskId?: string; text?: string }>).detail;
			if (detail?.taskId !== taskId || typeof detail.text !== "string") return;
			const text = detail.text;
			// TEMP DIAGNOSTIC: correlate OSC52 copy payloads with clipboard write results.
			copyDiagnosticsRef.current?.markOsc52Copy(text.length);
			if (!taskOwnsOsc52Clipboard) {
				logCopyEvent("info", "osc52 clipboard payload received", {
					len: text.length,
				});
				void writeClipboardText(text).then((method) => {
					logCopyEvent(
						method === "failed" ? "warn" : "info",
						"osc52 clipboard write result",
						{ method, len: text.length },
					);
				});
			}
			if (selectionQuoteRef.current.claim(performance.now())) quoteSelection(text);
		}

		window.addEventListener("rpc:osc52Clipboard", handleOsc52Clipboard);
		return () => window.removeEventListener("rpc:osc52Clipboard", handleOsc52Clipboard);
	}, [taskId, quoteSelection, taskOwnsOsc52Clipboard]);

	useEffect(() => {
		let disposed = false;
		// The run-up to a crash: successful resizes, dpr flips and backgrounding are
		// invisible in the log otherwise, and they are the only trigger candidates the
		// field reports name. Attached to every error payload below.
		const trail = createBreadcrumbTrail();
		let lastDpr = window.devicePixelRatio;
		// Owned by this effect run, so a terminal that never opened cannot decrement
		// the session count on cleanup.
		let countedLive = false;
		// One screen reset per Terminal instance. A rebuild re-runs this effect and
		// therefore earns a fresh one; a reconnect does not.
		let screenResetForThisTerminal = false;
		// A held write scrolls to the bottom and back; only its final position is news.
		let holdingViewport = false;
		function publishGhosttyScroll(target: Terminal) {
			if (disposed || holdingViewport) return;
			try {
				if (target.viewportY > 0) setScrolledIntoHistory(true);
				else if (!tmuxCopyModeMayBeActiveRef.current) setScrolledIntoHistory(false);
			} catch { /* disposed */ }
		}
		pathShellRef.current = native ? "unknown" : "posix";
		tmuxStreamRef.current = false;
		let fitAddon: FitAddon | null = null;
		let reportedFit = "";
		function reportFit() {
			const foreignGrid = (!!ptyGeometryRef.current && nativeRoleRef.current === "observer") || sharedSizeRef.current?.sizing === false;
			const cellWidth = termRef.current?.renderer?.getMetrics?.()?.width;
			if (!cellWidth || `${cellWidth}:${foreignGrid}` === reportedFit) return;
			reportedFit = `${cellWidth}:${foreignGrid}`;
			onFitMetricsRef.current?.({ cellWidth, foreignGrid });
		}
		let ws: WebSocket | null = null;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
		let reconnectAttempt = 0;
		// Output arrived since the last re-registration, so an UNKNOWN_SESSION now
		// means the app forgot a live session, not that it never existed.
		let streamedSinceReregister = false;
		let terminalInputBound = false;
		let wasHidden = document.visibilityState === "hidden";
		let layoutObserver: ResizeObserver | null = null;
		let refitTimer: ReturnType<typeof setTimeout> | null = null;
		let mouseCleanup: (() => void) | undefined;
		let linkUnderlines: FilePathUnderlinesHandle | null = null;
		let terminalLinks: TerminalLinksHandle | null = null;
		// URI capture for OSC 8 hyperlinks — the wasm terminal never exposes a
		// link's URI back to JS, so it is remembered from the raw PTY stream.
		const osc8Tracker = createOsc8Tracker();
		let nativeSelectionClipboardCleanup: (() => void) | undefined;
		const termSubs: Array<{ dispose(): void }> = [];
		const diagnosticsId = `terminal-copy-${taskId}-${Math.random().toString(36).slice(2, 8)}`;

		// How long this pane actually takes from keystroke to pixel. Read it live with
		// window.__dev3TerminalLatency(); a summary reaches the log every minute.
		const latency = createTerminalLatencyProbe({
			report: (snapshot) => {
				logDiagnostic("terminal-latency", "info", "keystroke-to-pixel latency", {
					echoP50: snapshot.echo.p50,
					echoP95: snapshot.echo.p95,
					paintP50: snapshot.paint.p50,
					paintP95: snapshot.paint.p95,
					paintMax: snapshot.paint.max,
					writeP95: snapshot.write.p95,
					frameP50: snapshot.frame.p50,
					frameP95: snapshot.frame.p95,
					gapP95: snapshot.gap.p95,
					gapMax: snapshot.gap.max,
					fps: snapshot.rates.fps,
					updates: snapshot.rates.updates,
					longFrames: snapshot.rates.longFrames,
					samples: snapshot.echo.count,
					frames: snapshot.frame.count,
				});
			},
		});
		// The key is also what the Debug overlay labels the pane with, so it drops
		// the token and the scheme rather than printing a secret at 2 Hz.
		const unregisterLatency = registerLatencyProbe(
			`${taskId.slice(0, 8)} · ${ptyUrl.replace(/[?&]token=[^&]*/g, "").replace(/^wss?:\/\//, "")}`,
			latency,
		);

		// TEMP DIAGNOSTIC: install per-terminal clipboard instrumentation.
		copyDiagnosticsRef.current = installTerminalCopyDiagnostics({
			id: diagnosticsId,
			taskId: taskId.slice(0, 8),
			log: logCopyEvent,
		});

		const diagnosticPtyUrl = redactPtyUrl(ptyUrl);
		debugLog("terminal", "[TerminalView] useEffect fired", { ptyUrl: diagnosticPtyUrl, taskId: taskId.slice(0, 8) });

		// Preload bundled font before creating the terminal.
		// Canvas rendering doesn't trigger CSS @font-face loading, so the
		// font must be ready before ghostty-web measures it for cell metrics.
		const TERMINAL_FONT = terminalFontStack();
		Promise.all([
			document.fonts.load(`${effectiveTerminalFontSize()}px ${TERMINAL_FONT}`),
			prepareTerminalFontRasterizer(TERMINAL_FONT),
		]).then(() => {
			debugLog("terminal", "[TerminalView] Font preloaded, starting setup");
			if (!disposed) setup();
		}).catch(() => {
			console.warn("[TerminalView] Font preload failed, starting setup with fallback");
			if (!disposed) setup();
		});

		function setup() {
			if (!containerRef.current || disposed) {
				console.warn("[TerminalView] setup() aborted", {
					hasContainer: !!containerRef.current,
					disposed,
				});
				return;
			}

			debugLog("terminal", "[TerminalView] Creating ghostty-web Terminal instance...");
			const term = new Terminal({
				fontSize: scaledTerminalFontSize(),
				fontFamily: TERMINAL_FONT,
				cursorBlink: true,
				cursorStyle: "bar",
				theme: terminalThemeFor(resolvedTheme),
				...(native ? { scrollback: NATIVE_SCROLLBACK_BYTES } : {}),
			});

			debugLog("terminal", "[TerminalView] Terminal created, loading FitAddon...");
			fitAddon = new FitAddon();
			const measure = proposeDimensionsWithoutScrollbarReserve.bind(fitAddon);
			// Capped here, so every size this viewer sends obeys it.
			fitAddon.proposeDimensions = () => {
				const dims = measure();
				const max = maxColumnsRef.current;
				return dims && max ? { ...dims, cols: Math.min(dims.cols, max) } : dims;
			};
			fitAddonRef.current = fitAddon;
			term.loadAddon(fitAddon);

			debugLog("terminal", "[TerminalView] Opening terminal in DOM...");
			try {
				term.open(containerRef.current);
			} catch (err) {
				console.error("[TerminalView] term.open() FAILED:", err);
				console.error("[TerminalView] Container state:", {
					clientWidth: containerRef.current?.clientWidth,
					clientHeight: containerRef.current?.clientHeight,
					isConnected: containerRef.current?.isConnected,
				});
				return;
			}
			debugLog("terminal", "[TerminalView] Terminal opened in DOM successfully");
			termRef.current = term;
			setSearchTerm((current) => (current ? term : current));
			session.liveTerminals += 1;
			countedLive = true;
			trail.note("open", `${term.cols}x${term.rows} dpr${lastDpr}`);


			// Beta: paint right-to-left rows in visual order (Settings → System →
			// Advanced Experience). The renderer exists only after term.open().
			// A blinking cursor in a terminal nothing is typing into reads as "your
			// keystrokes land here" — they land in the artifact iframe, the kanban
			// board, or another app. Hide it while that is the case. Installed BEFORE
			// the bidi wrapper so the bidi settings toggle, which restores whatever
			// render it wrapped, cannot uninstall this gate along the way.
			if (term.renderer) {
				cursorGateRef.current = installCursorVisibilityGate(term.renderer);
				cursorGateRef.current.setCursorVisible(inputReachesTerminal());
				// The vendor repaints every row each frame while scrolled into history
				// (issue #2484). Before the bidi wrapper too, so its toggle cannot unhook this.
				historyFrameSkipRef.current = installHistoryFrameSkip(term.renderer, {
					isDirty: () => term.wasmTerm?.isDirty() ?? true,
					scrollbackLength: () => term.getScrollbackLength(),
				});
				// BEFORE the glyph fit, which fits glyphs to whatever cell this leaves:
				// the vendor's cell ignores the font's line metrics entirely, so every
				// font came out ~17px tall at size 16 (issue #1668).
				cellLineBoxRef.current = installCellLineBox(term.renderer);
				nativeTextRef.current = installNativeTerminalText(term.renderer);
				// Powerline prompts and block-drawn bars are only flush if the glyph
				// shares the background's cell box; the vendor's own metrics do not.
				glyphFitRef.current = installGlyphCellFit(term.renderer);
				// AFTER the cell fit, which wraps the same method: a glyph the fit
				// reshapes has to reach it, so the atlas defers exactly those, and
				// anything else it cannot cache falls through into the fitted wrapper.
				glyphAtlasRef.current = installGlyphAtlas(term.renderer as never);
			}

			if (getTerminalBidiEnabled() && term.renderer) {
				installBidiRender(term.renderer);
			}

			// Outermost render wrapper: it must survive whatever the gates above do, and
			// it is the only place that can keep the vendor's loop alive through a bad
			// frame or notice that the loop stopped. Installed last, disposed first.
			if (term.renderer) {
				renderGuardRef.current = installRenderGuard(term.renderer, {
					onFrame: (durationMs) => latency.noteFrame(durationMs),
					onFrameError: (error, consecutive) => {
						if (disposed) return;
						if (consecutive === 1) {
							session.frameErrorPanes += 1;
							trail.note("frame-error");
						}
						logDiagnostic("render-guard", "error", "render frame threw", {
							error: String(error),
							consecutive,
							frames: renderGuardRef.current?.framesPainted() ?? 0,
							socketBytes,
							socketBatches,
							// One pane or the shared WASM module: only the session totals say which.
							liveTerminals: session.liveTerminals,
							frameErrorPanes: session.frameErrorPanes,
							trail: trail.format(),
						});
						if (consecutive === 1) recoverFromRendererCrashRef.current?.("render-frame", String(error));
					},
					onStalled: (msSinceLastFrame) => {
						if (disposed) return;
						// The two numbers that make this readable: whether the loop ever ran,
						// and whether the PTY was feeding it while it went quiet.
						logDiagnostic("render-guard", "error", "no frames painted while visible", {
							msSinceLastFrame,
							frames: renderGuardRef.current?.framesPainted() ?? 0,
							socketBytes,
							socketBatches,
							msSinceLastByte: lastSocketByteAt ? Date.now() - lastSocketByteAt : null,
							writeErrors,
							socketErrors,
							liveTerminals: session.liveTerminals,
							frameErrorPanes: session.frameErrorPanes,
							trail: trail.format(),
						});
						recoverFromRendererCrashRef.current?.("render-stalled", `no frames for ${msSinceLastFrame}ms`);
					},
				});
				logDiagnostic("render-guard", "info", "render guard installed", { cols: term.cols, rows: term.rows });
			}

			// Every link kind (file paths, OSC 8, `dev3://`, tap-only plain URLs) comes from the
			// `terminalLinks` slot; the host keeps their order and isolates a throwing provider.
			// The overlay draws a persistent underline under every resolved path and deep link.
			terminalLinks = installTerminalLinks({
				term,
				container: containerRef.current,
				taskId,
				projectId,
				t: () => tRef.current,
				osc8UriFor: osc8Tracker.uriFor,
				requestUnderlineRedraw: () => linkUnderlines?.requestRedraw(),
			});
			const links = terminalLinks;
			// `<seq:N>` / `<pr:N>` under the mouse feed the floating preview card.
			termSubs.push(installTerminalRefHover({
				term,
				container: containerRef.current,
				refAt: links.refAt,
				onChange: setRefHover,
			}));
			linkUnderlines = installFilePathUnderlines({
				term,
				container: containerRef.current,
				linksForRows: links.underlinesForRows,
			});
			// Touch has no Cmd/Ctrl, so every link is dead on a phone: a tap on one opens the
			// Open / Copy sheet instead, with the same activation as the modifier click.
			termSubs.push(installTouchLinkTap({
				container: containerRef.current,
				sources: [links.touchLinkAt],
				cellAt: (point) => cellFromMouseEvent(term, point),
				onLink: setTouchLink,
			}));

			// ghostty marks the container contenteditable="true", so ANY focus on
			// it (term.focus() after fit, ghostty's own canvas mousedown →
			// parentElement.focus()) summons the on-screen keyboard on iOS/Android
			// the moment a task opens. inputmode="none" keeps the element focusable
			// (hardware keyboards unaffected) but suppresses the virtual keyboard;
			// browser-mode typing goes through the hidden textarea instead.
			if (!isElectrobun) {
				containerRef.current.setAttribute("inputmode", "none");
				// Our touch listeners are passive, so nothing preventDefaults a
				// vertical drag: with the global `touch-action: manipulation` iOS
				// still owns vertical panning — it rubber-bands the (unscrollable)
				// page and aborts the gesture with touchcancel, killing the
				// wheel-synthesis scroll. Opt the terminal out of native touch
				// handling entirely; the pane carousel and our axis arbitration
				// handle every gesture themselves.
				containerRef.current.style.touchAction = "none";
			}

			// Stretch ghostty-web's hidden textarea over the canvas.
			// Without this it's 1x1px in the corner, causing scroll jumps on focus.
			const hiddenTextarea = containerRef.current.querySelector("textarea");
			if (hiddenTextarea) {
				hiddenTextarea.style.fontSize = "16px";
				hiddenTextarea.style.width = "100%";
				hiddenTextarea.style.height = "100%";
				hiddenTextarea.style.clipPath = "none";
				hiddenTextarea.style.opacity = "0";
				hiddenTextarea.style.pointerEvents = "none";
				hiddenTextarea.style.caretColor = "transparent";
				hiddenTextarea.style.zIndex = "-1";

				// In browser mode, keep the textarea focused to prevent
				// the mobile keyboard from dismissing. Re-focus on blur
				// unless focus settled on something outside the terminal.
				if (!isElectrobun) {
					hiddenTextarea.addEventListener("blur", () => {
						if (disposed) return;
						// Compose mode owns the keyboard: re-grabbing focus here would
						// re-summon the OSK right after the composer closes.
						if (touchComposeModeRef.current) return;
						// During blur, activeElement is still body, so judge where focus went
						// once it has settled - else a menu or input that took it loses it again.
						// A dialog that took focus (the terminal link sheet) restores it on close.
						// The container is the terminal itself (term.focus(), a canvas click), and
						// its inputmode="none" would hide the on-screen keyboard - take focus back.
						setTimeout(() => {
							if (disposed || touchComposeModeRef.current) return;
							const active = document.activeElement;
							if (active && active !== document.body && active !== containerRef.current) return;
							hiddenTextarea.focus();
						}, 50);
					});

					// Mobile keyboards use IME composition for letters, but
					// space/digits/punctuation are direct insertText events.
					// We handle both paths explicitly via beforeinput + input.
					let lastSentLen = 0;

					// beforeinput: catch direct (non-composition) keystrokes
					// AND backspace on empty textarea. Called BEFORE the browser
					// modifies the textarea, so we can preventDefault cleanly.
					hiddenTextarea.addEventListener("beforeinput", (e) => {
						if (disposed) return;
						const ie = e as InputEvent;
						if (ie.inputType === "insertText" && ie.data) {
							// Direct input: space, digits, punctuation.
							// Send immediately and prevent insertion into textarea
							// so it doesn't desync with composition tracking.
							sendUserInput(ie.data);
							e.preventDefault();
							return;
						}
						if (ie.inputType === "deleteContentBackward" && hiddenTextarea.value === "") {
							sendUserInput("\x7f");
							e.preventDefault();
						}
					});

					// input: handle composition text incrementally (letters).
					// Each composition update changes textarea value — diff to
					// find new chars and send them one by one.
					hiddenTextarea.addEventListener("input", () => {
						if (disposed) return;
						const val = hiddenTextarea.value;
						if (val.length > lastSentLen) {
							const newChars = val.slice(lastSentLen);
							sendUserInput(newChars);
						} else if (val.length < lastSentLen) {
							const deleted = lastSentLen - val.length;
							for (let i = 0; i < deleted; i++) {
								sendUserInput("\x7f");
							}
						}
						lastSentLen = val.length;
					});

					// compositionend: ghostty-web would send event.data again
					// (double-sending). Neutralize the data so ghostty-web
					// skips it, but let the event propagate so it resets isComposing.
					hiddenTextarea.addEventListener("compositionend", (e) => {
						Object.defineProperty(e, "data", { value: "", writable: false });
						hiddenTextarea.value = "";
						lastSentLen = 0;
					}, { capture: true });
				}
			}

			// ghostty-web registers its OWN canvas listeners that grab focus on any
			// interaction (mousedown → textarea.focus(), touchend → preventDefault +
			// textarea.focus()), bypassing our compose-mode gating and summoning the
			// OSK on every tap / pane-swipe. Capture-phase listeners on the container
			// run BEFORE the canvas target listeners, so in compose mode we stop
			// these events (real, browser-emulated after a tap, or synthesized by
			// MobilePaneCarousel's selection-collapse) before ghostty sees them.
			if (!isElectrobun) {
				const containerEl = containerRef.current;
				const blockInComposeMode = (e: Event) => {
					if (touchComposeModeRef.current) e.stopPropagation();
				};
				for (const type of ["mousedown", "mouseup", "click", "touchend"]) {
					containerEl.addEventListener(type, blockInComposeMode, { capture: true });
				}
			}

			// Touch interaction on the terminal canvas. ghostty-web only understands
			// mouse + wheel events, so we arbitrate one-finger gestures by axis:
			//   • vertical drag → synthesized wheel events, so scrollback (and SGR
			//     mouse scroll in vim/htop/Claude Code) scrolls in BOTH compose and
			//     raw mode — previously nothing scrolled the terminal on a phone.
			//   • tap (raw mode) → mousedown+mouseup at the point, then focus the
			//     hidden textarea (the user gesture that opens the mobile keyboard).
			//   • horizontal drag (raw mode) → drag-selection via mouse translation.
			//     Clearly-horizontal swipes are claimed earlier by MobilePaneCarousel
			//     (ancestor, capture) to switch panes.
			// Compose mode dispatches NO mouse events and never focuses: taps must
			// neither summon the OSK nor start a tmux/SGR drag-selection —
			// TerminalComposer owns text entry; the ⌨ raw toggle restores direct
			// interaction.
			const canvas = containerRef.current.querySelector("canvas");
			if (canvas) {
				const SCROLL_DECIDE_PX = 8; // movement before a drag locks scroll/select
				let touchStartX = 0;
				let touchStartY = 0;
				let touchLastY = 0;
				let touchGesture: "scroll" | "select" | "ignore" | null = null;

				function dispatchMouse(type: string, clientX: number, clientY: number, buttons: number) {
					canvas!.dispatchEvent(new MouseEvent(type, {
						clientX,
						clientY,
						button: 0,
						buttons,
						bubbles: true,
						cancelable: true,
					}));
				}

				canvas.addEventListener("touchstart", (e) => {
					if (e.touches.length !== 1) {
						touchGesture = "ignore"; // pinch / multi-touch is never ours
						return;
					}
					touchStartX = e.touches[0].clientX;
					touchStartY = e.touches[0].clientY;
					touchLastY = touchStartY;
					touchGesture = null;
				}, { passive: true });

				canvas.addEventListener("touchmove", (e) => {
					if (touchGesture === "ignore" || e.touches.length !== 1) return;
					const touch = e.touches[0];
					if (touchGesture === null) {
						const dx = touch.clientX - touchStartX;
						const dy = touch.clientY - touchStartY;
						if (Math.abs(dy) > SCROLL_DECIDE_PX && Math.abs(dy) >= Math.abs(dx)) {
							touchGesture = "scroll";
						} else if (Math.abs(dx) > SCROLL_DECIDE_PX) {
							if (touchComposeModeRef.current) {
								// Horizontal in compose mode belongs to the pane swipe.
								touchGesture = "ignore";
								return;
							}
							touchGesture = "select";
							// Anchor the selection where the finger first went down.
							dispatchMouse("mousedown", touchStartX, touchStartY, 1);
						} else {
							return;
						}
					}
					if (touchGesture === "scroll") {
						// Natural scrolling: finger up (step<0) reveals newer content,
						// which is wheel-down for ghostty — hence the sign flip.
						const step = touch.clientY - touchLastY;
						touchLastY = touch.clientY;
						if (step !== 0) {
							// Coordinates matter: for mouse-tracking apps (tmux/vim)
							// the custom wheel handler maps clientX/Y to the cell that
							// receives the SGR scroll — a default (0,0) would target
							// the top-left cell, i.e. potentially the wrong tmux pane.
							canvas!.dispatchEvent(new WheelEvent("wheel", {
								deltaY: -step,
								deltaMode: 0,
								clientX: touch.clientX,
								clientY: touch.clientY,
								bubbles: true,
								cancelable: true,
							}));
						}
					} else if (touchGesture === "select") {
						dispatchMouse("mousemove", touch.clientX, touch.clientY, 1);
					}
				}, { passive: true });

				canvas.addEventListener("touchend", (e) => {
					const gesture = touchGesture;
					touchGesture = null;
					if (e.changedTouches.length !== 1) return;
					const touch = e.changedTouches[0];
					if (gesture === "select") {
						dispatchMouse("mouseup", touch.clientX, touch.clientY, 0);
						return;
					}
					if (gesture === null && !touchComposeModeRef.current) {
						// MobilePaneCarousel claims clearly-horizontal pane swipes in
						// the capture phase and stops touchmove propagation, so a
						// claimed swipe reaches us with the gesture still undecided.
						// Total displacement tells it apart from a real tap — a swipe
						// must not click, and must not summon the keyboard.
						const dx = touch.clientX - touchStartX;
						const dy = touch.clientY - touchStartY;
						if (Math.hypot(dx, dy) > SCROLL_DECIDE_PX) return;
						// Tap: a click for mouse-reporting apps (tmux/vim/htop)…
						dispatchMouse("mousedown", touch.clientX, touch.clientY, 1);
						dispatchMouse("mouseup", touch.clientX, touch.clientY, 0);
						// …and the user gesture that opens the mobile keyboard (raw mode).
						if (!isElectrobun && hiddenTextarea) {
							hiddenTextarea.focus();
						}
					}
				}, { passive: true });

				canvas.addEventListener("touchcancel", () => {
					touchGesture = null;
				}, { passive: true });
			}

			// Keep the terminal fitted to its container for its whole lifetime.
			// We deliberately do NOT use ghostty's FitAddon.observeResize(): its
			// ResizeObserver drops any callback landing inside the 50ms
			// `_isResizing` window that every fit() opens, and on a browser
			// first-load the container's final flex growth routinely lands in
			// that window — leaving the terminal stuck at a transient small size
			// until a remount (re-opening the task). We drive the fit ourselves
			// and call term.resize directly, which carries no such drop window.
			function refitToContainer() {
				if (disposed) return;
				// An observer does not own the PTY, so it must not reflow the stream to
				// its own width: those bytes were laid out for the writer's geometry and
				// every line reaching the right edge would wrap in the wrong place.
				// Adopt the PTY's shape instead and letterbox inside the container.
				// A resolution change moves the whole canvas onto a different backing
				// scale, which is the reported trigger and is otherwise unrecorded.
				if (window.devicePixelRatio !== lastDpr) {
					trail.note("dpr", `${lastDpr}->${window.devicePixelRatio}`);
					lastDpr = window.devicePixelRatio;
				}
				reportFit();
				const pty = ptyGeometryRef.current;
				if (pty && nativeRoleRef.current === "observer") {
					try {
						term.resize(pty.cols, pty.rows);
						trail.note("resize-observer", `${pty.cols}x${pty.rows}`);
					} catch (err) {
						if (!disposed) {
							logDiagnostic("refit", "error", "observer term.resize threw", { error: String(err), cols: pty.cols, rows: pty.rows, trail: trail.format() });
							recoverFromRendererCrashRef.current?.("observer-resize", String(err));
						}
					}
					return;
				}
				// tmux, sized for another viewer: render at its grid like an observer, but
				// keep reporting our own viewport so taking over applies it at once.
				const shared = sharedSizeRef.current;
				if (shared && !shared.sizing) {
					let own: { cols: number; rows: number } | undefined;
					try { own = fitAddon?.proposeDimensions(); } catch { /* disposed */ }
					try {
						term.resize(shared.cols, shared.rows);
						trail.note("resize-follower", `${shared.cols}x${shared.rows}`);
					} catch (err) {
						if (!disposed) {
							logDiagnostic("refit", "error", "follower term.resize threw", { error: String(err), cols: shared.cols, rows: shared.rows, trail: trail.format() });
							recoverFromRendererCrashRef.current?.("follower-resize", String(err));
						}
					}
					const socket = wsRef.current;
					if (own && socket?.readyState === WebSocket.OPEN) socket.send(encodeResizeSequence(own.cols, own.rows));
					return;
				}
				if (!fitAddon) return;
				let dims: { cols: number; rows: number } | undefined;
				// A throw here on a LIVE terminal leaves the canvas frozen with no trace —
				// exactly the blind spot behind the "terminal shows nothing after a
				// resolution change" reports. Disposal still throws, and stays silent.
				try {
					dims = fitAddon.proposeDimensions();
				} catch (err) {
					if (!disposed) {
						logDiagnostic("refit", "error", "proposeDimensions threw", { error: String(err), trail: trail.format() });
						recoverFromRendererCrashRef.current?.("propose-dimensions", String(err));
					}
					return;
				}
				if (!dims) return;
				try {
					term.resize(dims.cols, dims.rows);
					trail.note("resize", `${dims.cols}x${dims.rows}`);
				} catch (err) {
					if (!disposed) {
						logDiagnostic("refit", "error", "term.resize threw", { error: String(err), cols: dims.cols, rows: dims.rows, trail: trail.format() });
						recoverFromRendererCrashRef.current?.("fit-resize", String(err));
					}
				}
			}

			refitRef.current = refitToContainer;
			/**
			 * Re-fit only AFTER the browser has laid the container out again.
			 *
			 * Winning the writer lease removes the read-only strip above the canvas, so
			 * the container grows by exactly that strip's height. Measuring in the same
			 * turn as the role frame reads the PRE-removal box and publishes a PTY one
			 * row too short — then the ResizeObserver corrects it, so the shell sees two
			 * resizes and repaints twice. Two frames is what it takes for React to
			 * commit the removal and the browser to finish layout.
			 */
			refitAfterLayoutRef.current = () => {
				if (disposed) return;
				// Reported first, so the owner has resized the box by the time it is measured.
				reportFit();
				requestAnimationFrame(() => {
					if (disposed) return;
					requestAnimationFrame(() => refitToContainer());
				});
			};
			let refitScheduled = false;
			let initialConnectPending = true;
			function scheduleRefit() {
				if (refitScheduled) {
					if (!initialConnectPending) return;
					clearTimeout(refitTimer!);
				}
				refitScheduled = true;
				refitTimer = setTimeout(() => {
					refitTimer = null;
					refitScheduled = false;
					refitToContainer();
					if (initialConnectPending) {
						initialConnectPending = false;
						connectPty(term, fitAddon!);
					}
				}, refitDebounceMs);
			}

			let didInitialFit = false;
			layoutObserver = new ResizeObserver(() => {
				const el = containerRef.current;
				if (!el || disposed) return;
				if (el.clientWidth > 0 && el.clientHeight > 0) {
					if (didInitialFit) {
						// A later size change (browser layout settling, window
						// resize, zoom) — re-fit resiliently; never dropped.
						scheduleRefit();
						return;
					}
					didInitialFit = true;
					debugLog("terminal", "[TerminalView] Container has dimensions, fitting terminal", {
						width: el.clientWidth,
						height: el.clientHeight,
					});
					// One rAF after observer to ensure paint pass is complete.
					requestAnimationFrame(() => {
						if (disposed) return;
						try {
							fitAddon!.fit();
							reportFit();
							// Touch compose mode: never grab focus on entry — opening a
							// task must not summon the on-screen keyboard. The composer
							// (or the ⌨ raw toggle) asks for the keyboard explicitly.
							// A task opened from a completion dialog leaves first focus to its completion bar.
							if (!touchComposeModeRef.current && !isCompletionHandOffTarget(taskId)) term.focus();
							mouseCleanup = setupMouseTracking(term);
							nativeSelectionClipboardCleanup = setupNativeSelectionClipboardBridge(term);

							// Replace sequences ghostty-web encodes wrongly or unhelpfully
							// (see terminal-key-overrides.ts); onData keeps the latency probe fed.
							term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
								const optionChar = getOptionCharacter(event);
								// Let tmux consume history cancel/navigation keys before they can reach the agent.
								// An Option layout character is typed text, not a history command: keyTypesText
								// reads altKey and would hand it to tmux, so route it as text and let onData
								// hold the character until a copy-mode exit has reached tmux.
								if (tmuxStreamRef.current && !event.metaKey &&
									!["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key) &&
									!(event.ctrlKey && event.shiftKey && event.code === "KeyC")) {
									prepareInputForHistory(optionChar !== null ? true : keyTypesText(event));
								}
								const seq = getTerminalKeyOverride(event, tmuxStreamRef.current);
								if (!seq) return false;
								const hex = Array.from(seq, c => c.charCodeAt(0).toString(16).padStart(2, "0")).join(" ");
								debugLog("terminal", `[KeyFix] intercepted ${event.code} → sending ${seq.length}B: ${hex}`);
								term.input(seq, true);
								return true;
							});

							// TEMP DIAGNOSTIC: log when selection exists before clipboard copy paths run.
							termSubs.push(term.onSelectionChange(() => {
								if (disposed) return;
								try {
									if (!term.hasSelection()) {
										copyDiagnosticsRef.current?.clearSelection();
										return;
									}
									copyDiagnosticsRef.current?.markSelection(
										term.getSelection().length,
										term.hasMouseTracking(),
									);
								} catch {
									copyDiagnosticsRef.current?.clearSelection();
								}
							}));

							// ghostty's own scrollback (native backend / tmux without mouse mode).
							termSubs.push(term.onScroll(() => publishGhosttyScroll(term)));

							// Expose terminal handle for external input (ExtraKeyBar, TerminalComposer)
							onReady?.({
								get pathShell() { return pathShellRef.current; },
								dropFiles: (files: File[]) => void dropFilesRef.current(files),
								scrollToBottom: () => {
									void exitCopyModeIfNeeded();
									try { term.scrollToBottom(); } catch { /* disposed */ }
									setScrolledIntoHistory(false);
								},
								claimWriter: () => {
									if (wsRef.current?.readyState === WebSocket.OPEN) {
										wsRef.current.send(claimMessage());
									}
								},
								sendInput: (data: string) => {
									noteViewerActivity();
									sendUserInput(data);
								},
								// Bracketed per pasteIntoTerminal(), routed through onData → WS.
								// Text typed while the pane sits in tmux copy-mode would be eaten as
								// copy-mode keys, so a pending scroll-up is cleared first (async only
								// when there is something to clear — the common path stays sync).
								paste: (data: string) => {
									noteViewerActivity();
									const run = () => { try { pasteIntoTerminal(term, data, tmuxStreamRef.current); } catch { /* disposed */ } };
									if (copyModePending()) void exitCopyModeIfNeeded().then(run);
									else run();
								},
								submit: (data: string) => {
									noteViewerActivity();
									const run = () => submitPastedText(data, {
										paste: (value) => pasteIntoTerminal(term, value, tmuxStreamRef.current),
										sendInput: (value) => {
											if (wsRef.current?.readyState === WebSocket.OPEN) {
												wsRef.current.send(value);
											}
										},
										hasBracketedPaste: () => terminalBracketsPaste(term, tmuxStreamRef.current),
									});
									if (copyModePending()) void exitCopyModeIfNeeded().then(run);
									else run();
								},
								// In browser mode focus the hidden textarea directly: term.focus()
								// lands on ghostty's container div, which never summons the OSK.
								focus: () => {
									try {
										if (!isElectrobun && hiddenTextarea) hiddenTextarea.focus();
										else term.focus();
									} catch { /* disposed */ }
								},
								blur: () => { try { hiddenTextarea?.blur(); } catch { /* disposed */ } },
							});

							debugLog("terminal", "[TerminalView] Terminal fitted, connecting PTY...");
							// Avoid sending the temporary size before task chrome settles.
							scheduleRefit();
						} catch (err) {
							console.error("[TerminalView] Post-layout setup FAILED:", err);
							console.error("[TerminalView] Error details:", {
								message: (err as Error)?.message,
								stack: (err as Error)?.stack,
							});
						}
					});
				}
			});
			layoutObserver.observe(containerRef.current);
		}

		function setupMouseTracking(term: Terminal): () => void {
			const canvas = term.renderer!.getCanvas();
			let trackedButton = -1;
			let mouseDownX = 0;
			let mouseDownY = 0;
			let lastDragCell = "";

			function cellCoords(e: MouseEvent): [number, number] {
				const rect = canvas.getBoundingClientRect();
				const col = Math.max(
					1,
					Math.min(
						Math.floor(
							(e.clientX - rect.left) /
								term.renderer!.charWidth,
						) + 1,
						term.cols,
					),
				);
				const row = Math.max(
					1,
					Math.min(
						Math.floor(
							(e.clientY - rect.top) /
								term.renderer!.charHeight,
						) + 1,
						term.rows,
					),
				);
				return [col, row];
			}

			function sgrMouse(
				btn: number,
				col: number,
				row: number,
				press: boolean,
				repeat = 1,
			) {
				term.input(
					`\x1b[<${btn};${col};${row}${press ? "M" : "m"}`.repeat(repeat),
					true,
				);
			}

			// SGR mouse encoding carries modifiers as bits added to the button
			// code (4=Shift, 8=Meta/Alt, 16=Ctrl). We forward only Alt: tmux
			// passes it through to mouse-owning apps, so Claude Code's built-in
			// Option-click-to-move-cursor receives a real M-click instead of a
			// silently stripped plain click. Shift/Ctrl stay unencoded — Shift
			// is the conventional "bypass mouse reporting" modifier.
			function altBit(e: MouseEvent): number {
				return e.altKey ? 8 : 0;
			}

			function onMouseDown(e: MouseEvent) {
				if (disposed) return;
				try {
					if (!term.hasMouseTracking() || e.button > 2) return;
					// Native: Shift bypasses the app's mouse reporting, as in most terminals. An app that
					// copies its own selection straight to the OS clipboard would leave nothing to quote.
					if (e.button === 0 && e.shiftKey && !tmuxStreamRef.current) return;
					// TEMP DIAGNOSTIC: flag mouse-mode interception because it may block normal selection copy.
					copyDiagnosticsRef.current?.markMouseTrackingIntercept(e.button);
					trackedButton = e.button;
					mouseDownX = e.clientX;
					mouseDownY = e.clientY;
					mouseGestureDraggedRef.current = false;
					// Shift is not encoded below, so tmux selects and copies as usual; only the quote is ours.
					selectionQuoteRef.current.press(e.button === 0 && e.shiftKey, performance.now());
					const [col, row] = cellCoords(e);
					lastDragCell = `${col};${row}`;
					sgrMouse(e.button | altBit(e), col, row, true);
					e.preventDefault();
					e.stopPropagation();
				} catch { /* disposed */ }
			}

			function onMouseUp(e: MouseEvent) {
				if (disposed) return;
				try {
					if (trackedButton < 0) return;
					const btn = trackedButton;
					trackedButton = -1;
					selectionQuoteRef.current.release(performance.now());
					// An app that owns the mouse may select without copying; say so instead of doing nothing.
					// Checked well after the claim window, so a copy that is merely late cancels it.
					if (btn === 0 && mouseGestureDraggedRef.current) {
						setTimeout(() => {
							if (!disposed && selectionQuoteRef.current.expire(performance.now())) {
								toast.info(tRef.current("terminal.quoteNothingCopied"), { taskId });
							}
						}, SELECTION_QUOTE_WINDOW_MS + QUOTE_NOTHING_COPIED_GRACE_MS);
					}
					if (!term.hasMouseTracking()) return;
					const [col, row] = cellCoords(e);
					sgrMouse(btn | altBit(e), col, row, false);
					if (btn === 0 && mouseGestureDraggedRef.current) {
						markTmuxCopyModeMayBeActive();
					}
				} catch { /* disposed */ }
			}

			function onMouseMove(e: MouseEvent) {
				if (disposed) return;
				try {
					if (!term.hasMouseTracking() || trackedButton < 0) return;
					if (
						Math.abs(e.clientX - mouseDownX) > 3 ||
						Math.abs(e.clientY - mouseDownY) > 3
					) {
						mouseGestureDraggedRef.current = true;
					}
					const [col, row] = cellCoords(e);
					// One report per cell, not per pixel — a drag across the pane
					// otherwise pumps ~100 redundant sequences/s into the PTY.
					const cell = `${col};${row}`;
					if (cell !== lastDragCell) {
						lastDragCell = cell;
						sgrMouse((trackedButton | altBit(e)) + 32, col, row, true);
					}
					e.stopPropagation();
				} catch { /* disposed */ }
			}

			// iTerm2-style Alt/Option-click to move the readline cursor.
			//
			// Two paths, because dev3's tmux runs with `mouse on`, which keeps
			// the OUTER terminal's mouse tracking enabled for the whole session
			// (verified: tmux emits ?1000h/?1002h/?1006h on attach — decision
			// 098). So `hasMouseTracking()` can NOT distinguish a plain shell
			// pane from a TUI here:
			//
			// - tracking ON (tmux/app owns the mouse): delegate to the backend,
			//   which asks tmux what runs in the clicked pane and sends arrow
			//   keys only for plain shells. The event is NOT swallowed — the
			//   SGR path above still delivers the alt-click to mouse-owning
			//   apps (Claude Code's built-in alt-click keeps working).
			//
			// - tracking OFF (bare PTY, no tmux): move locally via ghostty's
			//   cursor and plain CSI arrows over the WS, and swallow the click
			//   so it never starts a selection. Attached to the canvas's PARENT
			//   in the capture phase so it pre-empts ghostty-web's own canvas
			//   mousedown (bubble-phase) selection handler, which is registered
			//   first and does not check defaultPrevented.
			function onAltClickMove(e: MouseEvent) {
				if (disposed) return;
				try {
					if (!e.altKey || e.button !== 0) return;
					const [toCol, toRow] = cellCoords(e);

					if (term.hasMouseTracking()) {
						const request = api.request.tmuxAltClickMoveCursor({
							taskId,
							col: toCol,
							row: toRow,
						});
						if (request && typeof (request as Promise<unknown>).catch === "function") {
							(request as Promise<unknown>).catch(() => {});
						}
						return;
					}

					const cursor = term.buffer.active;
					const seq = buildCursorMoveSequence(
						cursor.cursorX + 1,
						cursor.cursorY + 1,
						toCol,
						toRow,
					);
					if (seq && wsRef.current?.readyState === WebSocket.OPEN) {
						followLiveOutput();
						wsRef.current.send(seq);
					}
					// Swallow the alt-click even when the move is a no-op so it
					// never starts a text selection or fires the copy bridge.
					e.preventDefault();
					e.stopPropagation();
					e.stopImmediatePropagation();
				} catch { /* disposed */ }
			}

			const altClickTarget: HTMLElement = containerRef.current ?? canvas;
			altClickTarget.addEventListener("mousedown", onAltClickMove, {
				capture: true,
			});

			canvas.addEventListener("mousedown", onMouseDown, {
				capture: true,
			});
			canvas.addEventListener("mousemove", onMouseMove, {
				capture: true,
			});
			document.addEventListener("mouseup", onMouseUp);

			let scrollAccumulator = 0;
			const wheelPacer = createWheelPacer();
			// The cell the backlog reports against — a drain fires after the wheel
			// event that produced it, so it has no event of its own to read.
			let lastWheelCell: [number, number] = [1, 1];
			let wheelDrainTimer: ReturnType<typeof setTimeout> | null = null;

			/**
			 * Keep emptying the backlog at the paced rate after the finger stopped, so
			 * a hard flick arrives in full instead of ending where the bucket ran dry.
			 */
			function scheduleWheelDrain() {
				if (wheelDrainTimer !== null || wheelPacer.pending() === 0) return;
				wheelDrainTimer = setTimeout(() => {
					wheelDrainTimer = null;
					if (disposed) return;
					// `term.input` throws once ghostty is gone, and the wheel handler that
					// used to own this call caught exactly that. A timer has no caller to
					// hand the throw to, so it stops the drain instead of escaping.
					try {
						const direction = wheelPacer.direction();
						const allowed = wheelPacer.drain(performance.now());
						if (allowed > 0 && direction !== 0) {
							const [col, row] = lastWheelCell;
							sgrMouse(direction < 0 ? 64 : 65, col, row, true, allowed);
						}
						latency.noteWheelSent(allowed, wheelPacer.pending());
					} catch {
						wheelPacer.reset();
						return;
					}
					scheduleWheelDrain();
				}, WHEEL_DRAIN_INTERVAL_MS);
			}

			term.attachCustomWheelEventHandler((e: WheelEvent) => {
				if (disposed) return false;
				try {
					if (!term.hasMouseTracking()) return false;
					latency.noteWheelEvent();
					const [col, row] = cellCoords(e);
					lastWheelCell = [col, row];

					// Read live so the Settings → Appearance scroll-speed slider
					// takes effect without rebuilding the terminal (cheap cache read).
					const threshold = getScrollThreshold();
					scrollAccumulator += e.deltaY;
					const lines = Math.trunc(scrollAccumulator / threshold);
					if (lines !== 0) {
						scrollAccumulator -= lines * threshold;
						if (lines < 0) markTmuxCopyModeMayBeActive();
						const direction: 1 | -1 = lines < 0 ? -1 : 1;
						// Paced and sent as one write — an unpaced flick overruns the
						// PTY's 1022-byte read window and TUIs paste the sliced tail
						// into their prompt (decision 175). What the pace holds back is
						// queued, not dropped, and drained by the timer above.
						const allowed = wheelPacer.take(
							Math.abs(lines),
							direction,
							performance.now(),
						);
						if (allowed > 0) sgrMouse(direction < 0 ? 64 : 65, col, row, true, allowed);
						latency.noteWheelSent(allowed, wheelPacer.pending());
						scheduleWheelDrain();
					}
					return true;
				} catch { return false; /* disposed */ }
			});

			return () => {
				if (wheelDrainTimer !== null) clearTimeout(wheelDrainTimer);
				wheelDrainTimer = null;
				wheelPacer.reset();
				altClickTarget.removeEventListener("mousedown", onAltClickMove, {
					capture: true,
				});
				canvas.removeEventListener("mousedown", onMouseDown, {
					capture: true,
				});
				canvas.removeEventListener("mousemove", onMouseMove, {
					capture: true,
				});
				document.removeEventListener("mouseup", onMouseUp);
			};
		}

		function setupNativeSelectionClipboardBridge(term: Terminal): () => void {
			let selectionGestureActive = false;

			function onMouseDown(event: MouseEvent) {
				if (disposed) return;
				try {
					const container = containerRef.current;
					const inTerminal = !!container && event.target instanceof Node && container.contains(event.target);
					const shift = event.button === 0 && event.shiftKey;
					shiftSelectBypassRef.current = inTerminal && shift && !tmuxStreamRef.current && term.hasMouseTracking();
					selectionGestureActive = inTerminal && (!term.hasMouseTracking() || shiftSelectBypassRef.current);
					if (selectionGestureActive) selectionQuoteRef.current.press(shift, performance.now());
				} catch {
					selectionGestureActive = false;
					shiftSelectBypassRef.current = false;
				}
			}

			function onMouseUp() {
				if (disposed) return;
				if (!selectionGestureActive) return;
				selectionGestureActive = false;
				const bypass = shiftSelectBypassRef.current;
				shiftSelectBypassRef.current = false;
				selectionQuoteRef.current.release(performance.now());
				queueMicrotask(() => {
					if (disposed) return;
					try {
						const mouseTracking = term.hasMouseTracking();
						if ((mouseTracking && !bypass) || !term.hasSelection()) return;
						const text = term.getSelection();
						if (!text) return;
						copyDiagnosticsRef.current?.markSelection(text.length, mouseTracking);
						if (selectionQuoteRef.current.claim(performance.now())) quoteSelection(text);
						api.request.copyTerminalSelection({
							taskId,
							text,
							mouseTracking,
						}).then(() => {
							// One-time discovery hint: selecting text auto-copies it.
							try {
								if (!localStorage.getItem(TERMINAL_COPY_HINT_SEEN_KEY)) {
									localStorage.setItem(TERMINAL_COPY_HINT_SEEN_KEY, "1");
								toast.info(tRef.current("terminal.copyHint"), { durationMs: 8000, taskId });
								}
							} catch {
								// localStorage unavailable — skip the hint, copy still worked.
							}
						}).catch((err) => {
							logCopyEvent("warn", "backend terminal selection copy failed", {
								len: text.length,
								error: String(err),
							});
						});
					} catch {
						// Selection bridge is best effort; ghostty may be disposed.
					}
				});
			}

			document.addEventListener("mousedown", onMouseDown);
			document.addEventListener("mouseup", onMouseUp);
			return () => {
				document.removeEventListener("mousedown", onMouseDown);
				document.removeEventListener("mouseup", onMouseUp);
			};
		}

		// Strip any remaining OSC 52 sequences (already handled server-side)
		const OSC52_RE =
			/\x1b\]52;[^;]*;[A-Za-z0-9+/=]*(?:\x07|\x1b\\)/g;

		// ── Terminal writes ─────────────────────────────────────────────
		// Deliberately NOT batched into an animation frame, and this is the whole
		// point of the change: ghostty-web's `write()` only parses into WASM and
		// marks rows dirty — painting happens in its own rAF loop — so a batch here
		// coalesces nothing the vendor's loop does not already coalesce, and costs a
		// whole frame. ghostty registers its next-frame callback from INSIDE its own
		// callback, so a write scheduled from a socket message that lands between
		// frames always runs after that frame has already painted, and the bytes wait
		// for the frame after. The batch was inherited from xterm.js, which really did
		// render on write. See decisions/2026/08/19/terminal-latency-unbatch-writes.md.
			/**
			 * Byte/frame bookkeeping for the render guard's diagnostics. Without these a
			 * blank pane cannot be told apart from a pane nothing was sent to — the exact
			 * ambiguity that made the 2026-08-18 14:00 incident unreadable in the log.
			 */
			let socketBytes = 0;
			let socketBatches = 0;
			let lastSocketByteAt = 0;
			let writeErrors = 0;
			let socketErrors = 0;

			function noteSocketBytes(len: number): void {
				socketBytes += len;
				socketBatches += 1;
				lastSocketByteAt = Date.now();
			}
		// Reference to the terminal being written into (set by connectPty)
		let batchTerm: Terminal | null = null;
		// Rewrites SGR colors unreadable on the current background: pale/dim
		// in light mode, too-dark ink in dark mode. See utils/ansi-theme-adapt.ts.
		const themeFilter = createAnsiThemeFilter();

		/**
		 * Hand one chunk straight to ghostty. `fromSocket` separates PTY output from
		 * the resets we write ourselves — only the former proves the canvas is current.
		 *
		 * Callers must concatenate anything that has to land in ONE write (a reset in
		 * front of a replay) before calling, exactly as they did with the old batch.
		 */
		function writeToTerminal(data: string, fromSocket: boolean, holdViewport = false) {
			if (disposed || !batchTerm) return;
			// OSC 8 URIs are unrecoverable from the terminal after the write, so
			// capture them from the raw stream (replays included) before filtering.
			osc8Tracker.feed(data);
			// The filter carries an incomplete CSI across calls, so chunking is safe.
			const batch = themeFilter(data, resolvedThemeRef.current);
			if (!batch) return;
			try {
				const startedAt = performance.now();
				if (holdViewport) {
					holdingViewport = true;
					try { writeHoldingViewport(batchTerm, batch); } finally { holdingViewport = false; }
					publishGhosttyScroll(batchTerm);
				} else batchTerm.write(batch);
				latency.noteWrite(performance.now() - startedAt);
				if (fromSocket) releaseSyncGate();
				// Drop any stale selection left floating over the
				// just-repainted cells when the app owns the screen
				// (alt-screen or primary+mouse-tracking); ghostty-web
				// won't do it on its own.
				if (!searchOwnsSelectionRef.current && !shiftSelectBypassRef.current) clearStaleSelectionOnWrite(batchTerm);
				// ghostty-web never fires onRender, so the write is
				// the "content changed" signal for the link underlines.
				linkUnderlines?.requestRedraw();
			} catch (err) {
				// Used to be swallowed outright to keep analytics from drowning in
				// per-frame exceptions — which also hid the crash that leaves the pane
				// blank for good. Throttled instead of silent, and it now asks for a
				// rebuild: a throw here means ghostty's state, not this chunk, is gone.
				writeErrors += 1;
				if (writeErrors <= 3 || writeErrors % 60 === 0) {
					logDiagnostic("terminal-write", "error", "term.write threw", {
						error: String(err),
						batchLen: batch.length,
						fromSocket,
						writeErrors,
						socketBytes,
						socketBatches,
						liveTerminals: session.liveTerminals,
						trail: trail.format(),
					});
				}
				if (writeErrors === 1) recoverFromRendererCrashRef.current?.("term-write", String(err));
			}
		}

		/** Publish the writer/observer role, and whether the server just refused input. */
		function reportNativeRole(status: NativeViewerStatus): void {
			const previousRole = nativeRoleRef.current;
			const changed = previousRole !== status.role;
			nativeRoleRef.current = status.role;
			onNativeStatusRef.current?.(status);
			if (!changed) return;
			// Becoming the writer: this viewer now OWNS the canonical geometry, so it
			// publishes its own container's size once — but only after the strip above the
			// canvas is gone and layout has settled. Becoming an observer needs no layout
			// pass at all: it adopts the PTY's shape and ignores its own container.
			if (status.role === "writer") refitAfterLayoutRef.current?.();
			else refitRef.current?.();
		}

		/**
		 * tmux: follow the shared size while another viewer owns it; fit our own when we do.
		 * Re-fit NOW, not after layout: the server sends this notice before tmux's redraw
		 * at the new size, and a deferred fit let that redraw land on the old grid.
		 */
		function adoptSharedSizing(notice: SizingNotice): void {
			const previous = sharedSizeRef.current;
			sharedSizeRef.current = notice;
			const roleChanged = previous?.sizing !== notice.sizing;
			if (roleChanged || previous.cols !== notice.cols || previous.rows !== notice.rows) refitRef.current?.();
			if (roleChanged) setSizedElsewhere(!notice.sizing);
		}

		/** Follow the writer's PTY shape; a writer keeps fitting its own container. */
		function adoptPtyGeometry(cols?: number, rows?: number): void {
			if (!cols || !rows) return;
			const previous = ptyGeometryRef.current;
			if (previous?.cols === cols && previous.rows === rows) return;
			ptyGeometryRef.current = { cols, rows };
			refitRef.current?.();
		}

		/**
		 * Apply one native-stream frame. `attach` either continues this viewer's
		 * stream (resumed — write the delta straight on) or replaces the screen, in
		 * which case the terminal is reset FIRST so a rebuilt screen can never be
		 * printed underneath the stale one.
		 */
		function handleNativeFrame(header: NativeStreamHeader, payload: string): void {
			if (header.t === "role") {
				if (header.pathShell) pathShellRef.current = header.pathShell;
				reportNativeRole({
					role: header.role,
					refused: header.refused === true,
					writerAttached: header.writerAttached,
					refusedReason: header.refusedReason,
				});
				adoptPtyGeometry(header.cols, header.rows);
				return;
			}
			let reset = "";
			if (header.t === "attach") {
				pathShellRef.current = header.pathShell ?? "unknown";
				nativeSeqRef.current = header.seq;
				// A resumed attach can carry an empty delta — the screen is already
				// correct, so the gate has to lift here rather than wait for output.
				if (header.resumed && !payload) releaseSyncGate();
				reportNativeRole({ role: header.role, refused: false, writerAttached: header.writerAttached });
				adoptPtyGeometry(header.cols, header.rows);
				// RIS in the SAME batch as the replay, so the screen is replaced in one
				// write instead of briefly showing an empty terminal.
				if (!header.resumed) reset = "\x1bc";
			} else if (header.t === "o") {
				nativeSeqRef.current = header.seq;
			} else {
				return;
			}
			const cleaned = payload.replace(OSC52_RE, "");
			// RIS and the replay travel as one string so the screen is replaced in a
			// single write — see the reset comment above.
			// A reset replaces the screen, so only a continuing stream keeps the reader in history.
			if (reset || cleaned) writeToTerminal(reset + cleaned, true, !reset);
		}

		function noteTmuxStream() {
			// A remount can inherit copy-mode without a local wheel/drag gesture.
			if (!tmuxStreamRef.current) tmuxCopyModeMayBeActiveRef.current = true;
			tmuxStreamRef.current = true;
		}

		function connectPty(term: Terminal, fit: FitAddon) {
			if (disposed || ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
			if (reconnectTimer !== null) {
				clearTimeout(reconnectTimer);
				reconnectTimer = null;
			}
			batchTerm = term;
			// Every socket refills the canvas, so every socket gets its own gate: a
			// resume after backgrounding reattaches to the screen it left behind.
			armSyncGate();
			// A freshly constructed ghostty-web terminal paints the screen the PREVIOUS
			// one held — new Terminal, new canvas node, same leftover pixels — so task B
			// showed task A's output until B's own redraw landed. RIS through the batched
			// write path, which is what actually repaints. Skipped on a native resume:
			// there the server sends a delta that expects the screen it left behind.
			//
			// ONCE PER TERMINAL, never per socket: leftover pixels are a property of
			// constructing a Terminal, and a reconnect (resume from background, socket
			// churn) reuses the same one. Resetting it on every reconnect is what
			// started killing panes on 2026-08-15 — see the decision record
			// reset-the-terminal-once-not-every-reconnect.
			if (nativeSeqRef.current === null && !screenResetForThisTerminal) {
				screenResetForThisTerminal = true;
				writeToTerminal("\x1bc", false);
			}
			debugLog("terminal", "[TerminalView] Creating WebSocket connection to", diagnosticPtyUrl);
			let socket: WebSocket;
			try {
				socket = new WebSocket(ptyUrlWithSince(ptyUrl, nativeSeqRef.current));
			} catch (err) {
				console.error("[TerminalView] WebSocket constructor FAILED:", err);
				console.error("[TerminalView] URL was:", diagnosticPtyUrl);
				schedulePtyReconnect(term, fit);
				return;
			}
			ws = socket;
			wsRef.current = ws;
			debugLog("terminal", "[TerminalView] WebSocket created, readyState:", ws.readyState);

			socket.onopen = () => {
				if (socket !== ws) return;
				debugLog("terminal", "[TerminalView] WebSocket OPEN");
				if (disposed) return;
				reconnectAttempt = 0;
				const dims = fit.proposeDimensions();
				debugLog("terminal", "[TerminalView] Proposed dimensions:", dims);
				if (dims) {
					socket.send(encodeResizeSequence(dims.cols, dims.rows));
				}
				// Connecting alone never takes the shared size: only a viewer the user
				// is looking at right now does, and a backgrounded one opts out.
				if (document.visibilityState === "hidden") socket.send(encodeViewerSignal("hidden"));
				else if (document.hasFocus()) socket.send(encodeViewerSignal("active"));
			};

			socket.onmessage = (event) => {
				if (socket !== ws) return;
				if (disposed) return;
				streamedSinceReregister = true;
				try {
					latency.noteOutput();
					if (typeof event.data === "string") {
						if (isSizingNotice(event.data)) {
							const notice = parseSizingNotice(event.data);
							if (notice) adoptSharedSizing(notice);
							return;
						}
						// A native session frames every message with a watermark header; a
						// tmux session sends bare terminal text and never enters this branch.
						const native = decodeNativeStreamMessage(event.data);
						if (native) {
							handleNativeFrame(native.header, native.payload);
							return;
						}
						noteTmuxStream();
						const cleaned = event.data.replace(OSC52_RE, "");
						if (cleaned) {
							noteSocketBytes(cleaned.length);
							latency.noteBytes(cleaned.length);
							writeToTerminal(cleaned, true);
						}
					} else {
						// Binary data — decode, then write on the same path as text
						noteTmuxStream();
						const str = new TextDecoder().decode(new Uint8Array(event.data));
						if (str) {
							noteSocketBytes(str.length);
							latency.noteBytes(str.length);
							writeToTerminal(str, true);
						}
					}
				} catch (err) {
					// Same trade as the write batch above: throttled instead of silent, so a
					// crash on the receiving path stops being invisible.
					socketErrors += 1;
					if (socketErrors <= 3 || socketErrors % 60 === 0) {
						logDiagnostic("terminal-socket", "error", "socket message handling threw", {
							error: String(err),
							socketErrors,
							socketBytes,
							trail: trail.format(),
						});
					}
				}
			};

			socket.onclose = (event) => {
				if (socket !== ws) return;
				ws = null;
				wsRef.current = null;
				console.warn("[TerminalView] WebSocket CLOSED", {
					code: event.code,
					reason: event.reason,
					wasClean: event.wasClean,
				});
				if (disposed) return;
				// A socket that will never deliver a redraw must not leave the canvas
				// blurred behind a "syncing" label that can no longer come true.
				if (event.code === 1000 || isFinalPtyCloseCode(event.code)) releaseSyncGate();
				if (event.code === 1000 && event.wasClean) {
					try { term.writeln("\r\n\x1b[2m[session ended]\x1b[0m"); } catch { /* disposed */ }
					return;
				}
				const reregister = onSessionUnknownRef.current;
				if (event.code === PTY_WS_CLOSE.UNKNOWN_SESSION && streamedSinceReregister && reregister) {
					streamedSinceReregister = false;
					const refused = () => { if (!disposed) refuseSession(term, event.reason); };
					void reregister().then((ok) => {
						if (!ok) refused();
						else if (!disposed) connectPty(term, fit);
					}, refused);
					return;
				}
				if (isFinalPtyCloseCode(event.code)) {
					refuseSession(term, event.reason);
					return;
				}
				schedulePtyReconnect(term, fit);
			};

			socket.onerror = (event) => {
				if (socket !== ws) return;
				console.error("[TerminalView] WebSocket ERROR", event);
			};

			if (!terminalInputBound) termSubs.push(
				term.onData((data) => {
					const send = () => {
						if (disposed || ws?.readyState !== WebSocket.OPEN) return;
						latency.noteInput(data);
						ws.send(data);
					};
					// A mouse report is not typing; a terminal reply fires inside a write, which restores the view.
					if (!data.startsWith("\x1b[<")) followLiveOutput();
					// Only a key/paste starts cancellation; replies and mouse reports keep history.
					if (copyModeExitRef.current) void copyModeExitRef.current.then(send);
					else send();
				}),
				term.onResize(({ cols, rows }) => {
					if (disposed) return;
					// A follower's grid is the shared size, not its own; refit reports that.
					if (sharedSizeRef.current?.sizing === false) return;
					if (ws?.readyState === WebSocket.OPEN) {
						ws.send(encodeResizeSequence(cols, rows));
					}
				}),
			);
			terminalInputBound = true;
		}

		function refuseSession(term: Terminal, closeReason: string): void {
			const reason = closeReason || "rejected by the app";
			const owner = onSessionLostRef.current;
			if (owner) {
				owner(reason);
				return;
			}
			try { term.writeln(`\r\n\x1b[2m[no terminal session — ${reason}]\x1b[0m`); } catch { /* disposed */ }
		}

		function schedulePtyReconnect(term: Terminal, fit: FitAddon): void {
			if (disposed || reconnectTimer !== null) return;
			if (typeof navigator !== "undefined" && navigator.onLine === false) return;
			const delayMs = Math.min(1_000 * 2 ** reconnectAttempt, 15_000);
			reconnectAttempt += 1;
			reconnectTimer = setTimeout(() => {
				reconnectTimer = null;
				connectPty(term, fit);
			}, delayMs);
		}

		function reconnectPtyOnResume(event: Event): void {
			if (disposed) return;
			if (document.visibilityState === "hidden") {
				wasHidden = true;
				trail.note("hidden");
				return;
			}
			// "Lost the terminal after the machine woke up" is the other half of the
			// report, and a wake arrives here as a long stretch spent hidden.
			if (wasHidden) trail.note("visible", event.type);
			const term = termRef.current;
			const fit = fitAddonRef.current;
			if (!term || !fit) return;
			const returnedFromBackground = wasHidden;
			wasHidden = false;
			// Ignore the non-persisted pageshow fired during initial page load. A
			// persisted pageshow is a bfcache resume and must replace the socket.
			if (event.type === "pageshow" && !(event as PageTransitionEvent).persisted && !returnedFromBackground) return;
			if (ws?.readyState === WebSocket.OPEN && event.type === "visibilitychange" && !returnedFromBackground) return;
			// Mobile browsers can suspend a socket while it is CONNECTING and never
			// emit its eventual close; an OPEN socket can be stale for the same reason.
			// Foregrounding explicitly replaces either state.
			const stale = ws;
			ws = null;
			wsRef.current = null;
			try { stale?.close(); } catch { /* already closed */ }
			connectPty(term, fit);
		}

		document.addEventListener("visibilitychange", reconnectPtyOnResume);
		window.addEventListener("pageshow", reconnectPtyOnResume);
		window.addEventListener("online", reconnectPtyOnResume);

		// setup() is called after font preload above — not here directly

		return () => {
			debugLog("terminal", "[TerminalView] Cleanup (unmount/re-render)", { taskId: taskId.slice(0, 8) });
			// term.dispose() and fitAddon.dispose() are synchronous, so a slow one blocks
			// the renderer for its whole duration. A duration logged afterwards can only
			// describe a cleanup that FINISHED, so a permanent hang would leave no trace
			// at all — hence a marker before it starts as well. A "started" line with no
			// matching "finished" line is the signature of a teardown that never
			// returned (seq 1407).
			const disposeStartedAt = performance.now();
			// Dispatched BEFORE any synchronous dispose runs, so a teardown that never
			// returns still leaves a "started" line with no matching "finished" — the
			// only evidence a permanent hang can produce. Console AND the durable sink:
			// the console does not survive a restart, and the sink does not survive a
			// dead bridge (decision 199).
			debugLog("terminal", "[TerminalView] cleanup started", { taskId: taskId.slice(0, 8) });
			// info, not debug: prod/staging/canary run the logger at a minimum of info,
			// so a debug line never reaches the file and the marker would not be durable.
			logDiagnostic("terminal-dispose", "info", "cleanup started");
			disposed = true;
			if (countedLive) {
				countedLive = false;
				session.liveTerminals = Math.max(0, session.liveTerminals - 1);
			}
			document.removeEventListener("visibilitychange", reconnectPtyOnResume);
			window.removeEventListener("pageshow", reconnectPtyOnResume);
			window.removeEventListener("online", reconnectPtyOnResume);
			if (reconnectTimer !== null) clearTimeout(reconnectTimer);
			if (refitTimer !== null) clearTimeout(refitTimer);
			// Writes are synchronous now, so nothing can be in flight — `disposed`
			// alone stops any later chunk from reaching a torn-down terminal.
			unregisterLatency();
			latency.dispose();
			copyDiagnosticsRef.current?.dispose();
			copyDiagnosticsRef.current = null;
			renderGuardRef.current?.dispose();
			renderGuardRef.current = null;
			// Before the cursor gate it wraps: restoring the gate first would drop it.
			historyFrameSkipRef.current?.dispose();
			historyFrameSkipRef.current = null;
			cursorGateRef.current?.dispose();
			cursorGateRef.current = null;
			// Before the cell fit: this wrapper sits on top of it, and restoring the
			// inner one first would drop this one on the floor.
			glyphAtlasRef.current?.dispose();
			glyphAtlasRef.current = null;
			glyphFitRef.current?.dispose();
			glyphFitRef.current = null;
			nativeTextRef.current?.dispose();
			nativeTextRef.current = null;
			cellLineBoxRef.current?.dispose();
			cellLineBoxRef.current = null;
			layoutObserver?.disconnect();
			mouseCleanup?.();
			linkUnderlines?.dispose();
			linkUnderlines = null;
			terminalLinks?.dispose();
			terminalLinks = null;
			osc8Tracker.dispose();
			nativeSelectionClipboardCleanup?.();
			// Dispose terminal event subscriptions (onData, onResize) before
			// closing the WebSocket or disposing the terminal to prevent
			// callbacks from firing on a disposed terminal.
			for (const sub of termSubs) {
				try { sub.dispose(); } catch { /* already disposed */ }
			}
			termSubs.length = 0;
			// Neutralize WS handlers before closing to prevent callbacks
			// from firing on a disposed terminal (race condition: close
			// handshake is async, messages can still arrive).
			if (ws) {
				ws.onopen = null;
				ws.onmessage = null;
				ws.onclose = null;
				ws.onerror = null;
			}
			try {
				ws?.close();
			} catch (err) {
				console.error("[TerminalView] ws.close() failed during cleanup:", err);
			}
			wsRef.current = null;
			try {
				fitAddon?.dispose();
			} catch (err) {
				console.error("[TerminalView] fitAddon.dispose() failed:", err);
			}
			fitAddonRef.current = null;
			if (termRef.current) {
				try {
					termRef.current.dispose();
				} catch (err) {
					console.error("[TerminalView] term.dispose() failed:", err);
				}
				termRef.current = null;
			}
			const disposeMs = Math.round(performance.now() - disposeStartedAt);
			debugLog("terminal", "[TerminalView] cleanup finished", { taskId: taskId.slice(0, 8), disposeMs });
			logDiagnostic("terminal-dispose", "info", "cleanup finished", { disposeMs });
			if (disposeMs >= TERMINAL_DISPOSE_BUDGET_MS) {
				console.warn("[TerminalView] cleanup exceeded its budget", {
					taskId: taskId.slice(0, 8),
					disposeMs,
					budgetMs: TERMINAL_DISPOSE_BUDGET_MS,
				});
				logDiagnostic("terminal-dispose", "warn", "cleanup exceeded its budget", {
					disposeMs,
					budgetMs: TERMINAL_DISPOSE_BUDGET_MS,
				});
			}
		};
	}, [ptyUrl, taskId, terminalGeneration]);

	useEffect(() => {
		try {
			if (termRef.current) {
				termRef.current.options.theme =
					terminalThemeFor(resolvedTheme);
			}
		} catch { /* disposed */ }
	}, [resolvedTheme, paletteKey]);

	// Keep the cursor in sync with where input actually goes: focus moving to the
	// artifact iframe, another pane, or another app must take the cursor with it.
	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		const sync = () => cursorGateRef.current?.setCursorVisible(inputReachesTerminal());
		// focusout fires BEFORE the next element takes focus, and hopping between
		// the container and its own hidden textarea fires it too — so re-read
		// activeElement a frame later, once focus has settled.
		let frame = 0;
		const syncNextFrame = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(sync);
		};
		const onWindowFocus = () => {
			if (tmuxStreamRef.current) tmuxCopyModeMayBeActiveRef.current = true;
			windowFocusedRef.current = true;
			sync();
		};
		const onWindowBlur = () => {
			windowFocusedRef.current = false;
			sync();
		};

		sync();
		container.addEventListener("focusin", sync);
		container.addEventListener("focusout", syncNextFrame);
		window.addEventListener("focus", onWindowFocus);
		window.addEventListener("blur", onWindowBlur);
		return () => {
			cancelAnimationFrame(frame);
			container.removeEventListener("focusin", sync);
			container.removeEventListener("focusout", syncNextFrame);
			window.removeEventListener("focus", onWindowFocus);
			window.removeEventListener("blur", onWindowBlur);
		};
	}, [touchComposeMode]);

	// When the user starts typing printable characters but nothing has focus
	// (activeElement === body), steal focus to the terminal and forward the key.
	// This handles the case where clicking a kanban card removes terminal focus
	// and the user immediately starts typing without clicking the terminal first.
	useEffect(() => {
		function handleKeydown(e: KeyboardEvent) {
			const active = document.activeElement;
			if (active && active !== document.body) return;
			if (containerRef.current?.closest("[inert]")) return;
			const optionChar = getOptionCharacter(e);
			if (optionChar === null) {
				if (e.ctrlKey || e.altKey || e.metaKey) return;
				if (e.key.length !== 1) return;
			}
			const char = optionChar ?? e.key;
			const term = termRef.current;
			if (!term) return;
			// onData holds the key until a copy-mode exit this starts has reached tmux.
			if (tmuxStreamRef.current) prepareInputForHistory(optionChar !== null ? true : keyTypesText(e));
			try {
				term.focus();
				term.input(char, true);
			} catch { /* disposed */ }
			e.preventDefault();
		}
		document.addEventListener("keydown", handleKeydown);
		return () => document.removeEventListener("keydown", handleKeydown);
	}, [prepareInputForHistory]);

	useEffect(() => {
		function handleTerminalCopyShortcut(e: KeyboardEvent) {
			const container = containerRef.current;
			const term = termRef.current;
			if (!container || !term) return;
			if (!container.contains(document.activeElement) && document.activeElement !== container) return;
			if (!e.metaKey || e.code !== "KeyC") return;
			try {
				const hasSelection = term.hasSelection();
				const selectionLength = hasSelection ? term.getSelection().length : 0;
				// TEMP DIAGNOSTIC: distinguish manual Cmd+C from auto-copy-on-selection.
				logCopyEvent("info", "cmd+c detected in terminal", {
					selectionLen: selectionLength,
					mouseTracking: term.hasMouseTracking(),
				});
				if (hasSelection) {
					copyDiagnosticsRef.current?.markShortcutCopy(selectionLength, term.hasMouseTracking());
				}
			} catch {
				// Best effort diagnostics only.
			}
		}

		window.addEventListener("keydown", handleTerminalCopyShortcut, { capture: true });
		return () => window.removeEventListener("keydown", handleTerminalCopyShortcut, { capture: true });
	}, [taskId]);

	// Pane shortcuts (⌘D / ⌘⇧D / ⌘W / ⌘T / ⌘⌥+arrows / tmux prefix), rebindable via the keymap registry.
	// Capture phase so ghostty-web can't swallow the events, and gated on focus
	// being inside THIS terminal — these combos are only ours while a terminal has
	// focus, which is what lets them share keys with app-level shortcuts.
	useEffect(() => {
		function handleKeydown(e: KeyboardEvent) {
			const container = containerRef.current;
			if (!container) return;
			if (!container.contains(document.activeElement) && document.activeElement !== container) return;

			// `typing: false` — focus IS a terminal here, and that is exactly where
			// these must fire; the flag only exists to protect bare-key bindings.
			// `terminal: true` is NOT relaxed: it is what keeps a plain Ctrl combo
			// (^D, ^W) with the shell, which is why these defaults sit on Ctrl+Shift
			// off macOS.
			const ctx = { typing: false, terminal: true };
			const fire = (run: () => void) => {
				e.preventDefault();
				e.stopPropagation();
				run();
			};
			const pane = (action: TaskPaneAction) =>
				fire(() => void runPaneAction(taskId, action).catch(() => {}));

			if (matchesShortcut(e, "pane-close", ctx)) fire(() => void closeFocusedPane(taskId).catch(() => {}));
			else if (matchesShortcut(e, "pane-split-vertical", ctx)) pane({ kind: "splitV" });
			else if (matchesShortcut(e, "pane-split-horizontal", ctx)) pane({ kind: "splitH" });
			else if (matchesShortcut(e, "pane-zoom", ctx)) pane({ kind: "zoom", mode: "toggle" });
			else if (matchesShortcut(e, "pane-swap-next", ctx)) pane({ kind: "swapStep", step: "next" });
			else if (matchesShortcut(e, "pane-swap-prev", ctx)) pane({ kind: "swapStep", step: "prev" });
			else if (matchesShortcut(e, "tmux-new-window", ctx)) {
				fire(() => void openTmuxWindow(taskId));
			}
			// Only a tmux session has a prefix; on native the key stays with the page.
			else if (tmuxStreamRef.current && matchesShortcut(e, "tmux-prefix", ctx)) {
				fire(() => {
					if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(TMUX_PREFIX);
				});
			}
			else {
				const direction = PANE_FOCUS_SHORTCUTS.find(([id]) => matchesShortcut(e, id, ctx))?.[1];
				if (!direction) return;
				const moveNative = onFocusDirectionRef.current;
				if (moveNative) fire(() => moveNative(direction));
				else pane({ kind: "focusDirection", direction });
			}
		}
		window.addEventListener("keydown", handleKeydown, { capture: true });
		return () => window.removeEventListener("keydown", handleKeydown, { capture: true });
	}, [taskId]);

	// ⌘F (Ctrl+Shift+F elsewhere) — search the terminal (tmux copy-mode, or the ghostty buffer on native).
	// Capture phase so ghostty can't swallow it; gated on focus being inside
	// this terminal (or its search bar) so the browser's native find keeps
	// working everywhere else in remote mode. The combo comes from the registry
	// (`terminal-search`) — plain Ctrl+F is readline's forward-char and must
	// reach the shell.
	useEffect(() => {
		function handleSearchShortcut(e: KeyboardEvent) {
			if (!matchesShortcut(e, "terminal-search", { typing: false, terminal: true })) return;
			const wrapper = wrapperRef.current;
			if (!wrapper) return;
			if (!wrapper.contains(document.activeElement)) return;
			e.preventDefault();
			e.stopPropagation();
			// A native task never falls back to tmux copy-mode: no terminal yet, no bar.
			if (native && !termRef.current) return;
			if (!searchBarRef.current) setSearchTerm(native ? termRef.current : null);
			setSearchOpen(true);
			// Already open → re-focus the input and select the query for retyping.
			searchBarRef.current?.focusInput();
		}
		window.addEventListener("keydown", handleSearchShortcut, { capture: true });
		return () => window.removeEventListener("keydown", handleSearchShortcut, { capture: true });
	}, [native]);

	function closeSearch() {
		setSearchOpen(false);
		setSearchTerm(null);
		setSearchPaneId(null);
		try { termRef.current?.focus(); } catch { /* disposed */ }
	}

	// Frame the searched pane. Fetch the tmux layout once the search resolves a
	// pane (and again if it re-resolves), map that pane's cells to a %-rect over
	// the canvas, and draw a frame — but only when its window has ≥2 panes, so a
	// plain single-pane terminal never gets a redundant border. %-based, so app
	// zoom / resize need no recompute (only a tmux split change would, which is
	// rare mid-search).
	useEffect(() => {
		if (!searchOpen || !searchPaneId) {
			setSearchPaneRect(null);
			return;
		}
		let cancelled = false;
		api.request
			.tmuxLayout({ taskId })
			.then((layout) => {
				if (!cancelled) setSearchPaneRect(paneHighlightRect(layout, searchPaneId));
			})
			.catch(() => {
				if (!cancelled) setSearchPaneRect(null);
			});
		return () => { cancelled = true; };
	}, [searchOpen, searchPaneId, taskId]);

	// Typing in, clicking or focusing this viewer makes it the one the shared
	// terminal is sized for (tmux; the server ignores this on native).
	useEffect(() => {
		const container = containerRef.current;
		const onFocus = () => sendViewerSignal("active");
		window.addEventListener("focus", onFocus);
		container?.addEventListener("pointerdown", noteViewerActivity, true);
		container?.addEventListener("keydown", noteViewerActivity, true);
		return () => {
			window.removeEventListener("focus", onFocus);
			container?.removeEventListener("pointerdown", noteViewerActivity, true);
			container?.removeEventListener("keydown", noteViewerActivity, true);
		};
	}, [sendViewerSignal, noteViewerActivity]);

	// Refresh a returning viewer without making inline agents reflow their history.
	useEffect(() => {
		function onVisibilityChange() {
			if (document.hidden) {
				sendViewerSignal("hidden");
				return;
			}
			// Before the size report, so the PTY is already sized for us when it repaints.
			sendViewerSignal("active");
			const ws = wsRef.current;
			const term = termRef.current;
			const fit = fitAddonRef.current;
			if (!ws || ws.readyState !== WebSocket.OPEN || !term || !fit) return;

			let dims: { cols: number; rows: number } | undefined;
			try { dims = fit.proposeDimensions(); } catch { return; /* disposed */ }
			if (!dims) return;

			ws.send(encodeResizeSequence(dims.cols, dims.rows));
		}

		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => document.removeEventListener("visibilitychange", onVisibilityChange);
	}, [sendViewerSignal]);

	// Scale terminal font size with app zoom level.
	// Font-size scaling (not CSS zoom) is used for the app, so canvas isn't
	// bitmap-scaled — we just adjust the terminal's own fontSize.
	// Initial size is set at Terminal construction; this handles live changes.
	useEffect(() => {
		function onZoomChanged(e: Event) {
			const term = termRef.current;
			if (term) {
				try {
					term.options.fontSize = scaledTerminalFontSize((e as CustomEvent).detail);
					// refit, never fitAddon.fit(): it reports through term.onResize, which a
					// follower suppresses, and it fits a follower/observer to its own container.
					refitAfterLayoutRef.current?.();
				} catch { /* disposed */ }
			}
		}
		window.addEventListener(ZOOM_CHANGED_EVENT, onZoomChanged);
		return () => window.removeEventListener(ZOOM_CHANGED_EVENT, onZoomChanged);
	}, []);

	// Apply a Settings → Terminal font change live, on every open terminal. The font
	// must be loaded before ghostty measures it, or the cell metrics come out of the
	// fallback and the grid is wrong until the next reopen.
	useEffect(() => {
		function onFontChanged(e: Event) {
			const { size, stack } = (e as CustomEvent<{ size: number; stack: string }>).detail;
			const apply = () => {
				const term = termRef.current;
				if (!term) return;
				try {
					// Read the live stack, not the one this event carried: two quick picks
					// race on `document.fonts.load`, and the slower load resolving last
					// would otherwise re-apply the font the user already moved off.
					term.options.fontFamily = terminalFontStack();
					term.options.fontSize = scaledTerminalFontSize();
					refitAfterLayoutRef.current?.();
				} catch { /* disposed */ }
			};
			Promise.all([
				document.fonts.load(`${size}px ${stack}`),
				prepareTerminalFontRasterizer(stack),
			]).then(apply).catch(apply);
		}
		window.addEventListener(TERMINAL_FONT_CHANGED_EVENT, onFontChanged);
		return () => window.removeEventListener(TERMINAL_FONT_CHANGED_EVENT, onFontChanged);
	}, []);

	// Apply the BiDi setting live: install or restore the visual-order view and
	// repaint every row, so already-printed output flips without reopening the task.
	useEffect(() => {
		function onBidiChanged(e: Event) {
			const term = termRef.current;
			const renderer = term?.renderer;
			if (!term || !renderer) return;
			try {
				if ((e as CustomEvent<boolean>).detail) installBidiRender(renderer);
				else uninstallBidiRender(renderer);
				if (term.wasmTerm) {
					// Opacity 0 keeps the scrollbar from flashing on a forced frame.
					renderer.render(term.wasmTerm, true, term.viewportY, term, 0);
				}
			} catch { /* disposed */ }
		}
		window.addEventListener(TERMINAL_BIDI_CHANGED_EVENT, onBidiChanged);
		return () => window.removeEventListener(TERMINAL_BIDI_CHANGED_EVENT, onBidiChanged);
	}, []);

	// Intercept ALL paste events: images / large text blocks are saved to disk and
	// their path injected into the PTY; ordinary text goes through pasteIntoTerminal()
	// (bracketed, CR-normalized) — never ghostty's raw container handler.
	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;

		function sendPathToPty(...paths: string[]) {
			if (wsRef.current?.readyState === WebSocket.OPEN) {
				const escaped = terminalPaths(paths, pathShellRef.current, t, taskId);
				if (escaped.length) sendPlacedInput(escaped.join(" "));
			}
			try { termRef.current?.focus(); } catch { /* disposed */ }
		}

		function onPaste(e: ClipboardEvent) {
			const clip = e.clipboardData;
			const text = clip?.getData("text/plain") ?? "";

			// Attachments (images / large text) need a project to upload into.
			if (projectId) {
				// The paste event's own files are the reliable source: the webview hands
				// over real PNG bytes for a clipboard bitmap. The host-clipboard RPC below
				// is the fallback — on Windows it returns raw DIB bytes, and in remote mode
				// it reads the app host's clipboard rather than the user's device.
				// Files copied in Finder come without text and are uploaded like a drop.
				const pastedFiles = !text && clip?.files?.length ? Array.from(clip.files) : imageFilesFromClipboard(clip);
				if (pastedFiles.length > 0) {
					e.preventDefault();
					e.stopImmediatePropagation();
					let failed = false;
					// Per file, like a drop: a copied folder cannot be read, but the files beside it still land.
					void Promise.all(pastedFiles.map((f) => uploadDroppedFile(projectId, f).catch((err) => {
						failed = true;
						console.error(`[TerminalView] Paste upload failed for "${f.name}":`, err);
						toast.error(t("fileDrop.uploadFailed", { error: String(err instanceof Error ? err.message : err) }), { taskId });
						return null;
					}))).then((paths) => {
						const uploaded = paths.filter((p): p is string => Boolean(p));
						if (uploaded.length > 0) sendPathToPty(...uploaded);
						else if (!failed && pastedFiles.every((f) => f.type.startsWith("image/"))) toast.error(t("imagePaste.failed"), { taskId });
					});
					return;
				}

				let hasImage = false;
				const items = clip?.items;
				if (items) {
					for (let i = 0; i < items.length; i++) {
						if (items[i].type.startsWith("image/")) {
							hasImage = true;
							break;
						}
					}
				}

				if (hasImage) {
					e.preventDefault();
					e.stopImmediatePropagation();
					api.request.pasteClipboardImage({ projectId }).then((result) => {
						if (result) sendPathToPty(result.path);
						else toast.error(t("imagePaste.failed"), { taskId });
					}).catch((err) => {
						console.error("[TerminalView] Image paste failed:", err);
						toast.error(t("imagePaste.failed"), { taskId });
					});
					return;
				}

				if (shouldReadHostClipboardImage(e)) {
					e.preventDefault();
					e.stopImmediatePropagation();
					void readHostClipboardImage(projectId).then((result) => {
						if (result.kind === "image") sendPathToPty(result.path);
						else if (result.kind !== "none") {
							console.error("[TerminalView] Host clipboard image paste failed:", result);
							toast.error(t("imagePaste.failed"), { taskId });
						}
					});
					return;
				}

				// Large text paste → save to a .txt file and inject its path instead of
				// streaming the whole block into the PTY.
				if (isLargeTextPaste(text)) {
					e.preventDefault();
					e.stopImmediatePropagation();
					uploadPastedText(projectId, text).then((path) => {
						if (path) sendPathToPty(path);
					}).catch((err) => {
						console.error("[TerminalView] Large text paste failed:", err);
					});
					return;
				}
			}

			// Ordinary text paste: route it through ghostty's bracketed paste
			// explicitly. ghostty-web has TWO paste handlers — the textarea one wraps
			// in DEC 2004, but the container one (hit when term.focus() puts focus on
			// the contenteditable div, i.e. desktop/remote) sends the raw clipboard
			// bytes. Raw CRLF/LF then submits after the first line. We register this
			// listener before ghostty's, so stopImmediatePropagation() pre-empts both
			// of its handlers and gives one deterministic, bracketed path.
			if (!text) return;
			// Check the terminal BEFORE swallowing the event: during PTY
			// recreation termRef is briefly null while this listener is still
			// attached. Suppressing then bailing would silently drop the paste —
			// leave it for whatever handler is present instead.
			const term = termRef.current;
			if (!term) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			const paste = () => {
				try { pasteIntoTerminal(term, normalizePastedText(text), tmuxStreamRef.current); }
				catch { /* disposed mid-paste */ }
			};
			if (copyModePending()) void exitCopyModeIfNeeded().then(paste);
			else paste();
		}

		container.addEventListener("paste", onPaste, { capture: true });
		return () => container.removeEventListener("paste", onPaste, { capture: true });
	}, [projectId, taskId, t, copyModePending, exitCopyModeIfNeeded, sendPlacedInput]);

	// The handle is made once at mount; the drop must see the current props and translator.
	const dropFilesRef = useRef(dropFiles);
	dropFilesRef.current = dropFiles;

	function handleDragOver(e: React.DragEvent<HTMLDivElement>) {
		e.preventDefault();
		e.stopPropagation();
	}

	async function handleDrop(e: React.DragEvent<HTMLDivElement>) {
		e.preventDefault();
		e.stopPropagation();
		await dropFiles(Array.from(e.dataTransfer.files));
	}

	async function dropFiles(files: File[]) {
		if (files.length === 0) return;

		const dropped = await Promise.all(files.map((file) => uploadOrHostPath(projectId, file, true, t, taskId)));
		const uploaded = dropped.flatMap((file) => file.kind === "uploaded" ? [file.path] : []);
		const quoted = terminalPaths(uploaded, pathShellRef.current, t, taskId);
		let index = 0;
		const text = dropped.flatMap((file) => {
			if (file.kind === "host") return [file.path]; // Already quoted by the macOS pasteboard fallback.
			return file.kind === "uploaded" && quoted.length ? [quoted[index++]] : [];
		}).join(" ");

		if (!text) {
			try { termRef.current?.focus(); } catch { /* disposed */ }
			return;
		}

		if (wsRef.current?.readyState === WebSocket.OPEN) {
			const cursor = termRef.current?.buffer?.active;
			const line = cursor?.getLine?.((cursor.baseY ?? 0) + (cursor.cursorY ?? 0));
			sendPlacedInput(spaceDroppedPaths(text, line, cursor?.cursorX ?? 0));
		}
		try { termRef.current?.focus(); } catch { /* disposed */ }
	}

	const termBg = terminalThemeFor(resolvedTheme).background;

	// The gate starts raised in remote mode, before any socket exists, so its
	// deadline starts with the mount: a setup that never reaches connectPty must
	// not leave the canvas blurred forever.
	useEffect(() => {
		armSyncGate();
		return clearSyncGateTimer;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	/** Capture phase: the canvas mouse reporter stops this press before it would bubble here. */
	function handleTerminalPress(event: React.MouseEvent<HTMLDivElement>) {
		if (event.button !== 0) return;
		const now = Date.now();
		pressContinuesMultiClickRef.current = now - lastPressAtRef.current <= TMUX_MULTI_CLICK_MS;
		lastPressAtRef.current = now;
		cancelClickExit();
	}

	function handleTerminalClick(event: React.MouseEvent<HTMLDivElement>) {
		try { termRef.current?.focus(); } catch { /* disposed */ }
		if (touchComposeModeRef.current) return;
		if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

		// A browser may emit click after a drag. Keep the copy-mode viewport for
		// that gesture; only the next distinct plain click means "resume input".
		if (mouseGestureDraggedRef.current) {
			mouseGestureDraggedRef.current = false;
			return;
		}
		// tmux may still turn this press into a double- or triple-click selection, which has
		// to find the pane in history: only a click that stays single resumes live input.
		if (pressContinuesMultiClickRef.current || !copyModePending()) return;
		const wait = lastPressAtRef.current + TMUX_MULTI_CLICK_MS - Date.now();
		if (wait <= 0) {
			void exitCopyModeIfNeeded();
			return;
		}
		clickExitTimerRef.current = setTimeout(() => {
			clickExitTimerRef.current = null;
			void exitCopyModeIfNeeded();
		}, wait);
	}

	return (
		<div
			ref={wrapperRef}
			className="relative w-full h-full min-h-0 overflow-hidden"
		>
			{sizedElsewhere && <SharedSizeNotice onFitHere={() => sendViewerSignal("active")} />}
			<div
				ref={containerRef}
				className="w-full h-full overflow-hidden"
				data-terminal="true"
				// ghostty-web makes this element contenteditable; WebKit then paints its native
				// caret beside the canvas — a full-height blinking accent line (#2124).
				style={{ backgroundColor: termBg, caretColor: "transparent" }}
				onMouseDownCapture={handleTerminalPress}
				onClick={handleTerminalClick}
				onContextMenu={(e) => e.preventDefault()}
				onDragOver={handleDragOver}
				onDrop={handleDrop}
			/>
			{syncing && (
				<div
					data-testid="terminal-sync-gate"
					role="status"
					aria-live="polite"
					aria-busy="true"
					// Never blocks input: typing goes to the container underneath, and a
					// click while syncing still focuses the terminal it is covering.
					className="pointer-events-none absolute inset-0 z-[15] flex items-center justify-center gap-3 bg-base/60 backdrop-blur-[6px]"
				>
					<div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
					<span className="text-fg-3 text-sm">{t("terminal.syncing")}</span>
				</div>
			)}
			{searchOpen && searchPaneRect && (
				<div
					className="pointer-events-none absolute z-20 rounded-sm border-2 border-accent bg-accent/5"
					style={{
						left: `${searchPaneRect.leftPct}%`,
						top: `${searchPaneRect.topPct}%`,
						width: `${searchPaneRect.widthPct}%`,
						height: `${searchPaneRect.heightPct}%`,
					}}
					aria-hidden="true"
					data-testid="terminal-search-pane-frame"
				/>
			)}
			<TerminalLinkSheet link={touchLink} onClose={() => setTouchLink(null)} taskId={taskId} />
			<TaskRefFloatingPreview hover={refHover} contextProjectId={projectId} />
			{searchOpen && (
				<TerminalSearchBar
					ref={searchBarRef}
					taskId={taskId}
					onClose={closeSearch}
					onPaneResolved={setSearchPaneId}
					term={searchTerm ?? undefined}
					onHighlightChange={(on) => { searchOwnsSelectionRef.current = on; }}
				/>
			)}
		</div>
	);
}

export default TerminalView;
