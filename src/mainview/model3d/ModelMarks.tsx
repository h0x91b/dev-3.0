import { useEffect, useReducer, useRef, useState, type RefObject } from "react";
import type { ReviewMarker, ReviewMarkerKind, ReviewModelView } from "../../shared/review";
import ReviewMarkerLayer, { type MarkerShape, type SavedMarks } from "../components/ReviewMarkerLayer";
import type { ModelScene } from "./model-scene";

/** The still camera is asked what the model covers only after it has stood this long: it reads every triangle. */
const SETTLED_MS = 150;

export interface ModelMarking {
	/** Annotate is on: a click or a drag on the stage marks. */
	on: boolean;
	tool: ReviewMarkerKind;
	stroke: number;
	strokeColor: string;
	/** Markers of the comment being written. */
	draft: ReviewMarker[];
	saved: (SavedMarks & { view: ReviewModelView })[];
	selected: number | null;
	onSelect: (n: number | null) => void;
	onAdd: (shape: MarkerShape) => void;
	onRemove: (n: number) => void;
	onActivate: (commentId: string) => void;
}

/** Shapes belong to one view of the model; a pinned point belongs to the model. */
export const isDrawing = (marker: ReviewMarker) => !marker.spot;

/**
 * The numbered markers over a 3D model. Points are pinned to its surface and follow it as it turns, faint while the
 * model covers them. Shapes are drawn over one view and show only while the camera stands there.
 */
export default function ModelMarks({ scene, marking, drawnView, onDraw, moved }: {
	scene: ModelScene;
	marking: ModelMarking;
	/** Where the draft's shapes were drawn; null while it has none. */
	drawnView: ReviewModelView | null;
	onDraw: (shape: MarkerShape) => void;
	/** Called by the stage whenever the camera or its size changed. */
	moved: RefObject<(() => void) | null>;
}) {
	const [, follow] = useReducer((n: number) => n + 1, 0);
	const [covered, setCovered] = useState<ReadonlySet<string>>(new Set());
	const groups = [...marking.saved, { commentId: "draft", points: marking.draft, active: true, view: drawnView }];
	const pins = groups.flatMap(({ commentId, points }) => points.flatMap(({ n, spot }) => (spot ? [{ key: `${commentId}:${n}`, spot }] : [])));
	const pinsRef = useRef(pins);
	pinsRef.current = pins;
	const names = pins.map(({ key }) => key).join();

	useEffect(() => {
		let timer = 0;
		const look = () => {
			clearTimeout(timer);
			if (pinsRef.current.length === 0) return;
			// One point at a time, so a heavy model never holds the page for long.
			const next = (left: typeof pins, found: Set<string>) => {
				const [pin, ...rest] = left;
				if (!pin) return setCovered(found);
				if (scene.covers(pin.spot)) found.add(pin.key);
				timer = window.setTimeout(() => next(rest, found));
			};
			timer = window.setTimeout(() => next(pinsRef.current, new Set()), SETTLED_MS);
		};
		moved.current = () => { follow(); look(); };
		look();
		return () => { clearTimeout(timer); moved.current = null; };
	}, [scene, moved, names]);

	const box = scene.frameOf(scene.shape);
	const stage = scene.frameOf(scene.aspect, 1);
	const faint = new Set<string>();
	/** What shows now, with pinned points where the camera sees them. */
	const seen = (commentId: string, points: ReviewMarker[], view: ReviewModelView | null): ReviewMarker[] => {
		const here = view !== null && scene.isAt(view);
		return points.flatMap((marker) => {
			if (!marker.spot) return here ? [marker] : [];
			const { x, y, away } = scene.place(marker.spot);
			const key = `${commentId}:${marker.n}`;
			if (away || covered.has(key)) faint.add(key);
			return [{ ...marker, x: (x * stage.width - box.left) / box.width, y: (y * stage.height - box.top) / box.height }];
		});
	};
	return (
		<div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-testid="model-marks">
			<div className={marking.on && marking.tool !== "point" ? "pointer-events-auto absolute inset-0" : "absolute inset-0"}>
				<ReviewMarkerLayer
					box={box}
					draft={seen("draft", marking.draft, drawnView)}
					saved={marking.saved.map(({ view, ...each }) => ({ ...each, points: seen(each.commentId, each.points, view) }))}
					faint={faint}
					onActivate={marking.onActivate}
					// A point is a plain click, which the camera's own gestures report: a drag still turns the model.
					placing={marking.on && marking.tool !== "point"}
					tool={marking.tool}
					stroke={marking.stroke}
					strokeColor={marking.strokeColor}
					selected={marking.selected}
					onSelect={marking.onSelect}
					onAdd={onDraw}
					onRemove={marking.onRemove}
				/>
			</div>
		</div>
	);
}
