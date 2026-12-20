import type { HarnessTurnStats } from "../../shared/harness-conversation";

/** The agent's own working time: the time a live approval sat waiting on the user is left out. */
export function workMs(stats: Pick<HarnessTurnStats, "elapsedMs" | "waitedMs">): number {
	return Math.max(0, stats.elapsedMs - stats.waitedMs);
}

/** `0:42`, `12:05`, `1:02:10`. */
export function formatClock(ms: number): string {
	const total = Math.floor(Math.max(0, ms) / 1000);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = String(total % 60).padStart(2, "0");
	return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}

/** What the provider processed over the turn: every call re-reads its whole context, so this is large on purpose. */
export function turnTokens(stats: HarnessTurnStats): number {
	const { input, output, cacheRead, cacheWrite } = stats.tokens;
	return input + output + cacheRead + cacheWrite;
}

/** The share of the turn's input served from cache; null when the provider reported no cache at all. */
export function cachedPercent(stats: HarnessTurnStats): number | null {
	const { input, cacheRead, cacheWrite } = stats.tokens;
	if (cacheRead + cacheWrite === 0) return null;
	return Math.round((cacheRead / (input + cacheRead + cacheWrite)) * 100);
}
