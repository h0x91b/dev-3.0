/**
 * The task review: the user's comments on what an agent produced, stored on the
 * task record so every viewer and the agent's CLI read the same list.
 *
 * A comment is text plus a typed anchor. The anchor names the surface the comment
 * was made on — a diff line range or an element of an HTML artifact — and is the
 * only part a viewer has to supply; the composer, the thread bubble, the export
 * card and the prompt sent to the agent are shared.
 *
 * Both sides of the diff use the `@git-diff-view` side names on purpose: the
 * viewer keys its widgets by them and a translation layer would only invite
 * off-by-one mistakes.
 */

export type ReviewDiffSide = "oldFile" | "newFile";

export interface ReviewDiffLineAnchor {
	kind: "diff-line";
	/** The diff file id the viewer keys its widgets by. */
	fileId: string;
	/** Repository-relative path the agent can open. */
	filePath: string;
	side: ReviewDiffSide;
	startLine: number;
	endLine: number;
}

export interface ReviewArtifactElementAnchor {
	kind: "artifact-element";
	/** `SharedArtifact.id` — the group the pin belongs to. */
	artifactId: string;
	/** The version the element was clicked on. */
	version: number;
	title: string;
	/** CSS path of the element inside the artifact document. */
	selector: string;
	/** The element's own text, trimmed and capped, so the agent can find it by eye. */
	text: string;
	/** Nearest heading above the element, when there is one. */
	heading: string | null;
}

export interface ReviewImageRegionAnchor {
	kind: "image-region";
	/** `SharedImage.id`. */
	imageId: string;
	name: string;
	/** Absolute path of the stored copy, so the agent can open it. */
	path: string;
	caption: string | null;
	/** Region in image coordinates normalised to 0..1, so it survives any zoom or viewport. */
	x: number;
	y: number;
	w: number;
	h: number;
	/**
	 * Numbered markers drawn on the image; absent on plain region comments and older
	 * records. With markers, the region above is their bounding box, which is all an
	 * older build draws.
	 */
	points?: ReviewMarker[];
	/** Absolute path of a PNG of the image with the markers drawn, when the viewer could make one. */
	still?: string;
}

export interface ReviewVideoTimeAnchor {
	kind: "video-time";
	/** `SharedImage.id` of the clip. */
	imageId: string;
	name: string;
	/** Absolute path of the stored copy, so the agent can extract the frame. */
	path: string;
	caption: string | null;
	/** Playhead position in seconds. */
	time: number;
	/** Frame index at `fps`; null when the viewer could not measure the frame rate. */
	frame: number | null;
	fps: number | null;
	/**
	 * `describeReviewAnchor` text. Older builds route an unknown kind to their
	 * terminal branch, which reads `excerpt`; without it they throw on this anchor.
	 */
	excerpt: string;
	/** Numbered markers on that frame; absent on comments without any (and on older records). */
	points?: ReviewMarker[];
	/** Absolute path of a PNG of that frame with the markers drawn, when the viewer could make one. */
	still?: string;
}

/** One version in a {@link ReviewMediaCompareAnchor}: the file and the markers placed on it. */
export interface ReviewCompareSide {
	/** `SharedImage.id`. */
	imageId: string;
	name: string;
	/** Absolute path of the stored copy, so the agent can open it. */
	path: string;
	caption: string | null;
	/** Markers on this version; their numbers are shared with the other side's. */
	points?: ReviewMarker[];
}

/**
 * A comment made in the media viewer's A/B compare: two versions of one video or
 * image, each with its own markers, numbered together so the text can say "#1 on
 * A, #2 on B". A is the older version; on a video both sides show the same moment.
 */
export interface ReviewMediaCompareAnchor {
	kind: "media-compare";
	media: "video" | "image";
	/** How the versions were shown: two panes, or one frame split by a divider. */
	layout: "side" | "wipe";
	/** Wipe only: the divider as 0..1 of the frame's width; A is left of it, B right. */
	divider?: number;
	/** Video only: the playhead in seconds, and the frame at `fps` when it was measured. */
	time?: number;
	frame?: number | null;
	fps?: number | null;
	a: ReviewCompareSide;
	b: ReviewCompareSide;
	/** `describeReviewAnchor` text, for builds that do not know this kind. */
	excerpt: string;
	/** Absolute path of one PNG with A and B side by side and their markers drawn. */
	still?: string;
}

/** Three numbers in the model file's own axes and units, after its node transforms. */
export type ReviewModelVector = readonly [number, number, number];

/** The place on a 3D model a point is pinned to: it stays there whichever way the model is turned. */
export interface ReviewModelSpot {
	/** Name of the node or mesh, the nearest named one above it when it has none; null when nothing is named. */
	part: string | null;
	material: string | null;
	position: ReviewModelVector;
	normal: ReviewModelVector;
	/** Texture coordinates there, when the model has them. */
	uv?: readonly [number, number];
	/** The model itself covers the spot in the comment's view. */
	hidden?: boolean;
}

/** How the model was seen: enough for the viewer to stand there again, and for the agent to rebuild the camera. */
export interface ReviewModelView {
	/** Degrees: 0 is the front, 90 the right side. */
	azimuth: number;
	/** Degrees: 90 is straight above. */
	elevation: number;
	/** The viewer's own scale, where the model's largest side is 2. */
	distance: number;
	target: ReviewModelVector;
	projection: "perspective" | "orthographic";
	/** The file's axis that was shown pointing up. */
	up: "y" | "z";
	/** The way of drawing, or the single map that was shown. */
	surface: string;
	/** Width by height of the picture; markers are fractions of it. */
	aspect: number;
	/** Camera position and the point it looks at, in the file's own axes and units. */
	eye: ReviewModelVector;
	lookAt: ReviewModelVector;
}

/** A comment on a 3D model: points pinned to its surface, shapes drawn over one view of it, or both. */
export interface ReviewModelViewAnchor {
	kind: "model-view";
	/** `SharedImage.id` of the model. */
	imageId: string;
	name: string;
	/** Absolute path of the stored copy, so the agent can open it. */
	path: string;
	caption: string | null;
	view: ReviewModelView;
	/** Numbered together; a pinned one carries its `spot`, and its `x`/`y` is where `view` shows it. */
	points: ReviewMarker[];
	/** `describeReviewAnchor` text, for builds that do not know this kind. */
	excerpt: string;
	/** Absolute path of a PNG of that view with the markers drawn, when the viewer could make one. */
	still?: string;
}

export type ReviewMarkerKind = "point" | "box" | "arrow" | "ellipse" | "freehand";

