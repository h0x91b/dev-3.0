import { useT } from "../i18n";
import { renderTaskLinks, taskLinkSlot } from "./TaskSeqLink";

/**
 * Warns that a task about to start still depends on open tasks. It never blocks the start.
 * Each seq opens its task behind the dialog, on the board `projectId` names.
 */
function OpenDependenciesNote({ seqs, projectId }: { seqs: number[]; projectId?: string }) {
	const t = useT();
	if (seqs.length === 0) return null;
	const refs = seqs.map((seq, i) => `#${taskLinkSlot(`d${i}`, String(seq))}`).join(", ");
	const hint = t("taskRef.openBehindDialog");
	const links = projectId ? Object.fromEntries(seqs.map((seq, i) => [`d${i}`, { seq, projectId, hint }])) : undefined;
	return (
		<p
			role="status"
			data-testid="open-dependencies-note"
			className="m-0 rounded-lg border-l-2 border-warning/60 bg-elevated/70 px-3 py-2 text-sm leading-relaxed text-fg"
		>
			{renderTaskLinks(t("task.openDependenciesWarning", { refs }), links)}
		</p>
	);
}

export default OpenDependenciesNote;
