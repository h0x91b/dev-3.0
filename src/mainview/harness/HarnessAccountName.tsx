import { createContext, useContext } from "react";
import { type AccountLabelWords, accountLabel, accountLabelText, type NamedAccount } from "../../shared/harness-account-label";
import { type HarnessSignIn, type HarnessSignInKind, harnessSignInName } from "../../shared/harness-accounts";
import type { HarnessRunAccount } from "../../shared/harness-conversation";
import { type TFunction, useT } from "../i18n";

/** What one sign-in is: "ChatGPT (OpenAI)", or "OpenAI API key" for a key. An AWS profile is no key, though it is stored as one. */
export function harnessSignInKindText(t: TFunction, signIn: HarnessSignInKind & Pick<HarnessSignIn, "awsProfile">): string {
	const name = harnessSignInName(signIn);
	return signIn.type === "api_key" && !signIn.awsProfile ? t("harnessAccounts.apiKeyOf", { provider: name }) : name;
}

export const accountLabelWords = (t: TFunction): AccountLabelWords => ({
	apiKey: (provider) => t("harnessAccounts.apiKeyOf", { provider }),
	awsProfile: (profile) => t("harness.accountAwsProfile", { profile }),
	personal: t("harness.accountPersonal"),
	team: (name) => t("harness.accountTeam", { team: name }),
	unnamedTeam: t("harness.accountUnnamedTeam"),
	unknown: t("harness.accountUnknown"),
	signInAgain: t("harness.accountSignInAgain"),
	borrowed: t("harness.borrowedFrom"),
	ownName: (name) => t("harness.accountOwnName", { name }),
});

/** The account's name as plain text: only where nothing can be masked in parts, so mask the whole of it. */
export const harnessAccountText = (t: TFunction, account: NamedAccount, provider?: string | null): string => accountLabelText(accountLabelWords(t), account, provider);

/** The user's own name for the account, where a row gives it a line of its own under the facts. */
export const accountDetail = (t: TFunction, account: NamedAccount, provider?: string | null): string | null => accountLabel(accountLabelWords(t), account, provider).ownName;

interface Props {
	account: NamedAccount;
	/** The provider of the model it is shown for: names the sign-in that serves and pays. Without one, all of them. */
	provider?: string | null;
	/** Tells it from accounts that read the same (`accountOrdinal`). */
	ordinal?: number | null;
	/** False where the row shows the user's own name on a line of its own. */
	ownName?: boolean;
}

/** The one way dev3 names an account in the UI: whose sign-in serves it, then the user's own name. Masks what is personal itself. */
export default function HarnessAccountName({ account, provider, ordinal = null, ownName = true }: Props) {
	const t = useT();
	const words = accountLabelWords(t);
	const label = accountLabel(words, account, provider);
	return (
		<>
			{label.signIns.map((parts, index) => (
				<span key={index} data-testid="harness-account-facts">
					{index > 0 && " + "}
					{parts.map((part, at) => (
						<span key={at}>
							{at > 0 && " · "}
							<span className={part.private && "streamer-private"}>{part.text}</span>
							{index === 0 && at === 0 && ordinal !== null && ` (${ordinal})`}
						</span>
					))}
				</span>
			))}
			{ownName && label.ownName && <> · <span className="streamer-private" data-testid="harness-account-own-name">{words.ownName(label.ownName)}</span></>}
		</>
	);
}

/** The accounts a stored id is looked up in, so an old record names its account by today's sign-ins. */
export const HarnessAccountsContext = createContext<readonly (NamedAccount & { id: string })[]>([]);

/** An account known by its id alone; `stored` is the name kept beside the id, for one that was removed since. */
export function StoredAccountName({ accountId, stored, provider }: { accountId?: string | null; stored: string; provider?: string | null }) {
	const account = useContext(HarnessAccountsContext).find((each) => each.id === accountId);
	// A record from before dev3 kept ids and providers has the name only.
	return <HarnessAccountName account={account ?? { label: stored }} provider={provider} />;
}

/** The same name as plain text, for a native tooltip that cannot mask parts of itself. */
export function useStoredAccountText(accountId: string | null | undefined, stored: string, provider?: string | null): string {
	const t = useT();
	const account = useContext(HarnessAccountsContext).find((each) => each.id === accountId);
	return harnessAccountText(t, account ?? { label: stored }, provider);
}

export const RunAccountName = ({ run }: { run: HarnessRunAccount }) => <StoredAccountName accountId={run.accountId} stored={run.label} provider={run.provider} />;
