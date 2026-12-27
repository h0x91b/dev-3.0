import { type OrbitState, pan, rotate, zoom } from "./orbit";

/** Degrees for a drag across the whole height of the view. */
const TURN_PER_VIEW = 220;
const CLICK_SLOP = 4;

export interface OrbitTarget {
	readonly camera: OrbitState;
	readonly aspect: number;
	look(state: OrbitState): void;
}

/** WebKit's trackpad pinch: Safari and the macOS app send this instead of a ctrl-wheel. */
type WebKitGesture = Event & { scale: number; clientX: number; clientY: number };

export interface OrbitGestureOptions {
	onMenu: (at: { x: number; y: number }) => void;
	/** A press that never moved: -1…1 across the view, -1…1 up. */
	onClick?: (at: { x: number; y: number }) => void;
	/** The left button and one finger belong to a drawing tool now; the rest still moves the camera. */
	drawing?: () => boolean;
}

/**
 * Mouse: drag turns, right, middle or Shift drag pans, the wheel zooms to the pointer. Trackpad: the same, and a pinch
 * zooms. Touch: one finger turns, two pan and pinch. A right click that never moved asks for the menu.
 */
export function attachOrbitGestures(node: HTMLElement, target: () => OrbitTarget | null, { onMenu, onClick, drawing }: OrbitGestureOptions): () => void {
	const fingers = new Map<number, { x: number; y: number }>();
	let panning = false;
	let menuAt: { x: number; y: number } | null = null;
	let clickAt: { x: number; y: number } | null = null;
	let drawn = false;
	let gesture = 1;

	const inView = (x: number, y: number) => {
		const rect = node.getBoundingClientRect();
		return { x: ((x - rect.left) / rect.width) * 2 - 1, y: 1 - ((y - rect.top) / rect.height) * 2 };
	};
	const zoomAt = (factor: number, x: number, y: number) => {
		const scene = target();
		scene?.look(zoom(scene.camera, factor, inView(x, y), scene.aspect));
	};
	const spread = () => {
		const [a, b] = [...fingers.values()];
		return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
	};

	const down = (e: PointerEvent) => {
		if (!target() || (e.pointerType !== "touch" && fingers.size > 0)) return;
		// A marker's number sits on the stage and keeps its own clicks.
		if (e.target instanceof Element && e.target.closest("button")) return;
		drawn = e.button === 0 && !!drawing?.();
		if (drawn && e.pointerType !== "touch") return;
		// Mouse capture keeps a drag alive past the edge of the stage.
		if (!drawn) {
			try {
				node.setPointerCapture(e.pointerId);
			} catch {
				// The pointer is already gone.
			}
		}
		fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		panning = e.button === 1 || e.button === 2 || e.shiftKey;
		clickAt = e.button === 0 && !e.shiftKey && !drawn && fingers.size === 1 ? { x: e.clientX, y: e.clientY } : null;
		menuAt = e.button === 2 ? { x: e.clientX, y: e.clientY } : null;
		// The middle button would start the browser's own scrolling.
		if (e.button === 1) e.preventDefault();
	};
	const move = (e: PointerEvent) => {
		const last = fingers.get(e.pointerId);
		const scene = target();
		if (!last || !scene) return;
		const height = node.clientHeight || 1;
		if (fingers.size === 2) {
			const before = spread();
			fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
			const now = spread();
			scene.look(pan(scene.camera, (now.x - before.x) / height, (now.y - before.y) / height));
			zoomAt(before.apart / now.apart, now.x, now.y);
			return;
		}
		if (menuAt && Math.hypot(e.clientX - menuAt.x, e.clientY - menuAt.y) > CLICK_SLOP) menuAt = null;
		if (menuAt) return;
		if (clickAt && Math.hypot(e.clientX - clickAt.x, e.clientY - clickAt.y) > (e.pointerType === "touch" ? 2 * CLICK_SLOP : CLICK_SLOP)) clickAt = null;
		const [x, y] = [e.clientX - last.x, e.clientY - last.y];
		fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (fingers.size > 2 || drawn) return;
		scene.look(panning ? pan(scene.camera, x / height, y / height) : rotate(scene.camera, (-x / height) * TURN_PER_VIEW, (y / height) * TURN_PER_VIEW));
	};
	const up = (e: PointerEvent) => {
		if (!fingers.delete(e.pointerId)) return;
		if (menuAt && e.type === "pointerup") onMenu(menuAt);
		menuAt = null;
		if (clickAt && e.type === "pointerup") onClick?.(inView(e.clientX, e.clientY));
		clickAt = null;
	};
	const wheel = (e: WheelEvent) => {
		e.preventDefault();
		// Firefox reports a mouse wheel in lines.
		const unit = e.deltaMode === 1 ? 16 : 1;
		zoomAt(Math.exp(Math.max(-120, Math.min(120, e.deltaY * unit)) * (e.ctrlKey ? 0.01 : 0.0022)), e.clientX, e.clientY);
	};
	const gestureStart = (e: Event) => { e.preventDefault(); gesture = 1; };
	const gestureChange = (raw: Event) => {
		raw.preventDefault();
		if (fingers.size > 0) return;
		const e = raw as WebKitGesture;
		zoomAt(gesture / e.scale, e.clientX, e.clientY);
		gesture = e.scale;
	};
	// macOS opens the menu on press, before a right drag can say it is one: `up` opens ours instead.
	const menu = (e: Event) => { e.preventDefault(); e.stopPropagation(); };

	const listeners: [string, (e: never) => void, AddEventListenerOptions?][] = [
		["pointerdown", down], ["pointermove", move], ["pointerup", up], ["pointercancel", up], ["wheel", wheel, { passive: false }],
		["gesturestart", gestureStart, { passive: false }], ["gesturechange", gestureChange, { passive: false }], ["contextmenu", menu],
	];
	for (const [type, listener, options] of listeners) node.addEventListener(type, listener as EventListener, options);
	return () => { for (const [type, listener, options] of listeners) node.removeEventListener(type, listener as EventListener, options); };
}

/** Angles a drag of the cube turns the camera by: the cube is small, so it goes further than a drag on the stage. */
export const CUBE_TURN_PER_PIXEL = 0.9;
