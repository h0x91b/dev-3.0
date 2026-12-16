import { useCallback, useEffect, useRef, useState } from "react";
import type { SharedImage } from "../../shared/types";
import { useT } from "../i18n";
import { paletteShortcutKeys } from "../keymap";
import { isMac, isRemote } from "../utils/platform";
import { usePinchZoom, type SharedZoom } from "../hooks/usePinchZoom";
import { primeFirstFrame } from "../utils/video-first-frame";
import {
	formatCompareTime,
	isInsideLoop,
	loopWrap,
	stepWipe,
	syncStep,
	wipeClipPath,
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
 * and a seek outside the range ends the loop.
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
			follower.pause();
		};
	}, [master, follower]);
}

/**
 * Only one side is heard. The master's `muted` stays the user's mute (the transport
 * bar owns it), so the master is silenced by volume and the follower by `muted`.
 */
function useCompareAudio(master: HTMLVideoElement | null, follower: HTMLVideoElement | null, audible: CompareSide) {
	useEffect(() => {
		if (!master || !follower) return;
		const apply = () => {
			master.volume = audible === "a" ? 1 : 0;
			follower.volume = 1;
			follower.muted = master.muted || audible !== "b";
		};
		apply();
		master.addEventListener("volumechange", apply);
		return () => master.removeEventListener("volumechange", apply);
	}, [master, follower, audible]);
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
	loop: LoopRange | null;
	onLoopEnd: () => void;
	/** The A video is the master clock: the viewer's transport bar and keys drive it. */
	attachMaster: (node: HTMLVideoElement | null) => void;
	zoom: SharedZoom;
	onDurations: (durations: { a: number; b: number } | null) => void;
}

/**
 * The compare stage of the media viewer: A and B side by side in two panes that
 * zoom and pan as one, or stacked in one frame with B clipped right of a
 * draggable divider. Videos follow A's clock (see {@link useCompareSync}).
 */
