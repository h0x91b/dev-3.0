import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";

export const MIN_SCALE = 1;
export const MAX_SCALE = 6;
/** One press of a zoom button or key. */
export const ZOOM_STEP = 1.5;
/** How much closer each double-tap / double-click goes; at the maximum the next one returns to the fitted view. */
export const DOUBLE_TAP_FACTOR = 2.5;

/** How far past its bottom edge a zoomed picture may move, so nothing stays under the zoom buttons. */
export const CONTROLS_CLEARANCE = 64;

export interface ZoomTransform {
	scale: number;
	/** Translation in px, applied AFTER scaling around the element's centre. */
	x: number;
	y: number;
}

export const IDENTITY: ZoomTransform = { scale: 1, x: 0, y: 0 };

/**
 * Clamp the scale, and the translation so the picture (`content`, unzoomed; the whole `rectW` x `rectH`
 * element by default) stops at the element's edges, or `below` px past the bottom one. Origin: the centre.
 */
export function clampTransform(t: ZoomTransform, rectW: number, rectH: number, maxScale = MAX_SCALE, content: { width: number; height: number; below?: number } = { width: rectW, height: rectH }, minScale = MIN_SCALE): ZoomTransform {
	const scale = Math.min(maxScale, Math.max(minScale, t.scale));
	if (scale <= MIN_SCALE) return { scale, x: 0, y: 0 };
	const maxX = Math.max(0, (content.width * scale - rectW) / 2);
	const maxY = Math.max(0, (content.height * scale - rectH) / 2);
	return {
		scale,
		x: Math.min(maxX, Math.max(-maxX, t.x)),
		y: Math.min(maxY, Math.max(-maxY - (content.below ?? 0), t.y)),
	};
}

/**
 * Return a transform that scales to `targetScale` while keeping the content
 * point currently under (`px`, `py`) — coordinates relative to the element's
 * centre — anchored in place. Result is NOT clamped; clamp the output yourself.
 */
export function zoomAt(t: ZoomTransform, px: number, py: number, targetScale: number): ZoomTransform {
	const ratio = targetScale / t.scale;
	return {
		scale: targetScale,
		x: px - (px - t.x) * ratio,
		y: py - (py - t.y) * ratio,
	};
}

const TAP_MOVE_PX = 10;
const TAP_MAX_MS = 300;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;

export interface PinchZoom {
	/** Ref callback — attach to the element that both captures gestures and is
	 * the reference box for centre/clamp math (usually the stage container). */
	setNode: (node: HTMLElement | null) => void;
	/** CSS transform for the zoomable content. */
	transform: string;
	/** True while zoomed in (scale > 1) — drives cursor / pan affordances. */
	zoomed: boolean;
	/** Reset to the neutral (unzoomed, centred) state. */
	reset: () => void;
	/** Forget the gesture under way without touching the zoom. */
	dropGesture: () => void;
	/** Whether transform changes should animate (off during an active gesture). */
	animated: boolean;
}

export interface PictureScales {
	opening: number;
	min: number;
	fit: number;
	fill: number;
	axis: "width" | "height" | null;
}

export function fillNext({ t, scales }: SharedZoom): boolean {
	if (!scales || scales.fill <= scales.fit * 1.001) return false;
	const atCappedOpening = t.scale === scales.opening && scales.opening < scales.fill;
	return atCappedOpening || Math.abs(t.scale - scales.fit) < scales.fit * 0.001;
}

/** One zoom shared by several {@link usePinchZoom} surfaces — the compare panes, which must move as one. */
export interface SharedZoom {
	t: ZoomTransform;
	setT: (t: ZoomTransform) => void;
	animated: boolean;
	setAnimated: (on: boolean) => void;
	/** The surface gestures land on, so buttons and keys can zoom around its centre. */
	nodeRef: MutableRefObject<HTMLElement | null>;
	/** Replaces {@link clampTransform} against the surface. */
	clamp?: (t: ZoomTransform, rectW: number, rectH: number) => ZoomTransform;
	/** The largest scale `clamp` allows; {@link MAX_SCALE} when absent. */
	maxScale?: number;
	scales?: PictureScales;
	/** Given, the surface pans by native scrolling and this reads the live view back from it. */
	read?: () => ZoomTransform;
}

export function useSharedZoom(): SharedZoom {
	const [t, setT] = useState<ZoomTransform>(IDENTITY);
	const [animated, setAnimated] = useState(true);
	const nodeRef = useRef<HTMLElement | null>(null);
	return useMemo(() => ({ t, setT, animated, setAnimated, nodeRef }), [t, animated]);
}

