import type { ApprovalReason } from "../../shared/approval-reason";
import { useT } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";
import { TaskRefText } from "./TaskRefText";
import { renderTaskLinks, taskLinkSlot, taskTitleSlot, type TaskSeqLinkSpec } from "./TaskSeqLink";

/**
 * Why an agent asks for an approval-gated action (`--reason`). The text is
 * agent-supplied, so it renders as plain text — never HTML or markdown — with its
 * `<seq:N>` / `<pr:N>` references as chips.
 * `projectId` is the target board, `requesterProjectId` the asker's: either one
 * being sensitive blurs the note in streamer mode. `fromLink` makes the asking task's `#seq` and title open it.
 */
function ApprovalReasonNote({ reason, tone = "accent", projectId, requesterProjectId, fromLink }: { reason: ApprovalReason; tone?: "accent" | "danger"; projectId?: string; requesterProjectId?: string; fromLink?: TaskSeqLinkSpec }) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const mask = maskClass(projectId) || maskClass(requesterProjectId);
	const label = reason.from
		? t("approvalReason.fromTask", { seq: taskLinkSlot("from", String(reason.from.seq)), title: taskTitleSlot("from", reason.from.title) })
		: t("approvalReason.label");
	return (
		<figure
			data-testid="approval-reason"
			className={`m-0 rounded-r-lg bg-elevated/70 border-l-2 px-3 py-2 space-y-1 ${tone === "danger" ? "border-danger/60" : "border-accent/60"}`}
		>
			<figcaption className={`text-fg-3 text-xs font-medium truncate ${mask}`}>{renderTaskLinks(label, { from: fromLink })}</figcaption>
			<blockquote className={`m-0 text-fg text-sm leading-relaxed whitespace-pre-line break-words max-h-32 overflow-y-auto ${mask}`}>
				{/* A bare `<seq:N>` resolves on the asking agent's board. */}
				<TaskRefText text={reason.text} contextProjectId={requesterProjectId ?? fromLink?.projectId ?? projectId} pathLinks={false} />
			</blockquote>
		</figure>
	);
}

export default ApprovalReasonNote;
