import { UNPICKED_ACCOUNT_ID } from "../../shared/agent-accounts";
import { hasSubscription } from "../../shared/harness-accounts";
import type { HarnessComposerAccount, HarnessModelRef } from "../../shared/harness-conversation";
import type { HarnessAutoPreview } from "../../shared/harness-usage";
import { choiceOf, type ProviderChoices } from "../../shared/provider-subscriptions";
import { directRoute, type ModelEntry, type ModelRoute, usableRoutes } from "./model-routes";
import type { AccountModelList } from "./model-lists";

/** A launch that can reach the model: the account to store (undefined keeps the stored one) and the model as that account keys it. */
export interface LaunchPick {
	accountId?: string;
	model: HarnessModelRef;
}

/** The account of a dev3 launch row: a real one, Auto, or nothing picked yet. `stored` is what the variant carries. */
export interface LaunchAccount {
	stored: string | null | undefined;
	/** The account it runs on when that is known: the pin, or the one set for its model's provider. Null for Auto, a removed account or no choice yet. */
	account: HarnessComposerAccount | null;
	/** Picked for this launch, or set for its model's provider. */
	auto: boolean;
	/** Nothing was picked for this launch, so each provider's own setting says who runs its models. */
	bySettings?: ProviderChoices;
}

const refOf = ({ option }: ModelRoute): HarnessModelRef => ({ provider: option.provider, id: option.id });
const isUsable = (route: ModelRoute) => !route.option.unlisted;
export const subscriptionRoutes = (entry: ModelEntry): ModelRoute[] => usableRoutes(entry).filter((route) => route.billing === "subscription");

/** The key Auto balances the model under: one provider at a time, the one most subscriptions serve it with. Null when none does. */
export function autoModel(entry: ModelEntry): HarnessModelRef | null {
	const byProvider = new Map<string, ModelRoute[]>();
	for (const route of subscriptionRoutes(entry)) byProvider.set(route.option.provider, [...(byProvider.get(route.option.provider) ?? []), route]);
	const [best] = [...byProvider.values()].sort((a, b) => b.length - a.length);
	return best ? refOf(best[0]) : null;
}

/** The models Auto can run, each under the key it balances. */
export function autoEntries(entries: readonly ModelEntry[]): ModelEntry[] {
	return entries.flatMap((entry) => {
		const model = autoModel(entry);
		const route = model && entry.routes.find(({ option }) => option.provider === model.provider && option.id === model.id);
		return route ? [{ ...entry, option: route.option }] : [];
	});
}

/** Whether the setting of the model's provider lets this route run it. An API key does only when it was chosen there. */
function setToRun(route: ModelRoute, choices: ProviderChoices): boolean {
	const { accountId, key } = choiceOf(choices, route.option.provider);
	return route.account.id === accountId && (route.billing !== "subscription") === !!key;
}

/**
 * What picking `entry` does to the account. It stays when it serves the model on the same kind of payment, Auto included;
 * otherwise the only other subscription takes over, in sight. Anything else, an API key above all, is the user's to pick.
 */
export function launchPick(entry: ModelEntry, current: LaunchAccount, model: HarnessModelRef | null): LaunchPick {
	const auto = autoModel(entry);
	if (current.bySettings) {
		const set = usableRoutes(entry).find((route) => setToRun(route, current.bySettings!));
		return { model: set ? refOf(set) : auto ?? { provider: entry.option.provider, id: entry.option.id } };
	}
	if (current.auto && auto) return { model: auto };
	const direct = current.account && directRoute(entry, { accountId: current.account.id, model });
	const own = launchRoute(entry, current, null);
	// Moving onto the same account's subscription costs nothing more, so it needs no asking.
	const kept = direct ?? (own?.billing === "subscription" ? own : null);
	if (kept && isUsable(kept)) return { model: refOf(kept) };
	const subscriptions = subscriptionRoutes(entry);
	if (subscriptions.length === 1) return { accountId: subscriptions[0].account.id, model: refOf(subscriptions[0]) };
	return { accountId: UNPICKED_ACCOUNT_ID, model: subscriptions[0] ? refOf(subscriptions[0]) : { provider: entry.option.provider, id: entry.option.id } };
}

/** The way this launch reaches the model now: its stored provider, else the same model on a subscription, as `modelOnAccount`; null for Auto, or while nothing says the account serves it. */
export function launchRoute(entry: ModelEntry | null, current: LaunchAccount, model: HarnessModelRef | null): ModelRoute | null {
	const mine = entry?.routes.filter((route) => route.account.id === current.account?.id && isUsable(route) && (!current.bySettings || setToRun(route, current.bySettings))) ?? [];
	return mine.find((route) => route.option.provider === model?.provider) ?? mine.find((route) => route.billing === "subscription") ?? null;
}

/** Every signed-in account's list was read and confirmed: only then is a model missing from them all one nobody serves. */
export const listsKnown = (lists: readonly AccountModelList[]): boolean => lists.every(({ account, status, models }) => !account.signedIn || (status === "ready" && !models?.some((option) => option.unconfirmed)));

/** A subscription signed in to this provider has a list nobody could read yet, so it may still run a model stored under it. */
export const subscriptionUnread = (lists: readonly AccountModelList[], provider: string): boolean => lists.some((list) => !listsKnown([list]) && hasSubscription(list.account.signIns, provider));

/** Why the launch cannot start as it stands. Null also while that is not known: unknown is not unavailable. */
export type LaunchProblem = "checking" | "no-account" | "removed" | "signed-out" | "unpicked" | "not-served" | "other-payer" | "nobody-serves" | "needs-model" | "auto-model" | "auto";

export function launchProblem(input: {
	accounts: readonly HarnessComposerAccount[];
	lists: readonly AccountModelList[];
	entry: ModelEntry | null;
	current: LaunchAccount;
	model: HarnessModelRef | null;
	preview: HarnessAutoPreview | null;
}): LaunchProblem | null {
	const { accounts, lists, entry, current, model, preview } = input;
	if (!accounts.some((account) => account.signedIn)) return "no-account";
	const nobody = !!model && listsKnown(lists) && !entry?.routes.some(isUsable);
	if (nobody) return "nobody-serves";
	if (current.bySettings && !model) return "needs-model";
	// At a limit it starts anyway: its chat waits for the first subscription that opens.
	if (current.auto) return !model ? "auto-model" : preview && !preview.ok && preview.why !== "limits" ? "auto" : null;
	if (current.stored === UNPICKED_ACCOUNT_ID) return "unpicked";
	if (!current.account) return "removed";
	if (!current.account.signedIn) return "signed-out";
	const own = lists.find((list) => list.account.id === current.account?.id);
	if (!model || own?.status !== "ready" || launchRoute(entry, current, model)) return null;
	// The account has the model, but not on what was picked: only a pick by hand may change who pays.
	if (entry?.routes.some((route) => route.account.id === current.account?.id && isUsable(route))) return "other-payer";
	return lists.some(({ account, status }) => account.signedIn && status === "loading") ? "checking" : "not-served";
}
