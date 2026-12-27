/**
 * Every five minutes, what a process of dev3 holds and whose it is: a night of these lines tells a leak in the app's own
 * heap from idle chat workers and from native memory. Between them a jump is logged within ten seconds, so the lines
 * around it say what ran. Local log only. See decisions/2026/12/26/native-memory-after-a-burst.md.
 */
import { createLogger } from "./logger";
import { bindThreadScheduling } from "./thread-scheduling";

const INTERVAL_MS = 5 * 60_000;
const FIRST_MS = 60_000;
const JUMP_CHECK_MS = 10_000;
const JUMP_MB = 100;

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
	/** Bytes in use in Bun's allocator, all threads. A footprint far above it is memory freed but not given back. */
	allocatorLiveMb?: number;
	uptimeMin: number;
}

const toMb = (bytes: number) => Math.round(bytes / 1_048_576);

export function memoryFacts(footprintMb: number | null, usage: NodeJS.MemoryUsage, workerHeaps: readonly number[], uptimeSec: number, allocatorLive: number | null = null): MemoryFacts {
	const heapMb = toMb(usage.heapUsed);
	const workerHeapMb = workerHeaps.reduce((sum, each) => sum + each, 0);
	return {
		...(footprintMb === null ? { rssMb: toMb(usage.rss) } : { footprintMb }),
		heapMb, externalMb: toMb(usage.external),
		workers: workerHeaps.length, workerHeapMb, largestWorkerHeapMb: Math.max(0, ...workerHeaps),
		...(footprintMb === null ? {} : { otherMb: footprintMb - heapMb - workerHeapMb }),
		...(allocatorLive === null ? {} : { allocatorLiveMb: toMb(allocatorLive) }),
		uptimeMin: Math.round(uptimeSec / 60),
	};
}

interface AllocatorStats { mimalloc?: { malloc_normal: { current: number }; malloc_huge: { current: number } } }

/** Walks this thread's heap: a few milliseconds. Null on a Bun that does not say. */
async function bindAllocatorLive(): Promise<() => number | null> {
	try {
		const { heapStats } = await import("bun:jsc");
		return () => {
			const stats = (heapStats() as AllocatorStats).mimalloc;
			return stats ? stats.malloc_normal.current + stats.malloc_huge.current : null;
		};
	} catch {
		return () => null;
	}
}

let started = false;

/** `workerHeapsMb`: of the chat workers in this process alone. The harness process logs its own under its own `tag`. */
export function startMemoryLog(workerHeapsMb: () => number[], tag = "app-memory"): void {
	if (started) return;
	started = true;
	const log = createLogger(tag);
	void Promise.all([bindThreadScheduling(), bindAllocatorLive()]).then(([scheduling, allocatorLive]) => {
		const footprintMb = () => scheduling?.footprintMb() ?? null;
		const facts = (footprint: number | null) => memoryFacts(footprint, process.memoryUsage(), workerHeapsMb(), process.uptime(), allocatorLive());
		const tick = () => log.info("sample", facts(footprintMb()));
		setTimeout(tick, FIRST_MS).unref?.();
		setInterval(tick, INTERVAL_MS).unref?.();
		let low = footprintMb();
		if (low === null) return;
		setInterval(() => {
			const now = footprintMb();
			if (now === null || low === null) return;
			if (now - low >= JUMP_MB) log.info("jump", { fromMb: low, ...facts(now) });
			if (now < low || now - low >= JUMP_MB) low = now;
		}, JUMP_CHECK_MS).unref?.();
	});
}
