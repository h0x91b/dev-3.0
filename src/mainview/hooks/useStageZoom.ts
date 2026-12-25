import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { containedPictureBox, type StageBox } from "../components/ReviewMarkerLayer";
import { clampTransform, CONTROLS_CLEARANCE, IDENTITY, MAX_SCALE, MIN_SCALE, useSharedZoom, type SharedZoom, type ZoomTransform } from "./usePinchZoom";

interface StageFrame { picture: StageBox; /** The picture's width at scale 1. */ fittedWidth: number; width: number; height: number }

/** A long screenshot fits at a small fraction of its size: always allow its real pixels. */
const maxScaleOf = (frame: StageFrame | null, naturalWidth: number | null) =>
	naturalWidth && frame && frame.fittedWidth > 0 ? Math.max(MAX_SCALE, naturalWidth / frame.fittedWidth) : MAX_SCALE;

/** Where a box of the unzoomed surface is drawn once the surface's content is zoomed. */
export function zoomedBox(box: StageBox, t: ZoomTransform, width: number, height: number): StageBox {
	return {
		left: width / 2 + t.x + (box.left - width / 2) * t.scale,
		top: height / 2 + t.y + (box.top - height / 2) * t.scale,
		width: box.width * t.scale,
		height: box.height * t.scale,
	};
}

export interface StageZoom {
	zoom: SharedZoom;
	/** The picture as drawn right now, relative to the stage; markers sit exactly on it. */
	pictureBox: StageBox | null;
	/** Re-read the picture's place after the image or the layout changed. */
	measure: () => void;
	/** Slide a zoomed fitted picture until its point (0..1) is back at that place of the stage. */
	holdPoint: (point: { x: number; y: number }, at: { left: number; top: number }) => void;
}

/**
 * The zoom of the viewer's single picture. A fitted picture is moved by a CSS transform; a fit-width one
 * (`scrolls`) grows inside its scrolling stage, so scrollbars, wheel and touch keep panning it natively.
 */
export function useStageZoom(stageRef: RefObject<HTMLElement | null>, imgRef: RefObject<HTMLImageElement | null>, scrolls: boolean, naturalWidth: number | null): StageZoom {
	const base = useSharedZoom();
	const { t, setT: setBase } = base;
	const tRef = useRef(t);
	tRef.current = t;
	const [frame, setFrame] = useState<StageFrame | null>(null);
	const frameRef = useRef<StageFrame | null>(null);
	/** The frame the current x and y were made for. */
	const shownFrameRef = useRef<StageFrame | null>(null);
	/** A scrolling view asked for, applied once the picture has its new size. */
	const pendingRef = useRef<ZoomTransform | null>(null);

	const measure = useCallback(() => {
		const img = imgRef.current;
		const stage = stageRef.current;
		if (!img || !stage) { frameRef.current = null; setFrame(null); return; }
		const host = stage.getBoundingClientRect();
		let picture: StageBox;
		if (scrolls) {
			const rect = img.getBoundingClientRect();
			picture = { left: rect.left - host.left + stage.scrollLeft, top: rect.top - host.top + stage.scrollTop, width: rect.width, height: rect.height };
		} else {
			// A fitted picture fills the stage's content box. Its own rect would be mid-animation during a zoom.
			const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(stage);
			const [left, right, top, bottom] = [paddingLeft, paddingRight, paddingTop, paddingBottom].map((value) => parseFloat(value) || 0);
			picture = containedPictureBox({ left, top, width: host.width - left - right, height: host.height - top - bottom }, { w: img.naturalWidth, h: img.naturalHeight });
		}
		frameRef.current = { picture, fittedWidth: scrolls ? picture.width / tRef.current.scale : picture.width, width: host.width, height: host.height };
		setFrame(frameRef.current);
	}, [scrolls, stageRef, imgRef]);

	/** Centre-top of the picture relative to the stage's centre: the origin a scrolling view scales around. */
	const scrollOrigin = useCallback(() => {
		const img = imgRef.current?.getBoundingClientRect();
		const host = stageRef.current?.getBoundingClientRect();
		if (!img || !host) return null;
		return { x: img.left + img.width / 2 - host.left - host.width / 2, y: img.top - host.top - host.height / 2 };
	}, [stageRef, imgRef]);

	const setT = useCallback((next: ZoomTransform) => {
		if (!scrolls) { setBase(next); return; }
		pendingRef.current = next;
		// A fresh object always renders, so the pending scroll is always applied.
		setBase({ ...next });
	}, [scrolls, setBase]);
	const read = useCallback(() => pendingRef.current ?? { ...(scrollOrigin() ?? IDENTITY), scale: tRef.current.scale }, [scrollOrigin]);
	const clamp = useCallback((next: ZoomTransform, width: number, height: number) => {
		const picture = frameRef.current?.picture;
		const max = maxScaleOf(frameRef.current, naturalWidth);
		if (scrolls) return { ...next, scale: Math.min(max, Math.max(MIN_SCALE, next.scale)) };
		return clampTransform(next, width, height, max, { width: picture?.width ?? width, height: picture?.height ?? height, below: CONTROLS_CLEARANCE });
	}, [scrolls, naturalWidth]);

	useLayoutEffect(() => {
		const pending = pendingRef.current;
		pendingRef.current = null;
		const stage = stageRef.current;
		const origin = scrollOrigin();
		if (!scrolls || !pending || !stage || !origin) return;
		stage.scrollLeft += origin.x - pending.x;
		stage.scrollTop += origin.y - pending.y;
		measure();
	}, [t, scrolls, stageRef, scrollOrigin, measure]);

	// The stage was resized (the comments panel, fullscreen): keep the same part in the middle, but not past the picture's edge.
	useLayoutEffect(() => {
		const before = shownFrameRef.current;
		shownFrameRef.current = frame;
		if (scrolls || !frame || tRef.current.scale <= MIN_SCALE) return;
		const grown = before && before.picture.width > 0 ? frame.picture.width / before.picture.width : 1;
		const next = clamp({ scale: tRef.current.scale, x: tRef.current.x * grown, y: tRef.current.y * grown }, frame.width, frame.height);
		if (next.scale !== tRef.current.scale || next.x !== tRef.current.x || next.y !== tRef.current.y) setBase(next);
	}, [frame, scrolls, clamp, setBase]);

	const holdPoint = useCallback((point: { x: number; y: number }, at: { left: number; top: number }) => {
		measure();
		const now = frameRef.current;
		if (!now || scrolls || tRef.current.scale <= MIN_SCALE) return;
		shownFrameRef.current = now;
		const box = zoomedBox(now.picture, tRef.current, now.width, now.height);
		const { scale, x, y } = tRef.current;
		setBase(clamp({ scale, x: x + at.left - box.left - point.x * box.width, y: y + at.top - box.top - point.y * box.height }, now.width, now.height));
	}, [measure, scrolls, clamp, setBase]);

	const maxScale = maxScaleOf(frame, naturalWidth);
	const zoom = useMemo<SharedZoom>(() => ({ ...base, setT, clamp, maxScale, ...(scrolls ? { read } : {}) }), [base, setT, clamp, maxScale, read, scrolls]);
	const pictureBox = useMemo(() => frame && (scrolls ? frame.picture : zoomedBox(frame.picture, t, frame.width, frame.height)), [frame, scrolls, t]);
	return { zoom, pictureBox, measure, holdPoint };
}