/** Zoom to `scale` with the point (`px`, `py`), relative to the surface's centre, held in place. */
function zoomedTo(zoom: SharedZoom, node: HTMLElement, scale: number, px: number, py: number, from = zoom.read?.() ?? zoom.t): ZoomTransform {
	const { width, height } = node.getBoundingClientRect();
	const clamp = zoom.clamp ?? clampTransform;
	const limited = clamp({ ...from, scale }, width, height).scale;
	return clamp(zoomAt(from, px, py, limited), width, height);
}

/** Zoom buttons and keys: `factor` around the centre of the surface, `null` back to the fitted view. */
export function stepZoom(zoom: SharedZoom, factor: number | null): void {
	const node = zoom.nodeRef.current;
	if (!node) return;
	const { fit = 1, fill = 1 } = zoom.scales ?? {};
	let target = factor === null ? (fillNext(zoom) ? fill : fit) : zoom.t.scale * factor;
	// Stop on the whole picture before continuing down to native size.
	if (factor !== null && zoom.t.scale > fit * 1.001 && target < fit) target = fit;
	const next = zoomedTo(zoom, node, target, 0, 0);
	// A stage that grew can leave the scale past the new maximum: zooming in must not shrink the picture.
	if (factor !== null && factor > 1 && next.scale <= zoom.t.scale) return;
	zoom.setAnimated(true);
	zoom.setT(next);
}

/**
 * What a single pointer does: `pan` drags the zoomed picture and double-taps; `touch-pan` leaves the
 * mouse and pen to the markers but lets a finger drag; `none` leaves every single pointer to them.
 */
export type SinglePress = "pan" | "touch-pan" | "none";

/** WebKit's trackpad pinch: Safari and the macOS app send this instead of a ctrl-wheel. */
interface WebKitGestureEvent extends Event { scale: number; clientX: number; clientY: number }

/**
 * Pinch (touch, ctrl-wheel, WebKit gestures), Ctrl/⌘ + wheel, drag or wheel pan, and double-tap on one surface.
 * Inert while not `enabled`. Surfaces given the same `shared` state zoom and pan together.
 */
