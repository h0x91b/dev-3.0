/**
 * Starts and wakes that share a batch id ask one at a time. A CLI that still
 * bundles them (v1.67.0, whose binary may own `~/.dev3.0/bin/dev3`) sends every
 * row at once; queued here, each one asks only after the previous one settled,
 * so an unwatched list never self-approves at one deadline. See
 * `decisions/2026/12/20/bulk-start-asks-one-launch-dialog-at-a-time.md`.
 */

const tails = new Map<string, Promise<void>>();

export const BATCHED_LAUNCH_ABANDONED = "The CLI stopped waiting before this task's turn — nothing was asked or started.";

function untilSettledOrAborted(previous: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
	if (!signal) return previous;
	if (signal.aborted) return Promise.reject(new Error(BATCHED_LAUNCH_ABANDONED));
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new Error(BATCHED_LAUNCH_ABANDONED));
		signal.addEventListener("abort", onAbort, { once: true });
		void previous.then(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		});
	});
}

/**
 * Run `ask` after every earlier request of the same batch settled; with no batch id it runs at once.
 * A request whose CLI disconnects while it waits leaves the queue without asking anything.
 */
export async function inBatchedLaunchQueue<T>(batchId: string | null, signal: AbortSignal | undefined, ask: () => Promise<T>): Promise<T> {
	if (!batchId) return ask();
	const previous = tails.get(batchId) ?? Promise.resolve();
	let release!: () => void;
	const mine = new Promise<void>((resolve) => { release = resolve; });
	const tail = previous.then(() => mine);
	tails.set(batchId, tail);
	try {
		await untilSettledOrAborted(previous, signal);
		return await ask();
	} finally {
		release();
		void tail.then(() => { if (tails.get(batchId) === tail) tails.delete(batchId); });
	}
}

/** Test seam. */
export function _batchedLaunchQueueSize(): number {
	return tails.size;
}
