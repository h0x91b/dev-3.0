// Wheel-report pacer — keeps a fast flick from overrunning the PTY's
// 1022-byte read window (decision 175) while still delivering the whole flick:
// what the pace holds back is queued and drained, not thrown away.
import { describe, expect, it } from "vitest";
import { createWheelPacer, WHEEL_REPORT_BURST, WHEEL_REPORTS_PER_SECOND } from "../wheel-pacer";

const DOWN = 1;
-1;

describe("createWheelPacer", () => {
	it("delivers the whole flick over time — the point of the backlog", () => {
		const pacer = createWheelPacer();
		let sent = pacer.take(60, DOWN, 0);
		for (let ms = 12; ms <= 1000 && pacer.pending() > 0; ms += 12) {
			sent += pacer.drain(ms);
		}
		expect(sent).toBe(60);
		expect(pacer.pending()).toBe(0);
		expect(pacer.direction()).toBe(0);
	});

	it("keeps a one-second flood under the PTY read window", () => {
		const pacer = createWheelPacer();
		let sent = 0;
		// 120 Hz trackpad flick asking for far more than it can get.
		for (let ms = 0; ms <= 1000; ms += 8) sent += pacer.take(40, DOWN, ms);
		expect(sent).toBeLessThanOrEqual(WHEEL_REPORTS_PER_SECOND + WHEEL_REPORT_BURST);
		// ~14 bytes per SGR report must stay well below 1022 bytes per read.
		expect(sent * 14).toBeLessThan(3000);
	});
});