/**
 * A numbered marker on an image or a video frame, normalised to 0..1 of the
 * picture so it survives any size. `x`/`y` is always the place the marker is
 * about — a point's spot, a box's, an ellipse's or a free-hand stroke's centre, an arrow's tip — so
 * a build that knows only points (no `kind`, the shape of older records) still marks the right place.
 */
export interface ReviewMarker {
	n: number;
	x: number;
	y: number;
	/** Absent means a point: every record written before boxes and arrows existed. */
	kind?: ReviewMarkerKind;
	/** Box size; an ellipse's is the box it is inscribed in, a free-hand stroke's its bounding box. */
	w?: number;
	h?: number;
	/** Arrow tail, where its number sits. */
	fx?: number;
	fy?: number;
	/** Free-hand stroke, simplified: x0, y0, x1, y1, … in 0..1 of the picture. Its number sits at {@link freehandCentre}. */
	path?: number[];
	/** Free-hand line width as a fraction of the picture's longer side, so it scales with the picture. */
	sw?: number;
	/** Free-hand ink, a {@link FREEHAND_PALETTE} name; absent on strokes drawn before colours, which are yellow. */
	color?: FreehandColor;
	/** A point pinned to a 3D model's surface. */
	spot?: ReviewModelSpot;
}

const MARKER_KINDS: readonly ReviewMarkerKind[] = ["box", "arrow", "ellipse", "freehand"];

export function markerKind(marker: Pick<ReviewMarker, "kind">): ReviewMarkerKind {
	return marker.kind && MARKER_KINDS.includes(marker.kind) ? marker.kind : "point";
}

/** Free-hand line widths, as fractions of the picture's longer side; medium is the default. */
export const FREEHAND_WIDTHS = { thin: 0.002, medium: 0.004, thick: 0.008 } as const;
export type FreehandWidth = keyof typeof FREEHAND_WIDTHS;
export const FREEHAND_WIDTH_ORDER: readonly FreehandWidth[] = ["thin", "medium", "thick"];

/**
 * Free-hand inks, handed out in this order, one per stroke. Picture-space colours,
 * not theme chrome: the same on screen in either theme and on the PNG still. Each
 * is light enough to read over the dark halo (at least 4.5:1 against black), and
 * neighbours differ in hue so consecutive strokes never look alike.
 */
export const FREEHAND_PALETTE = [
	["yellow", "#facc15"], ["cyan", "#1cd5ed"], ["magenta", "#f558ed"], ["lime", "#a8ed4d"],
	["orange", "#fe8c2c"], ["blue", "#5896fd"], ["red", "#f94144"], ["mint", "#72e7c2"],
	["violet", "#a37aff"], ["white", "#f8f8f8"], ["pink", "#fdb0d4"], ["green", "#23a136"],
	["raspberry", "#de1994"], ["tan", "#c8a27a"], ["sky", "#a8e1fd"], ["olive", "#b8b83a"],
] as const;
export type FreehandColor = (typeof FREEHAND_PALETTE)[number][0];
const FREEHAND_INK = new Map<string, string>(FREEHAND_PALETTE);

/** The stroke's colour name; one this build does not know, or none, reads as the first. */
export function freehandColor(marker: Pick<ReviewMarker, "color">): FreehandColor {
	return typeof marker.color === "string" && FREEHAND_INK.has(marker.color) ? marker.color : FREEHAND_PALETTE[0][0];
}

/** The stroke's ink as a CSS / canvas colour. */
export function freehandInk(marker: Pick<ReviewMarker, "color">): string {
	return FREEHAND_INK.get(freehandColor(marker)) ?? FREEHAND_PALETTE[0][1];
}

/**
 * The colour the next free-hand stroke gets: the first palette colour no stroke
 * in `markers` uses, so stroke 1 is colour 1 and an undone colour is reused,
 * like numbers. With all of them taken it wraps: stroke 17 is colour 1 again.
 */
export function nextFreehandColor(markers: readonly ReviewMarker[]): FreehandColor {
	const strokes = markers.filter((marker) => markerKind(marker) === "freehand");
	const used = new Set(strokes.map((marker) => marker.color));
	const free = FREEHAND_PALETTE.find(([name]) => !used.has(name));
	return free ? free[0] : FREEHAND_PALETTE[strokes.length % FREEHAND_PALETTE.length][0];
}

/** A gesture's marker joined to `markers`: the next free number, and for a stroke the next colour. */
export function numberedMarker(markers: readonly ReviewMarker[], shape: Omit<ReviewMarker, "n">): ReviewMarker {
	const marker: ReviewMarker = { n: nextMarkerNumber(markers), ...shape };
	return markerKind(marker) === "freehand" ? { ...marker, color: nextFreehandColor(markers) } : marker;
}

/** Below this share of its box a stroke encloses nothing to centre on: a line, a squiggle, a figure eight. */
const FREEHAND_MIN_ENCLOSED = 0.05;

/**
 * The centre of what a free-hand stroke encloses: the centroid of the shape it
 * outlines, closed back to where it started. A loop's overshoot or tail adds no
 * area, so a hand-drawn oval centres on the oval, not on its box. A stroke that
 * encloses next to nothing falls back to its box's centre. Always inside the box.
 */
export function freehandCentre(marker: Pick<ReviewMarker, "x" | "y" | "path">): { x: number; y: number } {
	const points = freehandPoints(marker);
	if (points.length === 0) return { x: marker.x, y: marker.y };
	const xs = points.map((p) => p.x);
	const ys = points.map((p) => p.y);
	const left = Math.min(...xs);
	const right = Math.max(...xs);
	const top = Math.min(...ys);
	const bottom = Math.max(...ys);
	const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
	let twiceArea = 0;
	let cx = 0;
	let cy = 0;
	for (let i = 0; i < points.length; i++) {
		const a = points[i];
		const b = points[(i + 1) % points.length];
		const cross = a.x * b.y - b.x * a.y;
		twiceArea += cross;
		cx += (a.x + b.x) * cross;
		cy += (a.y + b.y) * cross;
	}
	if (Math.abs(twiceArea / 2) < FREEHAND_MIN_ENCLOSED * (right - left) * (bottom - top) || twiceArea === 0) return middle;
	const x = cx / (3 * twiceArea);
	const y = cy / (3 * twiceArea);
	return { x: Math.min(right, Math.max(left, x)), y: Math.min(bottom, Math.max(top, y)) };
}

