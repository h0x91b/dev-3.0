import { useCallback, useRef, useState, type Ref } from "react";
import { useT } from "../i18n";
import type { CubeSide, OrbitState } from "./orbit";
import { CUBE_TURN_PER_PIXEL } from "./orbit-gestures";

type Axis = CubeSide;

export const VIEW_NAMES = ["front", "back", "left", "right", "top", "bottom"] as const;
export type ViewName = (typeof VIEW_NAMES)[number];

/** Each face: the way it looks, what is to its right and above it, and how CSS turns it there. */
const FACES: Record<ViewName, { out: Axis; right: Axis; up: Axis; turn: string }> = {
	front: { out: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], turn: "" },
	back: { out: [0, 0, -1], right: [-1, 0, 0], up: [0, 1, 0], turn: "rotateY(180deg)" },
	left: { out: [-1, 0, 0], right: [0, 0, 1], up: [0, 1, 0], turn: "rotateY(-90deg)" },
	right: { out: [1, 0, 0], right: [0, 0, -1], up: [0, 1, 0], turn: "rotateY(90deg)" },
	top: { out: [0, 1, 0], right: [1, 0, 0], up: [0, 0, -1], turn: "rotateX(90deg)" },
	bottom: { out: [0, -1, 0], right: [1, 0, 0], up: [0, 0, 1], turn: "rotateX(-90deg)" },
};

export const sideOf = (name: ViewName): CubeSide => FACES[name].out;

const cell = (name: ViewName, across: -1 | 0 | 1, up: -1 | 0 | 1): CubeSide => {
	const { out, right, up: above } = FACES[name];
	return [0, 1, 2].map((i) => out[i] + right[i] * across + above[i] * up) as unknown as CubeSide;
};

/** From the eye to the middle of the cube, in cube widths: how strong its perspective is. */
const EYE = 6.5;

/**
 * Stands the cube as the camera sees it. Each face gets its whole transform, and only the faces that look at the eye
 * are shown: WebKit flattens nested 3D (`preserve-3d`) in some layers, and the cube came apart there.
 */
export function placeCube(body: HTMLElement, { azimuth, elevation }: Pick<OrbitState, "azimuth" | "elevation">): void {
	const [a, e] = [(azimuth * Math.PI) / 180, (elevation * Math.PI) / 180];
	const eye = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
	for (const face of body.children as unknown as Iterable<HTMLElement>) {
		const { out, turn } = FACES[face.dataset.face as ViewName];
		face.style.visibility = (out[0] * eye[0] + out[1] * eye[1] + out[2] * eye[2]) * EYE > 0.5 ? "visible" : "hidden";
		// CSS counts Y downwards, so the tilt changes sign.
		face.style.transform = `perspective(calc(var(--cube) * ${EYE})) rotateX(${-elevation}deg) rotateY(${-azimuth}deg) ${turn} translateZ(calc(var(--cube) / 2))`;
	}
}

const ROWS = [1, 0, -1] as const;
const COLUMNS = [-1, 0, 1] as const;

interface ViewCubeProps {
	/** The turning part. The scene moves it on every frame, past React. */
	cubeRef: Ref<HTMLDivElement>;
	onSide: (side: CubeSide) => void;
	onTurn: (azimuth: number, elevation: number) => void;
}

/**
 * The view cube: a face, an edge or a corner turns the camera to look at it, and dragging the cube turns it freely.
 * An edge is drawn on two faces and a corner on three, so a side lights up on all of them. Its 26 sides are pointer
 * targets; the six main views have keys and buttons of their own, so nothing here is a tab stop.
 */
export default function ViewCube({ cubeRef, onSide, onTurn }: ViewCubeProps) {
	const t = useT();
	const [lit, setLit] = useState<string | null>(null);
	const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);

	const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
		if (e.button !== 0) return;
		e.stopPropagation();
		drag.current = { x: e.clientX, y: e.clientY, moved: false };
	}, []);
	const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		const from = drag.current;
		if (!from) return;
		const [x, y] = [e.clientX - from.x, e.clientY - from.y];
		if (!from.moved && Math.hypot(x, y) < 4) return;
		if (!from.moved) {
			// Not on press: a captured pointer would click the frame, not the side under it.
			e.currentTarget.setPointerCapture(e.pointerId);
			setLit(null);
		}
		drag.current = { x: e.clientX, y: e.clientY, moved: true };
		onTurn(-x * CUBE_TURN_PER_PIXEL, y * CUBE_TURN_PER_PIXEL);
	};
	const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
		const from = drag.current;
		drag.current = null;
		if (!from || from.moved) return;
		const side = (e.target as HTMLElement).closest<HTMLElement>("[data-side]")?.dataset.side;
		if (side) onSide(side.split(",").map(Number) as unknown as CubeSide);
	};

	return (
		<div
			data-testid="view-cube"
			aria-hidden="true"
			className="view-cube cursor-grab touch-none select-none active:cursor-grabbing"
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={() => { drag.current = null; }}
			onPointerLeave={() => setLit(null)}
		>
			<div ref={cubeRef} className="view-cube-body" data-testid="view-cube-body">
				{VIEW_NAMES.map((name) => (
					<div key={name} className="view-cube-face" data-face={name}>
						{ROWS.map((up) => COLUMNS.map((across) => {
							const side = cell(name, across, up).join(",");
							return (
								<div key={side} data-side={side} data-lit={lit === side || undefined} onPointerEnter={() => { if (!drag.current?.moved) setLit(side); }} className="view-cube-side">
									{across === 0 && up === 0 && <span>{t(`modelViewer.view.${name}`)}</span>}
								</div>
							);
						}))}
					</div>
				))}
			</div>
		</div>
	);
}
