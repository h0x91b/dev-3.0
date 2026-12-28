import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { HarnessIcon } from "../../harness/HarnessIcon";
import { useEscapeKey } from "../../hooks/useEscapeKey";
import { useT, type TranslationKey } from "../../i18n";
import { useFocusTrap } from "../../utils/useFocusTrap";
import { SignInProviderMark } from "../global-settings/SignInProviderMark";

/** The companies' own pages: prices change, so dev3 names none. */
const WAYS: { id: string; mark: ReactNode; title: TranslationKey; detail: TranslationKey; url: string }[] = [
	{ id: "chatgpt", mark: <SignInProviderMark providerId="openai" />, title: "firstStart.needs.chatgpt", detail: "firstStart.needs.monthly", url: "https://openai.com/chatgpt/pricing/" },
	{ id: "copilot", mark: <SignInProviderMark providerId="github-copilot" />, title: "firstStart.needs.copilot", detail: "firstStart.needs.monthly", url: "https://github.com/features/copilot/plans" },
	{ id: "openrouter", mark: <SignInProviderMark providerId="openrouter" />, title: "firstStart.needs.byUse", detail: "firstStart.needs.byUseDetail", url: "https://openrouter.ai/" },
];

export default function AiNeedsDialog({ onClose, onExample }: { onClose: () => void; onExample: () => void }) {
	const t = useT();
	const trapRef = useFocusTrap<HTMLDivElement>();
	useEscapeKey(onClose);
	return createPortal(
		<div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 glass-scrim p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
			<div ref={trapRef} role="dialog" aria-modal="true" aria-labelledby="ai-needs-title" aria-describedby="ai-needs-body" tabIndex={-1} className="glass-dialog border border-edge rounded-2xl shadow-2xl w-[34rem] max-w-full max-h-full overflow-y-auto p-6 outline-none">
				<h2 id="ai-needs-title" className="text-fg text-lg font-semibold text-balance">{t("firstStart.needs.title")}</h2>
				<p id="ai-needs-body" className="text-fg-2 text-sm leading-6 mt-1.5 text-pretty">{t("firstStart.needs.body")}</p>
				<ul className="space-y-2 mt-4">
					{WAYS.map((way) => (
						<li key={way.id}>
							<a href={way.url} target="_blank" rel="noreferrer" className="raised-action sign-in-choice rounded-xl border">
								<span className="sign-in-choice-mark" aria-hidden="true">{way.mark}</span>
								<span className="min-w-0 flex-1">
									<span className="block text-fg text-sm font-medium">{t(way.title)}</span>
									<span className="block text-fg-2 text-xs mt-0.5">{t(way.detail)}</span>
								</span>
								<HarnessIcon name="external-link" className="size-4 shrink-0 text-accent" />
							</a>
						</li>
					))}
				</ul>
				<div className="flex flex-wrap-reverse justify-end gap-2.5 mt-6">
					<button type="button" onClick={onClose} className="secondary-lift px-4 min-h-[44px] md:min-h-[38px] bg-raised border border-edge rounded-xl text-fg-2 text-sm font-medium hover:border-edge-active hover:text-fg transition-colors">{t("firstStart.needs.back")}</button>
					<button type="button" onClick={onExample} data-testid="first-start-example-open" className="px-5 min-h-[44px] md:min-h-[38px] rounded-xl bg-accent-fill text-white text-sm font-semibold hover:bg-accent-fill-hover transition-[background-color,transform] active:scale-[0.96]">{t("firstStart.needs.example")}</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
