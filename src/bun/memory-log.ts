/**
 * Every five minutes, what dev3's process holds and whose it is: a night of these lines tells a leak in the app's own
 * heap from idle chat workers and from native memory. Local log only; costs a few system calls.
 */
import { harnessWorkerHeapsMb } from "./harness/runner";
import { createLogger } from "./logger";
import { bindThreadScheduling } from "./thread-scheduling";

const log = createLogger("app-memory");
const INTERVAL_MS = 5 * 60_000;
const FIRST_MS = 60_000;

export interface MemoryFacts extends Record<string, unknown> {
	/** What Activity Monitor shows; macOS only. Where it is missing, `rssMb` stands in, which also counts freed pages. */
	footprintMb?: number;
	rssMb?: number;
	/** This thread's JS objects, and the buffers they own. */
	heapMb: number;
	externalMb: number;
	workers: number;
	workerHeapMb: number;
	largestWorkerHeapMb: number;
	/** Of the footprint, what no JS heap accounts for: native memory, compiled code, freed pages not given back. */
	otherMb?: number;
	uptimeMin: number;
}

const toMb = (bytes: number) => Math.round(bytes / 1_048_576);

export function memoryFacts(footprintMb: number | null, usage: NodeJS.MemoryUsage, workerHeaps: readonly number[], uptimeSec: number): MemoryFacts {
	const heapMb = toMb(usage.heapUsed);
	const workerHeapMb = workerHeaps.reduce((sum, each) => sum + each, 0);
	return {
		...(footprintMb === null ? { rssMb: toMb(usage.rss) } : { footprintMb }),
		heapMb, externalMb: toMb(usage.external),
		workers: workerHeaps.length, workerHeapMb, largestWorkerHeapMb: Math.max(0, ...workerHeaps),
		...(footprintMb === null ? {} : { otherMb: footprintMb - heapMb - workerHeapMb }),
		uptimeMin: Math.round(uptimeSec / 60),
	};
}

let started = false;

export function startMemoryLog(): void {
	if (started) return;
	started = true;
	void bindThreadScheduling().then((scheduling) => {
		const tick = () => log.info("sample", memoryFacts(scheduling?.footprintMb() ?? null, process.memoryUsage(), harnessWorkerHeapsMb(), process.uptime()));
		setTimeout(tick, FIRST_MS).unref?.();
		setInterval(tick, INTERVAL_MS).unref?.();
	});
}
