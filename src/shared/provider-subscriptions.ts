/**
 * Which subscription Bobr uses, per provider: the settings new tasks start from, and what one task keeps of them.
 * decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md
 */
import type { HarnessModelRef } from "./harness-conversation";
import { AUTO_ACCOUNT_ID, isAutoAccountId } from "./agent-accounts";
import { type HarnessSignInKind, isSubscriptionSignIn, providerFamily } from "./harness-accounts";

/** What new tasks use for one provider. */
export interface ProviderChoice {
	/** `"auto"`, or the one account the user picked. */
	accountId: string;
	/** They picked its API key, which alone lets it pay. A subscription that became a key is still a choice of the subscription. */
	key?: true;
}
/** By provider family (`providerFamily`). One that is missing is on Auto, which takes subscriptions only. */
export type ProviderChoices = Record<string, ProviderChoice>;

export const AUTO_CHOICE: ProviderChoice = { accountId: AUTO_ACCOUNT_ID };

/** One provider in one task. */
export interface TaskSubscription {
	/** `key`: the user gave this chat an API key of the provider by hand. */
	mode: "auto" | "picked" | "key";
	/** Absent while Auto has not chosen yet. */
	accountId?: string;
	/** Names the account once it is removed. */
	label?: string;
	/** An account once picked for subagents counts no more: the user chose this provider's account since. */
	settled?: true;
	/** This key was set for its provider when the task started, so it pays for every subagent there unasked. Names that very key (`harnessKeyPrint`): another one asks, unless the user put it there in dev3 (`harnessKeyStands`). */
	helpers?: string;
}
export type TaskSubscriptions = Record<string, TaskSubscription>;

interface SignedIn {
	id: string;
	label: string;
	signIns?: readonly HarnessSignInKind[];
}

export const subscribes = (account: SignedIn | null | undefined, family: string): boolean =>
	!!account?.signIns?.some(({ provider, type }) => providerFamily(provider) === family && isSubscriptionSignIn(provider, type));

/** The account's API key for the family (an AWS profile counts as one), or its subscription there. */
export const paysBy = (account: SignedIn | null | undefined, family: string, key: boolean): boolean =>
	key ? !!account?.signIns?.some(({ provider, type }) => providerFamily(provider) === family && !isSubscriptionSignIn(provider, type)) : subscribes(account, family);

/** What was chosen before each provider had its own setting. */
export interface EarlierDefault {
	auto: boolean;
	accountId: string | null;
}

/**
 * The setting of every provider somebody is signed in to, or has one for. Without one of its own it is what the earlier
 * default meant: its account where that has a subscription of the provider, else Auto. Never an API key.
 */
export function providerChoices(saved: ProviderChoices | undefined, accounts: readonly SignedIn[], earlier: EarlierDefault): ProviderChoices {
	const families = new Set(accounts.flatMap(({ signIns = [] }) => signIns.filter(({ provider, type }) => isSubscriptionSignIn(provider, type)).map(({ provider }) => providerFamily(provider))));
	const before = earlier.auto ? null : accounts.find(({ id }) => id === earlier.accountId);
	return { ...Object.fromEntries([...families].map((family) => [family, before && subscribes(before, family) ? { accountId: before.id } : AUTO_CHOICE])), ...saved };
}

export const choiceOf = (choices: ProviderChoices | undefined, provider: string): ProviderChoice => choices?.[providerFamily(provider)] ?? AUTO_CHOICE;

export function parseProviderChoices(value: unknown): ProviderChoices {
	return Object.fromEntries(Object.entries(value && typeof value === "object" ? value : {}).flatMap(([family, stored]) => {
		const { accountId, key } = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
		return family && typeof accountId === "string" && accountId ? [[family, { accountId, ...(key === true && !isAutoAccountId(accountId) ? { key } : {}) }]] : [];
	}));
}

/** The model under the name its account signs in by: ChatGPT has two, and the subscription must not turn into the key beside it. */
export function modelFor(model: HarnessModelRef, signIns: readonly HarnessSignInKind[] | undefined, key = false): HarnessModelRef {
	const family = providerFamily(model.provider);
	const names = (signIns ?? []).filter(({ provider, type }) => providerFamily(provider) === family && isSubscriptionSignIn(provider, type) !== key).map(({ provider }) => provider);
	return !names.length || names.includes(model.provider) ? model : { provider: names[0], id: model.id };
}

/** What a task takes along as it starts: every provider's setting, also of those it does not use yet. */
export function startingSubscriptions(choices: ProviderChoices, saved: ProviderChoices | undefined, accounts: readonly SignedIn[]): TaskSubscriptions {
	return Object.fromEntries(Object.entries(choices).map(([family, { accountId, key }]) => {
		const settled = saved?.[family] ? { settled: true as const } : {};
		if (isAutoAccountId(accountId)) return [family, { mode: "auto" as const, ...settled }];
		const label = accounts.find(({ id }) => id === accountId)?.label;
		return [family, { mode: key ? "key" as const : "picked" as const, accountId, ...(label ? { label } : {}), ...settled }];
	}));
}

export function parseTaskSubscriptions(value: unknown): TaskSubscriptions | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	return Object.fromEntries(Object.entries(value).flatMap(([family, stored]) => {
		const { mode, accountId, label, settled, helpers } = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
		const id = typeof accountId === "string" && accountId ? accountId : undefined;
		if (!(mode === "auto" || ((mode === "picked" || mode === "key") && id))) return [];
		return [[family, { mode, ...(id ? { accountId: id } : {}), ...(typeof label === "string" ? { label } : {}), ...(settled === true ? { settled } : {}), ...(mode === "key" && typeof helpers === "string" && helpers ? { helpers } : {}) }]];
	}));
}
