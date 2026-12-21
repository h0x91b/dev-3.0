import { freehandInk, freehandPoints, freehandStrokePx, markerBadgeAnchor, markerKind, type ReviewMarker } from "../../shared/review";

/** Wider pictures are scaled down: the still is for reading markers, not for pixel-peeping. */
const MAX_STILL_WIDTH = 1920;
const STILL_TIMEOUT_MS = 5000;
/** How long to wait for a presented frame after the seek before drawing what is there. */
const PRESENT_FALLBACK_MS = 300;
const HAVE_CURRENT_DATA = 2;

const MARKER_INK = "#facc15";
const MARKER_HALO = "rgba(0,0,0,0.7)";

/** One stroke, drawn twice: a dark halo first, so the yellow reads on any picture. */
function haloStroke(ctx: CanvasRenderingContext2D, unit: number, path: () => void): void {
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	for (const [stroke, lineWidth] of [[MARKER_HALO, unit * 0.45], [MARKER_INK, unit * 0.2]] as const) {
		ctx.strokeStyle = stroke;
		ctx.lineWidth = lineWidth;
		ctx.beginPath();
		path();
		ctx.stroke();
	}
}

/** A free-hand stroke in its own colour, smoothed through its midpoints, halo first like every other marker. */
function strokeFreehand(ctx: CanvasRenderingContext2D, points: readonly { x: number; y: number }[], color: string, ink: number, halo: number): void {
	if (points.length === 0) return;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	for (const [stroke, lineWidth] of [[MARKER_HALO, halo], [color, ink]] as const) {
		ctx.strokeStyle = stroke;
		ctx.lineWidth = lineWidth;
		ctx.beginPath();
		ctx.moveTo(points[0].x, points[0].y);
		if (points.length === 1) ctx.lineTo(points[0].x + 0.01, points[0].y);
		for (let i = 1; i < points.length - 1; i++) {
			const next = points[i + 1];
			ctx.quadraticCurveTo(points[i].x, points[i].y, (points[i].x + next.x) / 2, (points[i].y + next.y) / 2);
		}
		if (points.length > 1) ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
		ctx.stroke();
	}
}

function drawBadge(ctx: CanvasRenderingContext2D, width: number, height: number, unit: number, cx: number, cy: number, n: number, ring: string = MARKER_INK): void {
	const radius = unit * 0.95;
	const x = Math.min(width - radius, Math.max(radius, cx));
	const y = Math.min(height - radius, Math.max(radius, cy));
	ctx.beginPath();
	ctx.arc(x, y, radius, 0, Math.PI * 2);
	ctx.fillStyle = "rgba(0,0,0,0.8)";
	ctx.fill();
	ctx.lineWidth = unit * 0.2;
	ctx.strokeStyle = ring;
	ctx.stroke();
	ctx.fillStyle = "#ffffff";
	ctx.font = `bold ${Math.round(unit * 1.1)}px sans-serif`;
	ctx.textAlign = "center";
	ctx.textBaseline = "middle";
	ctx.fillText(String(n), x, y + unit * 0.05);
}

/**
 * Draws numbered markers — crosshairs, boxes, ellipses, arrows and free-hand strokes — onto a picture. Fixed
 * colours on purpose: the PNG goes to the agent, not into a themed UI, and must
 * read the same on any picture. A free-hand stroke and its badge ring take the stroke's palette colour.
 */
export function drawMarkers(ctx: CanvasRenderingContext2D, width: number, height: number, markers: readonly ReviewMarker[]): void {
	const unit = Math.max(10, width / 90);
	for (const marker of markers) {
		const x = marker.x * width;
		const y = marker.y * height;
		const kind = markerKind(marker);
		if (kind === "box") {
			const w = (marker.w ?? 0) * width;
			const h = (marker.h ?? 0) * height;
			haloStroke(ctx, unit, () => ctx.rect(x - w / 2, y - h / 2, w, h));
			drawBadge(ctx, width, height, unit, x - w / 2, y - h / 2, marker.n);
			continue;
		}
		if (kind === "freehand") {
			const points = freehandPoints(marker).map((p) => ({ x: p.x * width, y: p.y * height }));
			const ink = freehandStrokePx(marker, width, height, unit * 0.2);
			const color = freehandInk(marker);
			strokeFreehand(ctx, points, color, ink, ink + unit * 0.25);
			const at = markerBadgeAnchor(marker);
			drawBadge(ctx, width, height, unit, at.x * width, at.y * height, marker.n, color);
			continue;
		}
		if (kind === "ellipse") {
			const rx = ((marker.w ?? 0) * width) / 2;
			const ry = ((marker.h ?? 0) * height) / 2;
			haloStroke(ctx, unit, () => ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2));
			const at = markerBadgeAnchor(marker);
			drawBadge(ctx, width, height, unit, at.x * width, at.y * height, marker.n);
			continue;
		}
		if (kind === "arrow") {
			const fx = (marker.fx ?? marker.x) * width;
			const fy = (marker.fy ?? marker.y) * height;
			const angle = Math.atan2(y - fy, x - fx);
			const head = unit * 1.3;
			haloStroke(ctx, unit, () => {
				ctx.moveTo(fx, fy);
				ctx.lineTo(x, y);
				ctx.moveTo(x - head * Math.cos(angle - 0.45), y - head * Math.sin(angle - 0.45));
				ctx.lineTo(x, y);
				ctx.lineTo(x - head * Math.cos(angle + 0.45), y - head * Math.sin(angle + 0.45));
			});
			drawBadge(ctx, width, height, unit, fx, fy, marker.n);
			continue;
		}
		const arm = unit * 1.2;
		const gap = unit * 0.35;
		haloStroke(ctx, unit, () => {
			for (const [x1, y1, x2, y2] of [
				[x - arm, y, x - gap, y], [x + gap, y, x + arm, y],
				[x, y - arm, x, y - gap], [x, y + gap, x, y + arm],
			]) {
				ctx.moveTo(x1, y1);
				ctx.lineTo(x2, y2);
			}
		});
		const radius = unit * 0.95;
		drawBadge(ctx, width, height, unit, x + arm + radius * 0.4, y - arm - radius * 0.4, marker.n);
	}
}

