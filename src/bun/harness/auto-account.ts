/**
 * "Auto" for dev3 accounts: which subscription runs a model, from the freshest limits known of each: its own replies', or a terminal agent's on the same subscription.
 * It never takes an API key, never another model or provider, and never an account that was never measured while there
 * is a choice. A reading counts at any age: a window past its reset is free, one before it keeps its last value. Rules and why: decisions/2026/12/23/dev3-auto-account-by-usage.md.
 */
import type { AccountPickReason, RoutableAccount } from "../../shared/account-routing";
import { harnessProviderName, isSubscriptionSignIn } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelOption } from "../../shared/harness-conversation";
import { currentWindows, type HarnessAutoAccount, type HarnessAutoPick, type HarnessAutoPreview, type HarnessAutoRefusal, type HarnessAutoRequest, type HarnessUsageReading, lastMeasuredAt, spentUntil, withKnownResets } from "../../shared/harness-usage";
import { defaultHarnessAccountsRoot, harnessComposerAccounts, harnessSubscriptionKeys } from "./accounts";
import { _resetAutoSelector, excludedSubscriptions, releaseAutoReservation, reserveAutoAccount, selectAutoAccount } from "../auto-selector";
import { subscriptionReading } from "../subscription-usage";
import { harnessAccountRefusedUntil } from "./usage-readings";

export { isHarnessAccountRefused, noteHarnessAccountRefused } from "./usage-readings";

export interface HarnessAutoDeps {
	accounts: () => Promise<{ accounts: HarnessComposerAccount[] }>;
	models: (accountId: string) => Promise<HarnessModelOption[]>;
	reading: (accountId: string, provider: string) => HarnessUsageReading | null;
	/** Which subscription a sign-in spends, when the provider's ids are known. */
	subscription: (accountId: string, provider: string) => string | null;
	excluded: (kind: "claude" | "codex", projectId?: string | null) => Promise<ReadonlySet<string>>;
	now: () => number;
}

const defaultDeps: HarnessAutoDeps = {
	accounts: async () => harnessComposerAccounts(),
	models: async (accountId) => (await import("../rpc-handlers/harness-conversation")).harnessConversationHandlers.listHarnessModels({ accountId }),
	reading: (accountId, provider) => subscriptionReading(accountId, provider),
	subscription: (accountId, provider) => harnessSubscriptionKeys(defaultHarnessAccountsRoot(), accountId)[provider] ?? null,
	excluded: excludedSubscriptions,
	now: () => Date.now(),
};
let deps = defaultDeps;

export function _setHarnessAutoDeps(overrides: Partial<HarnessAutoDeps>): void {
	deps = { ...defaultDeps, ...overrides };
	_resetAutoSelector();
}

type Candidates = { subscriptions: HarnessComposerAccount[]; candidates: HarnessComposerAccount[]; unread: number; excluded: boolean };

const kindOf = (provider: string) => (provider === "anthropic" ? "claude" as const : "codex" as const);

const serves = (option: HarnessModelOption, request: HarnessAutoRequest) =>
	option.provider === request.model.provider && option.id === request.model.id && !option.unlisted && (!option.unconfirmed || request.takeUnconfirmed)
	&& (!request.thinkingLevel || (option.thinkingLevels ?? ["off"]).some((level) => level === request.thinkingLevel));

async function candidatesFor(request: HarnessAutoRequest): Promise<Candidates> {
	const { provider } = request.model;
	const subscriptions = (await deps.accounts()).accounts.filter((account) => account.signIns?.some((signIn) => signIn.provider === provider && isSubscriptionSignIn(provider, signIn.type)));
	const out = await deps.excluded(kindOf(provider), request.projectId);
	const allowed = subscriptions.filter((account) => !out.has(deps.subscription(account.id, provider) ?? ""));
	const lists = await Promise.all(allowed.map((account) => deps.models(account.id).catch(() => null)));
	return {
		subscriptions,
		candidates: allowed.filter((_, i) => lists[i]?.some((option) => serves(option, request))),
		// A list nobody could read, or could not confirm, is no answer either way.
		unread: lists.filter((list) => list === null || list.some((option) => option.unconfirmed && !request.takeUnconfirmed && option.provider === provider && option.id === request.model.id)).length,
		excluded: allowed.length === 0 && subscriptions.length > 0,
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
		excluded: `Every ${name} is kept out of Auto in Settings or in this project. Pick an account yourself.`,
		limits: `Every ${name} Auto may use for ${request.model.id} is at its limit${earliestResetAt ? ` until ${at(earliestResetAt)}` : ""}. Pick an account yourself or start later.`,
		"no-reading": `Auto never measured a ${name} with room for ${request.model.id}, and it does not guess. Pick an account for this launch.`,
		"unread-models": `Auto could not read which models your ${name} accounts serve. Try again or pick an account.`,
	};
	return { ok: false, why, earliestResetAt, message: messages[why] };
}

