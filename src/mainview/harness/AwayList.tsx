/** "While you were away" and "Decided for you": each a card of the bar above the composer, and a history in the Session tab. */
import { type ReactNode, useEffect, useId, useState } from "react";
import type { DecisionKind } from "../../shared/coordinator-autonomy";
import { AWAY_KINDS, type AwayListName, awayListOf, type HarnessAway, type HarnessAwayEntry, type HarnessAwayFacts } from "../../shared/harness-away";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { plainRefs } from "../../shared/task-refs";
import { hasTextRefs, TaskRefText } from "../components/TaskRefText";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { DisclosureSection, FailedLine } from "../task-panels/panel-cards";
import { toast } from "../toast";
import type { OpenAway } from "./away";
import { KIND_LABELS } from "./CoordinatorAutonomy";
import { type HarnessNewsEntry, quoteOfNews } from "../../shared/harness-news-quote";
import { HarnessIcon } from "./HarnessIcon";
import { askAboutNews } from "./news-ask";
import { NEWS_KINDS } from "./news-kinds";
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

export const AWAY_TITLES: Record<AwayListName, TranslationKey> = { news: "away.title", decided: "away.kindDecided" };
const EMPTY: Record<AwayListName, TranslationKey> = { news: "away.neverNews", decided: "away.neverDecided" };
/** Seen entries each press on "Show earlier" adds. */
const EARLIER_STEP = 10;
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";

const failed = (taskId: string, message: string) => toast.error(message, { taskId: harnessOwnerTaskId(taskId) });

type DecidedEntry = Extract<HarnessAwayEntry, { kind: "decided" }>;

/** An older dev3 kept no line of its own: what was chosen comes first, for the end may be cut. */
const decidedLine = ({ decision }: DecidedEntry): string => decision.line ?? `${decision.options[decision.chosen]} · ${decision.question}`;

/** An entry as one plain line. */
export const awayLine = (entry: HarnessAwayEntry): string => plainRefs(entry.kind === "decided" ? decidedLine(entry) : entry.text);

const refsOf = (entry: HarnessAwayEntry): string =>
	entry.kind === "decided"
		? (entry.decision.task ? `<seq:${entry.decision.task.seq}>` : "")
		: [entry.kind !== "answer" && entry.pr ? `<pr:${entry.pr}>` : "", entry.task ? `<seq:${entry.task}>` : ""].filter(Boolean).join(" ");

const refText = (chat: Chat, text: string) => <TaskRefText text={text} contextProjectId={chat.projectId} taskId={harnessOwnerTaskId(chat.taskId)} pathLinks={false} />;

/** The task or pull request it is about, and when. */
function About({ entry, chat, className }: { entry: HarnessAwayEntry; chat: Chat; className: string }) {
	const [locale] = useLocale();
	const when = clockDated(entry.at, locale);
	const about = refsOf(entry);
	return (
		<span className={`shrink-0 gap-2 text-xs tabular-nums text-fg-2 ${className}`}>
			{about && refText(chat, about)}
			{when && <time dateTime={when.iso} title={when.full}>{when.label}</time>}
		</span>
	);
}

/** Takes the chat to where the agent said it; an entry with a topic opens there. */
function useShowPlace(entry: HarnessAwayEntry, chat: Chat): () => void {
	const t = useT();
	return () => void (async () => {
		const topicId = entry.kind === "decided" ? undefined : entry.topicId;
		if (topicId && chat.topics) return openTopic(chat.taskId, topicId);
		try {
			const { entryId } = await api.request.locateHarnessAway({ projectId: chat.projectId, taskId: chat.taskId, id: entry.id });
			if (!entryId || !(await revealTopicEntry(chat.taskId, entryId))) toast.info(t("topics.locateFailed"), { taskId: harnessOwnerTaskId(chat.taskId) });
		} catch (error) {
			failed(chat.taskId, t("away.showFailed", { error: String((error as Error)?.message ?? error) }));
		}
	})();
}

const ROW = "relative -mx-2 rounded-lg px-2 transition-colors hover:bg-raised-hover max-sm:min-h-[44px]";

