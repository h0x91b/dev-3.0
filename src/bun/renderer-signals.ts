/**
 * When a window's renderer can be relied on, from the two signals the backend gets.
 *
 * Electrobun's `dom-ready` is the page's `load` event, and on macOS it never reaches
 * us on a fair share of launches while the renderer runs fine. The renderer's first
 * heartbeat is sent at module evaluation: it proves a live webview, but arrives
 * before React has painted. So there are two gates:
 *
 * - `up`: the first of either. For steps that only need a live window (fullscreen).
 * - `painted`: `dom-ready`, or the heartbeat once `dom-ready` stayed missing for
 *   `paintFallbackMs`. For steps meant to follow the first paint (resize nudge, frame).
 *
 * See decisions/2026/12/12/restore-fullscreen-without-dom-ready.md.
 */

export type RendererUpSource = "dom-ready" | "heartbeat";
export type RendererPaintedSource = "dom-ready" | "heartbeat-fallback";

export interface RendererSignals {
	domReady(): void;
	heartbeat(): void;
	/** Runs once, on the earliest signal; at once if it already came. */
	onUp(fn: (source: RendererUpSource) => void): void;
	/** Runs once, after the first paint (see above); at once if that already passed. */
	onPainted(fn: (source: RendererPaintedSource) => void): void;
	/** The window closed: drop pending steps and the fallback timer. */
	dispose(): void;
}

/** dom-ready trails the first heartbeat by 0–1.7 s in field logs; 7 s was the slowest seen. */
export const RENDERER_PAINT_FALLBACK_MS = 8_000;

function onceGate<S>(onError: (err: unknown) => void) {
	let fired: S | null = null;
	let waiting: Array<(source: S) => void> = [];
	const run = (fn: (source: S) => void, source: S) => {
		try { fn(source); } catch (err) { onError(err); }
	};
	return {
		get fired() { return fired !== null; },
		fire(source: S) {
			if (fired !== null) return;
			fired = source;
			for (const fn of waiting.splice(0)) run(fn, source);
		},
		add(fn: (source: S) => void) {
			if (fired !== null) run(fn, fired);
			else waiting.push(fn);
		},
		clear() { waiting = []; },
	};
}

export function createRendererSignals(opts: { paintFallbackMs?: number; onError?: (err: unknown) => void } = {}): RendererSignals {
	const paintFallbackMs = opts.paintFallbackMs ?? RENDERER_PAINT_FALLBACK_MS;
	const onError = opts.onError ?? (() => {});
	const up = onceGate<RendererUpSource>(onError);
	const painted = onceGate<RendererPaintedSource>(onError);
	let fallback: ReturnType<typeof setTimeout> | null = null;
	let disposed = false;

	const clearFallback = () => {
		if (fallback) clearTimeout(fallback);
		fallback = null;
	};

	return {
		domReady() {
			if (disposed) return;
			clearFallback();
			up.fire("dom-ready");
			painted.fire("dom-ready");
		},
		heartbeat() {
			if (disposed) return;
			up.fire("heartbeat");
			if (painted.fired || fallback) return;
			fallback = setTimeout(() => {
				fallback = null;
				painted.fire("heartbeat-fallback");
			}, paintFallbackMs);
		},
		onUp: (fn) => up.add(fn),
		onPainted: (fn) => painted.add(fn),
		dispose() {
			disposed = true;
			clearFallback();
			up.clear();
			painted.clear();
		},
	};
}
