import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { answerWithoutNote, type HarnessQuestion, type HarnessQuestionPick, type HarnessSettledQuestion } from "../../shared/harness-conversation";
import { discussionWaits, type HarnessDiscussion, type HarnessDiscussionMessage, MAX_DISCUSSION_TEXT_CHARS } from "../../shared/harness-discussions";
import type { UnsentSend } from "../../shared/unsent-text";
import { sendingUnsent } from "../unsent-text";
import { plainRefs } from "../../shared/task-refs";
import { getTaskTitle, type Task } from "../../shared/types";
import { HarnessReplyMarkdown } from "../components/pr-review/markdown";
import { TaskRefScopeContext, TaskRefText } from "../components/TaskRefText";
import Tooltip from "../components/Tooltip";
import { DecisionSheetCard, SheetRecord } from "../harness/DecisionSheet";
import { DiscussionMessageState } from "../harness/DiscussionCard";
import { absorbReplyDrafts, isThread, keepReplyDraft, markDiscussionSeen, mergedBusy, replyBoxKey, replyDraftOf, cardFailure, cardBusy, setCardFailure, setCardBusy, subscribeReplyDrafts, topicDraftKey } from "../harness/discussion-store";
import { useDiscussionPreviews } from "../harness/discussion-preview-store";
import { HarnessIcon } from "../harness/HarnessIcon";
import { OptionLabel } from "../harness/OptionText";
import { PictureQuestionCard, PictureRecord } from "../harness/PictureQuestion";
import { useQuestionHint } from "../harness/QuestionFrame";
import PriorityBadge from "../components/PriorityBadge";
import { QuestionWaits } from "../harness/QuestionWaits";
import { RecordedAnswerNote } from "../harness/RecordedAnswerNote";
import { answering, type HarnessAnswerChoice } from "../harness/question-answer";
import { DeliveryUnknownError, sendOnce } from "../harness/send-delivery";
import { clockDated } from "../harness/StreamRow";
import { TOUCH_TARGET } from "../harness/touch-target";
import { revealTopicEntry, type TopicView } from "../harness/topic-store";
import { useReadWhenSeen } from "../harness/useReadWhenSeen";
import { UserText } from "../harness/UserText";
import { type Topic, type TopicMove, type TopicPlace, topicName } from "../harness/topics";
import { useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { openTaskBySeq } from "../task-ref-open";
import { toast } from "../toast";
import { isTaskDockDrawer, setTaskDockDrawerOpen } from "./dock-store";
import { showConversation } from "./session-panel";

/** How many messages and settled questions a card shows before the older ones fold. */
export const TOPIC_SHOWN_MESSAGES = 6;
const ANSWER_IN_TOAST_CHARS = 80;

/** What the user answered, in one short line: the picked options' own words, then theirs. */
function answerLine(question: HarnessQuestion, choice: HarnessAnswerChoice): string {
	const picks: HarnessQuestionPick[] = "picks" in choice ? choice.picks : [{ options: "option" in choice ? [choice.option] : [], text: choice.text }];
	const line = plainRefs(picks.flatMap((pick, at) => [...pick.options.map((option) => (question.items?.[at]?.options ?? question.options)[option]), pick.text]).filter(Boolean).join(". ")).replace(/\s+/g, " ");
	return line.length > ANSWER_IN_TOAST_CHARS ? `${line.slice(0, ANSWER_IN_TOAST_CHARS - 1)}…` : line;
}

const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60";
const ICON_BUTTON = `relative grid size-7 shrink-0 place-items-center rounded-lg text-fg-3 transition-colors hover:bg-raised-hover hover:text-fg after:absolute after:-inset-1 after:content-[''] [@media(pointer:coarse)]:after:-inset-2 ${FOCUS}`;
const TEXT_BUTTON = `inline-flex min-h-8 items-center rounded-lg px-2 text-xs font-medium text-accent transition-colors hover:bg-accent/10 hover:text-accent-emphasis disabled:text-fg-muted ${TOUCH_TARGET} ${FOCUS}`;
const BUBBLE = "max-w-[88%] self-end whitespace-pre-wrap rounded-[10px] bg-accent/[0.16] px-3 py-1 [overflow-wrap:anywhere]";
const QUOTE = "whitespace-pre-wrap border-s-[3px] border-role-agent py-1 ps-3 font-semibold [overflow-wrap:anywhere]";

export interface TopicCardProps {
	topic: Topic;
	place: TopicPlace;
	current: boolean;
	projectId: string;
	taskId: string;
	/** The project's tasks, to name the one a topic is about. */
	tasks: readonly Task[];
	writable: boolean;
	/** A turn runs: an open question says until when the agent waits. */
	running: boolean;
	view: TopicView;
	/** The messages each card folded when this visit first showed it. */
	folds: Map<string, ReadonlySet<string>>;
	cardRef: (node: HTMLElement | null) => void;
	/** The list is drawn again, keeping the current card where it is. */
	redraw: () => void;
	onCurrent: () => void;
	/** A call that moves the topic starts, or failed (`null`). */
	onMoving: (to: TopicMove | null) => void;
	/** The user wrote, picked or closed, and it succeeded. `retried`: the failed message he sent again. */
	onActed: (to: TopicMove | null, retried?: string) => void;
	reload: () => Promise<void>;
}

/** A long text shows its first eight lines until the user asks for the rest. */
function Clamp({ open, onOpen, children }: { open: boolean; onOpen: () => void; children: ReactNode }) {
	const t = useT();
	const box = useRef<HTMLDivElement>(null);
	const [clipped, setClipped] = useState(false);
	useLayoutEffect(() => {
		const node = box.current;
		if (!node || open) return;
		const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node.firstElementChild ?? node);
		return () => observer.disconnect();
	}, [open]);
	return (
		<div>
			<div ref={box} className={open ? "" : "max-h-40 overflow-hidden"}>
				<div>{children}</div>
			</div>
			{clipped && !open && (
				<button type="button" onClick={onOpen} className={`${TEXT_BUTTON} -ms-2`} data-testid="topic-show-all">
					{t("topics.showAll")}
				</button>
			)}
		</div>
	);
}