/** The image at `dataUrl` with its markers drawn, as base64 PNG; null when it cannot be decoded. */
export function captureImageStill(dataUrl: string, markers: readonly ReviewMarker[]): Promise<string | null> {
	if (typeof document === "undefined") return Promise.resolve(null);
	return new Promise((resolve) => {
		const img = new Image();
		img.onload = () => {
			const canvas = document.createElement("canvas");
			const ctx = canvas.getContext("2d");
			if (!ctx) { resolve(null); return; }
			const scale = Math.min(1, MAX_STILL_WIDTH / Math.max(1, img.naturalWidth));
			canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
			canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
			try {
				ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
				drawMarkers(ctx, canvas.width, canvas.height, markers);
				resolve(canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""));
			} catch {
				resolve(null);
			}
		};
		img.onerror = () => resolve(null);
		img.src = dataUrl;
	});
}

/**
 * The frame at `time` of the clip at `url`, with the markers drawn, as base64 PNG.
 * A private CORS-mode copy of the clip is used, so the player on stage is never
 * switched to CORS. Null when the engine cannot decode or read back the frame.
 */
export function captureFrameStill(url: string, time: number, markers: readonly ReviewMarker[]): Promise<string | null> {
	if (typeof document === "undefined") return Promise.resolve(null);
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (!ctx) return Promise.resolve(null);
	return new Promise((resolve) => {
		const video = document.createElement("video");
		let done = false;
		const finish = (result: string | null) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			video.removeAttribute("src");
			video.load();
			resolve(result);
		};
		const timer = setTimeout(() => finish(null), STILL_TIMEOUT_MS);
		video.crossOrigin = "anonymous";
		video.muted = true;
		video.playsInline = true;
		video.preload = "auto";
		video.addEventListener("loadedmetadata", () => { video.currentTime = time; }, { once: true });
		const draw = () => {
			if (done) return;
			const scale = Math.min(1, MAX_STILL_WIDTH / Math.max(1, video.videoWidth));
			canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
			canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
			try {
				ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
				drawMarkers(ctx, canvas.width, canvas.height, markers);
				finish(canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, ""));
			} catch {
				finish(null);
			}
		};
		// `seeked` alone is not enough: WebKit can still hold the previous (or no)
		// frame then. Draw once the frame is decoded and, where the engine says so,
		// presented; the timer covers an engine that presents nothing off-screen.
		const drawWhenPresented = () => {
			let drawn = false;
			const once = () => { if (!drawn) { drawn = true; draw(); } };
			if (typeof video.requestVideoFrameCallback === "function") video.requestVideoFrameCallback(() => once());
			setTimeout(once, PRESENT_FALLBACK_MS);
		};
		video.addEventListener("seeked", () => {
			if (video.readyState >= HAVE_CURRENT_DATA) drawWhenPresented();
			else video.addEventListener("canplay", drawWhenPresented, { once: true });
		}, { once: true });
		video.addEventListener("error", () => finish(null), { once: true });
		video.src = url;
	});
}

function decodePng(base64: string): Promise<HTMLImageElement | null> {
	return new Promise((resolve) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => resolve(null);
		img.src = `data:image/png;base64,${base64}`;
	});
}

/**
 * Two marked stills — A and B of a compare — as one PNG: side by side at a common
 * height, each tagged with its letter, so the agent sees both versions at once.
 * A side that could not be captured leaves the other alone; neither gives null.
 */
export async function composeCompareStill(a: string | null, b: string | null): Promise<string | null> {
	if (typeof document === "undefined") return null;
	const [imgA, imgB] = await Promise.all([a ? decodePng(a) : null, b ? decodePng(b) : null]);
	const sides = ([["A", imgA], ["B", imgB]] as const).filter((side): side is readonly ["A" | "B", HTMLImageElement] => side[1] !== null);
	if (sides.length === 0) return null;
	const height = Math.min(...sides.map(([, img]) => img.naturalHeight));
	const widths = sides.map(([, img]) => Math.round(img.naturalWidth * (height / Math.max(1, img.naturalHeight))));
	const gap = sides.length > 1 ? Math.max(4, Math.round(height / 120)) : 0;
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (!ctx) return null;
	canvas.width = Math.max(1, widths.reduce((sum, w) => sum + w, 0) + gap);
	canvas.height = Math.max(1, height);
	ctx.fillStyle = "#000000";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	const unit = Math.max(12, height / 30);
	let left = 0;
	try {
		sides.forEach(([letter, img], i) => {
			ctx.drawImage(img, left, 0, widths[i], height);
			ctx.fillStyle = "rgba(0,0,0,0.75)";
			ctx.fillRect(left + unit * 0.5, unit * 0.5, unit * 1.8, unit * 1.8);
			ctx.fillStyle = "#ffffff";
			ctx.font = `bold ${Math.round(unit * 1.3)}px sans-serif`;
			ctx.textAlign = "center";
			ctx.textBaseline = "middle";
			ctx.fillText(letter, left + unit * 1.4, unit * 1.45);
			left += widths[i] + gap;
		});
		return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
	} catch {
		return null;
	}
}
