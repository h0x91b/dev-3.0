import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isDeletableSharedMedia, isSharedAudio, isSharedClip, isSharedModel, isStreamedMedia, taskSharedMedia, type SharedImage, type Task } from "../../shared/types";
import { FREEHAND_WIDTHS, FREEHAND_WIDTH_ORDER, clipReviewExcerpt, compareExcerpt, formatReviewMoment, freehandInk, markerBounds, nextFreehandColor, numberedMarker, type FreehandWidth, videoMomentExcerpt, type ReviewComment, type ReviewCompareSide, type ReviewImageRegionAnchor, type ReviewMarker, type ReviewMarkerKind, type ReviewMediaCompareAnchor, type ReviewModelViewAnchor, modelViewExcerpt, type ReviewVideoTimeAnchor } from "../../shared/review";
import { ReviewAside } from "../review/ReviewAside";
import { useReviewDraft } from "../review/review-drafts";
import { ImageRegionOverlay, regionLabel } from "../review/ImageRegionOverlay";
import { useReviewSend } from "../review/useReviewSend";
import { useTaskReview } from "../review/useTaskReview";
import { api } from "../rpc";
import { PopupBlockedError, openFileInBrowser } from "../file-open-browser";
import { isMac, isRemote } from "../utils/platform";
import { useT } from "../i18n";
import HelpSpot from "./HelpSpot";
import { toast } from "../toast";
import { usePinchZoom, useSharedZoom, stepZoom, clampTransform, CONTROLS_CLEARANCE, IDENTITY, MAX_SCALE, ZOOM_STEP, type SharedZoom } from "../hooks/usePinchZoom";
import { useStageZoom } from "../hooks/useStageZoom";
import ZoomControls from "./ZoomControls";
import MediaCompareStage, { MediaCompareToolbar, type CompareMarking } from "./MediaCompareStage";
import { compareCandidates, compareKind, defaultComparePair, entryIndexOf, followerTarget, loopAround, mediaEntries, type CompareLayout, type CompareSide, type LoopRange } from "../utils/media-compare";
import { useFocusTrap } from "../utils/useFocusTrap";
import { registerOverlayLayer } from "../utils/overlay-layers";
import { downloadDataUrl, downloadUrl } from "../utils/downloadBytes";
import ImageSaveMenu from "./ImageSaveMenu";
import ControlMenu, { type ControlMenuEntry } from "./ControlMenu";
import { copyImageDataUrl } from "../utils/copyImage";
import Tooltip from "./Tooltip";
import VideoFrameThumb, { ClipPlayBadge } from "./VideoFrameThumb";
import { primeFirstFrame } from "../utils/video-first-frame";
import { watchMediaUrls } from "../utils/media-url-watch";
import VideoReviewBar, { SEEK_STEP_SECONDS, jumpVideo, seekVideoBy, seekVideoToEdge, stepVideoFrame, stepVideoRate, useFrameStepHold, useVideoFrameRate, type VideoMarker } from "./VideoReviewBar";
import ReviewMarkerLayer, { MARKER_TOOLS, containedPictureBox, type MarkerShape, type SavedMarks, type StageBox } from "./ReviewMarkerLayer";
import MediaAnnotateBar, { type AnnotateSurface } from "./MediaAnnotateBar";
import { frameOnScreen, frameSeekTime, isAtMoment } from "../utils/video-playback";
import { captureFrameStill, captureImageStill, composeCompareStill } from "../utils/frame-still";
import { matchesShortcut, paletteShortcutKeys, shortcutById, slotDefaults } from "../keymap";
import { hasOverride } from "../keymap-store";
import { confirmDeleteSharedMedia, useOlderClipsCleanup } from "../shared-media-delete";
import { formatBytes } from "../utils/formatBytes";
import type { OpenedFromChat } from "../harness/reply-media";
import { useHoldUnsolicitedDialogs } from "../unsolicited-dialog-turn";
import type { ModelKeys, ModelReview } from "../model3d/ModelStage";
import type { ModelMarking } from "../model3d/ModelMarks";
import ModelThumb, { ModelGlyph } from "../model3d/ModelThumb";

/** Brings three.js with it, so it loads when a model is first opened. */
const ModelStage = lazy(() => import("../model3d/ModelStage"));

interface TaskImageViewerProps {
	images: SharedImage[];
	initialIndex: number;
	onClose: () => void;
	taskId?: string;
	/**
	 * Ids of the images that were still unread when the viewer opened. Opening
	 * marks them read server-side, so the caller freezes the set and keeps it for
	 * the viewer's lifetime — that is what "highlighted until you close it" means.
	 */
	newIds?: string[];
	/** The owning project; without it comments cannot be stored, so comment mode stays hidden. */
	projectId?: string;
	/** The live task record when the host has it — its `review` is what the regions are drawn from. */
	task?: Pick<Task, "id" | "review">;
	/** Set when a picture or clip in a dev3 Agent chat opened it. */
	from?: OpenedFromChat;
}

const ICON = "'JetBrainsMono Nerd Font Mono'";
/** The zoom shortcuts, the sign each one types on a US keyboard, and the zoom step it takes. */
const ZOOM_KEYS = [
	{ id: "media-zoom-in", sign: "+", factor: ZOOM_STEP },
	{ id: "media-zoom-out", sign: "-", factor: 1 / ZOOM_STEP },
	{ id: "media-zoom-reset", sign: "0", factor: null },
];
/** Whether `code` is one of the physical keys the shortcut ships with, so not one the user picked. */
const isDefaultKey = (id: string, code: string) => {
	const spec = shortcutById(id);
	return !!spec && [...slotDefaults(spec, "primary"), ...slotDefaults(spec, "alias")].some((binding) => binding.code === code);
};
const AUDIO_GLYPH = "\uf001";

function clipErrorKey(clip: "video" | "audio" | null, loadFailed: boolean) {
	if (clip === "audio") return loadFailed ? "imageViewer.audioLoadError" : "imageViewer.audioUnsupported";
	if (clip === "video") return loadFailed ? "imageViewer.videoLoadError" : "imageViewer.videoUnsupported";
	return "imageViewer.loadError";
}
/** A clip's rail tile before (or without) a captured frame: its glyph on black. */
function ClipThumbGlyph({ clip, title }: { clip: "video" | "audio"; title: string }) {
	return (
		<span
			data-testid={`viewer-thumb-${clip}`}
			title={title}
			className="flex h-full w-full items-center justify-center bg-black/80 text-white text-lg"
			style={{ fontFamily: ICON }}
		>
			{clip === "audio" ? AUDIO_GLYPH : "\uf04b"}
		</span>
	);
}

/** A PNG of the picture with its markers, saved where the agent can open it; null when the engine refuses. */
async function saveMarkedStill(projectId: string, filename: string, capture: () => Promise<string | null>): Promise<string | null> {
	try {
		const base64 = await capture();
		if (!base64) return null;
		const saved = await api.request.uploadImageBase64({ projectId, base64, filename, mimeType: "image/png" });
		return saved?.path ?? null;
	} catch {
		return null;
	}
}

const fileStem = (name: string) => name.replace(/\.[^.]+$/, "");

/** A marker of the comment being written; in compare it also names the version it sits on. */
type DraftMark = ReviewMarker & { side?: CompareSide };
const stripSide = ({ side: _side, ...marker }: DraftMark): ReviewMarker => marker;
const NO_MARKS: Record<CompareSide, SavedMarks[]> = { a: [], b: [] };

/** The header actions that work on one stored file — in compare they ask "A or B?" first. */
type FileAction = "download" | "copy-image" | "copy-path" | "open" | "reveal";

function mediaKindOf(item: SharedImage): "audio" | "video" | "model" | null {
	if (isSharedModel(item)) return "model";
	return isSharedClip(item) ? (isSharedAudio(item) ? "audio" : "video") : null;
}
const NO_COMMENTS: ReviewComment[] = [];

/** The one remembered choice: annotating is on until the reviewer switches it off. */
const ANNOTATE_PREF_KEY = "dev3-media-annotate";
function readAnnotatePref(): boolean {
	try {
		return localStorage.getItem(ANNOTATE_PREF_KEY) !== "off";
	} catch {
		return true;
	}
}
function writeAnnotatePref(on: boolean): void {
	try {
		if (on) localStorage.removeItem(ANNOTATE_PREF_KEY);
		else localStorage.setItem(ANNOTATE_PREF_KEY, "off");
	} catch {
		// Storage unavailable (private mode): the choice lasts for this viewer only.
	}
}

/** The free-hand line width is remembered across viewers; medium until one is picked. */
const STROKE_PREF_KEY = "dev3-media-stroke-width";
function readStrokePref(): FreehandWidth {
	try {
		const stored = localStorage.getItem(STROKE_PREF_KEY);
		return FREEHAND_WIDTH_ORDER.find((width) => width === stored) ?? "medium";
	} catch {
		return "medium";
	}
}
function writeStrokePref(width: FreehandWidth): void {
	try {
		localStorage.setItem(STROKE_PREF_KEY, width);
	} catch {
		// Storage unavailable: the width lasts for this viewer only.
	}
}

/** The moment on screen, as a comment stores it. */
function momentOnScreen(video: HTMLVideoElement, fps: number | null): Pick<ReviewVideoTimeAnchor, "time" | "frame" | "fps"> {
	const time = video.currentTime;
	return { time, frame: fps === null ? null : frameOnScreen(time, fps, video.duration), fps };
}

/** The playhead while the clip is paused (a seek counts as paused there); null while playing. */
function usePausedTime(video: HTMLVideoElement | null): number | null {
	const [time, setTime] = useState<number | null>(null);
	useEffect(() => {
		if (!video) { setTime(null); return; }
		const sync = () => setTime(video.paused ? video.currentTime : null);
		const events = ["play", "pause", "seeking", "seeked", "loadedmetadata", "ended"];
		for (const name of events) video.addEventListener(name, sync);
		sync();
		return () => { for (const name of events) video.removeEventListener(name, sync); };
	}, [video]);
	return time;
}

// Before this playhead a never-played clip still shows its first frame (primeFirstFrame seeks a hair in).
const FRESH_FRAME_TIME = 0.05;

// Above this height/width ratio an image is "tall" (e.g. a full-page capture) —
// object-contain would squash it into a useless sliver, so we default such
// images to fill-width + vertical scroll instead.
const TALL_RATIO = 2.2;

/**
 * Windowed lightbox for images an agent surfaced via `dev3 show-image`. It is a
 * centred modal card that fills ~90% of the viewport (≈5% margin each side) —
 * deliberately NOT a full-bleed takeover — so it reads as part of the current
 * task; a fullscreen toggle expands it edge-to-edge for detailed viewing. Shows
 * one large image with a thumbnail history rail; images that were unread when
 * the viewer opened stay ringed in green for as long as it is open, and the
 * caller opens on the FIRST of them so a batch of three is read in order.
 * Bytes are fetched
 * lazily through the existing `readImageBase64` RPC, so it works identically in
 * the desktop shell and the remote browser. Pure React overlay — no native
 * dialog (project rule).
 *
 * A `dev3 show-media` clip swaps the stage for a `<video controls>` or
 * `<audio controls>` player that never autoplays; it streams from a
 * `getSharedMediaUrl` capability URL with Range requests, so a clip of hundreds
 * of MB is never held in memory.
 *
 * While open it marks <html data-image-viewer="open">, which hides the ghostty
 * WebGL terminal canvas behind it (index.css). In WKWebView a WebGL canvas is
 * promoted to a hardware overlay plane that paints ABOVE any DOM scrim, so
 * without this the live terminal would shine through around the card.
 */
