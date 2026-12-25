import { statSync } from "node:fs";
import type { HarnessSessionCost } from "./protocol";

/**
 * Opens a chat's stored session with pi, which parses the whole file at once on this thread: seconds for a chat of
 * months, more on a busy Mac. So it runs in the load window, or the host would take the worker for hung and end every
 * chat in it, and the next try would meet the same file.
 */
export async function openStoredSession<S>(
	manager: { open(file: string, dir: string): S },
	file: string,
	dir: string,
	whileLoading: <T>(load: () => Promise<T>) => Promise<T>,
	opened?: (cost: HarnessSessionCost) => void,
): Promise<S> {
	const startedAt = performance.now();
	const session = await whileLoading(async () => manager.open(file, dir));
	opened?.({
		bytes: statSync(file).size,
		entries: (session as { fileEntries?: unknown[] }).fileEntries?.length ?? 0,
		openMs: Math.round(performance.now() - startedAt),
		heapMb: Math.round(process.memoryUsage().heapUsed / 1_048_576),
	});
	return session;
}
