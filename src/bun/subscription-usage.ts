/**
 * The one place account usage is asked of. A subscription can be signed in to a terminal agent and to dev3 Agent, and each learns of
 * its limits only from its own replies. Here the freshest known figure of every window goes to both.
 * Logins are joined by the subscription's own ids: one person can hold several under one email. "Sign in with ChatGPT" names no ids, so
 * it alone reads by email, and only while that email has one known workspace (decisions/2026/12/29/chatgpt-sign-in-reads-limits-by-email.md).
 * The files each side writes stay its own. The keys stay in this process. See decisions/2026/12/28/one-usage-figure-per-subscription.md.
 */
import { type HarnessUsageReading, spentUntil } from "../shared/harness-usage";
import { type AgentRateLimitSnapshot, BUDGET_WINDOW_IDS, hasReportedLimits, isRateLimitSnapshotRecent, isUnlimitedRateLimitSnapshot, rateLimitActivityAt, rateLimitLoginKey, type RateLimitWindow, windowResetAt, withElapsedResets } from "../shared/rate-limits";
import { readAllAccountLimits } from "./harness/account-limits";
import { defaultHarnessAccountsRoot, harnessSubscriptionKeys, readHarnessSignIns, registeredHarnessAccountIds } from "./harness/accounts";
import { harnessAccountRefusedUntil, harnessLimitRefusedUntil } from "./harness/usage-readings";

export interface LoginUsage {
	login: Pick<AgentRateLimitSnapshot, "source" | "accountId" | "configDir" | "providerId">;
	/** Null when the provider's ids are not known: then the login is joined with nothing. */
	subscription: string | null;
	/** What this login itself reported; null when it never did, or not lately. */
	own: AgentRateLimitSnapshot | null;
	/** A Codex login's email: which workspaces an email is known to have. */
	email?: string | null;
	/** `subscription` is the only one known for its email, not one its ids prove: it reads the others' figures and never gives its own. */
	assumed?: true;
}

/** The timed windows of a subscription. A Codex login's credits are its person's too (`creditsOf`); Claude's spend limit stays with the gateway login that reported it. */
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

/** Who last said what credits the subscription has. Only a Codex terminal is told, and its key names the person and the workspace the credits are for. */
function creditsOf(members: AgentRateLimitSnapshot[]): AgentRateLimitSnapshot | null {
	const told = members.filter((member) => member.source === "codex" && (member.creditsBalance !== null || member.monthlyCredits !== null));
	return told.length ? told.reduce((a, b) => (b.capturedAt > a.capturedAt ? b : a)) : null;
}

