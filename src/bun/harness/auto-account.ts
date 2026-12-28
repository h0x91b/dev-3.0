/**
 * "Auto" for dev3 accounts: which subscription runs a model, from the freshest limits known of each: its own replies', or a terminal agent's on the same subscription.
 * It never takes an API key, never another model or provider, and never an account that was never measured while there
 * is a choice. A reading counts at any age: a window past its reset is free, one before it keeps its last value. Rules and why: decisions/2026/12/23/dev3-auto-account-by-usage.md.
 */
import { type AccountPickReason, type AccountReservation, ROUTING_PARAMS, routeAccount } from "../../shared/account-routing";
import { harnessProviderName, isSubscriptionSignIn } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelOption } from "../../shared/harness-conversation";
import { currentWindows, type HarnessAutoAccount, type HarnessAutoPick, type HarnessAutoPreview, type HarnessAutoRefusal, type HarnessAutoRequest, type HarnessUsageReading, lastMeasuredAt, spentUntil, withKnownResets } from "../../shared/harness-usage";
import { harnessComposerAccounts } from "./accounts";
import { subscriptionReading } from "../subscription-usage";
import { harnessAccountRefusedUntil } from "./usage-readings";

export { isHarnessAccountRefused, noteHarnessAccountRefused } from "./usage-readings";

export interface HarnessAutoDeps {
	accounts: () => Promise<{ accounts: HarnessComposerAccount[] }>;
	models: (accountId: string) => Promise<HarnessModelOption[]>;
	reading: (accountId: string, provider: string) => HarnessUsageReading | null;
	now: () => number;
}

const defaultDeps: HarnessAutoDeps = {
	accounts: async () => harnessComposerAccounts(),
	models: async (accountId) => (await import("../rpc-handlers/harness-conversation")).harnessConversationHandlers.listHarnessModels({ accountId }),
	reading: (accountId, provider) => subscriptionReading(accountId, provider),
	now: () => Date.now(),
};
let deps = defaultDeps;

/** Launches that have started and not yet shown in a reading, so a burst does not land on one account. */
let reservations: (AccountReservation & { key: string; provider: string })[] = [];
const cooling = new Map<string, Set<string>>();

export function _setHarnessAutoDeps(overrides: Partial<HarnessAutoDeps>): void {
	deps = { ...defaultDeps, ...overrides };
	reservations = [];
	cooling.clear();
}

type Candidates = { subscriptions: HarnessComposerAccount[]; candidates: HarnessComposerAccount[]; unread: number };

const serves = (option: HarnessModelOption, request: HarnessAutoRequest) =>
	option.provider === request.model.provider && option.id === request.model.id && !option.unlisted && (!option.unconfirmed || request.takeUnconfirmed)
	&& (!request.thinkingLevel || (option.thinkingLevels ?? ["off"]).some((level) => level === request.thinkingLevel));

async function candidatesFor(request: HarnessAutoRequest): Promise<Candidates> {
	const { provider } = request.model;
	const subscriptions = (await deps.accounts()).accounts.filter((account) => account.signIns?.some((signIn) => signIn.provider === provider && isSubscriptionSignIn(provider, signIn.type)));
	const lists = await Promise.all(subscriptions.map((account) => deps.models(account.id).catch(() => null)));
	return {
		subscriptions,
		candidates: subscriptions.filter((_, i) => lists[i]?.some((option) => serves(option, request))),
		// A list nobody could read, or could not confirm, is no answer either way.
		unread: lists.filter((list) => list === null || list.some((option) => option.unconfirmed && !request.takeUnconfirmed && option.provider === provider && option.id === request.model.id)).length,
	};
}

interface Weighed {
	account: HarnessComposerAccount;
	reading: HarnessUsageReading | null;
	outUntil: number | null;
}

function weigh(account: HarnessComposerAccount, provider: string, now: number): Weighed {
	const reading = deps.reading(account.id, provider);
	const spent = reading && spentUntil(reading, now);
	const refused = harnessAccountRefusedUntil(account.id, provider, now);
	const outUntil = spent || refused ? Math.max(spent ?? 0, refused ?? 0) : null;
	return { account, reading, outUntil };
}

const shown = ({ account, reading, outUntil }: Weighed, state: HarnessAutoAccount["state"], resetsAt: number | null, now: number): HarnessAutoAccount => ({
	accountId: account.id,
	state,
	windows: reading ? currentWindows(reading, now) : [],
	capturedAt: reading?.capturedAt ?? null,
	resetsAt: outUntil ?? resetsAt,
});

const at = (ms: number) => new Date(ms).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function refusal(why: HarnessAutoRefusal, request: HarnessAutoRequest, earliestResetAt: number | null = null): Extract<HarnessAutoPick, { ok: false }> {
	const name = `${harnessProviderName(request.model.provider)} subscription`;
	const messages: Record<HarnessAutoRefusal, string> = {
		"no-account": `Auto found no ${name} that runs ${request.model.id} with these settings. Pick another account or model.`,
		limits: `Every ${name} Auto may use for ${request.model.id} is at its limit${earliestResetAt ? ` until ${at(earliestResetAt)}` : ""}. Pick an account yourself or start later.`,
		"no-reading": `Auto never measured a ${name} with room for ${request.model.id}, and it does not guess. Pick an account for this launch.`,
		"unread-models": `Auto could not read which models your ${name} accounts serve. Try again or pick an account.`,
	};
	return { ok: false, why, earliestResetAt, message: messages[why] };
}