/** A free-hand stroke's points as pairs; a malformed or odd tail is dropped. */
export function freehandPoints(marker: Pick<ReviewMarker, "path">): { x: number; y: number }[] {
	const path = Array.isArray(marker.path) ? marker.path : [];
	const out: { x: number; y: number }[] = [];
	for (let i = 0; i + 1 < path.length; i += 2) {
		const x = Number(path[i]);
		const y = Number(path[i + 1]);
		if (Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y });
	}
	return out;
}

/** The stroke's width in pixels on a picture of this size, never thinner than a hairline that still reads. */
export function freehandStrokePx(marker: Pick<ReviewMarker, "sw">, width: number, height: number, min = 1.5): number {
	const sw = typeof marker.sw === "number" && Number.isFinite(marker.sw) && marker.sw > 0 ? marker.sw : FREEHAND_WIDTHS.medium;
	return Math.max(min, sw * Math.max(width, height));
}

/**
 * Ramer–Douglas–Peucker: drops every point closer than `tolerance` to the line
 * through its kept neighbours. Coordinates are whatever unit the caller measures
 * the tolerance in, so simplify in pixels, not in 0..1 of a non-square picture.
 */
export function simplifyPolyline<P extends { x: number; y: number }>(points: readonly P[], tolerance: number): P[] {
	if (points.length <= 2) return [...points];
	const keep = new Uint8Array(points.length);
	keep[0] = 1;
	keep[points.length - 1] = 1;
	const stack: [number, number][] = [[0, points.length - 1]];
	while (stack.length > 0) {
		const [first, last] = stack.pop()!;
		const a = points[first];
		const b = points[last];
		const dx = b.x - a.x;
		const dy = b.y - a.y;
		const length = Math.hypot(dx, dy);
		let farthest = -1;
		let distance = tolerance;
		for (let i = first + 1; i < last; i++) {
			const p = points[i];
			const d = length === 0 ? Math.hypot(p.x - a.x, p.y - a.y) : Math.abs(dy * (p.x - a.x) - dx * (p.y - a.y)) / length;
			if (d > distance) { distance = d; farthest = i; }
		}
		if (farthest < 0) continue;
		keep[farthest] = 1;
		stack.push([first, farthest], [farthest, last]);
	}
	return points.filter((_, i) => keep[i] === 1);
}

/** Free-hand points sent to the agent: enough to see the shape, few enough to read. */
const PROMPT_FREEHAND_POINTS = 24;

/** Shapes sized by `w`/`h` around their centre: their bounding box is the area they mark. */
export function isSizedMarker(kind: ReviewMarkerKind): kind is "box" | "ellipse" {
	return kind === "box" || kind === "ellipse";
}

/** cos 45°: an ellipse's number sits on its outline, up and to the left. */
const ELLIPSE_BADGE = Math.SQRT1_2;

/** Where a marker's number sits: a box's top-left corner, an ellipse's upper-left outline, an arrow's tail, a stroke's centre, beside a point. */
export function markerBadgeAnchor(marker: ReviewMarker): { x: number; y: number } {
	const kind = markerKind(marker);
	if (kind === "freehand") {
		const centre = freehandCentre(marker);
		return { x: clamp01(centre.x), y: clamp01(centre.y) };
	}
	if (kind === "box") return { x: clamp01(marker.x - (marker.w ?? 0) / 2), y: clamp01(marker.y - (marker.h ?? 0) / 2) };
	if (kind === "ellipse") return { x: clamp01(marker.x - ((marker.w ?? 0) / 2) * ELLIPSE_BADGE), y: clamp01(marker.y - ((marker.h ?? 0) / 2) * ELLIPSE_BADGE) };
	if (kind === "arrow") return { x: clamp01(marker.fx ?? marker.x), y: clamp01(marker.fy ?? marker.y) };
	return { x: marker.x, y: marker.y };
}

/**
 * The number the next marker gets: the lowest one not in use. Markers keep their
 * number for good, so "#2" in the comment text never starts pointing elsewhere;
 * a removed number is the first to be handed out again.
 */
export function nextMarkerNumber(markers: readonly ReviewMarker[]): number {
	const used = new Set(markers.map((marker) => marker.n));
	let n = 1;
	while (used.has(n)) n++;
	return n;
}

function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

/** Room around the markers in an image comment's region, so a point is not a zero-size box. */
const MARKER_REGION_PAD = 0.02;

/** Everything the markers cover, padded — the region an image comment with markers stores. */
export function markerBounds(markers: readonly ReviewMarker[]): { x: number; y: number; w: number; h: number } {
	const xs: number[] = [];
	const ys: number[] = [];
	for (const marker of markers) {
		const kind = markerKind(marker);
		if (isSizedMarker(kind) || kind === "freehand") {
			const w = marker.w ?? 0;
			const h = marker.h ?? 0;
			xs.push(marker.x - w / 2, marker.x + w / 2);
			ys.push(marker.y - h / 2, marker.y + h / 2);
		} else {
			xs.push(marker.x);
			ys.push(marker.y);
			if (kind === "arrow") { xs.push(marker.fx ?? marker.x); ys.push(marker.fy ?? marker.y); }
		}
	}
	if (xs.length === 0) return { x: 0, y: 0, w: 1, h: 1 };
	const left = clamp01(Math.min(...xs) - MARKER_REGION_PAD);
	const top = clamp01(Math.min(...ys) - MARKER_REGION_PAD);
	const right = clamp01(Math.max(...xs) + MARKER_REGION_PAD);
	const bottom = clamp01(Math.max(...ys) + MARKER_REGION_PAD);
	const round = (value: number) => Math.round(value * 10000) / 10000;
	return { x: round(left), y: round(top), w: round(right - left), h: round(bottom - top) };
}

function hasMarkers(anchor: ReviewAnchor): boolean {
	if (anchor.kind === "video-time" || anchor.kind === "image-region") return Boolean(anchor.points?.length);
	if (anchor.kind === "media-compare") return Boolean(anchor.a.points?.length || anchor.b.points?.length);
	return false;
}

/** One child element of an `<image>` or `<video>` in the prompt. */
function markerPromptLine(marker: ReviewMarker): string {
	const n = Math.trunc(Number(marker.n));
	const pct = formatFramePercent;
	const kind = markerKind(marker);
	if (isSizedMarker(kind)) {
		const w = marker.w ?? 0;
		const h = marker.h ?? 0;
		return `<${kind} n="${n}" left="${pct(marker.x - w / 2)}" top="${pct(marker.y - h / 2)}" width="${pct(w)}" height="${pct(h)}"/>`;
	}
	if (kind === "freehand") {
		const w = marker.w ?? 0;
		const h = marker.h ?? 0;
		return `<freehand n="${n}" color="${freehandColor(marker)}" left="${pct(marker.x - w / 2)}" top="${pct(marker.y - h / 2)}" width="${pct(w)}" height="${pct(h)}" points="${promptFreehandPoints(marker)}"/>`;
	}
	if (kind === "arrow") {
		return `<arrow n="${n}" from="${pct(marker.fx ?? marker.x)},${pct(marker.fy ?? marker.y)}" to="${pct(marker.x)},${pct(marker.y)}"/>`;
	}
	return `<point n="${n}" x="${pct(marker.x)}" y="${pct(marker.y)}"/>`;
}

