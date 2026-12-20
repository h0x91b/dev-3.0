import { type HarnessSignInKind, harnessSignInName } from "../../shared/harness-accounts";
import type { TFunction } from "../i18n";

/** What one sign-in is: "ChatGPT (OpenAI)", or "OpenAI API key" for a key. */
export function harnessSignInKindText(t: TFunction, signIn: HarnessSignInKind): string {
	const name = harnessSignInName(signIn);
	return signIn.type === "api_key" ? t("harnessAccounts.apiKeyOf", { provider: name }) : name;
}

/** True when `text` begins with `label` as whole words: "ChatGPT (OpenAI)" starts with "ChatGPT", "ChatGPTs" does not. */
function startsWithLabel(text: string, label: string): boolean {
	const [lower, prefix] = [text.toLowerCase(), label.trim().toLowerCase()];
	return prefix !== "" && lower.startsWith(prefix) && !/[\p{L}\p{N}]/u.test(lower.charAt(prefix.length));
}

/**
 * How a line names the account: its label, and what it is signed in with when that adds something. A single kind that
 * starts with the label replaces it ("ChatGPT" signed in with OpenAI reads "ChatGPT (OpenAI)"); the user's label is
 * otherwise kept as typed.
 */
export function harnessAccountNaming(t: TFunction, label: string, signIns: readonly HarnessSignInKind[] | undefined): { name: string; kind: string | null } {
	if (!signIns?.length) return { name: label, kind: null };
	const kinds = signIns.map((signIn) => harnessSignInKindText(t, signIn));
	if (kinds.length === 1 && startsWithLabel(kinds[0], label)) return { name: kinds[0], kind: null };
	return { name: label, kind: kinds.join(" · ") };
}

/** An account's label, then what it is signed in with, then its email: the one way dev3 names a harness account in a line. */
export default function HarnessAccountName({ t, label, email, signIns }: { t: TFunction; label: string; email: string | null | undefined; signIns: readonly HarnessSignInKind[] | undefined }) {
	const { name, kind } = harnessAccountNaming(t, label, signIns);
	return (
		<>
			{name}
			{kind && (
				<span className="text-fg-muted" data-testid="harness-account-kind">
					{" "}
					· {kind}
				</span>
			)}
			{email && email !== label && email !== name && <span className="text-fg-muted"> · {email}</span>}
		</>
	);
}
