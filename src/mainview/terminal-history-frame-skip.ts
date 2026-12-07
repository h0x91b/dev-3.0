/**
 * Stop a terminal scrolled into its history from repainting every row on every frame.
 *
 * ghostty-web's render loop calls `render()` on every animation frame. At the live
 * screen it repaints only dirty rows, but once `viewportY > 0` it marks EVERY row
 * for repaint, every frame, whether or not anything changed — and each row re-reads
 * the whole viewport out of WASM. A pane left scrolled up kept a core ~40% busy
 * while idle (issue #2484).
 *
 * This wrapper skips such a frame when nothing the vendor would react to has changed
 * since the last painted one: the buffer is clean, and the viewport, scrollback
 * length, selection, hovered link, scrollbar opacity, canvas size and paint settings
 * are all the same. Anything it cannot read paints as before.
 */

/** The renderer surface we wrap — structurally compatible with `CanvasRenderer`. */
interface SkippableRenderer {
	render(
		buffer: unknown,
		forceAll?: boolean,
		viewportY?: number,
		scrollbackProvider?: unknown,
		scrollbarOpacity?: number,
	): void;
}

/** The live terminal state the decision reads, independent of any buffer view a wrapper hands in. */
export interface HistoryFrameSource {
	/** Whether the buffer changed since the last painted frame (ghostty's render state). */
	isDirty(): boolean;
	scrollbackLength(): number;
}

/** `CanvasRenderer` private state that changes what a frame paints. */
interface VendorPaintState {
	canvas?: { width: number; height: number };
	theme?: unknown;
	fontSize?: number;
	fontFamily?: string;
	devicePixelRatio?: number;
	metrics?: { width: number; height: number };
	hoveredHyperlinkId?: number;
	hoveredLinkRange?: unknown;
	selectionManager?: {
		hasSelection(): boolean;
		getSelectionCoords(): unknown;
		getDirtySelectionRows(): { size: number };
	};
}

const ORIGINAL_RENDER = Symbol.for("dev3.terminalHistoryFrameSkip.originalRender");

type WrappedRenderer = SkippableRenderer & {
	[ORIGINAL_RENDER]?: SkippableRenderer["render"];
};

export interface HistoryFrameSkip {
	/** Frames skipped since install — for tests and diagnostics. */
	framesSkipped(): number;
	/** Restore the render this wrapped. Safe to call twice. */
	dispose(): void;
}

/** Everything besides buffer content that changes the pixels of a history frame. */
function frameKey(
	vendor: VendorPaintState,
	viewportY: number,
	scrollbarOpacity: number | undefined,
	scrollbackLength: number,
): unknown[] {
	const selection = vendor.selectionManager;
	return [
		viewportY,
		scrollbarOpacity,
		scrollbackLength,
		vendor.canvas?.width,
		vendor.canvas?.height,
		vendor.theme,
		vendor.fontSize,
		vendor.fontFamily,
		vendor.devicePixelRatio,
		vendor.metrics?.width,
		vendor.metrics?.height,
		vendor.hoveredHyperlinkId,
		JSON.stringify(vendor.hoveredLinkRange ?? null),
		selection ? JSON.stringify(selection.hasSelection() ? selection.getSelectionCoords() : null) : null,
	];
}

function sameKey(a: unknown[] | null, b: unknown[]): boolean {
	if (!a || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (!Object.is(a[i], b[i])) return false;
	}
	return true;
}

export function installHistoryFrameSkip(renderer: SkippableRenderer, source: HistoryFrameSource): HistoryFrameSkip {
	const target = renderer as WrappedRenderer;
	let skipped = 0;
	/** What the last painted history frame showed; null forces the next frame to paint. */
	let lastPainted: unknown[] | null = null;

	if (!target[ORIGINAL_RENDER] && typeof renderer.render === "function") {
		const original = renderer.render;
		target[ORIGINAL_RENDER] = original;
		target.render = function historyFrameSkip(
			buffer: unknown,
			forceAll?: boolean,
			viewportY?: number,
			scrollbackProvider?: unknown,
			scrollbarOpacity?: number,
		) {
			const inHistory = (viewportY ?? 0) > 0;
			const vendor = this as unknown as VendorPaintState;
			if (inHistory && !forceAll && lastPainted) {
				try {
					const pendingSelectionRows = vendor.selectionManager?.getDirtySelectionRows().size ?? 0;
					if (
						pendingSelectionRows === 0 &&
						!source.isDirty() &&
						sameKey(lastPainted, frameKey(vendor, viewportY ?? 0, scrollbarOpacity, source.scrollbackLength()))
					) {
						skipped += 1;
						return;
					}
				} catch {
					/* unreadable: paint as the vendor would */
				}
			}
			lastPainted = null;
			original.call(this, buffer, forceAll, viewportY, scrollbackProvider, scrollbarOpacity);
			if (!inHistory) return;
			// Read after the paint: that is the state now on the canvas.
			try {
				lastPainted = frameKey(vendor, viewportY ?? 0, scrollbarOpacity, source.scrollbackLength());
			} catch {
				lastPainted = null;
			}
		};
	}

	return {
		framesSkipped: () => skipped,
		dispose() {
			const original = target[ORIGINAL_RENDER];
			if (!original) return;
			target.render = original;
			delete target[ORIGINAL_RENDER];
		},
	};
}
