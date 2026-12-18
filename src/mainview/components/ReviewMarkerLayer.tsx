import { useEffect, useRef, useState } from "react";
import { markerBadgeAnchor, markerKind, type ReviewMarker, type ReviewMarkerKind } from "../../shared/review";
import { useT } from "../i18n";

const ICON = "'JetBrainsMono Nerd Font Mono'";

export interface StageBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** A marker before it has a number: what one gesture on the picture produced. */
export type MarkerShape = Omit<ReviewMarker, "n">;

/**
 * Where a contained video's picture sits inside its element box: the element
 * can be wider or taller than the picture (letterboxing), and the markers are
 * normalised to the picture, not to the element.
 */
export function containedPictureBox(box: StageBox, natural: { w: number; h: number } | null): StageBox {
	if (!natural || natural.w <= 0 || natural.h <= 0 || box.width <= 0 || box.height <= 0) return box;
	const scale = Math.min(box.width / natural.w, box.height / natural.h);
	const width = natural.w * scale;
	const height = natural.h * scale;
	return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
}

const round = (value: number) => Math.round(value * 10000) / 10000;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** A pointer position as 0..1 of the picture, rounded past what a click can mean; null outside it. */
export function normalisedSpot(picture: StageBox, clientX: number, clientY: number): { x: number; y: number } | null {
	if (picture.width <= 0 || picture.height <= 0) return null;
	const x = (clientX - picture.left) / picture.width;
	const y = (clientY - picture.top) / picture.height;
	if (x < 0 || x > 1 || y < 0 || y > 1) return null;
	return { x: round(x), y: round(y) };
}

/** Below this many pixels of travel a drag is a click, and a click makes a point. */
const DRAG_THRESHOLD_PX = 6;

/**
 * Where a drag that must stay square in pixels ends: the longer side wins, and it
 * stops at the picture's edge so the shape stays square there too.
 */
function squareEnd(start: { x: number; y: number }, end: { x: number; y: number }, picture: { width: number; height: number }): { x: number; y: number } {
	const dx = (end.x - start.x) * picture.width;
	const dy = (end.y - start.y) * picture.height;
	const roomX = (dx >= 0 ? 1 - start.x : start.x) * picture.width;
	const roomY = (dy >= 0 ? 1 - start.y : start.y) * picture.height;
	const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), roomX, roomY);
	return { x: start.x + (Math.sign(dx) || 1) * (side / picture.width), y: start.y + (Math.sign(dy) || 1) * (side / picture.height) };
}

/**
 * The marker a gesture from `start` to `end` (both 0..1 of the picture) makes
 * with `tool`. A box, ellipse or arrow that never really moved falls back to a
 * point, so a click is never lost. `square` (Shift held) turns a box into a
 * square and an ellipse into a circle, measured in the picture's pixels.
 */
export function markerFromGesture(tool: ReviewMarkerKind, start: { x: number; y: number }, end: { x: number; y: number }, picture: { width: number; height: number }, square = false): MarkerShape {
	const travel = Math.hypot((end.x - start.x) * picture.width, (end.y - start.y) * picture.height);
	if (tool === "point" || travel < DRAG_THRESHOLD_PX) return { x: start.x, y: start.y };
	if (tool === "arrow") return { kind: "arrow", x: round(end.x), y: round(end.y), fx: start.x, fy: start.y };
	const to = square ? squareEnd(start, end, picture) : end;
	if (Math.hypot((to.x - start.x) * picture.width, (to.y - start.y) * picture.height) < DRAG_THRESHOLD_PX) return { x: start.x, y: start.y };
	const w = Math.abs(to.x - start.x);
	const h = Math.abs(to.y - start.y);
	return { kind: tool, x: round((start.x + to.x) / 2), y: round((start.y + to.y) / 2), w: round(w), h: round(h) };
}

export const MARKER_TOOLS: { kind: ReviewMarkerKind; shortcut: string }[] = [
	{ kind: "point", shortcut: "media-marker-point" },
	{ kind: "box", shortcut: "media-marker-box" },
	{ kind: "ellipse", shortcut: "media-marker-ellipse" },
	{ kind: "arrow", shortcut: "media-marker-arrow" },
];

