import { useT } from "../i18n";

/**
 * What a harness task shows where other tasks have a terminal. Empty in this build:
 * the harness cannot run an agent yet, so there is no conversation and no action.
 */
function HarnessConversationView() {
	const t = useT();
	return (
		<section
			aria-labelledby="harness-conversation-empty-title"
			data-testid="harness-conversation-view"
			className="h-full w-full flex flex-col items-center justify-center gap-1 bg-base px-6 text-center"
		>
			<h2 id="harness-conversation-empty-title" className="text-fg-2 text-sm font-medium text-balance">
				{t("task.harnessEmptyTitle")}
			</h2>
			<p className="text-fg-muted text-xs max-w-sm text-pretty">{t("task.harnessEmptyBody")}</p>
		</section>
	);
}

export default HarnessConversationView;
