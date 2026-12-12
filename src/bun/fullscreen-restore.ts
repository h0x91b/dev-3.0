/**
 * Put a restored window back into fullscreen, and make sure it took.
 *
 * One `setFullScreen(true)` is not always enough on macOS: AppKit can ignore a
 * toggle that lands during a Space transition (upstream Electrobun later queued
 * requests for exactly that), and nothing reports the drop. So each attempt is
 * checked after the animation had time to start, and repeated a bounded number
 * of times.
 * See decisions/2026/12/12/restore-fullscreen-without-dom-ready.md.
 */

export interface FullScreenTarget {
	isFullScreen(): boolean;
	setFullScreen(fullScreen: boolean): void;
}

export interface FullScreenRestoreResult {
	restored: boolean;
	/** How many times `setFullScreen(true)` was called. */
	attempts: number;
	error?: string;
}

export interface FullScreenRestoreOptions {
	/** Before the first attempt — the style mask is not reliably applied at creation time. */
	delayMs?: number;
	/** Between an attempt and its check; AppKit sets the style mask early in the transition. */
	settleMs?: number;
	maxAttempts?: number;
	onResult?: (result: FullScreenRestoreResult) => void;
}

export const FULLSCREEN_RESTORE_DELAY_MS = 100;
export const FULLSCREEN_RESTORE_SETTLE_MS = 1_500;
export const FULLSCREEN_RESTORE_MAX_ATTEMPTS = 5;

/** Starts the restore; the returned function cancels whatever is still pending. */
export function restoreFullScreen(target: FullScreenTarget, opts: FullScreenRestoreOptions = {}): () => void {
	const delayMs = opts.delayMs ?? FULLSCREEN_RESTORE_DELAY_MS;
	const settleMs = opts.settleMs ?? FULLSCREEN_RESTORE_SETTLE_MS;
	const maxAttempts = opts.maxAttempts ?? FULLSCREEN_RESTORE_MAX_ATTEMPTS;
	let attempts = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let finished = false;

	const finish = (result: Omit<FullScreenRestoreResult, "attempts">) => {
		finished = true;
		timer = null;
		opts.onResult?.({ ...result, attempts });
	};

	const step = () => {
		timer = null;
		if (finished) return;
		try {
			if (target.isFullScreen()) return finish({ restored: true });
			if (attempts >= maxAttempts) return finish({ restored: false });
			attempts++;
			target.setFullScreen(true);
		} catch (err) {
			return finish({ restored: false, error: String(err) });
		}
		timer = setTimeout(step, settleMs);
	};

	timer = setTimeout(step, delayMs);
	return () => {
		finished = true;
		if (timer) clearTimeout(timer);
		timer = null;
	};
}
