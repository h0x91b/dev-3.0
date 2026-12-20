import type { Label, TaskPriority } from "../../shared/types";
import LabelChip from "./LabelChip";
import PriorityBadge from "./PriorityBadge";
import { useProjectPrivacy } from "../sensitive-projects";
import { TaskSeqLink } from "./TaskSeqLink";
import { TaskRefText } from "./TaskRefText";
import { openTaskBySeq } from "../task-ref-open";
import { useT } from "../i18n";

export interface TaskDialogSubjectCardProps {
	/** Prominent line — normally the task title. */
	title: string;
	/** Secondary line — normally the task overview. */
	body?: string;
	/** Per-project task id, variant suffix included (e.g. `"1159"`, `"1159-1"`). */
	seqLabel?: string;
	/** Owning project's display name. */
	projectName?: string;
	/** Owning project's id: a sensitive board blurs the card's text in streamer mode. */
	projectId?: string;
	/** The task itself, so `#seq` opens exactly it rather than its variant group's first member. */
	taskId?: string;
	/** Task importance band, shown as a `P{n}` badge in the identity row. */
	priority?: TaskPriority;
	/**
	 * Makes that badge a picker. A launch request holds the pick as part of its
	 * answer; every other dialog writes the task at once without answering.
	 */
	onPriorityChange?: (priority: TaskPriority) => void;
	/** Resolved task labels; read-only chips under the body. */
	labels?: Label[];
	/**
	 * `accent` tints the whole card (the dialog is *about* this task);
	 * `neutral` steps back when the dialog's own content already carries accent;
	 * `danger` marks the task the dialog is about to destroy.
	 */
	tone?: "accent" | "neutral" | "danger";
	/**
	 * Replaces what the title and `#seq` do: a dialog that can park its question passes
	 * one that parks, then opens. Without it both open the task behind the dialog.
	 */
	onTitleClick?: () => void;
	/** Tooltip on that button. */
	titleHint?: string;
}

const OPEN_GLYPH = "\u{F0142}";

/**
 * The "which task is this about" card shared by every dialog that acts on one
 * task — the agent completion confirm, the merge prompt, and the
 * agent launch request. The identity row (seq · project · priority) matters most
 * when the dialog fires while the user is looking at a different board.
 */
function TaskDialogSubjectCard({
	title,
	body,
	seqLabel,
	projectName,
	projectId,
	taskId,
	priority,
	onPriorityChange,
	labels,
	tone = "accent",
	onTitleClick,
	titleHint,
}: TaskDialogSubjectCardProps) {
	const t = useT();
	const mask = useProjectPrivacy().maskClass(projectId);
	const hasIdentityRow = Boolean(seqLabel || projectName || priority);
	// The seq opens the task: the title's own open when the dialog has one, else a plain open behind the dialog.
	const parsedSeq = seqLabel ? Number.parseInt(seqLabel, 10) : Number.NaN;
	const seqNumber = Number.isFinite(parsedSeq) ? parsedSeq : null;
	const openBehind = seqNumber !== null && projectId
		? () => void openTaskBySeq({ seq: seqNumber, projectId, ...(taskId ? { taskId } : {}) }, { t })
		: undefined;
	const openTitle = onTitleClick ?? openBehind;
	const openHint = onTitleClick ? titleHint : t("taskRef.openBehindDialog");
	const iconClass = tone === "neutral" ? "text-fg-3" : tone === "danger" ? "text-danger" : "text-accent";
	const titleClass = tone === "neutral" ? "text-fg" : tone === "danger" ? "text-danger" : "text-accent";
	const linkClass = tone === "neutral" ? "decoration-fg-3/60 hover:decoration-accent" : tone === "danger" ? "decoration-danger/40 hover:decoration-accent" : "decoration-accent/40 hover:decoration-accent";
	const toneClasses = tone === "neutral"
		? "bg-elevated/70 border-edge"
		: tone === "danger"
			? "bg-danger/10 border-danger/40"
			: "bg-accent/10 border-accent/30";

	return (
		<div className={`rounded-xl border px-4 py-3 ${toneClasses}`}>
			{hasIdentityRow && (
				<div className="flex items-center flex-wrap gap-x-2 gap-y-1 mb-2 text-fg-3 text-xs">
					{seqLabel && (seqNumber !== null && projectId
						? <TaskSeqLink seq={seqNumber} projectId={projectId} taskId={taskId} label={`#${seqLabel}`} onOpen={onTitleClick} hint={openHint} />
						: <span className="font-mono text-fg-2">{`#${seqLabel}`}</span>)}
					{projectName && (
						<>
							{seqLabel && <span aria-hidden>·</span>}
							<span className={`truncate max-w-[12rem] ${mask}`}>{projectName}</span>
						</>
					)}
					{priority && (
						<PriorityBadge
							priority={priority}
							onChange={onPriorityChange}
							size="sm"
							className="ml-auto"
						/>
					)}
				</div>
			)}
			<div className="flex items-start gap-2">
				<span
					className={`${iconClass} text-base-lg leading-snug`}
					style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
				>
					{"\u{F0AE2}"}
				</span>
				{/* `text-base` is unusable here: the project defines a `base` color
				    token, so Tailwind also emits text-base as a COLOR utility that
				    overrides text-accent. Use an arbitrary font-size instead. */}
				{/* Underlined at rest: every dialog card is accent, so colour alone does not read as a link. */}
				{openTitle ? (
					<button
						type="button"
						onClick={openTitle}
						aria-label={t("confirmDialog.openTaskLabel", { title })}
						{...(openHint ? { title: openHint, "aria-description": openHint } : {})}
						className={`group/open ${titleClass} ${mask} min-w-0 rounded-sm text-left text-base-lg font-semibold leading-snug ${linkClass} underline decoration-1 underline-offset-[3px] hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60`}
					>
						{title}
						<span
							aria-hidden
							className="ml-1 inline-block align-[-0.1em] opacity-60 transition-[opacity,transform] duration-150 group-hover/open:translate-x-0.5 group-hover/open:opacity-100 motion-reduce:transition-none"
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{OPEN_GLYPH}
						</span>
					</button>
				) : (
					<div className={`${titleClass} ${mask} text-base-lg font-semibold leading-snug`}>
						{title}
					</div>
				)}
			</div>
			{/* The overview is agent-written: its `<pr:N>` / `<seq:N>` read as the app's chips. */}
			{body && <div className={`text-fg-2 text-sm leading-relaxed mt-1.5 whitespace-pre-line ${mask}`}><TaskRefText text={body} contextProjectId={projectId} taskId={taskId} pathLinks={false} /></div>}
			{labels && labels.length > 0 && (
				<div className={`flex items-center flex-wrap gap-1 mt-2 ${mask}`}>
					{labels.map((label) => (
						<LabelChip key={label.id} label={label} size="sm" />
					))}
				</div>
			)}
		</div>
	);
}

export default TaskDialogSubjectCard;
