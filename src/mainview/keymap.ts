import { getAgentTrafficEnabled } from "./agent-traffic-flag";
import { isControlHidden } from "./hidden-controls";
import type { TranslationKey } from "./i18n";
import type { ShortcutSlot } from "../shared/types";
import {
	bindingsEqual,
	formatBinding,
	formatBindings,
	matchesBinding,
	type Binding,
	type MatchContext,
} from "./keymap-bindings";
import { hasOverride, isKeymapCapturing, resolvedSlot } from "./keymap-store";
import { isKeyboardLocked } from "./keyboard-lock";
import { isMac, isRemote } from "./utils/platform";
import { isTerminalFocus, isTypingContext } from "./utils/typing-context";

/**
 * Single source of truth for every APP-LEVEL keyboard shortcut.
 *
 * This registry both DOCUMENTS and DRIVES the keymap: handlers ask
 * `matchesShortcut(e, id)` (see `keymap-store.ts`) instead of hand-writing
 * modifier conditions, so a user rebind in Settings → Keyboard takes effect
 * everywhere at once. Display strings are DERIVED from the bindings — never
 * author a combo twice.
 *
 * The registry also feeds the KeyboardShortcutsModal, the README table and the
 * website, so any newly added app-level shortcut MUST get an entry here.
 *
 * Every shortcut has two independent slots: a `primary` combo and an optional
 * `alias`. The user sets each on its own, so "the second way to press it" is a
 * first-class thing rather than an extra element in a list.
 *
 * Terminal/tmux PREFIX bindings (⌃B …, and the prefix-free ⌥⇧+arrows) are NOT here
 * — tmux owns them (`src/bun/tmux/config.ts`) and the modal's Terminal tab shows
 * them. The ⌘-key pane shortcuts below ARE here: the renderer dispatches those,
 * so they are ours to rebind — `tmux-prefix` included, which types ⌃B for you.
 */

export type ShortcutCategory = "navigation" | "create" | "view" | "terminal" | "app";

/**
 * Where a shortcut applies:
 * - `both`    (default) — works in the Electrobun desktop shell and the browser.
 * - `desktop` — desktop-only; hidden + unbound in browser remote mode because
 *               the action is shell-level (quit/hide/new-window) or owned by the
 *               browser itself (native zoom, hard refresh).
 * - `remote`  — remote-only (reserved; none today).
 */
export type ShortcutScope = "both" | "desktop" | "remote";

/**
 * Which keys a shortcut competes for. Two shortcuts in different groups may share
 * a combo because only one of them can be focused at a time — ⌘F is the terminal
 * search inside a terminal and the artifact search inside an artifact.
 */
export type ShortcutConflictGroup = "app" | "terminal" | "artifact" | "file-preview" | "review-composer" | "harness-composer" | "harness-chat" | "media-viewer" | "model-viewer" | "agent-request";

export interface ShortcutSpec {
	/** Stable, unique id. Also the persistence key for a user override. */
	id: string;
	/**
	 * The main way to press this shortcut. More than one entry ONLY for
	 * mutually-exclusive platform variants (⌘- on macOS vs Ctrl+Alt+- elsewhere).
	 * Empty only for `remappable: false` shortcuts whose combo is structural (a
	 * chord sequence, a digit family, a hold-modifier cycle) and therefore lives
	 * in `display` instead.
	 */
	primary: Binding[];
	/**
	 * An optional second way to press the same thing — usually absent. Kept a
	 * separate slot rather than a longer list so the editor can show "main combo"
	 * and "alternative" as two things the user sets independently.
	 */
	alias?: Binding[];
	/** i18n key for the human description. */
	descKey: TranslationKey;
	category: ShortcutCategory;
	/** Transport scope. Defaults to `both` when omitted. */
	scope?: ShortcutScope;
	/** Key-competition group. Defaults to `app` when omitted. */
	conflictGroup?: ShortcutConflictGroup;
	/**
	 * False when the combo cannot be rebound. Such a row still renders — greyed,
	 * with `fixedReasonKey` explaining why — because an editor that silently omits
	 * a third of the keymap reads as broken.
	 */
	remappable?: boolean;
	/** Why this shortcut is fixed. Required whenever `remappable` is false. */
	fixedReasonKey?: TranslationKey;
	/** Literal combo text for fixed shortcuts that no `Binding` can express. */
	display?: { mac: string; other: string };
	/** Literal combo text shown in remote mode when the desktop one is unusable. */
	remoteDisplay?: { mac: string; other: string };
}

export const SHORTCUT_SLOTS: ShortcutSlot[] = ["primary", "alias"];

/** Display order of categories in the App tab. */
export const SHORTCUT_CATEGORY_ORDER: ShortcutCategory[] = [
	"navigation",
	"create",
	"view",
	"terminal",
	"app",
];

export const SHORTCUT_CATEGORY_KEY: Record<ShortcutCategory, TranslationKey> = {
	navigation: "keymap.category.navigation",
	create: "keymap.category.create",
	view: "keymap.category.view",
	terminal: "keymap.category.terminal",
	app: "keymap.category.app",
};

