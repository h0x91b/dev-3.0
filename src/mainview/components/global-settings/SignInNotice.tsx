import { HarnessIcon } from "../../harness/HarnessIcon";
import type { TFunction, TranslationKey } from "../../i18n";

interface Notice {
	company: string;
	terms: string;
	title: TranslationKey;
	body: TranslationKey;
	terminal: TranslationKey;
	again: TranslationKey;
}

/** Subscription sign-ins their provider allows only in its own apps. See decisions/2026/12/27/a-notice-before-the-claude-sign-in.md. */
const NOTICES: Record<string, Notice> = {
	anthropic: {
		company: "Anthropic",
		terms: "https://code.claude.com/docs/en/legal-and-compliance",
		title: "harnessSignIn.noticeClaudeTitle",
		body: "harnessSignIn.noticeClaudeBody",
		terminal: "harnessSignIn.noticeClaudeTerminal",
		again: "harnessSignIn.noticeClaudeAgain",
	},
	meta: {
		company: "Meta",
		terms: "https://dev.meta.ai/docs/muse-code/subscriptions",
		title: "harnessSignIn.noticeMetaTitle",
		body: "harnessSignIn.noticeMetaBody",
		terminal: "harnessSignIn.noticeMetaTerminal",
		again: "harnessSignIn.noticeMetaAgain",
	},
};

export const signInNeedsNotice = (providerId: string): boolean => providerId in NOTICES;

function TermsLink({ notice, t }: { notice: Notice; t: TFunction }) {
	return (
		<a href={notice.terms} target="_blank" rel="noreferrer" className="text-accent hover:text-accent-emphasis underline underline-offset-2">
			{t("harnessSignIn.noticeTerms", { company: notice.company })}
		</a>
	);
}

/** What the user reads before the sign-in page can open. */
export function SignInNotice({ id, providerId, t }: { id: string; providerId: string; t: TFunction }) {
	const notice = NOTICES[providerId];
	return (
		<div id={id} className="space-y-4" data-testid="harness-sign-in-notice">
			<div className="flex items-start gap-3 rounded-xl bg-warning/10 px-3.5 py-3">
				<HarnessIcon name="triangle-alert" className="mt-0.5 size-4 shrink-0 text-warning" />
				<div className="min-w-0 space-y-1">
					<h3 className="text-fg text-sm font-medium text-balance">{t(notice.title)}</h3>
					<p className="text-fg-2 text-sm text-pretty">{t(notice.body)}</p>
					<p className="text-sm">
						<TermsLink notice={notice} t={t} />
					</p>
				</div>
			</div>
			<div className="space-y-1.5 text-fg-2 text-sm">
				<h3 className="text-fg text-sm font-medium">{t("harnessSignIn.noticeSafe")}</h3>
				<p className="flex items-start gap-2">
					<HarnessIcon name="key-round" className="mt-0.5 size-4 shrink-0 text-fg-3" />
					<span className="text-pretty">{t("harnessSignIn.noticeKey")}</span>
				</p>
				<p className="flex items-start gap-2">
					<HarnessIcon name="terminal" className="mt-0.5 size-4 shrink-0 text-fg-3" />
					<span className="text-pretty">{t(notice.terminal)}</span>
				</p>
			</div>
		</div>
	);
}

/** The same in one line, for a subscription the account already uses. */
export function SignInAgainNotice({ providerId, t }: { providerId: string; t: TFunction }) {
	const notice = NOTICES[providerId];
	return (
		<p className="text-fg-2 text-xs text-pretty" data-testid={`harness-sign-in-again-${providerId}`}>
			{t(notice.again)} <TermsLink notice={notice} t={t} />
		</p>
	);
}
