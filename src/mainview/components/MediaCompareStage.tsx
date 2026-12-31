import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SharedImage } from "../../shared/types";
import { useT } from "../i18n";
import { paletteShortcutKeys } from "../keymap";
import { isMac, isRemote } from "../utils/platform";
import { clampTransform, MIN_SCALE, usePinchZoom, type PictureScales, type SharedZoom } from "../hooks/usePinchZoom";
import { pictureScales, zoomedBox } from "../hooks/useStageZoom";
import { primeFirstFrame } from "../utils/video-first-frame";
import type { ReviewMarker, ReviewMarkerKind } from "../../shared/review";
import ReviewMarkerLayer, { containedPictureBox, type MarkerShape, type SavedMarks, type StageBox } from "./ReviewMarkerLayer";
import {
	followerTarget,
	formatCompareTime,
	isInsideLoop,
	loopWrap,
	stepWipe,
	syncStep,
	wipeClipPath,
	wipeClipPathA,
	wipeFractionAt,
	type CompareLayout,
	type CompareSide,
	type LoopRange,
} from "../utils/media-compare";

const ICON = "'JetBrainsMono Nerd Font Mono'";
const SPEAKER = "\uf028";

/**
 * Keeps `follower` on `master`'s clock: play/pause/rate mirror at once, and while
 * playing a frame loop corrects drift (speed nudge, or a seek when it is large).
 * Also runs the loop: past the out point the master jumps back to the in point,
 * and a seek outside the range ends the loop. The follower's own `seeked` re-checks,
 * because a master seek that lands while the follower is still seeking is skipped.
 */
function useCompareSync(master: HTMLVideoElement | null, follower: HTMLVideoElement | null, loop: LoopRange | null, onLoopEnd: () => void) {
	const loopRef = useRef(loop);
	loopRef.current = loop;
	const onLoopEndRef = useRef(onLoopEnd);
	onLoopEndRef.current = onLoopEnd;
	useEffect(() => {
		if (!master || !follower) return;
		let raf = 0;
		const apply = () => {
			const action = syncStep({
				masterTime: master.currentTime,
				masterRate: master.playbackRate,
				masterPaused: master.paused,
				followerTime: follower.currentTime,
				followerDuration: follower.duration,
				followerSeeking: follower.seeking,
			});
			if (action.kind === "hold") {
				if (!follower.paused) follower.pause();
				if (Math.abs(follower.currentTime - action.time) > 0.05) follower.currentTime = action.time;
				return;
			}
			if (action.kind === "seek") follower.currentTime = action.time;
			if (follower.playbackRate !== action.rate) follower.playbackRate = action.rate;
			if (master.paused) { if (!follower.paused) follower.pause(); }
			else if (follower.paused && !follower.ended) void follower.play().catch(() => {});
		};
		const tick = () => {
			const range = loopRef.current;
			const back = range && !master.paused ? loopWrap(master.currentTime, range) : null;
			if (back !== null) master.currentTime = back;
			apply();
			raf = requestAnimationFrame(tick);
		};
		const start = () => { cancelAnimationFrame(raf); apply(); raf = requestAnimationFrame(tick); };
		const stop = () => { cancelAnimationFrame(raf); apply(); };
		const onSeeked = () => {
			const range = loopRef.current;
			if (range && !isInsideLoop(master.currentTime, range)) onLoopEndRef.current();
			apply();
		};
		const onEnded = () => {
			const range = loopRef.current;
			if (!range) return;
			master.currentTime = range.start;
			void master.play().catch(() => {});
		};
		master.addEventListener("play", start);
		master.addEventListener("pause", stop);
		master.addEventListener("seeking", apply);
		master.addEventListener("seeked", onSeeked);
		master.addEventListener("ratechange", apply);
		master.addEventListener("ended", onEnded);
		follower.addEventListener("loadedmetadata", apply);
		follower.addEventListener("seeked", apply);
		if (master.paused) apply();
		else start();
		return () => {
			cancelAnimationFrame(raf);
			master.removeEventListener("play", start);
			master.removeEventListener("pause", stop);
			master.removeEventListener("seeking", apply);
			master.removeEventListener("seeked", onSeeked);
			master.removeEventListener("ratechange", apply);
			master.removeEventListener("ended", onEnded);
			follower.removeEventListener("loadedmetadata", apply);
			follower.removeEventListener("seeked", apply);
			follower.pause();
		};
	}, [master, follower]);
}

