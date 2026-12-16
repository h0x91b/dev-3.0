import { isDeepStrictEqual } from "node:util";
import type { TaskPRStatusCache } from "../../shared/types";

/**
 * Longest a polled PR whose state never changes keeps its saved `cachedAt`.
 * Rewriting it every poll saved the whole project's task file each minute;
 * this bounds how stale `cachedAt` can look while keeping writes rare.
 */
export const PR_STATUS_CACHE_REFRESH_MS = 15 * 60_000;

type PrStatusFields = Omit<TaskPRStatusCache, "cachedAt">;

/** Same PR state, ignoring `cachedAt`; a JSON round trip equates an `undefined` field with a missing one. */
export function samePrStatus(fresh: PrStatusFields, saved: TaskPRStatusCache): boolean {
	const { cachedAt: _cachedAt, ...savedFields } = saved;
	return isDeepStrictEqual(JSON.parse(JSON.stringify(fresh)), JSON.parse(JSON.stringify(savedFields)));
}
