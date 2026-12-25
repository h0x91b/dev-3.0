import { describe, it, expect } from "vitest";
import { encodeResizeSequence, encodeViewerSignal, isResizeSequence, isViewerSignal, parseResizeSequence, parseViewerSignal, pickSizingViewer } from "../../shared/resize-protocol";

// The single shared definition of the renderer↔pty-server resize wire format.
// The literal expectations below pin the format itself: changing either side
// unilaterally must fail here, not at runtime.

describe("resize protocol", () => {
	it("isResizeSequence detects only resize reports, and parse rejects malformed ones", () => {
		expect(isResizeSequence(encodeResizeSequence(1, 1))).toBe(true);
		expect(isResizeSequence("plain keyboard input")).toBe(false);
		expect(isResizeSequence("\x1b]52;c;xyz\x07")).toBe(false);
		// parse returns null for malformed sequences (caller still swallows them)
		expect(parseResizeSequence("\x1b]resize;12;\x07")).toBeNull();
		expect(parseResizeSequence("\x1b]resize;a;b\x07")).toBeNull();
		expect(parseResizeSequence("\x1b]resize;12;34")).toBeNull();
	});
});

describe("viewer signal", () => {
	it("encodes the documented wire format, round-trips, and is never mistaken for a resize report or input", () => {
		expect(encodeViewerSignal("active")).toBe("\x1b]dev3viewer;active\x07");
		expect(encodeViewerSignal("hidden")).toBe("\x1b]dev3viewer;hidden\x07");
		expect(parseViewerSignal(encodeViewerSignal("active"))).toBe("active");
		expect(parseViewerSignal(encodeViewerSignal("hidden"))).toBe("hidden");
		expect(isResizeSequence(encodeViewerSignal("active"))).toBe(false);
		expect(isViewerSignal(encodeResizeSequence(80, 24))).toBe(false);
		expect(isViewerSignal("plain keyboard input")).toBe(false);
		// An unknown signal parses to null (the caller still swallows it).
		expect(isViewerSignal("\x1b]dev3viewer;bogus\x07")).toBe(true);
		expect(parseViewerSignal("\x1b]dev3viewer;bogus\x07")).toBeNull();
	});
});

// One shared PTY, several viewers: it follows the viewer used last (tmux's own
// `window-size latest`), never the smallest — a forgotten narrow tab must not
// clamp everyone (h0x91b/dev-3.0#2000).
describe("pickSizingViewer", () => {
	it("picks the most recently active viewer, not the smallest", () => {
		const wide = { cols: 200, rows: 50, activeAt: 7 };
		const narrow = { cols: 22, rows: 40, activeAt: 2 };
		expect(pickSizingViewer([narrow, wide])).toBe(wide);
		expect(pickSizingViewer([wide, { ...narrow, activeAt: 9 }])).toEqual({ ...narrow, activeAt: 9 });
	});
});