/**
 * Only one side is heard. Both are silenced with `muted`, never `volume`, which iOS
 * Safari ignores; the user's own mute lives in the viewer and arrives as `muted`.
 */
function useCompareAudio(master: HTMLVideoElement | null, follower: HTMLVideoElement | null, audible: CompareSide, muted: boolean) {
	useEffect(() => {
		if (!master || !follower) return;
		master.muted = muted || audible !== "a";
		follower.muted = muted || audible !== "b";
	}, [master, follower, audible, muted]);
}

export interface CompareScales extends PictureScales {
	content: { width: number; height: number };
}

interface MediaCompareStageProps {
	kind: "video" | "image";
	a: SharedImage;
	b: SharedImage;
	/** Data URL (image) or streaming URL (video); "__error__" marks a failed load. */
	aUrl?: string;
	bUrl?: string;
	layout: CompareLayout;
	audible: CompareSide;
	/** The user's mute (the transport bar's button), on top of the A/B choice. */
	muted: boolean;
	loop: LoopRange | null;
	onLoopEnd: () => void;
	/** The A video is the master clock: the viewer's transport bar and keys drive it. */
	attachMaster: (node: HTMLVideoElement | null) => void;
	/** `onLoadedMetadata` of the master: puts it back on the playhead the stage had before it mounted. */
	resumeMaster: (video: HTMLVideoElement) => void;
	zoom: SharedZoom;
	onScales: (scales?: CompareScales) => void;
	onDurations: (durations: { a: number; b: number } | null) => void;
	/** Review markers over each version; absent where comments cannot be stored. */
	marking?: CompareMarking;
	/** The wipe divider as 0..1 of the frame; given, the divider is controlled (a comment restores it). */
	wipe?: number;
	onWipe?: (fraction: number) => void;
}

/** What the viewer hands the stage to draw and place review markers on A and B. */
export interface CompareMarking {
	/** Draw the layers at all: marking is on, or stored markers belong to this moment. */
	visible: boolean;
	/** A gesture on a version adds a marker of `tool` to it. */
	placing: boolean;
	/** The next marker opens the comments, which narrows the panes. */
	opensAside: boolean;
	tool: ReviewMarkerKind;
	/** Free-hand line width, as a fraction of the picture's longer side. */
	stroke?: number;
	/** Ink of the next free-hand stroke; numbers and colours are shared by A and B. */
	strokeColor?: string;
	/** The comment being written, split by the version each marker sits on. */
	draft: Record<CompareSide, ReviewMarker[]>;
	saved: Record<CompareSide, SavedMarks[]>;
	selected: number | null;
	onSelect: (n: number | null) => void;
	onAdd: (side: CompareSide, marker: MarkerShape) => void;
	onRemove: (n: number) => void;
	onActivate?: (commentId: string) => void;
}

/** Tracks an element's size, so a picture box follows the pane through resizes and fullscreen. */
function useElementSize(): [(node: HTMLElement | null) => void, { width: number; height: number }] {
	const [node, setNode] = useState<HTMLElement | null>(null);
	const [size, setSize] = useState({ width: 0, height: 0 });
	useEffect(() => {
		if (!node) return;
		const measure = () => {
			const rect = node.getBoundingClientRect();
			setSize((prev) => (prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height }));
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(node);
		return () => observer?.disconnect();
	}, [node]);
	return [setNode, size];
}

/**
 * The compare stage of the media viewer: A and B side by side in two panes that
 * zoom and pan as one, or stacked in one frame with B clipped right of a
 * draggable divider. Videos follow A's clock (see {@link useCompareSync}).
 */
