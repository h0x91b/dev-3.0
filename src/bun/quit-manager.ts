// Shared quit-confirmation state between the `before-quit` gate (index.ts) and
// the `quitApp` RPC handler (app-handlers.ts).
//
// The gate cancels the first quit attempt and asks the renderer to show the
// React confirmation dialog. When the user confirms, `quitApp` marks the quit
// as confirmed and calls `Utils.quit()` again — this second pass sails through
// the gate because the flag is now set.

let quitConfirmed = false;

export function markQuitConfirmed(): void {
	quitConfirmed = true;
	cancelQuitDialogWatchdog();
}

export function isQuitConfirmed(): boolean {
	return quitConfirmed;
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

// Terminal/OS signals — Ctrl+C in `bun run dev`, `kill <pid>`, system
// shutdown — are deliberate quit requests and must never be gated behind the
// GUI confirmation dialog (from the terminal it just looks like Ctrl+C is
// ignored).
//
// Electrobun's runtime registers its own SIGINT/SIGTERM listeners at import
// time; they synchronously call `Utils.quit()`, which hits the `before-quit`
// gate. We prepend our listener so the confirmed flag is already set when that
// quit runs — the gate then does its cleanup and lets the app exit.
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

let watchdog: ReturnType<typeof setTimeout> | null = null;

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
	quitDialogPending = false;
	cancelQuitDialogWatchdog();
}
