import { drawMarkers } from "../frame-still";

/** A 2D context that records what was stroked and at which width. */
function recordingContext() {
	const strokes: { style: string; width: number; curves: number }[] = [];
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
		arc: () => {},
		fill: () => {},
		fillText: () => {},
		stroke: () => { strokes.push({ style: String(ctx.strokeStyle), width: ctx.lineWidth, curves }); },
	};
	return { ctx: ctx as unknown as CanvasRenderingContext2D, strokes };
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
});
