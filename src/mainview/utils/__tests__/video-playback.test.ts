import { describe, expect, it } from "vitest";
import { frameSeekTime } from "../video-playback";

describe("frame addressing", () => {
	it("never seeks past the last frame", () => {
		expect(frameSeekTime(10_000, 30, 2)).toBeCloseTo(2 - 0.5 / 30);
		expect(frameSeekTime(3, 30, Number.NaN)).toBeCloseTo(3.5 / 30);
	});
});
