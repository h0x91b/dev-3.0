/** "While you were away": the card of the bar above the composer, and the whole history in the Session tab. */
import { useEffect, useId, useState } from "react";
import type { DecisionKind } from "../../shared/coordinator-autonomy";
import { AWAY_KINDS, type HarnessAway, type HarnessAwayEntry, type HarnessAwayFacts, type HarnessAwayKind } from "../../shared/harness-away";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { plainRefs } from "../../shared/task-refs";
import { TaskRefText } from "../components/TaskRefText";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { DisclosureSection, FailedLine } from "../task-panels/panel-cards";
import { toast } from "../toast";
import type { OpenAway } from "./away";
import { KIND_LABELS } from "./CoordinatorAutonomy";
import { HarnessIcon, type HarnessIconName } from "./HarnessIcon";
import { OVER_CONTROL } from "./OptionText";
import { formatAway } from "./since-you-left";
import { SMALL_ACTION } from "./small-action";
import { clockDated } from "./StreamRow";
import { openTopic, revealTopicEntry } from "./topic-store";

interface Chat {
	projectId: string;
	taskId: string;
	/** The chat has a Topics tab on this screen: an entry with a topic opens there. */
	topics: boolean;
}

const KINDS: Record<HarnessAwayKind, { label: TranslationKey; icon: HarnessIconName }> = {
	bad: { label: "away.kindBad", icon: "triangle-alert" },
	wrong: { label: "away.kindWrong", icon: "undo-2" },
	plan: { label: "away.kindPlan", icon: "corner-up-right" },
	notice: { label: "away.kindNotice", icon: "eye" },
	answer: { label: "away.kindAnswer", icon: "message-square-text" },
	decided: { label: "away.kindDecided", icon: "check-check" },
};
/** Seen entries the card lists before the rest is asked for. */
const EARLIER_SHOWN = 10;
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

const failed = (taskId: string, message: string) => toast.error(message, { taskId: harnessOwnerTaskId(taskId) });

/** An entry as one plain line. */
export const awayLine = (entry: HarnessAwayEntry): string => plainRefs(entry.kind === "decided" ? `${entry.decision.question} ${entry.decision.options[entry.decision.chosen]}` : entry.text);

const refsOf = (entry: HarnessAwayEntry): string =>
	entry.kind === "decided"
		? (entry.decision.task ? `<seq:${entry.decision.task.seq}>` : "")
		: [entry.kind !== "answer" && entry.pr ? `<pr:${entry.pr}>` : "", entry.task ? `<seq:${entry.task}>` : ""].filter(Boolean).join(" ");