function NewsRow({ entry, chat }: { entry: HarnessNewsEntry; chat: Chat }) {
	const t = useT();
	const show = useShowPlace(entry, chat);
	const { icon, label } = NEWS_KINDS[entry.kind];
	return (
		<li className={`${ROW} py-1.5 [container-type:inline-size]`} data-testid="away-entry" data-entry-id={entry.id} data-kind={entry.kind}>
			<button type="button" aria-label={`${t(label)}: ${awayLine(entry)}`} title={t("away.show")} className={`absolute inset-0 rounded-lg ${FOCUS}`} onClick={show} />
			<div className={`${OVER_CONTROL} relative grid grid-cols-[1fr_auto_auto] items-baseline gap-x-3 gap-y-0.5 [@container(min-width:34rem)]:grid-cols-[8.5rem_1fr_auto] [@container(min-width:34rem)]:grid-rows-[auto_1fr] [@container(min-width:34rem)]:gap-y-1.5`}>
				<span className="flex min-w-0 items-baseline gap-1.5 text-xs font-medium text-fg-2">
					<HarnessIcon name={icon} className={`size-3.5 shrink-0 translate-y-[2.5px] ${entry.kind === "bad" ? "text-danger" : ""}`} />
					{t(label)}
				</span>
				<span className={`col-span-2 col-start-1 row-start-2 min-w-0 break-words text-sm text-pretty [@container(min-width:34rem)]:col-span-1 [@container(min-width:34rem)]:col-start-2 [@container(min-width:34rem)]:row-span-2 [@container(min-width:34rem)]:row-start-1 ${entry.seen ? "text-fg-2" : "text-fg"}`}>{refText(chat, entry.text)}</span>
				<About entry={entry} chat={chat} className="col-span-2 col-start-2 row-start-1 flex items-baseline justify-self-end [@container(min-width:34rem)]:col-span-1 [@container(min-width:34rem)]:col-start-3" />
				<button type="button" aria-label={t("away.askAbout", { text: awayLine(entry) })} title={t("away.askTitle")} className={`${SMALL_ACTION} col-start-3 row-start-2 self-start justify-self-end`} onClick={() => askAboutNews(chat.taskId, quoteOfNews(entry))} data-testid="away-ask">
					<HarnessIcon name="corner-up-left" className="size-3.5 shrink-0" />
					{t("away.ask")}
				</button>
			</div>
		</li>
	);
}

