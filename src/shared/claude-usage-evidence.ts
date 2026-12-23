/**
 * When was a Claude Code usage reading measured? The statusline carries no measurement time, and an
 * idle session keeps replaying the limits of its last response. So each session is compared with its
 * own previous event: only a response from the provider changes its numbers, anything else is a replay.
 * See decisions/2026/12/23/claude-usage-measured-per-session.md.
 */
import { type AgentRateLimitSnapshot, CLAUDE_TIMED_WINDOW_IDS, type RateLimitWindow } from "./rate-limits";

interface SeenWindow {
	usedPercent: number;
	resetsAt: number | null;
	measuredAt?: number;
}

export interface SeenClaudeSession {
	/** `cost.total_api_duration_ms`: grows with every finished API response. */
	apiMs: number;
	/** Receipt time of the last event that changed this record. */
	at: number;
	windows: Record<string, SeenWindow>;
}

export type SeenClaudeSessions = Record<string, SeenClaudeSession>;

/** The longest window: an older replay describes a week that is over. */
const SESSION_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 200;

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

const sameReading = (first: SeenWindow | undefined, second: SeenWindow | undefined) =>
	first?.usedPercent === second?.usedPercent && first?.resetsAt === second?.resetsAt;

/**
 * Stamp a reading with what its session proves about when it was measured. `sessions` is null when
 * there is nothing new to save. `stored` is the account's current reading.
 */
export function observeClaudeSession(
	known: SeenClaudeSessions,
	payload: unknown,
	snapshot: AgentRateLimitSnapshot | null,
	stored: AgentRateLimitSnapshot | null,
	now: number,
): { snapshot: AgentRateLimitSnapshot | null; sessions: SeenClaudeSessions | null } {
	const root = record(payload);
	const id = root?.session_id;
	if (typeof id !== "string" || !id) return { snapshot, sessions: null };
	const apiMs = finite(record(root?.cost)?.total_api_duration_ms) ?? 0;
	const session = known[id] as SeenClaudeSession | undefined;
	const timed = (snapshot?.windows ?? []).filter((window) => CLAUDE_TIMED_WINDOW_IDS.includes(window.id));
	const spent = session ? apiMs - session.apiMs : 0;
	const changed = !!session && timed.some((window) => !sameReading(window, session.windows[window.id]));
	const measuredAt = (window: RateLimitWindow): number | undefined => {
		if (!session) return undefined;
		const seen = session.windows[window.id];
		// Less API time than already seen: an older process of a resumed session.
		if (spent < 0) return sameReading(window, seen) ? seen?.measuredAt : undefined;
		// Each window needs its own proof: a new 5h number says nothing about a weekly one that stood still.
		// The request may have started long before it was drawn, but not before this session's last event.
		if (!sameReading(window, seen)) return spent > 0 ? Math.max(now - spent, session.at) : now;
		// A response that repeats this window's number proves nothing new, unless the account agrees with it.
		const confirms = (spent > 0 || changed) && sameReading(window, stored?.windows.find((other) => other.id === window.id));
		return confirms ? Math.max(now - spent, seen?.measuredAt ?? 0) : seen?.measuredAt;
	};
	const stamps = new Map(timed.map((window) => [window.id, measuredAt(window)]));
	const stamped = snapshot && {
		...snapshot,
		windows: snapshot.windows.map((window) => {
			const at = stamps.get(window.id);
			return at === undefined ? window : { ...window, measuredAt: at };
		}),
	};
	// A process that has not answered yet reports no limits, so its lower counter is a fresh start.
	const outdated = spent < 0 && timed.length > 0;
	if (session && (outdated || (spent === 0 && !changed))) return { snapshot: stamped, sessions: null };
	const windows = { ...session?.windows };
	for (const { id, usedPercent, resetsAt } of timed) windows[id] = { usedPercent, resetsAt, measuredAt: stamps.get(id) };
	const kept = Object.entries({ ...known, [id]: { apiMs, at: now, windows } })
		.filter(([, seen]) => seen.at > now - SESSION_MEMORY_MS)
		.sort(([, first], [, second]) => second.at - first.at)
		.slice(0, MAX_SESSIONS);
	return { snapshot: stamped, sessions: Object.fromEntries(kept) };
}

/** The sessions saved in an account dump; malformed entries are dropped. */
export function readSeenClaudeSessions(raw: unknown): SeenClaudeSessions {
	const entries = Object.entries(record(raw) ?? {}).filter(([, value]) => {
		const session = record(value);
		return finite(session?.apiMs) !== undefined && finite(session?.at) !== undefined
			&& Object.values(record(session?.windows) ?? { bad: null }).every((window) => record(window));
	});
	return Object.fromEntries(entries) as SeenClaudeSessions;
}

/** The dump keeps measurement times beside the payload, which stays in Claude Code's own shape. */
export function claudeMeasurements(windows: RateLimitWindow[]): Record<string, number> | undefined {
	const known = windows.flatMap((window) => (window.measuredAt === undefined ? [] : [[window.id, window.measuredAt] as const]));
	return known.length ? Object.fromEntries(known) : undefined;
}

export function withClaudeMeasurements(snapshot: AgentRateLimitSnapshot, raw: unknown): AgentRateLimitSnapshot {
	const times = record(raw);
	if (!times) return snapshot;
	return {
		...snapshot,
		windows: snapshot.windows.map((window) => {
			const at = finite(times[window.id]);
			return at === undefined ? window : { ...window, measuredAt: at };
		}),
	};
}
