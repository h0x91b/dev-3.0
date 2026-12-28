import { HarnessIcon } from "../../harness/HarnessIcon";
import type { TFunction, TranslationKey } from "../../i18n";

/** Subscription sign-ins their provider allows only in its own apps. See decisions/2026/12/28/one-line-before-the-claude-sign-in.md. */
const NOTICES: Record<string, { terms: string; text: TranslationKey }> = {
	anthropic: { terms: "https://code.claude.com/docs/en/legal-and-compliance", text: "harnessSignIn.noticeClaude" },
	meta: { terms: "https://dev.meta.ai/docs/muse-code/subscriptions", text: "harnessSignIn.noticeMeta" },
};

export function SignInNotice({ providerId, t }: { providerId: string; t: TFunction }) {
	const notice = NOTICES[providerId];
	if (!notice) return null;
	return (
		<p className="flex items-start gap-1.5 text-fg-3 text-xs" data-testid="harness-sign-in-notice">
			<HarnessIcon name="info" className="mt-px size-3.5 shrink-0" />
			<span className="min-w-0 text-pretty">
				{t(notice.text)}{" "}
				<a href={notice.terms} target="_blank" rel="noreferrer" className="text-fg-2 hover:text-fg underline underline-offset-2">
					{t("harnessSignIn.noticeTerms")}
				</a>
			</span>
		</p>
	);
}
