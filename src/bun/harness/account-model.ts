/**
 * Which model a turn may run on its account, and that nobody pays another way than was picked: a stored model moves to
 * no other provider's key, and a task Auto placed runs on a subscription or not at all.
 */
import { type HarnessSignIn, harnessProviderName, harnessSignInName, hasSubscription, isSubscriptionSignIn } from "../../shared/harness-accounts";
import { type HarnessModelRef, modelOnAccount } from "../../shared/harness-conversation";

/** The account cannot run the picked model as it was meant to be paid; the message says what to do. Nothing was sent. */
export class HarnessSignInNeededError extends Error {
	override name = "HarnessSignInNeededError";
}

export interface AccountForModel {
	/** Null when the account's models could not be read. */
	listed: readonly HarnessModelRef[] | null;
	/** Undefined when not known. */
	signIns: readonly HarnessSignIn[] | undefined;
	/** The task runs on Auto's pick. */
	subscriptionOnly: boolean;
}

/** Refuses an Auto task's turn on `model` unless a subscription of the account pays for it. */
export function assertAutoPays(model: HarnessModelRef | null, { signIns, subscriptionOnly }: Pick<AccountForModel, "signIns" | "subscriptionOnly">): void {
	if (!subscriptionOnly || (model && hasSubscription(signIns, model.provider))) return;
	const name = model ? harnessSignInName({ provider: model.provider, type: "oauth" }) : "model's";
	throw new HarnessSignInNeededError(`Auto put this chat on a subscription, and this account has no ${name} subscription signed in now. dev3 never moves it to an API key by itself: sign in again in Settings → Accounts, or pick a model or account for this chat.`);
}

/**
 * `picked` as the account runs it. One its list lacks goes as stored, and fails there, while its provider is signed in
 * or nothing is known of it; a provider known to be missing is refused by name.
 */
export function runnableModel<M extends HarnessModelRef>(picked: HarnessModelRef, account: AccountForModel & { listed: readonly M[] | null }): { model: HarnessModelRef; listed: M | undefined } {
	const { listed, signIns } = account;
	const own = modelOnAccount(listed ?? [], picked, signIns);
	const model = own ? { provider: own.provider, id: own.id } : picked;
	assertAutoPays(model, account);
	if (!own && listed && signIns && !signIns.some((signIn) => signIn.provider === picked.provider) && !listed.some((entry) => entry.provider === picked.provider)) {
		throw new HarnessSignInNeededError(`This account is not signed in to ${harnessProviderName(picked.provider)}, which this chat's model ${picked.id} runs on. Sign in again in Settings → Accounts, or pick another model or account for this chat.`);
	}
	return { model, listed: own };
}

interface RequestAuth {
	getAuth(target: string | HarnessModelRef, overrides?: object): Promise<{ source?: string } | undefined>;
}

/**
 * Refuses every model request of a turn's runtime that no subscription pays for, on the providers `held` names (all
 * without it). pi reads the sign-in anew for each
 * request, so one replaced by an API key while the turn runs would pay from its next step on. pi resolves each request's
 * credential here, and `source` names the very one it is about to send: nothing can change in between.
 */
export function holdToSubscription(runtime: RequestAuth, whose: string, held?: ReadonlySet<string>): void {
	const resolve = runtime.getAuth.bind(runtime);
	runtime.getAuth = async (target, overrides) => {
		const auth = await resolve(target, overrides);
		if (!auth || typeof target === "string" || (held && !held.has(target.provider)) || (auth.source === "OAuth" && isSubscriptionSignIn(target.provider, "oauth"))) return auth;
		throw new Error(`${whose} on a subscription only, and ${target.provider}/${target.id} is no longer on one on this account: nothing more was sent`);
	};
}
