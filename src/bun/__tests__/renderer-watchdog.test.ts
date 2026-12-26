import { describe, expect, it, beforeEach, vi } from "vitest";

const logged = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock("../logger", () => ({
	createLogger: () => logged,
}));

import { CLIENT_GONE_GRACE_MS, LOST_MS, forgetRendererClient, hasRendererClient, recordRendererHeartbeat, resetRendererWatchdog, startRendererWatchdog, type FreezeEvidence, type RendererBeat } from "../renderer-watchdog";

/**
 * The freeze this exists for (2026-08-19 ~14:17) left no cause in the log — only a
 * timing signature. These lock the signature down: the backend must say a window
 * went quiet, must not say it about a window that is merely hidden, and must not
 * confuse one window with another.
 */

const CHECK_MS = 1_000;

function beat(over: Partial<RendererBeat> = {}): RendererBeat {
	return {
		clientId: "win-a",
		sinceLastBeatMs: 2_000,
		visible: true,
		hiddenSinceLastBeat: false,
		terminals: 3,
		frameErrorPanes: 0,
		...over,
	};
}

describe("renderer watchdog", () => {
	let clock = 0;
	let tick: () => void;
	let stop: () => void;
	let evidence: FreezeEvidence[];
	let recoveries: number[];
	let sleepCause: "slept" | "starved" | "unknown";
	let probedGaps: Array<[number, number]>;

	function advanceTo(ms: number) {
		clock = ms;
		tick();
	}

	beforeEach(() => {
		logged.info.mockReset();
		logged.warn.mockReset();
		resetRendererWatchdog();
		clock = 0;
		evidence = [];
		recoveries = [];
		sleepCause = "unknown";
		probedGaps = [];
		stop?.();
		stop = startRendererWatchdog({
			now: () => clock,
			checkIntervalMs: CHECK_MS,
			setInterval: (fn) => {
				tick = fn;
				return 1;
			},
			clearInterval: () => {},
			context: () => ({ activeTask: "abcd1234" }),
			onFreezeEvidence: (e) => evidence.push(e),
			onFreezeRecovered: (ms) => recoveries.push(ms),
			sleepProbe: async (from, to) => {
				probedGaps.push([from, to]);
				return sleepCause;
			},
		});
	});

	it("reports a visible window that went quiet, once, with what it was doing", () => {
		recordRendererHeartbeat(beat({ terminals: 4, frameErrorPanes: 2 }));

		advanceTo(LOST_MS - 1);
		expect(logged.warn).not.toHaveBeenCalled();

		advanceTo(LOST_MS);
		expect(logged.warn).toHaveBeenCalledTimes(1);
		const [message, extra] = logged.warn.mock.calls[0];
		expect(message).toContain("heartbeat lost");
		expect(extra).toMatchObject({ client: "win-a", quietForMs: LOST_MS, terminals: 4, frameErrorPanes: 2, activeTask: "abcd1234" });

		advanceTo(LOST_MS * 2);
		expect(logged.warn).toHaveBeenCalledTimes(1);
	});

	it("counts a client only while its window beats: none before the first beat, 10 s after a goodbye or once it is lost", () => {
		expect(hasRendererClient()).toBe(false);
		recordRendererHeartbeat(beat());
		expect(hasRendererClient()).toBe(true);
		forgetRendererClient("win-a");
		advanceTo(CLIENT_GONE_GRACE_MS - 1);
		expect(hasRendererClient()).toBe(true);
		advanceTo(CLIENT_GONE_GRACE_MS);
		expect(hasRendererClient()).toBe(false);

		recordRendererHeartbeat(beat());
		for (let quiet = CHECK_MS; quiet <= LOST_MS; quiet += CHECK_MS) advanceTo(CLIENT_GONE_GRACE_MS + quiet);
		expect(hasRendererClient()).toBe(false);
	});
});
