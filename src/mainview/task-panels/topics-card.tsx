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
import { useChatTextScale } from "../harness/chat-text-size";
import { DecisionSheetCard, SheetRecord } from "../harness/DecisionSheet";
import { DiscussionMessageState } from "../harness/DiscussionCard";
import { absorbReplyDrafts, isThread, keepReplyDraft, markDiscussionSeen, mergedBusy, replyBoxKey, replyDraftOf, cardFailure, cardBusy, setCardFailure, setCardBusy, subscribeReplyDrafts, topicDraftKey } from "../harness/discussion-store";
import { useDiscussionPreviews } from "../harness/discussion-preview-store";
import { HarnessIcon } from "../harness/HarnessIcon";
import { OptionLabel } from "../harness/OptionText";
import { PictureQuestionCard, PictureRecord } from "../harness/PictureQuestion";
import { ANSWER_FIELD_TYPE, useQuestionHint } from "../harness/QuestionFrame";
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
const TEXT_BUTTON = `inline-flex min-h-8 items-center rounded-lg px-2 text-sm-plus font-medium text-accent transition-colors hover:bg-accent/10 hover:text-accent-emphasis disabled:text-fg-muted ${TOUCH_TARGET} ${FOCUS}`;
const BUBBLE = "max-w-[88%] self-end whitespace-pre-wrap rounded-[10px] bg-accent/[0.16] px-3 py-1 font-mono text-chat [overflow-wrap:anywhere]";
const QUOTE = "whitespace-pre-wrap border-s-[3px] border-role-agent py-1 ps-3 font-mono text-chat font-semibold [overflow-wrap:anywhere]";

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

/** A long text shows eight lines (13 em) until the user asks for the rest; one a little longer shows whole. */
const CLAMP_EM = 13;
const CLAMP_SLACK_EM = 5;
/** What the fold never cuts through: a drawn chart or diagram, a picture, a video. A failed chart is code. */
const DRAWN = '.dev3-chart-body, .dev3-diagram-body, .dev3-media-figure:not([data-kind="audio"]), img, iframe';