/** Each login with the freshest figures of its subscription. A login without figures of its own gets a reading only from a recent one. */
export function joinSubscriptionUsage(logins: LoginUsage[], now: number): AgentRateLimitSnapshot[] {
	const keyOf = ({ login, subscription }: LoginUsage) => (subscription === null ? null : `${login.source}:${subscription}`);
	const groups = new Map<string, AgentRateLimitSnapshot[]>();
	for (const each of logins) {
		const key = keyOf(each);
		if (key && each.own && !each.assumed) groups.set(key, [...(groups.get(key) ?? []), each.own]);
	}
	return logins.flatMap((each) => {
		const { login, own } = each;
		const members = groups.get(keyOf(each) ?? "") ?? [];
		if (members.every((member) => member === own)) return own ? [own] : [];
		const credits = creditsOf(members);
		const budgets = credits ? credits.windows.map((window) => ({ ...window, measuredAt: credits.capturedAt })) : (own?.windows ?? []);
		const timed = freshestWindows(members, now);
		const windows = [...timed, ...budgets.filter(({ id }) => !SHARED_WINDOWS.has(id))];
		if (timed.length === 0 && !credits) return own ? [own] : [];
		const joined: AgentRateLimitSnapshot = {
			...(own ?? { ...login, creditsBalance: null, monthlyCredits: null, planType: null }),
			...(credits ? { creditsBalance: credits.creditsBalance, monthlyCredits: credits.monthlyCredits, planType: own?.planType ?? credits.planType } : {}),
			capturedAt: timed.length ? capturedAtOf(timed, now) : credits!.capturedAt,
			activeAt: Math.max(...members.map(rateLimitActivityAt)),
			windows,
			...(each.assumed ? { assumed: true as const } : {}),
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
 * The subscription of a "Sign in with ChatGPT", which names no workspace: that of the one workspace known for its email. Null with
 * none or several known, with a login whose workspace is not known, and before the terminals' logins were read.
 */
function subscriptionByEmail(root: string, accountIds: readonly string[]): (accountId: string) => string | null {
	const emailOf = (id: string, provider: string) => readHarnessSignIns(root, id).find((signIn) => signIn.provider === provider && signIn.type === "oauth")?.email?.toLowerCase();
	const known = [
		...terminalLogins.filter(({ login }) => login.source === "codex").map(({ email, subscription }) => ({ email: email?.toLowerCase(), subscription })),
		...accountIds.map((id) => ({ email: emailOf(id, "openai-codex"), subscription: harnessSubscriptionKeys(root, id)["openai-codex"] ?? null })),
	];
	return (accountId) => {
		const email = terminalLogins.length ? emailOf(accountId, "openai") : undefined;
		const mine = email ? [...new Set(known.filter((each) => each.email === email).map(({ subscription }) => subscription))] : [];
		return mine.length === 1 ? mine[0] : null;
	};
}

/**
 * Every login with the freshest figures of its subscription: the one answer behind each screen and each Auto.
 * `own`: dev3 Agent's readings at any age; `accountIds`: all its accounts, so one without a reading gets a terminal agent's.
 */
export function accountUsage(own: AgentRateLimitSnapshot[], accountIds: readonly string[], now: number, root: string): { terminal: AgentRateLimitSnapshot[]; dev3Agent: AgentRateLimitSnapshot[] } {
	const read = new Set(own.map((snapshot) => rateLimitLoginKey(snapshot)));
	const byEmail = subscriptionByEmail(root, accountIds);
	const dev3: LoginUsage[] = own.map((snapshot) => {
		const subscription = harnessSubscriptionKeys(root, snapshot.accountId!)[snapshot.providerId!] ?? null;
		// Limits it reported itself always stand.
		const assumed = subscription === null && snapshot.providerId === "openai" && !hasReportedLimits(snapshot) ? byEmail(snapshot.accountId!) : null;
		return { login: snapshot, subscription: subscription ?? assumed, own: snapshot, ...(assumed ? { assumed: true as const } : {}) };
	});
	for (const accountId of accountIds) {
		const unread = { source: "codex" as const, accountId, providerId: "openai" };
		const assumed = read.has(rateLimitLoginKey(unread)) ? null : byEmail(accountId);
		if (assumed) dev3.push({ login: unread, subscription: assumed, own: null, assumed: true });
		for (const [providerId, subscription] of Object.entries(harnessSubscriptionKeys(root, accountId))) {
			const login = { source: providerId === "anthropic" ? "claude" as const : "codex" as const, accountId, providerId };
			if (!read.has(rateLimitLoginKey(login))) dev3.push({ login, subscription, own: null });
		}
	}
	const joined = joinSubscriptionUsage([...terminalLogins, ...dev3], now).map((snapshot) => withElapsedResets(snapshot, now));
	const mine = new Set(dev3.map(({ login }) => rateLimitLoginKey(login)));
	const isDev3 = (snapshot: AgentRateLimitSnapshot) => mine.has(rateLimitLoginKey(snapshot));
	const inTerminals = new Set(terminalLogins.flatMap(({ login, subscription }) => (subscription === null ? [] : [`${login.source}:${subscription}`])));
	const shared = new Set(dev3.flatMap(({ login, subscription }) => (inTerminals.has(`${login.source}:${subscription}`) ? [rateLimitLoginKey(login)] : [])));
	return {
		terminal: joined.filter((snapshot) => !isDev3(snapshot)),
		dev3Agent: joined.filter(isDev3).map((snapshot) => (shared.has(rateLimitLoginKey(snapshot)) ? { ...snapshot, inTerminal: true as const } : snapshot)),
	};
}

/** The freshest known plan limits of the subscription behind a dev3 Agent sign-in, whoever measured them; null when nobody did. Credits are no plan limit. */
export function subscriptionReading(accountId: string, provider: string, now: number = Date.now(), root: string = defaultHarnessAccountsRoot()): HarnessUsageReading | null {
	const { dev3Agent } = accountUsage(readAllAccountLimits(root), registeredHarnessAccountIds(root), now, root);
	const known = dev3Agent.find((snapshot) => snapshot.accountId === accountId && snapshot.providerId === provider);
	if (!known) return null;
	const windows = known.windows.filter(({ id }) => !BUDGET_WINDOW_IDS.has(id));
	const unlimited = isUnlimitedRateLimitSnapshot(known);
	return windows.length || unlimited ? { capturedAt: known.capturedAt, windows, ...(unlimited ? { unlimited: true as const } : {}) } : null;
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
