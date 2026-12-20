import { useEffect, useRef, useState } from "react";
import type { CompletionOffer } from "../completion-offers";
import { useT } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";
import { startCompletionSoundBatch } from "../task-sounds";
import { openTaskBySeq, type TaskSeqTarget } from "../task-ref-open";
import { useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import AgentRequestDialogScope from "./AgentRequestDialogScope";
import { AgentBatchRowDetails } from "./AgentBatchRowDetails";
import { BatchAsideBar, BatchDialogFrame, BatchRowExpandButton } from "./BatchDialogParts";
import ControlMenu from "./ControlMenu";
import LabelChip from "./LabelChip";
import PriorityBadge from "./PriorityBadge";
import { TaskSeqLink } from "./TaskSeqLink";

/** Buttons ignore a click this soon after the list appears: it may have just replaced a single dialog under the pointer. */
export const MERGE_BATCH_ARM_MS = 600;

/**
 * Every "branch merged → is the task complete?" offer asking in the dialog at once,
 * as one checklist grouped by project. Ticked rows complete with one chime; the rest
 * answer Not now. Rows come and go with the offer store, so a merge that lands while
 * it is open joins the list (unticked, marked New) and an offer answered elsewhere leaves it.
 * A New row the user never ticked is not answered: the list opens afresh with it, still unticked
 * and New, so a second Complete click cannot finish a task nobody looked at.
 */
export function MergeCompletionBatchHost({ sessionId, offers, onShown }: {
	/** Stable while the list stays open: the dialog's turn and its ticks belong to it. */
	sessionId: string;
	offers: readonly CompletionOffer[];
	/** The list is on screen: the single dialog it replaces may close. */
	onShown: () => void;
}) {
	// Takes a free turn at once, as the single merge dialog it grows out of did. It holds
	// queued agent requests while the user works through it, as that dialog did by leaving
	// the turn free (`agentRequestsHeldForInput`): without it they would approve themselves mid-list.
	const onScreen = useUnsolicitedDialogTurn(`merge-batch:${sessionId}`, true, true, { waitForQuiet: false });
	// Bumped by each answer: rows left unanswered get a fresh, re-armed list and stay New there.
	const [round, setRound] = useState<{ n: number; carried: ReadonlySet<string> }>({ n: 0, carried: new Set() });
	const latestShown = useRef(onShown);
	latestShown.current = onShown;
	useEffect(() => { if (onScreen) latestShown.current(); }, [onScreen]);
	if (!onScreen || offers.length === 0) return null;
	return (
		<AgentRequestDialogScope>
			<MergeCompletionBatchModal
				key={round.n}
				offers={offers}
				carried={round.carried}
				onAnswered={(left) => setRound((prev) => ({ n: prev.n + 1, carried: new Set(left) }))}
			/>
		</AgentRequestDialogScope>
	);
}

interface ProjectGroup {
	projectId: string;
	name: string;
	offers: CompletionOffer[];
}

/** Rows grouped by project, each group where its first row arrived, rows in arrival order. */
function groupByProject(offers: readonly CompletionOffer[]): ProjectGroup[] {
	const groups = new Map<string, ProjectGroup>();
	for (const offer of offers) {
		const group = groups.get(offer.projectId);
		if (group) group.offers.push(offer);
		else groups.set(offer.projectId, { projectId: offer.projectId, name: offer.dialogInfo?.projectName ?? "", offers: [offer] });
	}
	return [...groups.values()];
}

export function MergeCompletionBatchModal({ offers, carried, onAnswered }: {
	offers: readonly CompletionOffer[];
	/** New rows an earlier answer left pending: they open unticked and New again. */
	carried?: ReadonlySet<string>;
	/** The answer settled every row but `left`: New rows the user never ticked. */
	onAnswered?: (left: string[]) => void;
}) {
	const t = useT();
	const [shownAt] = useState(() => Date.now());
	const [isArmed, setIsArmed] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setIsArmed(true), MERGE_BATCH_ARM_MS);
		return () => clearTimeout(timer);
	}, []);
	const [aside, setAside] = useState(false);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
	const isNew = (o: CompletionOffer) => o.offeredAt > shownAt || carried?.has(o.id) === true;
	const [included, setIncluded] = useState<ReadonlySet<string>>(() => new Set(offers.filter((o) => !isNew(o)).map((o) => o.id)));
	const answered = useRef(false);

	const ids = offers.map((o) => o.id);
	const selected = ids.filter((id) => included.has(id)).length;
	const allSelected = selected === ids.length;

	function finish(complete: boolean) {
		if (answered.current) return;
		answered.current = true;
		const completing = complete ? offers.filter((o) => included.has(o.id)) : [];
		// Not now suppresses a row until its branch merges again, which may never happen: an
		// unticked New row keeps asking, unless it is all the list shows and Not now means it.
		const onlyNew = offers.every(isNew);
		const answering = offers.filter((o) => !isNew(o) || included.has(o.id) || (onlyNew && !complete));
		startCompletionSoundBatch(completing.map((o) => o.taskId));
		for (const offer of answering) offer.answer(completing.includes(offer));
		onAnswered?.(offers.filter((o) => !answering.includes(o)).map((o) => o.id));
	}

	const toggle = (id: string) => setIncluded((prev) => {
		const next = new Set(prev);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		return next;
	});
	const toggleAll = () => setIncluded(allSelected ? new Set() : new Set(ids));
	const toggleExpanded = (id: string) => setExpandedIds((prev) => {
		const next = new Set(prev);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		return next;
	});
	const openTask = (target: TaskSeqTarget) => {
		setAside(true);
		void openTaskBySeq(target, { t });
	};

	const selectAllRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (selectAllRef.current) selectAllRef.current.indeterminate = selected > 0 && !allSelected;
	}, [selected, allSelected, aside]);

	if (aside) {
		return (
			<BatchAsideBar
				label={t.plural("mergeBatch.asideTitle", offers.length)}
				regionLabel={t("mergeBatch.asideLabel")}
				resumeLabel={t("mergeBatch.backToList")}
				dot="success"
				testId="merge-batch-aside"
				resumeTestId="merge-batch-resume"
				onResume={() => setAside(false)}
			/>
		);
	}

	return (
		<BatchDialogFrame tone="neutral" labelledBy="merge-batch-title" describedBy="merge-batch-message" testId="merge-batch-dialog" onEscape={() => finish(false)}>
			<div className="px-6 pt-6 pb-3 space-y-3 shrink-0">
				<div className="inline-flex items-center gap-2 text-success text-xs font-semibold uppercase tracking-[0.08em]">
					<span className="grid h-5 w-5 place-items-center rounded-full bg-success/15 text-sm leading-none" aria-hidden>✓</span>
					{t("mergeBatch.kicker")}
				</div>
				<h2 id="merge-batch-title" className="text-fg text-xl font-semibold tracking-[-0.015em] text-balance">
					{t.plural("mergeBatch.title", offers.length)}
				</h2>
				<p id="merge-batch-message" className="text-fg-2 text-sm leading-relaxed">{t("mergeBatch.message")}</p>
			</div>

			<div className="px-6 flex items-center gap-3 py-2 border-y border-edge shrink-0">
				<input
					ref={selectAllRef}
					id="merge-batch-select-all"
					type="checkbox"
					checked={allSelected}
					onChange={toggleAll}
					className="h-4 w-4 rounded accent-accent"
					data-testid="merge-batch-select-all"
				/>
				<label htmlFor="merge-batch-select-all" className="text-fg-2 text-xs tabular-nums select-none">
					{t("agentBatch.selectedCount", { selected: String(selected), total: String(offers.length) })}
				</label>
			</div>

			<div className="flex-1 min-h-0 overflow-y-auto px-3 py-2" role="group" aria-label={t("mergeBatch.listLabel")}>
				{groupByProject(offers).map((group) => (
					<ProjectRows
						key={group.projectId}
						group={group}
						included={included}
						isNew={isNew}
						expandedIds={expandedIds}
						onToggle={toggle}
						onToggleExpanded={toggleExpanded}
						onOpenTask={openTask}
					/>
				))}
			</div>

			<div className="px-6 pt-3 pb-5 space-y-3 shrink-0 border-t border-edge">
				{offers.some((o) => !isNew(o) && !included.has(o.id)) && <p className="text-fg-3 text-xs" data-testid="merge-batch-unticked-note">{t("mergeBatch.untickedNote")}</p>}
				{/* No autofocus: a stray Enter must not answer every row, as the single dialog it replaces never did. */}
				<div className={`flex flex-wrap items-center justify-end gap-2 transition-opacity duration-150 ${isArmed ? "" : "opacity-60"}`}>
					<button
						type="button"
						aria-disabled={!isArmed || undefined}
						data-testid="merge-batch-not-now"
						onClick={() => { if (isArmed) finish(false); }}
						className="px-4 py-2 text-sm whitespace-nowrap rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors active:scale-[0.96]"
					>
						{t("app.branchMergedNotNow")}
					</button>
					<button
						type="button"
						aria-disabled={!isArmed || undefined}
						data-testid="merge-batch-complete"
						disabled={selected === 0}
						onClick={() => { if (isArmed) finish(true); }}
						className={`px-4 py-2 text-sm whitespace-nowrap rounded-lg text-white transition-colors tabular-nums ${
							selected === 0 ? "bg-fg-muted/40 cursor-not-allowed" : "bg-accent-fill hover:bg-accent-fill-hover active:scale-[0.96]"
						}`}
					>
						{t.plural("mergeBatch.complete", selected)}
					</button>
				</div>
			</div>
		</BatchDialogFrame>
	);
}

