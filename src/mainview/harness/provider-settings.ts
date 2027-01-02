import { AUTO_ACCOUNT_ID, isAutoAccountId } from "../../shared/agent-accounts";
import { type HarnessAccountInfo, type HarnessAccountsState, type HarnessSignIn, isSubscriptionSignIn, providerFamily } from "../../shared/harness-accounts";
import { AUTO_CHOICE, choiceOf, type ProviderChoice } from "../../shared/provider-subscriptions";

/** One answer to "what do new tasks use here": Auto, a subscription, or an API key. */
export interface ProviderOption {
	id: string;
	choice: ProviderChoice;
	/** Both null for Auto. */
	account: HarnessAccountInfo | null;
	signIn: HarnessSignIn | null;
}

export interface ProviderSetting {
	family: string;
	options: ProviderOption[];
	/** The option in force; null when its account is gone or signed out of the provider. */
	chosen: ProviderOption | null;
	/** Auto has nothing to choose from: only API keys are signed in. */
	keysOnly: boolean;
}

const idOf = ({ accountId, key }: ProviderChoice) => `${accountId}${key ? ":key" : ""}`;

/** Every provider somebody is signed in to, with its setting for new tasks. Subscriptions come before keys. */
export function providerSettings(state: HarnessAccountsState | null): ProviderSetting[] {
	const byFamily = new Map<string, ProviderOption[]>();
	for (const account of state?.accounts ?? []) {
		for (const signIn of account.signIns) {
			const family = providerFamily(signIn.provider);
			const choice: ProviderChoice = { accountId: account.id, ...(isSubscriptionSignIn(signIn.provider, signIn.type) ? {} : { key: true as const }) };
			byFamily.set(family, [...(byFamily.get(family) ?? []), { id: idOf(choice), choice, account, signIn }]);
		}
	}
	return [...byFamily].map(([family, found]) => {
		const options = [{ id: AUTO_ACCOUNT_ID, choice: AUTO_CHOICE, account: null, signIn: null }, ...found.filter(({ choice }) => !choice.key), ...found.filter(({ choice }) => choice.key)];
		const wanted = idOf(choiceOf(state?.providers, family));
		return { family, options, chosen: options.find(({ id }) => id === wanted) ?? null, keysOnly: found.every(({ choice }) => choice.key) };
	});
}

export const isAutoOption = ({ choice }: ProviderOption): boolean => isAutoAccountId(choice.accountId);