export function ToolGlyph({ kind }: { kind: ReviewMarkerKind }) {
	const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
	return (
		<svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 flex-shrink-0">
			{kind === "point" && <><circle cx="8" cy="8" r="1.6" {...common} /><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3" {...common} /></>}
			{kind === "box" && <rect x="2.5" y="3.5" width="11" height="9" rx="1" {...common} />}
			{kind === "ellipse" && <ellipse cx="8" cy="8" rx="6" ry="4.5" {...common} />}
			{kind === "arrow" && <path d="M3 13L12.5 3.5M7 3.5h5.5V9" {...common} />}
		</svg>
	);
}

type Tone = "draft" | "saved" | "quiet";

function Crosshair({ marker, tone }: { marker: ReviewMarker; tone: Tone }) {
	const line = tone === "quiet" ? "bg-fg-muted" : "bg-warning";
	return (
		<span aria-hidden="true" className="pointer-events-none absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2" style={{ left: `${marker.x * 100}%`, top: `${marker.y * 100}%` }}>
			<span className={`absolute left-0 top-1/2 h-0.5 w-2.5 -translate-y-1/2 ${line} shadow-[0_0_0_1px_rgb(0_0_0/0.6)]`} />
			<span className={`absolute right-0 top-1/2 h-0.5 w-2.5 -translate-y-1/2 ${line} shadow-[0_0_0_1px_rgb(0_0_0/0.6)]`} />
			<span className={`absolute left-1/2 top-0 h-2.5 w-0.5 -translate-x-1/2 ${line} shadow-[0_0_0_1px_rgb(0_0_0/0.6)]`} />
			<span className={`absolute bottom-0 left-1/2 h-2.5 w-0.5 -translate-x-1/2 ${line} shadow-[0_0_0_1px_rgb(0_0_0/0.6)]`} />
		</span>
	);
}

/** Boxes, ellipses and arrows, in the picture's own pixels so arrowheads are never stretched. */
function MarkerShapes({ markers, box, dashed }: { markers: { marker: MarkerShape; tone: Tone; key: string }[]; box: StageBox; dashed?: boolean }) {
	const shapes = markers.filter(({ marker }) => markerKind(marker) !== "point");
	if (shapes.length === 0) return null;
	return (
		<svg aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-visible" width={box.width} height={box.height}>
			{shapes.map(({ marker, tone, key }) => {
				const ink = tone === "quiet" ? "stroke-fg-muted" : "stroke-warning";
				const dash = dashed ? "5 4" : undefined;
				if (markerKind(marker) === "ellipse") {
					const cx = marker.x * box.width;
					const cy = marker.y * box.height;
					const rx = ((marker.w ?? 0) * box.width) / 2;
					const ry = ((marker.h ?? 0) * box.height) / 2;
					return (
						<g key={key} data-marker-shape="ellipse">
							<ellipse cx={cx} cy={cy} rx={rx} ry={ry} className="fill-none stroke-black/60" strokeWidth={4} />
							<ellipse cx={cx} cy={cy} rx={rx} ry={ry} className={`fill-none ${ink}`} strokeWidth={2} strokeDasharray={dash} />
						</g>
					);
				}
				if (markerKind(marker) === "box") {
					const w = (marker.w ?? 0) * box.width;
					const h = (marker.h ?? 0) * box.height;
					const x = marker.x * box.width - w / 2;
					const y = marker.y * box.height - h / 2;
					return (
						<g key={key} data-marker-shape="box">
							<rect x={x} y={y} width={w} height={h} rx={2} className="fill-none stroke-black/60" strokeWidth={4} />
							<rect x={x} y={y} width={w} height={h} rx={2} className={`fill-none ${ink}`} strokeWidth={2} strokeDasharray={dash} />
						</g>
					);
				}
				const tipX = marker.x * box.width;
				const tipY = marker.y * box.height;
				const tailX = (marker.fx ?? marker.x) * box.width;
				const tailY = (marker.fy ?? marker.y) * box.height;
				const angle = Math.atan2(tipY - tailY, tipX - tailX);
				const head = 11;
				const path = `M${tailX} ${tailY}L${tipX} ${tipY}M${tipX - head * Math.cos(angle - 0.45)} ${tipY - head * Math.sin(angle - 0.45)}L${tipX} ${tipY}L${tipX - head * Math.cos(angle + 0.45)} ${tipY - head * Math.sin(angle + 0.45)}`;
				return (
					<g key={key} data-marker-shape="arrow">
						<path d={path} className="fill-none stroke-black/60" strokeWidth={4.5} strokeLinecap="round" strokeLinejoin="round" />
						<path d={path} className={`fill-none ${ink}`} strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dash} />
					</g>
				);
			})}
		</svg>
	);
}

