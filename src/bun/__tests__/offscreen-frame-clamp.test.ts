import { describe, it, expect } from "vitest";
import { offscreenFrameClamp, type DisplayLike } from "../window-state";

const laptop: DisplayLike = { id: 1, bounds: { x: 0, y: 0, width: 1728, height: 1117 }, scaleFactor: 2, isPrimary: true };

describe("offscreenFrameClamp", () => {
	it("rescues a window stranded on a display that was unplugged", () => {
		const frame = { x: 2000, y: 200, width: 1200, height: 800 };
		const result = offscreenFrameClamp(frame, [laptop]);
		expect(result).not.toBeNull();
		expect(result!.display.id).toBe(1);
		expect(result!.frame).toEqual({ x: 528, y: 200, width: 1200, height: 800 });
	});
});