export function usePinchZoom(enabled: boolean, shared?: SharedZoom, press: SinglePress = "pan"): PinchZoom {
	const own = useSharedZoom();
	const zoom = shared ?? own;
	const { t, animated } = zoom;
	const [node, setNode] = useState<HTMLElement | null>(null);
	const zoomRef = useRef(zoom);
	zoomRef.current = zoom;
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;
	const pressRef = useRef(press);
	pressRef.current = press;
	const tRef = useRef(t);
	tRef.current = t;

	/** Forgets the gesture under way, so it cannot move whatever comes on stage next. */
	const dropGestureRef = useRef(() => {});
	const dropGesture = useCallback(() => dropGestureRef.current(), []);

	const reset = useCallback(() => {
		dropGestureRef.current();
		zoomRef.current.setAnimated(true);
		zoomRef.current.setT(IDENTITY);
	}, []);

	// Snap back to identity whenever gestures get disabled (e.g. a clip came on stage).
	useEffect(() => {
		if (!enabled) zoomRef.current.setT(IDENTITY);
	}, [enabled]);

	useEffect(() => {
		if (!node) return;
		const { nodeRef } = zoomRef.current;
		nodeRef.current = node;
		const setAnimated = (on: boolean) => zoomRef.current.setAnimated(on);
		// Events can outrun renders, so the latest value is kept here as well.
		const setT = (next: ZoomTransform) => { tRef.current = next; zoomRef.current.setT(next); };
		const view = () => zoomRef.current.read?.() ?? tRef.current;

		const pointers = new Map<number, { x: number; y: number }>();
		let pinch: { dist: number; t: ZoomTransform; midX: number; midY: number } | null = null;
		let pan: { px: number; py: number; x: number; y: number } | null = null;
		let multiTouch = false;
		let tapStart: { x: number; y: number; time: number } | null = null;
		let lastTap: { x: number; y: number; time: number } | null = null;
		let gestureScale: number | null = null;

		dropGestureRef.current = () => { pointers.clear(); pinch = pan = tapStart = lastTap = gestureScale = null; multiTouch = false; };

		const centre = () => {
			const r = node.getBoundingClientRect();
			return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
		};
		const clamp = (next: ZoomTransform) => {
			const { w, h } = centre();
			return (zoomRef.current.clamp ?? clampTransform)(next, w, h);
		};
		const zoomTo = (scale: number, clientX: number, clientY: number) => {
			const { cx, cy } = centre();
			setT(zoomedTo(zoomRef.current, node, scale, clientX - cx, clientY - cy, view()));
		};
		const startPan = (x: number, y: number) => {
			const from = view();
			pan = { px: x, py: y, x: from.x, y: from.y };
			setAnimated(false);
		};
		/** A finger pans a scrolling surface natively; everything else is panned here. */
		const pansHere = (e: PointerEvent) => pressRef.current !== "none" && !(zoomRef.current.read && e.pointerType === "touch");

		/** A press on the surface's own scrollbar, which lies outside its client box. */
		const onScrollbar = (e: PointerEvent) => {
			if (e.target !== node || node.clientWidth === 0) return false;
			const r = node.getBoundingClientRect();
			return e.clientX - r.left >= node.clientWidth || e.clientY - r.top >= node.clientHeight;
		};

		const onDown = (e: PointerEvent) => {
			if (!enabledRef.current || e.button > 0 || onScrollbar(e)) return;
			// A captured pointer would take the click away from a marker number or the divider.
			if (pointers.size === 0 && e.target instanceof Element && e.target.closest("button, [role='slider']")) return;
			if (pressRef.current === "pan") node.setPointerCapture?.(e.pointerId);
			else if (e.pointerType !== "touch") return;
			// A primary finger starts a new touch: whatever is still listed lost its lift.
			if (e.isPrimary && e.pointerType === "touch") { pointers.clear(); pinch = pan = null; multiTouch = false; }
			pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
			if (pointers.size === 2) {
				multiTouch = true;
				pan = null;
				const [a, b] = [...pointers.values()];
				pinch = {
					dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
					t: view(),
					midX: (a.x + b.x) / 2,
					midY: (a.y + b.y) / 2,
				};
				setAnimated(false);
			} else if (pointers.size === 1) {
				tapStart = { x: e.clientX, y: e.clientY, time: performance.now() };
				if ((zoomRef.current.read || tRef.current.scale > MIN_SCALE) && pansHere(e)) startPan(e.clientX, e.clientY);
			}
		};

		const onMove = (e: PointerEvent) => {
			if (!pointers.has(e.pointerId)) return;
			pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
			if (pinch && pointers.size >= 2) {
				e.preventDefault();
				const [a, b] = [...pointers.values()];
				const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
				const { cx, cy } = centre();
				const { scale } = clamp({ ...pinch.t, scale: (pinch.t.scale * dist) / pinch.dist });
				// Content point anchored under the original pinch midpoint.
				const anchorX = (pinch.midX - cx - pinch.t.x) / pinch.t.scale;
				const anchorY = (pinch.midY - cy - pinch.t.y) / pinch.t.scale;
				const midX = (a.x + b.x) / 2 - cx;
				const midY = (a.y + b.y) / 2 - cy;
				setT(clamp({ scale, x: midX - anchorX * scale, y: midY - anchorY * scale }));
			} else if (pan && pointers.size === 1) {
				e.preventDefault();
				setT(clamp({ scale: tRef.current.scale, x: pan.x + (e.clientX - pan.px), y: pan.y + (e.clientY - pan.py) }));
			}
		};

		const maybeDoubleTap = (e: PointerEvent) => {
			if (multiTouch || !tapStart) return;
			const moved = Math.hypot(e.clientX - tapStart.x, e.clientY - tapStart.y);
			const dur = performance.now() - tapStart.time;
			if (moved > TAP_MOVE_PX || dur > TAP_MAX_MS) return;
			const now = performance.now();
			if (lastTap && now - lastTap.time < DOUBLE_TAP_MS && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < DOUBLE_TAP_PX) {
				lastTap = null;
				setAnimated(true);
				const { scale } = tRef.current;
				const deeper = clamp({ ...view(), scale: scale * DOUBLE_TAP_FACTOR }).scale;
				zoomTo(deeper > scale * 1.01 ? deeper : zoomRef.current.scales?.fit ?? 1, e.clientX, e.clientY);
			} else {
				lastTap = { x: e.clientX, y: e.clientY, time: now };
			}
		};

		const onUp = (e: PointerEvent) => {
			if (!pointers.delete(e.pointerId)) return;
			if (node.hasPointerCapture?.(e.pointerId)) node.releasePointerCapture(e.pointerId);
			if (pointers.size < 2) pinch = null;
			if (pointers.size === 1 && (zoomRef.current.read || tRef.current.scale > MIN_SCALE) && pansHere(e)) {
				// Hand the surviving finger a fresh pan anchor after a pinch ends.
				const [pt] = [...pointers.values()];
				startPan(pt.x, pt.y);
			}
			if (pointers.size === 0) {
				if (enabledRef.current && e.type === "pointerup" && pressRef.current === "pan") maybeDoubleTap(e);
				pan = null;
				tapStart = null;
				multiTouch = false;
				setAnimated(true);
			}
		};

		const onWheel = (e: WheelEvent) => {
			if (!enabledRef.current) return;
			// Firefox reports a mouse wheel in lines.
			const unit = e.deltaMode === 1 ? 16 : 1;
			if (e.ctrlKey || e.metaKey) {
				e.preventDefault();
				setAnimated(false);
				zoomTo(tRef.current.scale * Math.exp((-e.deltaY * unit) / 200), e.clientX, e.clientY);
				return;
			}
			if (zoomRef.current.read || tRef.current.scale <= MIN_SCALE) return;
			e.preventDefault();
			setAnimated(false);
			const { scale, x, y } = tRef.current;
			// Not every engine turns Shift + wheel into a sideways delta itself.
			const sideways = e.shiftKey && e.deltaX === 0;
			setT(clamp({ scale, x: x - (sideways ? e.deltaY : e.deltaX) * unit, y: y - (sideways ? 0 : e.deltaY) * unit }));
		};

		const onGestureStart = (e: Event) => {
			if (!enabledRef.current) return;
			e.preventDefault();
			// iOS sends these on top of the pointers that already drive the pinch.
			gestureScale = pointers.size > 0 ? null : 1;
		};
		const onGestureChange = (event: Event) => {
			if (!enabledRef.current) return;
			event.preventDefault();
			const e = event as WebKitGestureEvent;
			if (gestureScale === null || pointers.size > 0) return;
			setAnimated(false);
			zoomTo((tRef.current.scale * e.scale) / gestureScale, e.clientX, e.clientY);
			gestureScale = e.scale;
		};
		const onGestureEnd = () => { gestureScale = null; };
		// Without this, two fingers on a scrolling surface scroll it and cancel the pinch.
		const onTouch = (e: TouchEvent) => { if (enabledRef.current && e.touches.length > 1 && e.cancelable) e.preventDefault(); };

		// Focus on an off-screen marker scrolls even a clipped surface, which would shift it behind the zoom's back.
		const onScroll = () => {
			if (zoomRef.current.read || (node.scrollLeft === 0 && node.scrollTop === 0)) return;
			node.scrollLeft = 0;
			node.scrollTop = 0;
		};

		node.addEventListener("scroll", onScroll);
		node.addEventListener("pointerdown", onDown);
		node.addEventListener("pointermove", onMove, { passive: false });
		node.addEventListener("pointerup", onUp);
		node.addEventListener("pointercancel", onUp);
		node.addEventListener("wheel", onWheel, { passive: false });
		node.addEventListener("gesturestart", onGestureStart, { passive: false });
		node.addEventListener("gesturechange", onGestureChange, { passive: false });
		node.addEventListener("gestureend", onGestureEnd);
		node.addEventListener("touchstart", onTouch, { passive: false });
		node.addEventListener("touchmove", onTouch, { passive: false });
		return () => {
			if (nodeRef.current === node) nodeRef.current = null;
			dropGestureRef.current = () => {};
			node.removeEventListener("scroll", onScroll);
			node.removeEventListener("pointerdown", onDown);
			node.removeEventListener("pointermove", onMove);
			node.removeEventListener("pointerup", onUp);
			node.removeEventListener("pointercancel", onUp);
			node.removeEventListener("wheel", onWheel);
			node.removeEventListener("gesturestart", onGestureStart);
			node.removeEventListener("gesturechange", onGestureChange);
			node.removeEventListener("gestureend", onGestureEnd);
			node.removeEventListener("touchstart", onTouch);
			node.removeEventListener("touchmove", onTouch);
		};
	}, [node]);

	return {
		setNode,
		transform: `translate(${t.x}px, ${t.y}px) scale(${t.scale})`,
		zoomed: t.scale > MIN_SCALE,
		reset,
		dropGesture,
		animated,
	};
}