function SettledQuestion({ question, discussion, projectId, taskId }: { question: HarnessSettledQuestion; /** The card's own thread. */ discussion?: HarnessDiscussion; projectId: string; taskId: string }) {
	const t = useT();
	const { items, picks, pictures, options, outcome, answer, reason } = question;
	const own = outcome === "answered" && answer ? answerWithoutNote(answer) : "";
	const { sourceTopicId: from } = question;
	// This very card needs no way to itself.
	const source = from && !(discussion && isThread(discussion, from)) ? from : undefined;
	return (
		<div className="flex flex-col gap-1.5" data-testid="topic-settled">
			{question.question && <p className={QUOTE}><TaskRefText text={question.question} pathLinks={false} /></p>}
			{items && picks ? (
				<SheetRecord items={items} picks={picks} />
			) : pictures && options && outcome === "answered" ? (
				<>
					<PictureRecord projectId={projectId} taskId={taskId} questionId={question.id} options={options} pick={picks?.[0]} />
					{!picks && own && <UserText text={own} className={BUBBLE} data-testid="topic-answer" />}
				</>
			) : own ? (
				<UserText text={own} className={BUBBLE} data-testid="topic-answer" />
			) : (
				<p className="text-fg-3">
					{t(outcome === "withdrawn" ? "harness.questionWithdrawnLabel" : "topics.noAnswer")}
					{reason && <> · <TaskRefText text={reason} pathLinks={false} /></>}
				</p>
			)}
			{question.fromChat && <RecordedAnswerNote taskId={taskId} sourceTopicId={source} className="self-end text-end" />}
		</div>
	);
}