/** The decision, with nothing awaited in it: launches that start together each see what the one before reserved. */
function decide(request: HarnessAutoRequest, { subscriptions, candidates, unread, excluded }: Candidates, reservationKey: string | null): HarnessAutoPreview {
	const { provider } = request.model;
	const now = deps.now();
	const weighed = candidates.map((account) => weigh(account, provider, now));
	if (weighed.length === 0) return { ...refusal(excluded ? "excluded" : subscriptions.length && unread ? "unread-models" : "no-account", request), accounts: [] };
	const scope = kindOf(provider);
	const routable = ({ account, reading, outUntil }: Weighed): RoutableAccount => ({
		id: account.id, label: account.label, metered: false, excluded: false, dedupeKey: deps.subscription(account.id, provider), refusedUntil: outUntil,
		snapshot: reading && { source: scope, capturedAt: lastMeasuredAt(reading, now) ?? reading.capturedAt, windows: withKnownResets(reading), creditsBalance: reading.unlimited ? "unlimited" : null, monthlyCredits: null, planType: null },
	});
	const pick = (account: HarnessComposerAccount, reason: AccountPickReason, basis: "usage" | "only", accounts: HarnessAutoAccount[]): HarnessAutoPreview =>
		({ ok: true, accountId: account.id, label: account.label, reason, basis, accounts });
	const earliest = (accounts: HarnessAutoAccount[]) => {
		const resets = accounts.flatMap((account) => (account.state === "full" && account.resetsAt ? [account.resetsAt] : []));
		return resets.length ? Math.min(...resets) : null;
	};
	const [only] = weighed;
	const alone = weighed.length === 1 && !unread;
	// The one account there is, not used yet: it runs, and its first reply measures it.
	if (alone && !only.reading && !only.outUntil) {
		if (reservationKey !== null) reserveAutoAccount(scope, routable(only), reservationKey, now);
		return pick(only.account, { code: "only", short: null }, "only", [shown(only, "unread", null, now)]);
	}
	// Never measured is not room: Auto does not guess. Of two sign-ins of one subscription the one that works stands for both.
	const measured = weighed.filter((entry) => entry.reading || entry.outUntil).sort((a, b) => Number(!!a.outUntil) - Number(!!b.outUntil));
	const routed = selectAutoAccount({ scope, accounts: measured.map(routable), now, reserveAs: reservationKey });
	const accounts = weighed.map((entry) => {
		// A second sign-in of one subscription stands where the first does.
		const mine = routed.assessed.find((item) => item.id === entry.account.id);
		const key = mine?.status === "duplicate" ? deps.subscription(entry.account.id, provider) : null;
		const assessed = key ? routed.assessed.find((item) => item.status !== "duplicate" && item.id !== null && deps.subscription(item.id, provider) === key) : mine;
		if (entry.outUntil) return shown(entry, "full", null, now);
		if (!assessed) return shown(entry, "unread", null, now);
		if (assessed.status === "eligible") return shown(entry, "room", null, now);
		return shown(entry, "full", assessed.status === "weekly-floor" ? assessed.weeklyResetsAt : assessed.shortResetsAt, now);
	});
	const chosen = routed.picked ? measured.find(({ account }) => account.id === routed.accountId) : undefined;
	if (chosen) return pick(chosen.account, routed.reason, alone ? "only" : "usage", accounts);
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

/** Whether the user keeps this account's subscription out of Auto, everywhere or in this project. */
export async function harnessAccountExcluded(accountId: string, provider: string, projectId?: string): Promise<boolean> {
	const key = deps.subscription(accountId, provider);
	return !!key && (await deps.excluded(kindOf(provider), projectId)).has(key);
}

export { releaseAutoReservation as releaseHarnessAutoReservation };