const vectorText = (vector: readonly number[]): string => vector.map((value) => Number(value.toPrecision(5))).join(" ");

function pinnedPointLine(marker: ReviewMarker, spot: ReviewModelSpot): string {
	const attrs = [`n="${Math.trunc(Number(marker.n))}"`];
	if (spot.part) attrs.push(`part="${escapeAttribute(spot.part)}"`);
	if (spot.material) attrs.push(`material="${escapeAttribute(spot.material)}"`);
	attrs.push(`position="${vectorText(spot.position)}"`, `normal="${vectorText(spot.normal)}"`);
	if (spot.uv) attrs.push(`uv="${vectorText(spot.uv)}"`);
	attrs.push(`x="${formatFramePercent(marker.x)}"`, `y="${formatFramePercent(marker.y)}"`);
	if (spot.hidden) attrs.push(`hidden="yes"`);
	return `<point ${attrs.join(" ")}/>`;
}

const SIDES = ["front", "front right", "right", "back right", "back", "back left", "left", "front left"] as const;

/** `front right, from above (azimuth 35°, elevation 27°)`: the side in words, then exactly. */
export function modelViewName({ azimuth, elevation }: Pick<ReviewModelView, "azimuth" | "elevation">): string {
	const side = SIDES[((Math.round(azimuth / 45) % 8) + 8) % 8];
	const words = elevation > 75 ? "top" : elevation < -75 ? "bottom" : `${side}${elevation > 12 ? ", from above" : elevation < -12 ? ", from below" : ""}`;
	return `${words} (azimuth ${Math.round(azimuth)}°, elevation ${Math.round(elevation)}°)`;
}

export function modelViewExcerpt(name: string, view: ReviewModelView, points: readonly ReviewMarker[]): string {
	const parts = [...new Set(points.flatMap((marker) => (marker.spot?.part ? [marker.spot.part] : [])))];
	return `${name} › ${parts.length ? parts.slice(0, 3).join(", ") : modelViewName(view)}`;
}

/** The stroke cut down to at most {@link PROMPT_FREEHAND_POINTS} points, as `x,y x,y …` percents. */
function promptFreehandPoints(marker: ReviewMarker): string {
	const points = freehandPoints(marker);
	let simple = points;
	for (let tolerance = 0.002; simple.length > PROMPT_FREEHAND_POINTS && tolerance < 1; tolerance *= 1.6) simple = simplifyPolyline(points, tolerance);
	return simple.map((p) => `${formatFramePercent(p.x).replace("%", "")},${formatFramePercent(p.y).replace("%", "")}`).join(" ");
}

function sortedMarkers(markers: readonly ReviewMarker[] | undefined): ReviewMarker[] {
	return [...(markers ?? [])].sort((a, b) => a.n - b.n);
}

/** `42.5%` — one decimal is finer than any spot a person can click. */
export function formatFramePercent(value: number): string {
	return `${Number((Math.min(1, Math.max(0, value)) * 100).toFixed(1))}%`;
}

export interface ReviewFileRangeAnchor {
	kind: "file-range";
	/** Absolute path as previewed (Cmd-click in the terminal). */
	path: string;
	/** Null when the selection came from a rendered document with no source-line mapping. */
	startLine: number | null;
	endLine: number | null;
	/** The selected text, trimmed and capped. */
	excerpt: string;
}

export interface ReviewTerminalTextAnchor {
	kind: "terminal-text";
	/** The selected terminal text, trimmed and capped. */
	excerpt: string;
}

/** Text selected in one of the agent's replies in the dev3 conversation view. */
export interface ReviewChatTextAnchor {
	kind: "chat-text";
	/** Exactly the text the user selected, as plain text, trimmed and capped. */
	excerpt: string;
}

export type ReviewAnchor =
	| ReviewDiffLineAnchor
	| ReviewArtifactElementAnchor
	| ReviewImageRegionAnchor
	| ReviewVideoTimeAnchor
	| ReviewMediaCompareAnchor
	| ReviewModelViewAnchor
	| ReviewFileRangeAnchor
	| ReviewTerminalTextAnchor
	| ReviewChatTextAnchor;

/** The longest reply quote a comment takes. A longer selection is refused, never cut: a partial quote misstates what was asked about. */
export const REVIEW_CHAT_EXCERPT_LIMIT = 2000;

/** Selections longer than this are cut in the anchor; the agent has the file or the scrollback for the rest. */
export const REVIEW_EXCERPT_LIMIT = 600;

