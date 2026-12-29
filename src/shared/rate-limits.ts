/**
 * Agent rate-limit parsing — pure functions shared by the bun process, the CLI
 * (`dev3 statusline`) and the renderer.
 *
 * Data sources:
 * - Claude Code: the statusLine stdin JSON carries `rate_limits.{five_hour,seven_day}`
 *   (Pro/Max) and `rate_limits.spend_limit` (behind a Claude apps gateway) with
 *   `used_percentage` + `resets_at` (unix seconds). Other plans (Enterprise, API)
 *   get no `rate_limits` at all — a reading then says "no limits reported". dev3 injects a statusLine
 *   wrapper (`dev3 statusline`) via `--settings` that dumps that JSON to
 *   `~/.dev3.0/data/rate-limits/claude.json` and additive per-account files.
 * - Antigravity (`agy`): the statusLine stdin JSON carries `quota` (bucket id →
 *   remaining fraction or amount + reset time). `dev3 statusline agy` dumps it, per
 *   account, to `~/.dev3.0/data/rate-limits/agy/<hash of the email>.json`.
 * - Codex: rollout files under `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`
 *   contain `event_msg`/`token_count` events with a `rate_limits` object
 *   (`primary`/`secondary` windows + `credits`). Windows may be null on
 *   usage-based/enterprise plans.
 * - Codex monthly credits: a read-only `account/rateLimits/read` request to the
 *   locally authenticated `codex app-server`; this is cached and optional.
 */

import { type ProviderUsageSource, sidecarBaseUrl } from "./model-catalog";
import type { AgentSessionStats } from "./session-stats";

export type RateLimitSource = "claude" | "codex" | "kimi" | "agy";

export interface RateLimitWindow {
	/** Stable window id, e.g. "five_hour", "seven_day", "primary", "secondary". */
	id: string;
	/** Percentage of the window already used, 0–100 (may exceed 100 briefly). */
	usedPercent: number;
	/** Absolute reset time in epoch ms, when known. */
	resetsAt: number | null;
	/** Window length in minutes, when known (Codex reports it; Claude implies it by id). */
	windowMinutes: number | null;
	/** Claude only: when the session that reported this window provably measured it (epoch ms).
	 *  A retained window can be older than its snapshot's `capturedAt`. */
	measuredAt?: number;
	/** The window has reset since it was measured, so nobody knows how much of it is used now. `usedPercent` is then 0 and must not be shown. */
	expired?: true;
	/** The reply that reported it as full was still served within the plan, so full is not spent. */
	served?: true;
}

export interface MonthlyCreditLimit {
	limit: number;
	used: number;
	/** Percentage remaining, as reported by Codex. */
	remainingPercent: number;
	/** Absolute reset time in epoch ms, when known. */
	resetsAt: number | null;
}

/** Claude apps gateway spend limit dollars; Claude Code fetches them on a slower
 *  schedule than the percentage, so each may be absent. Estimates, not a bill. */
export interface SpendLimit {
	usedUsd: number | null;
	limitUsd: number | null;
	period: "daily" | "weekly" | "monthly" | null;
}

export interface AgentRateLimitSnapshot {
	source: RateLimitSource;
	/** Managed account id that produced this snapshot; null is the system login.
	 *  Undefined keeps compatibility with reports produced before account-level
	 *  attribution was added. */
	accountId?: string | null;
	/** Claude only: the `CLAUDE_CONFIG_DIR` a project pinned for the session that
	 *  produced this reading. Absent for `~/.claude` and for managed accounts. */
	configDir?: string;
	/** Kimi: the catalog provider whose key and base URL produced this reading. dev3 Agent: the provider of the sign-in that did. */
	providerId?: string;
	/** dev3 Agent only: a terminal agent's login spends the same subscription, so that login's row shows these figures. */
	inTerminal?: true;
	/** dev3 Agent only: "Sign in with ChatGPT" reports no limits, so these are of the one Codex workspace known for its email. */
	assumed?: true;
	/** agy only: the signed-in account's email, shown in the local UI. For agy `accountId` is a hash of it. */
	accountLabel?: string;
	/** When this data was captured locally (epoch ms). */
	capturedAt: number;
	/** When the provider session was active. Live Codex enrichment may be read
	 *  later than the rollout event that proves account activity. */
	activeAt?: number;
	windows: RateLimitWindow[];
	/** Codex credits balance display string, when the plan exposes credits. */
	creditsBalance: string | null;
	/** Effective per-user monthly Codex credit limit, available from app-server. */
	monthlyCredits: MonthlyCreditLimit | null;
	/** Codex plan type, e.g. "enterprise_cbp_usage_based". */
	planType: string | null;
	/** Claude only: dollars behind the `spend_limit` window, when reported. */
	spendLimit?: SpendLimit | null;
}