function ProjectRows({ group, included, isNew, expandedIds, onToggle, onToggleExpanded, onOpenTask }: {
	group: ProjectGroup;
	included: ReadonlySet<string>;
	isNew: (offer: CompletionOffer) => boolean;
	expandedIds: ReadonlySet<string>;
	onToggle: (id: string) => void;
	onToggleExpanded: (id: string) => void;
	onOpenTask: (target: TaskSeqTarget) => void;
}) {
	const { maskClass } = useProjectPrivacy();
	const headingId = `merge-batch-project-${group.projectId}`;
	return (
		<section aria-labelledby={headingId} data-testid="merge-batch-project" data-project-id={group.projectId}>
			<h3 id={headingId} className={`px-3 pt-2 pb-1 text-dense font-semibold uppercase tracking-[0.07em] text-fg-3 truncate ${maskClass(group.projectId)}`}>
				{group.name || group.projectId}
			</h3>
			<ul>
				{group.offers.map((offer) => (
					<MergeRow
						key={offer.id}
						offer={offer}
						checked={included.has(offer.id)}
						late={isNew(offer)}
						expanded={expandedIds.has(offer.id)}
						onToggle={() => onToggle(offer.id)}
						onToggleExpanded={() => onToggleExpanded(offer.id)}
						onOpenTask={onOpenTask}
					/>
				))}
			</ul>
		</section>
	);
}