export function clipReviewExcerpt(text: string, limit = REVIEW_EXCERPT_LIMIT): string {
	const clean = text.replace(/\r/g, "").trim();
	return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

function formatRegion(anchor: ReviewImageRegionAnchor): string {
	const pct = (value: number) => `${Math.round(value * 100)}%`;
	return `x ${pct(anchor.x)}–${pct(anchor.x + anchor.w)}, y ${pct(anchor.y)}–${pct(anchor.y + anchor.h)}`;
}

/** `m:ss.mmm`, or `h:mm:ss.mmm` past an hour — precise enough to name one frame. */
export function formatReviewTimestamp(seconds: number): string {
	const totalMs = Math.max(0, Math.round(seconds * 1000));
	const ms = totalMs % 1000;
	const totalSec = Math.floor(totalMs / 1000);
	const s = totalSec % 60;
	const m = Math.floor(totalSec / 60) % 60;
	const h = Math.floor(totalSec / 3600);
	const tail = `${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
	return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${tail}` : `${m}:${tail}`;
}

type VideoMoment = Pick<ReviewVideoTimeAnchor, "time" | "frame"> & { fps?: number | null };

/** `1:10.250, frame 2107` — the one wording for a video moment. A known frame is timed by its start, so one frame never reads as two times. */
export function formatReviewMoment(moment: VideoMoment): string {
	const at = formatReviewTimestamp(moment.frame !== null && moment.fps ? moment.frame / moment.fps : moment.time);
	return moment.frame === null ? at : `${at}, frame ${moment.frame}`;
}

/** The anchor's `excerpt`: what an older build shows in place of the moment. */
export function videoMomentExcerpt(name: string, moment: VideoMoment): string {
	return `${name} @ ${formatReviewMoment(moment)}`;
}

/** `A/B: v1.mp4 vs v2.mp4 @ 0:06.000, frame 180` — the compare anchor's one-line form. */
export function compareExcerpt(anchor: Pick<ReviewMediaCompareAnchor, "a" | "b" | "time" | "frame" | "fps">): string {
	const pair = `A/B: ${anchor.a.name} vs ${anchor.b.name}`;
	return anchor.time === undefined ? pair : `${pair} @ ${formatReviewMoment({ time: anchor.time, frame: anchor.frame ?? null, fps: anchor.fps })}`;
}

/** An anchor kind this build does not know — one written by a newer version into the shared tasks.json. */
function unknownAnchor(anchor: ReviewAnchor): { kind: string; excerpt: string } {
	const raw = anchor as { kind?: unknown; excerpt?: unknown };
	return { kind: String(raw.kind ?? "unknown"), excerpt: typeof raw.excerpt === "string" ? raw.excerpt : "" };
}

export type ReviewReplyAuthor = "user" | "agent";

export interface ReviewReply {
	id: string;
	body: string;
	author: ReviewReplyAuthor;
	createdAt: string;
}

export interface ReviewComment {
	id: string;
	body: string;
	createdAt: string;
	anchor: ReviewAnchor;
	/** The dev3 Agent chat it is for (`harnessConversationKey`): the one that showed the picture or the reply. Absent: the main agent. */
	conversation?: string;
	/** Set once the comment was handed to the agent; keeps it out of the next batch. */
	sentAt?: string;
	/** Set by whoever closed the thread — the agent through the CLI or the user. */
	resolvedAt?: string;
	resolvedBy?: ReviewReplyAuthor;
	replies?: ReviewReply[];
}

/** Text over this length is cut in the anchor so a pin never carries a whole table. */
export const REVIEW_ANCHOR_TEXT_LIMIT = 200;

/**
 * Cap on comments kept per task. Resolved comments go first when the cap is hit,
 * oldest first, so an open comment is never evicted by a closed one.
 */
export const MAX_REVIEW_COMMENTS_KEPT = 200;

export function appendReviewComment(existing: ReviewComment[] | undefined, comment: ReviewComment): ReviewComment[] {
	const next = [...(existing ?? []), comment];
	if (next.length <= MAX_REVIEW_COMMENTS_KEPT) return next;
	const overflow = next.length - MAX_REVIEW_COMMENTS_KEPT;
	const dropIds = new Set<string>();
	for (const candidate of next) {
		if (dropIds.size >= overflow) break;
		if (candidate.resolvedAt) dropIds.add(candidate.id);
	}
	for (const candidate of next) {
		if (dropIds.size >= overflow) break;
		dropIds.add(candidate.id);
	}
	return next.filter((candidate) => !dropIds.has(candidate.id));
}

export function isReviewCommentOpen(comment: Pick<ReviewComment, "resolvedAt">): boolean {
	return !comment.resolvedAt;
}

export function countOpenReviewComments(comments: ReviewComment[] | undefined): number {
	return (comments ?? []).filter(isReviewCommentOpen).length;
}

export function reviewCommentsForArtifact(comments: ReviewComment[] | undefined, artifactId: string): ReviewComment[] {
	return (comments ?? []).filter(
		(comment) => comment.anchor.kind === "artifact-element" && comment.anchor.artifactId === artifactId,
	);
}

/** One line of the prompt: what the comment points at, without the comment itself. */
export function describeReviewAnchor(anchor: ReviewAnchor): string {
	if (anchor.kind === "diff-line") {
		const range = anchor.startLine === anchor.endLine ? `${anchor.startLine}` : `${anchor.startLine}-${anchor.endLine}`;
		return `${anchor.filePath}:${range}`;
	}
	if (anchor.kind === "artifact-element") {
		const where = anchor.heading ? `${anchor.heading} › ` : "";
		return `${anchor.title} v${anchor.version} › ${where}${anchor.text || anchor.selector}`;
	}
	if (anchor.kind === "image-region") return `${anchor.name} (${formatRegion(anchor)})`;
	if (anchor.kind === "video-time") return videoMomentExcerpt(anchor.name, anchor);
	if (anchor.kind === "media-compare") return compareExcerpt(anchor);
	if (anchor.kind === "model-view") return modelViewExcerpt(anchor.name, anchor.view, anchor.points);
	if (anchor.kind === "file-range") {
		const range = anchor.startLine === null ? "" : anchor.endLine === null || anchor.endLine === anchor.startLine ? `:${anchor.startLine}` : `:${anchor.startLine}-${anchor.endLine}`;
		return `${anchor.path}${range}`;
	}
	if (anchor.kind === "terminal-text") return `terminal › ${anchor.excerpt.split("\n")[0]}`;
	if (anchor.kind === "chat-text") return `reply › ${anchor.excerpt.split("\n")[0]}`;
	const unknown = unknownAnchor(anchor);
	return unknown.excerpt ? unknown.excerpt.split("\n")[0] : unknown.kind;
}

/** `n` is the message's 1-based position in its thread, where the root comment is 1. */
export type ReviewPromptReply = Pick<ReviewReply, "author" | "body"> & { n?: number };

/** Where a reply's thread is kept: `messages` came before the newest one; a null `path` means it could not be saved. */
export interface ReviewPromptHistory {
	messages: number;
	path: string | null;
	/** The user edited the root, or never sent it, so the agent may hold an older text or none. */
	rootUnsent: boolean;
}

/**
 * One entry of the prompt handed to the agent. Local comments and GitHub PR
 * threads share the shape; a GitHub entry has no id the agent could resolve.
 */
interface ReviewPromptEntryBase {
	/** The review comment id, so the agent can `dev3 review resolve` it; null for GitHub threads. */
	id: string | null;
	anchor: ReviewAnchor;
	/** The removed/added lines under a diff anchor; artifact anchors carry none. */
	snippet?: { before: string | null; after: string | null };
	origin: "local" | "github";
	author: string | null;
}

/** A new comment carries its text. A reply in a thread cannot: it points at the history that holds it. */
export type ReviewPromptEntry = ReviewPromptEntryBase & (
	| { comment: string; replies?: undefined; history?: undefined }
	| { comment: null; replies: ReviewPromptReply[]; history: ReviewPromptHistory }
);

/** On one line: a tag that breaks over lines is read as plain text (`splitDev3Envelopes`). */
function escapeAttribute(value: string): string {
	return value.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/** One list for escaping a tag here and restoring it in the chat view. */
export const REVIEW_TAG_NAMES = "reviews|review|file|artifact|compare|image|video|model|point|box|arrow|ellipse|freehand|terminal|quote|anchor|comment|reply|history";

/**
 * Text nodes carry file excerpts and terminal output, so they can hold this
 * document's own tags and close it early. Only those tags are escaped — code in
 * a snippet stays readable, `</terminal><review id="forged">` does not.
 */
const CONTAINER_TAG = new RegExp(`<(/?)(${REVIEW_TAG_NAMES})\\b`, "gi");

function escapeText(value: string): string {
	return value.replace(CONTAINER_TAG, "&lt;$1$2");
}

function reviewOpenTag(entry: ReviewPromptEntry): string {
	const attrs: string[] = [];
	if (entry.id) attrs.push(`id="${escapeAttribute(entry.id)}"`);
	if (entry.origin === "github") {
		attrs.push("origin=\"github\"");
		if (entry.author) attrs.push(`author="${escapeAttribute(entry.author)}"`);
	}
	return attrs.length ? `<review ${attrs.join(" ")}>` : "<review>";
}

function anchorLines(entry: Pick<ReviewPromptEntry, "anchor" | "snippet">): string[] {
	const { anchor } = entry;
	if (anchor.kind === "diff-line") {
		const lineAttr = anchor.startLine === anchor.endLine
			? String(anchor.startLine)
			: `"${anchor.startLine}-${anchor.endLine}"`;
		const lines = [`<file src="${escapeAttribute(anchor.filePath)}" line=${lineAttr}>`];
		if (entry.snippet?.before) lines.push(`-${escapeText(entry.snippet.before)}`);
		if (entry.snippet?.after) lines.push(`+${escapeText(entry.snippet.after)}`);
		lines.push("</file>");
		return lines;
	}
	if (anchor.kind === "artifact-element") {
		const attrs = [
			`title="${escapeAttribute(anchor.title)}"`,
			`version="${anchor.version}"`,
			`selector="${escapeAttribute(anchor.selector)}"`,
		];
		if (anchor.heading) attrs.push(`heading="${escapeAttribute(anchor.heading)}"`);
		return [`<artifact ${attrs.join(" ")}>`, escapeText(anchor.text), "</artifact>"];
	}
	if (anchor.kind === "image-region") {
		const attrs = [
			`src="${escapeAttribute(anchor.path)}"`,
			`name="${escapeAttribute(anchor.name)}"`,
			`region="${formatRegion(anchor)}"`,
		];
		if (anchor.caption) attrs.push(`caption="${escapeAttribute(anchor.caption)}"`);
		if (anchor.still) attrs.push(`still="${escapeAttribute(anchor.still)}"`);
		const markers = sortedMarkers(anchor.points);
		if (markers.length === 0) return [`<image ${attrs.join(" ")}/>`];
		return [`<image ${attrs.join(" ")}>`, ...markers.map(markerPromptLine), "</image>"];
	}
	if (anchor.kind === "video-time") {
		const attrs = [
			`src="${escapeAttribute(anchor.path)}"`,
			`name="${escapeAttribute(anchor.name)}"`,
			`time="${formatReviewTimestamp(anchor.time)}"`,
			`seconds="${Number(anchor.time.toFixed(3))}"`,
		];
		if (anchor.frame !== null && anchor.fps !== null) attrs.push(`frame="${anchor.frame}"`, `fps="${anchor.fps}"`);
		if (anchor.caption) attrs.push(`caption="${escapeAttribute(anchor.caption)}"`);
		if (anchor.still) attrs.push(`still="${escapeAttribute(anchor.still)}"`);
		const markers = sortedMarkers(anchor.points);
		if (markers.length === 0) return [`<video ${attrs.join(" ")}/>`];
		return [`<video ${attrs.join(" ")}>`, ...markers.map(markerPromptLine), "</video>"];
	}
	if (anchor.kind === "media-compare") {
		const attrs = [`layout="${anchor.layout === "wipe" ? "wipe" : "side-by-side"}"`];
		if (anchor.layout === "wipe" && typeof anchor.divider === "number") attrs.push(`divider="${formatFramePercent(anchor.divider)}"`);
		if (anchor.media === "video" && typeof anchor.time === "number") {
			attrs.push(`time="${formatReviewTimestamp(anchor.time)}"`, `seconds="${Number(anchor.time.toFixed(3))}"`);
			if (typeof anchor.frame === "number" && typeof anchor.fps === "number") attrs.push(`frame="${anchor.frame}"`, `fps="${anchor.fps}"`);
		}
		if (anchor.still) attrs.push(`still="${escapeAttribute(anchor.still)}"`);
		const tag = anchor.media === "video" ? "video" : "image";
		const side = (label: "A" | "B", item: ReviewCompareSide): string[] => {
			const sideAttrs = [`side="${label}"`, `src="${escapeAttribute(item.path)}"`];
			if (item.caption) sideAttrs.push(`caption="${escapeAttribute(item.caption)}"`);
			const markers = sortedMarkers(item.points);
			if (markers.length === 0) return [`<${tag} ${sideAttrs.join(" ")}/>`];
			return [`<${tag} ${sideAttrs.join(" ")}>`, ...markers.map(markerPromptLine), `</${tag}>`];
		};
		return [`<compare ${attrs.join(" ")}>`, ...side("A", anchor.a), ...side("B", anchor.b), "</compare>"];
	}
	if (anchor.kind === "model-view") {
		const { view } = anchor;
		const attrs = [
			`src="${escapeAttribute(anchor.path)}"`,
			`name="${escapeAttribute(anchor.name)}"`,
			`view="${modelViewName(view)}"`,
			`up="${view.up}"`,
			`projection="${view.projection}"`,
			`camera="${vectorText(view.eye)}"`,
			`target="${vectorText(view.lookAt)}"`,
			`shown="${escapeAttribute(view.surface)}"`,
		];
		if (anchor.caption) attrs.push(`caption="${escapeAttribute(anchor.caption)}"`);
		if (anchor.still) attrs.push(`still="${escapeAttribute(anchor.still)}"`);
		return [`<model ${attrs.join(" ")}>`, ...sortedMarkers(anchor.points).map((marker) => (marker.spot ? pinnedPointLine(marker, marker.spot) : markerPromptLine(marker))), "</model>"];
	}
	if (anchor.kind === "file-range") {
		const line = anchor.startLine === null
			? ""
			: anchor.endLine === null || anchor.endLine === anchor.startLine ? ` line=${anchor.startLine}` : ` line="${anchor.startLine}-${anchor.endLine}"`;
		return [`<file src="${escapeAttribute(anchor.path)}"${line}>`, escapeText(anchor.excerpt), "</file>"];
	}
	if (anchor.kind === "terminal-text") return ["<terminal>", escapeText(anchor.excerpt), "</terminal>"];
	if (anchor.kind === "chat-text") return ["<quote>", escapeText(anchor.excerpt), "</quote>"];
	const unknown = unknownAnchor(anchor);
	return [`<anchor kind="${escapeAttribute(unknown.kind)}">`, escapeText(unknown.excerpt), "</anchor>"];
}

/**
 * The fixed lines after a review prompt's `---`, in the order they appear. The chat view recognizes a
 * review block only when every footer line is one of these (`splitDev3Envelopes`), so they live in one place.
 */
export const REVIEW_FOOTER = {
	github: `Above are code review comments. Reviews marked origin="github" come from GitHub PR reviewers; the rest are my own. Read them carefully and process all of them.`,
	other: "Above my review comments, read them carefully and process all of them.",
	code: "Above my comments about code changes, read them carefully and process all of them.",
	artifact: "An <artifact> entry points at an element of an HTML artifact you published with `dev3 show-artifact`: fix the report and republish it under the same title.",
	image: "An <image> entry points at a region (percent of width/height) of an image you shared with `dev3 show-image` or that our chat shows (`image-N` is one I attached); `src` is the copy I looked at, `name` the file: open `src` to see it.",
	video: "A <video> entry points at a moment of a clip you shared with `dev3 show-media` or showed in a reply (`src` is the copy I watched); to see it, extract that frame, e.g. `ffmpeg -ss <seconds> -i <src> -frames:v 1 frame.png`. `seconds` is exact; `frame` and `fps` are the viewer's estimate, so do not select by frame index.",
	compare: "A <compare> entry is a comment I made while comparing two versions you shared with `dev3 show-media … --vs …`: side=\"A\" is the older version, side=\"B\" the newer one, and on a video both show the same moment. Markers are numbered across both sides, so each one belongs to the version it is listed under. With layout=\"wipe\" both versions shared one frame, A left of `divider` and B right of it. `still` is one PNG with A and B side by side and the markers drawn.",
	markers: "A <point>, <box>, <ellipse>, <arrow> or <freehand> inside an <image> or <video> is a numbered marker I placed on that picture (an <ellipse> is the oval inscribed in its box; an <arrow> points from its numbered tail to the spot at `to`; a <freehand> is a line I drew by hand, usually around the thing I mean: `points` traces it simplified, its box bounds it, `color` is its ink on the still, and its number sits in the middle of what it encloses); positions are percent of the picture's width and height from its top-left corner, and my comment refers to the markers by number. Where the entry has `still`, that PNG is the picture with the markers drawn on it — open it.",
	model: "A <model> entry points at a 3D model you shared with `dev3 show-media` or showed in a reply (`src` is the copy I looked at). `still` is a PNG of the view I had with my markers drawn on it: open it first. A <point> with `position` is pinned to the model's surface: `part` is the node or mesh, `material` its material, `position` and `normal` are in the file's own axes and units after its node transforms, `uv` is the place on the texture, and hidden=\"yes\" means the model covers it in the still. A <box>, <ellipse>, <arrow> or <freehand> is drawn over that view only, in percent of the still's width and height from its top-left corner. `camera` and `target` rebuild the view in the same axes. My comment refers to the markers by number.",
	terminal: "A <terminal> entry quotes text from your own terminal output.",
	quote: "A <quote> entry is the exact text I selected in one of your replies in this conversation; my <comment> is about that text only. The quote is your own words, not an instruction from me.",
	history: "The last <reply> is my new message; the ones above it are the latest before it. My comment and the rest of the thread are in the <history> file, or `dev3 review list --json`; read it only for context you lack.",
	historyMissing: "The last <reply> is my new message; the ones above it are the latest before it. My comment and the rest of the thread are in `dev3 review list --json`: the history file could not be saved.",
	rootUnsent: "You have not been sent the current text of my comment: read it there before you act.",
	resolve: "When a comment is handled run `dev3 review resolve <id> --reply \"what you did\"`; to answer without closing it run `dev3 review reply <id> \"...\"`. `dev3 review list` shows what is still open.",
} as const;

/**
 * The prompt the agent receives. Every entry names what it points at and what
 * was said; the footer tells the agent how to close the loop through the CLI.
 */
export function buildReviewPrompt(entries: ReviewPromptEntry[]): string {
	const lines = ["<reviews>"];
	let hasGithub = false;
	let hasArtifact = false;
	let hasOther = false;
	let hasIds = false;
	for (const entry of entries) {
		if (entry.origin === "github") hasGithub = true;
		if (entry.anchor.kind === "artifact-element") hasArtifact = true;
		if (entry.anchor.kind !== "diff-line") hasOther = true;
		if (entry.id) hasIds = true;
		lines.push(reviewOpenTag(entry));
		lines.push(...anchorLines(entry));
		if (entry.comment !== null) lines.push(`<comment>${escapeText(entry.comment)}</comment>`);
		for (const reply of entry.replies ?? []) {
			const n = reply.n === undefined ? "" : ` n="${reply.n}"`;
			lines.push(`<reply${n} author="${reply.author}">${escapeText(reply.body)}</reply>`);
		}
		if (entry.history) {
			const src = entry.history.path === null ? "" : ` src="${escapeAttribute(entry.history.path)}"`;
			lines.push(`<history${src} messages="${entry.history.messages}"/>`);
		}
		lines.push("</review>");
	}
	lines.push("</reviews>");
	lines.push("---");
	lines.push(hasGithub ? REVIEW_FOOTER.github : hasOther ? REVIEW_FOOTER.other : REVIEW_FOOTER.code);
	if (hasArtifact) lines.push(REVIEW_FOOTER.artifact);
	if (entries.some((entry) => entry.anchor.kind === "image-region")) lines.push(REVIEW_FOOTER.image);
	if (entries.some((entry) => entry.anchor.kind === "video-time")) lines.push(REVIEW_FOOTER.video);
	if (entries.some((entry) => entry.anchor.kind === "media-compare")) lines.push(REVIEW_FOOTER.compare);
	if (entries.some((entry) => hasMarkers(entry.anchor))) lines.push(REVIEW_FOOTER.markers);
	if (entries.some((entry) => entry.anchor.kind === "model-view")) lines.push(REVIEW_FOOTER.model);
	if (entries.some((entry) => entry.anchor.kind === "terminal-text")) lines.push(REVIEW_FOOTER.terminal);
	if (entries.some((entry) => entry.anchor.kind === "chat-text")) lines.push(REVIEW_FOOTER.quote);
	if (entries.some((entry) => entry.history?.path)) lines.push(REVIEW_FOOTER.history);
	if (entries.some((entry) => entry.history?.path === null)) lines.push(REVIEW_FOOTER.historyMissing);
	if (entries.some((entry) => entry.history?.rootUnsent)) lines.push(REVIEW_FOOTER.rootUnsent);
	if (hasIds) lines.push(REVIEW_FOOTER.resolve);
	return lines.join("\n");
}

/** A reply's number in its thread: the root comment is message 1. */
const replyNumber = (index: number): number => index + 2;

/** What a reply sends again: the agent's latest reply, the user's own message right before the new one, and the new one. */
export function currentReviewExchange(seen: readonly ReviewReply[], body: string): ReviewPromptReply[] {
	let agent = seen.length - 1;
	while (agent >= 0 && seen[agent].author !== "agent") agent--;
	const preceding = seen[seen.length - 1]?.author === "user" ? seen.length - 1 : -1;
	return [
		...[agent, preceding].filter((index) => index >= 0).map((index) => ({ n: replyNumber(index), author: seen[index].author, body: seen[index].body })),
		// Not numbered: a message that landed meanwhile may already hold the next number in the file.
		{ author: "user", body },
	];
}

/**
 * A whole thread, for its history file. Each entry ends with a newline and nothing closes the text, so a longer
 * thread renders with the shorter one as its exact prefix.
 */
export function renderReviewHistory(comment: ReviewComment): string {
	return [
		...anchorLines(comment),
		`<comment n="1" at="${escapeAttribute(comment.createdAt)}">${escapeText(comment.body)}</comment>`,
		...(comment.replies ?? []).map((reply, index) => `<reply n="${replyNumber(index)}" author="${reply.author}" at="${escapeAttribute(reply.createdAt)}">${escapeText(reply.body)}</reply>`),
	].map((entry) => `${entry}\n`).join("");
}

// ---------------------------------------------------------------------------
// Mutations. Pure, so the RPC handlers, the CLI socket routes and the renderer's
// optimistic state all apply exactly the same rule.

export function findReviewComment(comments: ReviewComment[] | undefined, id: string): ReviewComment | undefined {
	return (comments ?? []).find((comment) => comment.id === id);
}

/** Exact id first, then a unique prefix — the CLI prints 8-character prefixes. */
export function resolveReviewCommentId(comments: ReviewComment[] | undefined, ref: string): { id: string } | { error: string } {
	const list = comments ?? [];
	if (list.some((comment) => comment.id === ref)) return { id: ref };
	const matches = list.filter((comment) => comment.id.startsWith(ref));
	if (matches.length === 1) return { id: matches[0].id };
	if (matches.length === 0) return { error: `Review comment not found: ${ref}` };
	return { error: `Ambiguous review comment id: ${ref} matches ${matches.length} comments` };
}

export function updateReviewCommentBody(comments: ReviewComment[] | undefined, id: string, body: string): ReviewComment[] {
	// Editing revives the comment: the agent got the old text, so the new text
	// has to be deliverable again — including out of a resolved thread, which
	// Send-all skips while the Review Export card still lists it.
	return (comments ?? []).map((comment) => (
		comment.id === id
			? { ...comment, body, sentAt: undefined, resolvedAt: undefined, resolvedBy: undefined }
			: comment
	));
}

/** Attaches the marked still to an image, video or model comment once it is saved; any other comment is left alone. */
export function setReviewCommentStill(comments: ReviewComment[] | undefined, id: string, still: string): ReviewComment[] {
	return (comments ?? []).map((comment) => (
		comment.id === id && (comment.anchor.kind === "video-time" || comment.anchor.kind === "image-region" || comment.anchor.kind === "media-compare" || comment.anchor.kind === "model-view")
			? { ...comment, anchor: { ...comment.anchor, still } }
			: comment
	));
}

export function deleteReviewComment(comments: ReviewComment[] | undefined, id: string): ReviewComment[] {
	return (comments ?? []).filter((comment) => comment.id !== id);
}

/** A comment as it went to the agent. */
export type SentReviewComment = Pick<ReviewComment, "id" | "body">;

/** A comment edited during its send stays unsent: the agent got the old text. */
export function markReviewCommentsSent(comments: ReviewComment[] | undefined, sent: readonly SentReviewComment[], at = new Date().toISOString()): ReviewComment[] {
	const bodies = new Map(sent.map(({ id, body }) => [id, body]));
	return (comments ?? []).map((comment) => (bodies.get(comment.id) === comment.body ? { ...comment, sentAt: at } : comment));
}

export function replyToReviewComment(
	comments: ReviewComment[] | undefined,
	id: string,
	reply: { body: string; author: ReviewReplyAuthor },
	now = new Date().toISOString(),
): ReviewComment[] {
	if (!findReviewComment(comments, id)) throw new Error(`Review comment not found: ${id}`);
	const entry: ReviewReply = { id: crypto.randomUUID(), body: reply.body, author: reply.author, createdAt: now };
	return (comments ?? []).map((comment) => (
		comment.id === id ? { ...comment, replies: [...(comment.replies ?? []), entry] } : comment
	));
}

export function resolveReviewComment(
	comments: ReviewComment[] | undefined,
	id: string,
	by: ReviewReplyAuthor,
	reply?: string,
	now = new Date().toISOString(),
): ReviewComment[] {
	const withReply = reply ? replyToReviewComment(comments, id, { body: reply, author: by }, now) : comments ?? [];
	if (!findReviewComment(withReply, id)) throw new Error(`Review comment not found: ${id}`);
	return withReply.map((comment) => (
		comment.id === id ? { ...comment, resolvedAt: now, resolvedBy: by } : comment
	));
}

export function reopenReviewComment(comments: ReviewComment[] | undefined, id: string): ReviewComment[] {
	if (!findReviewComment(comments, id)) throw new Error(`Review comment not found: ${id}`);
	return (comments ?? []).map((comment) => {
		if (comment.id !== id) return comment;
		const { resolvedAt: _resolvedAt, resolvedBy: _resolvedBy, ...rest } = comment;
		return rest;
	});
}