export default function MediaCompareStage({ kind, a, b, aUrl, bUrl, layout, audible, loop, onLoopEnd, attachMaster, zoom, onDurations }: MediaCompareStageProps) {
	const t = useT();
	const [master, setMaster] = useState<HTMLVideoElement | null>(null);
	const [follower, setFollower] = useState<HTMLVideoElement | null>(null);
	const [wipe, setWipe] = useState(0.5);
	const zoomA = usePinchZoom(true, zoom);
	const zoomB = usePinchZoom(true, zoom);
	// A re-mounted master (layout switch, swap) resumes where the last one was.
	const resumeRef = useRef<{ time: number; playing: boolean } | null>(null);
	const masterRef = useRef<HTMLVideoElement | null>(null);
	const bindMaster = useCallback((node: HTMLVideoElement | null) => {
		const prev = masterRef.current;
		if (prev && prev !== node) resumeRef.current = { time: prev.currentTime, playing: !prev.paused };
		masterRef.current = node;
		setMaster(node);
		attachMaster(node);
	}, [attachMaster]);
	useEffect(() => () => {
		const prev = masterRef.current;
		if (prev) resumeRef.current = { time: prev.currentTime, playing: !prev.paused };
	}, []);
	const onMasterMetadata = (video: HTMLVideoElement) => {
		const resume = resumeRef.current;
		resumeRef.current = null;
		if (!resume) { primeFirstFrame(video); return; }
		video.currentTime = Math.min(resume.time, Number.isFinite(video.duration) ? video.duration : resume.time);
		if (resume.playing) void video.play().catch(() => {});
	};

	useCompareSync(kind === "video" ? master : null, kind === "video" ? follower : null, loop, onLoopEnd);
	useCompareAudio(kind === "video" ? master : null, kind === "video" ? follower : null, audible);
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

	const mediaStyle = { transform: zoomA.transform, transition: zoomA.animated ? "transform 150ms ease-out" : "none" };
	const mediaClass = "absolute inset-0 h-full w-full object-contain select-none will-change-transform";
	const renderMedia = (side: CompareSide) => {
		const item = side === "a" ? a : b;
		const url = side === "a" ? aUrl : bUrl;
		if (url === "__error__") {
			return (
				<div className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-fg-3">
					{t(kind === "video" ? "imageViewer.videoLoadError" : "imageViewer.loadError")}
				</div>
			);
		}
		if (!url) return <div className="absolute inset-0 flex items-center justify-center text-sm text-fg-3">{t("imageViewer.loading")}</div>;
		if (kind === "image") {
			return <img src={url} alt={item.name} data-testid={`compare-${side}-image`} draggable={false} style={mediaStyle} className={mediaClass} />;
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
				onLoadedMetadata={(e) => (side === "a" ? onMasterMetadata(e.currentTarget) : primeFirstFrame(e.currentTarget))}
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

	if (layout === "side") {
		return (
			<div data-testid="compare-stage" data-layout="side" className="absolute inset-0 flex gap-1 p-2">
				{(["a", "b"] as const).map((side) => (
					<div
						key={side}
						ref={side === "a" ? zoomA.setNode : zoomB.setNode}
						data-testid={`compare-pane-${side}`}
						style={{ touchAction: "none" }}
						className={`relative min-w-0 flex-1 overflow-hidden rounded-lg bg-black ${zoomA.zoomed ? "cursor-grab" : "cursor-zoom-in"}`}
					>
						{renderMedia(side)}
						{label(side, "left")}
					</div>
				))}
			</div>
		);
	}

	return (
		<div data-testid="compare-stage" data-layout="wipe" className="absolute inset-0 p-2">
			<WipeFrame fraction={wipe} onFraction={setWipe} zoomed={zoomA.zoomed} setNode={zoomA.setNode} label={t("imageViewer.compareDivider")}>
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

function WipeFrame({ fraction, onFraction, zoomed, setNode, label, children }: {
	fraction: number;
	onFraction: React.Dispatch<React.SetStateAction<number>>;
	zoomed: boolean;
	setNode: (node: HTMLElement | null) => void;
	label: string;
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
			if (e.button !== 0 || (!always && zoomed)) return;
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
		<div ref={frameRef} className="relative h-full w-full overflow-hidden rounded-lg bg-black">
			<div
				ref={setNode}
				style={{ touchAction: "none" }}
				className={`absolute inset-0 ${zoomed ? "cursor-grab" : "cursor-ew-resize"}`}
				{...dragHandlers(false)}
			>
				{children}
			</div>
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
	candidates: SharedImage[];
	onPickB: (id: string) => void;
	onSwap: () => void;
	zoomed: boolean;
	onResetZoom: () => void;
	/** Both durations once known, for the "lengths differ" note. */
	durations: { a: number; b: number } | null;
}

/** The strip above the compare stage: layout, which version is B, swap, sound and loop. */
export function MediaCompareToolbar(props: MediaCompareToolbarProps) {
	const { kind, layout, onLayout, audible, onAudible, loop, onToggleLoop, a, b, candidates, onPickB, onSwap, zoomed, onResetZoom, durations } = props;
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
				<span className="max-w-[14rem] truncate" title={a.originalPath}>{a.name}</span>
				<button type="button" onClick={onSwap} aria-label={t("imageViewer.compareSwap")} title={withKeys(t("imageViewer.compareSwap"), "media-compare-swap")} data-testid="compare-swap" className={iconBtn}>
					<span aria-hidden="true" style={{ fontFamily: ICON }}>{"\uf0ec"}</span>
				</button>
				<span className="font-semibold text-fg">B</span>
				{candidates.length > 1 ? (
					<label className="flex min-w-0 items-center">
						<span className="sr-only">{t("imageViewer.compareVersionB")}</span>
						<select
							value={b.id}
							onChange={(e) => onPickB(e.target.value)}
							data-testid="compare-pick-b"
							className="h-7 max-w-[14rem] cursor-pointer truncate rounded-md border border-edge bg-base px-1.5 text-xs text-fg-2 outline-none hover:border-edge-active focus-visible:ring-2 focus-visible:ring-accent/60"
						>
							{candidates.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
						</select>
					</label>
				) : (
					<span className="max-w-[14rem] truncate" title={b.originalPath}>{b.name}</span>
				)}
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

			{zoomed && (
				<button type="button" onClick={onResetZoom} data-testid="compare-reset-zoom" className={iconBtn}>
					{t("imageViewer.compareResetZoom")}
				</button>
			)}
			{lengthsDiffer && (
				<span data-testid="compare-lengths" className="text-fg-3 tabular-nums">
					{t("imageViewer.compareLengths", { a: formatCompareTime(durations.a), b: formatCompareTime(durations.b) })}
				</span>
			)}
		</div>
	);
}
