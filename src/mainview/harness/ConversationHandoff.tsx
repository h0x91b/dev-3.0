import type { HarnessConversation } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { HARNESS_MEASURE } from "./column";
import { TOUCH_TARGET } from "./touch-target";

export function ConversationHandoff({ handoff, onToggle }: { handoff: NonNullable<HarnessConversation["handoff"]>; onToggle: (open: boolean) => void }) {
	const t = useT();
	if (handoff.state === "preparing") {
		return <p role="status" className="text-sm text-fg-2">{t("harness.handoffPreparing")}</p>;
	}
	if (!handoff.summary || handoff.state === "failed") {
		return <p role="alert" className="text-sm text-danger">{t("harness.handoffFailed")}</p>;
	}
	return (
		<details onToggle={(event) => onToggle(event.currentTarget.open)} className={`${HARNESS_MEASURE} min-w-0 rounded-lg bg-raised px-3 text-sm`}>
			<summary className={`cursor-pointer py-2.5 font-medium text-fg marker:text-fg-3 ${TOUCH_TARGET}`}>
				{t("harness.handoffTitle")}
				{handoff.state === "partial" && (
					<span className="ms-2 text-xs text-warning-strong">{t("harness.handoffPartial")}</span>
				)}
			</summary>
			<p className="whitespace-pre-wrap break-words pb-3 leading-relaxed text-fg-2">{handoff.summary}</p>
		</details>
	);
}
