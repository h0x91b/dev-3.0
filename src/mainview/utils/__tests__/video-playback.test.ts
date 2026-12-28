import { describe, expect, it } from "vitest";
import { frameOnScreen, frameSeekTime, isAtMoment, scrubTarget, spreadMarks } from "../video-playback";

describe("frame addressing", () => {
	it("never seeks past the last frame", () => {
		expect(frameSeekTime(10_000, 30, 2)).toBeCloseTo(2 - 0.5 / 30);
		expect(frameSeekTime(3, 30, Number.NaN)).toBeCloseTo(3.5 / 30);
	});
});

describe("a note's frame", () => {
	it("comes back when the scrubber lands a rounding error short of it", () => {
		const note = { time: 4, frame: 120, fps: 30 };
		expect(isAtMoment(scrubTarget(2 / 3 - 1e-7, 6, 30), note, 30, 6)).toBe(true);
		expect(isAtMoment(scrubTarget(3.98 / 6, 6, 30), note, 30, 6)).toBe(false);
	});

	it("is the one the browser shows a microsecond around a frame's start", () => {
		expect(frameOnScreen(3.333333, 30, 6)).toBe(100);
		expect(frameOnScreen(5.699999, 30, 6)).toBe(170);
		expect(frameOnScreen(scrubTarget(3.9999996 / 6, 6, null), 30, 6)).toBe(120);
	});

	it("written at the clip's very end is on its last frame, also when an older build stored one past it", () => {
		expect(frameOnScreen(6, 30, 6)).toBe(179);
		expect(isAtMoment(frameSeekTime(180, 30, 6), { time: 6, frame: 180, fps: 30 }, 30, 6)).toBe(true);
	});
});

describe("timeline marks", () => {
	it("stand clear of each other inside the timeline, whatever moments they share", () => {
		expect(spreadMarks([300, 300, 500], 600, 20)).toEqual([290, 310, 500]);
		expect(spreadMarks([600, 600, 600], 600, 20)).toEqual([560, 580, 600]);
		expect(spreadMarks([5, 5, 5], 30, 20)).toEqual([0, 15, 30]);
	});
});