export default function TaskImageViewer({ images, initialIndex, onClose, taskId, newIds, projectId, task, from }: TaskImageViewerProps) {
	const t = useT();
	const newSet = useMemo(() => new Set(newIds ?? []), [newIds]);
	const [index, setIndex] = useState(() => Math.max(0, Math.min(images.length - 1, initialIndex)));
	// Cache of image id → data URL, or the streaming URL for a video ("__error__" marks a failed load).
	const [urls, setUrls] = useState<Record<string, string>>({});
	// The player's own failure (codec / container the engine cannot decode).
	const [clipError, setClipError] = useState(false);
	const [copied, setCopied] = useState(false);
	const [fullscreen, setFullscreen] = useState(false);
	// Our own right-click menu over the image: WKWebView's native "Save Image As…"
	// does nothing useful here (same reason the artifact viewer injects its own).
	const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
	// In compare a header file action asks which version it is for before it runs.
	const [sidePick, setSidePick] = useState<{ action: FileAction; pos: { top: number; left: number }; trigger: HTMLElement } | null>(null);
	// Natural size of the active image (from onLoad) → drives the tall-image default.
	const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
	// null = auto (decide from aspect ratio); otherwise a manual override.
	const [fitOverride, setFitOverride] = useState<"fit" | "width" | null>(null);
	const containerRef = useFocusTrap<HTMLDivElement>();
	// Comment mode: drag a region over the picture, comment on it beside the
	// picture. Regions are normalised to the drawn image, so they survive zoom,
	// fit mode and viewport; the comments live on the task record like every
	// other review comment.
	const reviewTask = useMemo<Pick<Task, "id" | "review">>(() => task ?? { id: taskId ?? "" }, [task, taskId]);
	const review = useTaskReview(reviewTask, projectId ?? "");
	const send = useReviewSend(taskId ?? "", projectId, review);
	const [commentMode, setCommentMode] = useState(false);
	// An image comment being written: its markers live in `draftMarks`.
	const [imageDraft, setImageDraft] = useState(false);
	const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
	const imgRef = useRef<HTMLImageElement | null>(null);
	const thumbStripRef = useRef<HTMLDivElement>(null);
	const playerRef = useRef<HTMLMediaElement | null>(null);
	// The video element as state: the transport bar and the frame-rate meter
	// subscribe to it, so they must re-run when the clip on stage changes.
	const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
	// The stage swaps its <video> on compare on/off, layout switch and swap; the playhead goes along.
	const handoffRef = useRef<{ src: string | null; time: number; playing: boolean } | null>(null);
	const attachVideo = useCallback((node: HTMLVideoElement | null) => {
		const prev = playerRef.current;
		if (prev instanceof HTMLVideoElement && prev !== node) handoffRef.current = { src: prev.getAttribute("src"), time: prev.currentTime, playing: !prev.paused };
		playerRef.current = node;
		setVideoEl(node);
	}, []);
	/** `onLoadedMetadata`: resume the handed-off playhead (same clip, or any clip for the compare master), else paint frame one. */
	/** Where the clip was when a chat opened it; used once, by that clip. */
	const startAtRef = useRef(from?.startAt);
	const resumeVideo = useCallback((video: HTMLVideoElement, anyClip: boolean, id?: string) => {
		const start = startAtRef.current;
		if (start && start.id === id) {
			startAtRef.current = undefined;
			handoffRef.current = null;
			if (start.time > FRESH_FRAME_TIME) {
				video.currentTime = Number.isFinite(video.duration) ? Math.min(start.time, video.duration) : start.time;
				return;
			}
		}
		const handoff = handoffRef.current;
		handoffRef.current = null;
		if (!handoff || (!anyClip && handoff.src !== video.getAttribute("src"))) { primeFirstFrame(video); return; }
		video.currentTime = Number.isFinite(video.duration) ? Math.min(handoff.time, video.duration) : handoff.time;
		if (handoff.playing) void video.play().catch(() => {});
	}, []);
	const resumeCompareMaster = useCallback((video: HTMLVideoElement) => resumeVideo(video, true), [resumeVideo]);
	// A moment picked for a video comment, waiting for its text.
	const [pendingMoment, setPendingMoment] = useState<Pick<ReviewVideoTimeAnchor, "time" | "frame" | "fps"> | null>(null);
	// Numbered markers of the comment being written, and the tool that places them.
	// Annotating is on by default: a gesture on an image, or on a paused video frame,
	// places a marker and opens the comment. Turning it off is remembered.
	const [draftMarks, setDraftMarks] = useState<DraftMark[]>([]);
	const [annotatePref, setAnnotatePref] = useState(readAnnotatePref);
	const [markTool, setMarkTool] = useState<ReviewMarkerKind>("point");
	const [strokeWidth, setStrokeWidthState] = useState<FreehandWidth>(readStrokePref);
	const setStrokeWidth = useCallback((width: FreehandWidth) => { setStrokeWidthState(width); writeStrokePref(width); }, []);
	const stroke = FREEHAND_WIDTHS[strokeWidth];
	const [selectedMark, setSelectedMark] = useState<number | null>(null);
	// The composer autofocuses when a draft opens; handing focus back to the stage after that
	// keeps P / B / A / M working between markers instead of typing into the comment.
	const [stageFocusRequest, setStageFocusRequest] = useState(0);
	const focusStage = useCallback(() => setStageFocusRequest((n) => n + 1), []);
	useEffect(() => { if (stageFocusRequest) containerRef.current?.focus({ preventScroll: true }); }, [stageFocusRequest, containerRef]);
	const clearMarks = useCallback(() => { setDraftMarks([]); setSelectedMark(null); setImageDraft(false); }, []);
	// Comments whose marked still is being captured and saved; nothing sends them meanwhile.
	const [stillsInFlight, setStillsInFlight] = useState<string[]>([]);
	// A short line over the stage: the lightbox sits above the app's toast layer.
	// Each hint is a new object, so repeating the same text restarts its timer.
	const [stageHint, setStageHint] = useState<{ text: string } | null>(null);
	useEffect(() => {
		if (!stageHint) return;
		const timer = setTimeout(() => setStageHint(null), 3000);
		return () => clearTimeout(timer);
	}, [stageHint]);
	// The drawn video element, relative to the stage; the markers sit on its picture.
	const [videoBox, setVideoBox] = useState<StageBox | null>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	// Ids whose fetch has already been kicked off — dedupes the priority effect
	// against the background loader so each image is read at most once.
	const startedRef = useRef<Set<string>>(new Set());
	const mountedRef = useRef(true);
	useEffect(() => () => { mountedRef.current = false; }, []);
	// Records this viewer changed (deleted, pinned), shown at once even when the host's list is a snapshot.
	const [overrides, setOverrides] = useState<Record<string, SharedImage>>({});
	const media = useMemo(() => images.map((item) => overrides[item.id] ?? item), [images, overrides]);
	const cleanup = useOlderClipsCleanup({ projectId, taskId, media, t });
	// A/B compare: the item on stage is A; B, the layout, the heard side and the loop live here.
	const [compare, setCompare] = useState<{ bId: string; layout: CompareLayout; audible: CompareSide; loop: LoopRange | null; muted: boolean } | null>(null);
	const [compareDurations, setCompareDurations] = useState<{ a: number; b: number } | null>(null);
	const compareBase = useSharedZoom();
	const compareZoom = useMemo<SharedZoom>(() => ({
		...compareBase,
		clamp: (next, width, height) => clampTransform(next, width, height, MAX_SCALE, { width, height, below: CONTROLS_CLEARANCE }),
	}), [compareBase]);

	// A new list keeps the item on stage: an arrival may take over an older record and move it to the end.
	const [listed, setListed] = useState(images);
	if (listed !== images) {
		const at = images.findIndex((item) => item.id === listed[index]?.id);
		setListed(images);
		setIndex(at >= 0 ? at : Math.max(0, Math.min(images.length - 1, index)));
	}

	const current = media[index];
	// A `--vs` pair is one entry: the rail, the counter, prev/next and the new badge all step over entries.
	const entries = useMemo(() => mediaEntries(media), [media]);
	const entryIndex = Math.max(0, entryIndexOf(entries, current?.id));
	const newCount = useMemo(() => entries.filter(({ a, b }) => newSet.has(a.id) || (b !== null && newSet.has(b.id))).length, [entries, newSet]);
	const isRemoved = Boolean(current?.removedAt);
	const clip = current && isSharedClip(current) ? (isSharedAudio(current) ? "audio" : "video") : null;
	// A video's first marker starts a fresh draft, so before it the next stroke is colour 1 whatever is left over.
	const strokeColor = freehandInk({ color: nextFreehandColor(clip === "video" && !pendingMoment ? [] : draftMarks) });
	const isModel = Boolean(current && isSharedModel(current));
	const canComment = Boolean(projectId && taskId);
	/** Has a stage of its own: none of the picture's zoom, fit and marking. */
	const isClip = clip !== null || isModel;
	const hasClips = useMemo(() => images.some(isStreamedMedia), [images]);
	const currentCompareKind = current ? compareKind(current) : null;
	const compareChoices = useMemo(() => (current ? compareCandidates(media, current) : []), [media, current]);
	const compareB = compare ? compareChoices.find((item) => item.id === compare.bId) ?? null : null;
	const comparing = compare !== null && compareB !== null && currentCompareKind !== null;
	const canCompare = compareChoices.length > 0;
	// Aspect-driven display mode: tall captures scroll vertically ("width"),
	// everything else is centred + contained ("fit"). Both zoom, marking or not.
	const isTall = natural ? natural.h / natural.w >= TALL_RATIO : false;
	const fit: "fit" | "width" = fitOverride ?? (isTall ? "width" : "fit");
	const annotate = canComment && clip !== "audio" && annotatePref;
	const { zoom: stageZoom, pictureBox, measure: measurePicture, holdPoint } = useStageZoom(stageRef, imgRef, fit === "width", natural?.w ?? null);
	const zoom = usePinchZoom(!isClip, stageZoom, !annotate ? "pan" : markTool === "point" ? "touch-pan" : "none");
	const canZoom = Boolean(current) && (comparing || (!isClip && Boolean(urls[current.id]) && urls[current.id] !== "__error__" && !isRemoved));
	const zoomStep = useCallback((factor: number | null) => stepZoom(comparing ? compareZoom : stageZoom, factor), [comparing, compareZoom, stageZoom]);
	const imageComments = useMemo(
		() => (current ? review.comments.filter((comment) => comment.anchor.kind === "image-region" && comment.anchor.imageId === current.id) : []),
		[current, review.comments],
	);
	const modelComments = useMemo(
		() => (current && isModel ? review.comments.filter((comment): comment is ReviewComment & { anchor: ReviewModelViewAnchor } => comment.anchor.kind === "model-view" && comment.anchor.imageId === current.id) : []),
		[current, isModel, review.comments],
	);
	const videoComments = useMemo(
		() => (current && clip === "video"
			? review.comments
				.filter((comment) => comment.anchor.kind === "video-time" && comment.anchor.imageId === current.id)
				.sort((a, b) => (a.anchor as ReviewVideoTimeAnchor).time - (b.anchor as ReviewVideoTimeAnchor).time)
			: []),
		[current, clip, review.comments],
	);
	// Comments made comparing this very pair, in either order: a swap keeps them.
	const compareComments = useMemo(() => {
		if (!comparing || !current || !compareB) return [];
		const pair = new Set([current.id, compareB.id]);
		return review.comments
			.filter((comment): comment is ReviewComment & { anchor: ReviewMediaCompareAnchor } => (
				comment.anchor.kind === "media-compare" && pair.has(comment.anchor.a.imageId) && pair.has(comment.anchor.b.imageId) && comment.anchor.a.imageId !== comment.anchor.b.imageId
			))
			.sort((x, y) => (x.anchor.time ?? 0) - (y.anchor.time ?? 0));
	}, [comparing, current, compareB, review.comments]);
	const surface = !current ? null : comparing && compareB ? `compare:${current.id}:${compareB.id}` : `media:${current.id}`;
	const commentDraft = useReviewDraft<{ moment: Pick<ReviewVideoTimeAnchor, "time" | "frame" | "fps"> | null; marks: DraftMark[] }>(canComment ? taskId : undefined, surface);
	// The wipe divider: a comment records it, and opening that comment puts it back.
	const [compareWipe, setCompareWipe] = useState(0.5);
	const openPair = useCallback((a: SharedImage, b: SharedImage) => {
		const player = playerRef.current;
		setIndex(media.indexOf(a));
		setCompare({ bId: b.id, layout: "side", audible: "a", loop: null, muted: player instanceof HTMLVideoElement && player.muted });
		setCommentMode(false);
		setPendingMoment(null);
		clearMarks();
		compareZoom.setT(IDENTITY);
	}, [media, compareZoom.setT, clearMarks]);
	const enterCompare = useCallback((item: SharedImage) => {
		const pair = defaultComparePair(media, item);
		if (pair) openPair(pair.a, pair.b);
	}, [media, openPair]);
	const leaveCompare = useCallback(() => { setCompare(null); setPendingMoment(null); clearMarks(); }, [clearMarks]);
	const toggleCompare = useCallback(() => {
		if (compare) { leaveCompare(); return; }
		if (current) enterCompare(current);
	}, [compare, current, enterCompare, leaveCompare]);
	/**
	 * Opens one entry of the rail: a pair opens compared, exactly as published; a lone
	 * item opens alone and ends any compare. The A/B pickers are the only other way a side changes.
	 */
	const selectEntry = useCallback((target: number) => {
		const entry = entries[Math.max(0, Math.min(entries.length - 1, target))];
		if (!entry) return;
		if (entry.b) {
			if (!(comparing && current?.id === entry.a.id && compareB?.id === entry.b.id)) openPair(entry.a, entry.b);
			return;
		}
		setIndex(media.indexOf(entry.a));
		if (compare) leaveCompare();
	}, [entries, comparing, current, compareB, compare, media, openPair, leaveCompare]);
	const swapCompare = useCallback(() => {
		if (!compareB || !current) return;
		setIndex(media.indexOf(compareB));
		setCompare((c) => (c ? { ...c, bId: current.id, loop: c.loop } : c));
	}, [compareB, current, media]);
	const pickCompareA = useCallback((id: string) => {
		const at = media.findIndex((item) => item.id === id);
		if (at >= 0) setIndex(at);
	}, [media]);
	const toggleCompareLoop = useCallback(() => {
		const video = playerRef.current;
		setCompare((c) => {
			if (!c) return c;
			if (c.loop || !(video instanceof HTMLVideoElement)) return { ...c, loop: null };
			return { ...c, loop: loopAround(video.currentTime, video.duration) };
		});
	}, []);
	// A compare whose B is gone (deleted, or A moved to another kind) ends instead of lingering.
	useEffect(() => { if (compare && !comparing) setCompare(null); }, [compare, comparing]);
	useEffect(() => { if (!comparing) setSidePick(null); }, [comparing]);
	// `--vs` arrivals open compared: on open when the first new item is half of a pair,
	// and live when a new pair lands while the reviewer is idle (not commenting or playing).
	const seenNewRef = useRef<Set<string> | null>(null);
	useEffect(() => {
		const ids = newIds ?? [];
		const seen = seenNewRef.current;
		seenNewRef.current = new Set(ids);
		if (seen === null) {
			const entry = entries[entryIndex];
			// The chat asked for this one file, not for the pair it was compared in.
			if (entry?.b && !from) openPair(entry.a, entry.b);
			return;
		}
		const fresh = new Set(ids.filter((id) => !seen.has(id)));
		const playing = playerRef.current !== null && !playerRef.current.paused;
		// Reply, addition and edit text live inside the aside's own fields, so read them where they are.
		const typing = Array.from(containerRef.current?.querySelectorAll<HTMLTextAreaElement>("aside textarea") ?? []).some((box) => box.value.trim() !== "");
		const drafting = imageDraft || pendingMoment !== null || draftMarks.length > 0 || typing;
		if (fresh.size === 0 || drafting || playing || menu) return;
		const pair = [...entries].reverse().find((entry) => entry.b !== null && fresh.has(entry.b.id));
		if (pair?.b) openPair(pair.a, pair.b);
	// Arrivals are what this reacts to; the rest is read at that moment.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [newIds]);
	const fps = useVideoFrameRate(clip === "video" ? videoEl : null, current?.id ?? null);
	const frameHold = useFrameStepHold(clip === "video" ? videoEl : null, fps);
	const pausedTime = usePausedTime(clip === "video" ? videoEl : null);
	// A clip never played and still on its first frame takes the first click as Play, not as a marker.
	// Playing it, or asking for annotating (M, a tool key, the strip), opens the frame for marking.
	const [armedClipId, setArmedClipId] = useState<string | null>(null);
	const armClip = useCallback(() => { if (current) setArmedClipId(current.id); }, [current]);
	useEffect(() => {
		if (!videoEl) return;
		videoEl.addEventListener("play", armClip);
		return () => videoEl.removeEventListener("play", armClip);
	}, [videoEl, armClip]);
	const freshFrame = clip === "video" && pausedTime !== null && pausedTime < FRESH_FRAME_TIME && armedClipId !== current?.id;
	// True when a marker click opened the draft; one opened with Comment on purpose never cancels itself.
	const draftFromMarkRef = useRef(false);
	const commentAtPlayhead = useCallback(() => {
		const video = playerRef.current;
		if (!canComment || clip !== "video" || !(video instanceof HTMLVideoElement)) return;
		video.pause();
		armClip();
		draftFromMarkRef.current = false;
		setPendingMoment(momentOnScreen(video, fps));
		setActiveCommentId(null);
		setCommentMode(true);
	}, [canComment, clip, fps, armClip]);
	// The moment a timeline comment points at: a clip comment's, or a video compare's.
	const momentOf = (comment: ReviewComment): { time: number; frame: number | null; fps: number | null } | null => {
		const anchor = comment.anchor;
		if (anchor.kind === "video-time") return anchor;
		if (anchor.kind === "media-compare" && typeof anchor.time === "number") return { time: anchor.time, frame: anchor.frame ?? null, fps: anchor.fps ?? null };
		return null;
	};
	const timelineComments = comparing ? (clip === "video" ? compareComments : NO_COMMENTS) : videoComments;
	// Opening a compare comment brings back the view it was written in: layout and divider.
	const restoreCompareView = useCallback((comment: ReviewComment | undefined) => {
		const anchor = comment?.anchor;
		if (anchor?.kind !== "media-compare") return;
		setCompare((c) => (c && c.layout !== anchor.layout ? { ...c, layout: anchor.layout } : c));
		if (anchor.layout === "wipe" && typeof anchor.divider === "number") setCompareWipe(anchor.divider);
	}, []);
	const activateCompareComment = (id: string) => {
		setActiveCommentId(id);
		restoreCompareView(compareComments.find((item) => item.id === id));
	};
	const seekToComment = useCallback((id: string) => {
		setActiveCommentId(id);
		const comment = timelineComments.find((item) => item.id === id);
		restoreCompareView(comment);
		const video = playerRef.current;
		const moment = comment ? momentOf(comment) : null;
		if (!moment || !(video instanceof HTMLVideoElement)) return;
		video.pause();
		armClip();
		video.currentTime = moment.frame !== null && moment.fps ? frameSeekTime(moment.frame, moment.fps, video.duration) : moment.time;
	// momentOf is pure.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [timelineComments, restoreCompareView, armClip]);
	const markers = useMemo<VideoMarker[]>(() => timelineComments.flatMap((comment, i) => {
		const moment = momentOf(comment);
		if (!moment) return [];
		return [{
			id: comment.id,
			// Its frame's middle, where a scrub to the mark lands.
			time: moment.frame !== null && moment.fps ? frameSeekTime(moment.frame, moment.fps, Number.NaN) : moment.time,
			label: t("imageViewer.videoMarker", { n: String(i + 1), time: formatReviewMoment(moment), body: clipReviewExcerpt(comment.body, 80) }),
			done: Boolean(comment.sentAt || comment.resolvedAt),
		}];
	// momentOf is pure.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}), [timelineComments, t]);
	// Markers belong to the draft's frame, which never moves. Off that frame the
	// tool first brings the playhead back to it; a marker is placed only on it.
	const returnToDraftFrame = useCallback((video: HTMLVideoElement): boolean => {
		video.pause();
		if (!pendingMoment || isAtMoment(video.currentTime, pendingMoment, fps, video.duration)) return false;
		video.currentTime = pendingMoment.frame !== null && pendingMoment.fps ? frameSeekTime(pendingMoment.frame, pendingMoment.fps, video.duration) : pendingMoment.time;
		setStageHint({ text: t("imageViewer.markersBackToDraft", { time: formatReviewMoment(pendingMoment) }) });
		return true;
	}, [pendingMoment, fps, t]);
	// Switching annotating on means "I want to mark now": a playing video stops, and
	// a draft's markers bring the playhead back to their frame.
	const toggleAnnotate = useCallback(() => {
		if (!canComment || clip === "audio") return;
		const next = !annotatePref;
		setAnnotatePref(next);
		writeAnnotatePref(next);
		if (!next) { setSelectedMark(null); return; }
		const video = playerRef.current;
		if (clip === "video" && video instanceof HTMLVideoElement) { armClip(); returnToDraftFrame(video); }
		focusStage();
	}, [canComment, clip, annotatePref, returnToDraftFrame, focusStage, armClip]);
	// P / B / E / A pick a tool and switch annotating on, so a tool key is all it takes to start.
	const chooseMarkTool = useCallback((kind: ReviewMarkerKind) => {
		if (!canComment || clip === "audio") return;
		setMarkTool(kind);
		if (!annotatePref) { toggleAnnotate(); return; }
		if (clip === "video") armClip();
		focusStage();
	}, [canComment, clip, annotatePref, toggleAnnotate, focusStage, armClip]);
	// Set by the click that starts a draft, so markers left from an older one never join it.
	const draftStartedRef = useRef(false);
	useEffect(() => { if (!pendingMoment) draftStartedRef.current = false; }, [pendingMoment]);
	const addFrameMark = useCallback((shape: MarkerShape & { side?: CompareSide }) => {
		const video = playerRef.current;
		if (!(video instanceof HTMLVideoElement)) return;
		if (!pendingMoment) {
			if (!draftStartedRef.current) setDraftMarks([]);
			draftStartedRef.current = true;
			draftFromMarkRef.current = true;
			setPendingMoment(momentOnScreen(video, fps));
			setActiveCommentId(null);
			setCommentMode(true);
		} else if (returnToDraftFrame(video)) return;
		setDraftMarks((prev) => [...prev, numberedMarker(prev, shape)]);
		setSelectedMark(null);
		focusStage();
	}, [pendingMoment, fps, returnToDraftFrame, focusStage]);
	// The first marker opens the aside, which narrows the stage and rescales a fit-width picture under an
	// unchanged scroll offset. Remember where the marked spot sat on screen so it can be put back there.
	const markAnchorRef = useRef<{ x: number; y: number; at: { x: number; y: number } } | null>(null);
	// The same for a zoomed fitted picture, which is moved by its transform instead of a scroll offset.
	const zoomAnchorRef = useRef<{ point: { x: number; y: number }; at: { left: number; top: number } } | null>(null);
	const spotOnScreen = useCallback((x: number, y: number) => {
		const img = imgRef.current;
		if (!img) return null;
		const rect = img.getBoundingClientRect();
		return { x: rect.left + x * rect.width, y: rect.top + y * rect.height };
	}, []);
	useLayoutEffect(() => {
		const anchor = markAnchorRef.current;
		markAnchorRef.current = null;
		const zoomAnchor = zoomAnchorRef.current;
		zoomAnchorRef.current = null;
		if (zoomAnchor && commentMode) holdPoint(zoomAnchor.point, zoomAnchor.at);
		const stage = stageRef.current;
		if (!anchor || !commentMode || !stage) return;
		const now = spotOnScreen(anchor.x, anchor.y);
		if (!now) return;
		stage.scrollLeft += now.x - anchor.at.x;
		stage.scrollTop += now.y - anchor.at.y;
	}, [commentMode, spotOnScreen, holdPoint]);
	const addImageMark = useCallback((shape: MarkerShape & { side?: CompareSide }) => {
		if (!commentMode && fit === "width" && !shape.side) {
			const at = spotOnScreen(shape.x, shape.y);
			if (at) markAnchorRef.current = { x: shape.x, y: shape.y, at };
		} else if (!commentMode && !shape.side && pictureBox) {
			zoomAnchorRef.current = { point: { x: shape.x, y: shape.y }, at: { left: pictureBox.left + shape.x * pictureBox.width, top: pictureBox.top + shape.y * pictureBox.height } };
		}
		if (!imageDraft) { setActiveCommentId(null); draftFromMarkRef.current = true; }
		setImageDraft(true);
		setCommentMode(true);
		setDraftMarks((prev) => [...prev, numberedMarker(prev, shape)]);
		setSelectedMark(null);
		focusStage();
	}, [imageDraft, focusStage, commentMode, fit, spotOnScreen, pictureBox]);
	// The open draft's text as typed in its composer, so removing its last marker can tell an empty draft.
	const draftTextRef = useRef("");
	const onDraftText = useCallback((text: string) => { draftTextRef.current = text; }, []);
	const { open: keepDraft, close: dropDraft } = commentDraft;
	const cancelDraft = useCallback(() => { dropDraft(); setPendingMoment(null); clearMarks(); }, [clearMarks, dropDraft]);
	useEffect(() => {
		if (imageDraft || pendingMoment) keepDraft({ moment: pendingMoment, marks: draftMarks });
		// Not when another picture comes on stage: its own draft is read below, and this one's marks are still here.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [imageDraft, pendingMoment, draftMarks]);
	// A marker-born draft left with no marker and no text is nothing: it cancels itself and frees the frame, as Cancel would.
	const removeMark = useCallback((n: number) => {
		const rest = draftMarks.filter((marker) => marker.n !== n);
		const draftOpen = pendingMoment !== null || imageDraft;
		const lastMarker = rest.length === 0 && draftMarks.some((marker) => marker.n === n);
		if (draftOpen && draftFromMarkRef.current && lastMarker && draftTextRef.current.trim() === "") cancelDraft();
		else setDraftMarks(rest);
		setSelectedMark(null);
		focusStage();
	}, [draftMarks, pendingMoment, imageDraft, cancelDraft, focusStage]);
	// Undo takes back the newest marker, whatever its number: the draft keeps them in the order they were made.
	const undoMark = useCallback(() => {
		const newest = draftMarks[draftMarks.length - 1];
		if (newest) removeMark(newest.n);
	}, [draftMarks, removeMark]);
	const measureVideo = useCallback(() => {
		const video = videoEl;
		const stage = stageRef.current;
		if (!video || !stage) { setVideoBox(null); return; }
		const rect = video.getBoundingClientRect();
		const host = stage.getBoundingClientRect();
		const element = { left: rect.left - host.left + stage.scrollLeft, top: rect.top - host.top + stage.scrollTop, width: rect.width, height: rect.height };
		setVideoBox(containedPictureBox(element, video.videoWidth > 0 ? { w: video.videoWidth, h: video.videoHeight } : null));
	}, [videoEl]);
	useEffect(() => {
		measureVideo();
		const stage = stageRef.current;
		if (!videoEl || !stage) return;
		videoEl.addEventListener("loadedmetadata", measureVideo);
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measureVideo);
		observer?.observe(stage);
		observer?.observe(videoEl);
		return () => {
			observer?.disconnect();
			videoEl.removeEventListener("loadedmetadata", measureVideo);
		};
	}, [measureVideo, videoEl, fullscreen, commentMode]);
	const clipDuration = videoEl?.duration ?? Number.NaN;
	const onDraftFrame = pausedTime !== null && pendingMoment !== null && isAtMoment(pausedTime, pendingMoment, fps, clipDuration);
	const showDraftMarks = onDraftFrame && draftMarks.length > 0;
	const savedFrameMarks = useMemo(() => {
		// Same as on an image: on the frame a new comment is about, stored marks step aside so numbers never mix.
		if (pausedTime === null || onDraftFrame) return [];
		return videoComments.flatMap((comment, i) => {
			const anchor = comment.anchor as ReviewVideoTimeAnchor;
			if (!anchor.points?.length || !isAtMoment(pausedTime, anchor, fps, clipDuration)) return [];
			return [{ commentId: comment.id, number: i + 1, count: anchor.points.length, points: anchor.points, active: comment.id === activeCommentId }];
		});
	}, [pausedTime, onDraftFrame, videoComments, fps, clipDuration, activeCommentId]);
	const framePlacing = annotate && !freshFrame;
	const showFrameMarks = clip === "video" && videoBox !== null && pausedTime !== null && (framePlacing || showDraftMarks || savedFrameMarks.length > 0);
	// Compare: stored markers land on the version they were placed on, found by file id, so a swap keeps them right.
	const compareSaved = useMemo<Record<CompareSide, SavedMarks[]>>(() => {
		if (!comparing || !current || compareComments.length === 0) return NO_MARKS;
		const out: Record<CompareSide, SavedMarks[]> = { a: [], b: [] };
		compareComments.forEach((comment, i) => {
			const { anchor } = comment;
			if (anchor.media === "video" && (pausedTime === null || typeof anchor.time !== "number" || !isAtMoment(pausedTime, { time: anchor.time, frame: anchor.frame ?? null, fps: anchor.fps ?? null }, fps, clipDuration))) return;
			const count = (anchor.a.points?.length ?? 0) + (anchor.b.points?.length ?? 0);
			const label = t("infoPanel.diffReviewCommentItemOf", { number: String(i + 1), total: String(compareComments.length) });
			for (const side of [anchor.a, anchor.b]) {
				if (!side.points?.length) continue;
				out[side.imageId === current.id ? "a" : "b"].push({ commentId: comment.id, number: i + 1, count, points: side.points, active: comment.id === activeCommentId, label });
			}
		});
		return out;
	}, [comparing, current, compareComments, pausedTime, fps, clipDuration, activeCommentId, t]);
	const compareSavedShown = compareSaved.a.length + compareSaved.b.length > 0;
	const compareDraftShown = clip === "video" ? showDraftMarks : draftMarks.length > 0;
	const comparePlacing = clip === "video" ? framePlacing && pausedTime !== null : annotate;
	// Undo reaches only markers on screen: a video draft's sit on its own frame.
	const canUndoMark = annotate && (clip === "video" ? showDraftMarks : draftMarks.length > 0);
	// Images show their stored markers in comment mode only.
	const compareMarking: CompareMarking | undefined = canComment && comparing ? {
		visible: comparePlacing || ((compareDraftShown || compareSavedShown) && (clip === "video" || commentMode)),
		placing: comparePlacing,
		opensAside: !commentMode,
		tool: markTool,
		stroke,
		strokeColor,
		draft: compareDraftShown
			? { a: draftMarks.filter((mark) => mark.side === "a"), b: draftMarks.filter((mark) => mark.side === "b") }
			: { a: [], b: [] },
		// Same as a single image: while a new comment is marked, stored ones step aside.
		saved: imageDraft || onDraftFrame ? NO_MARKS : compareSaved,
		selected: selectedMark,
		onSelect: setSelectedMark,
		onAdd: (side, shape) => (clip === "video" ? addFrameMark({ ...shape, side }) : addImageMark({ ...shape, side })),
		onRemove: removeMark,
		onActivate: (id) => { activateCompareComment(id); setCommentMode(true); },
	} : undefined;

	useEffect(() => {
		measurePicture();
		const stage = stageRef.current;
		if (!stage || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measurePicture);
		observer.observe(stage);
		if (imgRef.current) observer.observe(imgRef.current);
		stage.addEventListener("scroll", measurePicture);
		return () => {
			observer.disconnect();
			stage.removeEventListener("scroll", measurePicture);
		};
	}, [measurePicture, natural, fullscreen, commentMode, urls, index]);
	const setStage = useCallback((el: HTMLDivElement | null) => {
		stageRef.current = el;
		zoom.setNode(el);
	}, [zoom.setNode]);

	// Fetch one image's bytes as a data URL, once. Marks "__error__" on failure so
	// the thumbnail/stage renders a placeholder instead of a perpetual spinner.
	const loadImage = useCallback(async (img: SharedImage) => {
		if (startedRef.current.has(img.id)) return;
		startedRef.current.add(img.id);
		let dataUrl = "__error__";
		try {
			const res = isStreamedMedia(img)
				? await api.request.getSharedMediaUrl({ path: img.storedPath }).then((r) => r && { dataUrl: r.url })
				: await api.request.readImageBase64({ path: img.storedPath });
			dataUrl = res?.dataUrl ?? "__error__";
		} catch {
			dataUrl = "__error__";
		}
		if (mountedRef.current) setUrls((prev) => ({ ...prev, [img.id]: dataUrl }));
	}, []);

	// A clip's URL can die under an open viewer (the host restarted under a remote tab): ask the
	// host again, and if the URL changed, swap it in and keep the playhead where it was.
	const urlsRef = useRef(urls);
	urlsRef.current = urls;
	const imagesRef = useRef(images);
	imagesRef.current = images;
	const stageIdsRef = useRef<string[]>([]);
	stageIdsRef.current = [current?.id, compareB?.id].filter((id): id is string => Boolean(id));
	// `current` and `compareB` are read through a ref: the watcher outlives their changes.
	const hasStage = Boolean(current);
	useEffect(() => {
		const root = containerRef.current;
		if (!root) return;
		const asking = new Set<string>();
		return watchMediaUrls(root, async (el) => {
			const src = el.getAttribute("src");
			// Only a clip on stage plays; checking those first keeps two items with one file apart.
			const id = [...stageIdsRef.current, ...Object.keys(urlsRef.current)].find((key) => urlsRef.current[key] === src);
			const img = id ? imagesRef.current.find((im) => im.id === id) : undefined;
			if (!img || !isSharedClip(img) || asking.has(img.id)) return;
			asking.add(img.id);
			// Read before the await: an `error` unmounts the stage player before the host answers.
			const onStage = el === playerRef.current;
			const playhead = { time: el.currentTime, playing: !el.paused };
			try {
				const fresh = await api.request.getSharedMediaUrl({ path: img.storedPath });
				if (!fresh || fresh.url === src || !mountedRef.current) return;
				if (onStage) handoffRef.current = { src: fresh.url, ...playhead };
				setUrls((prev) => ({ ...prev, [img.id]: fresh.url }));
				setClipError(false);
			} catch {
				// The host is unreachable; the player keeps its own error state.
			} finally {
				asking.delete(img.id);
			}
		});
	// The dialog element mounts only once there is an item to show.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [hasStage]);

	// Priority: the active image and its immediate neighbours load first so
	// stepping through the rail feels instant.
	useEffect(() => {
		for (const j of [index, index + 1, index - 1]) {
			if (j < 0 || j >= images.length) continue;
			// A clip is read only when it is the one on stage — its bytes dwarf an image's.
			if (j !== index && isStreamedMedia(images[j])) continue;
			void loadImage(images[j]);
		}
		if (compareB) void loadImage(compareB);
	}, [index, images, loadImage, compareB]);

	// Background: eagerly load EVERY image (concurrency-capped) so the thumbnail
	// rail always shows a real picture — never a lazy placeholder that only fills
	// in as you scrub. The dedupe set skips anything the priority effect grabbed.
	useEffect(() => {
		let cancelled = false;
		const pending = images.filter((im) => !startedRef.current.has(im.id) && !isStreamedMedia(im));
		let cursor = 0;
		const CONCURRENCY = 4;
		async function worker() {
			while (!cancelled) {
				const img = pending[cursor++];
				if (!img) return;
				await loadImage(img);
			}
		}
		for (let i = 0; i < Math.min(CONCURRENCY, pending.length); i++) void worker();
		return () => { cancelled = true; };
	}, [images, loadImage]);

	// Past either end is no step at all: re-selecting the current entry would end a compare or drop a picked side.
	const go = useCallback((delta: number) => {
		const target = entryIndex + delta;
		if (target >= 0 && target < entries.length) selectEntry(target);
	}, [selectEntry, entryIndex, entries.length]);

	// Hide the WebGL terminal behind the viewer (see the class docstring).
	useEffect(() => {
		const el = document.documentElement;
		el.setAttribute("data-image-viewer", "open");
		return () => el.removeAttribute("data-image-viewer");
	}, []);

	// Agent asks, merge offers and launch requests wait until the lightbox closes.
	useHoldUnsolicitedDialogs(true);

	// Escape is owned by the overlay-layer stack, not by a listener of our own: a
	// modal that opened this lightbox (the archived task modal) registered its
	// capture-phase Escape first and stops immediate propagation, so a private
	// listener here would never run and the modal underneath would close instead.
	// Registering as a layer puts us at the top of that unwind order.
	const dismissRef = useRef<() => void>(() => {});
	dismissRef.current = () => {
		if (menu) setMenu(null);
		else if (selectedMark !== null) setSelectedMark(null);
		else if (commentMode) { setCommentMode(false); cancelDraft(); }
		else if (compare) setCompare(null);
		else if (fullscreen) setFullscreen(false);
		else onClose();
	};
	useEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		return registerOverlayLayer(el, () => dismissRef.current());
	// The container element identity is stable for the lightbox's lifetime.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	const heldFrameKey = useRef<string | null>(null);
	/** The keys of the model on stage. */
	const modelKeys = useRef<ModelKeys | null>(null);
	const modelReview = useRef<ModelReview | null>(null);
	const hintOnStage = useCallback((text: string) => setStageHint({ text }), []);
	// Keyboard navigation + f = fullscreen. Capture phase + stopPropagation
	// because this lightbox is a modal that owns the keyboard while open: the
	// App-level Escape listener is registered first and would otherwise navigate
	// out of the task workspace behind it (decision 181).
	useEffect(() => {
		function onKey(e: KeyboardEvent) {
			const consume = () => { e.preventDefault(); e.stopPropagation(); };
			const target = e.target instanceof HTMLElement ? e.target : null;
			// A focused player owns its arrows (seek) and Space (play/pause).
			if ((target?.tagName === "VIDEO" || target?.tagName === "AUDIO") && (e.key.startsWith("Arrow") || e.key === " " || e.key === "Home" || e.key === "End")) return;
			if (e.key === " " && playerRef.current && !target?.closest("button, input, textarea, select, [contenteditable='true']")) {
				consume();
				const player = playerRef.current;
				if (player.paused) void player.play().catch(() => {});
				else player.pause();
				return;
			}
			// A focused comment field owns its own text (typing "f" or using arrow
			// keys to move the cursor must not fall through to lightbox navigation).
			if (target?.closest("input:not([type='range']), textarea, [contenteditable='true']")) return;
			// An open A/B menu owns its arrows, Home/End and letters.
			if (target?.closest("[role='menu']")) return;
			// The scrubber and the speed menu own their arrows and Home/End.
			if (target?.closest("[role='slider'], input, select") && (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End")) return;
			const video = playerRef.current instanceof HTMLVideoElement ? playerRef.current : null;
			const bare = { typing: false };
			if (modelKeys.current?.(e)) { consume(); return; }
			if ((canCompare || compare) && matchesShortcut(e, "media-compare", bare)) { consume(); toggleCompare(); return; }
			if (comparing) {
				if (matchesShortcut(e, "media-compare-layout", bare)) { consume(); setCompare((c) => (c ? { ...c, layout: c.layout === "side" ? "wipe" : "side" } : c)); return; }
				if (matchesShortcut(e, "media-compare-swap", bare)) { consume(); swapCompare(); return; }
				if (video && matchesShortcut(e, "media-compare-audio", bare)) { consume(); setCompare((c) => (c ? { ...c, audible: c.audible === "a" ? "b" : "a" } : c)); return; }
				if (video && matchesShortcut(e, "media-compare-loop", bare)) { consume(); toggleCompareLoop(); return; }
			}
			// Non-US layouts put +, - and 0 on other physical keys, some on the opposite zoom key: the typed sign decides,
			// but a zoom key the user set always wins, and a sign whose own shortcut they changed or cleared does nothing.
			const typedZoom = !e.ctrlKey && !e.metaKey && !e.altKey ? ZOOM_KEYS.find(({ sign }) => sign === e.key) : undefined;
			const boundZoom = ZOOM_KEYS.find(({ id }) => matchesShortcut(e, id, bare));
			const boundWins = boundZoom && (!typedZoom || boundZoom === typedZoom || !isDefaultKey(boundZoom.id, e.code));
			const zoomKey = boundWins ? boundZoom : typedZoom && !hasOverride(typedZoom.id) ? typedZoom : undefined;
			// The speed menu keeps typing: digits jump to a speed there.
			const zoomKeys = canZoom && !target?.closest("select");
			if (zoomKeys && boundZoom && zoomKey) { consume(); zoomStep(zoomKey.factor); return; }
			const reviewKeys = canComment;
			if (video) {
				// The viewer is itself a dialog, which the matcher reads as "typing"; text
				// fields already returned above, and the speed menu has no use for , . < > c j l.
				const ctx = { typing: false };
				// A held key repeats at the hold's own rate, not the OS key-repeat rate.
				const frameKey = matchesShortcut(e, "media-frame-back", ctx) ? -1 : matchesShortcut(e, "media-frame-forward", ctx) ? 1 : 0;
				if (frameKey !== 0) {
					consume();
					if (e.repeat) return;
					if (frameHold) { heldFrameKey.current = e.code; frameHold.press(frameKey); }
					else stepVideoFrame(video, frameKey, fps);
					return;
				}
				if (matchesShortcut(e, "media-seek-start", ctx)) { consume(); seekVideoToEdge(video, "start"); return; }
				if (matchesShortcut(e, "media-seek-end", ctx)) { consume(); seekVideoToEdge(video, "end"); return; }
				if (matchesShortcut(e, "media-jump-back", ctx)) { consume(); jumpVideo(video, -1); return; }
				if (matchesShortcut(e, "media-jump-forward", ctx)) { consume(); jumpVideo(video, 1); return; }
				if (matchesShortcut(e, "media-speed-down", ctx)) { consume(); stepVideoRate(video, -1); return; }
				if (matchesShortcut(e, "media-speed-up", ctx)) { consume(); stepVideoRate(video, 1); return; }
				if (reviewKeys && matchesShortcut(e, "media-comment-at-playhead", ctx)) { consume(); commentAtPlayhead(); return; }
				// Arrows seek a video instead of leaving it: moving to another item would
				// remount the clip at 0:00. The chevrons and the rail still change items.
				if (e.key === "ArrowRight") { consume(); seekVideoBy(video, SEEK_STEP_SECONDS); return; }
				if (e.key === "ArrowLeft") { consume(); seekVideoBy(video, -SEEK_STEP_SECONDS); return; }
			}
			if (reviewKeys && clip !== "audio" && matchesShortcut(e, "media-markers", bare)) { consume(); toggleAnnotate(); return; }
			if (reviewKeys && clip !== "audio" && canUndoMark && matchesShortcut(e, "media-marker-undo", bare)) { consume(); undoMark(); return; }
			const widthStep = reviewKeys && clip !== "audio" ? (matchesShortcut(e, "media-stroke-thinner", bare) ? -1 : matchesShortcut(e, "media-stroke-thicker", bare) ? 1 : 0) : 0;
			if (widthStep !== 0) {
				consume();
				const at = FREEHAND_WIDTH_ORDER.indexOf(strokeWidth) + widthStep;
				setStrokeWidth(FREEHAND_WIDTH_ORDER[Math.min(FREEHAND_WIDTH_ORDER.length - 1, Math.max(0, at))]);
				if (markTool !== "freehand") chooseMarkTool("freehand");
				return;
			}
			const toolKey = reviewKeys && clip !== "audio" ? MARKER_TOOLS.find(({ shortcut }) => matchesShortcut(e, shortcut, { typing: false })) : undefined;
			if (toolKey) { consume(); chooseMarkTool(toolKey.kind); return; }
			// Last, so a shortcut that owns the physical key has already won.
			if (zoomKeys && zoomKey) { consume(); zoomStep(zoomKey.factor); return; }
			if (e.key === "ArrowRight") { consume(); go(1); }
			else if (e.key === "ArrowLeft") { consume(); go(-1); }
			else if (e.key === "Home") { consume(); if (entryIndex > 0) selectEntry(0); }
			else if (e.key === "End") { consume(); if (entryIndex < entries.length - 1) selectEntry(entries.length - 1); }
			else if (e.key === "f" || e.key === "F") { consume(); setFullscreen((v) => !v); }
		}
		function onKeyUp(e: KeyboardEvent) {
			if (heldFrameKey.current !== e.code) return;
			heldFrameKey.current = null;
			frameHold?.release();
		}
		window.addEventListener("keydown", onKey, { capture: true });
		window.addEventListener("keyup", onKeyUp, { capture: true });
		return () => {
			window.removeEventListener("keydown", onKey, { capture: true });
			window.removeEventListener("keyup", onKeyUp, { capture: true });
		};
	}, [go, selectEntry, onClose, entryIndex, entries.length, fullscreen, fps, canComment, clip, commentAtPlayhead, frameHold, toggleAnnotate, chooseMarkTool, canCompare, compare, comparing, toggleCompare, swapCompare, toggleCompareLoop, canUndoMark, undoMark, strokeWidth, setStrokeWidth, markTool, canZoom, zoomStep]);

	useEffect(() => {
		thumbStripRef.current?.querySelector<HTMLElement>(`[data-thumb-index="${entryIndex}"]`)?.scrollIntoView({ inline: "center", block: "nearest" });
	}, [entryIndex]);
	// Reset per-image derived state.
	useEffect(() => {
		setCopied(false);
		setMenu(null);
		setSidePick(null);
		setNatural(null);
		setFitOverride(null);
		setPendingMoment(null);
		clearMarks();
		setActiveCommentId(null);
		setClipError(false);
		zoom.reset();
		if (stageRef.current) stageRef.current.scrollTop = 0;
	}, [current?.id, zoom.reset, clearMarks]);
	// An unfinished comment is back with its picture, clip or pair: its markers, its words and the frame it is about.
	useEffect(() => {
		const { place, body } = commentDraft;
		if (!place || (!body.trim() && place.marks.length === 0)) return;
		setCommentMode(true);
		setImageDraft(!place.moment);
		setPendingMoment(place.moment);
		setDraftMarks(place.marks);
		draftStartedRef.current = !!place.moment;
		draftFromMarkRef.current = place.marks.length > 0;
		if (place.moment && current) startAtRef.current = { id: current.id, time: place.moment.time };
		// Read once per picture: from there on the state above is the draft.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [surface, commentDraft.revision]);

	// While a still is on its way, its comment counts as sending and send-all waits,
	// so no comment reaches the agent without the frame it points at.
	const heldSend = useMemo(() => (stillsInFlight.length === 0 ? send : {
		...send,
		sendingCommentIds: { ...send.sendingCommentIds, ...Object.fromEntries(stillsInFlight.map((id) => [id, true])) },
	}), [send, stillsInFlight]);

	// Every hook must run above this line: the list can shrink under the index for one render.
	if (!current) return null;

	const currentUrl = urls[current.id];
	const isError = currentUrl === "__error__";
	/** What a rail thumbnail shows for one item; a pair cell draws two of these side by side. */
	const thumbFace = (img: SharedImage) => {
		const thumbUrl = urls[img.id];
		const thumbClip = isSharedClip(img) ? (isSharedAudio(img) ? "audio" : "video") : null;
		if (img.removedAt) return <span data-testid="viewer-thumb-removed" title={t("sharedMedia.removedBadge")} className="flex h-full w-full items-center justify-center bg-elevated text-fg-muted text-sm" style={{ fontFamily: ICON }}>{"\uf1f8"}</span>;
		if (thumbClip === "video") {
			return (
				<VideoFrameThumb
					path={img.storedPath}
					fallback={<ClipThumbGlyph clip="video" title={t("imageViewer.video")} />}
					badge={<ClipPlayBadge testId="viewer-thumb-video" title={t("imageViewer.video")} />}
				/>
			);
		}
		if (isSharedModel(img)) return <ModelThumb item={img} target={projectId && taskId ? { projectId, taskId } : null} fallback={<span className="flex h-full w-full items-center justify-center bg-elevated text-fg-3"><ModelGlyph /></span>} />;
		if (thumbClip) return <ClipThumbGlyph clip="audio" title={t("imageViewer.audio")} />;
		if (thumbUrl && thumbUrl !== "__error__") return <img src={thumbUrl} alt={img.name} className="h-full w-full object-cover" draggable={false} />;
		return <span className="flex h-full w-full items-center justify-center bg-elevated text-fg-muted text-xs" style={{ fontFamily: ICON }}>{"\u{F02E9}"}</span>;
	};

	const copyPath = async (item: SharedImage) => {
		try {
			await navigator.clipboard.writeText(item.storedPath);
			setCopied(true);
		} catch {
			toast.error(t("imageViewer.copyFailed"), { taskId });
		}
	};

	/** The bytes of a file are on hand: loaded, loadable and not swept away. */
	const hasBytes = (item: SharedImage) => {
		const url = urls[item.id];
		return Boolean(url) && url !== "__error__" && !item.removedAt;
	};

	// Renderer-side anchor download (Electrobun → ~/Downloads, browser → its own
	// download dir). An image is already here as a data URL; a clip is streamed, so
	// its bytes are fetched only now, on an explicit click. Several files, one toast.
	const saveItems = async (items: SharedImage[]) => {
		setMenu(null);
		const ready = items.filter(hasBytes);
		if (ready.length === 0) return;
		const kind = mediaKindOf(ready[0]);
		try {
			for (const item of ready) {
				const url = urls[item.id];
				if (mediaKindOf(item)) await downloadUrl(url, item.name);
				else downloadDataUrl(url, item.name);
				// A glTF or OBJ is no use without the files beside it.
				for (const side of item.companions ?? []) {
					const answer = await api.request.getSharedMediaUrl({ path: side.storedPath });
					if (answer) await downloadUrl(answer.url, side.name.split("/").pop() ?? side.name);
				}
			}
			toast.success(t(ready.length > 1 ? "imageViewer.compareSavedBoth" : kind === "model" ? "imageViewer.modelSaved" : kind === "audio" ? "imageViewer.audioSaved" : kind === "video" ? "imageViewer.videoSaved" : "imageViewer.saved"), { taskId });
		} catch {
			toast.error(t(kind === "model" ? "imageViewer.modelSaveFailed" : kind === "audio" ? "imageViewer.audioSaveFailed" : kind === "video" ? "imageViewer.videoSaveFailed" : "imageViewer.saveFailed"), { taskId });
		}
	};

	const copyImage = async (item: SharedImage) => {
		setMenu(null);
		if (!hasBytes(item) || mediaKindOf(item)) return;
		try {
			await copyImageDataUrl(urls[item.id]);
			toast.success(t("imageViewer.imageCopied"), { taskId });
		} catch {
			toast.error(t("imageViewer.copyImageFailed"), { taskId });
		}
	};

	// Remote: `window.open` must run synchronously inside the click, or the popup blocker eats it.
	const openItem = (item: SharedImage) => {
		(isRemote() ? openFileInBrowser(item.storedPath) : api.request.openImageFile({ path: item.storedPath }))
			.catch((err) => toast.error(t(err instanceof PopupBlockedError ? "imageViewer.popupBlocked" : "imageViewer.openFailed"), { taskId }));
	};

	const revealFile = async (item: SharedImage) => {
		setMenu(null);
		try {
			await api.request.revealImageFile({ path: item.storedPath });
		} catch {
			toast.error(t("imageViewer.revealFailed"), { taskId });
		}
	};

	const runFileAction = (action: FileAction, item: SharedImage) => {
		if (action === "download") void saveItems([item]);
		else if (action === "copy-image") void copyImage(item);
		else if (action === "copy-path") void copyPath(item);
		else if (action === "open") openItem(item);
		else void revealFile(item);
	};
	/** Whether an action can run on this file; path actions need only the record, byte actions the bytes. */
	const fileActionReady = (action: FileAction, item: SharedImage) => (
		action === "download" || action === "copy-image" ? hasBytes(item) : !item.removedAt
	);
	// Outside compare the button acts on the item on stage, exactly as before; in compare it opens the A/B menu.
	const fileActionClick = (action: FileAction) => (e: React.MouseEvent<HTMLButtonElement>) => {
		if (!(comparing && compareB)) { runFileAction(action, current); return; }
		const rect = e.currentTarget.getBoundingClientRect();
		setSidePick({ action, pos: { top: rect.bottom + 4, left: rect.left }, trigger: e.currentTarget });
	};
	const sidePickEntries = (action: FileAction): ControlMenuEntry[] => {
		if (!compareB) return [];
		const sides = [{ side: "A", item: current }, { side: "B", item: compareB }];
		const entries: ControlMenuEntry[] = sides.map(({ side, item }) => ({
			key: side.toLowerCase(),
			label: t("imageViewer.compareSideItem", { side, name: item.name }),
			disabled: !fileActionReady(action, item),
			onSelect: () => runFileAction(action, item),
		}));
		if (action === "download") {
			entries.push({
				key: "both",
				label: t("imageViewer.compareDownloadBoth"),
				separated: true,
				disabled: !sides.every(({ item }) => hasBytes(item)),
				onSelect: () => void saveItems([current, compareB]),
			});
		}
		return entries;
	};
	const anyCompareSide = (action: FileAction) => [current, ...(comparing && compareB ? [compareB] : [])].some((item) => fileActionReady(action, item));

	const canDelete = Boolean(projectId && taskId) && isDeletableSharedMedia(current);
	const canPin = Boolean(projectId && taskId) && !isRemoved;
	const togglePin = async () => {
		setMenu(null);
		if (!projectId || !taskId) return;
		try {
			const updated = await api.request.setSharedMediaPinned({ projectId, taskId, mediaId: current.id, pinned: !current.pinnedAt });
			const record = taskSharedMedia(updated).find((item) => item.id === current.id);
			if (record && mountedRef.current) setOverrides((prev) => ({ ...prev, [record.id]: record }));
		} catch {
			toast.error(t("sharedMedia.pinFailed"), { taskId });
		}
	};
	const deleteCurrent = async () => {
		setMenu(null);
		if (!projectId || !taskId) return;
		playerRef.current?.pause();
		const updated = await confirmDeleteSharedMedia({ projectId, taskId, items: [current], t, scope: "one" });
		const record = updated && taskSharedMedia(updated).find((item) => item.id === current.id);
		if (record?.removedAt && mountedRef.current) setOverrides((prev) => ({ ...prev, [record.id]: record }));
	};
	const deleteOlder = async () => {
		setMenu(null);
		const ids = new Set(cleanup.older.map((item) => item.id));
		if (ids.has(current.id)) playerRef.current?.pause();
		const updated = await cleanup.run();
		if (!updated || !mountedRef.current) return;
		const records = taskSharedMedia(updated).filter((item) => ids.has(item.id) && item.removedAt);
		setOverrides((prev) => ({ ...prev, ...Object.fromEntries(records.map((item) => [item.id, item])) }));
	};

	const openMenu = (e: React.MouseEvent) => {
		if ((!currentUrl || isError) && !canDelete && !canPin && !cleanup.available) return;
		e.preventDefault();
		setMenu({ x: e.clientX, y: e.clientY });
	};

	const modelOnStage = isModel && !isRemoved && !comparing;
	const chevrons = entries.length > 1 && (
		<>
			<button
				type="button"
				onClick={() => go(-1)}
				disabled={entryIndex === 0}
				aria-label={t("imageViewer.prev")}
				className="absolute left-3 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm hover:bg-black/70 disabled:opacity-0 disabled:cursor-default transition-[background-color,opacity]"
			>
				<span className="text-xl leading-none" style={{ fontFamily: ICON }}>{""}</span>
			</button>
			<button
				type="button"
				onClick={() => go(1)}
				disabled={entryIndex === entries.length - 1}
				aria-label={t("imageViewer.next")}
				className="absolute right-3 top-1/2 -translate-y-1/2 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm hover:bg-black/70 disabled:opacity-0 disabled:cursor-default transition-[background-color,opacity]"
			>
				<span className="text-xl leading-none" style={{ fontFamily: ICON }}>{""}</span>
			</button>
		</>
	);
	const iconBtn = "flex-shrink-0 flex h-8 w-8 items-center justify-center rounded-lg text-fg-3 hover:bg-elevated-hover hover:text-fg transition-colors";

	// The comment shows at once; its still (a decode, an encode and an upload) is
	// patched in after, and a send waits for it so the agent gets the picture too.
	const addWithStill = async (written: ReviewComment, andSend: boolean, saveStill: (() => Promise<string | null>) | null) => {
		// The chat that showed the picture hears of it; anything else in Media is the main agent's.
		const conversation = from?.mediaIds.includes(current.id) ? from.conversation : current.conversation;
		const comment = conversation ? { ...written, conversation } : written;
		const added = review.add(comment);
		commentDraft.close(added);
		setActiveCommentId(comment.id);
		if (!saveStill) {
			if (andSend) send.sendOne(comment);
			return;
		}
		setStillsInFlight((ids) => [...ids, comment.id]);
		let still: string | null = null;
		try {
			const [stored, saved] = await Promise.all([added, saveStill()]);
			still = stored ? saved : null;
			if (still) await review.setStill(comment.id, still);
		} finally {
			setStillsInFlight((ids) => ids.filter((id) => id !== comment.id));
		}
		if (andSend) send.sendOne(still ? { ...comment, anchor: { ...comment.anchor, still } as ReviewComment["anchor"] } : comment);
	};
	const addImageComment = async (body: string, andSend: boolean) => {
		if (!imageDraft || !current) return;
		const marks = [...draftMarks].sort((a, b) => a.n - b.n);
		const imageUrl = currentUrl;
		clearMarks();
		const anchor: ReviewImageRegionAnchor = {
			kind: "image-region",
			imageId: current.id,
			name: current.name,
			path: current.storedPath,
			caption: current.caption ? clipReviewExcerpt(current.caption) : null,
			...markerBounds(marks),
			...(marks.length > 0 ? { points: marks } : {}),
		};
		const comment: ReviewComment = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString(), anchor };
		const name = current.name;
		await addWithStill(comment, andSend, marks.length > 0 && imageUrl && !isError && projectId
			? () => saveMarkedStill(projectId, `${fileStem(name)}-markers.png`, () => captureImageStill(imageUrl, marks))
			: null);
	};
	const addModelComment = async (body: string, andSend: boolean) => {
		if (!imageDraft || !current || !projectId) return;
		const shot = modelReview.current?.capture([...draftMarks].sort((a, b) => a.n - b.n));
		if (!shot) { hintOnStage(t("modelViewer.commentNeedsModel")); return; }
		clearMarks();
		const { view, points, still } = shot;
		const { name } = current;
		const anchor: ReviewModelViewAnchor = {
			kind: "model-view",
			imageId: current.id,
			name,
			path: current.storedPath,
			caption: current.caption ? clipReviewExcerpt(current.caption) : null,
			view,
			points,
			excerpt: modelViewExcerpt(name, view, points),
		};
		const comment: ReviewComment = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString(), anchor };
		await addWithStill(comment, andSend, () => saveMarkedStill(projectId, `${fileStem(name)}-view-markers.png`, still));
	};
	const addMomentComment = async (body: string, andSend: boolean) => {
		if (!pendingMoment || !current) return;
		const moment = pendingMoment;
		const marks = [...draftMarks].sort((a, b) => a.n - b.n);
		const clipUrl = currentUrl;
		setPendingMoment(null);
		clearMarks();
		const anchor: ReviewVideoTimeAnchor = {
			kind: "video-time",
			imageId: current.id,
			name: current.name,
			path: current.storedPath,
			caption: current.caption ? clipReviewExcerpt(current.caption) : null,
			...moment,
			excerpt: videoMomentExcerpt(current.name, moment),
			...(marks.length > 0 ? { points: marks } : {}),
		};
		const comment: ReviewComment = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString(), anchor };
		const name = current.name;
		await addWithStill(comment, andSend, marks.length > 0 && clipUrl && projectId
			? () => saveMarkedStill(projectId, `${fileStem(name)}-${Math.round(moment.time * 1000)}ms-markers.png`, () => captureFrameStill(clipUrl, moment.time, marks))
			: null);
	};
	// A comment on the pair being compared: each version keeps its own markers, numbered together.
	const addCompareComment = async (body: string, andSend: boolean) => {
		if (!comparing || !current || !compareB || !compare) return;
		const video = clip === "video";
		const moment = video ? pendingMoment : null;
		if (video ? !moment : !imageDraft) return;
		const marks = [...draftMarks].sort((x, y) => x.n - y.n);
		const marksA = marks.filter((mark) => mark.side === "a").map(stripSide);
		const marksB = marks.filter((mark) => mark.side === "b").map(stripSide);
		const urlA = currentUrl;
		const urlB = urls[compareB.id];
		const durationB = compareDurations?.b ?? Number.NaN;
		setPendingMoment(null);
		clearMarks();
		const side = (item: SharedImage, points: ReviewMarker[]): ReviewCompareSide => ({
			imageId: item.id,
			name: item.name,
			path: item.storedPath,
			caption: item.caption ? clipReviewExcerpt(item.caption) : null,
			...(points.length > 0 ? { points } : {}),
		});
		const pair = { a: side(current, marksA), b: side(compareB, marksB) };
		const at = moment ? { time: moment.time, frame: moment.frame, fps: moment.fps } : {};
		const anchor: ReviewMediaCompareAnchor = {
			kind: "media-compare",
			media: video ? "video" : "image",
			layout: compare.layout,
			...(compare.layout === "wipe" ? { divider: Math.round(compareWipe * 1000) / 1000 } : {}),
			...at,
			...pair,
			excerpt: compareExcerpt({ ...pair, time: moment?.time, frame: moment?.frame, fps: moment?.fps }),
		};
		const comment: ReviewComment = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString(), anchor };
		const capture = (url: string | undefined, points: ReviewMarker[], time: number | null) => {
			if (!url || url === "__error__") return Promise.resolve(null);
			return time === null ? captureImageStill(url, points) : captureFrameStill(url, time, points);
		};
		const stem = `${fileStem(current.name)}-vs-${fileStem(compareB.name)}${moment ? `-${Math.round(moment.time * 1000)}ms` : ""}-compare.png`;
		await addWithStill(comment, andSend, projectId
			? () => saveMarkedStill(projectId, stem, async () => {
				const [stillA, stillB] = await Promise.all([
					capture(urlA, marksA, moment ? moment.time : null),
					capture(urlB, marksB, moment ? followerTarget(moment.time, durationB) : null),
				]);
				return composeCompareStill(stillA, stillB);
			})
			: null);
	};
	const savingLabel = t(clip === "video" ? "imageViewer.savingFrame" : "imageViewer.savingImage");
	const stageStatus = stageHint?.text ?? (stillsInFlight.length > 0 ? savingLabel : null);
	const imageReady = !isClip && canComment && pictureBox !== null && Boolean(currentUrl) && !isError && !isRemoved;
	const showOverlay = imageReady && (annotate || commentMode || imageComments.length > 0);
	// A comment with markers is always drawn as its markers, never as their bounding box,
	// so leaving the image and coming back shows the same numbers; the active one stands out.
	// While a new comment is being marked, every stored comment steps aside so numbers never mix.
	const savedImageMarks: SavedMarks[] = imageDraft ? [] : imageComments.flatMap((comment, i) => {
		const anchor = comment.anchor as ReviewImageRegionAnchor;
		if (!anchor.points?.length) return [];
		const label = t("infoPanel.diffReviewCommentItemOf", { number: String(i + 1), total: String(imageComments.length) });
		return [{ commentId: comment.id, number: i + 1, count: anchor.points.length, points: anchor.points, active: comment.id === activeCommentId, label }];
	});
	const activateImageComment = (id: string) => { setActiveCommentId(id); setCommentMode(true); setImageDraft(false); setDraftMarks([]); setSelectedMark(null); };
	const annotateSurface: AnnotateSurface = clip === "video"
		? (isRemoved || isError || clipError ? "none"
			: pausedTime === null ? "playing"
			: freshFrame ? "fresh"
			: comparing || videoBox !== null ? "ready" : "playing")
		: comparing || imageReady || modelOnStage ? "ready" : "none";
	const activateModelComment = (id: string) => {
		activateImageComment(id);
		const view = modelComments.find((comment) => comment.id === id)?.anchor.view;
		if (view) modelReview.current?.open(view);
	};
	const modelMarking: ModelMarking | undefined = canComment && modelOnStage ? {
		on: annotate,
		tool: markTool,
		stroke,
		strokeColor,
		draft: draftMarks,
		saved: imageDraft || !commentMode ? [] : modelComments.map((comment, i) => ({
			commentId: comment.id, number: i + 1, count: comment.anchor.points.length, points: comment.anchor.points, view: comment.anchor.view, active: comment.id === activeCommentId,
			label: t("infoPanel.diffReviewCommentItemOf", { number: String(i + 1), total: String(modelComments.length) }),
		})),
		selected: selectedMark,
		onSelect: setSelectedMark,
		onAdd: addImageMark,
		onRemove: removeMark,
		onActivate: activateModelComment,
	} : undefined;
	const commentsHere = comparing ? compareComments : isModel ? modelComments : clip === "video" ? videoComments : imageComments;
	const copyLabel = t(isModel ? "imageViewer.copyModelPath" : clip === "audio" ? "imageViewer.copyAudioPath" : clip === "video" ? "imageViewer.copyVideoPath" : "imageViewer.copyPath");
	const downloadLabel = t(isModel ? "imageViewer.downloadModel" : clip === "audio" ? "imageViewer.downloadAudio" : clip === "video" ? "imageViewer.downloadVideo" : "imageViewer.download");
	const sidePickLabel = (action: FileAction) => (
		action === "download" ? downloadLabel
			: action === "copy-image" ? t("imageViewer.copyImage")
				: action === "copy-path" ? copyLabel
					: action === "open" ? t(isRemote() ? "imageViewer.openInTab" : "imageViewer.open")
						: t(isMac() ? "imageViewer.revealFinder" : "imageViewer.revealFolder")
	);

	return (
		<div
			className={`fixed inset-0 z-[70] flex items-center justify-center bg-black/60 outline-none ${fullscreen ? "p-0" : "px-[5vw] py-[5vh]"}`}
			onClick={onClose}
		>
			<div
				ref={containerRef}
				role="dialog"
				aria-modal="true"
				data-viewer="image"
				aria-label={t(hasClips ? "imageViewer.titleMedia" : "imageViewer.title")}
				tabIndex={-1}
				className={`relative flex flex-col overflow-hidden bg-elevated outline-none ${
					fullscreen
						? "w-full h-full rounded-none"
						: "w-full h-full max-w-[2400px] max-h-[1600px] rounded-2xl border border-edge shadow-2xl"
				}`}
				onClick={(e) => e.stopPropagation()}
			>
				{/* Header: name / caption / counter / actions */}
				<div className="flex items-center gap-2 px-4 py-2.5 text-sm text-fg-2 border-b border-edge bg-raised">
					<div className="min-w-0 flex-1">
						<div className="truncate text-fg font-medium" title={current.originalPath}>{current.name}</div>
					</div>
					{current.pinnedAt && !isRemoved && (
						<span data-testid="image-viewer-kept" title={t("sharedMedia.keptHint")} className="flex-shrink-0 rounded-full border border-edge px-2 py-0.5 text-micro font-semibold text-fg-2">
							<span className="mr-1" style={{ fontFamily: ICON }}>{"\uf08d"}</span>{t("sharedMedia.kept")}
						</span>
					)}
					{newCount > 0 && (
						<span
							data-testid="image-viewer-new-count"
							className="flex-shrink-0 rounded-full border border-success/40 bg-success/15 px-2 py-0.5 text-micro font-semibold text-success tabular-nums"
						>
							{t.plural("imageViewer.newCount", newCount)}
						</span>
					)}
					<span className="flex-shrink-0 font-mono text-xs text-fg-3 tabular-nums">
						{entryIndex + 1} / {entries.length}
					</span>
					<HelpSpot topicId="viewer.images" />
					{isTall && !isClip && (
						<Tooltip content={fit === "width" ? t("imageViewer.fitScreen") : t("imageViewer.fitWidth")}>
							<button
								type="button"
								onClick={() => { zoom.reset(); setFitOverride(fit === "width" ? "fit" : "width"); }}
								aria-label={fit === "width" ? t("imageViewer.fitScreen") : t("imageViewer.fitWidth")}
								className={iconBtn}
							>
								<span className="text-base leading-none" style={{ fontFamily: ICON }}>{fit === "width" ? "" : ""}</span>
							</button>
						</Tooltip>
					)}
					{(canCompare || comparing) && (
						<Tooltip content={`${t(comparing ? "imageViewer.compareExit" : "imageViewer.compare")} (${paletteShortcutKeys("media-compare", isMac(), isRemote())})`}>
							<button
								type="button"
								onClick={toggleCompare}
								aria-label={t(comparing ? "imageViewer.compareExit" : "imageViewer.compare")}
								aria-pressed={comparing}
								aria-keyshortcuts="v"
								data-testid="image-viewer-compare"
								className={`${iconBtn} ${comparing ? "bg-accent/10 text-accent" : ""}`}
							>
								<span className="text-base leading-none" style={{ fontFamily: ICON }}>{"\uf0db"}</span>
							</button>
						</Tooltip>
					)}
					<Tooltip content={fullscreen ? t("imageViewer.exitFullscreen") : t("imageViewer.enterFullscreen")}>
						<button
							type="button"
							onClick={() => setFullscreen((v) => !v)}
							aria-label={fullscreen ? t("imageViewer.exitFullscreen") : t("imageViewer.enterFullscreen")}
							data-testid="image-viewer-fullscreen"
							className={iconBtn}
						>
							<span className="text-base leading-none" style={{ fontFamily: ICON }}>{fullscreen ? "" : ""}</span>
						</button>
					</Tooltip>
					{!isClip && (
						<Tooltip content={t("imageViewer.copyImage")}>
							<button
								type="button"
								onClick={fileActionClick("copy-image")}
								disabled={!anyCompareSide("copy-image")}
								aria-label={t("imageViewer.copyImage")}
								aria-haspopup={comparing ? "menu" : undefined}
								aria-expanded={comparing ? sidePick?.action === "copy-image" : undefined}
								data-testid="image-viewer-copy-image"
								className={`${iconBtn} disabled:opacity-40 disabled:cursor-default`}
							>
								<span className="text-base leading-none" style={{ fontFamily: ICON }}>{"\uf03e"}</span>
							</button>
						</Tooltip>
					)}
					<Tooltip content={copyLabel}>
						<button
							type="button"
							onClick={fileActionClick("copy-path")}
							disabled={!anyCompareSide("copy-path")}
							aria-label={copyLabel}
							aria-haspopup={comparing ? "menu" : undefined}
							aria-expanded={comparing ? sidePick?.action === "copy-path" : undefined}
							data-testid="image-viewer-copy-path"
							className={`${iconBtn} disabled:opacity-40 disabled:cursor-default`}
						>
							<span className={`text-base leading-none ${copied ? "text-success" : ""}`} style={{ fontFamily: ICON }}>{copied ? "" : ""}</span>
						</button>
					</Tooltip>
					<Tooltip content={downloadLabel}>
						<button
							type="button"
							onClick={fileActionClick("download")}
							disabled={!anyCompareSide("download")}
							aria-label={downloadLabel}
							aria-haspopup={comparing ? "menu" : undefined}
							aria-expanded={comparing ? sidePick?.action === "download" : undefined}
							data-testid="image-viewer-download"
							className={`${iconBtn} disabled:opacity-40 disabled:cursor-default`}
						>
							<span className="text-base leading-none" style={{ fontFamily: ICON }}>{""}</span>
						</button>
					</Tooltip>
					<Tooltip content={isRemote() ? t("imageViewer.openInTab") : t("imageViewer.open")}>
						<button
							type="button"
							onClick={fileActionClick("open")}
							disabled={!anyCompareSide("open")}
							aria-label={isRemote() ? t("imageViewer.openInTab") : t("imageViewer.open")}
							aria-haspopup={comparing ? "menu" : undefined}
							aria-expanded={comparing ? sidePick?.action === "open" : undefined}
							data-testid="image-viewer-open"
							className={`${iconBtn} disabled:opacity-40 disabled:cursor-default`}
						>
							<span className="text-base leading-none" style={{ fontFamily: ICON }}>{""}</span>
						</button>
					</Tooltip>
					{!isRemote() && (
						<Tooltip content={t(isMac() ? "imageViewer.revealFinder" : "imageViewer.revealFolder")}>
							<button
								type="button"
								onClick={fileActionClick("reveal")}
								disabled={!anyCompareSide("reveal")}
								aria-label={t(isMac() ? "imageViewer.revealFinder" : "imageViewer.revealFolder")}
								aria-haspopup={comparing ? "menu" : undefined}
								aria-expanded={comparing ? sidePick?.action === "reveal" : undefined}
								data-testid="image-viewer-reveal"
								className={`${iconBtn} disabled:opacity-40 disabled:cursor-default`}
							>
								<span className="text-base leading-none" style={{ fontFamily: ICON }}>{"\uf07c"}</span>
							</button>
						</Tooltip>
					)}
					<Tooltip content={t("imageViewer.close")}>
						<button
							type="button"
							onClick={onClose}
							aria-label={t("imageViewer.close")}
							data-testid="image-viewer-close"
							className={iconBtn}
						>
							<span className="text-lg leading-none" style={{ fontFamily: ICON }}>{""}</span>
						</button>
					</Tooltip>
				</div>

				{/* Stage (+ the review aside in comment mode). On a phone the aside goes under it: beside it, the opening
				    aside pushed the next button under the finger that had just placed a marker. */}
				<div className="flex flex-1 min-h-0 max-sm:flex-col max-sm:[&>aside]:h-[45%] max-sm:[&>aside]:w-full max-sm:[&>aside]:max-w-none max-sm:[&>aside]:border-l-0 max-sm:[&>aside]:border-t">
				<div className="flex flex-1 min-w-0 min-h-0 flex-col bg-base">
				{comparing && compareB && currentCompareKind && (
					<MediaCompareToolbar
						kind={currentCompareKind}
						layout={compare.layout}
						onLayout={(layout) => setCompare((c) => (c ? { ...c, layout } : c))}
						audible={compare.audible}
						onAudible={(audible) => setCompare((c) => (c ? { ...c, audible } : c))}
						loop={compare.loop}
						onToggleLoop={toggleCompareLoop}
						a={current}
						b={compareB}
						candidates={compareChoices}
						aCandidates={compareCandidates(media, compareB)}
						onPickA={pickCompareA}
						onPickB={(bId) => setCompare((c) => (c ? { ...c, bId } : c))}
						onSwap={swapCompare}
						durations={currentCompareKind === "video" ? compareDurations : null}
					/>
				)}
				{canComment && clip !== "audio" && (
					<MediaAnnotateBar
						on={annotate}
						onToggle={toggleAnnotate}
						tool={markTool}
						onTool={chooseMarkTool}
						surface={annotateSurface}
						model={isModel}
						comments={{ count: commentsHere.length, open: commentMode, onToggle: () => { setCommentMode((on) => !on); cancelDraft(); } }}
						stroke={{ width: strokeWidth, onWidth: (width) => { setStrokeWidth(width); chooseMarkTool("freehand"); } }}
						onUndo={canUndoMark ? undoMark : undefined}
					/>
				)}
				<div className="relative flex-1 min-h-0">
					{annotate && annotateSurface === "ready" && !isRemoved && (
						<div aria-hidden="true" data-testid="annotate-stage-ring" className="pointer-events-none absolute inset-0 z-20 ring-2 ring-inset ring-accent/60" />
					)}
					{clip !== "audio" && stageStatus && (
						<div role="status" data-testid="video-stage-status" className={`pointer-events-none absolute left-1/2 ${modelOnStage ? "top-14 z-20" : "top-3 z-10"} max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full bg-black/75 px-3 py-1.5 text-center text-xs text-white shadow-[0_1px_4px_rgb(0_0_0/0.4)]`}>
							{stageStatus}
						</div>
					)}
					{comparing && compareB && currentCompareKind ? (<>
						<MediaCompareStage
							kind={currentCompareKind}
							a={current}
							b={compareB}
							aUrl={currentUrl}
							bUrl={urls[compareB.id]}
							layout={compare.layout}
							audible={compare.audible}
							muted={compare.muted}
							loop={compare.loop}
							onLoopEnd={() => setCompare((c) => (c ? { ...c, loop: null } : c))}
							attachMaster={attachVideo}
							resumeMaster={resumeCompareMaster}
							zoom={compareZoom}
							onDurations={setCompareDurations}
							marking={compareMarking}
							wipe={compareWipe}
							onWipe={setCompareWipe}
						/>
					</>) : (<>
					{modelOnStage && (
						<Suspense fallback={<div className="absolute inset-0 flex items-center justify-center text-sm text-fg-3">{t("imageViewer.loading")}</div>}>
							<ModelStage item={current} projectId={projectId} taskId={taskId} keys={modelKeys} marking={modelMarking} review={modelReview} asideOpen={commentMode} onHint={hintOnStage} onMenu={setMenu} onOpenInApp={() => openItem(current)}>{chevrons}</ModelStage>
						</Suspense>
					)}
					<div
						ref={setStage}
						onContextMenu={openMenu}
						style={{ display: modelOnStage ? "none" : undefined, touchAction: isClip ? "manipulation" : fit === "width" ? "pan-x pan-y" : "none" }}
						className={`absolute inset-0 ${fit === "width" ? `overflow-y-auto p-3 pb-16 ${zoom.zoomed ? "overflow-x-auto" : "overflow-x-hidden"}` : "overflow-hidden p-4 flex items-center justify-center"}`}
					>
						{isRemoved ? (
							<div data-testid="viewer-media-removed" className="flex max-w-md flex-col items-center gap-2 text-center text-fg-3">
								<span className="text-3xl leading-none" style={{ fontFamily: ICON }}>{"\uf1f8"}</span>
								<span className="text-sm">{t("sharedMedia.removed")}</span>
								<span className="text-xs tabular-nums text-fg-muted">{formatBytes(current.bytes)} · {new Date(current.removedAt ?? 0).toLocaleDateString()}</span>
							</div>
						) : isError || (isClip && clipError) ? (
							<div data-testid="viewer-media-error" className="flex max-w-md flex-col items-center gap-2 text-center text-fg-3">
								<span className="text-3xl leading-none" style={{ fontFamily: ICON }}>{""}</span>
								<span className="text-sm">{t(clipErrorKey(clip, isError))}</span>
							</div>
						) : clip === "video" && currentUrl ? (
							<video
								key={current.id}
								ref={attachVideo}
								src={currentUrl}
								playsInline
								onClick={(e) => (e.currentTarget.paused ? void e.currentTarget.play().catch(() => {}) : e.currentTarget.pause())}
								preload="metadata"
								onLoadedMetadata={(e) => resumeVideo(e.currentTarget, false, current.id)}
								aria-label={current.name}
								data-testid="viewer-main-video"
								onError={() => setClipError(true)}
								className="max-h-full max-w-full rounded-lg bg-black outline-none"
							/>
						) : clip === "audio" && currentUrl ? (
							<div className="flex w-full max-w-xl flex-col items-center gap-4 rounded-2xl bg-raised p-6 shadow-lg shadow-black/20">
								<span aria-hidden="true" className="flex h-16 w-16 items-center justify-center rounded-full bg-accent/15 text-3xl text-accent" style={{ fontFamily: ICON }}>{AUDIO_GLYPH}</span>
								<span className="max-w-full truncate font-mono text-sm text-fg-2">{current.name}</span>
								<audio
									key={current.id}
									ref={(node) => { playerRef.current = node; }}
									src={currentUrl}
									controls
									preload="metadata"
									aria-label={current.name}
									data-testid="viewer-main-audio"
									onError={() => setClipError(true)}
									className="media-controls w-full outline-none"
								/>
							</div>
						) : currentUrl ? (
							<img
								ref={imgRef}
								src={currentUrl}
								alt={current.name}
								data-testid="viewer-main-image"
								onLoad={(e) => { setNatural({ w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 }); measurePicture(); }}
								// Drawn markers follow the zoom at once, so the picture must not lag behind them.
								style={fit === "fit"
									? { transform: zoom.transform, transition: zoom.animated && draftMarks.length === 0 && imageComments.length === 0 ? "transform 150ms ease-out" : "none" }
									: { width: `calc(min(100%, 1400px) * ${stageZoom.t.scale})` }}
								className={`select-none ${
									fit === "width"
										? `block mx-auto max-w-none h-auto ${zoom.zoomed ? "cursor-grab" : ""}`
										: `w-full h-full object-contain will-change-transform ${zoom.zoomed ? "cursor-grab" : "cursor-zoom-in"}`
								}`}
								draggable={false}
							/>
						) : (
							<div className="flex h-full w-full items-center justify-center text-fg-3 text-sm">{t("imageViewer.loading")}</div>
						)}
						{showOverlay && pictureBox && (annotate || commentMode || savedImageMarks.length > 0) && (
							<ReviewMarkerLayer
								box={pictureBox}
								draft={draftMarks}
								saved={savedImageMarks}
								onActivate={activateImageComment}
								placing={annotate}
								tool={markTool}
								stroke={stroke}
								strokeColor={strokeColor}
								selected={selectedMark}
								onSelect={setSelectedMark}
								onAdd={addImageMark}
								onRemove={removeMark}
							/>
						)}
						{showOverlay && pictureBox && (
							<ImageRegionOverlay
								box={pictureBox}
								activateFromBadge={commentMode}
								comments={imageComments}
								hiddenIds={imageDraft ? imageComments.map((comment) => comment.id) : savedImageMarks.map((item) => item.commentId)}
								activeCommentId={activeCommentId}
								onActivate={activateImageComment}
							/>
						)}
						{showFrameMarks && videoBox && (
							<ReviewMarkerLayer
								box={videoBox}
								draft={showDraftMarks ? draftMarks : []}
								saved={savedFrameMarks}
								placing={framePlacing}
								tool={markTool}
								stroke={stroke}
								strokeColor={strokeColor}
								selected={selectedMark}
								onSelect={setSelectedMark}
								onAdd={addFrameMark}
								onRemove={removeMark}
							/>
						)}
					</div>

					{!modelOnStage && chevrons}
					</>)}
					{canZoom && <ZoomControls zoom={comparing ? compareZoom : stageZoom} />}
				</div>
				{clip === "video" && videoEl && currentUrl && !isError && !clipError && (
					<VideoReviewBar
						video={videoEl}
						fps={fps}
						markers={markers}
						activeMarkerId={activeCommentId}
						onMarker={(id) => { seekToComment(id); setCommentMode(true); }}
						onComment={canComment ? commentAtPlayhead : undefined}
						hold={frameHold}
						loop={comparing ? compare.loop : null}
						mute={comparing ? { muted: compare.muted, onToggle: () => setCompare((c) => (c ? { ...c, muted: !c.muted } : c)) } : undefined}
					/>
				)}
				</div>
				{canComment && commentMode && current && clip === "video" && !comparing && (
					<ReviewAside
						testId="video-review"
						draft={commentDraft}
						comments={videoComments}
						review={review}
						send={heldSend}
						sendAllHeldLabel={stillsInFlight.length > 0 ? savingLabel : null}
						activeCommentId={activeCommentId}
						onActivate={seekToComment}
						labelFor={(comment, i) => `${i + 1} · ${formatReviewMoment(comment.anchor as ReviewVideoTimeAnchor)}`}
						pendingLabel={pendingMoment ? `${current.name} · ${formatReviewMoment(pendingMoment)}${draftMarks.length ? ` · ${t.plural("imageViewer.markerCount", draftMarks.length)}` : ""}` : null}
						onSubmitPick={(body, andSend) => { void addMomentComment(body, andSend); }}
						onCancelPick={cancelDraft}
						onPickTextChange={onDraftText}
						hint={t("imageViewer.videoCommentModeHint")}
						empty={t("imageViewer.videoReviewEmpty")}
					/>
				)}
				{canComment && commentMode && current && comparing && compareB && (
					<ReviewAside
						testId="compare-review"
						draft={commentDraft}
						comments={compareComments}
						review={review}
						send={heldSend}
						sendAllHeldLabel={stillsInFlight.length > 0 ? savingLabel : null}
						activeCommentId={activeCommentId}
						onActivate={clip === "video" ? seekToComment : activateCompareComment}
						labelFor={(comment, i) => {
							const anchor = comment.anchor as ReviewMediaCompareAnchor;
							const count = (anchor.a.points?.length ?? 0) + (anchor.b.points?.length ?? 0);
							const at = typeof anchor.time === "number" ? ` · ${formatReviewMoment({ time: anchor.time, frame: anchor.frame ?? null, fps: anchor.fps })}` : "";
							return `${i + 1} · A/B${at}${count ? ` · ${t.plural("imageViewer.markerCount", count)}` : ""}`;
						}}
						pendingLabel={(clip === "video" ? pendingMoment !== null : imageDraft)
							? `A/B${pendingMoment ? ` · ${formatReviewMoment(pendingMoment)}` : ""}${draftMarks.length ? ` · ${t.plural("imageViewer.markerCount", draftMarks.length)}` : ""}`
							: null}
						onSubmitPick={(body, andSend) => { void addCompareComment(body, andSend); }}
						onCancelPick={cancelDraft}
						onPickTextChange={onDraftText}
						hint={t("imageViewer.compareCommentHint")}
						empty={t(clip === "video" ? "imageViewer.videoReviewEmpty" : "imageViewer.reviewEmpty")}
					/>
				)}
				{canComment && commentMode && current && isModel && !comparing && (
					<ReviewAside
						testId="model-review"
						draft={commentDraft}
						comments={modelComments}
						review={review}
						send={heldSend}
						sendAllHeldLabel={stillsInFlight.length > 0 ? savingLabel : null}
						activeCommentId={activeCommentId}
						onActivate={activateModelComment}
						labelFor={(comment, i) => {
							const { points } = comment.anchor as ReviewModelViewAnchor;
							const part = points.find((marker) => marker.spot?.part)?.spot?.part;
							return `${i + 1} · ${part ?? t.plural("imageViewer.markerCount", points.length)}`;
						}}
						pendingLabel={imageDraft ? `${current.name} · ${t.plural("imageViewer.markerCount", draftMarks.length)}` : null}
						onSubmitPick={(body, andSend) => { void addModelComment(body, andSend); }}
						onCancelPick={cancelDraft}
						onPickTextChange={onDraftText}
						hint={t("modelViewer.commentHint")}
						empty={t("modelViewer.reviewEmpty")}
					/>
				)}
				{canComment && commentMode && current && !isClip && !comparing && (
					<ReviewAside
						testId="image-review"
						draft={commentDraft}
						comments={imageComments}
						review={review}
						send={heldSend}
						sendAllHeldLabel={stillsInFlight.length > 0 ? savingLabel : null}
						activeCommentId={activeCommentId}
						onActivate={setActiveCommentId}
						labelFor={(comment, i) => {
							const anchor = comment.anchor as ReviewImageRegionAnchor;
							return anchor.points?.length ? `${i + 1} · ${t.plural("imageViewer.markerCount", anchor.points.length)}` : `${i + 1} · ${regionLabel(anchor)}`;
						}}
						pendingLabel={imageDraft ? `${current.name} · ${draftMarks.length ? t.plural("imageViewer.markerCount", draftMarks.length) : t("imageViewer.wholeImage")}` : null}
						onSubmitPick={(body, andSend) => { void addImageComment(body, andSend); }}
						onCancelPick={cancelDraft}
						onPickTextChange={onDraftText}
						hint={t("imageViewer.commentModeHint")}
						empty={t("imageViewer.reviewEmpty")}
					/>
				)}
				</div>

				{/* Agent's notes on the two versions being compared */}
				{comparing && compareB && (current.caption || compareB.caption) && (
					<div data-testid="viewer-compare-captions" className="flex-shrink-0 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 px-4 py-2.5 text-sm leading-relaxed text-fg-2 border-t border-edge bg-raised max-h-28 overflow-y-auto whitespace-pre-wrap break-words">
						{([["A", current.caption], ["B", compareB.caption]] as const).map(([side, caption]) => caption && (
							<span key={side} className="contents">
								<span className="font-semibold text-fg">{side}</span>
								<span className="min-w-0">{caption}</span>
							</span>
						))}
					</div>
				)}
				{/* Agent's note about the active image (what to look at here) */}
				{!comparing && current.caption && (
					<div
						data-testid="viewer-caption"
						className="flex-shrink-0 flex items-start gap-2 px-4 py-2.5 text-sm leading-relaxed text-fg-2 border-t border-edge bg-raised max-h-28 overflow-y-auto whitespace-pre-wrap break-words"
					>
						<span className="mt-0.5 flex-shrink-0 text-fg-muted" style={{ fontFamily: ICON }}>{""}</span>
						<span className="min-w-0">{current.caption}</span>
					</div>
				)}

				{/* Thumbnail history rail */}
				{images.length > 1 && (
					<div className="flex-shrink-0 flex items-center border-t border-edge bg-raised">
					<div
						ref={thumbStripRef}
						data-wheel-x
						className="min-w-0 flex-1 flex justify-center gap-2 overflow-x-auto px-4 py-3"
					>
						{entries.map((entry, i) => {
							const parts = entry.b ? [entry.a, entry.b] : [entry.a];
							const isNew = parts.some((item) => newSet.has(item.id));
							const active = i === entryIndex;
							const holdsB = comparing && compareB !== null && parts.includes(compareB);
							const side = comparing ? (active && holdsB ? "ab" : active ? "a" : holdsB ? "b" : undefined) : undefined;
							const name = entry.b ? t("imageViewer.comparePairThumb", { a: entry.a.name, b: entry.b.name }) : entry.a.name;
							return (
								<button
									key={entry.a.id}
									type="button"
									data-thumb-index={i}
									data-thumb-pair={entry.b ? "true" : undefined}
									data-thumb-new={isNew ? "true" : undefined}
									onClick={() => selectEntry(i)}
									aria-label={isNew ? `${name} — ${t("imageViewer.newImage")}` : name}
									aria-current={active}
									data-compare-side={side}
									className={`relative flex flex-shrink-0 h-16 ${entry.b ? "w-[8.25rem] gap-0.5 bg-edge/50" : "w-16"} rounded-lg overflow-hidden border-2 transition-colors ${
										active ? "border-accent" : holdsB ? "border-accent/60 border-dashed" : isNew ? "border-success" : "border-edge/50 hover:border-edge-active"
									} ${isNew ? "ring-2 ring-success/60 ring-offset-1 ring-offset-raised" : ""}`}
								>
									{entry.b ? (
										([["A", entry.a], ["B", entry.b]] as const).map(([published, item]) => {
											// Comparing, a half is labelled by its role on the stage, so the rail never shows two Bs.
											const letter = !comparing ? published : item.id === current.id ? "A" : item.id === compareB?.id ? "B" : null;
											return (
											<span key={item.id} data-testid="viewer-thumb-pair-half" className="relative h-full min-w-0 flex-1 overflow-hidden">
												{letter && <span aria-hidden="true" data-testid="viewer-thumb-side" className="absolute left-0.5 top-0.5 z-10 rounded bg-black/75 px-1 text-micro font-semibold text-white">{letter}</span>}
												{thumbFace(item)}
											</span>
											);
										})
									) : (
										<>
											{side && (
												<span aria-hidden="true" data-testid="viewer-thumb-side" className="absolute left-0.5 top-0.5 z-10 rounded bg-black/75 px-1 text-micro font-semibold text-white">{side === "b" ? "B" : "A"}</span>
											)}
											{thumbFace(entry.a)}
										</>
									)}
								</button>
							);
						})}
					</div>
					{cleanup.available && (
						<Tooltip content={cleanup.label} detail={t("sharedMedia.deleteOlderHint")}>
							<button
								type="button"
								data-testid="image-viewer-delete-older"
								onClick={() => void deleteOlder()}
								className="mr-4 flex-shrink-0 rounded-md border border-danger/30 px-2.5 py-1 text-xs font-medium text-danger transition-colors hover:bg-danger/10 active:scale-[0.96]"
							>
								{cleanup.label}
							</button>
						</Tooltip>
					)}
					</div>
				)}

				{sidePick && comparing && (
					<ControlMenu
						pos={sidePick.pos}
						label={sidePickLabel(sidePick.action)}
						entries={sidePickEntries(sidePick.action)}
						onClose={() => { const trigger = sidePick.trigger; setSidePick(null); trigger.focus(); }}
					/>
				)}
				{menu && (
					<ImageSaveMenu
						at={menu}
						onDownload={() => void saveItems([current])}
						onCopyPath={() => { setMenu(null); void copyPath(current); }}
						onCopyImage={!isClip && currentUrl && !isError && !isRemoved ? () => void copyImage(current) : undefined}
						onReveal={!isRemote() && !isRemoved ? () => void revealFile(current) : undefined}
						onClose={() => setMenu(null)}
						onDelete={canDelete ? () => void deleteCurrent() : undefined}
						onTogglePin={canPin ? () => void togglePin() : undefined}
						pinned={Boolean(current.pinnedAt)}
						onDeleteOlder={cleanup.available ? { label: cleanup.label, run: () => void deleteOlder() } : undefined}
						media={isModel ? "model" : clip ?? "image"}
					/>
				)}
			</div>
		</div>
	);
}
