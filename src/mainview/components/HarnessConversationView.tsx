import type { ChatExtensionFault } from "../../shared/extension-faults";
import { ExtensionFaults } from "../harness/ExtensionFaults";
import "../harness/conversation.css";
import { type AnswerActions, AnswerActionsContext, answerOpening, AnswerTopics } from "../harness/AnswerTopics";
import type { HarnessAnswerTopic } from "../../shared/harness-answer-topics";
import "../harness/timeline.css";
import { Fragment, type KeyboardEvent, memo, type ReactNode, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { commandName } from "../../shared/background-command";
import { answerWithoutNote, editableMessageId, isPastedPart, MAX_RUN_STARTS, type HarnessActiveSubagent, type HarnessComposerAccount, type HarnessCommandPart, type HarnessCommandsRunningPart, type HarnessAgentMessagePart, type HarnessApprovalBinding, type HarnessBlock, type HarnessBlockFold, type HarnessMessageImage, type HarnessPastedPart, type HarnessQuestion, type HarnessQuestionPart, type HarnessSettledQuestion, type HarnessSubagentPart, type HarnessSubagentRestartPart, type HarnessSubagentWaitsPart, type HarnessTextPart, type HarnessToolResult, type HarnessTopicFold, type HarnessTurnStats, type HarnessTranscriptMessage, type HarnessUserPart } from "../../shared/harness-conversation";
import { HarnessIcon } from "../harness/HarnessIcon";
import { ApprovalCard, approvalHeading, ApprovalRecord } from "../harness/HarnessApproval";
import { CopyButton, type OpenTools, OpenToolsContext, type ToolState } from "../harness/HarnessBlocks";
import { replyTurns, turnMarkdown } from "../../shared/harness-reply-markdown";
import { replyBlocked, type ReplyChat, ReplyChatContext } from "../harness-slots/reply";
import { ToolCardChain } from "../harness-slots/tool-renderers";
import { ToolAbortRunContext } from "../harness/AbortToolButton";
import { RestartedSubagentsContext } from "../harness/RestartSubagentButton";
import { activeSubagentItem, subagentEndWord, SubagentResultCard, subagentResultItem } from "../harness/SubagentCard";
import { CommandResultCard, CommandsRunningRow, useCommandEndWords } from "../harness/BackgroundCommands";
import { SubagentStrip } from "../harness/SubagentStrip";
import { DeliveryUnknownError, sendOnce } from "../harness/send-delivery";
import { joinSubagents } from "../harness/subagent-live";
import { useLastSeenMarker } from "../harness/last-seen";
import { runCallMessages, runLastMessages } from "../harness/run-scope";
import { isStopEscape, promptHistory } from "../harness/composer-keys";
import { isKeyInChat } from "../harness/key-in-chat";
import { WaitingLine, waitingCardText } from "../harness/WaitingLine";
import { decideTaskApproval, useTaskApprovals } from "../harness/task-approvals";
import { registerCardReveal, useSeenCards, useWaitingCards } from "../harness/waiting-cards";
import { useWaitingCardReveal } from "../harness/useWaitingCardReveal";
import { TurnFooter, TurnStatus } from "../harness/TurnStatus";
import { visibleApprovalText } from "../../shared/visible-text";
import { APPROVAL_DECISION, taskApprovalDecision, AWAY_TAB, DECIDED_TAB, HELD_TAB, type DockedAside, DecisionDock, DecisionIcon, DecisionMarker, type DockedDecision, PAYMENT_DECISION, questionDecision, KIND_PROPOSAL_DECISION, SUBAGENT_SETUP_DECISION } from "../harness/DecisionDock";
import { carryLiveItemTabs, childItemId, ItemScopeContext, itemPanelId, publishHarnessItem, liveItemScope, messageIdOf, scopedItemId, settleLiveItemTabs, storedItemIdOf, storedItemScope } from "../harness/item-tabs";
import { useComposerEntryFocus } from "../harness/composer-entry-focus";
import { useRestartWait } from "../hooks/useRestartWait";
import { harnessConversationKey, harnessOwnerTaskId, type HarnessChat } from "../../shared/harness-chats";
import { ConversationHandoff, HandoffFailed, HandoffProgress } from "../harness/ConversationHandoff";
import HarnessComposer from "../harness/HarnessComposer";
import { UserText } from "../harness/UserText";
import { blockEntryIds, type HarnessLiveBlock, type HarnessLiveSteer, type HarnessLiveTurn, type HarnessToolLive, type HarnessTurnEnd, runningRunIdOf, useHarnessConversation } from "../harness/useHarnessConversation";
import { type TranslationKey, useLocale, useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { clockMinute, gutterSpeakers, gutterTimes, type RowGlyph, StreamRow } from "../harness/StreamRow";
import { useOpenMemory } from "../harness/open-memory";
import { CHOICE_SUFFIX, FixedToolsContext, type RunStep, RunStory, type StepChoices, StepChoicesContext, type StoryPlace, StoryPlaceContext } from "../harness/RunStory";
import { type CallOutcome, fixedCalls } from "../harness/tool-outcome";
import { TaskRefScopeContext, TaskRefText } from "./TaskRefText";
import { formatTaskRefFor, plainRefs } from "../../shared/task-refs";
import type { Route } from "../state";
import { openMcpSettings } from "../harness/mcp-settings";
import type { HarnessMcpProblem } from "../../shared/harness-mcp";
import { HarnessReplyMarkdown } from "./pr-review/markdown";
import { HarnessAccountsContext, harnessAccountText, RunAccountName } from "../harness/HarnessAccountName";
import { accountDividers, modelDividers } from "../harness/model-dividers";
import { modelKey } from "../harness/model-routes";
import { LimitWaitNote } from "../harness/LimitWaitNote";
import { RetryWait } from "../harness/RetryWait";
import { TurnRecovery } from "../harness/TurnRecovery";
import { failureText } from "../harness/provider-failure";
import { TOUCH_TARGET } from "../harness/touch-target";
import type { HarnessEdit } from "../harness/HarnessComposer";
import { formatTokens } from "../harness/composer-commands";
import { filesOf, forgetSentImages, hasFiles, sentImagesOf } from "../harness/composer-images";
import { registerStrayDrop, type StrayDropPlace } from "../harness/stray-drop";
import { setTaskDockDrawerOpen } from "../task-panels/dock-store";
import { MessageAttachments } from "../harness/MessageAttachments";
import { IMAGE_GEN_TOOL } from "../../shared/image-gen";
import { closeAttachmentPreviewOf } from "../harness/AttachmentPreview";
import { closeExpandedChartOf } from "../harness/inline-charts/ExpandedChart";
import { HARNESS_COLUMN, HARNESS_MEASURE } from "../harness/column";
import { MessageFolds } from "../harness/MessageFolds";
import { ContextMarker } from "../harness/ContextMarker";
import { TopicFoldGroup } from "../harness/TopicFold";
import { TaskMediaContext, useTaskMedia } from "../harness/reply-media";
import { NewsQuote } from "../harness/NewsQuote";
import { useReplyComments } from "../harness/ReplyComments";
import { DiscussionTrace, flat, ThreadLine, useDiscussions } from "../harness/Discussions";
import { openTopic, registerTopicReveal, useCoordinatorQuestions } from "../harness/topic-store";
import { OpenableTopics, RecordedAnswerNote } from "../harness/RecordedAnswerNote";
import { forUser } from "../harness/decision-count";
import type { AwayListName } from "../../shared/harness-away";
import { type AwayTab, useAwayTab } from "../harness/away";
import { AWAY_TITLES, AwayCard, awayLine } from "../harness/AwayList";
import { AnsweredBy } from "../harness/QuestionHolder";
import { questionTopicKey } from "../harness/topics";
import { TopicsWaiting, useTopicsWaiting } from "../harness/TopicsWaiting";
import { CHAT_STRIP_CLEARANCE } from "./task-info-panel/TaskCompletionStrip";
import { useTaskStripOffer } from "../completion-offers";
import { rowsOf } from "../harness/chat-window-view";
import { anchorRanges } from "../harness/discussion-anchor";
import { discussionTranscript, onlyDiscussions, onShownReply, saysMore, withoutDiscussionCalls } from "../harness/discussion-turns";
import type { HarnessDiscussion, HarnessDiscussionAnchor } from "../../shared/harness-discussions";
import { CHAT_TEXT_ATTR } from "../harness/reply-selection";
import { CHAT_SEARCH_ATTR } from "../harness/chat-search-highlight";
import { ChatSearch, type OpenChatSearch } from "../harness/ChatSearch";
import type { ReviewComment } from "../../shared/review";
import { DEFAULT_PRIORITY, type SharedMediaLists, type Task } from "../../shared/types";
import { type Dev3Event, Dev3EventRow, eventGlyph } from "../harness/Dev3EventRows";
import { type CoordinatorJob, JOB_ROLE } from "../../shared/coordinator-jobs";
import { splitDev3Envelopes } from "../../shared/dev3-chat-envelopes";
import { chatTextScaleStyle, useChatTextScale } from "../harness/chat-text-size";
import { useTranscriptScroll } from "../harness/transcript-scroll";
import { type ChatView, type EdgeStatus, useChatWindow } from "../harness/useChatWindow";
import { markJumped, USER_WORDS_ATTR, useUserJump } from "../harness/user-jump";
import { UserJump } from "../harness/UserJump";
import type { HistorySide } from "../harness/chat-window";
import { PAGE_EDGE_ATTR } from "../harness/reading-anchor";
import { useSettingsReturn } from "../harness/settings-return";
import { DecisionSheetCard, SheetRecord } from "../harness/DecisionSheet";
import { PictureQuestionCard, PictureRecord } from "../harness/PictureQuestion";
import { answering, answerKey, answerWords, forgetClosedQuestions, type HarnessAnswerChoice, useAnswerWords, useQuestionActions } from "../harness/question-answer";
import { goOnAfterSignIn } from "../harness/BorrowedSignIn";
import { useHarnessSignIn } from "../harness/use-harness-sign-in";
import { JobCard, useCoordinatorJobs } from "../harness/JobCard";
import { WorkQuestion } from "../harness/WorkQuestion";
import { PaymentQuestionCard } from "../harness/PaymentQuestionCard";
import { SubagentKindProposalCard } from "../harness/SubagentKindProposalCard";
import { useKindProposals } from "../harness/subagent-kinds";
import { SubagentSetupCard } from "../harness/SubagentSetupCard";
import { useSubagentSetup } from "../harness/subagent-roles";
import { OptionButton } from "../harness/OptionText";
import { ANSWER_CONTROL, AnswerField, type QuestionCardProps, QuestionFrame, questionHeadingId, questionHintId, useQuestionHint } from "../harness/QuestionFrame";
import { ASK_USER_TOOL, askedQuestion, endsInWork, leadingWork, mergedRuns, NO_OPEN, NO_SETTLED, questionAnswers } from "../harness/transcript-rows";

interface HarnessConversationViewProps {
	/** The task's waiting completion offer, floated just above the composer. */
	completion?: ReactNode;
	chat?: HarnessChat;
	projectId: string;
	taskId: string;
	navigate: (route: Route) => void;
	/** The task is hibernated: the user's Send wakes it, and `onWake` wakes it without a message. */
	hibernated?: boolean;
	onWake?: () => Promise<void>;
	/** Terminal agents share the task; they stay stopped when this chat wakes it. */
	terminalAgents?: boolean;
	/** The task's review comments: those on reply text are written and sent from this view. */
	review?: ReviewComment[];
	/** The task's own record: its Media, for the files replies show. */
	task?: SharedMediaLists & Partial<Pick<Task, "status">>;
	/** The agent a chat's handoff summarizes, when the task has exactly one kind of agent. */
	handoffSource?: string | null;
	/** False while the view stays mounted out of sight; showing it again counts as entering it. */
	shown?: boolean;
	/**
	 * A coordinator's chat. "shown": its questions and threads live in the Topics tab too. "hidden": the user hid
	 * that tab, so questions stay above the composer and a chip counts the waiting topics.
	 */
	topicsTab?: "shown" | "hidden";
}

/** Chats this window last saw migrating: the host clears the mark once the summary settles, and a failure still says what it was. */
const migratedChats = new Set<string>();

const ROLE_LABEL_KEYS: Record<string, TranslationKey> = {
	coordinator: "createTask.taskTypeCoordinator",
	"pr-review": "createTask.taskTypeReview",
	"board-cleanup": "createTask.taskTypeCleanup",
};

/** Who sent an agent's message: the coordinator speaks for the user, so it gets its own hue; a reminder is this agent's own. */
function trafficSpeaker(part: HarnessAgentMessagePart): "coordinator" | "peer" | "agent" {
	if (part.from.kind === "reminder") return "agent";
	return part.from.kind === "task" && part.from.role === "coordinator" ? "coordinator" : "peer";
}

/** A message from a person or an agent: a tinted card with a coloured start edge, its tone added per speaker. As wide as prose gets. */
const MESSAGE_CARD = `min-w-0 ${HARNESS_MEASURE} rounded-[0.625rem] border-s-[3px] px-3 py-2.5`;

const TRAFFIC_TONE = {
	coordinator: { card: "border-role-coordinator bg-role-coordinator/[0.06]", ink: "text-role-coordinator", pill: "bg-role-coordinator/15" },
	agent: { card: "border-role-agent bg-role-agent/[0.06]", ink: "text-role-agent", pill: "bg-role-agent/15" },
	peer: { card: "border-agent bg-agent/[0.06]", ink: "text-agent", pill: "bg-agent/15" },
} as const;

/**
 * Another agent's message, shown from what dev3 recorded when it delivered it (review 2575 B1): the view never
 * reads a sender out of text, so a body imitating an envelope is only ever this card's body.
 */
function TrafficCard({ part, projectId, taskId }: { part: HarnessAgentMessagePart; projectId: string; taskId: string }) {
	const t = useT();
	const { from } = part;
	// Its card and the coordinator's own words say this already, so the message itself stays closed.
	const fromJob = from.kind === "task" && from.role === JOB_ROLE;
	const role = from.kind === "task" && !fromJob ? from.role : undefined;
	const [open, setOpen] = useState(false);
	const roleKey = role ? ROLE_LABEL_KEYS[role] : undefined;
	const tone = TRAFFIC_TONE[trafficSpeaker(part)];
	return (
		<article className={`${MESSAGE_CARD} ${tone.card}`} {...{ [CHAT_SEARCH_ATTR]: "" }} data-testid="harness-traffic-message" data-speaker={trafficSpeaker(part)}>
			<h3 className={`flex min-w-0 items-center gap-1.5 text-xs ${tone.ink}`}>
				<HarnessIcon name={from.kind === "reminder" ? "bell" : "messages-square"} className="h-3.5 w-3.5 shrink-0" />
				<span className="shrink-0 font-semibold">
					{from.kind === "reminder" ? t("harness.ownReminder") : (
						<>
							{t("harness.trafficFrom")}{" "}
							{from.kind === "task" ? <TaskRefText text={from.ref} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /> : from.label}
						</>
					)}
				</span>
				{from.kind === "task" && from.title && <span className="min-w-0 truncate font-medium">{from.title}</span>}
				{role && <span className={`shrink-0 rounded-full px-1.5 py-px text-dense font-semibold uppercase tracking-wide ${tone.pill}`}>{roleKey ? t(roleKey) : role}</span>}
				{fromJob && <button type="button" aria-expanded={open} className={`ms-auto shrink-0 font-medium hover:underline ${TOUCH_TARGET}`} onClick={() => setOpen(!open)}>{t(open ? "jobCard.hideMessage" : "jobCard.showMessage")}</button>}
			</h3>
			{part.subject && <p className="mt-1 text-sm font-medium text-fg text-pretty"><TaskRefText text={part.subject} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>}
			{(!fromJob || open) && <p className="mt-1 whitespace-pre-wrap break-words font-mono text-chat text-fg-2">
				<TaskRefText text={part.body} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />
			</p>}
		</article>
	);
}

/** What the user sent by pressing a button that an extension drew: their pick, in the extension's words, so it says whose. */
function ButtonReplyCard({ part, name, projectId, taskId }: { part: HarnessAgentMessagePart; name: string; projectId: string; taskId: string }) {
	const t = useT();
	const sentWith = t("harness.sentWith", { name });
	return (
		<article className={`${MESSAGE_CARD} border-accent bg-accent/[0.07]`} data-testid="harness-button-reply">
			<h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-accent-emphasis">
				<HarnessIcon name="puzzle" className="size-3.5 shrink-0" />
				<span className="sr-only">{t("harness.you")}.</span>
				<span className="min-w-0 truncate" title={sentWith}>{sentWith}</span>
			</h3>
			<UserText text={part.body} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} className="mt-1 whitespace-pre-wrap break-words font-mono text-chat text-fg" {...{ [CHAT_SEARCH_ATTR]: "" }} />
		</article>
	);
}

/** What dev3 told the agent about one of its questions, where the agent read it: the user's answer, or that none came. */
function QuestionNoticeCard({ part, projectId, taskId }: { part: HarnessQuestionPart; projectId: string; taskId: string }) {
	const t = useT();
	const ref = (text: string) => <TaskRefText text={text} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} />;
	const answered = part.event === "answered";
	const yours = answered && (!part.by || part.by.words === "asked");
	return (
		<article className={`${MESSAGE_CARD} ${yours ? "border-accent bg-accent/[0.07]" : "border-edge bg-raised"}`} data-testid="harness-question-notice" data-question-id={part.id} data-event={part.event}>
			<h3 className={`flex items-center gap-1.5 text-xs font-semibold ${yours ? "text-accent-emphasis" : "text-fg-2"}`}>
				<DecisionIcon decisionKey={questionDecision(part.id)} className="size-3.5 shrink-0" />
				{t(yours ? "harness.questionYourAnswer" : answered ? "harness.questionCoordinatorAnswer" : part.event === "timeout" ? "harness.questionNoticeTimeout" : "harness.questionNoticeDismissed")}
			</h3>
			<p className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-xs text-fg-2 text-pretty">{ref(part.question)}</p>
			{answered && <UserText data-jump-text="" text={answerWithoutNote(part.answer ?? "")} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} className="mt-1.5 whitespace-pre-wrap break-words font-mono text-chat text-fg" {...{ [CHAT_SEARCH_ATTR]: "" }} />}
			{part.by && <TaskRefScopeContext.Provider value={{ projectId, taskId: harnessOwnerTaskId(taskId) }}><div className="mt-1"><AnsweredBy by={part.by} /></div></TaskRefScopeContext.Provider>}
		</article>
	);
}

