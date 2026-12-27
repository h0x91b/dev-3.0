/** What the coordinator settled itself: the bar's "Decided for you" and the history in the Session panel. */
import { useEffect, useId, useState } from "react";
import type { DecisionKind } from "../../shared/coordinator-autonomy";
import type { HarnessOwnDecision, HarnessOwnDecisions } from "../../shared/harness-conversation";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { TaskRefText } from "../components/TaskRefText";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { DisclosureSection, FailedLine } from "../task-panels/panel-cards";
import { toast } from "../toast";
import { KIND_LABELS } from "./CoordinatorAutonomy";
import { HarnessIcon } from "./HarnessIcon";
import { SMALL_ACTION } from "./small-action";
import { clockDated } from "./StreamRow";
import { TOUCH_TARGET } from "./touch-target";

interface Chat {
	projectId: string;
	taskId: string;
}

const failed = (taskId: string, message: string) => toast.error(message, { taskId: harnessOwnerTaskId(taskId) });

/** One matter: what was asked, what the coordinator took and why. It opens to every option there was. */
function OwnDecision({ decision, projectId, taskId, dated = false }: Chat & { decision: HarnessOwnDecision; /** In the history: when it was. */ dated?: boolean }) {
	const t = useT();
	const [locale] = useLocale();
	const [open, setOpen] = useState(false);
	const [sending, setSending] = useState(false);
	const optionsId = useId();
	const chosen = decision.options[decision.chosen];
	const when = dated ? clockDated(decision.at, locale) : null;
	const asked = !!decision.undoAskedAt;
	const names = (kinds: readonly DecisionKind[]) => kinds.map((kind) => t(KIND_LABELS[kind].name)).join(", ");
	const undo = async () => {
		if (sending || asked) return;
		setSending(true);
		try {
			await api.request.undoHarnessDecision({ projectId, taskId, decisionId: decision.id, text: t("harness.decidedUndoMessage", { question: decision.question, chosen }) });
		} catch (error) {
			failed(taskId, t("harness.decidedUndoFailed", { error: String((error as Error)?.message ?? error) }));
		} finally {
			setSending(false);
		}
	};
	return (
		<li className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-edge/60 py-2.5 first:border-t-0 first:pt-0 last:pb-0" data-testid="own-decision" data-decision-id={decision.id}>
			<div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5">
			<p className="break-words text-xs text-fg-2 text-pretty">
				{when && <time dateTime={when.iso} title={when.full} className="tabular-nums">{when.label} · </time>}
				<TaskRefText text={decision.task ? `<seq:${decision.task.seq}> ${decision.question}` : decision.question} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />
			</p>
			<p className="break-words text-sm font-medium text-fg text-pretty">{chosen}</p>
			<p className="break-words text-xs text-fg-2 text-pretty">{decision.why}</p>
			</div>
			<div className="flex shrink-0 flex-wrap items-center gap-2">
				{asked ? (
					<span className="inline-flex h-7 items-center text-xs text-fg-2" data-testid="own-decision-undo-asked">{t("harness.decidedUndoAsked")}</span>
				) : (
					<button type="button" className={SMALL_ACTION} aria-disabled={sending || undefined} title={t("harness.decidedUndoHint")} onClick={() => void undo()} data-testid="own-decision-undo">
						{t("harness.decidedUndo")}
					</button>
				)}
				<button type="button" className={SMALL_ACTION} aria-expanded={open} aria-controls={optionsId} onClick={() => setOpen(!open)}>
					{t("harness.decidedOptions")}
					<HarnessIcon name="chevron-right" className={`size-3 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
				</button>
			</div>
			{open && (
				<ul id={optionsId} className="flex basis-full flex-col gap-1 text-xs" data-testid="own-decision-options">
					{decision.options.map((option, index) => (
						<li key={option} className={`flex items-start gap-1.5 ${index === decision.chosen ? "text-fg" : "text-fg-2"}`}>
							<HarnessIcon name={index === decision.chosen ? "circle-check" : "beadRing"} className={`mt-px shrink-0 ${index === decision.chosen ? "size-3.5" : "mx-[3px] mt-1 size-2"}`} />
							<span className="min-w-0 break-words">
								{option}
								{index === decision.chosen && <span className="sr-only"> ({t("harness.decidedTaken")})</span>}
								{index === decision.recommended && <span className="ms-2 text-role-agent">{t("topics.advised")}</span>}
							</span>
						</li>
					))}
					<li className="text-fg-2">
						{t("harness.decidedKinds", { kinds: names(decision.kinds) })} · {t(decision.setting.board ? "harness.decidedUnderBoard" : "harness.decidedUnderAll", { kinds: names(decision.setting.on) })}
					</li>
					{decision.task && <li className="text-fg-2">{t("harness.decidedAskedBy", { task: decision.task.title })}</li>}
				</ul>
			)}
		</li>
	);
}

/** The bar's card: what the user has not seen yet. Seen clears it; the history keeps everything. */
export function DecidedCard({ decided, projectId, taskId }: Chat & { decided: HarnessOwnDecisions }) {
	const t = useT();
	const [saving, setSaving] = useState(false);
	const seen = async () => {
		if (saving) return;
		setSaving(true);
		try {
			await api.request.seeHarnessDecisions({ projectId, taskId, through: decided.unseen[0].id });
		} catch (error) {
			failed(taskId, t("harness.decidedSeenFailed", { error: String((error as Error)?.message ?? error) }));
		} finally {
			setSaving(false);
		}
	};
	const earlier = decided.unseenCount - decided.unseen.length;
	return (
		<section className="dev3-ui card" aria-label={t("harness.decidedTitle")} data-testid="decided-card">
			<ul className="flex flex-col">
				{decided.unseen.map((decision) => <OwnDecision key={decision.id} decision={decision} projectId={projectId} taskId={taskId} />)}
			</ul>
			{earlier > 0 && <p className="mt-2 text-xs text-fg-2">{t.plural("harness.decidedEarlier", earlier)}</p>}
			<div className="sticky bottom-0 z-[1] -mx-4 !-mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-4 pt-2.5 [background:inherit]">
				<button type="button" disabled={saving} className={`min-h-9 text-sm ${TOUCH_TARGET}`} onClick={() => void seen()} data-testid="decided-seen">
					{t("harness.decidedSeen")}
				</button>
				<span className="min-w-0 text-xs text-fg-2 text-pretty">{t("harness.decidedStays")}</span>
			</div>
		</section>
	);
}

type History = { status: "loading" } | { status: "failed" } | { status: "ready"; decisions: HarnessOwnDecision[] };

/** Everything the coordinator ever settled itself in this chat, read when opened and again when something changed. */
export function OwnDecisionHistory({ decided, projectId, taskId }: Chat & { decided: HarnessOwnDecisions }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [history, setHistory] = useState<History>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (!open) return;
		let current = true;
		api.request.getHarnessDecisions({ projectId, taskId }).then(
			({ decisions }) => current && setHistory({ status: "ready", decisions }),
			() => current && setHistory({ status: "failed" }),
		);
		return () => {
			current = false;
		};
	}, [open, attempt, projectId, taskId, decided.total, decided.undoAsked]);
	return (
		<DisclosureSection title={t("harness.decidedTitle")} meta={String(decided.total)} testId="session-decided" open={open} onToggle={() => setOpen(!open)}>
			{history.status === "loading" && <p className="text-fg-3">{t("sessionPanel.loading")}</p>}
			{history.status === "failed" && <FailedLine message={t("harness.decidedHistoryFailed")} onRetry={() => setAttempt((n) => n + 1)} />}
			{history.status === "ready" && (
				<ul className="flex flex-col">
					{history.decisions.map((decision) => <OwnDecision key={decision.id} decision={decision} projectId={projectId} taskId={taskId} dated />)}
				</ul>
			)}
		</DisclosureSection>
	);
}