function MergeRow({ offer, checked, late, expanded, onToggle, onToggleExpanded, onOpenTask }: {
	offer: CompletionOffer;
	checked: boolean;
	late: boolean;
	expanded: boolean;
	onToggle: () => void;
	onToggleExpanded: () => void;
	onOpenTask: (target: TaskSeqTarget) => void;
}) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const mask = maskClass(offer.projectId);
	const info = offer.dialogInfo;
	const title = info?.title ?? "";
	const seq = info?.seqLabel;
	const parsedSeq = seq ? Number.parseInt(seq, 10) : Number.NaN;
	const seqNumber = Number.isFinite(parsedSeq) ? parsedSeq : null;
	const target: TaskSeqTarget | null = seqNumber !== null ? { seq: seqNumber, projectId: offer.projectId, taskId: offer.taskId } : null;
	const open = () => { if (target) onOpenTask(target); };
	const link = target ? { ...target, onOpen: open, hint: t("mergeBatch.openTaskHint") } : null;
	const inputId = `merge-batch-row-${offer.id}`;
	const titleId = `${inputId}-title`;
	const detailsId = `${inputId}-details`;
	const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
	const menuButton = useRef<HTMLButtonElement>(null);
	const rowActions = t("mergeBatch.rowActions", { seq: seq ?? "" });

	return (
		<li data-testid="merge-batch-row" data-task-id={offer.taskId} data-checked={checked || undefined}>
			<div className="flex items-start rounded-lg hover:bg-overlay-hover">
				{/* The title is a link, so it sits outside the label: one click must not both open and toggle. */}
				<label htmlFor={inputId} className="shrink-0 cursor-pointer py-2 pl-3 pr-3">
					<input id={inputId} type="checkbox" checked={checked} onChange={onToggle} aria-labelledby={titleId} className="mt-0.5 h-4 w-4 rounded accent-accent" />
				</label>
				<div className="min-w-0 flex-1 py-2 space-y-1">
					<div className="flex min-w-0 items-baseline gap-2">
						{seq && (link ? <span className="shrink-0"><TaskSeqLink {...link} label={`#${seq}`} /></span> : <span className="shrink-0 font-mono text-xs text-fg-3 tabular-nums">#{seq}</span>)}
						{info?.priority && <PriorityBadge priority={info.priority} className="shrink-0 self-center" />}
						<span id={titleId} className={`min-w-0 truncate text-sm text-fg ${mask}`}>
							{link ? <TaskSeqLink {...link} label={title} appearance="title" /> : title}
						</span>
						{late && <span className="shrink-0 rounded-full bg-accent/15 px-1.5 text-dense font-medium text-accent">{t("agentBatch.newRow")}</span>}
					</div>
					{info?.body && !expanded && (
						<label htmlFor={inputId} className={`block cursor-pointer truncate text-xs leading-snug text-fg-2 ${mask}`} data-testid="merge-batch-row-summary">{info.body}</label>
					)}
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						{info?.labels?.map((label) => <LabelChip key={label.id} label={label} size="xs" />)}
						<span className="inline-flex min-w-0 items-center gap-1 text-dense text-fg-3">
							<span className="text-success" aria-hidden>✓</span>
							<span>{t("app.branchMergedStatus")}</span>
							<span className={`min-w-0 truncate font-mono ${mask}`} data-testid="merge-batch-row-branch">{offer.branchName}</span>
						</span>
					</div>
				</div>
				{link && (
					<BatchRowExpandButton
						expanded={expanded}
						controls={detailsId}
						label={t(expanded ? "agentBatch.hideDetails" : "agentBatch.showDetails", { seq: seq ?? "" })}
						testId="merge-batch-row-expand"
						onToggle={onToggleExpanded}
					/>
				)}
				<button
					ref={menuButton}
					type="button"
					aria-haspopup="menu"
					aria-expanded={menuPos !== null}
					aria-label={rowActions}
					title={rowActions}
					onClick={() => {
						const rect = menuButton.current?.getBoundingClientRect();
						if (rect) setMenuPos({ top: rect.bottom + 4, left: rect.right - 160 });
					}}
					className="my-1 mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fg-3 transition-[color,background-color,transform] duration-150 hover:bg-overlay-hover hover:text-fg motion-safe:active:scale-[0.96] focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
					data-testid="merge-batch-row-menu"
				>
					<span aria-hidden className="text-sm leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}>{"\u{F01D9}"}</span>
				</button>
				{menuPos && (
					<ControlMenu
						pos={menuPos}
						label={rowActions}
						onClose={() => { setMenuPos(null); menuButton.current?.focus(); }}
						entries={[{ key: "manual", label: t("app.branchMergedManualCompletion"), onSelect: () => offer.answer("manual") }]}
					/>
				)}
			</div>
			{expanded && seqNumber !== null && <AgentBatchRowDetails id={detailsId} seq={seqNumber} projectId={offer.projectId} onOpen={open} />}
		</li>
	);
}
