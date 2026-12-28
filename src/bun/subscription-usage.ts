/**
 * The one place account usage is asked of. A subscription can be signed in to a terminal agent and to dev3 Agent, and each learns of
 * its limits only from its own replies. Here the freshest known figure of every window goes to both.
 * Logins are joined by the subscription's own ids only, never by an email: one person can hold several subscriptions.
 * The files each side writes stay its own. The keys stay in this process. See decisions/2026/12/28/one-usage-figure-per-subscription.md.
 */
import { type HarnessUsageReading, spentUntil } from "../shared/harness-usage";
import { type AgentRateLimitSnapshot, isRateLimitSnapshotRecent, rateLimitActivityAt, rateLimitLoginKey, type RateLimitWindow, windowResetAt, withElapsedResets } from "../shared/rate-limits";
import { readAllAccountLimits } from "./harness/account-limits";
import { defaultHarnessAccountsRoot, harnessSubscriptionKeys, registeredHarnessAccountIds } from "./harness/accounts";
import { harnessAccountRefusedUntil, harnessLimitRefusedUntil } from "./harness/usage-readings";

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

/**
 * Every login with the freshest figures of its subscription: the one answer behind each screen and each Auto.
 * `own`: dev3 Agent's readings at any age; `accountIds`: its accounts, so one without a reading gets a terminal agent's.
 */
export function accountUsage(own: AgentRateLimitSnapshot[], accountIds: readonly string[], now: number, root: string): { terminal: AgentRateLimitSnapshot[]; dev3Agent: AgentRateLimitSnapshot[] } {
	const read = new Set(own.map((snapshot) => rateLimitLoginKey(snapshot)));
	const dev3: LoginUsage[] = own.map((snapshot) => ({ login: snapshot, subscription: harnessSubscriptionKeys(root, snapshot.accountId!)[snapshot.providerId!] ?? null, own: snapshot }));
	for (const accountId of accountIds) {
		for (const [providerId, subscription] of Object.entries(harnessSubscriptionKeys(root, accountId))) {
			const login = { source: providerId === "anthropic" ? "claude" as const : "codex" as const, accountId, providerId };
			if (!read.has(rateLimitLoginKey(login))) dev3.push({ login, subscription, own: null });
		}
	}
	const joined = joinSubscriptionUsage([...terminalLogins, ...dev3], now).map((snapshot) => withElapsedResets(snapshot, now));
	const mine = new Set(dev3.map(({ login }) => rateLimitLoginKey(login)));
	const isDev3 = (snapshot: AgentRateLimitSnapshot) => mine.has(rateLimitLoginKey(snapshot));
	return { terminal: joined.filter((snapshot) => !isDev3(snapshot)), dev3Agent: joined.filter(isDev3) };
}

/** The freshest known limits of the subscription behind a dev3 Agent sign-in, whoever measured them; null when nobody did. */
export function subscriptionReading(accountId: string, provider: string, now: number = Date.now(), root: string = defaultHarnessAccountsRoot()): HarnessUsageReading | null {
	const { dev3Agent } = accountUsage(readAllAccountLimits(root), [accountId], now, root);
	const known = dev3Agent.find((snapshot) => snapshot.accountId === accountId && snapshot.providerId === provider);
	return known?.windows.length ? { capturedAt: known.capturedAt, windows: known.windows } : null;
}

/** Until when a provider said, to any dev3 Agent account signed in to it, that a subscription is spent; null when it did not. */
export function subscriptionRefusedUntil(source: string, subscription: string, now: number, root: string = defaultHarnessAccountsRoot()): number | null {
	const until = registeredHarnessAccountIds(root).flatMap((id) => Object.entries(harnessSubscriptionKeys(root, id)).flatMap(([provider, key]) =>
		(key === subscription && (provider === "anthropic" ? "claude" : "codex") === source ? [harnessLimitRefusedUntil(id, provider, now) ?? 0] : [])));
	return Math.max(0, ...until) || null;
}

/** Until when a subscription is known to be out, by its last reading or a refusal; null when nothing says so. */
export function harnessAccountSpentUntil(accountId: string, provider: string, now: number = Date.now()): number | null {
	const known = subscriptionReading(accountId, provider, now);
	const until = Math.max((known && spentUntil(known, now)) ?? 0, harnessAccountRefusedUntil(accountId, provider, now) ?? 0);
	return until || null;
}
