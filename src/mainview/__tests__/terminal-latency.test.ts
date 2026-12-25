/**
 * The keystroke-to-pixel probe (seq 1575). The traps it exists to avoid: calling
 * agent output an echo, recording a shell that never answered as a huge sample,
 * and reporting an empty window every minute per pane.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createTerminalLatencyProbe, __resetLatencyProbesForTests, QUIET_BEFORE_MS, SAMPLE_TIMEOUT_MS } from "../terminal-latency";

/** A clock the test drives by hand, so no assertion depends on real time. */
function fakeClock() {
	let t = 1000;
	return { now: () => t, advance: (ms: number) => { t += ms; } };
}

beforeEach(() => {
	__resetLatencyProbesForTests();
	delete window.__dev3TerminalLatency;
});

describe("createTerminalLatencyProbe", () => {
	it("refuses to call agent output an echo", () => {
		const clock = fakeClock();
		const probe = createTerminalLatencyProbe({ now: clock.now });

		// A stream is running: bytes landed just before the key went down.
		probe.noteOutput();
		clock.advance(QUIET_BEFORE_MS - 1);
		probe.noteInput("a");
		clock.advance(5);
		probe.noteOutput();

		expect(probe.snapshot().echo.count).toBe(0);
	});

	it("abandons a keystroke the shell never answered instead of recording it", () => {
		const clock = fakeClock();
		const probe = createTerminalLatencyProbe({ now: clock.now });

		probe.noteInput("a");
		clock.advance(SAMPLE_TIMEOUT_MS + 1);
		probe.noteOutput();

		const snap = probe.snapshot();
		expect(snap.echo.count).toBe(0);
		// And no orphan paint sample is left waiting for the next frame.
		probe.noteFrame(1);
		expect(snap.paint.count).toBe(0);
		expect(probe.snapshot().paint.count).toBe(0);
	});
});

