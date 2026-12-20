import { type HarnessSignInKind, harnessSignInName } from "../../shared/harness-accounts";
import type { TFunction } from "../i18n";

/** What one sign-in is: "ChatGPT (OpenAI)", or "OpenAI API key" for a key. */
export function harnessSignInKindText(t: TFunction, signIn: HarnessSignInKind): string {
	const name = harnessSignInName(signIn);
	return signIn.type === "api_key" ? t("harnessAccounts.apiKeyOf", { provider: name }) : name;
}

/** What the account is signed in with, for beside its label; null when unknown, empty, or the label already says it. */
export function harnessAccountKindText(t: TFunction, label: string | null, signIns: readonly HarnessSignInKind[] | undefined): string | null {
	if (!signIns?.length) return null;
	const kind = signIns.map((signIn) => harnessSignInKindText(t, signIn)).join(", ");
	return kind.toLowerCase() === label?.trim().toLowerCase() ? null : kind;
}

/** An account's label, then what it is signed in with, then its email: the one way dev3 names a harness account in a line. */
export default function HarnessAccountName({ t, label, email, signIns }: { t: TFunction; label: string; email: string | null | undefined; signIns: readonly HarnessSignInKind[] | undefined }) {
	const kind = harnessAccountKindText(t, label, signIns);
	return (
		<>
			{label}
			{kind && (
				<span className="text-fg-muted" data-testid="harness-account-kind">
					{" "}
					· {kind}
				</span>
			)}
			{email && email !== label && <span className="text-fg-muted"> · {email}</span>}
		</>
	);
}
