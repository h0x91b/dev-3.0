/**
 * What a provider said about a dev3 account's own subscription limits, read off the replies that account's turns got.
 * Only the numbers below are ever kept: no header, event, token or message text leaves the parser.
 */
import type { AccountPickReason } from "./account-routing";
import type { HarnessModelRef } from "./harness-conversation";
import type { RateLimitWindow } from "./rate-limits";

/** `measuredAt` when a later reply left this window out; absent means the reading's own time. */
export type HarnessUsageWindow = RateLimitWindow;

export interface HarnessUsageReading {
	/** The oldest of its windows, so an age shown for the whole reading is never too fresh. */
	capturedAt: number;
	windows: HarnessUsageWindow[];
	/** The plan has no limit. Only a terminal agent on the same subscription can know. */
	unlimited?: true;
}

type Headers = Readonly<Record<string, string | undefined>>;

const FIVE_HOURS = 5 * 60;
const SEVEN_DAYS = 7 * 24 * 60;
const CLAUDE_PREFIX = "anthropic-ratelimit-unified-";
const CLAUDE_WINDOWS = [["5h", "five_hour", FIVE_HOURS], ["7d", "seven_day", SEVEN_DAYS]] as const;

const finite = (value: unknown): number | null => {
	const number = typeof value === "string" && value.trim() ? Number(value) : value;
	return typeof number === "number" && Number.isFinite(number) && number >= 0 ? number : null;
};
const epochMs = (seconds: unknown): number | null => {
	const value = finite(seconds);
	return value ? value * 1000 : null;
};
const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function lowerCased(headers: Headers): Map<string, string> {
	return new Map(Object.entries(headers).flatMap(([name, value]) => (typeof value === "string" ? [[name.toLowerCase(), value] as const] : [])));
}

/**
 * Whether the plan itself paid for this reply. Past the limit Claude may still answer, on extra usage the user pays for:
 * the status is then `rejected`, or the overage is named as in use, and that never counts as room.
 */
const claudeServesPlan = (headers: Map<string, string>): boolean =>
	/^allowed(?:_warning)?$/.test(headers.get(`${CLAUDE_PREFIX}status`) ?? "") && headers.get(`${CLAUDE_PREFIX}overage-in-use`)?.toLowerCase() !== "true";

function claudeWindows(headers: Map<string, string>): HarnessUsageWindow[] {
	return CLAUDE_WINDOWS.flatMap(([part, id, windowMinutes]) => {
		const used = finite(headers.get(`${CLAUDE_PREFIX}${part}-utilization`));
		// The header is a fraction, 0 to 1. Two decimals: 0.07 * 100 is 7.000000000000001.
		return used === null ? [] : [{ id, usedPercent: Math.round(used * 10_000) / 100, resetsAt: epochMs(headers.get(`${CLAUDE_PREFIX}${part}-reset`)), windowMinutes, ...(used >= 1 && claudeServesPlan(headers) ? { served: true as const } : {}) }];
	});
}

function codexWindows(headers: Map<string, string>): RateLimitWindow[] {
	return ["primary", "secondary"].flatMap((id) => {
		const used = finite(headers.get(`x-codex-${id}-used-percent`));
		const windowMinutes = finite(headers.get(`x-codex-${id}-window-minutes`));
		// A plan without that window sends zeros for it.
		return used === null || windowMinutes === 0 ? [] : [{ id, usedPercent: used, resetsAt: epochMs(headers.get(`x-codex-${id}-reset-at`)), windowMinutes }];
	});
}

/** The limit windows a reply's headers name for the sign-in that paid for it; empty when they name none. */
export function usageWindowsFromHeaders(provider: string, headers: Headers): HarnessUsageWindow[] {
	const byName = lowerCased(headers);
	if (provider === "anthropic") return claudeWindows(byName);
	return provider === "openai-codex" || provider === "openai" ? codexWindows(byName) : [];
}

/** Codex over a WebSocket sends its limits as a stream event. A limit of one model only says nothing of the account's own. */
export function usageWindowsFromEvent(data: unknown): RateLimitWindow[] {
	const event = record(data);
	if (event?.type !== "codex.rate_limits") return [];
	const limit = event.metered_limit_name ?? event.limit_name;
	if (typeof limit === "string" && limit.toLowerCase() !== "codex") return [];
	const limits = record(event.rate_limits);
	return ["primary", "secondary"].flatMap((id) => {
		const window = record(limits?.[id]);
		const used = finite(window?.used_percent);
		return used === null ? [] : [{ id, usedPercent: used, resetsAt: epochMs(window?.reset_at), windowMinutes: finite(window?.window_minutes) }];
	});
}