/** The user's Restart of a failed subagent, where the agent read it: dev3 asked it to look at the work again. */
function SubagentRestartRow({ part, projectId, taskId }: { part: HarnessSubagentRestartPart; projectId: string; taskId: string }) {
	const t = useT();
	return (
		<article className={`${MESSAGE_CARD} border-accent bg-accent/[0.07]`} data-testid="harness-subagent-restart" data-subagent-id={part.subagentId}>
			<h3 className="flex items-center gap-1.5 text-xs font-semibold text-accent-emphasis">
				<HarnessIcon name="bot" className="size-3.5 shrink-0" />
				{t("subagentRoles.restartAsked")}
			</h3>
			<p className="mt-1 line-clamp-2 break-words text-sm text-fg text-pretty"><TaskRefText text={part.label} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
			<p className="mt-1 text-xs text-fg-3 text-pretty">{t("subagentRoles.restartAskedNote")}</p>
		</article>
	);
}

/** What the agent was told of a subagent that has not started, because the user has not said who runs it. */
function SubagentWaitsRow({ part, projectId, taskId }: { part: HarnessSubagentWaitsPart; projectId: string; taskId: string }) {
	const t = useT();
	return (
		<article className={`${MESSAGE_CARD} border-warning/60 bg-warning/[0.07]`} data-testid="harness-subagent-waits" data-subagent-id={part.subagentId}>
			<h3 className="flex items-center gap-1.5 text-xs font-semibold text-warning-strong">
				<HarnessIcon name="bot" className="size-3.5 shrink-0" />
				{t(part.again ? "subagentRoles.stillWaits" : "subagentRoles.stateChoosing")}
			</h3>
			<p className="mt-1 line-clamp-2 break-words text-sm text-fg text-pretty"><TaskRefText text={part.label} contextProjectId={projectId} taskId={harnessOwnerTaskId(taskId)} pathLinks={false} /></p>
			<p className="mt-1 text-xs text-fg-3 text-pretty">{t("subagentRoles.waitsNote")}</p>
		</article>
	);
}

type MessageRow = HarnessTextPart | HarnessAgentMessagePart | HarnessQuestionPart | HarnessCommandPart | HarnessCommandsRunningPart | HarnessSubagentPart | HarnessSubagentRestartPart | HarnessSubagentWaitsPart | Dev3Event;

function rowGlyph(part: MessageRow): RowGlyph {
	if (part.kind === "agent-message") return part.from.kind === "extension" ? "you" : trafficSpeaker(part);
	if (part.kind === "question") return part.event === "answered" && (!part.by || part.by.words === "asked") ? "you" : "dev3";
	if (part.kind === "subagent-restart") return "you";
	if (part.kind === "subagent-waits" || part.kind === "commands-running") return "dev3";
	if (part.kind === "subagent" || part.kind === "command") return part.kind;
	return part.kind === "text" ? "you" : eventGlyph(part);
}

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
		// A discussion shows beside the text it is about (Discussions.tsx).
		if (part.kind === "pasted" || part.kind === "discussion") return [];
		if (part.kind !== "text") return [part];
		const segments = splitDev3Envelopes(part.text);
		if (segments.every((segment) => segment.kind === "text")) return [part];
		const rows = segments.flatMap((segment): MessageRow[] => {
			if (segment.kind !== "text") return [segment];
			const text = segment.text.replace(/^\s*\n|\n\s*$/g, "");
			return text.trim() ? [{ kind: "text", text }] : [];
		});
		const words = rows.find((row) => row.kind === "text") as HarnessTextPart | undefined;
		if (part.images && words) words.images = part.images;
		return part.images && !words ? [...rows, { kind: "text", text: "", images: part.images }] : rows;
	});
}

/**
 * Which of a turn's `total` images each row shows: those that came with its words, or all of them under the last
 * words when nothing says so or the counts do not add up. A row with neither words nor images is not one.
 */
function withImageRows(rows: readonly MessageRow[], total: number): { rows: MessageRow[]; images: ReadonlyMap<MessageRow, readonly [number, number]> | null } {
	const images = new Map<MessageRow, readonly [number, number]>();
	let next = 0;
	for (const row of rows) if (row.kind === "text" && row.images) images.set(row, [next, (next += row.images)]);
	const known = next > 0 && next === total;
	return { rows: rows.filter((row) => row.kind !== "text" || row.text || (known && row.images)), images: known ? images : null };
}

const NO_SUBAGENTS: readonly HarnessActiveSubagent[] = [];
const NO_FAULTS: readonly ChatExtensionFault[] = [];
const NO_ACCOUNTS: readonly HarnessComposerAccount[] = [];
const NO_RESTARTS: readonly string[] = [];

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

const NO_PASTES: readonly HarnessPastedPart[] = [];
const NO_IMAGES = [0, 0] as const;