/** Where a marker's number is drawn: beside a point's crosshair, centred on a box corner, an ellipse's outline or an arrow tail. */
function badgeStyle(marker: ReviewMarker): React.CSSProperties {
	const at = markerBadgeAnchor(marker);
	if (markerKind(marker) === "point") return { left: `calc(${at.x * 100}% + 10px)`, top: `calc(${at.y * 100}% - 26px)` };
	return { left: `${at.x * 100}%`, top: `${at.y * 100}%`, transform: "translate(-50%, -50%)" };
}

const BADGE = "flex h-5 min-w-5 items-center justify-center rounded-full bg-black/75 px-1 font-mono text-micro font-semibold leading-none text-white tabular-nums";

export interface SavedMarks {
	commentId: string;
	points: ReviewMarker[];
	active: boolean;
	/** Accessible name of the comment, for its numbers when they open it. */
	label?: string;
}

interface ReviewMarkerLayerProps {
	/** The drawn picture, relative to the stage. */
	box: StageBox;
	/** Markers of the comment being written; editable. */
	draft: ReviewMarker[];
	/** Markers of stored comments shown on this picture; drawn, not editable. */
	saved: SavedMarks[];
	/** Given, a stored comment's numbers become buttons that open that comment. */
	onActivate?: (commentId: string) => void;
	/** Marking is on: a gesture on the picture adds a marker of `tool`. */
	placing: boolean;
	tool: ReviewMarkerKind;
	selected: number | null;
	onSelect: (n: number | null) => void;
	onAdd: (marker: MarkerShape) => void;
	onRemove: (n: number) => void;
}

/**
 * Numbered markers — points, boxes, ellipses, arrows — over an image or a paused video
 * frame. They are stored as 0..1 of the picture, so they land on the same pixel
 * at any size, in fullscreen and with letterboxing. A point is placed on press
 * (on touch: on a tap, so a swipe still scrolls a tall picture); a box, ellipse or
 * arrow is dragged out (Shift keeps a box square and an ellipse round). Markers of the
 * comment being written can be selected and removed (click the number, then × or
 * Delete); stored ones are only drawn.
 */