export interface AgentRateLimitsReport {
	snapshots: AgentRateLimitSnapshot[];
	/** Recent Claude sessions of live tasks, newest first. */
	sessions?: AgentSessionStats[];
	/** Catalog providers the user opted into usage tracking, so the panel can
	 *  show a row before the first reading arrives. `missingKey`: opted in, but no
	 *  API key is stored, so no reading will ever come. */
	usageProviders?: Array<{ id: string; label: string; source: ProviderUsageSource; missingKey?: boolean }>;
	/** Limits of dev3 Agent's own accounts; `accountId` is a dev3 Agent account id, so they stay out of `snapshots`. */
	dev3Agent?: AgentRateLimitSnapshot[];
	generatedAt: number;
}

/** Usage percentage at which the indicator/segment escalates to warning. */
export const RATE_LIMIT_WARN_PERCENT = 80;
/** Usage percentage at which the indicator/segment escalates to danger. */
export const RATE_LIMIT_DANGER_PERCENT = 95;

/** Account activity remains visible for a week after its last local signal —
 *  Claude/Codex limit windows run up to 7 days, so every account used within
 *  that span stays in the panel (the per-account "captured" note flags stale
 *  readings). */
export const RATE_LIMIT_ACTIVITY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function rateLimitActivityAt(snapshot: AgentRateLimitSnapshot): number {
	return snapshot.activeAt ?? snapshot.capturedAt;
}

export function isRateLimitSnapshotRecent(snapshot: AgentRateLimitSnapshot, nowMs: number): boolean {
	return rateLimitActivityAt(snapshot) >= nowMs - RATE_LIMIT_ACTIVITY_WINDOW_MS;
}

/** Identity of the login behind a snapshot: managed account, pinned dir, or system. */
export function rateLimitLoginKey(snapshot: Pick<AgentRateLimitSnapshot, "source" | "accountId" | "configDir" | "providerId">): string {
	const base = `${snapshot.source}:${snapshot.accountId ?? "system"}`;
	if (snapshot.providerId) return `${base}:provider:${snapshot.providerId}`;
	return snapshot.configDir ? `${base}:dir:${snapshot.configDir}` : base;
}

/** The limits of the sign-in a dev3 Agent account serves `provider` with. */
export function findDev3AgentLimits(report: AgentRateLimitsReport | null, accountId: string | undefined, provider: string | undefined): AgentRateLimitSnapshot | null {
	return report?.dev3Agent?.find((s) => s.accountId === accountId && s.providerId === provider) ?? null;
}

/** The reading for one login. `configDir` null means "not a pinned dir", so the
 *  system row never picks up a pinned project's numbers. */
export function findRateLimitSnapshot(
	report: AgentRateLimitsReport,
	source: RateLimitSource,
	accountId: string | null,
	configDir: string | null = null,
): AgentRateLimitSnapshot | null {
	return (
		report.snapshots.find(
			(s) => s.source === source && (s.accountId ?? null) === accountId && (s.configDir ?? null) === configDir,
		) ?? null
	);
}

/** The reading of one agy login. The dump's file name is a hash of the email and the snapshot
 *  carries the email, so a login is matched by email (case-insensitive), never by its account id. */
export function findAgySnapshotByEmail(
	report: AgentRateLimitsReport | null,
	email: string | null | undefined,
): AgentRateLimitSnapshot | null {
	if (!report || !email) return null;
	const wanted = email.toLowerCase();
	return report.snapshots.find((s) => s.source === "agy" && s.accountLabel?.toLowerCase() === wanted) ?? null;
}

export const CLAUDE_TIMED_WINDOW_IDS: readonly string[] = ["five_hour", "seven_day"];

