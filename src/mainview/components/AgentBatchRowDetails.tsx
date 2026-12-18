import { useEffect } from "react";
import { statusKey, useT } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";
import { useTaskPrRefPreview } from "../task-ref-preview";
import LabelChip from "./LabelChip";
import { TaskRefText } from "./TaskRefText";

const SECTION_TITLE = "mb-0.5 text-dense font-semibold uppercase tracking-[0.07em] text-fg-3";
const SECTION_TEXT = "whitespace-pre-wrap break-words leading-relaxed text-fg-2";

/**
 * What a batch row unfolds to: the task's status, labels, overview, description and
 * latest notes, loaded through the same preview the `<seq:N>` hover card uses.
 */
export function AgentBatchRowDetails({ id, seq, projectId, onOpen }: { id: string; seq: number; projectId: string; onOpen: () => void }) {
	const t = useT();
	const mask = useProjectPrivacy().maskClass(projectId);
	const { state, load } = useTaskPrRefPreview(`seq:${seq}`, projectId);
	useEffect(load, [load]);

	const preview = state.status === "ready" && state.preview?.kind === "task" ? state.preview : null;
	let body;
	if (state.status !== "ready") body = <p className="text-fg-3">{t("taskRef.previewLoading")}</p>;
	else if (!preview) body = <p className="text-fg-3">{t("taskRef.previewNotFound")}</p>;
	else {
		const description = preview.task.description?.trim();
		const status = preview.customColumn?.name ?? t(statusKey(preview.target.status));
		body = (
			<>
				<div className="flex min-w-0 flex-wrap items-center gap-1.5">
					<span className="rounded-full bg-raised px-2 py-0.5 text-dense font-medium text-fg-2">{status}</span>
					{preview.labels.map((label) => <LabelChip key={label.id} label={label} size="xs" />)}
				</div>
				{preview.overview && (
					<div>
						<div className={SECTION_TITLE}>{t("agentBatch.detailsOverview")}</div>
						<p className={`${SECTION_TEXT} ${mask}`}><TaskRefText text={preview.overview} contextProjectId={projectId} preview={false} /></p>
					</div>
				)}
				{description && (
					<div>
						<div className={SECTION_TITLE}>{t("agentBatch.detailsDescription")}</div>
						<p className={`${SECTION_TEXT} max-h-40 overflow-y-auto ${mask}`} data-testid="agent-batch-row-description">{description}</p>
					</div>
				)}
				{preview.notes.length > 0 && (
					<div>
						<div className={SECTION_TITLE}>{t("taskRef.previewNotes")}</div>
						<ul className="space-y-1">
							{[...preview.notes].reverse().map((note) => (
								<li key={note.id} className={`${SECTION_TEXT} line-clamp-4 ${mask}`}>
									<TaskRefText text={note.content} contextProjectId={projectId} preview={false} />
								</li>
							))}
						</ul>
					</div>
				)}
				{!preview.overview && !description && preview.notes.length === 0 && (
					<p className="text-fg-3">{t("agentBatch.detailsEmpty")}</p>
				)}
			</>
		);
	}

	return (
		<div id={id} data-testid="agent-batch-row-details" className="ml-10 mr-3 mb-2 space-y-2 rounded-lg bg-base/60 px-3 py-2 text-xs">
			{body}
			<button
				type="button"
				onClick={onOpen}
				title={t("agentBatch.openTaskHint")}
				className="text-xs font-medium text-accent hover:text-accent-emphasis focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent rounded-sm"
				data-testid="agent-batch-row-open"
			>
				{t("taskRef.previewOpen")}
			</button>
		</div>
	);
}