/** One line; the question it was, the options and the way back only once it is opened. */
function DecidedRow({ entry, chat }: { entry: DecidedEntry; chat: Chat }) {
	const [open, setOpen] = useState(false);
	const detailsId = useId();
	const line = decidedLine(entry);
	return (
		<li className="[container-type:inline-size]" data-testid="away-entry" data-entry-id={entry.id} data-kind="decided">
			<div className={`${ROW} flex min-h-8 items-center gap-2`}>
				<button type="button" aria-expanded={open} aria-controls={detailsId} aria-label={plainRefs(line)} title={plainRefs(line)} className={`absolute inset-0 rounded-lg ${FOCUS}`} onClick={() => setOpen(!open)} data-testid="own-decision-details" />
				<HarnessIcon name="chevron-right" className={`pointer-events-none size-3 shrink-0 text-fg-3 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
				<span aria-hidden={!hasTextRefs(line) || undefined} className={`${OVER_CONTROL} min-w-0 flex-1 truncate text-sm ${entry.seen ? "text-fg-2" : "text-fg"}`}>{refText(chat, line)}</span>
				<About entry={entry} chat={chat} className={`${OVER_CONTROL} hidden items-center [@container(min-width:34rem)]:flex`} />
			</div>
			<div id={detailsId} hidden={!open} className="pb-3 ps-5 pt-1">{open && <DecisionDetails entry={entry} chat={chat} />}</div>
		</li>
	);
}

const AwayRow = ({ entry, chat }: { entry: HarnessAwayEntry; chat: Chat }) => (entry.kind === "decided" ? <DecidedRow entry={entry} chat={chat} /> : <NewsRow entry={entry} chat={chat} />);

/** Why, what else there was, and the way back. */
function DecisionDetails({ entry, chat }: { entry: DecidedEntry; chat: Chat }) {
	const t = useT();
	const { decision } = entry;
	const { projectId, taskId } = chat;
	const show = useShowPlace(entry, chat);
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
			<p className="break-words text-sm text-fg text-pretty">{refText(chat, decision.question)}</p>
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
			<About entry={entry} chat={chat} className="flex items-center [@container(min-width:34rem)]:hidden" />
			<div className="flex flex-wrap items-center gap-2">
				{state === "asked" ? (
					<p data-testid="own-decision-undo-asked">{t("harness.decidedUndoAsked")}</p>
				) : (
					<button type="button" className={SMALL_ACTION} aria-disabled={state === "sending" || undefined} title={t("harness.decidedUndoHint")} onClick={() => void undo()} data-testid="own-decision-undo">
						{t("harness.decidedUndo")}
					</button>
				)}
				<button type="button" className={SMALL_ACTION} onClick={show}>{t("away.show")}</button>
			</div>
		</div>
	);
}

function FactsLine({ facts }: { facts: HarnessAwayFacts }) {
	const t = useT();
	const [locale] = useLocale();
	const what = [t.plural("away.finished", facts.finished), ...(facts.merged ? [t.plural("away.merged", facts.merged)] : [])];
	return <p className="mt-2 text-xs text-fg-2 text-pretty" data-testid="away-facts">{t("away.facts", { ago: formatAway(Date.now() - Date.parse(facts.since), locale), what: what.join(", ") })}</p>;
}

/** The bar's card of one list: what is new, then on request what was seen before, a portion at a time. */
export function AwayCard({ list, opened, never, ...chat }: Chat & { list: AwayListName; opened: OpenAway; /** It never had an entry. */ never: boolean }) {
	const t = useT();
	const [shown, setShown] = useState(0);
	const { fresh, all, facts } = opened;
	const isFresh = new Set(fresh.map((entry) => entry.id));
	const earlier = (all ?? []).filter((entry) => !isFresh.has(entry.id));
	const left = earlier.length - shown;
	const rows = (entries: readonly HarnessAwayEntry[]): ReactNode => <ul>{entries.map((entry) => <AwayRow key={entry.id} entry={entry} chat={chat} />)}</ul>;
	return (
		<section className="rounded-[16px] border border-accent/60 bg-raised px-4 py-2.5" aria-label={t(AWAY_TITLES[list])} data-testid="away-card">
			<h3 className="mb-1 text-xs font-semibold text-accent-emphasis">{t(AWAY_TITLES[list])}</h3>
			{fresh.length > 0
				? rows(list === "news" ? AWAY_KINDS.flatMap((kind) => fresh.filter((entry) => entry.kind === kind)) : fresh)
				: <p className="py-1 text-sm text-fg-2 text-pretty" data-testid="away-none">{t(never ? EMPTY[list] : "away.none")}</p>}
			{facts && <FactsLine facts={facts} />}
			{shown > 0 && (
				<div className="mt-3" data-testid="away-earlier">
					<h4 className="mb-0.5 text-xs font-semibold text-fg-2">{t("away.earlier")}</h4>
					{rows(earlier.slice(0, shown).map((entry) => ({ ...entry, seen: true as const })))}
				</div>
			)}
			{left > 0 && <button type="button" className={`${SMALL_ACTION} my-1`} onClick={() => setShown(shown + EARLIER_STEP)} data-testid="away-show-earlier">{shown ? t("away.showMore", { count: String(Math.min(left, EARLIER_STEP)) }) : t("away.showEarlier")}</button>}
		</section>
	);
}

type History = { status: "loading" } | { status: "failed" } | { status: "ready"; entries: HarnessAwayEntry[] };

/** Everything one list ever held in this chat, read when opened and again when something changed. */
export function AwayHistory({ list, away: lists, ...chat }: Chat & { list: AwayListName; away: HarnessAway }) {
	const away = lists[list];
	const t = useT();
	const { projectId, taskId } = chat;
	const [open, setOpen] = useState(false);
	const [history, setHistory] = useState<History>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (!open) return;
		let current = true;
		api.request.getHarnessAway({ projectId, taskId }).then(
			({ entries }) => current && setHistory({ status: "ready", entries: entries.filter((entry) => awayListOf(entry) === list) }),
			() => current && setHistory({ status: "failed" }),
		);
		return () => {
			current = false;
		};
	}, [open, attempt, list, projectId, taskId, away.total, away.unseenCount, lists.decided.undoAsked, away.unseen[0]?.id]);
	if (!away.total) return null;
	return (
		<DisclosureSection title={t(AWAY_TITLES[list])} meta={String(away.total)} testId={`session-away-${list}`} open={open} onToggle={() => setOpen(!open)}>
			{history.status === "loading" && <p className="text-fg-3">{t("sessionPanel.loading")}</p>}
			{history.status === "failed" && <FailedLine message={t("away.historyFailed")} onRetry={() => setAttempt((n) => n + 1)} />}
			{history.status === "ready" && <ul className="px-0.5">{history.entries.map((entry) => <AwayRow key={entry.id} entry={entry} chat={chat} />)}</ul>}
		</DisclosureSection>
	);
}