// Memoized, as are the agent's blocks: a streamed delta re-renders the view, and only the live block has changed.
const UserMessage = memo(function UserMessage({ text, parts, at = null, day = false, projectId, taskId, onEdit, edited, editing, entryId, images, sentImages, imageCount, pendingInbox, pendingRun, folds, steered = false }: UserMessageProps) {
	const t = useT();
	const foldedPastes = useMemo(() => new Set(folds?.flatMap((fold) => (fold.paste === undefined ? [] : [fold.paste])) ?? []), [folds]);
	// Pasted chips sit under the typed text, with the images; a message of pastes alone still has its row.
	const allPasted = parts?.filter(isPastedPart) ?? [];
	const quotes = allPasted.flatMap(({ news }) => (news ? [news] : []));
	const pasted = allPasted.filter((part) => !part.news);
	const total = images?.length || sentImages?.length || imageCount || 0;
	const { rows, images: imagesOf } = useMemo(() => withImageRows(messageRows(parts ?? [{ kind: "text", text }]), total), [parts, text, total]);
	const pending = useMemo(() => (pendingInbox ? { inbox: pendingInbox } : pendingRun ? { run: pendingRun } : undefined), [pendingInbox, pendingRun]);
	const attached = allPasted.length > 0 || total > 0 || !!folds?.length;
	const shown: MessageRow[] = rows.length === 0 || (attached && !rows.some((row) => row.kind === "text")) ? [...rows, { kind: "text", text: "" }] : rows;
	const lastWords = shown.map((part) => part.kind).lastIndexOf("text");
	// "Edited" trails the user's own last words, as the mockup's " · edited".
	const editedHere = (index: number) => !!edited && index === lastWords;
	return (
		<>
			{shown.map((part, index) => (
				<StreamRow key={index} entries={entryId} at={index === 0 ? at : null} day={index === 0 && day} glyph={rowGlyph(part)} userWords={part.kind === "text" ? !!part.text || pasted.length > 0 || total > 0 : part.kind !== "subagent-restart" && part.kind !== "agent-message" && rowGlyph(part) === "you"}>
					{part.kind === "agent-message" && part.from.kind === "extension" ? (
						<ButtonReplyCard part={part} name={part.from.label} projectId={projectId} taskId={taskId} />
					) : part.kind === "agent-message" ? (
						<TrafficCard part={part} projectId={projectId} taskId={taskId} />
					) : part.kind === "question" ? (
						<QuestionNoticeCard part={part} projectId={projectId} taskId={taskId} />
					) : part.kind === "subagent-restart" ? (
						<SubagentRestartRow part={part} projectId={projectId} taskId={taskId} />
					) : part.kind === "subagent-waits" ? (
						<SubagentWaitsRow part={part} projectId={projectId} taskId={taskId} />
					) : part.kind === "subagent" ? (
						<SubagentResultCard part={part} projectId={projectId} taskId={taskId} />
					) : part.kind === "command" ? (
						<CommandResultCard part={part} projectId={projectId} taskId={taskId} />
					) : part.kind === "commands-running" ? (
						<CommandsRunningRow part={part} />
					) : part.kind !== "text" ? (
						<Dev3EventRow event={part} projectId={projectId} taskId={taskId} />
					) : (
						<article className={`harness-prompt group ${MESSAGE_CARD} flex items-start gap-2.5 border-accent pe-1.5 ${steered ? "bg-gradient-to-r from-accent/12 to-accent/5" : "bg-accent/[0.07]"} ${editing ? "opacity-60" : ""}`} data-testid="harness-user-message" data-steered={steered || undefined}>
							<h3 className="sr-only">{t("harness.you")}</h3>
							<div className="min-w-0 flex-1">
								{steered && index === 0 && <SteeredKicker />}
								{index === lastWords && quotes.length > 0 && (
									<div className="flex flex-col gap-1.5 pb-2 pt-0.5">{quotes.map((quote) => <NewsQuote key={quote.id} quote={quote} projectId={projectId} taskId={taskId} />)}</div>
								)}
								{(part.text || editedHere(index)) && (
									<UserText
										text={part.text}
										data-jump-text=""
										contextProjectId={projectId}
										taskId={taskId}
										className="whitespace-pre-wrap break-words font-mono text-chat text-fg"
										{...{ [CHAT_TEXT_ATTR]: "" }}
										trailing={(afterQuote) =>
											editedHere(index) && (
												<span className="select-none whitespace-nowrap text-micro text-fg-3" data-testid="harness-edited" data-quote-skip="">
													{part.text && !afterQuote ? " · " : ""}
													{t("harness.edited")}
												</span>
											)
										}
									/>
								)}
								{(index === lastWords || imagesOf?.has(part)) && (
									// Pastes and images share one wrapping row of cards; it collapses when the message has neither.
									<div className={`flex flex-wrap gap-2 empty:hidden ${part.text || editedHere(index) ? "pt-2.5" : ""}`} data-testid="harness-message-attachments">
										<MessageAttachments projectId={projectId} taskId={taskId} entryId={entryId} pending={pending} pasted={index === lastWords ? pasted : NO_PASTES} folded={foldedPastes} images={images} sent={sentImages} count={imageCount} range={imagesOf ? (imagesOf.get(part) ?? NO_IMAGES) : undefined} />
									</div>
								)}
								{index === lastWords && <MessageFolds folds={folds} />}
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
	/** The stored message the text is from. */
	entryId?: string;
}

const TextBlock = memo(function TextBlock({ text, projectId, taskId, streaming, entryId }: TextBlockProps) {
	return <HarnessReplyMarkdown body={text} projectId={projectId} taskId={taskId} streaming={streaming} entryId={entryId} quotable />;
});

/** Test-only: forget every answer draft between tests. */
export const _resetAnswerDrafts = () => answerWords.clear();

/** An open `ask_user` question (H4b-1), by its kind. Only its card answers it, while the agent works too; the composer's messages never do. */
export function QuestionCard(props: QuestionCardProps) {
	if (props.question.items) return <DecisionSheetCard {...props} />;
	if (props.question.pictures) return <PictureQuestionCard {...props} />;
	return <PlainQuestionCard {...props} />;
}

/** One question: an option, its text taken from the host's record, or the user's own words typed here. */
function PlainQuestionCard({ question, onAnswer, onDismiss, running = false, projectId, taskId, docked = false }: QuestionCardProps) {
	const t = useT();
	const id = useId();
	const draftKey = answerKey(taskId, question.id);
	const draft = useAnswerWords(draftKey);
	const free = question.options.length === 0;
	const [asked, setAsked] = useState(() => free || draft !== "");
	// Its topic may show and change the same words.
	const writing = asked || draft !== "";
	const field = useRef<HTMLTextAreaElement | null>(null);
	const other = useRef<HTMLButtonElement>(null);
	const hint = useQuestionHint(question, running);
	const describedBy = hint ? questionHintId(id) : undefined;
	const updateDraft = (value: string) => {
		setAsked(true);
		if (value) answerWords.set(draftKey, { text: value });
		else answerWords.delete(draftKey);
	};
	const state = useQuestionActions(question.id, onAnswer, onDismiss, () => answerWords.delete(draftKey));
	const { sending, send } = state;
	const sendText = () => {
		const text = draft.trim();
		if (text) void send({ text });
	};
	const startWriting = () => {
		setAsked(true);
		requestAnimationFrame(() => field.current?.focus());
	};
	const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.nativeEvent.isComposing) return;
		if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
			e.preventDefault();
			sendText();
		} else if (e.key === "Escape" && !free && !draft) {
			e.preventDefault();
			setAsked(false);
			requestAnimationFrame(() => other.current?.focus());
		}
	};
	const { consequences, recommended } = question;
	// Consequences make the options a list that scrolls with the text: pinned with the actions, it would outgrow the dock.
	const listed = !!consequences?.some(Boolean);
	const options = question.options.map((option, index) => {
		const consequence = consequences?.[index];
		const advised = index === recommended;
		return (
			<OptionButton key={index} text={option} detail={consequence} note={advised ? t("topics.advised") : undefined} disabled={sending} aria-describedby={describedBy} onClick={() => void send({ option: index, ...(draft.trim() ? { text: draft.trim() } : {}) })} contentClass={`flex max-w-full items-center px-3 py-2 text-left ${ANSWER_CONTROL}${listed ? " w-full" : ""}`} data-testid="harness-question-option">
				{consequence || advised
					? (words) => (
						<>
							<span className={`min-w-0 break-words ${listed ? "flex-1" : ""}`}>
								{words}
								{consequence && <span className="block text-fg-2"><TaskRefText text={consequence} pathLinks={false} /></span>}
							</span>
							{advised && <span className="ms-2 shrink-0 text-xs text-role-agent">{t("topics.advised")}</span>}
						</>
					)
					: undefined}
			</OptionButton>
		);
	});
	const actions = (
		<>
			{!listed && options}
			{!writing && (
				<button ref={other} type="button" onClick={startWriting} className={`ghost ${ANSWER_CONTROL}`} data-testid="harness-question-other">
					{t("harness.questionOther")}
				</button>
			)}
			{writing && (
				<div className="flex basis-full items-end gap-2">
					<AnswerField inputRef={field} value={draft} onChange={updateDraft} onKeyDown={onKeyDown} label={t("harness.questionAnswerLabel")} describedBy={describedBy} placeholder={t("harness.questionAnswerPlaceholder")} testId="harness-question-answer-field" />
					<button type="button" disabled={sending || !draft.trim()} aria-describedby={describedBy} onClick={sendText} className={`shrink-0 ${ANSWER_CONTROL}`} data-testid="harness-question-send">
						{t("harness.questionSendAnswer")}
					</button>
				</div>
			)}
		</>
	);
	return (
		<QuestionFrame id={id} question={question} projectId={projectId} taskId={taskId} docked={docked} hint={hint} state={state} actions={actions}>
			{listed && <div role="group" aria-labelledby={questionHeadingId(id)} className="mt-2.5 flex flex-col gap-2">{options}</div>}
		</QuestionFrame>
	);
}

const QUESTION_WHEN = { answered: "harness.questionAnsweredAt", dismissed: "harness.questionDismissedAt", withdrawn: "harness.questionWithdrawnAt" } as const satisfies Record<HarnessSettledQuestion["outcome"], TranslationKey>;

const OPTION_CHIP = "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs break-words ring-1 ring-inset";

/**
 * An `ask_user` question that no longer waits, as one question-and-answer block (mockup C, H8 item 9):
 * the question and when it was answered, its options as chips (the chosen one marked, the rest struck through) or the
 * user's own words under them. A question nobody answered keeps its options plain.
 */
export function QuestionRecord({ question, settled, yours = false, projectId, taskId }: { question: HarnessQuestion; settled?: Pick<HarnessSettledQuestion, "outcome" | "answer" | "option" | "reason" | "undelivered" | "items" | "options" | "pictures" | "picks" | "fromChat" | "by" | "sourceTopicId"> & { at: string | null }; yours?: boolean; projectId: string; taskId: string }) {
	const t = useT();
	const [locale] = useLocale();
	const headingId = `harness-question-${question.toolCallId}`;
	const pictures = settled?.pictures ?? 0;
	// The picks say it all, in their place; the composed text is the agent's.
	const answer = settled?.outcome === "answered" && !settled.picks ? (settled.answer ?? "") : null;
	const chosen = settled?.option ?? (answer === null ? -1 : question.options.findIndex((option) => option === answer.trim()));
	const when = settled ? clockMinute(settled.at, locale) : null;
	const whenKey = settled ? QUESTION_WHEN[settled.outcome] : null;
	return (
		<TaskRefScopeContext.Provider value={{ projectId, taskId: harnessOwnerTaskId(taskId) }}>
		<section
			className="flex min-w-0 flex-col gap-2 rounded-xl border border-edge/55 bg-raised px-3 py-2.5"
			aria-labelledby={headingId}
			{...{ [CHAT_SEARCH_ATTR]: "" }}
			data-testid="harness-question"
			data-question-id={question.id}
			data-outcome={settled?.outcome}
			{...(yours && !settled?.fromChat && !settled?.by ? { [USER_WORDS_ATTR]: "" } : {})}
		>
			<div className="flex min-w-0 items-start gap-2">
				<DecisionIcon decisionKey={questionDecision(question.id)} className="mt-[3px] size-3.5 shrink-0 text-fg-3" />
				<h4 id={headingId} className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm-plus font-semibold text-fg text-pretty">
					<span className="sr-only">{t("harness.questionHeading")}: </span>
					<TaskRefText text={question.question} pathLinks={false} />
				</h4>
				{when && whenKey && (
					<time dateTime={when.iso} title={when.full} className="mt-px shrink-0 whitespace-nowrap text-micro font-medium text-fg-3" data-testid="harness-question-when">
						{t(whenKey, { time: when.minute })}
						{settled?.undelivered && ` · ${t("harness.questionUndelivered")}`}
					</time>
				)}
			</div>
			{settled?.items && <SheetRecord items={settled.items} picks={settled.picks} />}
			{pictures > 0 && <PictureRecord projectId={projectId} taskId={taskId} questionId={question.id} options={settled?.options ?? question.options} pick={settled?.picks?.[0]} />}
			{!pictures && question.options.length > 0 && (
				<ul className="flex flex-wrap gap-1.5" data-testid="harness-question-options">
					{question.options.map((option, index) => (
						<li
							key={index}
							className={`${OPTION_CHIP} ${index === chosen ? "bg-accent/[0.13] font-semibold text-accent-emphasis ring-accent/60" : settled ? "text-fg-3 line-through decoration-fg-3/50 ring-edge/50" : "text-fg-2 ring-edge/50"}`}
							aria-current={index === chosen ? "true" : undefined}
							data-testid={index === chosen ? "harness-question-chosen" : undefined}
						>
							{index === chosen && <HarnessIcon name="square-check" className="size-3.5 shrink-0 text-accent-emphasis" />}
							<span className="min-w-0">
								<span data-jump-text={index === chosen ? "" : undefined}><TaskRefText text={option} pathLinks={false} /></span>
								{index === chosen && !settled?.fromChat && !settled?.by && <span className="sr-only"> ({t("harness.questionChosen")})</span>}
							</span>
						</li>
					))}
				</ul>
			)}
			{settled?.outcome === "withdrawn" && settled.reason && (
				<div className="flex min-w-0 items-baseline gap-2 rounded-lg border-s-[3px] border-edge bg-elevated px-2.5 py-1.5" data-testid="harness-question-withdrawn">
					<span className="shrink-0 whitespace-nowrap text-micro font-bold text-fg-2">{t("harness.questionWithdrawnLabel")}</span>
					<span className="min-w-0 whitespace-pre-wrap break-words text-sm-plus text-fg-2"><TaskRefText text={settled.reason} pathLinks={false} /></span>
				</div>
			)}
			{answer !== null && (chosen < 0 || settled?.option !== undefined) && (
				<div className="flex min-w-0 items-baseline gap-2 rounded-lg border-s-[3px] border-accent bg-accent/[0.08] px-2.5 py-1.5" data-testid="harness-question-answer">
					{!settled?.fromChat && !settled?.by && <span className="shrink-0 whitespace-nowrap text-micro font-bold text-accent-emphasis">{t("harness.questionYourAnswer")}</span>}
					<UserText data-jump-text="" text={answer} className="min-w-0 whitespace-pre-wrap break-words text-sm-plus text-fg" />
				</div>
			)}
			{settled?.by && <AnsweredBy by={settled.by} />}
			{settled?.fromChat && <RecordedAnswerNote taskId={taskId} sourceTopicId={settled.sourceTopicId} />}
		</section>
		</TaskRefScopeContext.Provider>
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

export interface QuestionLookup {
	open: ReadonlySet<string>;
	settled: ReadonlyMap<string, HarnessSettledQuestion>;
	/** By call id, for a call whose result names no question: it still waits, or was stopped while it did. */
	byCall: ReadonlyMap<string, string>;
	/** A coordinator's chat only: the open questions, each a line that leads to its topic. */
	topical?: ReadonlyMap<string, HarnessQuestion>;
}

const NO_DISCUSSIONS: readonly HarnessDiscussion[] = [];
const NO_QUESTIONS: QuestionLookup = { open: NO_OPEN, settled: NO_SETTLED, byCall: new Map() };

export function questionLookup(open: readonly HarnessQuestion[], settled: readonly HarnessSettledQuestion[], topics = false): QuestionLookup {
	return {
		...(topics && { topical: new Map(open.map((question) => [question.id, question])) }),
		open: new Set(open.map((question) => question.id)),
		settled: new Map(settled.map((question) => [question.id, question])),
		byCall: new Map([...settled, ...open].map((question) => [question.toolCallId, question.id])),
	};
}

export interface AgentMessageProps {
	/** The stored messages the row shows (`StreamRow`). */
	entries?: string;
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
	/** Per block, when the blocks come from several messages (`mergedRuns`): its message's item scope. */
	scopes?: readonly string[];
	/** Per block: which of the row's messages it came in. Its calls ran side by side. */
	batches?: readonly number[];
	/** Per block of the running turn: the stored message it is part of already, so a discussion can hang on it. */
	entryIds?: readonly (string | undefined)[];
	/** The last block is still arriving. */
	streaming?: boolean;
	error?: string;
	stopped?: boolean;
	/** It was cut short for the user's own next message, not by a Stop. */
	overtaken?: boolean;
	/** The agent dropped this reply from its own context (H10a). */
	dropped?: boolean;
	/** The conversation's questions: an open one shows in the decision dock, a settled one as a record where it was asked. */
	questions?: QuestionLookup;
	/** Its question's record is where the answer shows: no row of the user's own holds it. */
	answeredHere?: boolean;
	/** How the user answered the question an older dev3 ended this message's turn on, and when. */
	questionAnswer?: { text: string; at: string | null };
	/** Its gutter: the time when it shows one, and the agent's glyph where it starts speaking again. */
	at?: string | null;
	day?: boolean;
	glyph?: RowGlyph | null;
	/** The ended turn's figures when this is the last message it wrote: its footer goes under it. */
	turnStats?: HarnessTurnStats;
	/** Its turn is the newest that ended: the footer shows at rest, not only on hover. */
	newestTurn?: boolean;
	/** The profile topics its turn's answer named, when this is the last message it wrote. */
	topics?: HarnessAnswerTopic[];
	/** Approved MCP servers its turn could not use, when this is the last message it wrote. */
	mcpProblems?: HarnessMcpProblem[];
	/** The Markdown its turn wrote, when this is the turn's last message: "Copy as Markdown" goes under it. */
	copyText?: string | (() => Promise<string>);
	/** Copy shows at rest, not only on hover: the newest reply. */
	copyResting?: boolean;
}

/** A progress push renews the whole overlay; a message re-renders only when one of its own tools changed (review 2571 n6). */
export function sameOwnTools(prev: AgentMessageProps, next: AgentMessageProps): boolean {
	const keys = new Set([...Object.keys(prev), ...Object.keys(next)] as (keyof AgentMessageProps)[]);
	for (const key of keys) if (key !== "tools" && prev[key] !== next[key]) return false;
	return next.blocks.every((block) => block.kind !== "tool" || prev.tools[block.id] === next.tools[block.id]);
}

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
				onClick={openMcpSettings}
				className="text-accent hover:text-accent-emphasis underline underline-offset-2"
			>
				{t("harness.mcp.openSettings")}
			</button>
		</div>
	);
}

/** A running turn's messages count from here, past any number of stored ones in the same run. */
const LIVE_BATCHES = 1e6;
/** The text of the thoughts a running turn showed, by the id a step hangs on: how one is found once it is stored. */
const liveThoughts = new Map<string, string>();
const MAX_LIVE_THOUGHTS = 400;

/** Where a thought opened in a running turn is stored now. */
function storedThoughtIdOf(id: string, texts: ReadonlyMap<string, string>, messages: readonly HarnessTranscriptMessage[]): string | null {
	const start = texts.get(id)?.slice(0, 200);
	if (!start) return null;
	for (let at = messages.length - 1; at >= 0; at--) {
		const message = messages[at];
		if (message.role !== "assistant") continue;
		const nth = message.blocks.filter((block) => block.kind === "thinking").findIndex((block) => block.kind === "thinking" && block.text.startsWith(start));
		if (nth >= 0) return `${scopedItemId(storedItemScope(message.id), "thought")}:${nth}`;
	}
	return null;
}

const isSteer = (message: HarnessTranscriptMessage | undefined) => message?.role === "user" && message.steered === true;

const AgentMessage = memo(function AgentMessage({ entries, blocks, tools, projectId, taskId, toolsRun, heldIds, waitingIds, scopes, batches, entryIds, streaming = false, error, stopped = false, overtaken = false, dropped = false, questions = NO_QUESTIONS, questionAnswer, answeredHere = false, at = null, day = false, glyph = null, turnStats, newestTurn = false, topics, mcpProblems, copyText, copyResting = false }: AgentMessageProps) {
	const t = useT();
	const ownScope = useContext(ItemScopeContext);
	const shown: ReactNode[] = [];
	// All it thought and did between two things it said is one run; a question, a picture or its words end it.
	let run: (RunStep & { batch: number | undefined })[] = [];
	const thoughts = new Map<string, number>();
	const endRun = (last = false) => {
		if (run.length) shown.push(<RunStory key={`run:${shown.length}`} steps={run} live={last && toolsRun} projectId={projectId} taskId={taskId} />);
		run = [];
	};
	blocks.forEach((block, index) => {
		const open = streaming && index === blocks.length - 1;
		if (block.kind === "text") {
			if (!block.text) return;
			// As far below the run as in the row of its own it gets once it is stored: the words never move then.
			const words = <TextBlock key={index} text={block.text} projectId={projectId} taskId={taskId} streaming={open} entryId={messageIdOf(scopes?.[index] ?? ownScope) || entryIds?.[index]} />;
			const afterRun = run.length > 0;
			endRun();
			shown.push(afterRun ? <div key={index} className="harness-words-after-run min-w-0">{words}</div> : words);
			return;
		}
		if (block.kind === "thinking") {
			const scope = scopes?.[index] ?? ownScope;
			// A running turn's blocks are renumbered as it is stored; the message they came in keeps its number.
			const place = scopedItemId(scope, messageIdOf(scope) ? "thought" : `thought:${batches?.[index] ?? 0}`);
			const nth = thoughts.get(place) ?? 0;
			thoughts.set(place, nth + 1);
			run.push({
				ids: [`${place}:${nth}`],
				entryId: messageIdOf(scope),
				thought: { text: block.text, redacted: block.redacted, shortened: "shortened" in block && block.shortened, writing: open && block.durationMs === undefined, durationMs: block.durationMs },
				calls: [],
				batch: undefined,
			});
			if (!messageIdOf(scope) && block.text) {
				liveThoughts.set(`${place}:${nth}`, block.text);
				if (liveThoughts.size > MAX_LIVE_THOUGHTS) liveThoughts.delete(liveThoughts.keys().next().value as string);
			}
			return;
		}
		const live = tools[block.id];
		const result = shownResult(("result" in block ? block.result : undefined) ?? live?.result, heldIds?.has(block.id) === true);
		const unnamed = block.name === ASK_USER_TOOL && (!result || result.isError) ? questions.byCall.get(block.id) : undefined;
		const asked = result?.isError && !unnamed ? null : askedQuestion({ ...block, result });
		if (asked) {
			endRun();
			const question = unnamed ? { ...asked, id: unnamed } : asked;
			const inTopic = questions.topical?.get(question.id);
			if (inTopic) {
				const text = plainRefs(inTopic.question);
				shown.push(
					<ul key={block.id} data-testid="harness-question-trace">
						<ThreadLine label={flat(text)} title={text} action={t("topics.answerInTopics")} onShow={() => openTopic(taskId, questionTopicKey(inTopic))} />
					</ul>,
				);
				return;
			}
			// An open question sits in the decision dock, and so will one the host is about to show.
			if (questions.open.has(question.id) || (toolsRun && !result && !unnamed && !waitingIds?.has(block.id))) return;
			const settled = questions.settled.get(question.id) ?? (questionAnswer && !result?.questionId ? { outcome: "answered" as const, answer: questionAnswer.text, at: questionAnswer.at } : undefined);
			shown.push(<QuestionRecord key={block.id} question={question} settled={settled} yours={result?.answered || (answeredHere && settled?.outcome === "answered")} projectId={projectId} taskId={taskId} />);
			return;
		}
		const state = toolState(result, toolsRun, waitingIds?.has(block.id) === true);
		const scope = scopes?.[index] ?? ownScope;
		const call = { id: block.id, name: block.name, args: block.args, result, tail: live?.tail, startedAt: live?.startedAt, state, shortened: "shortened" in block && block.shortened, dropped, projectId, taskId };
		if (block.name === IMAGE_GEN_TOOL || result?.offerId) {
			endRun();
			shown.push(
				<ItemScopeContext.Provider key={scopedItemId(scope, block.id)} value={scope}>
					<ToolCardChain {...call} />
				</ItemScopeContext.Provider>,
			);
			return;
		}
		const batch = batches?.[index];
		let step = run[run.length - 1];
		// A round of calls with no thought of its own is not what the last thought was about; two such rounds are one line.
		if (!step || (step.thought && step.calls.length > 0 && step.batch !== batch)) run.push((step = { ids: [], entryId: messageIdOf(scope), calls: [], batch }));
		step.batch = batch;
		step.ids.push(scopedItemId(scope, block.id));
		step.calls.push({ ...call, scope });
	});
	endRun(true);
	const first = blocks.find((block) => block.kind !== "text" || block.text);
	const phase = first?.kind === "text" ? "answer" : first && shown.length ? "actions" : undefined;
	return (
		<StreamRow at={at} day={day} glyph={glyph} phase={phase} entries={entries}>
			<article className="group/turn flex min-w-0 flex-col gap-2" data-testid="harness-agent-message">
				<h3 className="sr-only">{t("harness.agent")}</h3>
				{shown}
				{error && <p role="alert" className={`${HARNESS_MEASURE} text-sm-plus text-danger-strong [overflow-wrap:anywhere]`}>{t("harness.replyFailed", { error })}</p>}
				{/* With figures, the footer says it was stopped and after how long: one line, not two. */}
				{stopped && !turnStats && <p className="text-xs text-fg-muted">{t(overtaken ? "harness.interruptedBySteer" : "harness.turnStopped")}</p>}
				{dropped && <ContextMarker label={t("harness.droppedFromContext")} testId="harness-dropped" />}
				{mcpProblems && mcpProblems.length > 0 && <McpTurnNote problems={mcpProblems} />}
				{(turnStats || copyText) && (
					// The turn's own line: Copy first, where the eye leaves the reply, then its figures.
					<div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-2" data-testid="harness-turn-actions">
						{copyText && <CopyButton text={copyText} label={t("harness.copyAsMarkdown")} testId="harness-copy-reply" className={`-ms-1.5 ${copyResting ? "" : TURN_ACTION_REVEAL}`} />}
						{turnStats && <TurnFooter stats={turnStats} newest={newestTurn} stopped={stopped} />}
						{topics && <AnswerTopics topics={topics} newest={newestTurn} reveal={TURN_ACTION_REVEAL} opening={answerOpening(blocks)} />}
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
	const error = failureText(t, end) ?? end.outcome;
	const text = end.outcome === "aborted" ? t("harness.turnStopped") : end.outcome === "refused" ? t("harness.turnRefused", { error }) : t("harness.turnFailed", { error });
	return (
			<p role={end.outcome === "aborted" ? "status" : "alert"} className={end.outcome === "aborted" ? "text-xs text-fg-muted" : "text-sm text-danger-strong [overflow-wrap:anywhere]"} data-testid="harness-turn-end">
				{text}
			</p>
	);
}

/** Where pi summarized the conversation for the model: what is above stays here, the model reads the summary. */
function CompactionDivider({ tokensBefore, entryId }: { tokensBefore: number | null; entryId: string }) {
	const t = useT();
	return (
		<div className="flex items-center gap-3 text-xs text-fg-muted" data-entry-id={entryId} data-testid="harness-compaction">
			<span aria-hidden className="h-px flex-1 bg-edge" />
			<span className="tabular-nums">{tokensBefore !== null ? t("harness.compactedFrom", { tokens: formatTokens(tokensBefore) }) : t("harness.compacted")}</span>
			<span aria-hidden className="h-px flex-1 bg-edge" />
		</div>
	);
}

/** Whether the turn ending at `end` may go on past a window that newer messages follow: only a new prompt says it does not. */
const cutAtEnd = (messages: readonly HarnessTranscriptMessage[], end: number) => !messages.slice(end + 1).some((message) => message.role === "user" && !message.steered);

/** Whether the turn holding message `first` may have begun before the window's first message. */
function beganBefore(messages: readonly HarnessTranscriptMessage[], first: number, starts: ReadonlyMap<string, string>): boolean {
	if (messages.slice(0, first).some((message) => message.role === "user" && !message.steered)) return false;
	let started = "";
	for (const at of starts.values()) if (at <= messages[first].at && at > started) started = at;
	return started === "" || messages[0].at >= started;
}

/**
 * The room for the messages past an end of the window; `useTranscriptScroll` gives it its height. They load long before
 * the reader comes to it. Its line stays in sight for one who jumps in, and its button is for one who cannot scroll there.
 */
function PageEdge({ side, more, status, onLoad }: { side: HistorySide; more: boolean; status: EdgeStatus; onLoad: (side: HistorySide) => void }) {
	const t = useT();
	const loading = status === "loading";
	const older = side === "older";
	return (
		<div {...{ [PAGE_EDGE_ATTR]: side }} className={`dev3-ui flex shrink-0 flex-col overflow-clip ${older ? "justify-start" : "justify-end"}`} data-testid={`harness-${side}-edge`} data-status={status}>
			{more && <div className={`sticky flex min-h-9 shrink-0 items-center justify-center gap-3 text-xs text-fg-muted ${older ? "top-[45%]" : "bottom-[45%]"}`}>
			{status === "failed" && <span role="alert" className="text-danger-strong">{t(older ? "harness.olderFailed" : "harness.newerFailed")}</span>}
			<button type="button" aria-disabled={loading} aria-busy={loading} onClick={() => !loading && onLoad(side)} className={`ghost px-2 py-1 text-xs ${TOUCH_TARGET}`}>
				{t(status === "failed" ? "harness.retry" : loading ? (older ? "harness.olderLoading" : "harness.newerLoading") : older ? "harness.loadOlder" : "harness.loadNewer")}
			</button>
			</div>}
		</div>
	);
}

/** The session file lost what was stored between two messages: the chat goes on, and says so. */
function HistoryGap() {
	const t = useT();
	return (
		<div className="flex items-center gap-3 text-xs text-fg-muted" role="note" data-testid="harness-history-gap">
			<span aria-hidden className="h-px flex-1 bg-edge" />
			<span>{t("harness.historyGap")}</span>
			<span aria-hidden className="h-px flex-1 bg-edge" />
		</div>
	);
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
	const { task, review } = props;
	const media = useTaskMedia(task, review);
	return (
		<TaskMediaContext.Provider value={media}>
			<TaskConversation key={props.taskId} {...props} />
		</TaskMediaContext.Provider>
	);
}

function TaskConversation({ projectId, taskId, completion, chat, navigate, hibernated = false, onWake, terminalAgents = false, review, handoffSource = null, shown, topicsTab, task }: HarnessConversationViewProps) {
	const topics = topicsTab === "shown";
	const t = useT();
	const restartWait = useRestartWait();
	// The first message on screen's page, set by the window below: what is read again starts there.
	const readFrom = useRef<() => string | undefined>(() => undefined);
	const tailRead = useMemo(() => ({ from: () => readFrom.current() }), []);
	const { state, live, tools, ended, liveStats, reload, setComposer, setMode, setModel, setThinkingLevel, setAccount, setContextBudget } = useHarnessConversation(projectId, taskId, tailRead);
	const latestState = useRef(state);
	latestState.current = state;
	const subagentSetup = useSubagentSetup(projectId, taskId);
	const completionWaits = useTaskStripOffer(harnessOwnerTaskId(taskId)) !== null;
	const offered = !!completion && completionWaits;
	const kindProposals = useKindProposals(projectId, taskId);
	const [markerInView, setMarkerInView] = useState(false);
	// The newest stored messages. What is on screen is `messages`, a window that may lie anywhere in the history.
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
		async (questionId: string, choice: HarnessAnswerChoice) => {
			const { answered } = await answering(taskId, questionId, (draft) => api.request.answerHarnessQuestion({ projectId, taskId, questionId, ...choice, draft }));
			// Closed already (another window, the agent withdrew it): this view was behind, so it reads the conversation again.
			if (!answered) await reload();
			return answered;
		},
		[projectId, taskId, reload],
	);
	const settledQuestions = state.status === "ready" ? state.conversation.questions?.settled : undefined;
	useEffect(() => forgetClosedQuestions(taskId, (settledQuestions ?? []).map((question) => question.id)), [taskId, settledQuestions]);
	useEffect(() => () => {
		closeAttachmentPreviewOf(`${projectId}/${taskId}`);
		closeExpandedChartOf(`${projectId}/${taskId}`);
	}, [projectId, taskId]);
	const dismissQuestion = useCallback(
		async (questionId: string) => {
			const { dismissed } = await api.request.dismissHarnessQuestion({ projectId, taskId, questionId });
			if (!dismissed) await reload();
			return dismissed;
		},
		[projectId, taskId, reload],
	);
	const composerInput = useRef<HTMLTextAreaElement>(null);
	const focusComposer = useCallback(() => composerInput.current?.focus(), []);
	useComposerEntryFocus(taskId, composerInput, state.status === "ready", shown);
	const dropFiles = useRef<((files: File[], place?: StrayDropPlace) => void) | null>(null);
	// A drop on the side panels' drawer is not attached: the drawer steps aside so the composer's note and the
	// conversation to drop on show. Panels are portaled, so this is where such a drop arrives.
	useEffect(() => registerStrayDrop((files, place) => {
		dropFiles.current?.(files, place);
		if (place === "drawer") setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
	}), [taskId]);
	const escapeTurn = useRef<(() => void) | null>(null);
	const viewRef = useRef<HTMLElement>(null);
	const openSearch = useRef<OpenChatSearch | null>(null);
	// The clock's start when no turn-stats arrived for the running turn (never, in practice): when the view mounted.
	const clockFallback = useRef(performance.now()).current;
	const [announcement, setAnnouncement] = useState("");

	const { tools: openTools, steps: stepChoices, toggleTool, choose: chooseSteps, carry: carryOpened } = useOpenMemory(taskId);

	// The running turn's own rows: its prompt, what the user steered into it, and each message not stored yet.
	const liveRowCount = live ? (live.prompt || live.images || live.parts?.length ? 1 : 0) + (live.steers?.length ?? 0) + (live.ends?.length ?? 0) + 1 : 0;
	const view = useRef<ChatView | null>(null);
	const openStep = useCallback((messageId: string) => {
		const message = shownMessages.current.find((candidate) => candidate.id === messageId);
		if (message?.role === "assistant") chooseSteps(message.blocks.flatMap((block) => (block.kind === "tool" ? [scopedItemId(storedItemScope(message.id), block.id)] : [])), true);
	}, [chooseSteps]);
	const paging = useChatWindow({ projectId, taskId, conversation: state.status === "ready" ? state.conversation : null, liveRows: liveRowCount, refreshTail: reload, view, openStep });
	readFrom.current = paging.readFrom;
	const hasOlder = paging.window?.hasOlder ?? false;
	const hasNewer = paging.window?.hasNewer ?? false;
	// An edit's turn hides the message it replaces and everything after it, until the new branch is read back.
	const replaces = live?.replaces;
	const cutReplaced = useCallback((transcript: HarnessTranscriptMessage[]) => {
		const cut = replaces ? transcript.findIndex((message) => message.id === replaces) : -1;
		return cut >= 0 ? transcript.slice(0, cut) : transcript;
	}, [replaces]);
	const tailMessages = useMemo(() => cutReplaced(stored ?? []), [stored, cutReplaced]);
	const windowMessages = paging.window?.messages;
	// Away from the newest messages the running turn is out of sight, with everything that sits at the chat's end.
	const shownLive = hasNewer ? null : live;
	// A prompt of images or pastes only has no text, and is still a prompt this window knows.
	const livePrompt = shownLive?.prompt || shownLive?.images || shownLive?.parts?.length ? shownLive : null;
	const liveSaysMore = !!shownLive && saysMore(shownLive.blocks);
	const discussed = useMemo(() => discussionTranscript(cutReplaced(windowMessages ?? []), liveSaysMore && !livePrompt), [windowMessages, cutReplaced, liveSaysMore, !livePrompt]);
	const messages = discussed.messages;
	// The running turn only answers in discussions so far: the main conversation shows nothing of it.
	const quietLive = !!shownLive && !liveSaysMore && (livePrompt ? onlyDiscussions(livePrompt.parts) : discussed.quietEnd);
	const shownMessages = useRef(messages);
	shownMessages.current = messages;
	const textScale = useChatTextScale();
	const jumpMoved = useRef<() => void>(() => {});
	const { onMove: onPageMove } = paging;
	const onReaderMove = useCallback((direction: "up" | "down") => {
		jumpMoved.current();
		onPageMove(direction);
	}, [onPageMove]);
	const extent = { held: paging.window?.messages.length ?? 0, hasOlder, hasNewer, older: paging.window?.older ?? null, newer: paging.window?.newer ?? 0 };
	const { scrollRef, contentRef, floorRef, stuck, nearEnd, onScroll, onWheel, onTouchStart, onTouchMove, onTouchEnd, onScrollKey, onPointerDown, onFocus, jumpToLatest, rest, hold, release, keepHolds, isFollowing, centre, landOn, room } = useTranscriptScroll({ messages, newest: messages[messages.length - 1]?.id, live: shownLive, tools, ended, textScale, extent, onMove: onReaderMove });
	const shownSteps = useMemo(() => new Set<string>(), [taskId]);
	// `stuck` renews it: a run that waited while the reader was in the history rolls once they are back at the end.
	const storyPlace = useMemo<StoryPlace>(() => ({ following: isFollowing, shown: shownSteps }), [isFollowing, shownSteps, stuck]);
	view.current ??= { isFollowing, centre, landOn, room, jumpToLatest, scroller: () => scrollRef.current, stream: () => scrollRef.current?.querySelector<HTMLElement>('[data-testid="harness-stream"]') ?? null };
	const { onMove: onJumpMove, toLatest: showLatest, ...userJump } = useUserJump({
		projectId, taskId, paging, view, atEnd: (stuck || nearEnd) && !hasNewer,
		onFailed: (side) => toast.error(t(side === "previous" ? "harness.olderFailed" : "harness.newerFailed")),
		onLanded: (place) => setAnnouncement(`${t("harness.you")}: ${(place.querySelector("p") ?? place).textContent?.trim().slice(0, 120) ?? ""}`),
	});
	const chatSession = state.status === "ready" ? state.conversation.sessionId : undefined;
	useSettingsReturn(taskId, chatSession, paging, view);
	const { reveal: showWaitingCard, onMove: onRevealMove } = useWaitingCardReveal({ projectId, taskId, sessionId: chatSession, paging, view, onFailed: () => toast.error(t("waitingCards.showFailed")) });
	jumpMoved.current = () => {
		onJumpMove();
		onRevealMove();
	};
	const waitingCards = useWaitingCards(projectId, taskId);
	const taskApprovals = useTaskApprovals(projectId, taskId);
	const jobs = useCoordinatorJobs(projectId, taskId);
	const jobSignIn = useHarnessSignIn();
	const seenCards = useSeenCards();
	const awayCards = useMemo(() => waitingCards.filter(({ key }) => !seenCards.has(key)), [waitingCards, seenCards]);
	useEffect(() => registerCardReveal(taskId, showWaitingCard), [taskId, showWaitingCard]);
	const revealAnchor = useCallback(async (anchor: HarnessDiscussionAnchor) => {
		if (!chatSession) return;
		return paging.nav.reveal({ sessionId: chatSession, entryId: anchor.entryId }, { target: () => { const stream = view.current?.stream(); return (stream && anchorRanges(anchor, stream)[0]) ?? null; } });
	}, [chatSession, paging.nav]);
	// The Topics tab and a coordinator's two lists scroll this chat to where a matter began, and mark the message for a moment.
	useEffect(() => {
		if (!chatSession) return;
		return registerTopicReveal(taskId, async (entryId) => {
			if ((await paging.nav.reveal({ sessionId: chatSession, entryId })) !== "shown") return false;
			const stream = view.current?.stream();
			for (const row of stream ? rowsOf(stream, entryId) : []) markJumped(row);
			return true;
		});
	}, [taskId, chatSession, paging.nav]);
	const settleView = useCallback(() => rest(false), [rest]);
	const discussions = useDiscussions({
		projectId, taskId, messages, liveEntries: shownLive?.entryIds, scrollRef, textScale, offer: offered, hold, release, keepHolds, reload, composerInput,
		discussions: state.status === "ready" ? state.conversation.discussions : undefined,
		writable: state.status === "ready" && !state.conversation.newerVersion && !hibernated,
		loaded: state.status === "ready",
		settle: settleView, reveal: revealAnchor, announce: setAnnouncement,
	});
	const bothLists = state.status === "ready" ? state.conversation.away : undefined;
	const listTab = { projectId, taskId, ready: state.status === "ready", onScreen: shown !== false };
	const newsTab = useAwayTab({ ...listTab, list: "news", away: bothLists?.news });
	const decidedTab = useAwayTab({ ...listTab, list: "decided", away: bothLists?.decided });
	const waitingTopics = useTopicsWaiting(taskId);
	const replyComments = useReplyComments({ projectId, taskId, review, scrollRef, composerInput, onDiscuss: discussions.start, discussSending: discussions.sending });
	const [editing, setEditing] = useState<HarnessEdit | null>(null);
	const earlierPrompts = state.status === "ready" ? state.conversation.earlierPrompts : undefined;
	// The user's own prompts for ↑/↓ in the composer, the running turn's first: other chats and agents never join.
	const history = useMemo(
		() => promptHistory([...(earlierPrompts ?? []), ...tailMessages], live && { runId: live.runId, prompt: live.prompt, parts: live.parts, compact: live.compact, steers: live.steers }),
		[earlierPrompts, tailMessages, live?.runId, live?.prompt, live?.parts, live?.compact, live?.steers],
	);
	// Escape acts on this chat's turn when focus is in it, or rests on the page after a click in it.
	const escapeStops = useRef(false);
	const clickedInside = useRef(false);
	const clickedTranscript = useRef(false);
	// Out of sight, the page and its keys belong to the terminal.
	if (shown === false) clickedInside.current = false;
	// Not on the scroller: after a click on plain chat text the focus is on the page. The view's other parts scroll themselves.
	useEffect(() => {
		const onKey = (e: globalThis.KeyboardEvent) => {
			if (!isKeyInChat(e, viewRef.current, clickedInside.current)) return;
			const target = e.target as Node;
			const own = viewRef.current?.contains(target) ? scrollRef.current?.contains(target) : clickedTranscript.current && !document.querySelector('[aria-modal="true"]');
			if (own) onScrollKey(e);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [onScrollKey]);
	useEffect(() => {
		const onPointer = (e: globalThis.PointerEvent) => {
			clickedInside.current = !!viewRef.current?.contains(e.target as Node | null);
			clickedTranscript.current = !!scrollRef.current?.contains(e.target as Node | null);
		};
		const onKey = (e: globalThis.KeyboardEvent) => {
			const view = viewRef.current;
			const target = e.target as Node | null;
			const here = !!view && (view.contains(target) || ((target === document.body || target === document.documentElement) && clickedInside.current && view.isConnected));
			if (!here || !escapeStops.current || !isStopEscape(e, composerInput.current)) return;
			e.preventDefault();
			e.stopPropagation();
			escapeTurn.current?.();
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
	// The conversation names its newest runs; the window, those that wrote the older pages in it.
	const windowRuns = paging.window?.runs;
	const runStarts = useMemo(() => new Map([...pushedStarts, ...Object.entries(windowRuns?.starts ?? {}), ...Object.entries(ledgerStarts ?? {})]), [pushedStarts, windowRuns, ledgerStarts, live?.runId]);
	// pi stores a message with its tool calls at its end, before the first starts: a view that opened in between
	// already shows those calls from the transcript, so their live starts add nothing (review 2571 W1). Only this
	// run's messages count: a provider may repeat a call id from an earlier turn (review 2687 W2).
	const liveRunId = live?.runId ?? null;
	const storedToolIds = useMemo(() => (liveRunId ? new Set(runCallMessages(tailMessages, liveRunId, runStarts).keys()) : new Set<string>()), [tailMessages, liveRunId, runStarts]);
	const listed = state.status === "ready" ? state.conversation.questions : null;
	const readOnly = state.status === "ready" && state.conversation.newerVersion;
	// A conversation of a newer dev3 is only read here: nothing docks, so its open questions show where they were asked.
	const openQuestions = useMemo(() => (readOnly ? [] : (listed?.open ?? [])), [listed, readOnly]);
	// A coordinator's questions may be set to wait in its Topics tab alone.
	const questionsShow = useCoordinatorQuestions();
	const docksQuestions = !topics || questionsShow !== "topics";
	const questions = useMemo(() => questionLookup(openQuestions, listed?.settled ?? [], topics), [openQuestions, listed, topics]);
	const { answers, answeredBy, folded: answersFolded, liveFolded } = useMemo(
		() => questionAnswers(messages, livePrompt && { text: livePrompt.prompt, parts: livePrompt.parts, images: livePrompt.images, at: livePrompt.startedAt }, questions.settled, questions.open),
		[messages, livePrompt?.prompt, livePrompt?.parts, livePrompt?.images, livePrompt?.startedAt, questions],
	);
	const folded = useMemo(() => (discussed.hidden.size === 0 ? answersFolded : new Set([...answersFolded, ...discussed.hidden])), [answersFolded, discussed]);
	const dividers = useMemo(() => modelDividers(messages), [messages]);
	const newestAccounts = state.status === "ready" ? state.conversation.runAccounts : undefined;
	const runAccounts = useMemo(() => ({ ...windowRuns?.accounts, ...newestAccounts }), [windowRuns, newestAccounts]);
	const accountSwitches = useMemo(() => accountDividers(messages, runStarts, runAccounts), [messages, runStarts, runAccounts]);
	// A reply on another account or model starts its own step group, under its divider.
	const switches = useMemo(() => new Set([...dividers.keys(), ...accountSwitches.keys()]), [dividers, accountSwitches]);
	const { runs: merged, rest: restOf } = useMemo(() => mergedRuns(messages, folded, switches), [messages, folded, switches]);
	const liveTurn = useMemo(
		() => shownLive && { ...shownLive, blocks: withoutDiscussionCalls(shownLive.blocks).filter((block) => block.kind !== "tool" || !storedToolIds.has(block.id)) },
		[shownLive, storedToolIds],
	);
	// A steer the turn took in splits its blocks: what streamed before it, the user's row, then what came after.
	const liveSegments = useMemo(() => {
		if (!shownLive) return [];
		const ids = blockEntryIds(shownLive);
		const mainBlocks = new Set(withoutDiscussionCalls(shownLive.blocks));
		const unstored = (from: number, to?: number) => {
			const own = shownLive.blocks.slice(from, to).map((block, index) => ({ block, id: ids[from + index], batch: LIVE_BATCHES + (shownLive.base ?? 0) + (shownLive.ends ?? []).filter((end) => end <= from + index).length })).filter(({ block }) => mainBlocks.has(block) && (block.kind !== "tool" || !storedToolIds.has(block.id)));
			return { blocks: own.map(({ block }) => block), entryIds: own.map(({ id }) => id), batches: own.map(({ batch }) => batch) };
		};
		const segments: { blocks: HarnessLiveBlock[]; entryIds: (string | undefined)[]; batches: number[]; steer?: HarnessLiveSteer }[] = [];
		let from = 0;
		for (const steer of shownLive.steers ?? []) {
			segments.push({ ...unstored(from, steer.after), steer });
			from = steer.after;
		}
		segments.push(unstored(from));
		return segments;
	}, [shownLive, storedToolIds]);

	// A long turn is stored as it goes: what it does now goes on in the stored run, not in a second one under it.
	const lastStored = messages[messages.length - 1];
	const joinsStored = !!liveTurn && !quietLive && !hasNewer && !(livePrompt && !liveFolded) && lastStored?.role === "assistant" && !lastStored.error && !lastStored.stopped && !lastStored.dropped && !folded.has(messages.length - 1) && endsInWork(lastStored.blocks);
	const firstSegment = liveSegments[0];
	const joined = joinsStored && firstSegment ? leadingWork(firstSegment.blocks) : 0;
	const liveRunScope = liveTurn ? liveItemScope(liveTurn.runId) : "";
	const joinedRun = useMemo(() => {
		if (joined === 0 || !firstSegment || lastStored?.role !== "assistant") return null;
		const at = messages.length - 1;
		const lead = [...merged].find(([, run]) => run.last === at)?.[0] ?? at;
		const stored = merged.get(lead);
		const own = restOf.get(at) ?? lastStored.blocks;
		const base = stored ?? { blocks: own, scopes: own.map(() => storedItemScope(lastStored.id)), batches: own.map(() => 0) };
		return {
			lead,
			last: at,
			blocks: [...base.blocks, ...firstSegment.blocks.slice(0, joined)],
			scopes: [...base.scopes, ...Array<string>(joined).fill(liveRunScope)],
			batches: [...base.batches, ...firstSegment.batches.slice(0, joined)],
		};
	}, [joined, firstSegment, lastStored, messages.length, merged, restOf, liveRunScope]);

	// The window's own copy of a sent run's images is only for the prompt row before the session stores it.
	useEffect(() => {
		if (!liveRunId) forgetSentImages(taskId);
	}, [taskId, liveRunId, stored]);

	const latestRunId = useRef(liveRunId);
	latestRunId.current = liveRunId;
	// On each transcript read, a row opened (in place or as a tab) while its run streamed moves to where that run
	// stored its call, and a tab of a run that ended unstored stops spinning. Before paint: no frame shows it closed.
	// Only a read counts: the loading render after a task switch has no transcript, and a run's push is no read.
	useLayoutEffect(() => {
		if (stored === null) return;
		const byRun = new Map<string, Map<string, string>>();
		const storedMessageOf = (runId: string, callId: string) => {
			let calls = byRun.get(runId);
			if (!calls) byRun.set(runId, (calls = runCallMessages(tailMessages, runId, runStarts)));
			return calls.get(callId);
		};
		carryLiveItemTabs(taskId, storedMessageOf);
		settleLiveItemTabs(taskId, latestRunId.current);
		carryOpened((id) => {
			const suffix = CHOICE_SUFFIX.exec(id)?.[0] ?? "";
			const at = storedItemIdOf(id.slice(0, id.length - suffix.length), storedMessageOf) ?? storedThoughtIdOf(id, liveThoughts, tailMessages);
			return at ? at + suffix : id;
		});
	}, [taskId, stored]);
	const openToolsValue = useMemo<OpenTools>(() => ({ open: openTools, toggle: toggleTool }), [openTools, toggleTool]);
	const stepChoicesValue = useMemo<StepChoices>(() => ({ choices: stepChoices, choose: chooseSteps }), [stepChoices, chooseSteps]);
	const quietTurn = useRef(quietLive);
	quietTurn.current = quietLive;
	useEffect(() => {
		// What a discussion's turn did is said by its thread.
		if (!ended || quietTurn.current) return;
		setAnnouncement(ended.retrying ? t("harness.waitAnnounce") : ended.outcome === "settled" ? t("harness.replyFinished") : ended.outcome === "aborted" ? t("harness.turnStopped") : t("harness.turnFailed", { error: failureText(t, ended) ?? ended.outcome }));
	}, [ended, t]);

	// The summary's wait ends out of sight of a screen reader: say it is ready (a failure announces itself as an alert).
	const handoffState = state.status === "ready" ? (state.conversation.handoff?.state ?? null) : null;
	const handoffWas = useRef(handoffState);
	useEffect(() => {
		if (handoffWas.current === "preparing" && (handoffState === "ready" || handoffState === "partial")) setAnnouncement(t("harness.handoffReadyAnnounce"));
		handoffWas.current = handoffState;
	}, [handoffState, t]);

	// Each question is announced once, while the agent works too: it may be waiting for the answer (review 2576 N5).
	const announced = useRef(new Set<string>());
	const subagents = state.status === "ready" ? state.conversation.subagents : undefined;
	// An open details tab follows its subagent from its first state to its result.
	useEffect(() => {
		if (!subagents) return;
		const { active, results } = subagents;
		joinSubagents(projectId, taskId, active);
		for (const item of [...active.map((child) => activeSubagentItem(child, projectId, taskId)), ...results.map((part) => subagentResultItem(part, projectId, taskId))]) {
			const id = childItemId(item.subagentId as string);
			publishHarnessItem(itemPanelId(taskId, id), { ...item, id, kind: "subagent", callId: item.id });
		}
	}, [subagents, projectId, taskId]);
	// The first read's results are no news.
	const endedKnown = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!subagents) return;
		const fresh = subagents.results.filter((part) => !endedKnown.current?.has(part.subagent.subagentId));
		const first = endedKnown.current === null;
		endedKnown.current ??= new Set();
		for (const part of fresh) endedKnown.current.add(part.subagent.subagentId);
		if (!first && fresh.length > 0) setAnnouncement(fresh.map((part) => t("harnessSubagent.announceEnd", { label: plainRefs(part.subagent.label), status: t(subagentEndWord(part)) })).join(" "));
	}, [subagents, t]);
	const commands = state.status === "ready" ? state.conversation.commands : undefined;
	const commandEnd = useCommandEndWords();
	const endedCommands = useRef<Set<string> | null>(null);
	useEffect(() => {
		if (!commands) return;
		const fresh = commands.results.filter((part) => !endedCommands.current?.has(part.commandId));
		const first = endedCommands.current === null;
		endedCommands.current ??= new Set();
		for (const part of fresh) endedCommands.current.add(part.commandId);
		if (!first && fresh.length > 0) setAnnouncement(fresh.map((part) => t("harnessCommand.announceEnd", { command: commandName(part), status: commandEnd(part) })).join(" "));
	}, [commands, commandEnd, t]);
	// A result the agent has not read yet waits at the end; once a message brings it, that message shows it.
	const { untold, untoldCommands } = useMemo(() => {
		const told = new Set<string>();
		const note = (parts: readonly HarnessUserPart[] | undefined) => {
			for (const part of parts ?? []) {
				if (part.kind === "subagent") told.add(part.subagent.subagentId);
				else if (part.kind === "command") told.add(part.commandId);
			}
		};
		for (const message of [...messages, ...tailMessages]) if (message.role === "user") note(message.parts);
		note(live?.parts);
		for (const steer of live?.steers ?? []) note(steer.parts);
		return { untold: (subagents?.results ?? []).filter((part) => !told.has(part.subagent.subagentId)), untoldCommands: (commands?.results ?? []).filter((part) => !told.has(part.commandId)) };
	}, [subagents, commands, messages, tailMessages, live?.parts, live?.steers]);
	useEffect(() => {
		const fresh = openQuestions.filter((question) => !announced.current.has(question.id));
		if (fresh.length === 0) return;
		for (const question of fresh) announced.current.add(question.id);
		setAnnouncement(fresh.map((question) => t("harness.questionAnnounce", { question: plainRefs(question.question) })).join(" "));
	}, [openQuestions, t]);
	const announcedCards = useRef(new Set<string>());
	const [newestCard, setNewestCard] = useState<string | null>(null);
	useEffect(() => {
		const fresh = waitingCards.filter(({ key }) => !announcedCards.current.has(key));
		if (fresh.length === 0) return;
		for (const { key } of fresh) announcedCards.current.add(key);
		setNewestCard(fresh[fresh.length - 1].key);
		setAnnouncement(fresh.map((card) => `${waitingCardText(t, card)}: ${card.task.title}`).join(". "));
	}, [waitingCards, t]);
	const announcedAsks = useRef(new Set<string>());
	useEffect(() => {
		const fresh = taskApprovals.filter((asked) => !announcedAsks.current.has(taskApprovalDecision(asked)));
		if (fresh.length === 0) return;
		for (const asked of fresh) announcedAsks.current.add(taskApprovalDecision(asked));
		setAnnouncement(fresh.map(({ task, approval }) => t("harness.approvalTaskAnnounce", { task: `#${task.seq} ${task.title}`, call: approval.calls.find((call) => call.gated)?.summary ?? "" })).join(" "));
	}, [taskApprovals, t]);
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
	const dockedApproval = shownApproval && !shownApproval.expired && (shownApproval.live ? runningNow !== null || !!shownApproval.subagent : runningNow === null && !readyConversation?.newerVersion) ? shownApproval : null;
	const waitingKey = dockedApproval ? dockedApproval.calls.map((call) => call.toolCallId).join("\n") : "";
	const waitingIds = useMemo(() => new Set(waitingKey ? waitingKey.split("\n") : []), [waitingKey]);
	// A parked batch once the turn ended, or the running turn's live confirm (H4b-2b).
	const waitingApproval = shownApproval?.live || (state.status === "ready" && state.conversation.runningRunId === null && !live) ? shownApproval : null;
	const waitingApprovalId = waitingApproval && !waitingApproval.expired ? `${waitingApproval.parkedAt}:${waitingApproval.calls[0]?.toolCallId ?? ""}` : null;
	const waitingApprovalCall = waitingApproval?.calls.find((call) => call.gated)?.summary ?? waitingApproval?.calls[0]?.summary ?? "";
	const waitingApprovalHeading = waitingApproval?.folder ? approvalHeading(t, waitingApproval) : null;
	useEffect(() => {
		if (waitingApprovalId) setAnnouncement(waitingApprovalHeading ?? t("harness.approvalAnnounce", { call: waitingApprovalCall }));
	}, [waitingApprovalId, waitingApprovalCall, waitingApprovalHeading, t]);

	const payment = readyConversation?.composer.payment ?? null;
	const paymentAsked = payment && !payment.declined ? harnessAccountText(t, readyConversation?.composer.accounts?.find((account) => account.id === payment.accountId) ?? payment, payment.provider) : null;
	useEffect(() => {
		if (paymentAsked) setAnnouncement(t("harness.paymentAnnounce", { account: paymentAsked }));
	}, [paymentAsked, t]);

	// The newest turn's end, still said after a reopen: one that never sent its prompt gives its window the text back
	// (review 2595 W1). Memoized: the composer's
	// restore effect depends on it, and a stream of deltas must not re-run it (review 2595 D-N1).
	const conversationNow = state.status === "ready" ? state.conversation : null;
	const idle = conversationNow !== null && runningRunIdOf(conversationNow, live) === null;
	const unsent = idle ? conversationNow.unsentTurn : null;
	const shownEnd = useMemo((): HarnessTurnEnd | null => {
		if (ended) return ended;
		return unsent ? { runId: unsent.runId, outcome: unsent.outcome, error: unsent.error, notRun: true } : null;
	}, [ended, unsent]);

	// Each ended turn's reply as Markdown, keyed by its last message: joined once per transcript, not per streamed delta.
	// A turn that began before the window is joined by the host from all of its messages, once copied.
	const sessionId = readyConversation?.sessionId;
	const replyCopies = useMemo(() => {
		const copies = new Map<number, string | (() => Promise<string>)>();
		for (const [end, indices] of replyTurns(messages, runStarts, runningNow)) {
			const text = turnMarkdown(messages, indices);
			if (!text || (hasNewer && cutAtEnd(messages, end))) continue;
			const { id } = messages[end];
			const whole = async () => {
				const reply = sessionId === undefined ? null : await api.request.getHarnessReplyMarkdown({ projectId, taskId, sessionId, entryId: id });
				if (reply === null) throw new Error("The reply is no longer in the conversation");
				return reply;
			};
			copies.set(end, hasOlder && beganBefore(messages, indices[0], runStarts) ? whole : text);
		}
		return onShownReply(copies, messages, discussed.hidden);
	}, [messages, discussed, runStarts, runningNow, hasOlder, hasNewer, sessionId, projectId, taskId]);

	// What the card under an answer may do: it writes as the user, so only where the composer could.
	const canRewrite = !!readyConversation?.composer.choice && !readyConversation.newerVersion && !hibernated && !payment && !dockedApproval && readyConversation.handoff?.state !== "preparing";
	const working = runningNow !== null || !!readyConversation?.runningPrompt;
	const { onSending } = paging;
	const answerActions = useMemo<AnswerActions>(() => ({
		projectId, taskId, canRewrite, working, onHidden: focusComposer,
		send: async (text) => {
			const landed = onSending();
			try {
				const result = await sendOnce({ projectId, taskId }, (sendId) => api.request.sendHarnessMessage({ projectId, taskId, text, composed: true, sendId }));
				if ("runId" in result) landed();
			} catch (err) {
				toast.error(t(err instanceof DeliveryUnknownError ? "harness.sendUnknown" : "harness.sendFailed", { error: String((err as Error)?.message ?? err) }));
			}
		},
	}), [projectId, taskId, canRewrite, working, focusComposer, onSending, t]);

	const replyBlock = replyBlocked(readyConversation, task, hibernated);
	const replyChat = useMemo<ReplyChat>(() => ({ projectId, taskId, blocked: replyBlock, onSending }), [projectId, taskId, replyBlock, onSending]);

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
	// The host's record of the parked batch (H4b-2a), with its expiry checked on the host.
	const pendingApproval = running === null && !newerVersion && !state.conversation.approval?.live ? state.conversation.approval : null;
	// The running turn waits for the user before a call that can change things (H4b-2b).
	const liveApproval = running !== null && state.conversation.approval?.live && !state.conversation.approval.subagent ? state.conversation.approval : null;
	// Opened onto a running turn: its earlier messages are stored, and a tool after its prompt may still run.
	const lastPrompt = messages.map((message) => message.role).lastIndexOf("user");
	const storedToolsRun = running !== null && shownLive !== null && !livePrompt;
	// A run that goes on for one that died has no prompt of its own: the dead run's calls do not run in it.
	const beganAt = (running && runStarts.get(running)) || "";
	const beforeRun = Math.max(lastPrompt, messages.map((message) => message.at < beganAt).lastIndexOf(true));
	const openStoredTools = storedToolsRun
		? messages
				.slice(beforeRun + 1)
				.flatMap((message) => (message.role === "assistant" ? message.blocks : []))
				.filter((block) => block.kind === "tool" && !block.result && !tools[block.id]?.result)
		: [];
	const lastOpen = openStoredTools[openStoredTools.length - 1];
	const runningStoredTool = lastOpen?.kind === "tool" ? lastOpen.name : null;
	const activity = liveTurn && !quietLive ? activityOf(liveTurn, tools, runningStoredTool, storedToolsRun) : null;
	const turnClock = liveTurn && liveStats?.runId === liveTurn.runId ? liveStats : null;
	const phase = turnClock?.stats?.phase;
	const pausedForRestart = restartWait.paused.some((chat) => harnessConversationKey(chat.taskId, chat.chatId) === taskId);
	const activityLabel = pausedForRestart
		? t(restartWait.source === "quit" ? "harness.activityPausedForQuit" : "harness.activityPausedForRestart")
		: phase?.kind === "not-responding"
		? t("harness.activityNotResponding")
		: liveTurn?.compact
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
	const turnEnds = onShownReply(runLastMessages(messages, runStarts, running), messages, discussed.hidden);
	const runStats = { ...windowRuns?.stats, ...state.conversation.runStats };
	const runMcp = { ...windowRuns?.mcp, ...state.conversation.runMcp };
	const runTopics = { ...windowRuns?.topics, ...state.conversation.runTopics };
	if (hasNewer) for (const end of turnEnds.keys()) if (cutAtEnd(messages, end)) turnEnds.delete(end);
	const newestEnded = hasNewer ? null : [...turnEnds.values()].filter((runId) => runStats[runId]).sort((a, b) => ((runStarts.get(a) ?? "") < (runStarts.get(b) ?? "") ? 1 : -1))[0] ?? null;
	const lastMessage = messages[messages.length - 1];
	// A discussion that stopped is asked again from its own card.
	const recovery = idle && !newerVersion && !hasNewer && !discussed.quietEnd ? state.conversation.recovery : undefined;
	// A send still starting has no run to show live yet.
	const starting = !live && !hasNewer && running === null ? state.conversation.runningPrompt : undefined;
	const preview = recovery?.preview ?? (starting && !onlyDiscussions(starting.parts) ? starting : undefined);
	const empty = messages.length === 0 && jobs.length === 0 && !live && !recovery && !preview && !handoff && !chat?.continuationError;
	// A chat with nothing in it yet shows its summary's wait or failure where the conversation will be, not in a corner.
	const handoffAlone = !!handoff && messages.length === 0 && !live && !recovery && (handoff.state === "preparing" || handoff.state === "failed" || !handoff.summary);
	// The record says whether a preparing chat still migrates: a newer choice drops the mark. Settling keeps the answer.
	if (chat?.handoff?.state === "preparing") {
		if (chat.promoteOnHandoff?.migrate) migratedChats.add(taskId);
		else migratedChats.delete(taskId);
	}
	const migrating = migratedChats.has(taskId);
	const model = composer.choice?.model ? `${composer.choice.model.provider}/${composer.choice.model.id}` : t("harness.modelDefault");
	// Only while idle, nothing waits for a decision, and the message is shown as its own bubble.
	const editableId = running === null && !newerVersion && !hibernated && composer.choice && !state.conversation.approval ? editableMessageId([...(earlierPrompts ?? []), ...tailMessages]) : null;
	const editable = editableId && !(shownMessages.current.some((message, index) => message.id === editableId && folded.has(index))) ? ([...(earlierPrompts ?? []), ...tailMessages].find((message) => message.id === editableId) as Extract<HarnessTranscriptMessage, { role: "user" }>) : null;
	const editablePastes = editable?.parts?.filter(isPastedPart);
	const startEdit = editable ? () => setEditing({ entryId: editable.id, text: editable.text, ...(editable.images ? { images: editable.images } : {}), ...(editablePastes?.length ? { pastes: editablePastes } : {}) }) : undefined;
	// Only while its message can still be edited: a turn that started meanwhile ends the edit (W3).
	const activeEdit = editing && editing.entryId === editable?.id ? editing : null;
	// A run held for an answer or an approval is the user's to answer: Escape never throws it away.
	const decisionOpen = openQuestions.some((question) => question.waitUntil) || !!liveApproval;
	escapeStops.current = running !== null && !decisionOpen;
	const decisions: DockedDecision[] = [
		...(payment ? [{ key: PAYMENT_DECISION, label: t(payment.declined ? "harness.paymentDeclinedHeading" : "harness.paymentHeading"), card: <PaymentQuestionCard projectId={projectId} taskId={taskId} question={payment} otherAccounts={!!composer.accounts?.some((entry) => entry.signedIn && entry.id !== payment.accountId)} onAnswered={setComposer} onSignIn={() => navigate({ screen: "settings", section: "accounts" })} /> }] : []),
		...(dockedApproval ? [{ key: APPROVAL_DECISION, label: approvalHeading(t, dockedApproval), card: <ApprovalCard approval={dockedApproval} onDecide={decideApproval} projectId={projectId} taskId={taskId} docked /> }] : []),
		...taskApprovals.map((asked) => ({
			key: taskApprovalDecision(asked),
			label: asked.task.title,
			task: asked.task.seq,
			// Read in full before it is answered, and here the task around it is out of sight.
			tall: true,
			card: <ApprovalCard approval={asked.approval} from={t("harness.approvalFromTask", { task: formatTaskRefFor(asked.task.seq, asked.task.projectId, projectId), title: asked.task.title })} onDecide={(binding, run) => decideTaskApproval({ projectId, taskId }, asked, binding, run)} projectId={projectId} taskId={taskId} docked />,
		})),
		...(subagentSetup.length ? [{ key: SUBAGENT_SETUP_DECISION, label: t(subagentSetup.some((item) => item.images) ? "subagentRoles.imagesHeading" : subagentSetup.every((item) => item.replaces) ? "subagentRoles.replaceHeading" : "subagentRoles.title"), tall: true, card: <SubagentSetupCard projectId={projectId} taskId={taskId} items={subagentSetup} /> }] : []),
		...kindProposals.map((proposal) => ({ key: `${KIND_PROPOSAL_DECISION}${proposal.id}`, label: t("subagentKinds.proposalTitle", { name: proposal.input.name }), tall: true, card: <SubagentKindProposalCard projectId={projectId} taskId={taskId} proposal={proposal} /> })),
		...(docksQuestions ? forUser(openQuestions) : []).map((question) => ({
			key: questionDecision(question.id),
			label: plainRefs(visibleApprovalText(question.question)),
			...(question.about ? { task: question.about.seq } : {}),
			priority: question.priority ?? DEFAULT_PRIORITY,
			tall: !!question.items || !!question.pictures || !!question.waits || !!question.context || !!question.consequences || !!question.passed?.earlier,
			card: (
				<QuestionCard key={question.id} question={question} onAnswer={answerQuestion} onDismiss={dismissQuestion} running={running !== null} projectId={projectId} taskId={taskId} docked />
			),
		})),
	];
	const heldQuestions = docksQuestions ? openQuestions.filter((question) => question.coordinator) : [];
	const topicsWait = !readOnly && (topicsTab === "hidden" || (topics && !docksQuestions)) ? waitingTopics : 0;
	const listAside = (key: typeof AWAY_TAB | typeof DECIDED_TAB, list: AwayListName, tab: AwayTab): DockedAside => ({
		key,
		label: t(AWAY_TITLES[list]),
		count: tab.count,
		alarm: tab.unseen.some((entry) => entry.kind === "bad"),
		...(tab.unseen[0] ? { beside: visibleApprovalText(awayLine(tab.unseen[0])) } : {}),
		onOpen: tab.onOpen,
		card: <AwayCard key={tab.opened ? "open" : "shut"} list={list} opened={tab.opened ?? { fresh: tab.unseen, all: null }} never={!bothLists?.[list].total} projectId={projectId} taskId={taskId} topics={topics} />,
	});
	// A coordinator's two stay for good, read or empty: closing one never puts its entries out of reach.
	const asides: DockedAside[] = readOnly ? [] : [
		...(heldQuestions.length ? [{
			key: HELD_TAB,
			label: t("harness.questionHeldCount", { count: String(heldQuestions.length) }),
			holds: heldQuestions.map((question) => questionDecision(question.id)),
			card: <div className="flex flex-col gap-2">{heldQuestions.map((question) => <QuestionCard key={question.id} question={question} onAnswer={answerQuestion} onDismiss={dismissQuestion} running={running !== null} projectId={projectId} taskId={taskId} />)}</div>,
		} satisfies DockedAside] : []),
		...(composer.coordinator || bothLists ? [listAside(AWAY_TAB, "news", newsTab), listAside(DECIDED_TAB, "decided", decidedTab)] : []),
	];

	// In reading order: each row's gutter depends on the rows above it.
	const timeOf = gutterTimes();
	const speaker = gutterSpeakers();
	let joinedUntil = -1;
	const newestCopy = hasNewer ? -1 : Math.max(-1, ...replyCopies.keys());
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
		const superseded = message.role === "assistant" && message.error && (messages[index + 1]?.role === "assistant" || messages.slice(index + 1).find((next) => next.role !== "user" || !next.steered)?.role === "images-left-out" || (index > lastPrompt && (recovery || (running && !livePrompt))));
		if (superseded && message.role === "assistant" && message.blocks.length === 0) return null;
		// Never the index: the page slides as messages arrive, and an index in the key would mount every row again.
		const key = message.id;
		if (message.role === "user") {
			const traced = onlyDiscussions(message.parts) ? discussions.standing(message.parts) : null;
			if (traced?.length === 0) return null;
			speaker("you");
			if (traced) return <DiscussionTrace key={key} {...timeOf(message.at)} parts={traced} entries={message.id} topics={topics} has={discussions.has} onShow={discussions.show} />;
			return <UserMessage key={key} {...timeOf(message.at)} text={message.text} parts={message.parts} entryId={message.id} images={message.images} folds={message.folds} steered={message.steered} projectId={projectId} taskId={taskId} edited={message.edited} onEdit={message.id === editable?.id ? startEdit : undefined} editing={activeEdit?.entryId === message.id} />;
		}
		if (message.role === "approval") {
			return (
				<ItemScopeContext.Provider key={key} value={storedItemScope(message.id)}>
					<StreamRow {...timeOf(message.at)} entries={message.id}>
						<ApprovalRecord decision={message.decision} blocks={message.blocks} projectId={projectId} taskId={taskId} />
					</StreamRow>
				</ItemScopeContext.Provider>
			);
		}
		if (message.role === "crash-continuation") {
			return (
				<StreamRow key={key} {...timeOf(message.at)} glyph={speaker("dev3")} entries={message.id}>
					<h3 className="text-sm text-fg-2">{t("harness.crashContinuation")}</h3>
				</StreamRow>
			);
		}
		if (message.role === "images-left-out") {
			return (
				<StreamRow key={key} {...timeOf(message.at)} glyph={speaker("dev3")} entries={message.id}>
					<div className="flex flex-col gap-1 text-sm text-fg-2" data-testid="harness-images-left-out">
						{message.tooMany && <p>{t("harness.oldestImagesLeftOut")}</p>}
						{message.attached && !message.tooMany && <p>{t("harness.attachedImageLeftOut")}</p>}
						{message.returned && !message.tooMany && <p>{t(message.toolImages ? "harness.toolImagesLeftOut" : "harness.toolImageLeftOut")}</p>}
					</div>
				</StreamRow>
			);
		}
		if (message.role === "compaction") {
			speaker(null);
			return <CompactionDivider key={key} entryId={message.id} tokensBefore={message.tokensBefore} />;
		}
		const joinedHere = joinedRun?.lead === index ? joinedRun : null;
		const run = joinedHere ?? merged.get(index);
		if (run) joinedUntil = run.last;
		const blocks = run?.blocks ?? restOf.get(index) ?? message.blocks;
		const waitsHere = pendingApproval && blocks.some((block) => block.kind === "tool" && block.id === pendingApproval.calls[0]?.toolCallId);
		return (
			<ItemScopeContext.Provider key={key} value={storedItemScope(message.id)}>
				{switches.has(index) && (
					<div className="flex items-center gap-3 text-xs text-fg-muted" data-testid="harness-model-divider">
						<span aria-hidden className="h-px flex-1 bg-edge" />
						{accountSwitches.has(index) && (
							<span data-testid="harness-account-divider">
								{t("harness.accountChanged")} <RunAccountName run={accountSwitches.get(index)!} />
							</span>
						)}
						{accountSwitches.has(index) && dividers.has(index) && <span aria-hidden>·</span>}
						{dividers.has(index) && <span>{t("harness.modelChanged", { model: dividers.get(index) as string })}</span>}
						<span aria-hidden className="h-px flex-1 bg-edge" />
					</div>
				)}
				<ToolAbortRunContext.Provider value={storedToolsRun && index > beforeRun ? running : null}>
				<AgentMessage
					entries={[...messages.slice(index, (run?.last ?? index) + 1).map((shown) => shown.id), ...(answeredBy.has(index) ? [answeredBy.get(index)] : [])].join(" ")}
					blocks={blocks}
					scopes={run?.scopes}
					batches={run?.batches}
					streaming={joinedHere !== null && !!liveTurn?.open && liveSegments.length === 1 && joined === firstSegment?.blocks.length}
					tools={tools}
					toolsRun={storedToolsRun && index > beforeRun}
					heldIds={heldIds}
					waitingIds={waitingIds}
					error={superseded ? undefined : failureText(t, message)}
					stopped={message.stopped}
					overtaken={isSteer(messages[(run?.last ?? index) + 1])}
					dropped={message.dropped}
					questions={questions}
					questionAnswer={answers.get(index)}
					answeredHere={answeredBy.has(index) || answers.has(index)}
					{...timeOf(message.at)}
					glyph={speaker("agent")}
					projectId={projectId}
					taskId={taskId}
					turnStats={turnEnds.has(index) ? runStats[turnEnds.get(index) as string] : undefined}
					newestTurn={turnEnds.get(index) === newestEnded}
					topics={turnEnds.has(index) ? runTopics[turnEnds.get(index) as string] : undefined}
					mcpProblems={turnEnds.has(index) ? runMcp[turnEnds.get(index) as string] : undefined}
					{...replyCopy(index, run?.last ?? index)}
				/>
				</ToolAbortRunContext.Provider>
				{waitsHere && pendingApproval.expired && <StreamRow><ApprovalCard approval={pendingApproval} onDecide={decideApproval} projectId={projectId} taskId={taskId} /></StreamRow>}
			</ItemScopeContext.Provider>
		);
	});
	// Before the row, wherever its message shows; a folded row's loss is said by the row it is in.
	const gapRows = messageRows.map((row, index) => (row && messages[index].gap ? <Fragment key={`gap:${messages[index].id}`}><HistoryGap />{row}</Fragment> : row));
	/** Mends the very sign-in the job failed on, without leaving its card. An account that is gone is a matter for Settings. */
	const mendAccount = ({ accountId, failure, projectId: jobProject, taskId: jobTask, retryRunId }: CoordinatorJob) => {
		const account = composer.accounts?.find((entry) => entry.id === accountId);
		if (!account || !failure) return navigate({ screen: "settings", section: "accounts" });
		jobSignIn.open(account, { startWith: { provider: failure.provider, method: failure.credential }, onSucceeded: async () => {
			if (!failure.borrowed) return;
			const went = await goOnAfterSignIn({ projectId: jobProject, taskId: jobTask, retryRunId, goOn: t("harness.goOn") }).catch(() => false);
			if (!went) toast.error(t("harness.retryUnavailable"));
		} });
	};
	const jobCard = (job: CoordinatorJob) => (
		<JobCard key={`job:${job.taskId}`} job={job} projectId={projectId} coordinatorId={taskId} onAsk={focusComposer} onAccounts={() => mendAccount(job)} />
	);
	// A job's card stands where it was given, between the messages around it; one older than this page is on that page.
	// dev3 starts a ready example before the words reach this chat: its card still stands below them.
	const jobAt = ({ at }: CoordinatorJob) => (!hasOlder && messages[0]?.role === "user" && at < messages[0].at ? messages[0].at : at);
	const jobRows = messages.map((message, index) => jobs.filter((job) => jobAt(job) < message.at && (index === 0 ? !hasOlder : jobAt(job) >= messages[index - 1].at)).map(jobCard));
	const latestJobs = hasNewer ? [] : jobs.filter((job) => messages.length === 0 || jobAt(job) >= messages[messages.length - 1].at);
	const startedInTurn = (job: CoordinatorJob) => !!live?.startedAt && (job.at >= live.startedAt || (messages.length === 0 && !hasOlder));
	const streamRows = groupTopics(messages, gapRows.map((row, index) => (jobRows[index].length ? <Fragment key={`jobs:${messages[index].id}`}>{jobRows[index]}{row}</Fragment> : row)));
	const showLivePrompt = livePrompt !== null && !liveFolded && !quietLive;
	const livePromptTime = showLivePrompt ? timeOf(live?.startedAt) : null;
	if (showLivePrompt) speaker("you");
	const liveRows = liveTurn && !quietLive
		? liveSegments.flatMap((segment, index) => {
				const last = index === liveSegments.length - 1;
				const rows: ReactNode[] = [];
				const from = index === 0 && joinedRun ? joined : 0;
				if (segment.blocks.length > from)
					rows.push(
						<ItemScopeContext.Provider key={`live:${index}`} value={liveItemScope(liveTurn.runId)}>
							<ToolAbortRunContext.Provider value={liveTurn.runId}>
								<AgentMessage blocks={from ? segment.blocks.slice(from) : segment.blocks} entryIds={from ? segment.entryIds.slice(from) : segment.entryIds} batches={from ? segment.batches.slice(from) : segment.batches} tools={tools} questions={questions} toolsRun heldIds={heldIds} waitingIds={waitingIds} projectId={projectId} taskId={taskId} streaming={last && liveTurn.open} glyph={speaker("agent")} />
							</ToolAbortRunContext.Provider>
						</ItemScopeContext.Provider>,
					);
				if (segment.steer && !onlyDiscussions(segment.steer.parts)) {
					speaker("you");
					rows.push(<UserMessage key={`steer:${segment.steer.id}`} {...timeOf(segment.steer.at)} text={segment.steer.prompt} parts={segment.steer.parts} imageCount={segment.steer.images} pendingInbox={segment.steer.id} steered projectId={projectId} taskId={taskId} />);
				}
				return rows;
			})
		: [];

	return (
		<HarnessAccountsContext.Provider value={readyConversation?.composer.accounts ?? NO_ACCOUNTS}>
		<section
			ref={viewRef}
			data-testid="harness-conversation-view"
			data-conversation={`${projectId}/${taskId}`}
			aria-label={t("harness.conversationLabel")}
			className="harness-chat relative flex h-full w-full min-h-0 flex-col bg-base"
			// Files dropped on the stream go to the composer: never the browser opening the file.
			onDragOver={(e) => hasFiles(e.dataTransfer) && e.preventDefault()}
			onDrop={(e) => {
				if (!hasFiles(e.dataTransfer)) return;
				e.preventDefault();
				dropFiles.current?.(filesOf(e.dataTransfer.files));
			}}
		>
			<p className="sr-only" aria-live="polite">
				{announcement}
			</p>
			<div className="harness-chat-view relative min-h-0 flex-1">
				<div ref={scrollRef} onScroll={onScroll} onWheel={onWheel} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={onTouchEnd} onPointerDown={onPointerDown} onFocus={onFocus} className="absolute inset-0 scroll-pb-4 overflow-y-auto [overflow-anchor:none]" data-testid="harness-transcript">
					<ReplyChatContext.Provider value={replyChat}>
					<RestartedSubagentsContext.Provider value={subagents?.restarted ?? NO_RESTARTS}>
					<OpenToolsContext.Provider value={openToolsValue}>
					<FixedToolsContext.Provider value={fixedIds}>
					<StepChoicesContext.Provider value={stepChoicesValue}>
					<StoryPlaceContext.Provider value={storyPlace}>
					<AnswerActionsContext.Provider value={answerActions}>
					<OpenableTopics.Provider value={(topics && state.status === "ready" && state.conversation.discussions) || NO_DISCUSSIONS}>
					{empty ? (
						<div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
							<h2 className="text-sm font-medium text-fg-2 text-balance">{t("harness.emptyTitle")}</h2>
							<p className="max-w-sm text-xs text-fg-muted text-pretty">{t("harness.emptyWho")}</p>
							{composer.choice && !composer.needsModel && <p className="max-w-sm text-xs text-fg-muted text-pretty">{t("harness.emptyBody", { model })}</p>}
							{/* The first message is the likeliest to be refused before it runs: its reason shows here too (review 2595 W2). */}
							{shownEnd && <div className="mt-3"><TurnEndLine end={shownEnd} /></div>}
						</div>
					) : handoffAlone && handoff ? (
						handoff.state === "preparing"
							? <HandoffProgress conversationKey={taskId} handoff={handoff} migrating={migrating} source={handoffSource} />
							: <HandoffFailed handoff={handoff} migrating={migrating} />
					) : (
						<>
						<PageEdge side="older" more={hasOlder} status={paging.edges.older} onLoad={paging.load} />
						{/* The stream rows' container (StreamRow). Its size containment also makes it the containing block of fixed descendants: portal a popover. */}
						<div ref={contentRef} className={`${HARNESS_COLUMN} harness-stream flex flex-col gap-5 pb-4 pt-5 [container-type:inline-size]`} style={chatTextScaleStyle(textScale)} data-testid="harness-stream">
							{handoff && !hasOlder && (
								<ConversationHandoff handoff={handoff} onToggle={rest} />
							)}
							{chat?.continuationError && <p role="alert" className="text-sm text-danger">{t("harness.continuationFailed")}</p>}
							{streamRows}
							{latestJobs.filter((job) => !startedInTurn(job)).map(jobCard)}
							{preview && <UserMessage {...timeOf(preview.at)} text={preview.text} parts={preview.parts} imageCount={preview.images} projectId={projectId} taskId={taskId} />}
							{livePrompt && showLivePrompt && onlyDiscussions(livePrompt.parts) && <DiscussionTrace {...livePromptTime} parts={livePrompt.parts} topics={topics} has={discussions.has} onShow={discussions.show} />}
							{livePrompt && showLivePrompt && !onlyDiscussions(livePrompt.parts) && <UserMessage {...livePromptTime} text={livePrompt.prompt} parts={livePrompt.parts} sentImages={sentImagesOf(taskId, livePrompt.runId)} imageCount={livePrompt.images} pendingRun={livePrompt.runId} projectId={projectId} taskId={taskId} />}
							{liveRows}
							{latestJobs.filter(startedInTurn).map(jobCard)}
							{!live && latestJobs.length === 0 && jobs.some((job) => job.state === "done") && <WorkQuestion />}
							{!hasNewer && liveApproval?.expired && <StreamRow><ApprovalCard approval={liveApproval} onDecide={decideApproval} projectId={projectId} taskId={taskId} /></StreamRow>}
							{!hasNewer && untold.map((part) => (
								<StreamRow key={part.subagent.subagentId} glyph="subagent">
									<SubagentResultCard part={part} projectId={projectId} taskId={taskId} />
								</StreamRow>
							))}
							{!hasNewer && untoldCommands.map((part) => (
								<StreamRow key={part.commandId} glyph="command">
									<CommandResultCard part={part} projectId={projectId} taskId={taskId} />
								</StreamRow>
							))}
							{activity && !liveApproval && (
								// Exactly where the turn's figures will stand: its end moves nothing.
								<StreamRow className="harness-turn-status">
									<TurnStatus label={activityLabel} stats={turnClock?.stats ?? null} receivedAt={turnClock?.receivedAt ?? clockFallback} />
								</StreamRow>
							)}
							{recovery?.wait && !hibernated && (
								<StreamRow>
									<RetryWait projectId={projectId} taskId={taskId} recovery={recovery} wait={recovery.wait} blocked={!!activeEdit} refresh={reload} />
								</StreamRow>
							)}
							{composer.limitWait && !recovery && !hibernated && (
								<StreamRow>
									<LimitWaitNote taskId={taskId} until={composer.limitWait.until} />
								</StreamRow>
							)}
							{recovery && (!recovery.wait || hibernated) && (
								<StreamRow>
									<TurnRecovery
										key={recovery.runId}
										projectId={projectId}
										taskId={taskId}
										recovery={recovery}
										blocked={!!(hibernated || handoff?.state === "preparing" || activeEdit || pendingApproval)}
										signedIn={!!composer.account?.signedIn}
										refresh={reload}
										focusComposer={focusComposer}
										account={runAccounts[recovery.runId] ?? (composer.account?.label ? { accountId: composer.account.id, label: composer.account.label, provider: composer.choice?.model?.provider ?? null } : null)}
										openAccounts={() => navigate({ screen: "settings", section: "accounts" })}
										onMoved={async (from, model) => {
											// The next message follows the retry, unless the user has since pointed the message box elsewhere.
											const now = latestState.current;
											const choice = now.status === "ready" ? now.conversation.composer.choice : null;
											if (choice?.accountId === from.accountId && (choice.model ? modelKey(choice.model) === modelKey(from.model) : from.isDefault)) await setModel(model);
										}}
									/>
								</StreamRow>
							)}
							{!hasNewer && !recovery && !live && !discussed.quietEnd && shownEnd && shownEnd.outcome !== "settled" && !(shownEnd.outcome === "aborted" && lastMessage?.role === "assistant" && lastMessage.stopped) && (
								<StreamRow>
									<TurnEndLine end={shownEnd} />
								</StreamRow>
							)}
							{!hasNewer && decisions.length > 0 && <StreamRow><DecisionMarker taskId={taskId} count={decisions.length} onInView={setMarkerInView} /></StreamRow>}
							{offered && <div aria-hidden className={CHAT_STRIP_CLEARANCE} data-testid="harness-completion-clearance" />}
						</div>
						{hasNewer && <PageEdge side="newer" more status={paging.edges.newer} onLoad={paging.load} />}
						</>
					)}
					</OpenableTopics.Provider>
					</AnswerActionsContext.Provider>
					</StoryPlaceContext.Provider>
					</StepChoicesContext.Provider>
					</FixedToolsContext.Provider>
					</OpenToolsContext.Provider>
					</RestartedSubagentsContext.Provider>
					<div ref={floorRef} aria-hidden className="pointer-events-none invisible absolute start-0 top-0 w-px" data-testid="harness-scroll-floor" />
					{discussions.layer}
					</ReplyChatContext.Provider>
					{replyComments.menu}
				</div>
				<ChatSearch projectId={projectId} taskId={taskId} viewRef={viewRef} clickedInside={clickedInside} scrollRef={scrollRef} revision={stored?.[stored.length - 1]?.id ?? ""} nav={paging.nav} openRef={openSearch} />
				{/* The completion offer floats over the chat's end; while it waits, `CHAT_STRIP_CLEARANCE` keeps that place free. */}
				<div className={`${HARNESS_COLUMN} pointer-events-none absolute inset-x-0 bottom-0 z-[5]`}>{completion}</div>
			</div>
			{replyComments.dock}
			<div className="contents" data-chat-stack="">
			<DecisionDock
				taskId={taskId}
				decisions={decisions}
				away={awayCards.length > 0 ? { count: awayCards.length, urgent: awayCards[0].kind === "permission", line: <WaitingLine key="away" cards={awayCards} newest={newestCard} projectId={projectId} taskId={taskId} onShow={showWaitingCard} onGone={focusComposer} /> } : null}
				asides={asides}
				lead={topicsWait > 0 && <TopicsWaiting taskId={taskId} count={topicsWait} />}
				jumps={!empty && !handoffAlone && (
					<UserJump viewRef={viewRef} clickedInside={clickedInside} {...userJump}
						onLatest={(!stuck && !nearEnd && !markerInView) || hasNewer ? showLatest : undefined} />
				)}
				onEmpty={focusComposer}
			/>
			{/* Between what waits for the user and what merely runs. */}
			<ExtensionFaults projectId={projectId} taskId={taskId} faults={readyConversation?.extensionFaults ?? NO_FAULTS} onGone={focusComposer} />
			<SubagentStrip active={subagents?.active ?? NO_SUBAGENTS} commands={commands?.active} failed={commands?.failed} projectId={projectId} taskId={taskId} tight={decisions.length > 0} onEmpty={focusComposer} />
			</div>
			<HarnessComposer
				recovering={!!recovery?.failure?.borrowed}
				handoffPending={handoff?.state === "preparing"}
				handoffFailed={handoff?.state === "failed" || !!chat?.continuationError}
				inputRef={composerInput}
				projectId={projectId}
				taskId={taskId}
				composer={composer}
				queue={state.conversation.queue}
				runningRunId={running}
				newerVersion={newerVersion}
				questionPending={docksQuestions && openQuestions.length > 0 && running === null}
				approvalPending={pendingApproval !== null && !pendingApproval.expired}
				givesJobs={jobs.length > 0}
				decisionOpen={decisionOpen}
				lastEnd={shownEnd?.notRun && (running || recovery) ? null : shownEnd}
				hibernated={hibernated}
				terminalAgents={terminalAgents}
				onWake={onWake}
				onMode={setMode}
				onModel={setModel}
				onThinkingLevel={setThinkingLevel}
				onAccount={setAccount}
				onContextBudget={setContextBudget}
				navigate={navigate}
				editing={activeEdit}
				onEditLast={startEdit}
				onEditEnd={() => setEditing(null)}
				onEditResume={(kept) => {
					if (!editable || editable.id !== kept.entryId) return false;
					setEditing({ entryId: editable.id, text: editable.text, resume: kept });
					return true;
				}}
				onSending={paging.onSending}
				onBehind={reload}
				dropRef={dropFiles}
				escapeRef={escapeTurn}
				findRef={openSearch}
				history={history}
			/>
			{jobSignIn.modal}
		</section>
		</HarnessAccountsContext.Provider>
	);
}