/** When Claude refused a reply over the subscription's limit: until when, or null when it did not say. Undefined: it did not. */
export function claudeRefusedUntil(headers: Headers): number | null | undefined {
	const byName = lowerCased(headers);
	return byName.get(`${CLAUDE_PREFIX}status`) === "rejected" ? epochMs(byName.get(`${CLAUDE_PREFIX}reset`)) : undefined;
}

/** A provider's error that means the subscription's limit is spent, not a passing rate limit. */
export function isUsageLimitError(error: string): boolean {
	return /usage[ _]limit/i.test(error);
}

/** Windows off a file or a worker message; anything that is not one is dropped. */
export function parseUsageWindows(value: unknown): HarnessUsageWindow[] {
	if (!Array.isArray(value)) return [];
	return value.slice(0, 8).flatMap((item) => {
		const window = record(item);
		const usedPercent = finite(window?.usedPercent);
		if (!window || typeof window.id !== "string" || usedPercent === null) return [];
		return [{ id: window.id.slice(0, 40), usedPercent, resetsAt: finite(window.resetsAt), windowMinutes: finite(window.windowMinutes), ...(finite(window.measuredAt) ? { measuredAt: finite(window.measuredAt)! } : {}), ...(window.served === true ? { served: true as const } : {}) }];
	});
}

/** A reply's windows over what was known: one it left out still counts until its reset, with the age it has. */
export function mergeUsageWindows(previous: HarnessUsageReading | undefined, windows: RateLimitWindow[], now: number): HarnessUsageReading {
	const kept = (previous ? currentWindows(previous, now) : []).filter((old) => old.resetsAt !== null && !windows.some((window) => window.id === old.id)).map((old) => ({ ...old, measuredAt: old.measuredAt ?? previous!.capturedAt }));
	const measured = kept.length ? windows.map((window) => ({ ...window, measuredAt: now })) : windows;
	return {
		capturedAt: Math.min(now, ...kept.map((window) => window.measuredAt)),
		windows: [...measured, ...kept].sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0)),
	};
}

/** When the newest window still open was measured; null when every one has reset. */
export function lastMeasuredAt(reading: HarnessUsageReading, now: number): number | null {
	const times = currentWindows(reading, now).map((window) => window.measuredAt ?? reading.capturedAt);
	return times.length ? Math.max(...times) : null;
}

/** The windows a reading still speaks for: one that has reset since says nothing. */
export function currentWindows(reading: HarnessUsageReading, now: number): HarnessUsageWindow[] {
	return reading.windows.filter((window) => window.resetsAt === null || window.resetsAt > now);
}

/** A window that came without its reset opens again a full length after it was measured, at the latest. */
export function withKnownResets(reading: HarnessUsageReading): HarnessUsageWindow[] {
	return reading.windows.map((window) => (window.resetsAt === null && window.windowMinutes ? { ...window, resetsAt: (window.measuredAt ?? reading.capturedAt) + window.windowMinutes * 60_000 } : window));
}

/** The spent window that opens last: until it does, the account is known to refuse. It counts at any age. */
export function spentUntil(reading: HarnessUsageReading, now: number): number | null {
	const resets = reading.windows.flatMap((window) => (window.usedPercent >= 100 && !window.served && window.resetsAt !== null && window.resetsAt > now ? [window.resetsAt] : []));
	return resets.length ? Math.max(...resets) : null;
}

/** `room`: Auto may choose it. `full`: at or near its limit. `unread`: never measured, so Auto does not guess. */
export type HarnessAutoState = "room" | "full" | "unread";

/** A subscription Auto weighed for one model, with what was measured on it and when. */
export interface HarnessAutoAccount {
	accountId: string;
	state: HarnessAutoState;
	windows: RateLimitWindow[];
	capturedAt: number | null;
	/** When a full account opens again, if known. */
	resetsAt: number | null;
}

export type HarnessAutoRefusal = "no-account" | "excluded" | "limits" | "no-reading" | "unread-models";

export type HarnessAutoPick =
	| { ok: true; accountId: string; label: string; reason: AccountPickReason; basis: "usage" | "only" }
	| { ok: false; why: HarnessAutoRefusal; earliestResetAt: number | null; message: string };

/** What a model asks of the account that runs it. */
export interface HarnessAutoRequest {
	model: HarnessModelRef;
	thinkingLevel?: string | null;
	/** Takes a model list the provider could not confirm just now at its word: for work nobody is there to answer for. */
	takeUnconfirmed?: true;
	/** The project the work is for: it can keep accounts out of Auto. */
	projectId?: string | null;
}

export type HarnessAutoPreview = HarnessAutoPick & { accounts: HarnessAutoAccount[] };