// A provably newer measurement wins whatever it says, so a reset made on the provider's site shows at once.
// Without proof on both sides, a later reset starts a new window and within one only usage can advance.
function selectClaudeWindow(current: RateLimitWindow | undefined, previous: RateLimitWindow | undefined, now: number) {
	if (current && previous && (current.measuredAt != null || previous.measuredAt != null)) {
		const active = previous.resetsAt != null && previous.resetsAt > now;
		if (current.measuredAt != null ? current.measuredAt > (previous.measuredAt ?? 0) : !active) {
			return { window: { ...current, resetsAt: current.resetsAt ?? (active ? previous.resetsAt : null) }, accepted: true };
		}
		return { window: previous, accepted: false };
	}
	if (previous?.resetsAt == null || previous.resetsAt <= now) return { window: current, accepted: !!current };
	if (!current) return { window: previous, accepted: false };
	if (current.resetsAt != null && current.resetsAt !== previous.resetsAt) {
		const accepted = current.resetsAt > previous.resetsAt;
		return { window: accepted ? current : previous, accepted };
	}
	if (current.usedPercent < previous.usedPercent) return { window: previous, accepted: false };
	return { window: { ...current, resetsAt: previous.resetsAt }, accepted: true };
}

/** Accept the receipt time if any window confirms usage or advances, or a spend limit arrives. */
export function mergeClaudeWindows(current: AgentRateLimitSnapshot, previous: AgentRateLimitSnapshot, now: number) {
	const untimedWindows = current.windows.filter((window) => !CLAUDE_TIMED_WINDOW_IDS.includes(window.id));
	if (untimedWindows.length === current.windows.length) return { snapshot: current, accepted: true };
	const windows: RateLimitWindow[] = [];
	let accepted = untimedWindows.length > 0;
	for (const id of CLAUDE_TIMED_WINDOW_IDS) {
		const result = selectClaudeWindow(
			current.windows.find((window) => window.id === id),
			previous.windows.find((window) => window.id === id),
			now,
		);
		if (result.window) windows.push(result.window);
		if (result.accepted) accepted = true;
	}
	// A replay that lost every window must not make the account look freshly measured.
	const snapshot = { ...current, windows: [...windows, ...untimedWindows] };
	if (!accepted) {
		snapshot.capturedAt = previous.capturedAt;
		snapshot.activeAt = previous.activeAt;
	}
	return { snapshot, accepted };
}

/** The fresher of two readings of one quota (e.g. a managed account and the
 *  default login signed into the same identity). */
export function newerRateLimitSnapshot(
	a: AgentRateLimitSnapshot | null,
	b: AgentRateLimitSnapshot | null,
): AgentRateLimitSnapshot | null {
	if (!a || !b) return a ?? b;
	return b.capturedAt > a.capturedAt ? b : a;
}

/** When a window measured at `measuredAt` starts over: as reported, else a full length later at the latest. */
export function windowResetAt(window: RateLimitWindow, measuredAt: number): number | null {
	return window.resetsAt ?? (window.windowMinutes ? measuredAt + window.windowMinutes * 60_000 : null);
}

/** A window past its reset has started over, and the reading from before says nothing of it: marks it as `expired`. */
export function withElapsedResets(snapshot: AgentRateLimitSnapshot, nowMs: number): AgentRateLimitSnapshot {
	const resetAt = (w: RateLimitWindow) => windowResetAt(w, w.measuredAt ?? snapshot.capturedAt);
	const elapsed = (w: RateLimitWindow) => !w.expired && (resetAt(w) ?? Number.POSITIVE_INFINITY) <= nowMs;
	if (!snapshot.windows.some(elapsed)) return snapshot;
	return { ...snapshot, windows: snapshot.windows.map((w) => (elapsed(w) ? { ...w, resetsAt: resetAt(w), usedPercent: 0, expired: true as const } : w)) };
}

/** Whether a reading carries any limit at all. A Claude session on a plan that
 *  gets no `rate_limits` still yields a reading — proof the account is live —
 *  but it must never be drawn as a quota. */
export function hasReportedLimits(snapshot: AgentRateLimitSnapshot): boolean {
	return snapshot.windows.length > 0 || snapshot.monthlyCredits != null || snapshot.creditsBalance != null;
}

