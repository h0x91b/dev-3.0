import { describe, expect, it, vi } from "vitest";

vi.mock("../harness/runner", () => ({ harnessWorkerHeapsMb: () => [] }));
import { memoryFacts } from "../memory-log";

const MB = 1_048_576;
const usage = { rss: 7_000 * MB, heapTotal: 0, heapUsed: 130 * MB, external: 40 * MB, arrayBuffers: 0 };

describe("the app's memory line", () => {
	it("splits the footprint into this thread's heap, the chat workers' and the rest", () => {
		expect(memoryFacts(1_016, usage, [80, 420], 39_600, 300 * MB)).toEqual({ allocatorLiveMb: 300, footprintMb: 1_016, heapMb: 130, externalMb: 40, workers: 2, workerHeapMb: 500, largestWorkerHeapMb: 420, otherMb: 386, uptimeMin: 660 });
	});

	it("falls back to the resident size where macOS does not answer, and claims no rest from it", () => {
		expect(memoryFacts(null, usage, [], 60)).toEqual({ rssMb: 7_000, heapMb: 130, externalMb: 40, workers: 0, workerHeapMb: 0, largestWorkerHeapMb: 0, uptimeMin: 1 });
	});
});
