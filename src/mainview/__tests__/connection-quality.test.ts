import { describe, it, expect, vi } from "vitest";
import { createQualityWindow } from "../../shared/connection-quality";
import { createConnectionQualitySampler } from "../connection-quality";

describe("connection-quality window", () => {
	it("takes the median as the headline, not the mean", () => {
		const w = createQualityWindow();
		// One spike must not move the headline; a mean would land near 240.
		for (const rttMs of [40, 42, 44, 46, 1200]) w.add({ rttMs, serverMs: 0 });
		expect(w.stats().p50).toBe(44);
	});

	it("counts a loss instead of averaging in a huge number", () => {
		const w = createQualityWindow();
		w.add({ rttMs: 50, serverMs: 0 });
		w.addLoss();
		const stats = w.stats();
		expect(stats.count).toBe(1);
		expect(stats.lost).toBe(1);
		expect(stats.p50).toBe(50);
		// 1 of 2 attempts lost is well past the bad threshold.
		expect(stats.verdict).toBe("bad");
	});
});

describe("connection-quality sampler", () => {
	it("records a stalled probe as a loss once the timeout wins", async () => {
		const sampler = createConnectionQualitySampler({
			// Never settles — the race must be decided by the timeout leg.
			probe: () => new Promise(() => {}),
			setIntervalFn: (() => 0) as any,
			setTimeoutFn: ((fn: () => void) => { fn(); return 0; }) as any,
		});
		await sampler.sampleNow();
		expect(sampler.stats().lost).toBe(1);
	});

	it("never runs two probes at once, so a slow link cannot pile up requests", async () => {
		let started = 0;
		const releases: (() => void)[] = [];
		const sampler = createConnectionQualitySampler({
			probe: () => {
				started += 1;
				return new Promise<{ rttMs: number; serverMs: number | null }>((resolve) => {
					releases.push(() => resolve({ rttMs: 10, serverMs: 0 }));
				});
			},
			setIntervalFn: (() => 0) as any,
		});
		const first = sampler.sampleNow();
		await sampler.sampleNow();
		expect(started).toBe(1);
		for (const release of releases) release();
		await first;
		expect(started).toBe(1);
	});

	it("stops sampling after stop()", async () => {
		const probe = vi.fn(async () => ({ rttMs: 10, serverMs: 0 }));
		const sampler = createConnectionQualitySampler({ probe, setIntervalFn: (() => 0) as any });
		sampler.stop();
		await sampler.sampleNow();
		expect(probe).not.toHaveBeenCalled();
	});
});