/** The newest account snapshot that reported limits; limit-less readings are skipped
 *  so they cannot blank the header pill another account's limits feed. Kimi is polled,
 *  not used, so it feeds the pill only when no Claude or Codex reading exists. */
export function latestRateLimitSnapshot(report: AgentRateLimitsReport): AgentRateLimitSnapshot | null {
	let latest: AgentRateLimitSnapshot | null = null;
	let latestKimi: AgentRateLimitSnapshot | null = null;
	for (const snapshot of report.snapshots) {
		if (!hasReportedLimits(snapshot)) continue;
		const current = snapshot.source === "kimi" ? latestKimi : latest;
		if (current && rateLimitActivityAt(snapshot) <= rateLimitActivityAt(current)) continue;
		if (snapshot.source === "kimi") latestKimi = snapshot;
		else latest = snapshot;
	}
	return latest ?? latestKimi;
}

/**
 * The Claude login one screen is about: the dir its project pins when that pin is
 * in force, null for the default login and managed accounts. A screen with no
 * project in scope passes no scope and sees every login.
 */
export interface ClaudeLoginScope {
	configDir: string | null;
}

/** Drops Claude readings from logins outside `scope`; other agents are untouched. */
export function scopeRateLimitSnapshots(
	snapshots: AgentRateLimitSnapshot[],
	scope: ClaudeLoginScope | undefined,
): AgentRateLimitSnapshot[] {
	if (!scope) return snapshots;
	return snapshots.filter((s) => s.source !== "claude" || (s.configDir ?? null) === scope.configDir);
}

/** The most-used window within one account snapshot, of those whose use is known. */
export function worstSnapshotWindow(snapshot: AgentRateLimitSnapshot): RateLimitWindow | null {
	let worst: RateLimitWindow | null = null;
	for (const window of snapshot.windows) {
		if (window.expired) continue;
		if (!worst || window.usedPercent > worst.usedPercent) worst = window;
	}
	return worst;
}

/** Budget-style windows: no fixed length, so the pill only spells them out alone. */
export const BUDGET_WINDOW_IDS: ReadonlySet<string> = new Set(["monthly_credits", "spend_limit"]);

/** The windows the header pill spells out, shortest first ("5h 7% · 7d 55%").
 *  Monthly credits and spend limits only appear when the account has no timed window. */
export function headerPillWindows(snapshot: AgentRateLimitSnapshot): RateLimitWindow[] {
	const timed = snapshot.windows.filter((w) => !BUDGET_WINDOW_IDS.has(w.id));
	const primary = timed.filter((w) => !PILL_SECONDARY_WINDOW_IDS.has(w.id));
	return [...(primary.length ? primary : timed.length ? timed : snapshot.windows)].sort(
		(a, b) => (a.windowMinutes ?? Number.POSITIVE_INFINITY) - (b.windowMinutes ?? Number.POSITIVE_INFINITY),
	);
}

export function isUnlimitedRateLimitSnapshot(snapshot: AgentRateLimitSnapshot): boolean {
	return snapshot.creditsBalance?.trim().toLowerCase() === "unlimited";
}