export default function ReviewMarkerLayer({ box, draft, saved, onActivate, placing, tool, selected, onSelect, onAdd, onRemove }: ReviewMarkerLayerProps) {
	const t = useT();
	const selectedRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => { selectedRef.current?.focus(); }, [selected]);
	const [drag, setDrag] = useState<{ start: { x: number; y: number }; end: { x: number; y: number }; square: boolean } | null>(null);
	const tapRef = useRef<{ id: number; spot: { x: number; y: number }; clientX: number; clientY: number } | null>(null);

	const pointIn = (el: HTMLElement, clientX: number, clientY: number) => {
		const rect = el.getBoundingClientRect();
		if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
		return { x: round(clamp01((clientX - rect.left) / rect.width)), y: round(clamp01((clientY - rect.top) / rect.height)) };
	};

	const shapes = [
		...saved.flatMap(({ commentId, points, active }) => points.map((marker) => ({ marker, tone: (active ? "saved" : "quiet") as Tone, key: `${commentId}:${marker.n}` }))),
		...draft.map((marker) => ({ marker, tone: "draft" as Tone, key: `draft:${marker.n}` })),
	];
	const preview = drag ? markerFromGesture(tool, drag.start, drag.end, box, drag.square) : null;

	return (
		<div
			data-testid="review-markers"
			data-placing={placing ? "true" : undefined}
			data-tool={placing ? tool : undefined}
			className={`absolute select-none ${placing ? "cursor-crosshair" : "pointer-events-none"}`}
			// The point tool leaves one-finger panning to the browser; a deliberately picked drag tool needs the finger.
			style={{ left: box.left, top: box.top, width: box.width, height: box.height, touchAction: placing ? (tool === "point" ? "pan-x pan-y" : "none") : undefined }}
			onPointerDown={placing ? (e) => {
				if (e.button !== 0 || e.target !== e.currentTarget) return;
				const start = normalisedSpot(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
				if (!start) return;
				if (tool === "point" && e.pointerType === "touch") {
					tapRef.current = { id: e.pointerId, spot: start, clientX: e.clientX, clientY: e.clientY };
					return;
				}
				e.preventDefault();
				if (tool === "point") { onAdd(start); return; }
				e.currentTarget.setPointerCapture?.(e.pointerId);
				setDrag({ start, end: start, square: e.shiftKey });
			} : undefined}
			onPointerMove={drag ? (e) => {
				const end = pointIn(e.currentTarget, e.clientX, e.clientY);
				const square = e.shiftKey;
				setDrag((current) => (current ? { ...current, end, square } : current));
			} : undefined}
			onPointerUp={placing ? (e) => {
				const tap = tapRef.current;
				if (tap && tap.id === e.pointerId) {
					tapRef.current = null;
					if (Math.hypot(e.clientX - tap.clientX, e.clientY - tap.clientY) < DRAG_THRESHOLD_PX) onAdd(tap.spot);
					return;
				}
				if (!drag) return;
				const end = pointIn(e.currentTarget, e.clientX, e.clientY);
				const { start } = drag;
				setDrag(null);
				onAdd(markerFromGesture(tool, start, end, box, e.shiftKey));
			} : undefined}
			onPointerCancel={() => { tapRef.current = null; setDrag(null); }}
		>
			<MarkerShapes markers={shapes} box={box} />
			{preview && markerKind(preview) !== "point" && <MarkerShapes markers={[{ marker: preview, tone: "draft", key: "preview" }]} box={box} dashed />}
			{saved.flatMap(({ commentId, points, active, label }) => points.map((marker) => {
				const badge = `absolute ${BADGE} ${active ? "ring-2 ring-warning" : "opacity-70"}`;
				return (
					<span key={`${commentId}:${marker.n}`} data-testid="review-marker-saved" data-kind={markerKind(marker)} className="pointer-events-none">
						{markerKind(marker) === "point" && <Crosshair marker={marker} tone={active ? "saved" : "quiet"} />}
						{onActivate ? (
							<button
								type="button"
								aria-label={label}
								aria-pressed={active}
								onPointerDown={(e) => e.stopPropagation()}
								onClick={(e) => { e.stopPropagation(); onActivate(commentId); }}
								className={`pointer-events-auto ${badge} outline-none transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:opacity-100 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-accent`}
								style={badgeStyle(marker)}
							>
								{marker.n}
							</button>
						) : (
							<span aria-hidden="true" className={badge} style={badgeStyle(marker)}>{marker.n}</span>
						)}
					</span>
				);
			}))}
			{draft.map((marker) => {
				const isSelected = marker.n === selected;
				const kind = markerKind(marker);
				return (
					<span key={marker.n} data-testid="review-marker" data-marker={marker.n} data-kind={kind}>
						{kind === "point" && <Crosshair marker={marker} tone="draft" />}
						<span className="absolute flex items-center gap-0.5" style={badgeStyle(marker)}>
							<button
								type="button"
								ref={isSelected ? selectedRef : undefined}
								aria-label={t(`imageViewer.marker.${kind}`, { n: String(marker.n) })}
								aria-pressed={isSelected}
								onPointerDown={(e) => e.stopPropagation()}
								onClick={() => onSelect(isSelected ? null : marker.n)}
								onKeyDown={(e) => {
									if (e.key !== "Delete" && e.key !== "Backspace") return;
									e.preventDefault();
									e.stopPropagation();
									onRemove(marker.n);
								}}
								className={`pointer-events-auto ${BADGE} ring-2 outline-none transition-transform duration-150 ease-[cubic-bezier(0.2,0,0,1)] active:scale-[0.96] ${isSelected ? "ring-accent" : "ring-warning"} focus-visible:ring-accent`}
							>
								{marker.n}
							</button>
							{isSelected && (
								<button
									type="button"
									aria-label={t("imageViewer.removeMarker", { n: String(marker.n) })}
									title={t("imageViewer.removeMarker", { n: String(marker.n) })}
									data-testid="review-marker-remove"
									onPointerDown={(e) => e.stopPropagation()}
									onClick={() => onRemove(marker.n)}
									className="pointer-events-auto flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-dense text-white transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-danger active:scale-[0.96]"
								>
									<span aria-hidden="true" style={{ fontFamily: ICON }}>{"\uf00d"}</span>
								</button>
							)}
						</span>
					</span>
				);
			})}
		</div>
	);
}
