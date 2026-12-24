// Shared quit-confirmation state between the `before-quit` gate (index.ts) and
// the `quitApp` RPC handler (app-handlers.ts).
//
// The gate cancels the first quit attempt and asks the renderer to show the
// React confirmation dialog. When the user confirms, `quitApp` marks the quit
// as confirmed and calls `Utils.quit()` again — this second pass sails through
// the gate because the flag is now set.

import { cardMovesPending, cardMovesSettled } from "./pending-card-moves";

let quitConfirmed = false;
let updateRelaunch = false;

export function isUpdateRelaunch(): boolean {
	return updateRelaunch;
}

export function markQuitConfirmed(reason?: "update"): void {
	updateRelaunch = reason === "update";
	quitConfirmed = true;
	cancelQuitDialogWatchdog();
}

export function isQuitConfirmed(): boolean {
	return quitConfirmed;
}

let heldForCardMoves = false;

/**
 * Whether this quit has to be cancelled for card moves still under way; `quitAgain` runs once they landed or their time
 * is up. Asking to quit again meanwhile goes through at once. An update's restart has already waited (restart-gate.ts).
 */
export function holdQuitForCardMoves(quitAgain: () => void): boolean {
	if (heldForCardMoves || updateRelaunch || !cardMovesPending()) return false;
	heldForCardMoves = true;
	void cardMovesSettled().then(() => {
		quitConfirmed = true;
		quitAgain();
	});
	return true;
}

// Set when a quit was requested while NO window was open (app lives in the dock
// after the last window closed — see `exitOnLastWindowClosed: false`). The gate
// cancels that quit and reopens a window; the reopened renderer PULLS this flag
// on mount (a push would race the not-yet-mounted listener and get lost) and
// shows the confirmation dialog.
let quitDialogPending = false;

export function markQuitDialogPending(): void {
	quitDialogPending = true;
}

/** Read and clear the pending flag — the reopened renderer calls this on mount. */
export function consumeQuitDialogPending(): boolean {
	const was = quitDialogPending;
	quitDialogPending = false;
	if (was) ackQuitDialog();
	return was;
}

// Signals (Ctrl+C, `kill`) skip the dialog where the runtime delivers them to JS listeners.
// On macOS they arrive as a native quit request instead; signal-quit-watch.ts covers that.
export function installSignalQuitConfirmation(
	proc: NodeJS.Process = process,
): void {
	for (const sig of ["SIGINT", "SIGTERM"] as const) {
		proc.prependListener(sig, markQuitConfirmed);
	}
}

// A dead or stalled renderer never shows the dialog, and the gate would keep the
// process alive forever. A window acks when it shows the dialog; without an ack
// the quit goes ahead. See decisions/2026/12/05/macos-quit-cannot-leave-an-orphan.md.
export const QUIT_DIALOG_ACK_TIMEOUT_MS = 15_000;
/** A window reopened to host the dialog loads cold first, so it gets longer. */
export const QUIT_DIALOG_REOPEN_ACK_TIMEOUT_MS = 60_000;

let watchdog: ReturnType<typeof setTimeout> | null = null;

/** A window still loading to host a pending dialog keeps the longer wait on a repeat quit. */
export function quitDialogAckTimeoutMs(hasFocusedWindow: boolean): number {
	return hasFocusedWindow && !quitDialogPending ? QUIT_DIALOG_ACK_TIMEOUT_MS : QUIT_DIALOG_REOPEN_ACK_TIMEOUT_MS;
}

/** Re-arming replaces the previous watchdog: each quit attempt gets a full window. */
export function armQuitDialogWatchdog(onUnanswered: () => void, timeoutMs = QUIT_DIALOG_ACK_TIMEOUT_MS): void {
	cancelQuitDialogWatchdog();
	watchdog = setTimeout(() => {
		watchdog = null;
		onUnanswered();
	}, timeoutMs);
}

/** A window put the quit dialog on screen, so the user decides from here. */
export function ackQuitDialog(): void {
	cancelQuitDialogWatchdog();
}

function cancelQuitDialogWatchdog(): void {
	if (watchdog) clearTimeout(watchdog);
	watchdog = null;
}

/** Test-only: reset between cases. */
export function __resetQuitConfirmedForTests(): void {
	quitConfirmed = false;
	updateRelaunch = false;
	quitDialogPending = false;
	heldForCardMoves = false;
	cancelQuitDialogWatchdog();
}