function AwayRow({ entry, chat, withKind }: { entry: HarnessAwayEntry; chat: Chat; withKind: boolean }) {
	const t = useT();
	const [locale] = useLocale();
	const [open, setOpen] = useState(false);
	const detailsId = useId();
	const when = clockDated(entry.at, locale);
	const { icon, label } = KINDS[entry.kind];
	const refs = (text: string) => <TaskRefText text={text} contextProjectId={chat.projectId} taskId={harnessOwnerTaskId(chat.taskId)} pathLinks={false} />;
	const about = refsOf(entry);
	const show = async () => {
		const topicId = entry.kind === "decided" ? undefined : entry.topicId;
		if (topicId && chat.topics) return openTopic(chat.taskId, topicId);
		try {
			const { entryId } = await api.request.locateHarnessAway({ projectId: chat.projectId, taskId: chat.taskId, id: entry.id });
			if (!entryId || !(await revealTopicEntry(chat.taskId, entryId))) toast.info(t("topics.locateFailed"), { taskId: harnessOwnerTaskId(chat.taskId) });
		} catch (error) {
			failed(chat.taskId, t("away.showFailed", { error: String((error as Error)?.message ?? error) }));
		}
	};
	const decision = entry.kind === "decided" ? entry.decision : null;
	return (
		<li className="relative -mx-2 rounded-lg px-2 py-1.5 transition-colors [container-type:inline-size] hover:bg-raised-hover max-sm:min-h-[44px]" data-testid="away-entry" data-entry-id={entry.id} data-kind={entry.kind}>
			<button type="button" aria-label={`${t(label)}: ${awayLine(entry)}`} title={t("away.show")} className={`absolute inset-0 rounded-lg ${FOCUS}`} onClick={() => void show()} />
			<div className={`${OVER_CONTROL} relative grid items-baseline gap-x-3 gap-y-0.5 ${withKind ? "grid-cols-[1fr_auto] [@container(min-width:34rem)]:grid-cols-[9.5rem_1fr_auto]" : "grid-cols-[1fr_auto]"}`}>
				{withKind && (
					<span className="flex min-w-0 items-baseline gap-1.5 text-xs font-medium text-fg-2">
						<HarnessIcon name={icon} className="size-3.5 shrink-0 translate-y-[2.5px]" />
						{t(label)}
					</span>
				)}
				<span className={`min-w-0 break-words text-sm text-pretty ${entry.seen ? "text-fg-2" : "text-fg"} ${withKind ? "order-last col-span-2 [@container(min-width:34rem)]:order-none [@container(min-width:34rem)]:col-span-1" : ""}`}>
					{decision ? (
						<>
							<span className="text-fg-2">{refs(decision.question)}</span> <span className="font-medium">{decision.options[decision.chosen]}</span>{" "}
							<button type="button" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)} className={`relative ms-1 inline-flex items-baseline gap-0.5 whitespace-nowrap rounded text-xs font-medium text-accent hover:text-accent-emphasis after:absolute after:-inset-x-2 after:-inset-y-3 after:content-[''] ${FOCUS}`} data-testid="own-decision-details">
								{t("away.details")}
								<HarnessIcon name="chevron-right" className={`size-3 translate-y-[2px] transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
							</button>
						</>
					) : refs("text" in entry ? entry.text : "")}
				</span>
				<span className="flex shrink-0 items-baseline gap-2 text-xs tabular-nums text-fg-2">
					{about && refs(about)}
					{when && <time dateTime={when.iso} title={when.full}>{when.label}</time>}
				</span>
			</div>
			{decision && open && <div id={detailsId} className={`relative pt-1.5 ${withKind ? "[@container(min-width:34rem)]:ps-[10.25rem]" : ""}`}><DecisionDetails entry={entry as Extract<HarnessAwayEntry, { kind: "decided" }>} chat={chat} /></div>}
		</li>
	);
}

/** Why, what else there was, and the way back. */
function DecisionDetails({ entry: { decision }, chat: { projectId, taskId } }: { entry: Extract<HarnessAwayEntry, { kind: "decided" }>; chat: Chat }) {
	const t = useT();
	const [state, setState] = useState<"idle" | "sending" | "asked">(decision.undoAskedAt ? "asked" : "idle");
	const names = (kinds: readonly DecisionKind[]) => kinds.map((kind) => t(KIND_LABELS[kind].name)).join(", ");
	const undo = async () => {
		if (state !== "idle") return;
		setState("sending");
		try {
			await api.request.undoHarnessDecision({ projectId, taskId, decisionId: decision.id, text: t("harness.decidedUndoMessage", { question: decision.question, chosen: decision.options[decision.chosen] }) });
			setState("asked");
		} catch (error) {
			setState("idle");
			failed(taskId, t("harness.decidedUndoFailed", { error: String((error as Error)?.message ?? error) }));
		}
	};
	return (
		<div className="flex flex-col gap-1.5 text-xs text-fg-2" data-testid="own-decision-options">
			<p className="text-pretty">{decision.why}</p>
			<ul className="flex flex-col gap-1">
				{decision.options.map((option, index) => (
					<li key={option} className={`flex items-start gap-1.5 ${index === decision.chosen ? "text-fg" : ""}`}>
						<HarnessIcon name={index === decision.chosen ? "circle-check" : "beadRing"} className={`mt-px shrink-0 ${index === decision.chosen ? "size-3.5" : "mx-[3px] mt-1 size-2"}`} />
						<span className="min-w-0 break-words">
							{option}
							{index === decision.chosen && <span className="sr-only"> ({t("harness.decidedTaken")})</span>}
							{index === decision.recommended && <span className="ms-2 text-role-agent">{t("topics.advised")}</span>}
						</span>
					</li>
				))}
			</ul>
			<p>{t("harness.decidedKinds", { kinds: names(decision.kinds) })} · {t(decision.setting.board ? "harness.decidedUnderBoard" : "harness.decidedUnderAll", { kinds: names(decision.setting.on) })}</p>
			{decision.task && <p>{t("harness.decidedAskedBy", { task: decision.task.title })}</p>}
			{state === "asked" ? (
				<p data-testid="own-decision-undo-asked">{t("harness.decidedUndoAsked")}</p>
			) : (
				<button type="button" className={`${SMALL_ACTION} w-fit`} aria-disabled={state === "sending" || undefined} title={t("harness.decidedUndoHint")} onClick={() => void undo()} data-testid="own-decision-undo">
					{t("harness.decidedUndo")}
				</button>
			)}
		</div>
	);
}

function FactsLine({ facts }: { facts: HarnessAwayFacts }) {
	const t = useT();
	const [locale] = useLocale();
	const what = [t.plural("away.finished", facts.finished), ...(facts.merged ? [t.plural("away.merged", facts.merged)] : [])];
	return <p className="mt-3 text-xs text-fg-2 text-pretty" data-testid="away-facts">{t("away.facts", { ago: formatAway(Date.now() - Date.parse(facts.since), locale), what: what.join(", ") })}</p>;
}

/** The bar's card: what is new by kind, bad news first; what dev3 counted; what the user has seen before. */
export function AwayCard({ opened, ...chat }: Chat & { opened: OpenAway }) {
	const t = useT();
	const [every, setEvery] = useState(false);
	const { fresh, all, facts } = opened;
	const isFresh = new Set(fresh.map((entry) => entry.id));
	const earlier = (all ?? []).filter((entry) => !isFresh.has(entry.id));
	const groups = AWAY_KINDS.map((kind) => ({ kind, entries: fresh.filter((entry) => entry.kind === kind) })).filter(({ entries }) => entries.length > 0);
	return (
		<section className="rounded-[16px] border border-edge bg-raised px-4 py-3" aria-label={t("away.title")} data-testid="away-card">
			<h3 className="sr-only">{t("away.title")}</h3>
			<div className="flex flex-col gap-3">
				{groups.map(({ kind, entries }) => (
					<div key={kind} data-testid="away-group">
						<h4 className={`mb-0.5 flex items-center gap-1.5 text-xs font-semibold ${kind === "bad" ? "text-danger" : "text-fg-2"}`}>
							<HarnessIcon name={KINDS[kind].icon} className="size-3.5" />
							{t(KINDS[kind].label)}
						</h4>
						<ul>{entries.map((entry) => <AwayRow key={entry.id} entry={entry} chat={chat} withKind={false} />)}</ul>
					</div>
				))}
			</div>
			{facts && <FactsLine facts={facts} />}
			{earlier.length > 0 && (
				<div className={groups.length || facts ? "mt-4" : ""} data-testid="away-earlier">
					<h4 className="mb-0.5 text-xs font-semibold text-fg-2">{t("away.earlier")}</h4>
					<ul>{(every ? earlier : earlier.slice(0, EARLIER_SHOWN)).map((entry) => <AwayRow key={entry.id} entry={{ ...entry, seen: true }} chat={chat} withKind />)}</ul>
					{!every && earlier.length > EARLIER_SHOWN && <button type="button" className={`${SMALL_ACTION} mt-2`} onClick={() => setEvery(true)}>{t("away.showAll", { count: String(earlier.length) })}</button>}
				</div>
			)}
		</section>
	);
}

type History = { status: "loading" } | { status: "failed" } | { status: "ready"; entries: HarnessAwayEntry[] };

/** Everything that was ever listed in this chat, read when opened and again when something changed. */
export function AwayHistory({ away, ...chat }: Chat & { away: HarnessAway }) {
	const t = useT();
	const { projectId, taskId } = chat;
	const [open, setOpen] = useState(false);
	const [history, setHistory] = useState<History>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (!open) return;
		let current = true;
		api.request.getHarnessAway({ projectId, taskId }).then(
			({ entries }) => current && setHistory({ status: "ready", entries }),
			() => current && setHistory({ status: "failed" }),
		);
		return () => {
			current = false;
		};
	}, [open, attempt, projectId, taskId, away.total, away.unseenCount, away.undoAsked, away.unseen[0]?.id]);
	return (
		<DisclosureSection title={t("away.title")} meta={String(away.total)} testId="session-away" open={open} onToggle={() => setOpen(!open)}>
			{history.status === "loading" && <p className="text-fg-3">{t("sessionPanel.loading")}</p>}
			{history.status === "failed" && <FailedLine message={t("away.historyFailed")} onRetry={() => setAttempt((n) => n + 1)} />}
			{history.status === "ready" && <ul className="px-0.5">{history.entries.map((entry) => <AwayRow key={entry.id} entry={entry} chat={chat} withKind />)}</ul>}
		</DisclosureSection>
	);
}