export default function MediaCompareStage({ kind, a, b, aUrl, bUrl, layout, audible, muted, loop, onLoopEnd, attachMaster, resumeMaster, zoom, onScales, onDurations, marking, wipe: wipeProp, onWipe }: MediaCompareStageProps) {
	const t = useT();
	const [master, setMaster] = useState<HTMLVideoElement | null>(null);
	const [follower, setFollower] = useState<HTMLVideoElement | null>(null);
	const [ownWipe, setOwnWipe] = useState(0.5);
	const wipe = wipeProp ?? ownWipe;
	// Key repeats land before a re-render, so each step reads the latest value, not this render's.
	const wipeRef = useRef(wipe);
	wipeRef.current = wipe;
	const setWipe = (next: React.SetStateAction<number>) => {
		const fraction = typeof next === "function" ? next(wipeRef.current) : next;
		wipeRef.current = fraction;
		setOwnWipe(fraction);
		onWipe?.(fraction);
	};
	// Natural picture size per version: markers are normalised to the picture, not the pane.
	const [natural, setNatural] = useState<Partial<Record<CompareSide, { w: number; h: number }>>>({});
	const noteNatural = (side: CompareSide, w: number, h: number) => {
		if (w > 0 && h > 0) setNatural((prev) => (prev[side]?.w === w && prev[side]?.h === h ? prev : { ...prev, [side]: { w, h } }));
	};
	const [paneARef, paneA] = useElementSize();
	const [paneBRef, paneB] = useElementSize();
	const [frameRef, frame] = useElementSize();
	// URLs the engine could not play: a black pane would read as a black frame. Keyed by URL,
	// so a re-minted URL for the same clip gets its chance.
	const [undecodable, setUndecodable] = useState<ReadonlySet<string>>(() => new Set());
	const press = !marking?.placing ? "pan" : marking.tool === "point" ? "touch-pan" : "none";
	const zoomA = usePinchZoom(true, zoom, press);
	const zoomB = usePinchZoom(true, zoom, press);
	const { dropGesture: dropA } = zoomA;
	const { dropGesture: dropB } = zoomB;
	useLayoutEffect(() => { dropA(); dropB(); }, [a.id, b.id, dropA, dropB]);
	// The comments panel, the layout switch and fullscreen resize the panes: keep the zoom within their edges.
	const surface = layout === "side" ? paneA : frame;
	// A pair has one transform. Fit both, allow the smaller native scale, and fill
	// only a common axis: filling a panorama and a portrait together crops both.
	const scales = useMemo(() => {
		const { width, height } = surface;
		if (kind !== "image" || !natural.a || !natural.b || !width || !height) return;
		const first = pictureScales(natural.a, width, height, false);
		const second = pictureScales(natural.b, width, height, false);
		const axis = first.axis === second.axis ? first.axis : null;
		const fill = axis ? Math.min(first.fill, second.fill) : 1;
		const opening = Math.min(fill, first.opening, second.opening);
		const min = Math.min(first.min, second.min);
		const pane = { left: 0, top: 0, width, height };
		const left = containedPictureBox(pane, natural.a);
		const right = containedPictureBox(pane, natural.b);
		const content = { width: Math.max(left.width, right.width), height: Math.max(left.height, right.height) };
		return { axis, opening, fill, fit: 1, min, content };
	}, [kind, natural, surface]);
	useLayoutEffect(() => onScales(scales), [scales, onScales]);
	const previousScales = useRef<CompareScales | undefined>(undefined);
	const surfaceRef = useRef(surface);
	const anchorRef = useRef<{ side: CompareSide; x: number; y: number; left: number; top: number } | null>(null);
	const drawnBox = (side: CompareSide, size: { width: number; height: number }) => (
		zoomedBox(containedPictureBox({ left: 0, top: 0, width: size.width, height: size.height }, natural[side] ?? null), zoom.t, size.width, size.height)
	);
	/** Where a spot (0..1) of one version is drawn now. */
	const placeOf = (side: CompareSide, spot: { x: number; y: number }) => {
		const box = drawnBox(side, surface);
		return { left: box.left + spot.x * box.width, top: box.top + spot.y * box.height };
	};
	useLayoutEffect(() => {
		if (!surface.width || scales !== zoom.scales) return;
		const before = surfaceRef.current;
		const resized = before.width !== surface.width || before.height !== surface.height;
		surfaceRef.current = surface;
		const anchor = anchorRef.current;
		anchorRef.current = null;
		let { scale, x, y } = zoom.t;
		const prior = previousScales.current;
		previousScales.current = scales;
		if (scales && scales !== prior) {
			const atOpening = prior ? prior.opening < prior.fill && scale === prior.opening : scale === 1;
			const atFill = prior && prior.fill > 1 && scale === prior.fill;
			const atNative = prior && prior.min < 1 && zoom.t.scale === prior.min;
			scale = atOpening ? scales.opening : atFill ? scales.fill : atNative ? scales.min : Math.max(scales.min, scale);
		}
		if (scale <= MIN_SCALE) {
			if (scale !== zoom.t.scale) zoom.setT({ scale, x: 0, y: 0 });
			return;
		}
		if (anchor && resized) {
			const now = placeOf(anchor.side, anchor);
			x = anchor.left - surface.width / 2 - (now.left - surface.width / 2 - x) * scale / zoom.t.scale;
			y = anchor.top - surface.height / 2 - (now.top - surface.height / 2 - y) * scale / zoom.t.scale;
		} else if (resized && before.width > 0) {
			// Keep the same part of the picture in the middle.
			const fitted = (size: { width: number; height: number }) => containedPictureBox({ left: 0, top: 0, ...size }, natural.a ?? null).width;
			const grown = fitted(surface) / fitted(before) * scale / zoom.t.scale;
			x *= grown;
			y *= grown;
		}
		const next = (zoom.clamp ?? clampTransform)({ scale, x, y }, surface.width, surface.height);
		if (next.scale !== zoom.t.scale || next.x !== zoom.t.x || next.y !== zoom.t.y) zoom.setT(next);
	// `placeOf` only reads what is listed here and the pictures' fixed sizes.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [surface.width, surface.height, scales, zoom]);
	const bindMaster = useCallback((node: HTMLVideoElement | null) => {
		setMaster(node);
		attachMaster(node);
	}, [attachMaster]);

	useCompareSync(kind === "video" ? master : null, kind === "video" ? follower : null, loop, onLoopEnd);
	useCompareAudio(kind === "video" ? master : null, kind === "video" ? follower : null, audible, muted);
	const onDurationsRef = useRef(onDurations);
	onDurationsRef.current = onDurations;
	useEffect(() => {
		if (!master || !follower) { onDurationsRef.current(null); return; }
		const report = () => onDurationsRef.current({ a: master.duration, b: follower.duration });
		report();
		master.addEventListener("durationchange", report);
		follower.addEventListener("durationchange", report);
		return () => {
			master.removeEventListener("durationchange", report);
			follower.removeEventListener("durationchange", report);
		};
	}, [master, follower]);

	const mediaStyle = { transform: zoomA.transform, transition: zoomA.animated && !marking?.visible ? "transform 150ms ease-out" : "none" };
	const mediaClass = "absolute inset-0 h-full w-full object-contain select-none will-change-transform";
	const renderMedia = (side: CompareSide) => {
		const item = side === "a" ? a : b;
		const url = side === "a" ? aUrl : bUrl;
		if (url === "__error__" || (url && undecodable.has(url))) {
			return (
				<div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-fg-3">
					{t(kind === "video" ? "imageViewer.videoLoadError" : "imageViewer.loadError")}
				</div>
			);
		}
		if (!url) return <div className="absolute inset-0 flex items-center justify-center text-sm text-fg-3">{t("imageViewer.loading")}</div>;
		if (kind === "image") {
			return <img src={url} alt={item.name} data-testid={`compare-${side}-image`} draggable={false} onLoad={(e) => noteNatural(side, e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)} style={mediaStyle} className={mediaClass} />;
		}
		return (
			<video
				key={`${side}-${item.id}`}
				ref={side === "a" ? bindMaster : setFollower}
				src={url}
				playsInline
				preload="auto"
				aria-label={item.name}
				data-testid={`compare-${side}-video`}
				onLoadedMetadata={(e) => {
					noteNatural(side, e.currentTarget.videoWidth, e.currentTarget.videoHeight);
					if (side === "a") resumeMaster(e.currentTarget);
					else if (master && master.currentTime > 0) e.currentTarget.currentTime = followerTarget(master.currentTime, e.currentTarget.duration);
					else primeFirstFrame(e.currentTarget);
				}}
				onError={() => setUndecodable((prev) => new Set(prev).add(url))}
				style={mediaStyle}
				className={mediaClass}
			/>
		);
	};
	const label = (side: CompareSide, align: "left" | "right") => {
		const item = side === "a" ? a : b;
		return (
			<span
				data-testid={`compare-${side}-label`}
				title={item.originalPath}
				className={`pointer-events-none absolute top-2 z-10 flex max-w-[calc(50%-1rem)] items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-xs text-white shadow-[0_1px_4px_rgb(0_0_0/0.4)] ${align === "left" ? "left-2" : "right-2"}`}
			>
				<span className="font-semibold">{side.toUpperCase()}</span>
				<span className="truncate opacity-80">{item.name}</span>
				{kind === "video" && audible === side && <span aria-hidden="true" style={{ fontFamily: ICON }}>{SPEAKER}</span>}
			</span>
		);
	};

	const markerLayer = (side: CompareSide, size: { width: number; height: number }, clipPath?: string) => {
		if (!marking?.visible) return null;
		const box: StageBox = drawnBox(side, size);
		return (
			<div
				data-compare-markers={side}
				className={`absolute inset-0 ${marking.placing ? "" : "pointer-events-none"}`}
				style={clipPath ? { clipPath } : undefined}
			>
				<ReviewMarkerLayer
					box={box}
					draft={marking.draft[side]}
					saved={marking.saved[side]}
					onActivate={marking.onActivate}
					placing={marking.placing}
					tool={marking.tool}
					stroke={marking.stroke}
					strokeColor={marking.strokeColor}
					selected={marking.selected}
					onSelect={marking.onSelect}
					onAdd={(shape) => {
						if (marking.opensAside) anchorRef.current = { side, x: shape.x, y: shape.y, ...placeOf(side, shape) };
						marking.onAdd(side, shape);
					}}
					onRemove={marking.onRemove}
				/>
			</div>
		);
	};

	if (layout === "side") {
		return (
			<div data-testid="compare-stage" data-layout="side" className="absolute inset-0 flex gap-1 p-2">
				{(["a", "b"] as const).map((side) => (
					<div
						key={side}
						ref={(node) => {
							(side === "a" ? zoomA.setNode : zoomB.setNode)(node);
							(side === "a" ? paneARef : paneBRef)(node);
						}}
						data-testid={`compare-pane-${side}`}
						style={{ touchAction: "none" }}
						className={`relative min-w-0 flex-1 overflow-hidden rounded-lg bg-black ${zoomA.zoomed ? "cursor-grab" : "cursor-zoom-in"}`}
					>
						{renderMedia(side)}
						{markerLayer(side, side === "a" ? paneA : paneB)}
						{label(side, "left")}
					</div>
				))}
			</div>
		);
	}

	return (
		<div data-testid="compare-stage" data-layout="wipe" className="absolute inset-0 p-2">
			<WipeFrame
				fraction={wipe}
				onFraction={setWipe}
				zoomed={zoomA.zoomed}
				frameDrag={!marking?.placing}
				setNode={zoomA.setNode}
				onFrameNode={frameRef}
				label={t("imageViewer.compareDivider")}
				overlay={<>
					{markerLayer("a", frame, wipeClipPathA(wipe))}
					{markerLayer("b", frame, wipeClipPath(wipe))}
				</>}
			>
				{renderMedia("a")}
				<div data-testid="compare-wipe-b" className="absolute inset-0" style={{ clipPath: wipeClipPath(wipe) }}>
					{renderMedia("b")}
				</div>
				{label("a", "left")}
				{label("b", "right")}
			</WipeFrame>
		</div>
	);
}

function WipeFrame({ fraction, onFraction, zoomed, frameDrag, setNode, onFrameNode, label, overlay, children }: {
	fraction: number;
	onFraction: React.Dispatch<React.SetStateAction<number>>;
	zoomed: boolean;
	/** Off while markers are being placed: a press on the frame is a marker, not a divider move. */
	frameDrag: boolean;
	setNode: (node: HTMLElement | null) => void;
	onFrameNode: (node: HTMLElement | null) => void;
	label: string;
	/** Drawn over both versions, under the divider: the review markers. */
	overlay?: React.ReactNode;
	children: React.ReactNode;
}) {
	const frameRef = useRef<HTMLDivElement | null>(null);
	const dragging = useRef(false);
	const moveTo = (clientX: number) => {
		const rect = frameRef.current?.getBoundingClientRect();
		if (rect) onFraction(wipeFractionAt(clientX, rect));
	};
	// Unzoomed, a drag anywhere on the frame moves the divider; zoomed, it pans.
	const dragHandlers = (always: boolean) => ({
		onPointerDown: (e: React.PointerEvent) => {
			if (e.button !== 0 || (!always && (zoomed || !frameDrag))) return;
			dragging.current = true;
			e.currentTarget.setPointerCapture?.(e.pointerId);
			moveTo(e.clientX);
		},
		onPointerMove: (e: React.PointerEvent) => { if (dragging.current) moveTo(e.clientX); },
		onPointerUp: () => { dragging.current = false; },
		onPointerCancel: () => { dragging.current = false; },
	});
	const pct = Math.round(fraction * 100);
	return (
		<div ref={(node) => { frameRef.current = node; onFrameNode(node); setNode(node); }} style={{ touchAction: "none" }} className="relative h-full w-full overflow-hidden rounded-lg bg-black">
			<div
				className={`absolute inset-0 ${zoomed ? "cursor-grab" : frameDrag ? "cursor-ew-resize" : ""}`}
				{...dragHandlers(false)}
			>
				{children}
			</div>
			{overlay}
			<div
				role="slider"
				tabIndex={0}
				aria-label={label}
				aria-orientation="horizontal"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={pct}
				aria-valuetext={`${pct}%`}
				data-testid="compare-divider"
				onKeyDown={(e) => {
					if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
					e.preventDefault();
					const direction = e.key === "ArrowRight" ? 1 : -1;
					// Updater form: auto-repeat can fire twice before a render lands.
					onFraction((current) => stepWipe(current, direction, e.shiftKey));
				}}
				style={{ left: `${fraction * 100}%`, touchAction: "none" }}
				className="group absolute inset-y-0 z-20 flex w-6 -translate-x-1/2 cursor-ew-resize justify-center outline-none"
				{...dragHandlers(true)}
			>
				<span aria-hidden="true" className="h-full w-0.5 bg-white/90 shadow-[0_0_0_1px_rgb(0_0_0/0.35)]" />
				<span
					aria-hidden="true"
					className="absolute top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-white text-xs text-black shadow-[0_1px_6px_rgb(0_0_0/0.45)] transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] group-active:scale-[0.96] group-focus-visible:ring-2 group-focus-visible:ring-accent"
					style={{ fontFamily: ICON }}
				>
					{"\uf07e"}
				</span>
			</div>
		</div>
	);
}

interface MediaCompareToolbarProps {
	kind: "video" | "image";
	layout: CompareLayout;
	onLayout: (layout: CompareLayout) => void;
	audible: CompareSide;
	onAudible: (side: CompareSide) => void;
	loop: LoopRange | null;
	onToggleLoop: () => void;
	a: SharedImage;
	b: SharedImage;
	/** What B can be: every other item of the same kind but A. */
	candidates: SharedImage[];
	/** What A can be: every other item of the same kind but B. */
	aCandidates: SharedImage[];
	onPickA: (id: string) => void;
	onPickB: (id: string) => void;
	onSwap: () => void;
	/** Both durations once known, for the "lengths differ" note. */
	durations: { a: number; b: number } | null;
}

/** One side's version: a picker when there is anything else to pick, else just its name. */
function VersionPicker({ item, choices, onPick, label, testId }: { item: SharedImage; choices: SharedImage[]; onPick: (id: string) => void; label: string; testId: string }) {
	if (choices.length < 2) return <span className="max-w-[14rem] truncate" title={item.originalPath}>{item.name}</span>;
	return (
		<label className="flex min-w-0 items-center">
			<span className="sr-only">{label}</span>
			<select
				value={item.id}
				onChange={(e) => onPick(e.target.value)}
				data-testid={testId}
				title={item.originalPath}
				className="h-7 max-w-[14rem] cursor-pointer truncate rounded-md border border-edge bg-base px-1.5 text-xs text-fg-2 outline-none hover:border-edge-active focus-visible:ring-2 focus-visible:ring-accent/60"
			>
				{choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
			</select>
		</label>
	);
}

/** The strip above the compare stage: layout, which versions are A and B, swap, sound and loop. */
export function MediaCompareToolbar(props: MediaCompareToolbarProps) {
	const { kind, layout, onLayout, audible, onAudible, loop, onToggleLoop, a, b, candidates, aCandidates, onPickA, onPickB, onSwap, durations } = props;
	const t = useT();
	const keys = (id: string) => paletteShortcutKeys(id, isMac(), isRemote());
	const withKeys = (text: string, id: string) => {
		const combo = keys(id);
		return combo ? `${text} (${combo})` : text;
	};
	const segment = "h-7 rounded-md px-2.5 text-xs font-medium transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";
	const segmentState = (on: boolean) => (on ? "bg-elevated text-fg shadow-[0_1px_2px_rgb(0_0_0/0.25)]" : "text-fg-3 hover:text-fg");
	const iconBtn = "flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-fg-2 transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-elevated-hover hover:text-fg active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";
	const lengthsDiffer = durations && Number.isFinite(durations.a) && Number.isFinite(durations.b) && Math.abs(durations.a - durations.b) > 0.5;
	return (
		<div role="toolbar" aria-label={t("imageViewer.compareToolbar")} data-testid="compare-toolbar" className="flex flex-shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-edge bg-raised px-3 py-1.5 text-xs text-fg-2">
			<div role="radiogroup" aria-label={t("imageViewer.compareLayout")} title={withKeys(t("imageViewer.compareLayout"), "media-compare-layout")} className="flex items-center gap-0.5 rounded-lg bg-base p-0.5">
				{(["side", "wipe"] as const).map((value) => (
					<button
						key={value}
						type="button"
						role="radio"
						aria-checked={layout === value}
						data-testid={`compare-layout-${value}`}
						onClick={() => onLayout(value)}
						className={`${segment} ${segmentState(layout === value)}`}
					>
						{t(value === "side" ? "imageViewer.compareSideBySide" : "imageViewer.compareWipe")}
					</button>
				))}
			</div>

			<div className="flex min-w-0 items-center gap-1.5">
				<span className="font-semibold text-fg">A</span>
				<VersionPicker item={a} choices={aCandidates} onPick={onPickA} label={t("imageViewer.compareVersionA")} testId="compare-pick-a" />
				<button type="button" onClick={onSwap} aria-label={t("imageViewer.compareSwap")} title={withKeys(t("imageViewer.compareSwap"), "media-compare-swap")} data-testid="compare-swap" className={iconBtn}>
					<span aria-hidden="true" style={{ fontFamily: ICON }}>{"\uf0ec"}</span>
				</button>
				<span className="font-semibold text-fg">B</span>
				<VersionPicker item={b} choices={candidates} onPick={onPickB} label={t("imageViewer.compareVersionB")} testId="compare-pick-b" />
			</div>

			{kind === "video" && (
				<>
					<div role="radiogroup" aria-label={t("imageViewer.compareAudio")} title={withKeys(t("imageViewer.compareAudio"), "media-compare-audio")} className="flex items-center gap-0.5 rounded-lg bg-base p-0.5">
						<span aria-hidden="true" className="px-1.5 text-fg-3" style={{ fontFamily: ICON }}>{SPEAKER}</span>
						{(["a", "b"] as const).map((side) => (
							<button
								key={side}
								type="button"
								role="radio"
								aria-checked={audible === side}
								aria-label={t("imageViewer.compareHear", { side: side.toUpperCase() })}
								data-testid={`compare-audio-${side}`}
								onClick={() => onAudible(side)}
								className={`${segment} ${segmentState(audible === side)}`}
							>
								{side.toUpperCase()}
							</button>
						))}
					</div>
					<button
						type="button"
						onClick={onToggleLoop}
						aria-pressed={loop !== null}
						title={withKeys(t("imageViewer.compareLoop"), "media-compare-loop")}
						data-testid="compare-loop"
						className={`${iconBtn} ${loop ? "bg-accent/10 text-accent hover:bg-accent/15 hover:text-accent" : ""}`}
					>
						<span aria-hidden="true" style={{ fontFamily: ICON }}>{"\uf01e"}</span>
						<span className="tabular-nums">
							{loop ? t("imageViewer.compareLoopRange", { start: formatCompareTime(loop.start), end: formatCompareTime(loop.end) }) : t("imageViewer.compareLoop")}
						</span>
					</button>
				</>
			)}

			{lengthsDiffer && (
				<span data-testid="compare-lengths" className="text-fg-3 tabular-nums">
					{t("imageViewer.compareLengths", { a: formatCompareTime(durations.a), b: formatCompareTime(durations.b) })}
				</span>
			)}
		</div>
	);
}
