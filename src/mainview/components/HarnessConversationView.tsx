import "../harness/conversation.css";
import "../harness/timeline.css";
import { type KeyboardEvent, memo, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { editableMessageId, isPastedPart, MAX_RUN_STARTS, SUBAGENT_TOOL, type HarnessAgentMessagePart, type HarnessApprovalBinding, type HarnessBlock, type HarnessBlockFold, type HarnessClosedQuestion, type HarnessConversationEvent, type HarnessMessageImage, type HarnessQuestion, type HarnessToolResult, type HarnessTopicFold, type HarnessTurnStats, type HarnessTranscriptMessage, type HarnessUserPart } from "../../shared/harness-conversation";
import { HarnessIcon } from "../harness/HarnessIcon";
import { ApprovalCard, ApprovalRecord } from "../harness/HarnessApproval";
import { CopyButton, type OpenTools, OpenToolsContext, ThinkingCard, type ToolState } from "../harness/HarnessBlocks";
import { replyTurns, turnMarkdown } from "../harness/message-markdown";
import { ToolCardChain } from "../harness-slots/tool-renderers";
import { ToolAbortRunContext } from "../harness/AbortToolButton";
import { useLastSeenMarker } from "../harness/last-seen";
import { runCallMessages, runLastMessages } from "../harness/run-scope";
import { isStopEscape, promptHistory } from "../harness/composer-keys";
import { TurnFooter, TurnStatus } from "../harness/TurnStatus";
import { visibleApprovalText } from "../../shared/visible-text";
import { APPROVAL_DECISION, DecisionDock, DecisionIcon, DecisionMarker, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, type DockedDecision, questionDecision } from "../harness/DecisionDock";
import { carryLiveItemTabs, ItemScopeContext, liveItemScope, scopedItemId, settleLiveItemTabs, storedItemIdOf, storedItemScope } from "../harness/item-tabs";
import { useComposerEntryFocus } from "../harness/composer-entry-focus";
import { harnessOwnerTaskId, type HarnessChat } from "../../shared/harness-chats";
import { ConversationHandoff, HandoffFailed, HandoffProgress } from "../harness/ConversationHandoff";
import HarnessComposer from "../harness/HarnessComposer";
import { HARNESS_EVENT, type HarnessLiveBlock, type HarnessLiveSteer, type HarnessLiveTurn, type HarnessToolLive, type HarnessTurnEnd, runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { clockMinute, gutterSpeakers, gutterTimes, type RowGlyph, StreamRow } from "../harness/StreamRow";
import { FixedToolsContext, type ToolGroupCall, ToolStep, type ToolStepChoice, type ToolStepChoices, ToolStepChoicesContext } from "../harness/ToolStep";
import { type CallOutcome, fixedCalls } from "../harness/tool-outcome";
import { TaskRefText } from "./TaskRefText";
import { OPEN_SETTINGS_SECTION_EVENT, type OpenSettingsSectionDetail, type Route } from "../state";
import type { HarnessMcpProblem } from "../../shared/harness-mcp";
import { HarnessReplyMarkdown } from "./pr-review/markdown";
import { accountDividers, modelDividers } from "../harness/model-dividers";
import { TurnRecovery } from "../harness/TurnRecovery";
import { TOUCH_TARGET } from "../harness/touch-target";
import type { HarnessEdit } from "../harness/HarnessComposer";
import { formatTokens } from "../harness/composer-commands";
import { filesOf, forgetSentImages, hasFiles, sentImagesOf } from "../harness/composer-images";
import { registerStrayDrop, type StrayDropPlace } from "../harness/stray-drop";
import { setTaskDockDrawerOpen } from "../task-panels/dock-store";
import { MessageAttachments } from "../harness/MessageAttachments";
import { closeAttachmentPreviewOf } from "../harness/AttachmentPreview";
import { HARNESS_COLUMN, HARNESS_MEASURE } from "../harness/column";
import { MessageFolds } from "../harness/MessageFolds";
import { ContextMarker } from "../harness/ContextMarker";
import { TopicFoldGroup } from "../harness/TopicFold";
import { useReplyComments } from "../harness/ReplyComments";
import { CHAT_TEXT_ATTR } from "../harness/reply-selection";
import type { ReviewComment } from "../../shared/review";
import { type Dev3Event, Dev3EventRow, eventGlyph } from "../harness/Dev3EventRows";
import { splitDev3Envelopes } from "../../shared/dev3-chat-envelopes";
import { chatTextScaleStyle, useChatTextScale } from "../harness/chat-text-size";
import { captureReadingAnchor, type ReadingAnchor, restoreReadingAnchor } from "../harness/reading-anchor";

/** Within this distance of the bottom the view follows new text; further up it leaves the reader alone. */
const STICK_PX = 48;

interface HarnessConversationViewProps {
	chat?: HarnessChat;
	projectId: string;
	taskId: string;
	navigate: (route: Route) => void;
	/** The task is hibernated: nothing is sent until it is woken, which `onWake` does. */
	hibernated?: boolean;
	onWake?: () => Promise<void>;
	/** The task's review comments: those on reply text are written and sent from this view. */
	review?: ReviewComment[];
	/** The agent a chat's handoff summarizes, when the task has exactly one kind of agent. */
	handoffSource?: string | null;
}

/** Chats this window saw migrating: the host clears the mark once the summary settles, and a failure still says what it was. */
const migratedChats = new Set<string>();

const ROLE_LABEL_KEYS: Record<string, TranslationKey> = {
	coordinator: "createTask.taskTypeCoordinator",
	"pr-review": "createTask.taskTypeReview",
	"board-cleanup": "createTask.taskTypeCleanup",
};

/** Who sent another agent's message: the coordinator speaks for the user, so it gets its own hue. */
function trafficSpeaker(part: HarnessAgentMessagePart): "coordinator" | "peer" {
	return part.from.kind === "task" && part.from.role === "coordinator" ? "coordinator" : "peer";
}

/** A message from a person or an agent: a tinted card with a coloured start edge, its tone added per speaker. As wide as prose gets. */
const MESSAGE_CARD = `min-w-0 ${HARNESS_MEASURE} rounded-[0.625rem] border-s-[3px] px-3 py-2.5`;

const TRAFFIC_TONE = {
	coordinator: { card: "border-role-coordinator bg-role-coordinator/[0.06]", ink: "text-role-coordinator", pill: "bg-role-coordinator/15" },
	peer: { card: "border-agent bg-agent/[0.06]", ink: "text-agent", pill: "bg-agent/15" },
} as const;

/**
 * Another agent's message, shown from what dev3 recorded when it delivered it (review 2575 B1): the view never
 * reads a sender out of text, so a body imitating an envelope is only ever this card's body.
 */
function TrafficCard({ part, projectId, taskId }: { part: HarnessAgentMessagePart; projectId: string; taskId: string }) {
	const t = useT();
	const { from } = part;
	const role = from.kind === "task" ? from.role : undefined;
	const roleKey = role ? ROLE_LABEL_KEYS[role] : undefined;
	const tone = TRAFFIC_TONE[trafficSpeaker(part)];
	return (
		<article className={`${MESSAGE_CARD} ${tone.card}`} data-testid="harness-traffic-message" data-speaker={trafficSpeaker(part)}>
			<h3 className={`flex min-w-0 items-center gap-1.5 text-xs ${tone.ink}`}>
				<HarnessIcon name="messages-square" className="h-3.5 w-3.5 shrink-0" />
				<span className="shrink-0 font-semibold">
					{t("harness.trafficFrom")}{" "}
					{from.kind === "task" ? <TaskRefText text={from.ref} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /> : from.label}
				</span>
				{from.kind === "task" && from.title && <span className="min-w-0 truncate font-medium">{from.title}</span>}
				{role && <span className={`shrink-0 rounded-full px-1.5 py-px text-dense font-semibold uppercase tracking-wide ${tone.pill}`}>{roleKey ? t(roleKey) : role}</span>}
			</h3>
			{part.subject && <p className="mt-1 text-sm font-medium text-fg text-pretty">{part.subject}</p>}
			<p className="mt-1 whitespace-pre-wrap break-words font-mono text-chat text-fg-2">
				<TaskRefText text={part.body} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />
			</p>
		</article>
	);
}

type MessageRow = { kind: "text"; text: string } | HarnessAgentMessagePart | Dev3Event;

/** A message's own actions show on hover or focus inside it, and always on touch, where there is no hover. */
const ROW_ACTION_REVEAL = "opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100 [@media(pointer:coarse)]:opacity-100";
const TURN_ACTION_REVEAL = "opacity-0 transition-opacity duration-150 focus-visible:opacity-100 group-hover/turn:opacity-100 group-focus-within/turn:opacity-100 max-sm:opacity-100 [@media(hover:none)]:opacity-100";

/**
 * A user-role turn's rows in order: the host's parts, with each text part split at the dev3 envelopes in it (PR
 * status, board, agent and artifact messages). Text with no envelope is kept exactly as it was; around envelopes, the
 * blank lines that only separated them go.
 */
function messageRows(parts: readonly HarnessUserPart[]): MessageRow[] {
	return parts.flatMap((part): MessageRow[] => {
		if (part.kind === "pasted") return [];
		if (part.kind !== "text") return [part];
		const segments = splitDev3Envelopes(part.text);
		if (segments.every((segment) => segment.kind === "text")) return [part];
		return segments.flatMap((segment): MessageRow[] => {
			if (segment.kind !== "text") return [segment];
			const text = segment.text.replace(/^\s*\n|\n\s*$/g, "");
			return text.trim() ? [{ kind: "text", text }] : [];
		});
	});
}

interface UserMessageProps {
	text: string;
	/** The host's split of a turn it delivered; without it the whole text is the user's. */
	parts?: HarnessUserPart[];
	/** The gutter time of its first row, when it shows one, and whether it carries the date. */
	at?: string | null;
	day?: boolean;
	projectId: string;
	taskId: string;
	/** The user's newest message, while it can be edited: the row offers Edit. */
	onEdit?: () => void;
	/** It replaced an earlier message (H8 item 8). */
	edited?: boolean;
	/** The composer is editing it now. */
	editing?: boolean;
	/** The stored message's id and the images on it (A1). */
	entryId?: string;
	images?: HarnessMessageImage[];
	/** The running turn's prompt: what this window sent, or how many images another window did. */
	sentImages?: string[];
	imageCount?: number;
	/** A message the session has not stored yet, where its attachments are read: a steer's inbox id, the running prompt's run. */
	pendingInbox?: string;
	pendingRun?: string;
	/** Blocks the agent folded in its own context. */
	folds?: HarnessBlockFold[];
	/** The user steered the running turn with it: the agent read it mid-run. */
	steered?: boolean;
}

// Memoized, as are the agent's blocks: a streamed delta re-renders the view, and only the live block has changed.
const UserMessage = memo(function UserMessage({ text, parts, at = null, day = false, projectId, taskId, onEdit, edited, editing, entryId, images, sentImages, imageCount, pendingInbox, pendingRun, folds, steered = false }: UserMessageProps) {
	const t = useT();
	const foldedPastes = useMemo(() => new Set(folds?.flatMap((fold) => (fold.paste === undefined ? [] : [fold.paste])) ?? []), [folds]);
	// Pasted chips sit under the typed text, with the images; a message of pastes alone still has its row.
	const pasted = parts?.filter(isPastedPart) ?? [];
	const rows = useMemo(() => messageRows(parts ?? [{ kind: "text", text }]), [parts, text]);
	const pending = useMemo(() => (pendingInbox ? { inbox: pendingInbox } : pendingRun ? { run: pendingRun } : undefined), [pendingInbox, pendingRun]);
	const attached = pasted.length > 0 || !!images?.length || !!sentImages?.length || !!imageCount || !!folds?.length;
	const shown: MessageRow[] = rows.length === 0 || (attached && !rows.some((row) => row.kind === "text")) ? [...rows, { kind: "text", text: "" }] : rows;
	const imagesAt = shown.map((part) => part.kind).lastIndexOf("text");
	// "Edited" trails the user's own last words, as the mockup's " · edited".
	const editedHere = (index: number) => !!edited && index === imagesAt;
	return (
		<>
			{shown.map((part, index) => (
				<StreamRow key={index} at={index === 0 ? at : null} day={index === 0 && day} glyph={part.kind === "agent-message" ? trafficSpeaker(part) : part.kind === "text" ? "you" : eventGlyph(part)}>
					{part.kind === "agent-message" ? (
						<TrafficCard part={part} projectId={projectId} taskId={taskId} />
					) : part.kind !== "text" ? (
						<Dev3EventRow event={part} projectId={projectId} taskId={taskId} />
					) : (
						<article className={`harness-prompt group ${MESSAGE_CARD} flex items-start gap-2.5 border-accent pe-1.5 ${steered ? "bg-gradient-to-r from-accent/12 to-accent/5" : "bg-accent/[0.07]"} ${editing ? "opacity-60" : ""}`} data-testid="harness-user-message" data-steered={steered || undefined}>
							<h3 className="sr-only">{t("harness.you")}</h3>
							<div className="min-w-0 flex-1">
								{steered && index === 0 && <SteeredKicker />}
								{(part.text || editedHere(index)) && (
									<p className="whitespace-pre-wrap break-words font-mono text-chat text-fg" {...{ [CHAT_TEXT_ATTR]: "" }}>
										<TaskRefText text={part.text} contextProjectId={projectId} taskId={taskId} pathLinks={false} />
										{editedHere(index) && (
											<span className="select-none whitespace-nowrap text-micro text-fg-3" data-testid="harness-edited" data-quote-skip="">
												{part.text ? " · " : ""}
												{t("harness.edited")}
											</span>
										)}
									</p>
								)}
								{index === imagesAt && (
									// Pastes and images share one wrapping row of cards; it collapses when the message has neither.
									<div className={`flex flex-wrap gap-2 empty:hidden ${part.text || editedHere(index) ? "pt-2.5" : ""}`} data-testid="harness-message-attachments">
										<MessageAttachments projectId={projectId} taskId={taskId} entryId={entryId} pending={pending} pasted={pasted} folded={foldedPastes} images={images} sent={sentImages} count={imageCount} />
									</div>
								)}
								{index === imagesAt && <MessageFolds folds={folds} />}
							</div>
							{(part.text.trim() || (onEdit && !editing)) && (
								<div className="flex shrink-0 items-center">
									{part.text.trim() && <CopyButton text={part.text} label={t("harness.copyMessage")} testId="harness-copy-message" className={ROW_ACTION_REVEAL} />}
									{onEdit && !editing && (
										// Shown on hover or focus; always on touch, where there is no hover.
										<button
											type="button"
											onClick={onEdit}
											aria-label={t("harness.editMessage")}
											title={t("harness.editMessage")}
											className={`ghost flex shrink-0 items-center justify-center rounded-md p-1.5 text-fg-muted hover:text-fg ${ROW_ACTION_REVEAL} ${TOUCH_TARGET}`}
											data-testid="harness-edit-message"
										>
											<HarnessIcon name="square-pen" className="size-3.5" />
										</button>
									)}
								</div>
							)}
						</article>
					)}
				</StreamRow>
			))}
		</>
	);
});

/** Marks a message the agent read mid-run, between two of its steps. */
function SteeredKicker() {
	const t = useT();
	return (
		<p className="mb-0.5 flex items-center gap-1 text-xs font-semibold text-accent-emphasis" data-testid="harness-steered">
			<HarnessIcon name="corner-up-right" className="size-3.5 shrink-0" />
			{t("harness.steered")}
		</p>
	);
}

interface TextBlockProps {
	text: string;
	projectId: string;
	taskId: string;
	streaming: boolean;
}

const TextBlock = memo(function TextBlock({ text, projectId, taskId, streaming }: TextBlockProps) {
	return <HarnessReplyMarkdown body={text} projectId={projectId} taskId={taskId} streaming={streaming} quotable />;
});

const ASK_USER_TOOL = "ask_user";

/** What an `ask_user` call asked, read from its arguments; null when they are not a question. */
export function askedQuestion(block: { id: string; name: string; args: Record<string, unknown> }): HarnessQuestion | null {
	if (block.name !== ASK_USER_TOOL || typeof block.args.question !== "string" || !block.args.question.trim()) return null;
	const options = Array.isArray(block.args.options) ? block.args.options.filter((option): option is string => typeof option === "string" && option.trim() !== "") : [];
	return { toolCallId: block.id, question: block.args.question.trim(), options: options.map((option) => option.trim()) };
}

type AssistantMessage = Extract<HarnessTranscriptMessage, { role: "assistant" }>;

const stepTool = (block: HarnessBlock) => block.kind === "tool" && block.name !== SUBAGENT_TOOL && block.name !== ASK_USER_TOOL;
const plainReply = (message: HarnessTranscriptMessage | undefined): message is AssistantMessage => message?.role === "assistant" && !message.error && !message.stopped;
// A thinking block ends a step, as everywhere: a reasoning model that thinks every round keeps one step per round.
const toolOnly = (message: AssistantMessage) => message.blocks.some(stepTool) && message.blocks.every((block) => stepTool(block) || (block.kind === "text" && !block.text));
const endsInStep = (message: AssistantMessage) => {
	const last = [...message.blocks].reverse().find((block) => block.kind !== "text" || block.text);
	return last !== undefined && stepTool(last);
};

/** One tool step spread over several messages: each block keeps its message's item scope, and each message is one parallel batch. */
export interface MergedStep {
	blocks: HarnessBlock[];
	scopes: string[];
	batches: number[];
	last: number;
}

/**
 * Messages of tool calls alone that follow a message ending in tool calls join its step (review 2723 W3): pi
 * stores each round of calls as its own message, and mockup C shows the run as one "N tool calls" group. Keyed
 * by the leading message; a fold, a model change, a dropped reply or anything said in between starts a new row.
 */
export function mergedToolSteps(messages: readonly HarnessTranscriptMessage[], folded: ReadonlySet<number>, dividers: ReadonlyMap<number, string>): ReadonlyMap<number, MergedStep> {
	const runs = new Map<number, MergedStep>();
	let lead = -1;
	messages.forEach((message, index) => {
		const prev = messages[index - 1];
		const joins =
			lead >= 0 && plainReply(message) && plainReply(prev) && toolOnly(message) && endsInStep(prev)
			&& !folded.has(index) && !folded.has(index - 1) && !dividers.has(index) && !!prev.dropped === !!message.dropped;
		if (!joins) {
			lead = index;
			return;
		}
		let run = runs.get(lead);
		if (!run) {
			const head = messages[lead] as AssistantMessage;
			run = { blocks: [...head.blocks], scopes: head.blocks.map(() => storedItemScope(head.id)), batches: head.blocks.map(() => 0), last: lead };
			runs.set(lead, run);
		}
		const batch = (run.batches[run.batches.length - 1] ?? 0) + 1;
		for (const block of message.blocks) {
			run.blocks.push(block);
			run.scopes.push(storedItemScope(message.id));
			run.batches.push(batch);
		}
		run.last = index;
	});
	return runs;
}

/** The user's message that answered a question: the next message after it, when it is the user's own text alone. */
function answerText(message: HarnessTranscriptMessage | undefined): string | null {
	if (message?.role !== "user") return null;
	// A message with images keeps its own row: the question's card has no room for them.
	if (message.images?.length || message.parts?.some((part) => part.kind !== "text")) return null;
	return message.text;
}

/** The id of the last valid `ask_user` question among a message's blocks, if it asked one. */
function lastQuestionId(blocks: readonly (HarnessBlock | HarnessLiveBlock)[]): string | null {
	for (let index = blocks.length - 1; index >= 0; index--) {
		const block = blocks[index];
		if (block.kind !== "tool" || ("result" in block && block.result?.isError)) continue;
		if (askedQuestion(block)) return block.id;
	}
	return null;
}

function asksQuestion(message: HarnessTranscriptMessage | undefined): boolean {
	return message?.role === "assistant" && lastQuestionId(message.blocks) !== null;
}

/** The message that answered the question asked at `asked`: the one dev3 marked so, else the next, unless sent beside it. */
function answerIndex(messages: readonly HarnessTranscriptMessage[], asked: number): number {
	const id = lastQuestionId((messages[asked] as Extract<HarnessTranscriptMessage, { role: "assistant" }>).blocks);
	for (let index = asked + 1; index < messages.length; index++) {
		const message = messages[index];
		if (message.role === "user" && message.question?.kind === "answer" && message.question.toolCallId === id) return index;
	}
	const next = messages[asked + 1];
	return next?.role === "user" && next.question?.kind !== "aside" ? asked + 1 : -1;
}

/**
 * Which messages answered an `ask_user` question (H8 item 9): the turn ends on the question, so the next message,
 * when it is the user's own text, is the answer, unless dev3 sent it beside the question; past such messages, the
 * one dev3 marked as the answer is. Keyed by the asking message's index; the answer's own index is folded into the
 * question's card and not shown again as a bubble. A running turn's prompt answers the last one, unless sent beside it.
 */
export function questionAnswers(
	messages: readonly HarnessTranscriptMessage[],
	livePrompt: { text: string; parts?: HarnessUserPart[]; images?: number; at?: string; aside?: boolean } | null,
	closed: ReadonlyMap<string, unknown> = NO_CLOSED_QUESTIONS,
): {
	answers: Map<number, { text: string; at: string | null }>;
	folded: Set<number>;
	liveFolded: boolean;
} {
	const answers = new Map<number, { text: string; at: string | null }>();
	const folded = new Set<number>();
	// A question closed unanswered has no answer: the message after it is the user's own, never folded into it.
	const open = (message: HarnessTranscriptMessage | undefined) => asksQuestion(message) && !closed.has(lastQuestionId((message as Extract<HarnessTranscriptMessage, { role: "assistant" }>).blocks) as string);
	for (let index = 0; index < messages.length - 1; index++) {
		if (!open(messages[index])) continue;
		const at = answerIndex(messages, index);
		const answer = at < 0 ? null : answerText(messages[at]);
		if (answer === null) continue;
		answers.set(index, { text: answer, at: messages[at].at || null });
		folded.add(at);
	}
	const last = messages.length - 1;
	const liveFolded = livePrompt !== null && !livePrompt.aside && open(messages[last]) && !livePrompt.images && !livePrompt.parts?.some((part) => part.kind !== "text");
	if (liveFolded) answers.set(last, { text: livePrompt.text, at: livePrompt.at || null });
	return { answers, folded, liveFolded };
}

const NO_CLOSED_QUESTIONS: ReadonlyMap<string, HarnessClosedQuestion> = new Map();

/** How the user answers a question from its card: one of its options, or their own words. */
export type HarnessAnswerChoice = { option: number } | { text: string };

/** What the user typed as a question's answer: it waits with the question, through task switches and turns beside it. */
const answerDrafts = new Map<string, string>();
const answerDraftKey = (taskId: string, toolCallId: string) => `${taskId}\u0000${toolCallId}`;
/** Test-only: forget every answer draft between tests. */
export const _resetAnswerDrafts = () => answerDrafts.clear();

interface QuestionCardProps {
	question: HarnessQuestion;
	/** True once it went: false when the question no longer waits, and the draft stays. */
	onAnswer: (toolCallId: string, choice: HarnessAnswerChoice) => Promise<boolean>;
	/** Closes the question unanswered; true once it went, false when it no longer waits. */
	onDismiss?: (toolCallId: string) => Promise<boolean>;
	/** A turn sent beside the question runs: an answer given now goes as it ends; dismissing waits for it. */
	busy?: boolean;
	/** The answer the user already gave while that turn ran: it goes first when the turn ends. */
	queued?: string;
	projectId: string;
	taskId: string;
	/** Shown in the decision dock: amber frame, its kind named, its answers pinned. */
	docked?: boolean;
}

const ANSWER_FIELD_MAX_PX = 128;
const ANSWER_CONTROL = "min-h-9 text-sm max-sm:min-h-[44px] [@media(pointer:coarse)]:min-h-[44px]";

/**
 * The `ask_user` question the conversation waits on (H4b-1): an option, its text taken from the host's record, or the
 * user's own words typed here. Only this card answers it; the composer's messages go beside it.
 */
export function QuestionCard({ question, onAnswer, onDismiss, busy = false, queued, projectId, taskId, docked = false }: QuestionCardProps) {
	const t = useT();
	const [sending, setSending] = useState(false);
	// A ref, not state: two clicks in one render both read the same state (review 2576 W1).
	const inFlight = useRef(false);
	const [error, setError] = useState<string | null>(null);
	const draftKey = answerDraftKey(taskId, question.toolCallId);
	const [draft, setDraft] = useState(() => answerDrafts.get(draftKey) ?? "");
	const free = question.options.length === 0;
	const [writing, setWriting] = useState(() => free || draft !== "");
	const field = useRef<HTMLTextAreaElement>(null);
	const other = useRef<HTMLButtonElement>(null);
	const headingId = `harness-question-${question.toolCallId}`;
	const hintId = `${headingId}-wait`;
	const answered = queued !== undefined;
	// One line that grows with the text: the kit's tall textarea would push the question out of the docked card.
	useLayoutEffect(() => {
		const node = field.current;
		if (!node) return;
		node.style.height = "auto";
		node.style.height = `${Math.min(node.scrollHeight + node.offsetHeight - node.clientHeight, ANSWER_FIELD_MAX_PX)}px`;
	}, [draft, writing]);
	const updateDraft = (value: string) => {
		setDraft(value);
		if (value) answerDrafts.set(draftKey, value);
		else answerDrafts.delete(draftKey);
	};
	const send = async (choice: HarnessAnswerChoice) => {
		if (inFlight.current || answered) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			if ((await onAnswer(question.toolCallId, choice)) && "text" in choice) answerDrafts.delete(draftKey);
		} catch (err) {
			setError(t("harness.sendFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};
	const sendText = () => {
		const text = draft.trim();
		if (text) void send({ text });
	};
	const dismiss = async () => {
		if (!onDismiss || inFlight.current || busy) return;
		inFlight.current = true;
		setSending(true);
		setError(null);
		try {
			if (await onDismiss(question.toolCallId)) answerDrafts.delete(draftKey);
		} catch (err) {
			setError(t("harness.questionDismissFailed", { error: String((err as Error)?.message ?? err) }));
		} finally {
			inFlight.current = false;
			setSending(false);
		}
	};
	const startWriting = () => {
		setWriting(true);
		requestAnimationFrame(() => field.current?.focus());
	};
	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
			e.preventDefault();
			sendText();
		} else if (e.key === "Escape" && !free && !draft) {
			e.preventDefault();
			setWriting(false);
			requestAnimationFrame(() => other.current?.focus());
		}
	};
	const failure = error && (
		<p role="alert" className="mt-2 text-xs text-danger">
			{error}
		</p>
	);
	return (
		<section className={`dev3-ui card ${docked ? DOCKED_CARD : ""}`} aria-labelledby={headingId} aria-busy={busy || undefined} data-testid="harness-question" data-tool-call-id={question.toolCallId}>
			<h4 id={headingId} className={docked ? `flex items-center gap-1.5 ${DOCKED_EYEBROW}` : "text-xs font-semibold text-fg-3"}>
				{docked && <DecisionIcon decisionKey={questionDecision(question.toolCallId)} />}
				{t("harness.questionHeading")}
			</h4>
			<p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg text-pretty">
				<TaskRefText text={question.question} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />
			</p>
			{/* Docked, a failure shows above the pinned answers, so nothing sits under them. */}
			{docked && failure}
			<div role="group" aria-labelledby={headingId} className={`flex flex-wrap gap-2 ${docked ? DOCKED_ACTIONS : "mt-2.5"}`}>
				{question.options.map((option, index) => (
					<button
						key={index}
						type="button"
						disabled={sending || answered}
						aria-describedby={busy || answered ? hintId : undefined}
						aria-pressed={answered ? option === queued : undefined}
						onClick={() => void send({ option: index })}
						className={`max-w-full text-left break-words ${ANSWER_CONTROL}`}
						data-testid="harness-question-option"
					>
						{option}
					</button>
				))}
				{!writing && !answered && (
					<button ref={other} type="button" onClick={startWriting} className={`ghost ${ANSWER_CONTROL}`} data-testid="harness-question-other">
						{t("harness.questionOther")}
					</button>
				)}
				{writing && !answered && (
					<div className="flex basis-full items-end gap-2">
						<textarea
							ref={field}
							rows={1}
							value={draft}
							onChange={(e) => updateDraft(e.target.value)}
							onKeyDown={onKeyDown}
							aria-label={t("harness.questionAnswerLabel")}
							aria-describedby={busy ? hintId : undefined}
							placeholder={t("harness.questionAnswerPlaceholder")}
							className="!max-h-32 !min-h-0 min-w-0 flex-1 !resize-none"
							data-testid="harness-question-answer-field"
						/>
						<button type="button" disabled={sending || !draft.trim()} aria-describedby={busy ? hintId : undefined} onClick={sendText} className={`shrink-0 ${ANSWER_CONTROL}`} data-testid="harness-question-send">
							{t("harness.questionSendAnswer")}
						</button>
					</div>
				)}
				{onDismiss && !answered && (
					<button
						type="button"
						disabled={sending || busy}
						aria-describedby={busy ? hintId : undefined}
						title={t("harness.questionDismissHint")}
						onClick={() => void dismiss()}
						className={`ghost ms-auto ${ANSWER_CONTROL}`}
						data-testid="harness-question-dismiss"
					>
						{t("harness.questionDismiss")}
					</button>
				)}
				{answered ? (
					<p id={hintId} role="status" className="basis-full whitespace-pre-wrap break-words text-xs text-fg-3" data-testid="harness-question-queued">
						{t("harness.questionAnswerQueued", { answer: queued })}
					</p>
				) : busy && (
					<p id={hintId} className="basis-full text-xs text-fg-3" data-testid="harness-question-wait">
						{t("harness.questionWaitsForTurn")}
					</p>
				)}
			</div>
			{!docked && failure}
		</section>
	);
}

const OPTION_CHIP = "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs break-words ring-1 ring-inset";

/**
 * An `ask_user` question the conversation no longer waits on, as one question-and-answer block (mockup C, H8 item 9):
 * the question and when it was answered, its options as chips (the chosen one marked, the rest struck through) or the
 * user's own words under them. A question nobody answered keeps its options plain.
 */
export function QuestionRecord({ question, answer, answeredAt, closed, projectId, taskId }: { question: HarnessQuestion; answer?: string; answeredAt?: string | null; closed?: HarnessClosedQuestion; projectId: string; taskId: string }) {
	const t = useT();
	const [locale] = useLocale();
	const headingId = `harness-question-${question.toolCallId}`;
	const answered = answer !== undefined && !closed;
	const chosen = answered ? question.options.findIndex((option) => option === answer.trim()) : -1;
	const when = answered ? clockMinute(answeredAt, locale) : closed ? clockMinute(closed.at, locale) : null;
	const whenKey = closed ? (closed.by === "agent" ? "harness.questionWithdrawnAt" : "harness.questionDismissedAt") : "harness.questionAnsweredAt";
	return (
		<section
			className="flex min-w-0 flex-col gap-2 rounded-xl border border-edge/55 bg-raised px-3 py-2.5"
			aria-labelledby={headingId}
			data-testid="harness-question"
			data-tool-call-id={question.toolCallId}
			data-answered={answered ? "true" : undefined}
			data-closed={closed?.by}
		>
			<div className="flex min-w-0 items-start gap-2">
				<DecisionIcon decisionKey={questionDecision(question.toolCallId)} className="mt-[3px] size-3.5 shrink-0 text-fg-3" />
				<h4 id={headingId} className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm-plus font-semibold text-fg text-pretty">
					<span className="sr-only">{t("harness.questionHeading")}: </span>
					<TaskRefText text={question.question} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />
				</h4>
				{when && (
					<time dateTime={when.iso} title={when.full} className="mt-px shrink-0 whitespace-nowrap text-micro font-medium text-fg-3" data-testid="harness-question-when">
						{t(whenKey, { time: when.minute })}
					</time>
				)}
			</div>
			{question.options.length > 0 && (
				<ul className="flex flex-wrap gap-1.5" data-testid="harness-question-options">
					{question.options.map((option, index) => (
						<li
							key={index}
							className={`${OPTION_CHIP} ${index === chosen ? "bg-accent/[0.13] font-semibold text-accent-emphasis ring-accent/60" : answered || closed ? "text-fg-3 line-through decoration-fg-3/50 ring-edge/50" : "text-fg-2 ring-edge/50"}`}
							aria-current={index === chosen ? "true" : undefined}
							data-testid={index === chosen ? "harness-question-chosen" : undefined}
						>
							{index === chosen && <HarnessIcon name="square-check" className="size-3.5 shrink-0 text-accent-emphasis" />}
							<span className="min-w-0">
								{option}
								{index === chosen && <span className="sr-only"> ({t("harness.questionChosen")})</span>}
							</span>
						</li>
					))}
				</ul>
			)}
			{closed?.by === "agent" && closed.reason && (
				<div className="flex min-w-0 items-baseline gap-2 rounded-lg border-s-[3px] border-edge bg-elevated px-2.5 py-1.5" data-testid="harness-question-withdrawn">
					<span className="shrink-0 whitespace-nowrap text-micro font-bold text-fg-2">{t("harness.questionWithdrawnLabel")}</span>
					<span className="min-w-0 whitespace-pre-wrap break-words text-sm-plus text-fg-2">{closed.reason}</span>
				</div>
			)}
			{answered && chosen < 0 && (
				<div className="flex min-w-0 items-baseline gap-2 rounded-lg border-s-[3px] border-accent bg-accent/[0.08] px-2.5 py-1.5" data-testid="harness-question-answer">
					<span className="shrink-0 whitespace-nowrap text-micro font-bold text-accent-emphasis">{t("harness.questionYourAnswer")}</span>
					<span className="min-w-0 whitespace-pre-wrap break-words text-sm-plus text-fg">{answer}</span>
				</div>
			)}
		</section>
	);
}

/**
 * A call of a batch held for the user never ran under its own id: what pi answered it (a park, a Stop's "Operation
 * aborted") shows as not run, not as a failure (review 2590 N5). An approved call runs as its own `:approved` card.
 */
function shownResult(result: HarnessToolResult | undefined, held: boolean): HarnessToolResult | undefined {
	return held && result?.isError && !result.notRun ? { ...result, notRun: true } : result;
}

function toolState(result: HarnessToolResult | undefined, running: boolean, waiting: boolean): ToolState {
	// A parked call's stored "not run" is pi's placeholder while the user decides: it waits, it was not skipped.
	if (waiting && (!result || result.notRun)) return "waiting";
	if (result?.notRun) return "not-run";
	if (result?.userAborted) return "aborted";
	if (result) return result.isError ? "failed" : "done";
	return running ? "running" : "unfinished";
}

export interface AgentMessageProps {
	blocks: readonly (HarnessBlock | HarnessLiveBlock)[];
	tools: Record<string, HarnessToolLive>;
	projectId: string;
	taskId: string;
	/** A tool with no result yet is still running (part of the running turn), not cut short. */
	toolsRun: boolean;
	/** Calls of batches held for the user: parked, decided, or stopped while asked. */
	heldIds?: ReadonlySet<string>;
	/** Calls of the batch waiting for the user's Run or Don't run now. */
	waitingIds?: ReadonlySet<string>;
	/** Per block, when the blocks come from several messages (`mergedToolSteps`): its message's item scope and batch. */
	scopes?: readonly string[];
	batches?: readonly number[];
	/** The last block is still arriving. */
	streaming?: boolean;
	error?: string;
	stopped?: boolean;
	/** The agent dropped this reply from its own context (H10a). */
	dropped?: boolean;
	/** The `ask_user` question the conversation waits on: the decision dock shows it, this message marks where. */
	pendingQuestion?: HarnessQuestion | null;
	/** Questions closed unanswered, by call id: their records say dismissed or withdrawn. */
	closedQuestions?: ReadonlyMap<string, HarnessClosedQuestion>;
	/** How the user answered this message's question, when they did (H8 item 9), and when. */
	questionAnswer?: string;
	questionAnsweredAt?: string | null;
	/** Its gutter: the time when it shows one, and the agent's glyph where it starts speaking again. */
	at?: string | null;
	day?: boolean;
	glyph?: RowGlyph | null;
	/** The ended turn's figures when this is the last message it wrote: its footer goes under it. */
	turnStats?: HarnessTurnStats;
	/** Its turn is the newest that ended: the footer shows at rest, not only on hover. */
	newestTurn?: boolean;
	/** Approved MCP servers its turn could not use, when this is the last message it wrote. */
	mcpProblems?: HarnessMcpProblem[];
	/** The Markdown its turn wrote, when this is the turn's last message: "Copy as Markdown" goes under it. */
	copyText?: string;
	/** Copy shows at rest, not only on hover: the newest reply. */
	copyResting?: boolean;
}

/** A progress push renews the whole overlay; a message re-renders only when one of its own tools changed (review 2571 n6). */
export function sameOwnTools(prev: AgentMessageProps, next: AgentMessageProps): boolean {
	const keys = new Set([...Object.keys(prev), ...Object.keys(next)] as (keyof AgentMessageProps)[]);
	for (const key of keys) if (key !== "tools" && prev[key] !== next[key]) return false;
	return next.blocks.every((block) => block.kind !== "tool" || prev.tools[block.id] === next.tools[block.id]);
}

const MCP_SETTINGS: OpenSettingsSectionDetail = { section: "extensions", anchor: "harness-mcp-servers" };

/** Approved MCP servers a turn could not use: one actionable line each, never the whole turn failing. */
export function McpTurnNote({ problems }: { problems: HarnessMcpProblem[] }) {
	const t = useT();
	return (
		<div className="rounded-lg bg-warning/10 px-3 py-2 text-xs text-fg-2 space-y-1" role="note" data-testid="harness-mcp-note">
			<p className="font-medium text-warning-strong">{t.plural("harness.mcp.turnNote", problems.length)}</p>
			<ul className="space-y-0.5">
				{problems.map((problem) => (
					<li key={problem.name} className="whitespace-pre-line break-words">
						{problem.state === "pending" ? t("harness.mcp.turnPending", { name: problem.name }) : `${problem.name}: ${problem.error ?? ""}`}
					</li>
				))}
			</ul>
			<button
				type="button"
				onClick={() => window.dispatchEvent(new CustomEvent<OpenSettingsSectionDetail>(OPEN_SETTINGS_SECTION_EVENT, { detail: MCP_SETTINGS }))}
				className="text-accent hover:text-accent-emphasis underline underline-offset-2"
			>
				{t("harness.mcp.openSettings")}
			</button>
		</div>
	);
}

const AgentMessage = memo(function AgentMessage({ blocks, tools, projectId, taskId, toolsRun, heldIds, waitingIds, scopes, batches, streaming = false, error, stopped = false, dropped = false, pendingQuestion = null, closedQuestions, questionAnswer, questionAnsweredAt, at = null, day = false, glyph = null, turnStats, newestTurn = false, mcpProblems, copyText, copyResting = false }: AgentMessageProps) {
	const t = useT();
	const ownScope = useContext(ItemScopeContext);
	const answeredId = questionAnswer === undefined ? null : lastQuestionId(blocks);
	const shown: ReactNode[] = [];
	// Consecutive calls of one step fold into a group; a question, a subagent or the agent's words end the step.
	let step: ToolGroupCall[] = [];
	const endStep = () => {
		if (step.length) shown.push(<ToolStep key={`step:${step[0].id}`} calls={step} taskId={taskId} />);
		step = [];
	};
	blocks.forEach((block, index) => {
		const open = streaming && index === blocks.length - 1;
		if (block.kind === "text") {
			if (!block.text) return;
			endStep();
			shown.push(<TextBlock key={index} text={block.text} projectId={projectId} taskId={taskId} streaming={open} />);
			return;
		}
		if (block.kind === "thinking") {
			endStep();
			shown.push(<ThinkingCard key={index} text={block.text} projectId={projectId} taskId={taskId} redacted={block.redacted} shortened={"shortened" in block && block.shortened} streaming={open} durationMs={block.durationMs} />);
			return;
		}
		const live = tools[block.id];
		const result = shownResult(("result" in block ? block.result : undefined) ?? live?.result, heldIds?.has(block.id) === true);
		const question = result?.isError ? null : askedQuestion(block);
		if (question) {
			endStep();
			// The question it waits on sits in the decision dock; the stream's one waiting line points there.
			if (pendingQuestion?.toolCallId !== block.id) shown.push(<QuestionRecord key={block.id} question={question} answer={answeredId === block.id ? questionAnswer : undefined} answeredAt={answeredId === block.id ? questionAnsweredAt : undefined} closed={closedQuestions?.get(block.id)} projectId={projectId} taskId={taskId} />);
			return;
		}
		const state = toolState(result, toolsRun, waitingIds?.has(block.id) === true);
		const scope = scopes?.[index] ?? ownScope;
		// Always under its own scope element: a message joining the step later must not remount the cards above.
		const card = (
			<ItemScopeContext.Provider key={scopedItemId(scope, block.id)} value={scope}>
			<ToolCardChain
				id={block.id}
				name={block.name}
				args={block.args}
				result={result}
				tail={live?.tail}
				state={state}
				shortened={"shortened" in block && block.shortened}
				dropped={dropped}
				projectId={projectId}
				taskId={taskId}
			/>
			</ItemScopeContext.Provider>
		);
		if (block.name === SUBAGENT_TOOL) {
			endStep();
			shown.push(card);
		} else step.push({ id: block.id, state, summarized: !dropped && !!result?.contextReplacement, durationMs: result?.durationMs, scope, batch: batches?.[index], node: card });
	});
	endStep();
	const first = blocks.find((block) => block.kind !== "text" || block.text);
	const phase = first?.kind === "text" ? "answer" : first && shown.length ? "actions" : undefined;
	return (
		<StreamRow at={at} day={day} glyph={glyph} phase={phase}>
			<article className="group/turn flex min-w-0 flex-col gap-2" data-testid="harness-agent-message">
				<h3 className="sr-only">{t("harness.agent")}</h3>
				{shown}
				{error && <p role="alert" className={`${HARNESS_MEASURE} text-sm-plus text-danger-strong [overflow-wrap:anywhere]`}>{t("harness.replyFailed", { error })}</p>}
				{/* With figures, the footer says it was stopped and after how long: one line, not two. */}
				{stopped && !turnStats && <p className="text-xs text-fg-muted">{t("harness.turnStopped")}</p>}
				{dropped && <ContextMarker label={t("harness.droppedFromContext")} testId="harness-dropped" />}
				{mcpProblems && mcpProblems.length > 0 && <McpTurnNote problems={mcpProblems} />}
				{(turnStats || copyText) && (
					// The turn's own line: Copy first, where the eye leaves the reply, then its figures.
					<div className="flex min-h-7 items-center gap-2" data-testid="harness-turn-actions">
						{copyText && <CopyButton text={copyText} label={t("harness.copyAsMarkdown")} testId="harness-copy-reply" className={`-ms-1.5 ${copyResting ? "" : TURN_ACTION_REVEAL}`} />}
						{turnStats && <TurnFooter stats={turnStats} newest={newestTurn} stopped={stopped} />}
					</div>
				)}
			</article>
		</StreamRow>
	);
}, sameOwnTools);


type TurnActivity = "starting" | "working" | "thinking" | "writing" | { tool: string } | { tools: number };

/** What the running turn is doing now, for its status line. */
function activityOf(live: HarnessLiveTurn, tools: Record<string, HarnessToolLive>, runningStoredTool: string | null, openedMidRun: boolean): TurnActivity {
	const last = live.blocks[live.blocks.length - 1];
	if (!last) return runningStoredTool ? { tool: runningStoredTool } : openedMidRun ? "working" : "starting";
	if (last.kind === "tool") {
		const runningTools = live.blocks.filter((block) => block.kind === "tool" && !tools[block.id]?.result).length;
		if (runningTools > 1) return { tools: runningTools };
		return tools[last.id]?.result ? "working" : { tool: last.name };
	}
	if (!live.open) return "working";
	return last.kind === "thinking" ? "thinking" : "writing";
}

function TurnEndLine({ end }: { end: HarnessTurnEnd }) {
	const t = useT();
	if (end.outcome === "settled") return null;
	const error = end.error ?? end.outcome;
	const text = end.extension
		? t("harness.extensionFailed", { name: end.extension.name, error })
		: end.outcome === "aborted"
			? t("harness.turnStopped")
			: end.outcome === "refused"
				? t("harness.turnRefused", { error })
				: t("harness.turnFailed", { error });
	return (
		<div className="flex flex-col items-start gap-1.5">
			<p role={end.outcome === "aborted" ? "status" : "alert"} className={end.outcome === "aborted" ? "text-xs text-fg-muted" : "text-sm text-danger-strong [overflow-wrap:anywhere]"} data-testid="harness-turn-end">
				{text}
			</p>
			{end.extension && <DisableExtension extension={end.extension} />}
		</div>
	);
}

/** A turn an agent extension failed: switching it off (everywhere, as it is enabled) lets the next turn run. */
function DisableExtension({ extension }: { extension: { id: string; name: string } }) {
	const t = useT();
	const [state, setState] = useState<"idle" | "busy" | "done">("idle");
	// Reopened after a Disable, a Remove or a change: the failure is still the newest turn's, but the part cannot load.
	useEffect(() => {
		let current = true;
		api.request.listExtensions().then(
			(overview) => {
				const ext = overview.extensions.find((candidate) => candidate.id === extension.id);
				if (current && (!overview.enabled || ext?.status !== "active")) setState((now) => (now === "idle" ? "done" : now));
			},
			() => {},
		);
		return () => {
			current = false;
		};
	}, [extension.id]);
	const disable = async () => {
		setState("busy");
		try {
			await api.request.setExtensionEnabled({ id: extension.id, enabled: false });
			setState("done");
		} catch (error) {
			setState("idle");
			toast.error(t("harness.disableExtensionFailed", { name: extension.name, error: String((error as Error)?.message ?? error) }));
		}
	};
	if (state === "done") {
		return (
			<p className="text-xs text-fg-muted" role="status" data-testid="harness-extension-disabled">
				{t("harness.extensionDisabled", { name: extension.name })}
			</p>
		);
	}
	return (
		<span className="dev3-ui">
			<button
				type="button"
				disabled={state === "busy"}
				onClick={() => void disable()}
				className="text-xs"
				data-testid="harness-disable-extension"
			>
				{t("harness.disableExtension", { name: extension.name })}
			</button>
		</span>
	);
}

/** Where pi summarized the conversation for the model: what is above stays here, the model reads the summary. */
function CompactionDivider({ tokensBefore }: { tokensBefore: number | null }) {
	const t = useT();
	return (
		<div className="flex items-center gap-3 text-xs text-fg-muted" data-testid="harness-compaction">
			<span aria-hidden className="h-px flex-1 bg-edge" />
			<span className="tabular-nums">{tokensBefore !== null ? t("harness.compactedFrom", { tokens: formatTokens(tokensBefore) }) : t("harness.compacted")}</span>
			<span aria-hidden className="h-px flex-1 bg-edge" />
		</div>
	);
}

function messageKey(message: HarnessTranscriptMessage, index: number): string {
	return `${message.id}:${index}`;
}

/** The rows in order, each run of messages one folded topic holds wrapped in that topic's group. */
function groupTopics(messages: HarnessTranscriptMessage[], rows: ReactNode[]): ReactNode[] {
	const out: ReactNode[] = [];
	let group: { topic: string; rows: ReactNode[]; fold?: HarnessTopicFold } | null = null;
	const flush = () => {
		if (group) out.push(<TopicFoldGroup key={`topic:${group.topic}`} fold={group.fold}>{group.rows}</TopicFoldGroup>);
		group = null;
	};
	messages.forEach((message, index) => {
		const row = rows[index];
		if (!row) return;
		if (message.topic === undefined) {
			flush();
			out.push(row);
			return;
		}
		if (group?.topic !== message.topic) {
			flush();
			group = { topic: message.topic, rows: [] };
		}
		const fold = message.role === "user" ? message.topicFold : undefined;
		if (fold) group.fold = fold;
		group.rows.push(row);
	});
	flush();
	return out;
}

/**
 * A harness task's conversation, where other tasks have a terminal (design D4, bible §5). One instance per
 * task: a switch in place must not show the next task this one's messages for a render (review 2685 delta B1).
 */
export default function HarnessConversationView(props: HarnessConversationViewProps) {
	return <TaskConversation key={props.taskId} {...props} />;
}

function TaskConversation({ projectId, taskId, chat, navigate, hibernated = false, onWake, review, handoffSource = null }: HarnessConversationViewProps) {
	const t = useT();
	const { state, live, tools, ended, liveStats, reload, setMode, setModel, setThinkingLevel, setAccount } = useHarnessConversation(projectId, taskId);
	const stored = state.status === "ready" ? state.conversation.messages : null;
	useLastSeenMarker(taskId, stored ? (stored[stored.length - 1]?.id ?? null) : undefined);
	const decideApproval = useCallback(
		async (binding: HarnessApprovalBinding, run: boolean) => {
			const { decided } = await api.request.decideHarnessApproval({ projectId, taskId, ...binding, run });
			// Decided already (another window, a turn running): this view was behind.
			if (!decided) await reload();
		},
		[projectId, taskId, reload],
	);
	const answerQuestion = useCallback(
		async (toolCallId: string, choice: HarnessAnswerChoice) => {
			const { answered } = await api.request.answerHarnessQuestion({ projectId, taskId, toolCallId, ...choice });
			// Answered already (another window, a turn running): this view was behind, so it reads the conversation again.
			if (!answered) await reload();
			return answered;
		},
		[projectId, taskId, reload],
	);
	useEffect(() => () => closeAttachmentPreviewOf(`${projectId}/${taskId}`), [projectId, taskId]);
	// An answer given during a turn never went: the question closed first (withdrawn, replaced), or sending failed.
	useEffect(() => {
		const onEvent = (e: Event) => {
			const event = (e as CustomEvent<HarnessConversationEvent>).detail;
			if (event.kind !== "answer-dropped" || event.projectId !== projectId || event.taskId !== taskId) return;
			if (event.error) toast.error(t("harness.sendFailed", { error: event.error }));
			else toast.info(t("harness.questionAnswerDropped", { answer: visibleApprovalText(event.answer) }));
		};
		window.addEventListener(HARNESS_EVENT, onEvent);
		return () => window.removeEventListener(HARNESS_EVENT, onEvent);
	}, [projectId, taskId, t]);
	const dismissQuestion = useCallback(
		async (toolCallId: string) => {
			const { dismissed } = await api.request.dismissHarnessQuestion({ projectId, taskId, toolCallId });
			// Either way this view reads the conversation again: the question closed here, or was already gone.
			await reload();
			return dismissed;
		},
		[projectId, taskId, reload],
	);
	const composerInput = useRef<HTMLTextAreaElement>(null);
	const focusComposer = useCallback(() => composerInput.current?.focus(), []);
	useComposerEntryFocus(taskId, composerInput, state.status === "ready");
	const dropImages = useRef<((files: File[], place?: StrayDropPlace) => void) | null>(null);
	// A drop on the side panels' drawer is not attached: the drawer steps aside so the composer's note and the
	// conversation to drop on show. Panels are portaled, so this is where such a drop arrives.
	useEffect(() => registerStrayDrop((files, place) => {
		dropImages.current?.(files, place);
		if (place === "drawer") setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
	}), [taskId]);
	const stopTurn = useRef<(() => void) | null>(null);
	const viewRef = useRef<HTMLElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const replyComments = useReplyComments({ projectId, taskId, review, scrollRef, composerInput });
	// The clock's start when no turn-stats arrived for the running turn (never, in practice): when the view mounted.
	const clockFallback = useRef(performance.now()).current;
	const [stuck, setStuck] = useState(true);
	const stuckRef = useRef(true);
	stuckRef.current = stuck;
	const lastScrollTop = useRef(0);
	const [announcement, setAnnouncement] = useState("");

	// An edit's turn hides the message it replaces and everything after it, until the new branch is read back.
	const replaces = live?.replaces;
	const messages = useMemo(() => {
		const transcript = stored ?? [];
		const cut = replaces ? transcript.findIndex((message) => message.id === replaces) : -1;
		return cut >= 0 ? transcript.slice(0, cut) : transcript;
	}, [stored, replaces]);
	const [editing, setEditing] = useState<HarnessEdit | null>(null);
	// The user's own prompts for ↑/↓ in the composer, the running turn's first: other chats and agents never join.
	const history = useMemo(
		() => promptHistory(messages, live && { runId: live.runId, prompt: live.prompt, parts: live.parts, compact: live.compact, steers: live.steers }),
		[messages, live?.runId, live?.prompt, live?.parts, live?.compact, live?.steers],
	);
	// Escape stops this chat's turn when focus is in it, or rests on the page after a click in it.
	const escapeStops = useRef(false);
	const clickedInside = useRef(false);
	useEffect(() => {
		const onPointer = (e: globalThis.PointerEvent) => {
			clickedInside.current = !!viewRef.current?.contains(e.target as Node | null);
		};
		const onKey = (e: globalThis.KeyboardEvent) => {
			const view = viewRef.current;
			const target = e.target as Node | null;
			const here = !!view && (view.contains(target) || ((target === document.body || target === document.documentElement) && clickedInside.current && view.isConnected));
			if (!here || !escapeStops.current || !isStopEscape(e, composerInput.current)) return;
			e.preventDefault();
			e.stopPropagation();
			stopTurn.current?.();
		};
		document.addEventListener("pointerdown", onPointer, true);
		window.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("pointerdown", onPointer, true);
			window.removeEventListener("keydown", onKey);
		};
	}, []);
	// When each run began, as the host's ledger says; a run started since the last read, from its push.
	// How stored messages are told apart by run (`run-scope.ts`).
	const pushedStarts = useRef(new Map<string, string>()).current;
	if (live?.startedAt !== undefined && !pushedStarts.has(live.runId)) {
		pushedStarts.set(live.runId, live.startedAt);
		if (pushedStarts.size > MAX_RUN_STARTS) pushedStarts.delete(pushedStarts.keys().next().value as string);
	}
	const ledgerStarts = state.status === "ready" ? state.conversation.runStarts : undefined;
	const runStarts = useMemo(() => new Map([...pushedStarts, ...Object.entries(ledgerStarts ?? {})]), [pushedStarts, ledgerStarts, live?.runId]);
	// pi stores a message with its tool calls at its end, before the first starts: a view that opened in between
	// already shows those calls from the transcript, so their live starts add nothing (review 2571 W1). Only this
	// run's messages count: a provider may repeat a call id from an earlier turn (review 2687 W2).
	const liveRunId = live?.runId ?? null;
	const storedToolIds = useMemo(() => (liveRunId ? new Set(runCallMessages(messages, liveRunId, runStarts).keys()) : new Set<string>()), [messages, liveRunId, runStarts]);
	// A prompt of images or pastes only has no text, and is still a prompt this window knows.
	const livePrompt = live?.prompt || live?.images || live?.parts?.length ? live : null;
	const closedList = state.status === "ready" ? state.conversation.closedQuestions : undefined;
	const closedQuestions = useMemo(() => new Map((closedList ?? []).map((closed) => [closed.toolCallId, closed])), [closedList]);
	const { answers, folded, liveFolded } = useMemo(
		() => questionAnswers(messages, livePrompt && { text: livePrompt.prompt, parts: livePrompt.parts, images: livePrompt.images, at: livePrompt.startedAt, aside: livePrompt.question !== undefined }, closedQuestions),
		[messages, livePrompt?.prompt, livePrompt?.parts, livePrompt?.images, livePrompt?.startedAt, livePrompt?.question, closedQuestions],
	);
	const dividers = useMemo(() => modelDividers(messages), [messages]);
	const runAccounts = state.status === "ready" ? state.conversation.runAccounts : undefined;
	const accountSwitches = useMemo(() => accountDividers(messages, runStarts, runAccounts), [messages, runStarts, runAccounts]);
	// A reply on another account or model starts its own step group, under its divider.
	const switches = useMemo(() => new Map([...dividers, ...accountSwitches]), [dividers, accountSwitches]);
	const merged = useMemo(() => mergedToolSteps(messages, folded, switches), [messages, folded, switches]);
	const liveTurn = useMemo(
		() => live && { ...live, blocks: live.blocks.filter((block) => block.kind !== "tool" || !storedToolIds.has(block.id)) },
		[live, storedToolIds],
	);
	// A steer the turn took in splits its blocks: what streamed before it, the user's row, then what came after.
	const liveSegments = useMemo(() => {
		if (!live) return [];
		const unstored = (blocks: HarnessLiveBlock[]) => blocks.filter((block) => block.kind !== "tool" || !storedToolIds.has(block.id));
		const segments: { blocks: HarnessLiveBlock[]; steer?: HarnessLiveSteer }[] = [];
		let from = 0;
		for (const steer of live.steers ?? []) {
			segments.push({ blocks: unstored(live.blocks.slice(from, steer.after)), steer });
			from = steer.after;
		}
		segments.push({ blocks: unstored(live.blocks.slice(from)) });
		return segments;
	}, [live, storedToolIds]);

	// The window's own copy of a sent run's images is only for the prompt row before the session stores it.
	useEffect(() => {
		if (!liveRunId) forgetSentImages(taskId);
	}, [taskId, liveRunId, stored]);

	const latestRunId = useRef(liveRunId);
	latestRunId.current = liveRunId;
	const [openTools, setOpenTools] = useState<ReadonlySet<string>>(() => new Set());
	const [stepChoices, setStepChoices] = useState<ReadonlyMap<string, ToolStepChoice>>(() => new Map());
	const stepChoiceOrder = useRef(0);
	// On each transcript read, a row opened (in place or as a tab) while its run streamed moves to where that run
	// stored its call, and a tab of a run that ended unstored stops spinning. Before paint: no frame shows it closed.
	// Only a read counts: the loading render after a task switch has no transcript, and a run's push is no read.
	useLayoutEffect(() => {
		if (stored === null) return;
		const byRun = new Map<string, Map<string, string>>();
		const storedMessageOf = (runId: string, callId: string) => {
			let calls = byRun.get(runId);
			if (!calls) byRun.set(runId, (calls = runCallMessages(messages, runId, runStarts)));
			return calls.get(callId);
		};
		carryLiveItemTabs(taskId, storedMessageOf);
		settleLiveItemTabs(taskId, latestRunId.current);
		setOpenTools((current) => {
			const carried = [...current].map((key) => storedItemIdOf(key, storedMessageOf) ?? key);
			return carried.some((key) => !current.has(key)) ? new Set(carried) : current;
		});
		setStepChoices((current) => {
			const carried = [...current].map(([key, choice]) => [storedItemIdOf(key, storedMessageOf) ?? key, choice] as const);
			return carried.some(([key]) => !current.has(key)) ? new Map(carried) : current;
		});
	}, [taskId, stored]);
	const openToolsValue = useMemo<OpenTools>(
		() => ({
			open: openTools,
			toggle: (id) =>
				setOpenTools((current) => {
					const next = new Set(current);
					if (!next.delete(id)) next.add(id);
					return next;
				}),
		}),
		[openTools],
	);
	const stepChoicesValue = useMemo<ToolStepChoices>(
		() => ({
			choices: stepChoices,
			choose: (itemIds, open) => {
				const order = ++stepChoiceOrder.current;
				setStepChoices((current) => new Map([...current, ...itemIds.map((id) => [id, { open, order }] as const)]));
			},
		}),
		[stepChoices],
	);
	useLayoutEffect(() => {
		const el = scrollRef.current;
		if (el && stuck) el.scrollTop = el.scrollHeight;
	}, [messages.length, live, tools, ended, stuck]);

	useEffect(() => {
		if (!ended) return;
		setAnnouncement(ended.outcome === "settled" ? t("harness.replyFinished") : ended.outcome === "aborted" ? t("harness.turnStopped") : t("harness.turnFailed", { error: ended.error ?? ended.outcome }));
	}, [ended, t]);

	// The summary's wait ends out of sight of a screen reader: say it is ready (a failure announces itself as an alert).
	const handoffState = state.status === "ready" ? (state.conversation.handoff?.state ?? null) : null;
	const handoffWas = useRef(handoffState);
	useEffect(() => {
		if (handoffWas.current === "preparing" && (handoffState === "ready" || handoffState === "partial")) setAnnouncement(t("harness.handoffReadyAnnounce"));
		handoffWas.current = handoffState;
	}, [handoffState, t]);

	// A question the agent waits on is announced once, so a screen-reader user hears why the turn stopped (review 2576 N5).
	const waitingQuestion = state.status === "ready" && state.conversation.runningRunId === null && !live ? state.conversation.question : null;
	const waitingQuestionId = waitingQuestion?.toolCallId ?? null;
	const waitingQuestionText = waitingQuestion?.question ?? "";
	useEffect(() => {
		if (waitingQuestionId) setAnnouncement(t("harness.questionAnnounce", { question: waitingQuestionText }));
	}, [waitingQuestionId, waitingQuestionText, t]);
	const shownApproval = state.status === "ready" ? state.conversation.approval : null;
	// A live confirm's calls may still run under their own ids; only a parked or decided batch is held.
	const heldIds = useMemo(() => {
		const ids = new Set<string>();
		for (const message of messages) if (message.role === "approval") for (const id of message.parked) ids.add(id);
		if (shownApproval && !shownApproval.live) for (const call of shownApproval.calls) ids.add(call.toolCallId);
		return ids;
	}, [messages, shownApproval]);
	// Failed calls a later call of their turn redid and that worked: their step says "then fixed".
	const lastFixed = useRef<ReadonlySet<string>>(new Set());
	const fixedIds = useMemo(() => {
		function* outcomes(): Generator<CallOutcome | null> {
			for (const message of messages) {
				if (message.role === "user") yield null;
				if (message.role !== "assistant") continue;
				for (const block of message.blocks) if (block.kind === "tool") yield { id: block.id, name: block.name, args: block.args, result: shownResult(block.result ?? tools[block.id]?.result, heldIds.has(block.id)) };
			}
			if (livePrompt) yield null;
			for (const block of liveTurn?.blocks ?? []) if (block.kind === "tool") yield { id: block.id, name: block.name, args: block.args, result: shownResult(tools[block.id]?.result, heldIds.has(block.id)) };
		}
		const next = fixedCalls(outcomes());
		// Each progress push renews `tools`: an unchanged set keeps its identity, so no step re-renders for it.
		const same = next.size === lastFixed.current.size && [...next].every((id) => lastFixed.current.has(id));
		if (!same) lastFixed.current = next;
		return lastFixed.current;
	}, [messages, liveTurn, livePrompt, tools, heldIds]);
	// The calls of the approval the dock shows, by the dock's own rule: a parked batch a newer version left behind waits for nothing (review 2727 W1).
	const readyConversation = state.status === "ready" ? state.conversation : null;
	const runningNow = readyConversation ? runningRunIdOf(readyConversation, live) : null;
	const dockedApproval = shownApproval && !shownApproval.expired && (shownApproval.live ? runningNow !== null : runningNow === null && !readyConversation?.newerVersion) ? shownApproval : null;
	const waitingKey = dockedApproval ? dockedApproval.calls.map((call) => call.toolCallId).join("\n") : "";
	const waitingIds = useMemo(() => new Set(waitingKey ? waitingKey.split("\n") : []), [waitingKey]);
	// A parked batch once the turn ended, or the running turn's live confirm (H4b-2b).
	const waitingApproval = shownApproval?.live || (state.status === "ready" && state.conversation.runningRunId === null && !live) ? shownApproval : null;
	const waitingApprovalId = waitingApproval && !waitingApproval.expired ? `${waitingApproval.parkedAt}:${waitingApproval.calls[0]?.toolCallId ?? ""}` : null;
	const waitingApprovalCall = waitingApproval?.calls.find((call) => call.gated)?.summary ?? waitingApproval?.calls[0]?.summary ?? "";
	useEffect(() => {
		if (waitingApprovalId) setAnnouncement(t("harness.approvalAnnounce", { call: waitingApprovalCall }));
	}, [waitingApprovalId, waitingApprovalCall, t]);

	// Content that grows after a render (Markdown finishing a block, an image loading) never scrolls up: only
	// the reader moving up lets go of the bottom, and reaching it again holds on.
	const onScroll = () => {
		const el = scrollRef.current;
		if (!el) return;
		if (el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX) setStuck(true);
		else if (el.scrollTop < lastScrollTop.current) setStuck(false);
		lastScrollTop.current = el.scrollTop;
	};

	const observer = useRef<ResizeObserver | null>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const followContent = useCallback((content: HTMLDivElement | null) => {
		observer.current?.disconnect();
		observer.current = null;
		contentRef.current = content;
		if (!content) return;
		observer.current = new ResizeObserver(() => {
			const el = scrollRef.current;
			if (!el || !el.clientHeight) return;
			if (stuckRef.current) el.scrollTop = el.scrollHeight;
			// A wider layout can fit the whole reply without firing a scroll event.
			else if (el.scrollHeight <= el.clientHeight) setStuck(true);
		});
		observer.current.observe(content);
		if (content.parentElement) observer.current.observe(content.parentElement);
	}, []);

	// A new text size reflows every row: a reader up in the history keeps their line (the bottom follows itself).
	// Measured while rendering, the one moment the DOM still shows the old size.
	const textScale = useChatTextScale();
	const shownScale = useRef(textScale);
	const readingAnchor = useRef<ReadingAnchor | null>(null);
	if (textScale !== shownScale.current && !readingAnchor.current && !stuckRef.current && scrollRef.current && contentRef.current) {
		readingAnchor.current = captureReadingAnchor(scrollRef.current, contentRef.current);
	}
	useLayoutEffect(() => {
		if (textScale === shownScale.current) return;
		shownScale.current = textScale;
		const anchor = readingAnchor.current;
		readingAnchor.current = null;
		if (anchor && scrollRef.current) restoreReadingAnchor(scrollRef.current, anchor);
	}, [textScale]);

	const jumpToLatest = () => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
		setStuck(true);
	};

	// The newest turn's end, still said after a reopen: one that never sent its prompt gives its window the text back
	// (review 2595 W1), and one an agent extension failed keeps its Disable (review 2594 W4). Memoized: the composer's
	// restore effect depends on it, and a stream of deltas must not re-run it (review 2595 D-N1).
	const conversationNow = state.status === "ready" ? state.conversation : null;
	const idle = conversationNow !== null && runningRunIdOf(conversationNow, live) === null;
	const unsent = idle ? conversationNow.unsentTurn : null;
	const failed = idle ? conversationNow.extensionFailure : null;
	const shownEnd = useMemo((): HarnessTurnEnd | null => {
		if (ended) return ended;
		const lastRun = unsent ?? (failed ? { runId: failed.runId, outcome: "error", error: failed.error } : null);
		if (!lastRun) return null;
		const failedHere = failed && failed.runId === lastRun.runId ? failed : null;
		return {
			runId: lastRun.runId,
			outcome: lastRun.outcome,
			error: failedHere ? failedHere.error : lastRun.error,
			...(unsent ? { notRun: true } : {}),
			...(failedHere ? { extension: { id: failedHere.id, name: failedHere.name } } : {}),
		};
	}, [ended, unsent, failed]);

	// Each ended turn's reply as Markdown, keyed by its last message: joined once per transcript, not per streamed delta.
	const replyCopies = useMemo(() => {
		const copies = new Map<number, string>();
		for (const [end, indices] of replyTurns(messages, runStarts, runningNow)) {
			const text = turnMarkdown(messages, indices);
			if (text) copies.set(end, text);
		}
		return copies;
	}, [messages, runStarts, runningNow]);

	if (state.status === "loading") {
		return (
			<section data-testid="harness-conversation-view" className="flex h-full w-full items-center justify-center bg-base text-xs text-fg-muted" aria-busy="true">
				{t("harness.loading")}
			</section>
		);
	}
	if (state.status === "failed") {
		return (
			<section data-testid="harness-conversation-view" className="dev3-ui flex h-full w-full flex-col items-center justify-center gap-2 bg-base px-6 text-center">
				<p role="alert" className="max-w-sm text-sm text-danger text-pretty">
					{t("harness.loadFailed", { error: state.error })}
				</p>
				<button type="button" onClick={() => void reload()} className="text-sm">
					{t("harness.retry")}
				</button>
			</section>
		);
	}

	const { composer, newerVersion, handoff } = state.conversation;
	const running = runningRunIdOf(state.conversation, live);
	// The host's own record of the question, not one read from the transcript. A turn sent beside it keeps it waiting:
	// its start says so, and a view opened onto that turn reads it from the host. Any other turn takes it away.
	const runningQuestion = live?.runId === running ? (live?.question ?? null) : state.conversation.runningRunId === running ? state.conversation.question : null;
	const pendingQuestion = newerVersion ? null : running === null ? state.conversation.question : runningQuestion;
	// The host's record of the parked batch (H4b-2a), with its expiry checked on the host.
	const pendingApproval = running === null && !newerVersion && !state.conversation.approval?.live ? state.conversation.approval : null;
	// The running turn waits for the user before a call that can change things (H4b-2b).
	const liveApproval = running !== null && state.conversation.approval?.live ? state.conversation.approval : null;
	// Opened onto a running turn: its earlier messages are stored, and a tool after its prompt may still run.
	const lastPrompt = messages.map((message) => message.role).lastIndexOf("user");
	const storedToolsRun = running !== null && live !== null && !livePrompt;
	const openStoredTools = storedToolsRun
		? messages
				.slice(lastPrompt + 1)
				.flatMap((message) => (message.role === "assistant" ? message.blocks : []))
				.filter((block) => block.kind === "tool" && !block.result && !tools[block.id]?.result)
		: [];
	const lastOpen = openStoredTools[openStoredTools.length - 1];
	const runningStoredTool = lastOpen?.kind === "tool" ? lastOpen.name : null;
	const activity = liveTurn ? activityOf(liveTurn, tools, runningStoredTool, storedToolsRun) : null;
	const turnClock = liveTurn && liveStats?.runId === liveTurn.runId ? liveStats : null;
	const phase = turnClock?.stats?.phase;
	const activityLabel = liveTurn?.compact
		? t("harness.compacting")
		: phase?.kind === "retrying"
				? t("harness.activityRetrying", { attempt: String(phase.attempt), max: String(phase.maxAttempts), seconds: String(Math.ceil(phase.delayMs / 1000)) })
				: phase?.kind === "compacting"
					? t("harness.activityCompactingContext")
					: activity === null || activity === "working"
						? t("harness.working")
						: activity === "starting"
							? t("harness.activityStarting")
							: activity === "thinking"
								? t("harness.activityThinking")
								: activity === "writing"
									? t("harness.activityWriting")
									: "tools" in activity
										? t.plural("harness.activityTools", activity.tools)
										: t("harness.activityTool", { tool: activity.tool });
	// The run's ended turns, each footed under its last message; the newest shows its footer at rest.
	const turnEnds = runLastMessages(messages, runStarts, running);
	const runStats = state.conversation.runStats;
	const newestEnded = [...turnEnds.values()].filter((runId) => runStats[runId]).sort((a, b) => ((runStarts.get(a) ?? "") < (runStarts.get(b) ?? "") ? 1 : -1))[0] ?? null;
	const lastMessage = messages[messages.length - 1];
	const recovery = idle && !newerVersion ? state.conversation.recovery : undefined;
	const preview = recovery?.preview;
	const empty = messages.length === 0 && !live && !recovery && !handoff && !chat?.continuationError;
	// A chat with nothing in it yet shows its summary's wait or failure where the conversation will be, not in a corner.
	const handoffAlone = !!handoff && messages.length === 0 && !live && !recovery && (handoff.state === "preparing" || handoff.state === "failed" || !handoff.summary);
	if (handoff?.state === "preparing" && chat?.promoteOnHandoff) migratedChats.add(taskId);
	const migrating = migratedChats.has(taskId);
	const model = composer.choice?.model ? `${composer.choice.model.provider}/${composer.choice.model.id}` : t("harness.modelDefault");
	// Only while idle, nothing waits for a decision, and the message is shown as its own bubble.
	const editableId = running === null && !newerVersion && !hibernated && composer.choice && !state.conversation.approval ? editableMessageId(messages) : null;
	const editableIndex = editableId ? messages.findIndex((message) => message.id === editableId) : -1;
	const editable = editableIndex >= 0 && !folded.has(editableIndex) ? (messages[editableIndex] as Extract<HarnessTranscriptMessage, { role: "user" }>) : null;
	const editablePastes = editable?.parts?.filter(isPastedPart);
	const startEdit = editable ? () => setEditing({ entryId: editable.id, text: editable.text, ...(editable.images ? { images: editable.images } : {}), ...(editablePastes?.length ? { pastes: editablePastes } : {}) }) : undefined;
	// Only while its message can still be edited: a turn that started meanwhile ends the edit (W3).
	const activeEdit = editing && editing.entryId === editable?.id ? editing : null;
	// A question or an approval waiting inside the run is the user's to answer: Escape never throws it away.
	escapeStops.current = running !== null && !runningQuestion && !liveApproval;
	const decisions: DockedDecision[] = [
		...(dockedApproval ? [{ key: APPROVAL_DECISION, label: t(dockedApproval.calls.length === 1 ? "harness.approvalHeadingOne" : "harness.approvalHeading"), card: <ApprovalCard approval={dockedApproval} onDecide={decideApproval} docked /> }] : []),
		...(pendingQuestion
			? [{
					key: questionDecision(pendingQuestion.toolCallId),
					label: visibleApprovalText(pendingQuestion.question),
					card: <QuestionCard key={pendingQuestion.toolCallId} question={pendingQuestion} onAnswer={answerQuestion} onDismiss={dismissQuestion} busy={running !== null} queued={state.conversation.queuedAnswer?.toolCallId === pendingQuestion.toolCallId ? state.conversation.queuedAnswer.text : undefined} projectId={projectId} taskId={taskId} docked />,
				}]
			: []),
	];

	// In reading order: each row's gutter depends on the rows above it.
	const timeOf = gutterTimes();
	const speaker = gutterSpeakers();
	let joinedUntil = -1;
	const newestCopy = Math.max(-1, ...replyCopies.keys());
	// A row standing for several merged messages carries the copy of a turn that ends inside it.
	const replyCopy = (first: number, last: number) => {
		for (let index = last; index >= first; index--) {
			const text = replyCopies.get(index);
			if (text) return { copyText: text, copyResting: index === newestCopy };
		}
		return {};
	};
	const messageRows = messages.map((message, index) => {
		if (folded.has(index) || index <= joinedUntil) return null;
		// pi keeps failed attempts for accounting. A later reply or the current recovery notice supersedes them.
		const superseded = message.role === "assistant" && message.error && (messages[index + 1]?.role === "assistant" || (index > lastPrompt && (recovery || (running && !livePrompt))));
		if (superseded && message.role === "assistant" && message.blocks.length === 0) return null;
		const key = messageKey(message, index);
		if (message.role === "user") {
			speaker("you");
			return <UserMessage key={key} {...timeOf(message.at)} text={message.text} parts={message.parts} entryId={message.id} images={message.images} folds={message.folds} steered={message.steered} projectId={projectId} taskId={taskId} edited={message.edited} onEdit={message.id === editable?.id ? startEdit : undefined} editing={activeEdit?.entryId === message.id} />;
		}
		if (message.role === "approval") {
			return (
				<ItemScopeContext.Provider key={key} value={storedItemScope(message.id)}>
					<StreamRow {...timeOf(message.at)}>
						<ApprovalRecord decision={message.decision} blocks={message.blocks} projectId={projectId} taskId={taskId} />
					</StreamRow>
				</ItemScopeContext.Provider>
			);
		}
		if (message.role === "crash-continuation") {
			return (
				<StreamRow key={key} {...timeOf(message.at)} glyph={speaker("dev3")}>
					<h3 className="text-sm text-fg-2">{t("harness.crashContinuation")}</h3>
				</StreamRow>
			);
		}
		if (message.role === "compaction") {
			speaker(null);
			return <CompactionDivider key={key} tokensBefore={message.tokensBefore} />;
		}
		const run = merged.get(index);
		if (run) joinedUntil = run.last;
		const blocks = run?.blocks ?? message.blocks;
		const waitsHere = pendingApproval && blocks.some((block) => block.kind === "tool" && block.id === pendingApproval.calls[0]?.toolCallId);
		return (
			<ItemScopeContext.Provider key={key} value={storedItemScope(message.id)}>
				{switches.has(index) && (
					<div className="flex items-center gap-3 text-xs text-fg-muted" data-testid="harness-model-divider">
						<span aria-hidden className="h-px flex-1 bg-edge" />
						{accountSwitches.has(index) && (
							<span data-testid="harness-account-divider">
								{t("harness.accountChanged")} <span className="streamer-private">{accountSwitches.get(index)}</span>
							</span>
						)}
						{accountSwitches.has(index) && dividers.has(index) && <span aria-hidden>·</span>}
						{dividers.has(index) && <span>{t("harness.modelChanged", { model: dividers.get(index) as string })}</span>}
						<span aria-hidden className="h-px flex-1 bg-edge" />
					</div>
				)}
				<ToolAbortRunContext.Provider value={storedToolsRun && index > lastPrompt ? running : null}>
				<AgentMessage
					blocks={blocks}
					scopes={run?.scopes}
					batches={run?.batches}
					tools={tools}
					toolsRun={storedToolsRun && index > lastPrompt}
					heldIds={heldIds}
					waitingIds={waitingIds}
					error={superseded ? undefined : message.error}
					stopped={message.stopped}
					dropped={message.dropped}
					pendingQuestion={pendingQuestion}
					closedQuestions={closedQuestions}
					questionAnswer={answers.get(index)?.text}
					questionAnsweredAt={answers.get(index)?.at}
					{...timeOf(message.at)}
					glyph={speaker("agent")}
					projectId={projectId}
					taskId={taskId}
					turnStats={turnEnds.has(index) ? runStats[turnEnds.get(index) as string] : undefined}
					newestTurn={turnEnds.get(index) === newestEnded}
					mcpProblems={turnEnds.has(index) ? state.conversation.runMcp?.[turnEnds.get(index) as string] : undefined}
					{...replyCopy(index, run?.last ?? index)}
				/>
				</ToolAbortRunContext.Provider>
				{waitsHere && pendingApproval.expired && <StreamRow><ApprovalCard approval={pendingApproval} onDecide={decideApproval} /></StreamRow>}
			</ItemScopeContext.Provider>
		);
	});
	const streamRows = groupTopics(messages, messageRows);
	const showLivePrompt = livePrompt !== null && !liveFolded;
	const livePromptTime = showLivePrompt ? timeOf(live?.startedAt) : null;
	if (showLivePrompt) speaker("you");
	const liveRows = liveTurn
		? liveSegments.flatMap((segment, index) => {
				const last = index === liveSegments.length - 1;
				const rows: ReactNode[] = [];
				if (segment.blocks.length > 0)
					rows.push(
						<ItemScopeContext.Provider key={`live:${index}`} value={liveItemScope(liveTurn.runId)}>
							<ToolAbortRunContext.Provider value={liveTurn.runId}>
								<AgentMessage blocks={segment.blocks} tools={tools} toolsRun heldIds={heldIds} waitingIds={waitingIds} projectId={projectId} taskId={taskId} streaming={last && liveTurn.open} glyph={speaker("agent")} />
							</ToolAbortRunContext.Provider>
						</ItemScopeContext.Provider>,
					);
				if (segment.steer) {
					speaker("you");
					rows.push(<UserMessage key={`steer:${segment.steer.id}`} {...timeOf(segment.steer.at)} text={segment.steer.prompt} parts={segment.steer.parts} imageCount={segment.steer.images} pendingInbox={segment.steer.id} steered projectId={projectId} taskId={taskId} />);
				}
				return rows;
			})
		: [];

	return (
		<section
			ref={viewRef}
			data-testid="harness-conversation-view"
			data-conversation={`${projectId}/${taskId}`}
			aria-label={t("harness.conversationLabel")}
			className="harness-chat relative flex h-full w-full min-h-0 flex-col bg-base"
			// Images dropped on the stream go to the composer's tray: never the browser opening the file.
			onDragOver={(e) => hasFiles(e.dataTransfer) && e.preventDefault()}
			onDrop={(e) => {
				if (!hasFiles(e.dataTransfer)) return;
				e.preventDefault();
				dropImages.current?.(filesOf(e.dataTransfer.files));
			}}
		>
			<div className="relative min-h-0 flex-1">
				<div ref={scrollRef} onScroll={onScroll} className="absolute inset-0 overflow-y-auto" data-testid="harness-transcript">
					<OpenToolsContext.Provider value={openToolsValue}>
					<FixedToolsContext.Provider value={fixedIds}>
					<ToolStepChoicesContext.Provider value={stepChoicesValue}>
					{empty ? (
						<div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
							<h2 className="text-sm font-medium text-fg-2 text-balance">{t("harness.emptyTitle")}</h2>
							{composer.choice && <p className="max-w-sm text-xs text-fg-muted text-pretty">{t("harness.emptyBody", { model })}</p>}
							{/* The first message is the likeliest to be refused before it runs: its reason shows here too (review 2595 W2). */}
							{shownEnd && <div className="mt-3"><TurnEndLine end={shownEnd} /></div>}
						</div>
					) : handoffAlone && handoff ? (
						handoff.state === "preparing"
							? <HandoffProgress conversationKey={taskId} handoff={handoff} migrating={migrating} source={handoffSource} />
							: <HandoffFailed handoff={handoff} migrating={migrating} />
					) : (
						// The stream rows' container (StreamRow). Its size containment also makes it the containing block of fixed descendants: portal a popover.
						<div ref={followContent} className={`${HARNESS_COLUMN} harness-stream flex flex-col gap-5 py-5 [container-type:inline-size]`} style={chatTextScaleStyle(textScale)} data-testid="harness-stream">
							{handoff && (
								<ConversationHandoff handoff={handoff} onToggle={(open) => {
									const el = scrollRef.current;
									if (!el) return;
									if (open) el.scrollTop = 0;
									setStuck(el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_PX);
								}} />
							)}
							{chat?.continuationError && <p role="alert" className="text-sm text-danger">{t("harness.continuationFailed")}</p>}
							{state.conversation.truncated && (
								<p className="text-center text-xs text-fg-muted" data-testid="harness-older-hidden">
									{t("harness.olderHidden")}
								</p>
							)}
							{streamRows}
							{preview && <UserMessage {...timeOf(preview.at)} text={preview.text} parts={preview.parts} imageCount={preview.images} projectId={projectId} taskId={taskId} />}
							{live && showLivePrompt && <UserMessage {...livePromptTime} text={live.prompt} parts={live.parts} sentImages={sentImagesOf(taskId, live.runId)} imageCount={live.images} pendingRun={live.runId} projectId={projectId} taskId={taskId} />}
							{liveRows}
							{liveApproval?.expired && <StreamRow><ApprovalCard approval={liveApproval} onDecide={decideApproval} /></StreamRow>}
							{activity && !liveApproval && (
								<StreamRow>
									<TurnStatus label={activityLabel} stats={turnClock?.stats ?? null} receivedAt={turnClock?.receivedAt ?? clockFallback} />
								</StreamRow>
							)}
							{recovery && (
								<StreamRow>
									<TurnRecovery
										key={recovery.runId}
										projectId={projectId}
										taskId={taskId}
										recovery={recovery}
										blocked={!!(hibernated || handoff?.state === "preparing" || activeEdit || pendingQuestion || pendingApproval)}
										signedIn={!!composer.account?.signedIn}
										refresh={reload}
										focusComposer={focusComposer}
									/>
								</StreamRow>
							)}
							{!recovery && !live && shownEnd && !(shownEnd.outcome === "aborted" && lastMessage?.role === "assistant" && lastMessage.stopped) && (
								<StreamRow>
									<TurnEndLine end={shownEnd} />
								</StreamRow>
							)}
							{decisions.length > 0 && <StreamRow><DecisionMarker taskId={taskId} count={decisions.length} /></StreamRow>}
						</div>
					)}
					</ToolStepChoicesContext.Provider>
					</FixedToolsContext.Provider>
					</OpenToolsContext.Provider>
					{replyComments.menu}
				</div>
				{!stuck && !empty && !handoffAlone && (
					<div className="dev3-ui absolute bottom-3 left-1/2 -translate-x-1/2">
						<button type="button" onClick={jumpToLatest} className="rounded-full px-3 py-1 text-xs shadow-lg" data-testid="harness-jump-latest">
							{t("harness.jumpToLatest")}
						</button>
					</div>
				)}
			</div>
			<p className="sr-only" aria-live="polite">
				{announcement}
			</p>
			{replyComments.dock}
			<DecisionDock taskId={taskId} decisions={decisions} onEmpty={focusComposer} />
			<HarnessComposer
				handoffPending={handoff?.state === "preparing"}
				handoffFailed={handoff?.state === "failed" || !!chat?.continuationError}
				inputRef={composerInput}
				projectId={projectId}
				taskId={taskId}
				composer={composer}
				queue={state.conversation.queue}
				runningRunId={running}
				newerVersion={newerVersion}
				questionPending={pendingQuestion !== null && running === null}
				approvalPending={pendingApproval !== null && !pendingApproval.expired}
				lastEnd={shownEnd?.notRun && (running || recovery) ? null : shownEnd}
				hibernated={hibernated}
				onWake={onWake}
				onMode={setMode}
				onModel={setModel}
				onThinkingLevel={setThinkingLevel}
				onAccount={setAccount}
				navigate={navigate}
				editing={activeEdit}
				onEditLast={startEdit}
				onEditEnd={() => setEditing(null)}
				dropRef={dropImages}
				stopRef={stopTurn}
				history={history}
			/>
		</section>
	);
}