function OpenQuestion({ question, picked, onPick, writable, running, projectId, taskId, onAnswer }: { question: HarnessQuestion; picked: number | undefined; onPick: (option: number | undefined) => void; writable: boolean; running: boolean; projectId: string; taskId: string; onAnswer: (questionId: string, choice: HarnessAnswerChoice) => Promise<boolean> }) {
	const t = useT();
	const hint = useQuestionHint(question, running);
	if (question.items || question.pictures) {
		const Card = question.items ? DecisionSheetCard : PictureQuestionCard;
		return <Card question={question} onAnswer={onAnswer} running={running} projectId={projectId} taskId={taskId} readOnly={!writable} />;
	}
	return (
		<>
			<div className="flex items-start gap-2">
				<span className="flex h-7 items-center"><PriorityBadge priority={question.priority} /></span>
				<p className={`min-w-0 flex-1 ${QUOTE}`}><TaskRefText text={question.question} pathLinks={false} /></p>
			</div>
			<QuestionWaits question={question} />
			{question.options.length > 0 && (
				<fieldset disabled={!writable} className="m-0 min-w-0 divide-y divide-edge overflow-hidden rounded-[10px] border border-edge p-0">
					<legend className="sr-only">{question.question}</legend>
					{question.options.map((option, at) => {
						const advised = at === question.recommended;
						return (
							<OptionLabel
								key={at}
								text={option}
								detail={question.consequences?.[at]}
								note={advised ? t("topics.advised") : undefined}
								noteClassName="ms-auto text-role-agent"
								className={`flex min-h-9 cursor-pointer items-center gap-2.5 px-3 py-1.5 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-accent ${picked === at ? "bg-accent/10" : advised ? "bg-role-agent/[0.08]" : "hover:bg-raised-hover"} ${TOUCH_TARGET}`}
								input={{
									type: "radio",
									name: `topic-${question.id}`,
									checked: picked === at,
									onChange: () => onPick(at),
									// A radio cannot be let go by itself: a second click takes the pick back.
									onClick: () => picked === at && onPick(undefined),
									// Drawn here: with no color-scheme set, a native radio is a white disc in the dark theme.
									className: "size-4 shrink-0 appearance-none rounded-full border border-fg-3 bg-transparent transition-colors checked:border-[5px] checked:border-accent",
									"data-testid": "topic-option",
								}}
							/>
						);
					})}
				</fieldset>
			)}
			{hint && <p className="text-fg-3" data-testid="topic-wait">{hint}</p>}
		</>
	);
}