function asRecord(v: unknown): Record<string, unknown> | null {
	return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asFiniteNumber(v: unknown): number | null {
	return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asNumeric(v: unknown): number | null {
	if (typeof v === "number" && Number.isFinite(v)) return v;
	if (typeof v === "string" && v.trim()) {
		const parsed = Number(v);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

/** Human label for a window id ("five_hour" → "5h", codex "primary" → by minutes). */
export function windowLabel(w: RateLimitWindow): string {
	switch (w.id) {
		case "five_hour":
			return "5h";
		case "seven_day":
			return "7d";
		case "monthly_credits":
			return "monthly credits";
		case "spend_limit":
			return "spend";
		case "monthly":
			return "1mo";
	}
	if (w.windowMinutes != null) {
		const mins = w.windowMinutes;
		if (mins >= 1440) return `${Math.round(mins / 1440)}d`;
		if (mins >= 60) return `${Math.round(mins / 60)}h`;
		return `${mins}m`;
	}
	return w.id;
}

/** Compact "time until reset" like "42m", "2h13m", "3d2h". Empty when unknown/past. */
export function formatResetDelta(resetsAt: number | null, nowMs: number): string {
	if (resetsAt == null) return "";
	const deltaMin = Math.round((resetsAt - nowMs) / 60000);
	if (deltaMin <= 0) return "";
	if (deltaMin < 60) return `${deltaMin}m`;
	const hours = Math.floor(deltaMin / 60);
	if (hours < 24) {
		const m = deltaMin % 60;
		return m > 0 ? `${hours}h${m}m` : `${hours}h`;
	}
	const days = Math.floor(hours / 24);
	const h = hours % 24;
	return h > 0 ? `${days}d${h}h` : `${days}d`;
}

function parseSpendPeriod(v: unknown): SpendLimit["period"] {
	return v === "daily" || v === "weekly" || v === "monthly" ? v : null;
}

/** Claude Code sends `rate_limits` only after a session's first API response, so a
 *  limit-less payload proves "this plan reports none" only once a response happened. */
function claudeSessionHasResponded(root: Record<string, unknown> | null): boolean {
	const cost = asRecord(root?.cost);
	return (asFiniteNumber(cost?.total_api_duration_ms) ?? 0) > 0 || (asFiniteNumber(cost?.total_cost_usd) ?? 0) > 0;
}

/**
 * Parse the Claude Code statusLine stdin payload into a snapshot.
 * A payload with no limit window after the session's first API response yields a
 * snapshot with no windows: the account is live but its plan reports no limits.
 * Null when nothing can be said — not JSON, or no response yet.
 */
export function parseClaudeStatusLinePayload(payload: unknown, capturedAt: number): AgentRateLimitSnapshot | null {
	const root = asRecord(payload);
	if (!root) return null;
	const rateLimits = asRecord(root.rate_limits) ?? {};

	const windows: RateLimitWindow[] = [];
	let spendLimit: SpendLimit | null = null;
	for (const id of [...CLAUDE_TIMED_WINDOW_IDS, "spend_limit"]) {
		const win = asRecord(rateLimits[id]);
		const usedPercent = asFiniteNumber(win?.used_percentage);
		if (win && usedPercent != null) {
			const resetsAtSec = asFiniteNumber(win.resets_at);
			windows.push({
				id,
				usedPercent,
				resetsAt: resetsAtSec != null ? resetsAtSec * 1000 : null,
				windowMinutes: id === "five_hour" ? 300 : id === "seven_day" ? 10080 : null,
			});
			if (id === "spend_limit") {
				spendLimit = {
					usedUsd: asFiniteNumber(win.used_usd),
					limitUsd: asFiniteNumber(win.limit_usd),
					period: parseSpendPeriod(win.period),
				};
			}
		}
	}
	if (windows.length === 0 && !claudeSessionHasResponded(root)) return null;
	return {
		source: "claude",
		capturedAt,
		activeAt: capturedAt,
		windows,
		creditsBalance: null,
		monthlyCredits: null,
		planType: null,
		...(spendLimit ? { spendLimit } : {}),
	};
}

/** Preserve unrelated payload fields and gateway spend details when persisting a merged reading. */
export function withClaudeUsageWindows(payload: unknown, windows: RateLimitWindow[]): unknown {
	const root = asRecord(payload);
	const limits = { ...asRecord(root?.rate_limits) };
	for (const window of windows) {
		if (!CLAUDE_TIMED_WINDOW_IDS.includes(window.id) || window.resetsAt == null) continue;
		const raw = asRecord(limits[window.id]);
		const resetsAt = window.resetsAt / 1000;
		if (raw?.used_percentage === window.usedPercent && raw.resets_at === resetsAt) continue;
		limits[window.id] = { ...raw, used_percentage: window.usedPercent, resets_at: resetsAt };
	}
	return { ...root, rate_limits: limits };
}

/**
 * Parse a Codex `rate_limits` object (from a `token_count` rollout event).
 * `eventAtMs` anchors relative `resets_in_seconds` values (older Codex versions);
 * newer versions send absolute `resets_at` unix seconds.
 * Returns null when neither a window nor credits info is present.
 */
export function parseCodexRateLimits(rateLimits: unknown, eventAtMs: number): AgentRateLimitSnapshot | null {
	const root = asRecord(rateLimits);
	if (!root) return null;

	const windows: RateLimitWindow[] = [];
	for (const id of ["primary", "secondary"]) {
		const win = asRecord(root[id]);
		const usedPercent = asFiniteNumber(win?.used_percent);
		if (win && usedPercent != null) {
			const resetsAtSec = asFiniteNumber(win.resets_at);
			const resetsInSec = asFiniteNumber(win.resets_in_seconds);
			windows.push({
				id,
				usedPercent,
				resetsAt: resetsAtSec != null ? resetsAtSec * 1000 : resetsInSec != null ? eventAtMs + resetsInSec * 1000 : null,
				windowMinutes: asFiniteNumber(win.window_minutes),
			});
		}
	}

	const credits = asRecord(root.credits);
	let creditsBalance: string | null = null;
	if (credits && credits.has_credits === true) {
		creditsBalance = credits.unlimited === true ? "unlimited" : credits.balance != null ? String(credits.balance) : null;
	}

	const planType = typeof root.plan_type === "string" ? root.plan_type : null;
	if (windows.length === 0 && creditsBalance == null) return null;
	return { source: "codex", capturedAt: eventAtMs, activeAt: eventAtMs, windows, creditsBalance, monthlyCredits: null, planType };
}

/** Parse the camelCase rateLimits object returned by Codex app-server. */
export function parseCodexAppServerRateLimits(rateLimits: unknown, capturedAt: number): AgentRateLimitSnapshot | null {
	const root = asRecord(rateLimits);
	if (!root) return null;

	const windows: RateLimitWindow[] = [];
	for (const id of ["primary", "secondary"]) {
		const win = asRecord(root[id]);
		const usedPercent = asFiniteNumber(win?.usedPercent);
		if (win && usedPercent != null) {
			const resetsAtSec = asFiniteNumber(win.resetsAt);
			windows.push({
				id,
				usedPercent,
				resetsAt: resetsAtSec != null ? resetsAtSec * 1000 : null,
				windowMinutes: asFiniteNumber(win.windowDurationMins),
			});
		}
	}

	const credits = asRecord(root.credits);
	let creditsBalance: string | null = null;
	if (credits?.hasCredits === true) {
		creditsBalance = credits.unlimited === true ? "unlimited" : credits.balance != null ? String(credits.balance) : null;
	}

	const individual = asRecord(root.individualLimit);
	const limit = asNumeric(individual?.limit);
	const used = asNumeric(individual?.used);
	const reportedRemaining = asFiniteNumber(individual?.remainingPercent);
	let monthlyCredits: MonthlyCreditLimit | null = null;
	if (limit != null && limit > 0 && used != null && used >= 0) {
		const remainingPercent = reportedRemaining ?? Math.max(0, 100 - (used / limit) * 100);
		const resetsAtSec = asFiniteNumber(individual?.resetsAt);
		monthlyCredits = {
			limit,
			used,
			remainingPercent,
			resetsAt: resetsAtSec != null ? resetsAtSec * 1000 : null,
		};
		windows.push({
			id: "monthly_credits",
			usedPercent: Math.max(0, 100 - remainingPercent),
			resetsAt: monthlyCredits.resetsAt,
			windowMinutes: null,
		});
	}

	const planType = typeof root.planType === "string" ? root.planType : null;
	if (windows.length === 0 && creditsBalance == null) return null;
	return { source: "codex", capturedAt, activeAt: capturedAt, windows, creditsBalance, monthlyCredits, planType };
}

function parseKimiReset(v: unknown): number | null {
	const ms = typeof v === "string" ? Date.parse(v) : NaN;
	return Number.isFinite(ms) ? ms : null;
}

/** One `usages.<key>` entry: `used_ratio` (0–1) and an ISO `reset_time`. */
function kimiUsageWindow(entry: unknown, id: string, windowMinutes: number | null): RateLimitWindow | null {
	const record = asRecord(entry);
	const ratio = asNumeric(record?.used_ratio);
	if (!record || ratio == null) return null;
	return { id, usedPercent: ratio * 100, resetsAt: parseKimiReset(record.reset_time), windowMinutes };
}

/** The 5-hour window from the `limits[]` list, for responses without `usages.limit_5h`. */
function kimiLimitsFiveHour(limits: unknown): RateLimitWindow | null {
	if (!Array.isArray(limits)) return null;
	for (const item of limits) {
		const entry = asRecord(item);
		const window = asRecord(entry?.window);
		if (asNumeric(window?.duration) !== 300 || window?.timeUnit !== "TIME_UNIT_MINUTE") continue;
		const detail = asRecord(entry?.detail);
		const limit = asNumeric(detail?.limit);
		const used = asNumeric(detail?.used);
		if (limit == null || limit <= 0 || used == null) continue;
		return { id: "five_hour", usedPercent: (used / limit) * 100, resetsAt: parseKimiReset(detail?.resetTime), windowMinutes: 300 };
	}
	return null;
}

/** The usage endpoint under a Kimi Code base URL (one `/v1`, never doubled); null for an invalid URL. */
export function kimiUsageUrl(baseUrl: string): URL | null {
	try {
		// One `/v1` normaliser for both the proxy config and this poller, so they cannot drift.
		const url = new URL(sidecarBaseUrl(baseUrl));
		url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/usages`;
		return url;
	} catch {
		return null;
	}
}

/**
 * Parse the undocumented Kimi Code `GET /v1/usages` response: a 5-hour window
 * (`usages.limit_5h`, else the 300-minute `limits[]` entry) and a monthly one
 * (`usages.limit_month_total`). Null when neither is present.
 */
export function parseKimiUsage(payload: unknown, capturedAt: number): AgentRateLimitSnapshot | null {
	const root = asRecord(payload);
	if (!root) return null;
	const usages = asRecord(root.usages);
	const windows = [
		kimiUsageWindow(usages?.limit_5h, "five_hour", 300) ?? kimiLimitsFiveHour(root.limits),
		kimiUsageWindow(usages?.limit_month_total, "monthly", null),
	].filter((w): w is RateLimitWindow => w != null);
	if (windows.length === 0) return null;
	return { source: "kimi", capturedAt, activeAt: capturedAt, windows, creditsBalance: null, monthlyCredits: null, planType: null };
}

/** What `dev3 statusline agy` stores per account; the quota stays as agy sent it. */
export interface AgyQuotaDump {
	capturedAt: number;
	email: string | null;
	planTier: string | null;
	quota: unknown;
}

/** The quota buckets agy reports, in display order, with their window length. `3p` is the
 *  third-party models inside agy (Claude, GPT-OSS). Any other bucket id follows them. */
const AGY_BUCKETS: ReadonlyArray<{ id: string; minutes: number }> = [
	{ id: "gemini-5h", minutes: 300 },
	{ id: "gemini-weekly", minutes: 10080 },
	{ id: "3p-5h", minutes: 300 },
	{ id: "3p-weekly", minutes: 10080 },
];

/** Windows the header pill leaves to the panel: the other models' limits, which would double its length. */
const PILL_SECONDARY_WINDOW_IDS: ReadonlySet<string> = new Set(["3p-5h", "3p-weekly"]);

/**
 * Parse an agy quota dump into a snapshot with one window per live bucket. A bucket
 * reporting `remaining_fraction` becomes a window (used = 1 - remaining); a
 * `disabled` one is skipped, and so is one reporting only `remaining_amount`: a
 * window carries a percentage, and an amount has no total to take one from.
 * Null when no bucket qualifies.
 */
export function parseAgyQuotaDump(dump: AgyQuotaDump, accountKey: string): AgentRateLimitSnapshot | null {
	const quota = asRecord(dump.quota);
	if (!quota) return null;
	const windows: RateLimitWindow[] = [];
	for (const [id, raw] of Object.entries(quota)) {
		const bucket = asRecord(raw);
		const fraction = asFiniteNumber(bucket?.remaining_fraction);
		if (!bucket || bucket.disabled === true || fraction == null) continue;
		const resetTime = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
		const resetsIn = asFiniteNumber(bucket.reset_in_seconds);
		windows.push({
			id,
			usedPercent: Math.max(0, Math.min(100, Math.round((1 - fraction) * 100))),
			resetsAt: Number.isFinite(resetTime) ? resetTime : resetsIn != null ? dump.capturedAt + resetsIn * 1000 : null,
			windowMinutes: AGY_BUCKETS.find((known) => known.id === id)?.minutes ?? null,
		});
	}
	if (windows.length === 0) return null;
	const rank = (id: string) => {
		const index = AGY_BUCKETS.findIndex((known) => known.id === id);
		return index === -1 ? AGY_BUCKETS.length : index;
	};
	windows.sort((a, b) => rank(a.id) - rank(b.id)); // stable: unknown buckets keep agy's order
	return {
		source: "agy",
		accountId: accountKey,
		...(dump.email ? { accountLabel: dump.email } : {}),
		capturedAt: dump.capturedAt,
		activeAt: dump.capturedAt,
		windows,
		creditsBalance: null,
		monthlyCredits: null,
		planType: dump.planTier,
	};
}

/** Merge a fresh app-server snapshot over the rollout fallback without losing rollout-only windows. */
export function mergeCodexRateLimitSnapshots(
	rollout: AgentRateLimitSnapshot | null,
	live: AgentRateLimitSnapshot | null,
): AgentRateLimitSnapshot | null {
	if (!live) return rollout;
	if (!rollout) return live;
	const windows = new Map<string, RateLimitWindow>();
	for (const window of rollout.windows) windows.set(window.id, window);
	for (const window of live.windows) windows.set(window.id, window);
	return {
		source: "codex",
		accountId: live.accountId ?? rollout.accountId,
		capturedAt: live.capturedAt,
		activeAt: rollout.activeAt ?? rollout.capturedAt,
		windows: [...windows.values()],
		creditsBalance: live.creditsBalance ?? rollout.creditsBalance,
		monthlyCredits: live.monthlyCredits,
		planType: live.planType ?? rollout.planType,
	};
}

/**
 * Scan Codex rollout JSONL lines (oldest→newest) and return the snapshot from
 * the LAST `token_count` event carrying rate-limit info.
 */
export function extractCodexSnapshotFromRolloutLines(lines: string[]): AgentRateLimitSnapshot | null {
	for (let i = lines.length - 1; i >= 0; i--) {
		const line = lines[i];
		if (!line || !line.includes('"rate_limits"')) continue;
		try {
			const entry = asRecord(JSON.parse(line));
			const payload = asRecord(entry?.payload);
			const rateLimits = payload?.rate_limits;
			if (!rateLimits) continue;
			const ts = typeof entry?.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
			const snapshot = parseCodexRateLimits(rateLimits, Number.isFinite(ts) ? ts : 0);
			if (snapshot) return snapshot;
		} catch {
			// torn/partial line at a read boundary — keep scanning backwards
		}
	}
	return null;
}

/** The single most-constrained window across all snapshots. */
export function worstWindow(report: AgentRateLimitsReport): { source: RateLimitSource; window: RateLimitWindow } | null {
	let worst: { source: RateLimitSource; window: RateLimitWindow } | null = null;
	for (const snap of report.snapshots) {
		if (snap.source === "kimi") continue;
		for (const win of snap.windows) {
			if (!worst || win.usedPercent > worst.window.usedPercent) {
				worst = { source: snap.source, window: win };
			}
		}
	}
	return worst;
}

const ANSI_DIM = "\x1b[90m";
const ANSI_WARN = "\x1b[33m";
const ANSI_DANGER = "\x1b[31m";
const ANSI_RESET = "\x1b[0m";

/** What `dev3 statusline` adds after the user's own Claude statusLine; `hidden` still records usage. */
export type StatusLineSegmentMode = "usage" | "account" | "hidden";

/**
 * Render the dev3 statusLine segment for a Claude snapshot, e.g.
 * "5h 12% ↻2h13m · 7d 81% ↻3d2h" — dim below the warn threshold, yellow ≥80%,
 * red ≥95%. Returns "" when there is nothing to show.
 */
export function formatStatusLineSegment(snapshot: AgentRateLimitSnapshot | null, nowMs: number): string {
	if (!snapshot || snapshot.windows.length === 0) return "";
	const parts = snapshot.windows.map((w) => {
		const color = w.usedPercent >= RATE_LIMIT_DANGER_PERCENT ? ANSI_DANGER : w.usedPercent >= RATE_LIMIT_WARN_PERCENT ? ANSI_WARN : ANSI_DIM;
		const reset = formatResetDelta(w.resetsAt, nowMs);
		return `${color}${windowLabel(w)} ${Math.round(w.usedPercent)}%${reset ? ` ↻${reset}` : ""}${ANSI_RESET}`;
	});
	return parts.join(`${ANSI_DIM} · ${ANSI_RESET}`);
}
