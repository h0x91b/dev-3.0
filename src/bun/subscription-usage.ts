/**
 * One subscription, one figure. A subscription can be signed in to a terminal agent and to dev3 Agent, and each learns of
 * its limits only from its own replies. Here the freshest known figure of every window goes to both.
 * Logins are joined by the subscription's own ids only, never by an email: one person can hold several subscriptions.
 * The keys stay in this process. See decisions/2026/12/28/one-usage-figure-per-subscription.md.
 */
import type { HarnessUsageReading } from "../shared/harness-usage";
import { type AgentRateLimitSnapshot, isRateLimitSnapshotRecent, rateLimitActivityAt, type RateLimitWindow, windowResetAt } from "../shared/rate-limits";

export interface LoginUsage {
	login: Pick<AgentRateLimitSnapshot, "source" | "accountId" | "configDir" | "providerId">;
	/** Null when the provider's ids are not known: then the login is joined with nothing. */
	subscription: string | null;
	/** What this login itself reported; null when it never did, or not lately. */
	own: AgentRateLimitSnapshot | null;
}

/** The windows that belong to the subscription, not to one way of reading it: credits and spend stay with who reported them. */
const SHARED_WINDOWS: ReadonlySet<string> = new Set(["five_hour", "seven_day", "primary", "secondary"]);

interface Candidate {
	window: RateLimitWindow;
	at: number;
	/** `at` is when the provider said it. Without, it is when an idle Claude Code session may have repeated an old number. */
	proven: boolean;
}

const measured = (snapshot: AgentRateLimitSnapshot, id: string): Candidate[] => {
	const window = snapshot.windows.find((each) => each.id === id);
	const proven = snapshot.source !== "claude" || snapshot.providerId !== undefined || window?.measuredAt !== undefined;
	return window ? [{ window, at: window.measuredAt ?? snapshot.capturedAt, proven }] : [];
};

/** Of each window the newest measurement, whoever took it. One that has reset since stands only where no other is still open. */
export function freshestWindows(snapshots: AgentRateLimitSnapshot[], now: number): RateLimitWindow[] {
	const ids = new Set(snapshots.flatMap((snapshot) => snapshot.windows.map(({ id }) => id)).filter((id) => SHARED_WINDOWS.has(id)));
	const windows = [...ids].map((id) => {
		const all = snapshots.flatMap((snapshot) => measured(snapshot, id));
		const isOpen = ({ window, at }: Candidate) => (windowResetAt(window, at) ?? Number.POSITIVE_INFINITY) > now;
		const rank = (candidate: Candidate) => [Number(isOpen(candidate)), Number(candidate.proven), candidate.at];
		const best = all.reduce((a, b) => {
			const [first, second] = [rank(a), rank(b)];
			const differs = first.findIndex((value, index) => value !== second[index]);
			return differs !== -1 && second[differs] > first[differs] ? b : a;
		});
		return { ...best.window, measuredAt: best.at };
	});
	return windows.sort((a, b) => (a.windowMinutes ?? 0) - (b.windowMinutes ?? 0));
}

/** The age of the oldest figure still in force, so an age shown for all of them is never too fresh. */
function capturedAtOf(windows: RateLimitWindow[], now: number): number {
	const open = windows.filter((window) => (windowResetAt(window, window.measuredAt!) ?? Number.POSITIVE_INFINITY) > now);
	return open.length ? Math.min(...open.map((window) => window.measuredAt!)) : Math.max(...windows.map((window) => window.measuredAt!));
}

/** Each login with the freshest figures of its subscription. A login without figures of its own gets a reading only from a recent one. */
export function joinSubscriptionUsage(logins: LoginUsage[], now: number): AgentRateLimitSnapshot[] {
	const keyOf = ({ login, subscription }: LoginUsage) => (subscription === null ? null : `${login.source}:${subscription}`);
	const groups = new Map<string, AgentRateLimitSnapshot[]>();
	for (const each of logins) {
		const key = keyOf(each);
		if (key && each.own) groups.set(key, [...(groups.get(key) ?? []), each.own]);
	}
	return logins.flatMap((each) => {
		const { login, own } = each;
		const members = groups.get(keyOf(each) ?? "") ?? [];
		if (members.every((member) => member === own)) return own ? [own] : [];
		const windows = freshestWindows(members, now);
		if (windows.length === 0) return own ? [own] : [];
		const joined: AgentRateLimitSnapshot = {
			...(own ?? { ...login, creditsBalance: null, monthlyCredits: null, planType: null }),
			capturedAt: capturedAtOf(windows, now),
			activeAt: Math.max(...members.map(rateLimitActivityAt)),
			windows: [...windows, ...(own?.windows ?? []).filter(({ id }) => !SHARED_WINDOWS.has(id))],
		};
		return own || isRateLimitSnapshotRecent(joined, now) ? [joined] : [];
	});
}

let terminalLogins: readonly LoginUsage[] = [];

/** What the terminal agents' logins last reported, from the rate-limit poll. */
export function noteTerminalUsage(logins: readonly LoginUsage[]): void {
	terminalLogins = logins;
}

export function terminalUsage(): readonly LoginUsage[] {
	return terminalLogins;
}

/** A dev3 Agent sign-in's own reading, with the newer figures a terminal agent got on the same subscription. */
export function withTerminalUsage(own: HarnessUsageReading | null, provider: string, subscription: string | undefined, now: number): HarnessUsageReading | null {
	const source = provider === "anthropic" ? "claude" as const : "codex" as const;
	const known = subscription ? terminalLogins.flatMap((each) => (each.login.source === source && each.subscription === subscription && each.own ? [each.own] : [])) : [];
	if (known.length === 0) return own;
	const mine = own ? [{ source, providerId: provider, creditsBalance: null, monthlyCredits: null, planType: null, ...own }] : [];
	const windows = freshestWindows([...mine, ...known], now);
	return windows.length ? { capturedAt: capturedAtOf(windows, now), windows } : own;
}