function Clamp({ open, onOpen, children }: { open: boolean; onOpen: () => void; children: ReactNode }) {
	const t = useT();
	const box = useRef<HTMLDivElement>(null);
	/** Where the reply folds, in px from its top; null where it shows whole. */
	const [fold, setFold] = useState<number | null>(null);
	useLayoutEffect(() => {
		const node = box.current;
		const text = node?.firstElementChild;
		if (!node || !text || open) return;
		// Only the content is measured, which the fold does not change.
		const measure = () => {
			const em = Number.parseFloat(getComputedStyle(node).fontSize);
			const { top, height } = text.getBoundingClientRect();
			const line = CLAMP_EM * em;
			const reply = text.querySelector(".dev3-reply-md")?.firstElementChild;
			// While streaming, each block sits in a wrapper with no box of its own.
			const blocks = Array.from(reply?.children ?? []).flatMap((each) => (each.matches("div[dir]:not([class])") ? Array.from(each.children) : [each]));
			const cut = blocks.find((block) => {
				const at = block.getBoundingClientRect();
				return at.top - top < line && at.bottom - top > line && (block.matches(DRAWN) || !!block.querySelector(DRAWN));
			});
			const end = cut ? cut.getBoundingClientRect().bottom - top : line;
			setFold(height - end > CLAMP_SLACK_EM * em ? end : null);
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(text);
		return () => observer.disconnect();
	}, [open]);
	const clipped = fold !== null && !open;
	return (
		<div>
			<div ref={box} className={`text-chat ${clipped ? "overflow-hidden" : ""}`} style={clipped ? { maxHeight: fold } : undefined}>
				<div>{children}</div>
			</div>
			{clipped && (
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

function OpenQuestion({ question, picked, onPick, writable, sending, running, projectId, taskId, onAnswer }: { question: HarnessQuestion; picked: number | undefined; onPick: (option: number | undefined) => void; writable: boolean; /** The reply's batch is built: a pick changed now would be lost. */ sending: boolean; running: boolean; projectId: string; taskId: string; onAnswer: (questionId: string, choice: HarnessAnswerChoice) => Promise<boolean> }) {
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
				<fieldset disabled={!writable || sending} className="m-0 min-w-0 divide-y divide-edge overflow-hidden rounded-[10px] border border-edge p-0">
					<legend className="sr-only">{question.question}</legend>
					{question.options.map((option, at) => {
						const advised = at === question.recommended;
						return (
							<OptionLabel
								key={at}
								text={option}
								detail={question.consequences?.[at]}
								note={advised ? t("topics.advised") : undefined}
								noteClassName="ms-auto text-sm-plus text-role-agent"
								className={`flex min-h-9 cursor-pointer items-center gap-2.5 px-3 py-1.5 font-mono text-chat transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-accent ${picked === at ? "bg-accent/10" : advised ? "bg-role-agent/[0.08]" : "hover:bg-raised-hover"} ${TOUCH_TARGET}`}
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

/** What only the user can do: shown whole, never folded. */
function UserAction({ action }: { action: NonNullable<HarnessDiscussion["action"]> }) {
	const t = useT();
	const rows = [
		[t("topics.actionReason"), action.reason],
		[t("topics.actionWhere"), action.where],
		[t("topics.actionTodo"), action.todo],
	];
	return (
		<div className={`flex flex-col gap-1.5 rounded-lg px-3 py-2.5 font-mono text-chat [overflow-wrap:anywhere] ${action.over ? "bg-base" : "bg-warning/10"}`} data-testid="topic-action">
			{rows.map(([label, text], index) => (
				<div key={label}>
					<div className="font-sans text-sm-plus text-fg-3">{label}</div>
					<div className={index === 2 && !action.over ? "font-semibold" : undefined}>
						<TaskRefText text={text} pathLinks={false} />
					</div>
				</div>
			))}
		</div>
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
	const textScale = useChatTextScale();

	const task = discussion?.taskSeq === undefined ? undefined : tasks.find((each) => each.projectId === projectId && each.seq === discussion.taskSeq);
	const name = task ? getTaskTitle(task) : topicName(topic, t("topics.picture"));
	const seq = discussion?.taskSeq;
	const openLabel = seq === undefined ? "" : `${t("topics.openTask", { seq: String(seq) })}: ${name}`;
	// One task holds several matters: the topic's own title tells them apart.
	const ownTitle = task && discussion?.title && discussion.title !== name ? discussion.title : undefined;
	const label = ownTitle ?? name;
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
	const quoteKey = `${key}\u0000quote`;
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
		if (input.scrollHeight) input.style.height = `${Math.min(input.scrollHeight + input.offsetHeight - input.clientHeight, 200)}px`;
	}, [text, textScale]);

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
	// As the host's turn goes: a watched request keeps the topic with the user, and any open action does after answers alone.
	const action = discussion?.action?.over ? undefined : discussion?.action;
	const moveOnMessage: TopicMove | null = action?.linked ? null : "agent";
	const moveOnAnswer: TopicMove | null = action ? null : "agent";
	/** One answer to the host; false: it was closed elsewhere. `words`: what it takes out of the reply box. */
	const deliver = async (questionId: string, choice: HarnessAnswerChoice, words?: string) => {
		const request = (draft: UnsentSend) => sendOnce({ projectId, taskId }, (sendId) => api.request.answerHarnessQuestion({ projectId, taskId, questionId, ...choice, sendId, draft }));
		const { answered } = await (words === undefined ? answering(taskId, questionId, request) : sendingUnsent(replyBoxKey(taskId, draftKey), words, request));
		return answered;
	};
	/** One toast for all that went: the card may leave the list with them. */
	const toastSent = (sent: readonly { question: HarnessQuestion; choice: HarnessAnswerChoice }[]) => {
		if (!sent.length) return;
		toast.success(sent.length === 1 ? t("topics.answerSent", { answer: answerLine(sent[0].question, sent[0].choice) }) : t.plural("topics.answersSent", sent.length), { taskId: owner });
	};
	/** A sheet's or a picture question's own Send. */
	const answer = async (questionId: string, choice: HarnessAnswerChoice) => {
		// With another question still open the topic stays with the user.
		const to = open.every((each) => each.id === questionId) ? moveOnAnswer : null;
		const answered = await moving(to, () => deliver(questionId, choice));
		if (answered) {
			const question = open.find((each) => each.id === questionId);
			if (question) toastSent([{ question, choice }]);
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

	// Words go with a topic's only open question; beside several they belong to none and go as a message.
	const plain = open.filter((question) => !question.items && !question.pictures);
	const alone = open.length === 1 ? plain[0] : undefined;
	const picked = plain.filter((question) => view.picks.has(question.id));
	const own = text.trim();
	/** The question the words answer: with no thread to take them, a lone one does even where it offers options. */
	const spoken = alone && (view.picks.has(alone.id) || (own && (!discussion || !alone.options.length))) ? alone : undefined;
	const answers = spoken ? [spoken] : picked;
	const replies = writable && (!!discussion || plain.length > 0);
	const ready = replies && !sending && (picked.length > 0 || (!!own && (!!discussion || !!alone)));
	/** The words that answer no question, then the picked answers in the order shown. */
	const reply = async () => {
		const batch = answers.map((question) => {
			const option = view.picks.get(question.id);
			const words = question === spoken ? text : "";
			const note = words.trim();
			const choice: HarnessAnswerChoice = option === undefined ? { text: note } : { option, ...(note ? { text: note } : {}) };
			return { question, words, choice };
		});
		const message = own && !spoken ? discussion : undefined;
		const to = message ? moveOnMessage : open.every((each) => answers.includes(each)) ? moveOnAnswer : null;
		const sent: typeof batch = [];
		await moving(to, async () => {
			// First, so the agent never acts on an answer before its comment, and a refused comment sends none.
			if (message) {
				const messageId = replyDraftOf(taskId, draftKey)?.messageId ?? crypto.randomUUID();
				await sendingUnsent(replyBoxKey(taskId, draftKey), text, (draft) => sendOnce({ projectId, taskId }, (sendId) => api.request.replyHarnessDiscussion({ projectId, taskId, discussionId: message.id, text: own, messageId, sendId, draft })));
				// Cleared now, so a retry of a failed answer cannot carry it; newer words stay.
				if (replyDraftOf(taskId, draftKey)?.text === text) write("");
			}
			try {
				for (const each of batch) {
					if (await deliver(each.question.id, each.choice, each.words)) sent.push(each);
					view.picks.delete(each.question.id);
				}
			} finally {
				toastSent(sent);
			}
		});
		if (sent.length || message) acted(to);
		else onMoving(null);
		// The words stay where the question they were to answer is gone.
		if (!message && (!spoken || sent.length)) write("");
		if (sent.length < batch.length) {
			// Where something went, the card may have left the list: a line on it would only stick.
			if (!sent.length && !message) setError(t("topics.gone"));
			await reload();
		}
	};
	const send = () => {
		if (ready) void run(reply, "harness.sendFailed");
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
			// A question asked since that message still waits for the user.
			const to = open.some((each) => (each.at ?? "") >= message.at) ? null : moveOnMessage;
			await moving(to, () => api.request.retryHarnessDiscussion({ projectId, taskId, discussionId: discussion!.id, messageId: message.id }));
			acted(to, message.id);
		});
	const locate = () =>
		void run(async () => {
			const { entryId } = await api.request.locateHarnessDiscussion({ projectId, taskId, discussionId: discussion!.id });
			if (entryId) showConversation(taskId);
			if (!entryId || !(await revealTopicEntry(taskId, entryId))) toast.info(t("topics.locateFailed"), { taskId: owner });
			// A drawer covers the chat it just scrolled.
			else if (isTaskDockDrawer(taskId)) setTaskDockDrawerOpen(taskId, false);
		});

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
				aria-label={label}
				onClick={onCurrent}
				onFocus={onCurrent}
				className={`flex shrink-0 scroll-my-3 flex-col rounded-xl border bg-elevated text-sm text-fg outline-none ${current ? "border-accent" : "border-edge"}`}
				data-testid="topic-card"
				data-topic={key}
				data-place={place}
				data-current={current || undefined}
			>
				<header className="flex items-start gap-3 rounded-t-[11px] border-b border-edge bg-raised px-4 py-2.5">
					<div className="min-w-0 flex-1">
						{seq === undefined ? (
							<h3 className="line-clamp-2 text-chat font-semibold [overflow-wrap:anywhere]" data-testid="topic-head">{name}</h3>
						) : (
							<button type="button" onClick={() => void openTaskBySeq({ seq, projectId, taskId: task?.id }, { t, taskId: owner })} title={openLabel} aria-label={openLabel} className={`group block min-h-6 max-w-full rounded text-start [overflow-wrap:anywhere] ${ownTitle ? "text-sm-plus font-medium text-fg-2" : "text-chat font-semibold text-fg"} ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-open-task">
								<span className="line-clamp-2" data-testid={ownTitle ? undefined : "topic-head"}>
									<span className="tabular-nums text-accent">#{seq}</span> <span className="group-hover:underline">{name}</span>
								</span>
							</button>
						)}
						{ownTitle && <h3 className="line-clamp-2 text-chat font-semibold [overflow-wrap:anywhere]" data-testid="topic-head">{ownTitle}</h3>}
						<div className="flex flex-wrap items-center gap-x-3">
							<p className={`flex items-center gap-1.5 text-sm-plus ${place === "user" ? "text-warning-strong" : "text-fg-3"}`} data-testid="topic-state">
								<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
								{t(place === "user" ? "topics.waits" : place === "agent" ? "topics.waitsAgent" : "topics.finished")}
								{time && <time dateTime={time.iso} title={time.full} className="tabular-nums">{time.label}</time>}
							</p>
							{discussion && (
								<button type="button" onClick={locate} className={`relative rounded text-sm-plus font-medium text-accent transition-colors after:absolute after:-inset-1 after:content-[''] hover:text-accent-emphasis hover:underline ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-locate">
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
					{discussion?.anchor && (
						<Clamp open={view.expanded.has(quoteKey)} onOpen={() => unfold(quoteKey)}>
							<blockquote className="whitespace-pre-wrap border-s-[3px] border-edge ps-3 font-mono text-chat text-fg-2 [overflow-wrap:anywhere]" data-testid="topic-quote">
								<span className="sr-only">{t("topics.selectedText")}</span>
								{discussion.anchor.quote}
							</blockquote>
						</Clamp>
					)}
					{discussion?.action && <UserAction action={discussion.action} />}
					{headed && stateMessage(headed)}
					{headed && waitingRow(headed)}
					{older > 0 && (
						<div className="flex items-center gap-3">
							<span aria-hidden className="h-px flex-1 bg-edge" />
							<button type="button" onClick={() => unfold(olderKey)} className={`inline-flex min-h-8 items-center rounded-full border border-edge bg-raised px-3.5 text-sm-plus font-medium text-accent transition-colors hover:bg-raised-hover hover:text-accent-emphasis ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-earlier">
								{t.plural("topics.showHidden", older)}
							</button>
							<span aria-hidden className="h-px flex-1 bg-edge" />
						</div>
					)}
					{[...entries.filter((entry) => !folded.has(entry)), ...written.map(({ id, text }) => ({ message: { id, text, at: "", from: "agent" as const }, question: undefined, context: undefined, writing: true }))].map(({ message, question, context, ...entry }) => {
						const writing = "writing" in entry;
						if (context) return <p key={`context:${context.id}`} className="whitespace-pre-wrap font-mono text-chat [overflow-wrap:anywhere]" data-testid="topic-context"><TaskRefText text={context.text} pathLinks={false} /></p>;
						if (!message) return question && <SettledQuestion key={question.id} question={question} discussion={discussion} projectId={projectId} taskId={taskId} />;
						const textKey = `${key}\u0000${message.id}`;
						return (
							<Fragment key={message.id}>
								<div ref={message.id === newest ? latest : undefined} className="flex min-w-0 flex-col" aria-busy={writing || undefined} data-testid={writing ? "topic-writing" : "topic-message"} data-from={message.from}>
									{message.from === "user" ? (
										<UserText text={message.text.trim() || t("topics.picture")} className={BUBBLE} />
									) : (
										<Clamp open={view.expanded.has(textKey)} onOpen={() => unfold(textKey)}>
											<HarnessReplyMarkdown body={message.text} projectId={projectId} taskId={taskId} streaming={writing} />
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
								if (at === undefined) view.picks.delete(question.id);
								else view.picks.set(question.id, at);
								redraw();
							}}
							writable={writable}
							sending={sending}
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
								aria-label={t("topics.replyLabel", { name: label })}
								placeholder={t(plain.some((question) => question.options.length > 0) ? "topics.ownWords" : "topics.replyPlaceholder")}
								className={`min-h-[38px] min-w-0 flex-1 resize-none rounded-lg border-0 bg-base px-2.5 py-[7px] ${ANSWER_FIELD_TYPE} text-fg !outline-none ring-1 ring-edge placeholder:text-fg-3 focus:ring-2 focus:ring-accent ${TOUCH_TARGET}`}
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
								className={`min-h-[38px] shrink-0 rounded-lg border px-3 text-sm-plus font-semibold transition-colors ${ready ? "border-transparent bg-accent-fill text-white hover:bg-accent-fill-hover" : "border-edge text-fg-muted"} ${TOUCH_TARGET} ${FOCUS}`} data-testid="topic-send">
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
