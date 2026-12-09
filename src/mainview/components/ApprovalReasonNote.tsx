import type { ApprovalReason } from "../../shared/approval-reason";
import { useT } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";

/**
 * Why an agent asks for an approval-gated action (`--reason`). The text is
 * agent-supplied, so it renders as a plain text node — never HTML or markdown.
 * `projectId` is the target board, `requesterProjectId` the asker's: either one
 * being sensitive blurs the note in streamer mode.
 */
function ApprovalReasonNote({ reason, tone = "accent", projectId, requesterProjectId }: { reason: ApprovalReason; tone?: "accent" | "danger"; projectId?: string; requesterProjectId?: string }) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const mask = maskClass(projectId) || maskClass(requesterProjectId);
	const label = reason.from
		? t("approvalReason.fromTask", { seq: String(reason.from.seq), title: reason.from.title })
		: t("approvalReason.label");
	return (
		<figure
			data-testid="approval-reason"
			className={`m-0 rounded-lg bg-elevated/70 border-l-2 px-3 py-2 space-y-1 ${tone === "danger" ? "border-danger/60" : "border-accent/60"}`}
		>
			<figcaption className={`text-fg-3 text-xs font-medium truncate ${mask}`}>{label}</figcaption>
			<blockquote className={`m-0 text-fg text-sm leading-relaxed whitespace-pre-line break-words max-h-32 overflow-y-auto ${mask}`}>
				{reason.text}
			</blockquote>
		</figure>
	);
}

export default ApprovalReasonNote;