/** Shorthand for the common `Mod`-prefixed binding. */
const mod = (code: string, ...extra: Binding["mods"]): Binding => ({ code, mods: ["Mod", ...extra] });

export const APP_SHORTCUTS: ShortcutSpec[] = [
	// ── Navigation ──
	// The "Go to" palette's three modes form a home-row cluster: ⇧⌘K projects
	// (the historical key), ⇧⌘J tasks, ⇧⌘L combined. Each opens the palette
	// pre-set to its mode; Tab cycles the modes once open. Not ⌘T (new-tab, which
	// the terminal and the browser both intercept — see go-to-project's note).
	// ⇧⌘J is browser-reserved (Chrome downloads / DevTools console), so in remote
	// mode Tasks is reached by ⇧⌘K then Tab, or the command palette.
	{ id: "go-to-project", primary: [mod("KeyK", "Shift")], descKey: "keymap.shortcut.goToProject", category: "navigation" },
	{
		id: "go-to-task", primary: [{ ...mod("KeyJ", "Shift"), desktopOnly: true }],
		descKey: "keymap.shortcut.goToTask", category: "navigation",
		remoteDisplay: { mac: "⇧⌘K then ⇥", other: "Ctrl+Shift+K then Tab" },
	},
	{ id: "go-to-combined", primary: [mod("KeyL", "Shift")], descKey: "keymap.shortcut.goToCombined", category: "navigation" },
	// The alias is the app's one guaranteed key: every action is also a command, so
	// as long as the palette opens, nothing is unreachable. ⇧⌘P alone could not
	// carry that — Firefox opens a private window on it, and it is dead while a
	// terminal has focus off macOS. Mod+Shift+Space survives both.
	{
		id: "command-palette", primary: [mod("KeyP", "Shift")], alias: [mod("Space", "Shift")],
		descKey: "keymap.shortcut.commandPalette", category: "navigation",
	},
	{ id: "back", primary: [mod("BracketLeft")], alias: [{ code: "Minus", mods: ["Ctrl"] }], descKey: "keymap.shortcut.back", category: "navigation" },
	{ id: "forward", primary: [mod("BracketRight")], alias: [{ code: "Minus", mods: ["Ctrl", "Shift"] }], descKey: "keymap.shortcut.forward", category: "navigation" },
	{ id: "previous-variant", primary: [mod("BracketLeft", "Shift")], descKey: "keymap.shortcut.previousVariant", category: "navigation" },
	{ id: "next-variant", primary: [mod("BracketRight", "Shift")], descKey: "keymap.shortcut.nextVariant", category: "navigation" },
	// From a task view (Active Tasks or a full-page task) the digit opens the target's
	// most recent active coordinator when it has one; ⇧ still flips to the board.
	{
		id: "switch-project", primary: [], descKey: "keymap.shortcut.switchProject", category: "navigation",
		remappable: false, fixedReasonKey: "keymap.fixed.digitFamily",
		display: { mac: "⌘1–9", other: "Ctrl+1–9" }, remoteDisplay: { mac: "G then 1–9", other: "G then 1–9" },
	},
	{
		id: "switch-project-flip", primary: [], descKey: "keymap.shortcut.switchProjectFlip", category: "navigation",
		remappable: false, fixedReasonKey: "keymap.fixed.digitFamily",
		display: { mac: "⇧⌘1–9", other: "Ctrl+Shift+1–9" },
	},
	// ⌘0 is the browser's reset-zoom and cannot be cancelled, so remote gets the
	// same `G then …` chord the project digits use.
	{
		id: "jump-operations", primary: [{ ...mod("Digit0"), desktopOnly: true }],
		descKey: "keymap.shortcut.jumpOperations", category: "navigation",
		remoteDisplay: { mac: "G then 0", other: "G then 0" },
	},
	{
		id: "task-switcher", primary: [], descKey: "keymap.shortcut.taskSwitcher", category: "navigation",
		remappable: false, fixedReasonKey: "keymap.fixed.holdModifier",
		display: { mac: "⌥Tab", other: "Ctrl+Tab" },
	},
	{
		id: "task-switcher-global", primary: [], descKey: "keymap.shortcut.taskSwitcherGlobal", category: "navigation",
		remappable: false, fixedReasonKey: "keymap.fixed.holdModifier",
		display: { mac: "⌥⇧Tab", other: "Ctrl+Shift+Tab" },
	},
	{ id: "task-hints", primary: [{ code: "KeyF", mods: [] }], alias: [mod("KeyG")], descKey: "keymap.shortcut.taskHints", category: "navigation" },
	{
		id: "go-to", primary: [], descKey: "keymap.shortcut.goTo", category: "navigation",
		remappable: false, fixedReasonKey: "keymap.fixed.chordSequence",
		display: { mac: "G then D/P/T/S/1–9", other: "G then D/P/T/S/1–9" },
	},
	// Zoom out from a project's board to its space's unified board. ⌘1..9 are a
	// project each, or a space / standalone project each with "Number keys follow spaces".
	{ id: "zoom-out-to-space", primary: [mod("KeyU", "Shift")], descKey: "keymap.shortcut.zoomOutToSpace", category: "navigation" },
	{ id: "focus-search", primary: [{ code: "Slash", mods: [] }], descKey: "keymap.shortcut.focusSearch", category: "navigation" },
	{
		id: "escape", primary: [], descKey: "keymap.shortcut.escape", category: "navigation",
		remappable: false, fixedReasonKey: "keymap.fixed.reserved",
		display: { mac: "Esc", other: "Esc" },
	},

	// ── Create ──
	{ id: "new-task", primary: [{ ...mod("KeyN"), desktopOnly: true }], alias: [{ code: "KeyC", mods: [] }], descKey: "keymap.shortcut.newTask", category: "create" },
	{ id: "add-project", primary: [mod("KeyP")], descKey: "keymap.shortcut.addProject", category: "create" },
	{ id: "new-window", primary: [mod("KeyN", "Shift")], descKey: "keymap.shortcut.newWindow", category: "create", scope: "desktop" },

	// ── View & Zoom ──
	{ id: "settings", primary: [mod("Comma")], descKey: "keymap.shortcut.settings", category: "view" },
	{ id: "zoom-in", primary: [mod("Equal")], descKey: "keymap.shortcut.zoomIn", category: "view", scope: "desktop" },
	{
		id: "zoom-out",
		primary: [{ code: "Minus", mods: ["Mod"], platform: "mac" }, { code: "Minus", mods: ["Ctrl", "Alt"], platform: "other" }],
		descKey: "keymap.shortcut.zoomOut", category: "view", scope: "desktop",
	},
	{ id: "zoom-reset", primary: [mod("Digit0", "Shift")], descKey: "keymap.shortcut.zoomReset", category: "view", scope: "desktop" },
	{
		id: "hard-refresh", primary: [], descKey: "keymap.shortcut.hardRefresh", category: "view", scope: "desktop",
		remappable: false, fixedReasonKey: "keymap.fixed.shellOwned",
		display: { mac: "⌘R", other: "Ctrl+R" },
	},
	{ id: "open-in", primary: [mod("KeyO")], descKey: "keymap.shortcut.openIn", category: "view", scope: "desktop" },
	{ id: "keyboard-shortcuts", primary: [mod("Slash")], descKey: "keymap.shortcut.keyboardShortcuts", category: "view" },
	{ id: "agent-traffic-log", primary: [mod("KeyM", "Shift")], descKey: "keymap.shortcut.agentTrafficLog", category: "view" },
	// The task dock's hide/show. Off macOS Ctrl+\ is the terminal's SIGQUIT, so it takes Ctrl+Shift+\ there.
	{
		id: "toggle-side-panels", category: "view", descKey: "keymap.shortcut.toggleSidePanels",
		primary: [{ code: "Backslash", mods: ["Mod"], platform: "mac" }, { code: "Backslash", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	// VS Code's ⇧⌘E on macOS. Off macOS Ctrl+Shift+E already splits a terminal pane,
	// so the explorer takes Ctrl+Shift+B there.
	{
		id: "toggle-file-explorer", category: "view", descKey: "keymap.shortcut.toggleFileExplorer",
		primary: [{ code: "KeyE", mods: ["Mod", "Shift"], platform: "mac" }, { code: "KeyB", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	// Space is a `RESERVED_CODE`, so it can never be a dispatched binding — the
	// traffic view hand-writes it and skips every context that owns the key. Listed
	// here so the overlay and the docs still print it.
	{
		id: "traffic-replay-play-pause", primary: [], descKey: "keymap.shortcut.trafficReplayPlayPause", category: "view",
		remappable: false, fixedReasonKey: "keymap.fixed.activatesFocused",
		display: { mac: "Space", other: "Space" },
	},
	// Bare `v`, like `g`: skipped while a terminal or input has focus, armed only on a board.
	// The digit indexes the views the board offers, so its meaning moves with them.
	{
		id: "board-view", primary: [], descKey: "keymap.shortcut.boardView", category: "view",
		remappable: false, fixedReasonKey: "keymap.fixed.chordSequence",
		display: { mac: "V then 1–9 / V", other: "V then 1–9 / V" },
	},
	{ id: "help-mode", primary: [mod("Slash", "Shift")], descKey: "keymap.shortcut.helpMode", category: "view" },
	// F11 is the browser's own fullscreen off macOS; the ⇧⌘F alias carries remote.
	{ id: "terminal-fullscreen", primary: [{ code: "F11", mods: [], desktopOnly: true }], alias: [mod("KeyF", "Shift")], descKey: "keymap.shortcut.terminalFullscreen", category: "view" },
	{ id: "artifact-search", primary: [mod("KeyF")], descKey: "keymap.shortcut.artifactSearch", category: "view", conflictGroup: "artifact" },
	// Shares ⌘F with the artifact search on purpose: its own group, because the two
	// are modal overlays and only the open one is ever listening.
	{ id: "file-preview-search", primary: [mod("KeyF")], descKey: "keymap.shortcut.filePreviewSearch", category: "view", conflictGroup: "file-preview" },
	// Only while the reader is in a dev3 Agent chat, its message box included.
	{ id: "harness-chat-search", primary: [mod("KeyF")], descKey: "keymap.shortcut.harnessChatSearch", category: "view", conflictGroup: "harness-chat" },
	// The pane-focus combo, free in a text field: plain, ⇧ and ⌥⇧ arrows belong to the message box, ⌥ arrows to its tray.
	{ id: "harness-previous-own-message", primary: [mod("ArrowUp", "Alt")], descKey: "keymap.shortcut.harnessPreviousOwnMessage", category: "view", conflictGroup: "harness-chat" },
	{ id: "harness-next-own-message", primary: [mod("ArrowDown", "Alt")], descKey: "keymap.shortcut.harnessNextOwnMessage", category: "view", conflictGroup: "harness-chat" },
	// Only the focused review composer listens, so it cannot shadow an app combo.
	{ id: "review-comment-send", primary: [mod("Enter")], descKey: "keymap.shortcut.reviewCommentSend", category: "create", conflictGroup: "review-composer" },
	// Only an empty dev3 composer listens (H8 item 8). Plain ↑ is the prompt history, ⇧↑ selects text.
	{ id: "harness-edit-last", primary: [{ code: "ArrowUp", mods: ["Alt", "Shift"] }], descKey: "keymap.shortcut.harnessEditLast", category: "create", conflictGroup: "harness-composer" },
	// Only from the caret's first (↑) or last (↓) line of the dev3 composer, so multi-line text still moves the caret.
	{ id: "harness-history-prev", primary: [{ code: "ArrowUp", mods: [] }], descKey: "keymap.shortcut.harnessHistoryPrev", category: "create", conflictGroup: "harness-composer" },
	{ id: "harness-history-next", primary: [{ code: "ArrowDown", mods: [] }], descKey: "keymap.shortcut.harnessHistoryNext", category: "create", conflictGroup: "harness-composer" },
	// Literal Control on macOS too, as in Claude Code: ⌘S is not taken from the app.
	{ id: "harness-stash", primary: [{ code: "KeyS", mods: ["Ctrl"] }], descKey: "keymap.shortcut.harnessStash", category: "create", conflictGroup: "harness-composer" },
	{ id: "harness-stop", primary: [], display: { mac: "Esc", other: "Esc" }, remappable: false, fixedReasonKey: "keymap.fixed.reserved", descKey: "keymap.shortcut.harnessStop", category: "create", conflictGroup: "harness-composer" },
	// While the agent works: Enter steers it at its next step, Tab (with a draft) queues for after the run.
	// With no run Tab sends like Enter; one id for both, so a remapped key keeps both jobs.
	{ id: "harness-steer", primary: [], display: { mac: "↵", other: "Enter" }, remappable: false, fixedReasonKey: "keymap.fixed.composerSend", descKey: "keymap.shortcut.harnessSteer", category: "create", conflictGroup: "harness-composer" },
	{ id: "harness-queue", primary: [{ code: "Tab", mods: [] }], descKey: "keymap.shortcut.harnessQueue", category: "create", conflictGroup: "harness-composer" },
	// A focused row of the "Up next" tray.
	{ id: "harness-queue-move-up", primary: [{ code: "ArrowUp", mods: ["Alt"] }], descKey: "keymap.shortcut.harnessQueueMoveUp", category: "create", conflictGroup: "harness-composer" },
	{ id: "harness-queue-flush-row", primary: [mod("Enter")], descKey: "keymap.shortcut.harnessQueueFlushRow", category: "create", conflictGroup: "harness-composer" },
	{ id: "harness-queue-move-down", primary: [{ code: "ArrowDown", mods: ["Alt"] }], descKey: "keymap.shortcut.harnessQueueMoveDown", category: "create", conflictGroup: "harness-composer" },
	// Space is a `RESERVED_CODE`: the focused row hand-writes it, like Quick Look. Listed for the overlay and docs.
	{
		id: "harness-queue-preview", primary: [], descKey: "keymap.shortcut.harnessQueuePreview", category: "create",
		remappable: false, fixedReasonKey: "keymap.fixed.activatesFocused",
		display: { mac: "Space", other: "Space" },
	},

	// Bare keys of the open media viewer, the YouTube convention: only that overlay
	// listens, and never while a field has focus.
	{ id: "media-frame-back", primary: [{ code: "Comma", mods: [] }], descKey: "keymap.shortcut.mediaFrameBack", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-frame-forward", primary: [{ code: "Period", mods: [] }], descKey: "keymap.shortcut.mediaFrameForward", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-jump-back", primary: [{ code: "KeyJ", mods: [] }], descKey: "keymap.shortcut.mediaJumpBack", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-jump-forward", primary: [{ code: "KeyL", mods: [] }], descKey: "keymap.shortcut.mediaJumpForward", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-speed-down", primary: [{ code: "Comma", mods: ["Shift"] }], descKey: "keymap.shortcut.mediaSpeedDown", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-speed-up", primary: [{ code: "Period", mods: ["Shift"] }], descKey: "keymap.shortcut.mediaSpeedUp", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-comment-at-playhead", primary: [{ code: "KeyC", mods: [] }], descKey: "keymap.shortcut.mediaCommentAtPlayhead", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-markers", primary: [{ code: "KeyM", mods: [] }], descKey: "keymap.shortcut.mediaMarkers", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-marker-point", primary: [{ code: "KeyP", mods: [] }], descKey: "keymap.shortcut.mediaMarkerPoint", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-marker-box", primary: [{ code: "KeyB", mods: [] }], descKey: "keymap.shortcut.mediaMarkerBox", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-marker-ellipse", primary: [{ code: "KeyE", mods: [] }], descKey: "keymap.shortcut.mediaMarkerEllipse", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-marker-arrow", primary: [{ code: "KeyA", mods: [] }], descKey: "keymap.shortcut.mediaMarkerArrow", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-marker-freehand", primary: [{ code: "KeyD", mods: [] }], descKey: "keymap.shortcut.mediaMarkerFreehand", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-stroke-thinner", primary: [{ code: "BracketLeft", mods: [] }], descKey: "keymap.shortcut.mediaStrokeThinner", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-stroke-thicker", primary: [{ code: "BracketRight", mods: [] }], descKey: "keymap.shortcut.mediaStrokeThicker", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-marker-undo", primary: [mod("KeyZ")], descKey: "keymap.shortcut.mediaMarkerUndo", category: "create", conflictGroup: "media-viewer" },
	{ id: "media-seek-start", primary: [{ code: "Home", mods: [] }], descKey: "keymap.shortcut.mediaSeekStart", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-seek-end", primary: [{ code: "End", mods: [] }], descKey: "keymap.shortcut.mediaSeekEnd", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-zoom-in", primary: [{ code: "Equal", mods: [] }], alias: [{ code: "Equal", mods: ["Shift"] }], descKey: "keymap.shortcut.mediaZoomIn", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-zoom-out", primary: [{ code: "Minus", mods: [] }], alias: [{ code: "NumpadSubtract", mods: [] }], descKey: "keymap.shortcut.mediaZoomOut", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-zoom-reset", primary: [{ code: "Digit0", mods: [] }], alias: [{ code: "Numpad0", mods: [] }], descKey: "keymap.shortcut.mediaZoomReset", category: "view", conflictGroup: "media-viewer" },
	// A/B compare (`dev3 show-media a --vs b`): V for versus; the rest act only while comparing.
	{ id: "media-compare", primary: [{ code: "KeyV", mods: [] }], descKey: "keymap.shortcut.mediaCompare", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-compare-layout", primary: [{ code: "KeyW", mods: [] }], descKey: "keymap.shortcut.mediaCompareLayout", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-compare-swap", primary: [{ code: "KeyX", mods: [] }], descKey: "keymap.shortcut.mediaCompareSwap", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-compare-audio", primary: [{ code: "KeyS", mods: [] }], descKey: "keymap.shortcut.mediaCompareAudio", category: "view", conflictGroup: "media-viewer" },
	{ id: "media-compare-loop", primary: [{ code: "KeyO", mods: [] }], descKey: "keymap.shortcut.mediaCompareLoop", category: "view", conflictGroup: "media-viewer" },
	// A 3D model on the viewer's stage. Zoom and reset are the media viewer's own keys.
	{ id: "model-view-front", primary: [{ code: "Digit1", mods: [] }], alias: [{ code: "Numpad1", mods: [] }], descKey: "keymap.shortcut.modelViewFront", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-view-back", primary: [{ code: "Digit2", mods: [] }], alias: [{ code: "Numpad2", mods: [] }], descKey: "keymap.shortcut.modelViewBack", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-view-left", primary: [{ code: "Digit3", mods: [] }], alias: [{ code: "Numpad3", mods: [] }], descKey: "keymap.shortcut.modelViewLeft", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-view-right", primary: [{ code: "Digit4", mods: [] }], alias: [{ code: "Numpad4", mods: [] }], descKey: "keymap.shortcut.modelViewRight", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-view-top", primary: [{ code: "Digit5", mods: [] }], alias: [{ code: "Numpad5", mods: [] }], descKey: "keymap.shortcut.modelViewTop", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-view-bottom", primary: [{ code: "Digit6", mods: [] }], alias: [{ code: "Numpad6", mods: [] }], descKey: "keymap.shortcut.modelViewBottom", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-fit", primary: [{ code: "KeyZ", mods: [] }], descKey: "keymap.shortcut.modelFit", category: "view", conflictGroup: "model-viewer" },
	{ id: "model-projection", primary: [{ code: "KeyO", mods: [] }], descKey: "keymap.shortcut.modelProjection", category: "view", conflictGroup: "model-viewer" },
	{
		id: "model-orbit", primary: [], descKey: "keymap.shortcut.modelOrbit", category: "view",
		remappable: false, fixedReasonKey: "keymap.fixed.arrowFamily",
		display: { mac: "⇧ + arrows", other: "Shift + arrows" },
	},

	// A stack of waiting agent requests shares one dialog; only it listens, never in a field.
	{ id: "agent-request-previous", primary: [{ code: "ArrowLeft", mods: [] }], descKey: "keymap.shortcut.agentRequestPrevious", category: "navigation", conflictGroup: "agent-request" },
	{ id: "agent-request-next", primary: [{ code: "ArrowRight", mods: [] }], descKey: "keymap.shortcut.agentRequestNext", category: "navigation", conflictGroup: "agent-request" },

	// ── Terminal ──
	{ id: "toggle-project-terminal", primary: [mod("Backquote")], descKey: "keymap.shortcut.toggleProjectTerminal", category: "terminal" },
	{ id: "open-quick-shell", primary: [mod("Backquote", "Shift")], descKey: "keymap.shortcut.openQuickShell", category: "terminal" },
	{
		id: "terminal-search", category: "terminal", conflictGroup: "terminal", descKey: "keymap.shortcut.terminalSearch",
		// Ctrl+F is readline's forward-char, so off macOS this joins the Ctrl+Shift
		// family with the rest of the pane keys.
		primary: [{ code: "KeyF", mods: ["Mod"], platform: "mac" }, { code: "KeyF", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	// Pane control, formerly the opt-in "iTerm2 compatibility" preset and now just
	// how dev3 works. `terminal` group: they only fire while a terminal has focus,
	// so they may share a combo with an app-level shortcut.
	//
	// Platform-split on purpose. `Mod` is ⌘ on macOS, where the shell wants none of
	// it — but Ctrl elsewhere, where ⌘D/⌘W/⌘T would land as ^D (end-of-file), ^W
	// (kill word) and ^T. Off macOS they therefore sit on Ctrl+Shift, exactly where
	// gnome-terminal, Terminator and Windows Terminal put theirs. In a browser those
	// belong to the browser instead (reopen tab / close window), so the bindings are
	// `desktopOnly` there and the tmux ⌃B prefix is the remote route — until
	// Keyboard Lock hands them back (keyboard-lock.ts).
	{
		id: "pane-split-vertical", category: "terminal", conflictGroup: "terminal", descKey: "tmux.splitVDesc",
		primary: [{ code: "KeyD", mods: ["Mod"], platform: "mac" }, { code: "KeyE", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	{
		id: "pane-split-horizontal", category: "terminal", conflictGroup: "terminal", descKey: "tmux.splitHDesc",
		primary: [{ code: "KeyD", mods: ["Mod", "Shift"], platform: "mac" }, { code: "KeyO", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	{
		id: "pane-close", category: "terminal", conflictGroup: "terminal", descKey: "tmux.closePaneDesc",
		primary: [
			{ code: "KeyW", mods: ["Mod"], platform: "mac", desktopOnly: true },
			{ code: "KeyW", mods: ["Ctrl", "Shift"], platform: "other", desktopOnly: true },
		],
		remoteDisplay: { mac: "⌃B x", other: "Ctrl+B x" },
	},
	// Zoom and swap already exist behind the tmux prefix (⌃B z, ⌃B { / }) and are
	// listed on the overlay's Terminal tab. These are the backend-neutral,
	// prefix-free route: they also work on the native backend, which has no tmux
	// prefix at all, and they are rebindable like the rest of the pane family.
	{
		id: "pane-zoom", category: "terminal", conflictGroup: "terminal", descKey: "tmux.zoomDesc",
		primary: [{ code: "Enter", mods: ["Mod", "Shift"], platform: "mac" }, { code: "Enter", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	// ⌘⇧, and ⌘⇧. read as `<` and `>` — move this pane left / right. Deliberately
	// NOT ⌘⇧[ / ⌘⇧], which the app already spends on variant cycling; a terminal
	// holds focus most of the time here, so silently shadowing it would hurt.
	{
		id: "pane-swap-prev", category: "terminal", conflictGroup: "terminal", descKey: "panes.swapPrev",
		primary: [{ code: "Comma", mods: ["Mod", "Shift"], platform: "mac" }, { code: "Comma", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	{
		id: "pane-swap-next", category: "terminal", conflictGroup: "terminal", descKey: "panes.swapNext",
		primary: [{ code: "Period", mods: ["Mod", "Shift"], platform: "mac" }, { code: "Period", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	// ⌘⌥+arrows is iTerm2's pane navigation; off macOS the same keys read Ctrl+Alt,
	// which no shell treats as a control character. The ⌥⇧+arrows alias mirrors
	// tmux's prefix-free binding, so native tasks get it too — and it is what the
	// browser keeps, since ⌘⌥←/→ is Chrome's tab switch on macOS.
	{
		id: "pane-focus-left", category: "terminal", conflictGroup: "terminal", descKey: "panes.focusLeft",
		primary: [{ code: "ArrowLeft", mods: ["Mod", "Alt"], platform: "mac", desktopOnly: true }, { code: "ArrowLeft", mods: ["Ctrl", "Alt"], platform: "other" }],
		alias: [{ code: "ArrowLeft", mods: ["Alt", "Shift"] }],
	},
	{
		id: "pane-focus-right", category: "terminal", conflictGroup: "terminal", descKey: "panes.focusRight",
		primary: [{ code: "ArrowRight", mods: ["Mod", "Alt"], platform: "mac", desktopOnly: true }, { code: "ArrowRight", mods: ["Ctrl", "Alt"], platform: "other" }],
		alias: [{ code: "ArrowRight", mods: ["Alt", "Shift"] }],
	},
	{
		id: "pane-focus-up", category: "terminal", conflictGroup: "terminal", descKey: "panes.focusUp",
		primary: [mod("ArrowUp", "Alt")], alias: [{ code: "ArrowUp", mods: ["Alt", "Shift"] }],
	},
	{
		id: "pane-focus-down", category: "terminal", conflictGroup: "terminal", descKey: "panes.focusDown",
		primary: [mod("ArrowDown", "Alt")], alias: [{ code: "ArrowDown", mods: ["Alt", "Shift"] }],
	},
	// Types tmux's ⌃B prefix, so it can live on a ⌘ key tmux itself can never see.
	// Terminal-scoped: rebound to ⌘A it stays Select All in every text field.
	{
		id: "tmux-prefix", category: "terminal", conflictGroup: "terminal", descKey: "tmux.prefixDesc",
		primary: [{ code: "KeyB", mods: ["Mod"], platform: "mac" }, { code: "KeyB", mods: ["Ctrl", "Shift"], platform: "other" }],
	},
	{
		id: "tmux-new-window", category: "terminal", conflictGroup: "terminal", descKey: "cheatSheet.newWindow",
		primary: [
			{ code: "KeyT", mods: ["Mod"], platform: "mac", desktopOnly: true },
			{ code: "KeyT", mods: ["Ctrl", "Shift"], platform: "other", desktopOnly: true },
		],
		remoteDisplay: { mac: "⌃B c", other: "Ctrl+B c" },
	},

	// ── Application ──
	{ id: "quit", primary: [mod("KeyQ")], descKey: "keymap.shortcut.quit", category: "app", scope: "desktop" },
	{ id: "hide", primary: [mod("KeyH")], descKey: "keymap.shortcut.hide", category: "app", scope: "desktop" },
];

const BY_ID = new Map(APP_SHORTCUTS.map((s) => [s.id, s]));

/** How many shortcuts the user changed. A saved override whose shortcut dev3 has since removed stays on disk, uncounted. */
export function overrideCount(): number {
	return APP_SHORTCUTS.filter((spec) => hasOverride(spec.id)).length;
}

export function shortcutById(id: string): ShortcutSpec | undefined {
	return BY_ID.get(id);
}

/** Whether the user may rebind this shortcut. */
export function isRemappable(spec: ShortcutSpec): boolean {
	return spec.remappable !== false;
}

export function conflictGroupOf(spec: ShortcutSpec): ShortcutConflictGroup {
	return spec.conflictGroup ?? "app";
}

/** The default bindings declared for one slot. */
export function slotDefaults(spec: ShortcutSpec, slot: ShortcutSlot): Binding[] {
	return (slot === "primary" ? spec.primary : spec.alias) ?? [];
}

/**
 * The bindings one slot fires on right now (user override, else its default).
 *
 * A stored override is only a combo — it cannot carry `desktopOnly` or
 * `platform`, which a default may. Re-recording the same combo would therefore
 * silently strip its transport protection, so an override that matches a default
 * combo yields the DEFAULT object, flags included.
 */
export function slotBindings(spec: ShortcutSpec, slot: ShortcutSlot): Binding[] {
	const defaults = slotDefaults(spec, slot);
	if (!isRemappable(spec)) return defaults;
	const resolved = resolvedSlot(spec.id, slot, defaults);
	if (resolved === defaults) return defaults;
	const allDefaults = [...spec.primary, ...(spec.alias ?? [])];
	return resolved.map((binding) => allDefaults.find((d) => bindingsEqual(d, binding)) ?? binding);
}

/** Every binding a spec fires on right now, both slots, primary first. */
export function bindingsFor(spec: ShortcutSpec): Binding[] {
	return [...slotBindings(spec, "primary"), ...slotBindings(spec, "alias")];
}

/** The key combo to display for a shortcut on the current platform. */
export function shortcutKeysFor(spec: ShortcutSpec, mac: boolean = isMac()): string {
	return shortcutKeysForMode(spec, mac, false);
}

/**
 * The key combo to display for a shortcut, transport-aware: in remote (browser)
 * mode a `remoteDisplay` override wins (e.g. ⌘1–9 → `G then 1–9`), and bindings
 * the browser owns are dropped from the rendered list.
 */
export function shortcutKeysForMode(spec: ShortcutSpec, mac: boolean, remote: boolean): string {
	return keysForMode(spec, mac, remote, (bindings) => formatBindings(bindings, mac));
}

/**
 * The ONE combo a command-palette row shows for a shortcut (`⇧⌘J`, not the
 * whole `F11 / ⇧⌘F` list), or "" when it does not apply here — unknown id,
 * other transport, feature switched off, or nothing pressable.
 */
export function paletteShortcutKeys(id: string, mac: boolean, remote: boolean): string {
	const spec = BY_ID.get(id);
	if (!spec || !shortcutAppliesInMode(spec, remote) || !shortcutFeatureIsOn(spec)) return "";
	return keysForMode(spec, mac, remote, (bindings) => formatBinding(bindings[0], mac));
}

function keysForMode(spec: ShortcutSpec, mac: boolean, remote: boolean, format: (bindings: Binding[]) => string): string {
	const remoteText = remote && spec.remoteDisplay ? (mac ? spec.remoteDisplay.mac : spec.remoteDisplay.other) : null;
	// The alternative describes the defaults; a user's own combo fires in the browser.
	if (remoteText && !hasOverride(spec.id)) return remoteText;
	const bindings = bindingsFor(spec).filter(
		(b) => (!b.platform || (b.platform === "mac") === mac) && !(remote && b.desktopOnly),
	);
	if (bindings.length > 0) return format(bindings);
	if (remoteText) return remoteText;
	return spec.display ? (mac ? spec.display.mac : spec.display.other) : "";
}

/** Whether a shortcut applies under the current transport. */
export function shortcutAppliesInMode(spec: ShortcutSpec, remote: boolean): boolean {
	const scope = spec.scope ?? "both";
	if (scope === "both") return true;
	return remote ? scope === "remote" : scope === "desktop";
}

/**
 * Shortcuts gated behind an experimental setting: listed only while their feature
 * exists. A combo the overlay advertises and nothing answers reads as a bug.
 */
function agentTrafficVisible(): boolean {
	return getAgentTrafficEnabled() && !isControlHidden("agent-traffic");
}

const FLAGGED_SHORTCUTS: Record<string, () => boolean> = {
	"agent-traffic-log": agentTrafficVisible,
	"traffic-replay-play-pause": agentTrafficVisible,
};

/** Whether the shortcut's feature is currently switched on (true when ungated). */
export function shortcutFeatureIsOn(spec: ShortcutSpec): boolean {
	const gate = FLAGGED_SHORTCUTS[spec.id];
	return gate ? gate() : true;
}

/** Shortcuts that apply under the current transport, in registry order. */
export function appShortcutsForMode(remote: boolean): ShortcutSpec[] {
	return APP_SHORTCUTS.filter((s) => shortcutAppliesInMode(s, remote) && shortcutFeatureIsOn(s));
}

/** Shortcuts of one category, in registry order. */
export function shortcutsInCategory(category: ShortcutCategory): ShortcutSpec[] {
	return APP_SHORTCUTS.filter((s) => s.category === category);
}

/**
 * Whether a keydown fires the given shortcut. This is the dispatch entry point —
 * handlers call it instead of hand-writing modifier conditions, which is what
 * makes a rebind take effect everywhere at once.
 *
 * `typing` defaults to a live DOM check so a bare-key binding (`C`, `/`) never
 * steals a keystroke from a focused field or terminal.
 */
export function matchesShortcut(e: KeyboardEvent, id: string, ctx?: Partial<MatchContext>): boolean {
	if (isKeymapCapturing()) return false;
	const spec = BY_ID.get(id);
	if (!spec) return false;
	const remote = ctx?.remote ?? isRemote();
	if (!shortcutAppliesInMode(spec, remote)) return false;
	const full: MatchContext = {
		mac: ctx?.mac ?? isMac(),
		remote,
		typing: ctx?.typing ?? isTypingContext(),
		terminal: ctx?.terminal ?? isTerminalFocus(),
		keyboardLocked: ctx?.keyboardLocked ?? isKeyboardLocked(),
	};
	return bindingsFor(spec).some((b) => matchesBinding(e, b, full));
}

export interface ShortcutConflict {
	/** The shortcut currently holding the combo. */
	ownerId: string;
	/** Which of the owner's two slots holds it — stealing empties only that one. */
	ownerSlot: ShortcutSlot;
	binding: Binding;
}

/**
 * The shortcut that already owns `binding`, if any. Scoped to the conflict group
 * so the terminal's ⌘F and the artifact viewer's ⌘F can coexist — only one of
 * them can have focus.
 */
export function findConflict(id: string, binding: Binding): ShortcutConflict | null {
	const self = BY_ID.get(id);
	if (!self) return null;
	const group = conflictGroupOf(self);
	for (const spec of APP_SHORTCUTS) {
		if (spec.id === id || conflictGroupOf(spec) !== group) continue;
		for (const slot of SHORTCUT_SLOTS) {
			const clash = slotBindings(spec, slot).find((b) => bindingsEqual(b, binding));
			if (clash) return { ownerId: spec.id, ownerSlot: slot, binding: clash };
		}
	}
	return null;
}
