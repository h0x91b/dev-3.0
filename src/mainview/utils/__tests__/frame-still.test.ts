import { drawMarkers } from "../frame-still";

/** A 2D context that records what was stroked and at which width. */
function recordingContext() {
	const strokes: { style: string; width: number; curves: number }[] = [];
	const arcs: { x: number; y: number }[] = [];
	let curves = 0;
	const ctx = {
		strokeStyle: "",
		fillStyle: "",
		lineWidth: 0,
		lineCap: "",
		lineJoin: "",
		font: "",
		textAlign: "",
		textBaseline: "",
		beginPath: () => { curves = 0; },
		moveTo: () => {},
		lineTo: () => {},
		quadraticCurveTo: () => { curves++; },
		arc: (x: number, y: number) => { arcs.push({ x, y }); },
		rect: () => {},
		fill: () => {},
		fillText: () => {},
		stroke: () => { strokes.push({ style: String(ctx.strokeStyle), width: ctx.lineWidth, curves }); },
	};
	return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes, arcs };
}

describe("drawMarkers", () => {
	it("draws a free-hand stroke smoothed, halo under ink, at its width on the still", () => {
		const { ctx, strokes } = recordingContext();
		drawMarkers(ctx, 1800, 900, [{ n: 1, kind: "freehand", x: 0.5, y: 0.5, w: 0.4, h: 0.4, path: [0.3, 0.3, 0.7, 0.3, 0.7, 0.7, 0.3, 0.7], sw: 0.008 }]);
		const [halo, ink] = strokes;
		expect(halo.style).toBe("rgba(0,0,0,0.7)");
		expect(ink.style).toBe("#facc15");
		// 0.008 of the 1800 px longer side; the halo is wider by a quarter unit (1800 / 90 = 20).
		expect(ink.width).toBe(14.4);
		expect(halo.width).toBe(19.4);
		expect(ink.curves).toBe(2);
	});

	it("draws each stroke in its own colour with a matching badge ring, numbered in the middle of the shape", () => {
		const { ctx, strokes, arcs } = recordingContext();
		// An L-shaped outline in cyan: the number goes to its area centroid (0.42, 0.58), not its first point.
		drawMarkers(ctx, 1000, 500, [{ n: 2, kind: "freehand", x: 0.5, y: 0.5, w: 0.6, h: 0.6, path: [0.2, 0.2, 0.4, 0.2, 0.4, 0.6, 0.8, 0.6, 0.8, 0.8, 0.2, 0.8], color: "cyan" }]);
		const [halo, ink, ring] = strokes;
		expect(halo.style).toBe("rgba(0,0,0,0.7)");
		expect(ink.style).toBe("#1cd5ed");
		expect(ring.style).toBe("#1cd5ed");
		expect(arcs).toHaveLength(1);
		expect(arcs[0].x).toBeCloseTo(420, 6);
		expect(arcs[0].y).toBeCloseTo(290, 6);
	});

	it("keeps other markers yellow", () => {
		const { ctx, strokes } = recordingContext();
		drawMarkers(ctx, 1000, 500, [{ n: 1, kind: "box", x: 0.5, y: 0.5, w: 0.2, h: 0.2, color: "cyan" }]);
		expect(strokes.map((stroke) => stroke.style)).toEqual(["rgba(0,0,0,0.7)", "#facc15", "#facc15"]);
	});
});
