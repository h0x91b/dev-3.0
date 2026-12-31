import { useEffect, useMemo, useRef, useState } from "react";
import type { UnsavedWork } from "../../shared/types";
import { type Batch, type BatchAction, type BatchAnswer, type BatchRow, removeBatchRows, useAgentBatches } from "../agent-batch-requests";
import { api } from "../rpc";
import { useT, type TFunction, type TranslationKey } from "../i18n";
import { useProjectPrivacy } from "../sensitive-projects";
import { queuedAgentRequests, useUnsolicitedDialogTurn } from "../unsolicited-dialog-turn";
import { unsavedWorkWarnings } from "../utils/confirmTaskCompletion";
import { BatchAsideBar, BatchDialogFrame, BatchRowExpandButton } from "./BatchDialogParts";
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
	hibernate: { title: "agentBatch.titleHibernate", effect: "agentBatch.effectHibernate", confirm: "agentBatch.confirmHibernate" },
};

function formatCountdown(totalSeconds: number): string {
	return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}

/**
 * Host for requests one CLI call bundled (`dev3 task move --task a,b,c`): the
 * first batch takes the unsolicited-dialog turn once its rows have arrived.
 * Every other agent dialog keeps its own path.
 */
export function AgentBatchRequestHost({ answer, onApproved, held = false }: {
	answer: BatchAnswer;
	onApproved?: (rows: BatchRow[]) => void;
	/** A `confirm()` dialog is on screen: the batch waits rather than stack over it. A batch already shown stays. */
	held?: boolean;
}) {
	const batches = useAgentBatches();
	const current = batches[0] ?? null;
	const [settledId, setSettledId] = useState<string | null>(null);
	const complete = current !== null && current.rows.length >= current.size;
	const firstArrivedAt = current ? Math.min(...current.rows.map((r) => r.arrivedAt)) : undefined;
	useEffect(() => {
		if (!current || firstArrivedAt === undefined || settledId === current.id) return;
		// Sticky once settled: a row answered elsewhere must not close a dialog the user is reading.
		if (complete) {
			setSettledId(current.id);
			return;
		}
		const timer = setTimeout(() => setSettledId(current.id), Math.max(0, firstArrivedAt + BATCH_SETTLE_MS - Date.now()));
		return () => clearTimeout(timer);
	}, [current, complete, settledId, firstArrivedAt]);
	const ready = current !== null && (complete || settledId === current.id);
	// An all-launch batch waits for a pause only so long, like a lone launch; one that destroys work keeps the full rule.
	const onScreen = useUnsolicitedDialogTurn(ready ? `batch:${current.id}` : null, !held, true, {
		boundedWait: current !== null && current.rows.every((r) => r.kind === "launch"),
		boundFrom: firstArrivedAt,
	});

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

	// Hibernate rows count down on the server; the dialog mirrors the earliest deadline.
	const launchRows = useMemo(() => batch.rows.filter((r) => r.kind === "launch"), [batch.rows]);
	const [deadlines, setDeadlines] = useState<Record<string, number | null>>({});
	const autoApproveAt = launchRows.reduce<number | null>((earliest, { requestId }) => {
		const at = deadlines[requestId] ?? null;
		return at === null ? earliest : Math.min(earliest ?? at, at);
	}, null);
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
					if (!heldRef.current) setDeadlines((prev) => ({ ...prev, [row.requestId]: at }));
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

	// A user took one row over elsewhere: hold the others too, or they could still approve themselves.
	useEffect(() => {
		const onHeld = (e: Event) => {
			if (heldRef.current || !launchRows.some((row) => row.requestId === (e as CustomEvent<{ requestId: string }>).detail?.requestId)) return;
			heldRef.current = true;
			setDeadlines({});
			for (const row of launchRows) api.request.holdAgentLaunchAutoApprove({ requestId: row.requestId }).catch(() => {});
		};
		// Nobody touched it: that row's CLI left or came back, and the other rows keep their own countdown.
		const onCountdownChanged = (e: Event) => {
			const change = (e as CustomEvent<{ requestId: string; autoApproveAt: number | null }>).detail;
			if (heldRef.current || !launchRows.some((row) => row.requestId === change?.requestId)) return;
			setDeadlines((prev) => ({ ...prev, [change.requestId]: change.autoApproveAt }));
		};
		window.addEventListener("rpc:agentLaunchAutoApproveHeld", onHeld);
		window.addEventListener("rpc:agentLaunchCountdownChanged", onCountdownChanged);
		return () => {
			window.removeEventListener("rpc:agentLaunchAutoApproveHeld", onHeld);
			window.removeEventListener("rpc:agentLaunchCountdownChanged", onCountdownChanged);
		};
	}, [launchRows]);

	/** Someone is reading: no row in this batch may approve itself behind their back. */
	function takeOver() {
		if (heldRef.current || launchRows.length === 0) return;
		heldRef.current = true;
		setDeadlines({});
		for (const row of launchRows) api.request.holdAgentLaunchAutoApprove({ requestId: row.requestId }).catch(() => {});
	}

	const [answered, setAnswered] = useState(false);
	// A double click lands before the disabled state renders.
	const answeredRef = useRef(false);
	function finish(approveIncluded: boolean) {
		if (answeredRef.current) return;
		answeredRef.current = true;
		setAnswered(true);
		const approvedRows: BatchRow[] = [];
		for (const row of batch.rows) {
			const approved = approveIncluded && included.has(row.requestId);
			const check = checks[row.requestId];
			const attachedRepo = check && (check.state === "clean" || check.state === "warn") ? check.attachedRepo : null;
			answer(row, approved, { attachedRepo });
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
			<BatchAsideBar
				label={t.plural(copy.title, batch.rows.length)}
				regionLabel={t("agentBatch.asideLabel")}
				resumeLabel={t("agentBatch.backToRequest")}
				dot={danger ? "danger" : "accent"}
				testId="agent-batch-aside"
				resumeTestId="agent-batch-resume"
				onResume={() => setAside(false)}
			/>
		);
	}

	return (
		<BatchDialogFrame
			tone={danger ? "danger" : "accent"}
			labelledBy="agent-batch-title"
			describedBy="agent-batch-effect"
			testId="agent-batch-dialog"
			attrs={{ "data-batch-action": batch.action }}
			onEscape={() => finish(false)}
			onActivity={takeOver}
		>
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

function BatchRowItem({ row, check, checked, late, onToggle, expanded, onToggleExpanded, onOpenTask }: {
	row: BatchRow;
	check: CheckState | undefined;
	checked: boolean;
	late: boolean;
	onToggle: () => void;
	expanded: boolean;
	onToggleExpanded: () => void;
	onOpenTask: (target: TaskSeqTarget) => void;
}) {
	const t = useT();
	const { maskClass } = useProjectPrivacy();
	const mask = maskClass(row.projectId);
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
					<BatchRowExpandButton
						expanded={expanded}
						controls={detailsId}
						label={t(expanded ? "agentBatch.hideDetails" : "agentBatch.showDetails", { seq: seq ?? "" })}
						testId="agent-batch-row-expand"
						onToggle={onToggleExpanded}
					/>
				)}
			</div>
			{expanded && seqNumber !== null && <AgentBatchRowDetails id={detailsId} seq={seqNumber} projectId={row.projectId} onOpen={open} />}
		</li>
	);
}