/** The decision, with nothing awaited in it: launches that start together each see what the one before reserved. */
function decide(request: HarnessAutoRequest, { subscriptions, candidates, unread }: Candidates, reservationKey: string | null): HarnessAutoPreview {
	const { provider } = request.model;
	const now = deps.now();
	const weighed = candidates.map((account) => weigh(account, provider, now));
	if (weighed.length === 0) return { ...refusal(subscriptions.length && unread ? "unread-models" : "no-account", request), accounts: [] };
	const reserve = (accountId: string) => {
		if (reservationKey !== null) reservations.push({ key: reservationKey, provider, accountId, at: now, short: ROUTING_PARAMS.reserveShort, weekly: ROUTING_PARAMS.reserveWeekly });
	};
	const pick = (account: HarnessComposerAccount, reason: AccountPickReason, basis: "usage" | "only", accounts: HarnessAutoAccount[]): HarnessAutoPreview => {
		reserve(account.id);
		return { ok: true, accountId: account.id, label: account.label, reason, basis, accounts };
	};
	const earliest = (accounts: HarnessAutoAccount[]) => {
		const resets = accounts.flatMap((account) => (account.state === "full" && account.resetsAt ? [account.resetsAt] : []));
		return resets.length ? Math.min(...resets) : null;
	};
	// Nothing to choose between: the one account runs unless it is known to refuse.
	if (weighed.length === 1 && !unread) {
		const [only] = weighed;
		const accounts = [shown(only, only.outUntil ? "full" : only.reading ? "room" : "unread", null, now)];
		return only.outUntil ? { ...refusal("limits", request, only.outUntil), accounts } : pick(only.account, { code: "only", short: null }, "only", accounts);
	}
	reservations = reservations.filter((entry) => now - entry.at < ROUTING_PARAMS.reservationMs);
	const known = weighed.filter((entry) => entry.reading && !entry.outUntil);
	const routed = routeAccount({
		accounts: known.map(({ account, reading }) => ({
			id: account.id, label: account.label, metered: false, excluded: false, dedupeKey: null,
			snapshot: { source: provider === "anthropic" ? "claude" as const : "codex" as const, capturedAt: lastMeasuredAt(reading!, now) ?? reading!.capturedAt, windows: withKnownResets(reading!), creditsBalance: null, monthlyCredits: null, planType: null },
		})),
		reservations: reservations.filter((entry) => entry.provider === provider),
		now,
		cooling: cooling.get(provider),
	});
	const left = new Set(known.map(({ account }) => account.id));
	if (reservationKey !== null) {
		const kept = [...(cooling.get(provider) ?? [])].filter((key) => !left.has(key.slice(0, key.lastIndexOf(":"))));
		cooling.set(provider, new Set([...kept, ...routed.cooling]));
	}
	const accounts = weighed.map((entry) => {
		const assessed = routed.assessed.find((item) => item.id === entry.account.id);
		if (entry.outUntil) return shown(entry, "full", null, now);
		if (!assessed) return shown(entry, "unread", null, now);
		if (assessed.status === "eligible") return shown(entry, "room", null, now);
		return shown(entry, "full", assessed.status === "weekly-floor" ? assessed.weeklyResetsAt : assessed.shortResetsAt, now);
	});
	const chosen = routed.picked ? known.find(({ account }) => account.id === routed.accountId) : undefined;
	if (chosen) return pick(chosen.account, routed.reason, "usage", accounts);
	const why = !accounts.some((account) => account.state === "unread") ? "limits" : accounts.length === 1 ? "unread-models" : "no-reading";
	return { ...refusal(why, request, earliest(accounts)), accounts };
}

/** Chooses the account for one start and reserves its expected cost under `reservationKey`. */
export async function pickHarnessAutoAccount(request: HarnessAutoRequest & { reservationKey: string }): Promise<HarnessAutoPreview> {
	return decide(request, await candidatesFor(request), request.reservationKey);
}

/** What Auto would choose now, and what it knows of each account; reserves nothing. */
export async function previewHarnessAutoAccount(request: HarnessAutoRequest): Promise<HarnessAutoPreview> {
	return decide(request, await candidatesFor(request), null);
}

/** Until when an account is known to refuse a provider's subscription work, and whether a spent limit is why. */
export function harnessAccountOut(accountId: string, provider: string): { until: number | null; spent: boolean } | null {
	const now = deps.now();
	const reading = deps.reading(accountId, provider);
	const spent = reading && spentUntil(reading, now);
	const refused = harnessAccountRefusedUntil(accountId, provider, now);
	return spent || refused ? { until: Math.max(spent ?? 0, refused ?? 0), spent: !!spent } : null;
}

/** The start it was reserved for never happened. */
export function releaseHarnessAutoReservation(reservationKey: string): void {
	reservations = reservations.filter((entry) => entry.key !== reservationKey);
}
