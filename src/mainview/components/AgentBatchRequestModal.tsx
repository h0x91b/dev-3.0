import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CodingAgent, UnsavedWork } from "../../shared/types";
import { type Batch, type BatchAction, type BatchAnswer, type BatchRow, removeBatchRows, useAgentBatches } from "../agent-batch-requests";
import { api } from "../rpc";
import { useT, type TFunction, type TranslationKey } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";
import { queuedAgentRequests, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { UNSOLICITED_DIALOG_QUIET_MS, useDialogKeyboardGuard } from "../utils/dialog-keyboard-guard";
import { unsavedWorkWarnings } from "../utils/confirmTaskCompletion";
import { useFocusTrap } from "../utils/useFocusTrap";
import AgentRequestDialogScope from "./AgentRequestDialogScope";
import ApprovalReasonNote from "./ApprovalReasonNote";
import { AgentBatchRowDetails } from "./AgentBatchRowDetails";
import { TaskSeqLink } from "./TaskSeqLink";
import { openTaskBySeq, type TaskSeqTarget } from "../task-ref-open";

/** How long the first rows of a batch wait for the rest of the CLI call before the dialog may open. */
export const BATCH_SETTLE_MS = 1_200;

type CheckState =
	| { state: "pending" }
	| { state: "clean"; attachedRepo: string | null }
	| { state: "warn"; text: string; attachedRepo: string | null }
	| { state: "unknown" }
	| { state: "none" };

const DESTRUCTIVE: readonly BatchAction[] = ["complete", "cancel", "reset"];

const COPY: Record<BatchAction, { title: string; effect: TranslationKey; confirm: string }> = {
	complete: { title: "agentBatch.titleComplete", effect: "agentBatch.effectComplete", confirm: "agentBatch.confirmComplete" },
	cancel: { title: "agentBatch.titleCancel", effect: "agentBatch.effectCancel", confirm: "agentBatch.confirmCancel" },
	reset: { title: "agentBatch.titleReset", effect: "agentBatch.effectReset", confirm: "agentBatch.confirmReset" },
	start: { title: "agentBatch.titleStart", effect: "agentBatch.effectStart", confirm: "agentBatch.confirmStart" },
	hibernate: { title: "agentBatch.titleHibernate", effect: "agentBatch.effectHibernate", confirm: "agentBatch.confirmHibernate" },
	wake: { title: "agentBatch.titleWake", effect: "agentBatch.effectWake", confirm: "agentBatch.confirmWake" },
};

function formatCountdown(totalSeconds: number): string {
	return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

/**
 * Host for requests one CLI call bundled (`dev3 task move --task a,b,c`): the
 * first batch takes the unsolicited-dialog turn once its rows have arrived.
 * Every other agent dialog keeps its own path.
 */
export function AgentBatchRequestHost({ answer, onApproved }: { answer: BatchAnswer; onApproved?: (rows: BatchRow[]) => void }) {
	const batches = useAgentBatches();
	const current = batches[0] ?? null;
	const [settledId, setSettledId] = useState<string | null>(null);
	const complete = current !== null && current.rows.length >= current.size;
	useEffect(() => {
		if (!current || settledId === current.id) return;
		// Sticky once settled: a row answered elsewhere must not close a dialog the user is reading.
		if (complete) {
			setSettledId(current.id);
			return;
		}
		const firstAt = Math.min(...current.rows.map((r) => r.arrivedAt));
		const timer = setTimeout(() => setSettledId(current.id), Math.max(0, firstAt + BATCH_SETTLE_MS - Date.now()));
		return () => clearTimeout(timer);
	}, [current, complete, settledId]);
	const ready = current !== null && (complete || settledId === current.id);
	const onScreen = useUnsolicitedDialogTurn(ready ? `batch:${current.id}` : null, true, true);

	// Launch rows still waiting for the turn are held for an active user, like the launch queue.
	useEffect(() => {
		queuedAgentRequests.batchIds = batches
			.filter((b) => !(onScreen && b === current))
			.flatMap((b) => b.rows.filter((r) => r.kind === "launch").map((r) => r.requestId));
	}, [batches, current, onScreen]);
	useEffect(() => () => { queuedAgentRequests.batchIds = []; }, []);

	if (!current || !onScreen) return null;
	// Answering the batch is not work elsewhere; opening a task from it still is (`openTaskBySeq`).
	return (
		<AgentRequestDialogScope>
			<AgentBatchRequestModal key={current.id} batch={current} answer={answer} onApproved={onApproved} />
		</AgentRequestDialogScope>
	);
}

function checkFor(row: BatchRow, status: UnsavedWork, t: TFunction): CheckState {
	const attachedRepo = row.subject?.attachedRepo ?? null;
	const warnings = unsavedWorkWarnings(status, t);
	return warnings.length > 0 ? { state: "warn", text: warnings.join(" · "), attachedRepo } : { state: "clean", attachedRepo };
}

export function AgentBatchRequestModal({ batch, answer, onApproved }: { batch: Batch; answer: BatchAnswer; onApproved?: (rows: BatchRow[]) => void }) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const [shownAt] = useState(() => Date.now());
	// The user opened one of the tasks: the dialog steps aside into a bar until they come back.
	const [aside, setAside] = useState(false);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
	const destructive = DESTRUCTIVE.includes(batch.action);
	const danger = batch.action === "cancel" || batch.action === "reset";
	const copy = COPY[batch.action];
	const agentNames = useAgentNames(batch.action === "start");

	const [checks, setChecks] = useState<Record<string, CheckState>>({});
	const [included, setIncluded] = useState<Set<string>>(() => new Set());
	// A row the user ticked or unticked keeps that choice, whatever its check says later.
	const touched = useRef(new Set<string>());
	const started = useRef(new Set<string>());

	// Each row gets its own verdict: the same unsaved-work check the single dialog runs.
	useEffect(() => {
		for (const row of batch.rows) {
			if (started.current.has(row.requestId)) continue;
			started.current.add(row.requestId);
			// Arrived while the dialog was already up: the user has not seen it, so it starts unticked.
			const late = row.arrivedAt > shownAt;
			const decide = (check: CheckState) => {
				setChecks((prev) => ({ ...prev, [row.requestId]: check }));
				if (late || touched.current.has(row.requestId)) return;
				if (check.state === "clean" || check.state === "none") {
					setIncluded((prev) => new Set(prev).add(row.requestId));
				}
			};
			if (!destructive || row.nothingToDestroy) {
				decide({ state: "none" });
				continue;
			}
			setChecks((prev) => ({ ...prev, [row.requestId]: { state: "pending" } }));
			api.request.getUnsavedWork({ taskId: row.taskId, projectId: row.projectId, expectedAttachedRepo: row.subject?.attachedRepo ?? null })
				.then((status) => decide(checkFor(row, status, t)))
				.catch(() => decide({ state: "unknown" }));
		}
	}, [batch.rows, destructive, shownAt, t]);

	// Launch rows count down on the server; the dialog mirrors the earliest deadline.
	const launchRows = useMemo(() => batch.rows.filter((r) => r.kind === "launch"), [batch.rows]);
	const [autoApproveAt, setAutoApproveAt] = useState<number | null>(null);
	const heldRef = useRef(false);
	const shownRef = useRef(new Set<string>());
	useEffect(() => {
		for (const row of launchRows) {
			if (shownRef.current.has(row.requestId)) continue;
			shownRef.current.add(row.requestId);
			if (heldRef.current) {
				api.request.holdAgentLaunchAutoApprove({ requestId: row.requestId }).catch(() => {});
				continue;
			}
			api.request.markAgentRequestShown({ requestId: row.requestId })
				.then(({ autoApproveAt: at }) => {
					if (at !== null && !heldRef.current) setAutoApproveAt((prev) => (prev === null ? at : Math.min(prev, at)));
				})
				.catch(() => {});
		}
	}, [launchRows]);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (autoApproveAt === null) return;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [autoApproveAt]);

	/** Someone is reading: no launch in this batch may start on its own behind their back. */
	function takeOver() {
		if (heldRef.current || launchRows.length === 0) return;
		heldRef.current = true;
		setAutoApproveAt(null);
		for (const row of launchRows) api.request.holdAgentLaunchAutoApprove({ requestId: row.requestId }).catch(() => {});
	}

	const [answered, setAnswered] = useState(false);
	function finish(approveIncluded: boolean) {
		if (answered) return;
		setAnswered(true);
		const approvedRows: BatchRow[] = [];
		for (const row of batch.rows) {
			const approved = approveIncluded && included.has(row.requestId);
			const check = checks[row.requestId];
			const attachedRepo = check && (check.state === "clean" || check.state === "warn") ? check.attachedRepo : null;
			const plainLaunch = row.kind === "launch" && !row.launch?.sessionAction && !row.launch?.resume;
			answer(row, approved, {
				attachedRepo,
				...(approved && plainLaunch ? { launch: { variants: [row.launch?.suggested ?? { agentId: null, configId: null }] } } : {}),
			});
			if (approved) approvedRows.push(row);
		}
		removeBatchRows(batch.rows.map((r) => r.requestId));
		if (approvedRows.length > 0) onApproved?.(approvedRows);
	}

	const openTask = (target: TaskSeqTarget) => {
		takeOver();
		setAside(true);
		void openTaskBySeq(target, { t });
	};
	const toggleExpanded = (requestId: string) => setExpandedIds((prev) => {
		const next = new Set(prev);
		if (next.has(requestId)) next.delete(requestId);
		else next.add(requestId);
		return next;
	});

	const toggle = (requestId: string) => {
		takeOver();
		touched.current.add(requestId);
		setIncluded((prev) => {
			const next = new Set(prev);
			if (next.has(requestId)) next.delete(requestId);
			else next.add(requestId);
			return next;
		});
	};
	const ids = batch.rows.map((r) => r.requestId);
	const selected = ids.filter((id) => included.has(id)).length;
	const allSelected = selected === ids.length;
	const toggleAll = () => {
		takeOver();
		for (const id of ids) touched.current.add(id);
		setIncluded(allSelected ? new Set() : new Set(ids));
	};
	const checking = batch.rows.filter((r) => checks[r.requestId]?.state === "pending").length;
	const anyWarned = batch.rows.some((r) => {
		const s = checks[r.requestId]?.state;
		return s === "warn" || s === "unknown";
	});
	const missing = batch.size - batch.rows.length;
	const requester = batch.rows[0]?.requester;
	const reason = batch.rows[0]?.reason;
	const canApprove = !answered && selected > 0 && checking === 0;
	const remaining = autoApproveAt === null ? null : Math.max(0, Math.ceil((autoApproveAt - now) / 1000));

	const selectAllRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (selectAllRef.current) selectAllRef.current.indeterminate = selected > 0 && !allSelected;
	}, [selected, allSelected, aside]);

	if (aside) {
		return (
			<div
				className="fixed inset-x-0 bottom-4 z-[90] mx-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-3 rounded-xl bg-overlay py-2 pl-4 pr-2 shadow-2xl"
				role="region"
				aria-label={t("agentBatch.asideLabel")}
				data-testid="agent-batch-aside"
			>
				<span className={`h-2 w-2 shrink-0 rounded-full ${danger ? "bg-danger" : "bg-accent"}`} aria-hidden />
				<span className="min-w-0 truncate text-sm text-fg">{t.plural(copy.title, batch.rows.length)}</span>
				<button
					type="button"
					onClick={() => setAside(false)}
					className="shrink-0 rounded-lg bg-accent-fill px-3 py-1.5 text-sm text-white transition-[background-color,transform] duration-150 hover:bg-accent-fill-hover active:scale-[0.96]"
					data-testid="agent-batch-resume"
				>
					{t("agentBatch.backToRequest")}
				</button>
			</div>
		);
	}

	return (
		<BatchDialogFrame action={batch.action} danger={danger} onEscape={() => finish(false)} onActivity={takeOver}>
				<div className="px-6 pt-6 pb-3 space-y-3 shrink-0">
					<div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium ${danger ? "bg-danger/15 text-danger" : "bg-accent/15 text-accent"}`}>
						<span className="text-sm leading-none" style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }} aria-hidden>{"\u{F06A9}"}</span>
						{t("confirmDialog.agentBadge")}
					</div>
					<h2 id="agent-batch-title" className="text-fg text-lg font-semibold text-balance">
						{t.plural(copy.title, batch.rows.length)}
					</h2>
					{requester && (
						<p className={`text-fg-3 text-xs truncate ${maskClass(requester.projectId)}`} data-testid="agent-batch-requester">
							{t("agentBatch.askedBy", { seq: String(requester.seq), title: requester.title })}
						</p>
					)}
					<p id="agent-batch-effect" className="text-fg-2 text-sm leading-relaxed">{t(copy.effect)}</p>
					{reason && <ApprovalReasonNote reason={reason} tone={danger ? "danger" : "accent"} projectId={batch.rows[0]?.projectId} requesterProjectId={requester?.projectId} />}
				</div>

				<div className="px-6 flex items-center gap-3 py-2 border-y border-edge shrink-0">
					<input
						ref={selectAllRef}
						id="agent-batch-select-all"
						type="checkbox"
						checked={allSelected}
						onChange={toggleAll}
						className="h-4 w-4 rounded accent-accent"
						data-testid="agent-batch-select-all"
					/>
					<label htmlFor="agent-batch-select-all" className="text-fg-2 text-xs tabular-nums select-none">
						{t("agentBatch.selectedCount", { selected: String(selected), total: String(batch.rows.length) })}
					</label>
				</div>

				<ul className="flex-1 min-h-0 overflow-y-auto px-3 py-2" aria-label={t("agentBatch.listLabel")}>
					{batch.rows.map((row) => (
						<BatchRowItem
							key={row.requestId}
							row={row}
							check={checks[row.requestId]}
							checked={included.has(row.requestId)}
							late={row.arrivedAt > shownAt}
							agentNames={agentNames}
							onToggle={() => toggle(row.requestId)}
							expanded={expandedIds.has(row.requestId)}
							onToggleExpanded={() => toggleExpanded(row.requestId)}
							onOpenTask={openTask}
						/>
					))}
				</ul>

				<div className="px-6 pt-3 pb-5 space-y-3 shrink-0 border-t border-edge">
					{anyWarned && <p className="text-warning-strong text-xs" data-testid="agent-batch-warned">{t("agentBatch.warnedUnticked")}</p>}
					{missing > 0 && <p className="text-fg-3 text-xs">{t.plural("agentBatch.missing", missing)}</p>}
					{remaining !== null && (
						<p className="text-fg-3 text-xs tabular-nums" data-testid="agent-batch-countdown">{t("agentLaunch.autoApproveIn", { time: formatCountdown(remaining) })}</p>
					)}
					<div className="flex flex-wrap items-center justify-end gap-2">
						{checking > 0 && (
							<span className="mr-auto inline-flex items-center gap-2 text-fg-3 text-xs">
								<span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-fg-3/30 border-t-fg-3 motion-reduce:animate-none" aria-hidden />
								{t.plural("agentBatch.checking", checking)}
							</span>
						)}
						<button
							type="button"
							autoFocus
							data-testid="agent-batch-decline"
							onClick={() => finish(false)}
							className="px-4 py-2 text-sm whitespace-nowrap rounded-lg text-fg-2 hover:text-fg hover:bg-overlay-hover transition-colors active:scale-[0.96]"
						>
							{t("agentBatch.declineAll")}
						</button>
						<button
							type="button"
							data-testid="agent-batch-approve"
							disabled={!canApprove}
							onClick={() => finish(true)}
							className={`px-4 py-2 text-sm whitespace-nowrap rounded-lg text-white transition-colors tabular-nums ${
								!canApprove
									? "bg-fg-muted/40 cursor-not-allowed"
									: destructive ? "bg-danger-fill hover:bg-danger-fill-hover active:scale-[0.96]" : "bg-accent-fill hover:bg-accent-fill-hover active:scale-[0.96]"
							}`}
						>
							{t.plural(copy.confirm, selected)}
						</button>
					</div>
				</div>
		</BatchDialogFrame>
	);
}

function useAgentNames(enabled: boolean): Map<string, string> {
	const [names, setNames] = useState<Map<string, string>>(() => new Map());
	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;
		api.request.getAgents().then((agents: CodingAgent[]) => {
			if (!cancelled) setNames(new Map(agents.map((a) => [a.id, a.name])));
		}).catch(() => {});
		return () => { cancelled = true; };
	}, [enabled]);
	return names;
}

/** The modal chrome. Its focus trap and keyboard guard exist only while it is on screen, never behind the aside bar. */
function BatchDialogFrame({ action, danger, onEscape, onActivity, children }: { action: BatchAction; danger: boolean; onEscape: () => void; onActivity: () => void; children: ReactNode }) {
	const trapRef = useFocusTrap<HTMLDivElement>();
	useDialogKeyboardGuard(trapRef, { quietMs: UNSOLICITED_DIALOG_QUIET_MS, onEscape, onKeyActivity: onActivity });
	return (
		<div
			className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50"
			onMouseDown={(e) => { if (e.target === e.currentTarget) e.preventDefault(); }}
			onPointerDownCapture={onActivity}
		>
			<div
				ref={trapRef}
				role="dialog"
				aria-modal="true"
				aria-labelledby="agent-batch-title"
				aria-describedby="agent-batch-effect"
				tabIndex={-1}
				data-testid="agent-batch-dialog"
				data-batch-action={action}
				className={`bg-overlay rounded-2xl shadow-2xl border w-[34rem] max-w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden outline-none ${
					danger ? "border-danger ring-2 ring-danger/30" : "border-accent/40"
				}`}
			>
				{children}
			</div>
		</div>
	);
}

function BatchRowItem({ row, check, checked, late, agentNames, onToggle, expanded, onToggleExpanded, onOpenTask }: {
	row: BatchRow;
	check: CheckState | undefined;
	checked: boolean;
	late: boolean;
	agentNames: Map<string, string>;
	onToggle: () => void;
	expanded: boolean;
	onToggleExpanded: () => void;
	onOpenTask: (target: TaskSeqTarget) => void;
}) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const mask = maskClass(row.projectId);
	const isLaunch = row.kind === "launch" && !row.launch?.sessionAction && !row.launch?.resume;
	const inputId = `agent-batch-row-${row.requestId}`;
	const detailsId = `${inputId}-details`;
	const titleId = `${inputId}-title`;
	const seq = row.subject?.seqLabel;
	const parsedSeq = seq ? Number.parseInt(seq, 10) : Number.NaN;
	const seqNumber = Number.isFinite(parsedSeq) ? parsedSeq : null;
	const target: TaskSeqTarget | null = seqNumber !== null ? { seq: seqNumber, projectId: row.projectId, taskId: row.taskId } : null;
	const open = () => { if (target) onOpenTask(target); };
	const link = target ? { ...target, onOpen: open, hint: t("agentBatch.openTaskHint") } : null;

	let detail: { text: string; tone: string } | null = null;
	if (check?.state === "pending") detail = { text: t("task.checkingBranchState"), tone: "text-fg-3" };
	else if (check?.state === "warn") detail = { text: check.text, tone: "text-warning-strong" };
	else if (check?.state === "unknown") detail = { text: t("agentBatch.checkUnknown"), tone: "text-warning-strong" };
	else if (check?.state === "clean") detail = { text: t("agentBatch.checkClean"), tone: "text-fg-3" };
	else if (row.nothingToDestroy) detail = { text: t("agentBatch.nothingToDestroy"), tone: "text-fg-3" };
	else if (isLaunch) {
		const agentId = row.launch?.suggested?.agentId;
		detail = { text: agentId ? t("agentBatch.withAgent", { agent: agentNames.get(agentId) ?? agentId }) : t("agentBatch.defaultAgent"), tone: "text-fg-3" };
	}

	return (
		<li data-testid="agent-batch-row" data-request-id={row.requestId} data-checked={checked || undefined}>
			<div className="flex items-start rounded-lg hover:bg-overlay-hover">
				{/* The title is a link, so it sits outside the label: one click must not both open and toggle. */}
				<label htmlFor={inputId} className="shrink-0 cursor-pointer py-2 pl-3 pr-3">
					<input id={inputId} type="checkbox" checked={checked} onChange={onToggle} aria-labelledby={titleId} className="mt-0.5 h-4 w-4 rounded accent-accent" />
				</label>
				<div className="min-w-0 flex-1 py-2">
					<div className="flex min-w-0 items-baseline gap-2">
						{seq && (link ? <span className="shrink-0"><TaskSeqLink {...link} label={`#${seq}`} /></span> : <span className="shrink-0 font-mono text-xs text-fg-3 tabular-nums">#{seq}</span>)}
						<span id={titleId} className={`min-w-0 truncate text-sm text-fg ${mask}`}>
							{link ? <TaskSeqLink {...link} label={row.taskTitle} appearance="title" /> : row.taskTitle}
						</span>
						{late && <span className="shrink-0 rounded-full bg-accent/15 px-1.5 text-dense font-medium text-accent">{t("agentBatch.newRow")}</span>}
					</div>
					{detail && (
						<label htmlFor={inputId} className={`mt-0.5 block cursor-pointer text-xs leading-snug ${detail.tone} ${check?.state === "warn" ? mask : ""}`}>{detail.text}</label>
					)}
				</div>
				{link && (
					<button
						type="button"
						onClick={onToggleExpanded}
						aria-expanded={expanded}
						aria-controls={expanded ? detailsId : undefined}
						aria-label={t(expanded ? "agentBatch.hideDetails" : "agentBatch.showDetails", { seq: seq ?? "" })}
						title={t(expanded ? "agentBatch.hideDetails" : "agentBatch.showDetails", { seq: seq ?? "" })}
						className="m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-fg-3 transition-[color,background-color,transform] duration-150 hover:bg-overlay-hover hover:text-fg motion-safe:active:scale-[0.96] focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent"
						data-testid="agent-batch-row-expand"
					>
						<span
							aria-hidden
							className={`text-sm leading-none transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
							style={{ fontFamily: "'JetBrainsMono Nerd Font Mono'" }}
						>
							{"\u{F0142}"}
						</span>
					</button>
				)}
			</div>
			{expanded && seqNumber !== null && <AgentBatchRowDetails id={detailsId} seq={seqNumber} projectId={row.projectId} onOpen={open} />}
		</li>
	);
}