/** One topic: what it is about, what was said, what waits, and one row to reply. */
export function TopicCard({ topic, place, current, projectId, taskId, tasks, writable, running, view, folds, cardRef, redraw, onCurrent, onMoving, onActed, reload }: TopicCardProps) {
	const t = useT();
	const [locale] = useLocale();
	const { key, discussion, open, settled } = topic;
	const owner = harnessOwnerTaskId(taskId);
	const draftKey = topicDraftKey(key, discussion);
	const text = useSyncExternalStore(subscribeReplyDrafts, () => replyDraftOf(taskId, draftKey)?.text ?? "");
	const sending = useSyncExternalStore(subscribeReplyDrafts, () => cardBusy(taskId, draftKey));
	const error = useSyncExternalStore(subscribeReplyDrafts, () => cardFailure(taskId, draftKey));
	const setError = (failure: string | null) => setCardFailure(taskId, draftKey, failure);
	const [confirming, setConfirming] = useState(false);
	/** The newest message of the agent, when it is drawn. */
	const latest = useRef<HTMLDivElement>(null);
	const field = useRef<HTMLTextAreaElement>(null);

	const task = discussion?.taskSeq === undefined ? undefined : tasks.find((each) => each.projectId === projectId && each.seq === discussion.taskSeq);
	const name = task ? getTaskTitle(task) : topicName(topic, t("topics.picture"));
	const seq = discussion?.taskSeq;
	const openLabel = seq === undefined ? "" : `${t("topics.openTask", { seq: String(seq) })}: ${name}`;
	const messages = discussion?.messages ?? [];
	const written = useDiscussionPreviews(projectId, taskId, discussion);
	// A topic the user started without a task is headed by their own words: short ones are not repeated below.
	const first = messages[0];
	const short = name.length <= 80 && !/[\r\n]/.test(first?.text.trim() ?? "");
	const headed = !task && short && first?.from === "user" && first.text.replace(/\s+/g, " ").trim() === name ? first : undefined;
	// What the user must know about an open question stands where it was asked, so later words follow it.
	const entries: { at: string; message?: HarnessDiscussionMessage; question?: HarnessSettledQuestion; context?: { id: string; text: string } }[] = [
		...open.flatMap((question) => (question.context ? [{ at: question.at ?? "", context: { id: question.id, text: question.context } }] : [])),
		...messages.filter((message) => message !== headed).map((message) => ({ at: message.at, message })),
		...settled.map((question) => ({ at: question.at, question })),
	].sort((a, b) => a.at.localeCompare(b.at));
	const olderKey = `${key}\u0000older`;
	const entryId = (entry: (typeof entries)[number]) => entry.message?.id ?? entry.question?.id ?? "";
	// An open question's context never folds.
	const foldable = entries.filter((entry) => !entry.context);
	// Decided once a visit: what was in sight stays in sight, new messages only add.
	const fold = folds.get(key) ?? new Set(foldable.slice(0, Math.max(0, foldable.length - TOPIC_SHOWN_MESSAGES)).map(entryId));
	folds.set(key, fold);
	const folded = new Set(view.expanded.has(olderKey) ? [] : foldable.filter((entry) => fold.has(entryId(entry))));
	const older = folded.size;
	const unfold = (id: string) => {
		view.expanded.add(id);
		redraw();
	};

	const newest = [...messages].reverse().find((message) => message.from === "agent")?.id;
	useReadWhenSeen(latest, projectId, taskId, discussion, redraw, older);

	// A topic merged into this one brings its unsent words along.
	const merged = discussion?.absorbed?.join(" ");
	const held = useSyncExternalStore(subscribeReplyDrafts, () => !!discussion && mergedBusy(taskId, discussion));
	useEffect(() => {
		if (discussion && !held) absorbReplyDrafts(taskId, discussion);
	}, [taskId, draftKey, merged, held]);

	useLayoutEffect(() => {
		const input = field.current;
		if (!input) return;
		input.style.height = "auto";
		if (input.scrollHeight) input.style.height = `${Math.min(input.scrollHeight + input.offsetHeight - input.clientHeight, 160)}px`;
	}, [text]);

	const run = async (action: () => Promise<void>, failed: "harness.sendFailed" | "harness.discussionActionFailed" = "harness.discussionActionFailed") => {
		if (cardBusy(taskId, draftKey)) return;
		setCardBusy(taskId, draftKey, true);
		setError(null);
		try {
			await action();
		} catch (cause) {
			setError(t(cause instanceof DeliveryUnknownError ? "harness.sendUnknown" : failed, { error: String((cause as Error)?.message ?? cause) }));
		} finally {
			setCardBusy(taskId, draftKey, false);
		}
	};
	/** Acting on a card reads it, so an older answer above the view does not make it new again. */
	const acted = (to: TopicMove | null, retried?: string) => {
		if (discussion) markDiscussionSeen(projectId, taskId, discussion);
		onActed(to, retried);
	};
	/** The list hears of a move before the call, to hold its place, and of its failure. */
	const moving = async <T,>(to: TopicMove | null, call: () => Promise<T>): Promise<T> => {
		if (to) onMoving(to);
		try {
			return await call();
		} catch (cause) {
			onMoving(null);
			throw cause;
		}
	};
	const answer = async (questionId: string, choice: HarnessAnswerChoice, words?: string) => {
		// With another question still open the topic stays with the user.
		const to = open.every((each) => each.id === questionId) ? "agent" : null;
		const { answered } = await moving(to, () => {
			const request = (draft: UnsentSend) => sendOnce({ projectId, taskId }, (sendId) => api.request.answerHarnessQuestion({ projectId, taskId, questionId, ...choice, sendId, draft }));
			return words === undefined ? answering(taskId, questionId, request) : sendingUnsent(replyBoxKey(taskId, draftKey), words, request);
		});
		if (answered) {
			// The card may leave the list with the answer: the toast says it went.
			const question = open.find((each) => each.id === questionId);
			if (question) toast.success(t("topics.answerSent", { answer: answerLine(question, choice) }), { taskId: owner });
			acted(to);
		}
		// Closed elsewhere: this view was behind, so it reads the conversation again.
		else {
			onMoving(null);
			await reload();
		}
		return answered;
	};
	const write = (value: string) => keepReplyDraft(taskId, draftKey, value);

	// The reply row answers the question with a pick, or one that offers none; else it writes in the thread.
	const plain = open.filter((question) => !question.items && !question.pictures);
	const target = plain.find((question) => view.picks.has(question.id)) ?? plain.find((question) => question.options.length === 0) ?? (discussion ? undefined : plain[0]);
	const option = target ? view.picks.get(target.id) : undefined;
	const own = text.trim();
	const replies = writable && (!!target || !!discussion);
	// Words alone never answer a question that offers options: without a thread for them, it waits for a pick.
	const ready = replies && !sending && (option !== undefined || (!!own && !target?.options.length));
	const send = () => {
		if (!ready) return;
		void run(async () => {
			if (target) {
				const choice = option === undefined ? { text: own } : { option, ...(own ? { text: own } : {}) };
				if (!(await answer(target.id, choice, text))) return setError(t("topics.gone"));
				view.picks.delete(target.id);
			} else if (discussion) {
				const messageId = replyDraftOf(taskId, draftKey)?.messageId ?? crypto.randomUUID();
				await moving("agent", () => sendingUnsent(replyBoxKey(taskId, draftKey), text, (draft) => sendOnce({ projectId, taskId }, (sendId) => api.request.replyHarnessDiscussion({ projectId, taskId, discussionId: discussion.id, text: own, messageId, sendId, draft }))));
				acted("agent");
			}
			write("");
		}, "harness.sendFailed");
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.key !== "Enter") return;
		const touch = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
		if (!(event.metaKey || event.ctrlKey) && (touch || event.shiftKey || event.altKey)) return;
		event.preventDefault();
		send();
	};

	const resolve = (resolved: boolean) => api.request.resolveHarnessDiscussion({ projectId, taskId, discussionId: discussion!.id, resolved });
	/** The card goes: back into its row under Finished, or off the open list. */
	const putAway = (to: TopicMove | null = "none") => {
		view.opened.delete(key);
		acted(to);
	};
	// The card has left the list by then, so a failure is a toast rather than the card's own line.
	const undo = () =>
		void resolve(false).catch((cause) => toast.error(t("harness.discussionActionFailed", { error: String((cause as Error)?.message ?? cause) }), { taskId: owner }));
	const close = () => {
		// Where nothing may be written, a finished card only folds.
		if (!writable) return putAway(null);
		if (open.length > 0) return setConfirming(true);
		if (!discussion || discussion.resolvedAt || discussion.turn === "none") return putAway();
		void run(async () => {
			await moving("none", () => resolve(true));
			putAway();
			toast.success(t("topics.closed"), { taskId: owner, actions: [{ label: t("topics.undo"), onClick: undo }] });
		});
	};
	const dismiss = () =>
		void run(async () => {
			await moving("none", async () => {
				for (const question of open) await api.request.dismissHarnessQuestion({ projectId, taskId, questionId: question.id });
				if (discussion && !discussion.resolvedAt) await resolve(true);
			});
			setConfirming(false);
			putAway();
		});
	const retry = (message: HarnessDiscussionMessage) =>
		void run(async () => {
			await moving("agent", () => api.request.retryHarnessDiscussion({ projectId, taskId, discussionId: discussion!.id, messageId: message.id }));
			acted("agent", message.id);
		});
	const locate = () =>
		void run(async () => {
			const { entryId } = await api.request.locateHarnessDiscussion({ projectId, taskId, discussionId: discussion!.id });
			if (entryId) showConversation(taskId);
			if (!entryId || !(await revealTopicEntry(taskId, entryId))) toast.info(t("topics.locateFailed"), { taskId: owner });
			// A drawer covers the chat it just scrolled.
			else if (isTaskDockDrawer(taskId)) setTaskDockDrawerOpen(taskId, false);
		});

	// For you with no turn of the user's is news: the agent wrote, and nothing is owed.
	const state = place === "user" ? (discussion && discussion.turn !== "user" ? "new" : "waits") : place === "agent" ? "agent" : "finished";
	const time = clockDated(topic.at, locale);
	const closeLabel = t(open.length > 0 ? "topics.closeQuestion" : "topics.close");
	// One row says the user's words still wait, in the box the reply's first line will take.
	const waiting = messages.filter((message) => message.from === "user" && discussionWaits(message)).pop();
	const stateMessage = (message: HarnessDiscussionMessage) => !discussionWaits(message) && <DiscussionMessageState message={message} busy={sending || !writable} onRetry={() => retry(message)} />;
	const waitingRow = (message: HarnessDiscussionMessage) => message === waiting && !(written.length && message.state === "answering") && <DiscussionMessageState key={`waiting:${message.id}`} message={message} busy onRetry={() => retry(message)} className="leading-5" />;

	return (
		<TaskRefScopeContext.Provider value={{ projectId, taskId: owner }}>
			<section
				ref={cardRef}
				tabIndex={-1}
				aria-label={name}
				onClick={onCurrent}
				onFocus={onCurrent}
				className={`flex shrink-0 scroll-my-3 flex-col rounded-xl border bg-elevated text-xs leading-5 text-fg outline-none ${current ? "border-accent" : "border-edge"}`}
				data-testid="topic-card"
				data-topic={key}
				data-place={place}
				data-current={current || undefined}
			>
				<header className="flex items-start gap-3 rounded-t-[11px] border-b border-edge bg-raised px-4 py-2.5">
					<div className="min-w-0 flex-1">
						{seq === undefined ? (
							<h3 className="line-clamp-2 text-sm-plus font-semibold [overflow-wrap:anywhere]" data-testid="topic-head">{name}</h3>
						) : (
							<button type="button" onClick={() => void openTaskBySeq({ seq, projectId, taskId: task?.id }, { t, taskId: owner })} title={openLabel} aria-label={openLabel} className={`group block min-h-6 max-w-full rounded text-start text-sm-plus font-semibold text-fg [overflow-wrap:anywhere] ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-open-task">
								<span className="line-clamp-2" data-testid="topic-head">
									<span className="tabular-nums text-accent">#{seq}</span> <span className="group-hover:underline">{name}</span>
								</span>
							</button>
						)}
						<div className="flex flex-wrap items-center gap-x-3">
							<p className={`flex items-center gap-1.5 ${state === "waits" ? "text-warning-strong" : state === "new" ? "text-accent-emphasis" : "text-fg-3"}`} data-testid="topic-state">
								<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
								{t(state === "waits" ? "topics.waits" : state === "new" ? "topics.newAnswer" : state === "agent" ? "topics.waitsAgent" : "topics.finished")}
								{time && <time dateTime={time.iso} title={time.full} className="tabular-nums">{time.label}</time>}
							</p>
							{discussion && (
								<button type="button" onClick={locate} className={`relative rounded text-xs font-medium text-accent transition-colors after:absolute after:-inset-1 after:content-[''] hover:text-accent-emphasis hover:underline ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-locate">
									{t("topics.showInChat")}
								</button>
							)}
						</div>
					</div>
					{(writable || view.filter === "finished") && (
						<Tooltip content={closeLabel}>
							<button type="button" disabled={sending} onClick={close} aria-label={closeLabel} className={ICON_BUTTON} data-testid="topic-close">
								<HarnessIcon name="x" className="size-4" />
							</button>
						</Tooltip>
					)}
				</header>
				<div className="flex flex-col gap-2 p-4">
					{confirming && open.length > 0 && (
						<div role="group" aria-label={t("topics.closeQuestion")} className="flex flex-wrap items-center gap-2 rounded-lg bg-warning/10 px-3 py-2" data-testid="topic-confirm">
							<p className="min-w-0 basis-full">{t("topics.closeConfirm")}</p>
							<button type="button" disabled={sending} onClick={dismiss} className={`${TEXT_BUTTON} -ms-2`} data-testid="topic-dismiss">
								{t("topics.closeQuestion")}
							</button>
							<button type="button" onClick={() => setConfirming(false)} className={TEXT_BUTTON}>
								{t("topics.keep")}
							</button>
						</div>
					)}
					{headed && stateMessage(headed)}
					{headed && waitingRow(headed)}
					{older > 0 && (
						<button type="button" onClick={() => unfold(olderKey)} className={`${TEXT_BUTTON} -ms-2 self-start`} data-testid="topic-earlier">
							{t.plural("topics.earlier", older)}
						</button>
					)}
					{[...entries.filter((entry) => !folded.has(entry)), ...written.map(({ id, text }) => ({ message: { id, text, at: "", from: "agent" as const }, question: undefined, context: undefined, writing: true }))].map(({ message, question, context, ...entry }) => {
						const writing = "writing" in entry;
						if (context) return <p key={`context:${context.id}`} className="whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="topic-context"><TaskRefText text={context.text} pathLinks={false} /></p>;
						if (!message) return question && <SettledQuestion key={question.id} question={question} discussion={discussion} projectId={projectId} taskId={taskId} />;
						const textKey = `${key}\u0000${message.id}`;
						return (
							<Fragment key={message.id}>
								<div ref={message.id === newest ? latest : undefined} className="flex min-w-0 flex-col" aria-busy={writing || undefined} data-testid={writing ? "topic-writing" : "topic-message"} data-from={message.from}>
									{message.from === "user" ? (
										<UserText text={message.text.trim() || t("topics.picture")} className={BUBBLE} />
									) : (
										<Clamp open={view.expanded.has(textKey)} onOpen={() => unfold(textKey)}>
											<HarnessReplyMarkdown body={message.text} projectId={projectId} taskId={taskId} streaming={writing} compact="answer" />
										</Clamp>
									)}
									{stateMessage(message)}
								</div>
								{waitingRow(message)}
							</Fragment>
						);
					})}
					{open.map((question) => (
						<OpenQuestion
							key={question.id}
							question={question}
							picked={view.picks.get(question.id)}
							onPick={(at) => {
								// One pick at a time: the reply row answers one question.
								for (const each of open) view.picks.delete(each.id);
								if (at !== undefined) view.picks.set(question.id, at);
								redraw();
							}}
							writable={writable}
							running={running}
							projectId={projectId}
							taskId={taskId}
							onAnswer={answer}
						/>
					))}
					{replies && (
						<div className="flex items-end gap-2" data-topic-reply="">
							<textarea
								ref={field}
								rows={1}
								value={text}
								maxLength={MAX_DISCUSSION_TEXT_CHARS}
								readOnly={sending}
								onChange={(event) => write(event.target.value)}
								onKeyDown={onKeyDown}
								aria-label={t("topics.replyLabel", { name })}
								placeholder={t(plain.some((question) => question.options.length > 0) ? "topics.ownWords" : "topics.replyPlaceholder")}
								className={`min-h-[34px] min-w-0 flex-1 resize-none rounded-lg border-0 bg-base px-2.5 py-[7px] text-xs leading-5 text-fg !outline-none ring-1 ring-edge placeholder:text-fg-3 focus:ring-2 focus:ring-accent max-sm:text-base [@media(pointer:coarse)]:text-base ${TOUCH_TARGET}`}
								data-own-size=""
								data-testid="topic-field"
							/>
							<button
								type="button"
								// Focus stays in the field: the list holds that in place while the reply arrives.
								onMouseDown={(event) => event.preventDefault()}
								onClick={() => {
									field.current?.focus({ preventScroll: true });
									send();
								}}
								disabled={!ready}
								aria-busy={sending}
								className={`min-h-[34px] shrink-0 rounded-lg border px-3 text-xs font-semibold transition-colors ${ready ? "border-transparent bg-accent-fill text-white hover:bg-accent-fill-hover" : "border-edge text-fg-muted"} ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-send">
								{t("topics.reply")}
							</button>
						</div>
					)}
					{error && <p role="alert" className="whitespace-pre-line text-danger-strong [overflow-wrap:anywhere]">{error}</p>}
				</div>
			</section>
		</TaskRefScopeContext.Provider>
	);
}
