/**
 * A harness task's conversation on the host (H2b): its transcript, the composer's account and
 * model (design option B: host-owned, kept per task in its D2 folder), and sending a message as
 * one turn whose events are pushed to the renderer. Never imports pi.
 */
import { type ChatExtensionFault, countsToPause } from "../../shared/extension-faults";
import type { ExtensionFault } from "./extension-guard";
import { extensionNote } from "./extension-guard";
import { randomUUID } from "node:crypto";
import { delimiter, join } from "node:path";
import { releasedWork, workBeside, type WorkBeside } from "./beside";
import { LongRetryClock, longRetryDue, type LongRetryPlan, longRetryPlan } from "./long-retry";
import { filedRepliesAfter, matterAsk, type Reply, replyRecords, storedReplies, unfiledRuns } from "./reply-filing";
import { noAnswer, ResumeLane } from "./retry";
import { newFlag, setFlag } from "./shared-flag";
import { checkpointBinding, clearInput, matchesInput, recoveryFor, type RetryInput, type RetryPlan } from "./recovery";
import { mkdirSync } from "node:fs";
import { type HarnessContextManifest, parseHarnessContextItems, parseHarnessContextManifest, withContextSkills, dateNewTools } from "../../shared/harness-context";
import type { HarnessProviderFailure } from "../../shared/harness-provider-failure";
import { AWAY_NEWS_KINDS, type HarnessAwayEntry, type HarnessAwayFacts, MAX_NEWS_CHARS, MAX_UNSEEN_NEWS } from "../../shared/harness-away";
import { questionOrder } from "../../shared/question-order";
import type { HarnessContextChange, HarnessContextChoices, HarnessContextChoicesState } from "../../shared/harness-context-choices";
import { clearContextManifest, readContextManifest, writeContextManifest } from "./context-store";
import { forgetSessionChoices, markChoicesApplied, readContextChoices, saveContextChange, saveServerLoad } from "./context-choices";
import { type ChatPayment, dev3FallbackAccount, type HarnessSignIn, type HarnessSignInKind, hasSubscription, isSubscriptionSignIn, type PaymentKind, paymentNow, providerFamily } from "../../shared/harness-accounts";
import { isAutoAccountId } from "../../shared/agent-accounts";
import type { TaskSubscriptions } from "../../shared/provider-subscriptions";
import type { ChatSubscriptions } from "./chat-subscriptions";
import { activeBudget, budgetOnModel, budgetProblems, type HarnessContextBudget, type HarnessContextBudgets, type ModelContext, parseContextBudget, sameBudget } from "../../shared/harness-context-budget";
import type { HarnessContextLimitsSetting } from "../../shared/harness-context-limits";
import { dev3DefaultModel, dev3ModelOrder, sameBedrockModel } from "../../shared/agent-live-models";
import type {
	HarnessPaymentQuestion,
	HarnessComposerAccount,
	HarnessRunAccount,
	HarnessComposerChoice,
	HarnessAgentMessagePart,
	HarnessComposerState,
	HarnessConversation,
	HarnessConversationEvent,
	HarnessModelOption,
	HarnessThinkingLevel,
	HarnessUsage,
	HarnessContextBudgetChange,
	HarnessContextBudgetSaved,
	HarnessEffortDefaults,
	HarnessModelRef,
	HarnessStreamBlock,
	HarnessApproval,
	HarnessApprovalBinding,
	HarnessApprovalCall,
	HarnessPendingSource,
	HarnessPictureRead,
	HarnessPromptImage,
	HarnessQueue,
	HarnessQueueItem,
	HarnessQueuedMessage,
	HarnessSteerRecall,
	HarnessSteerResult,
	HarnessUserPart,
	HarnessSubagents,
	HarnessCommandOutput,
	HarnessCommands,
	HarnessSubagentTranscript,
	HarnessQuestionPart,
	HarnessQuestions,
	HarnessTranscriptMessage,
	HarnessSteerInterruptOutcome,
	HarnessToolAbortOutcome,
	HarnessToolResult,
} from "../../shared/harness-conversation";
import { type HarnessEarlierAnswer, type HarnessSettledQuestion, ABORTABLE_TOOLS } from "../../shared/harness-conversation";
import { splitDev3Envelopes, userOwnWords } from "../../shared/dev3-chat-envelopes";
import { userTextWithoutMarks } from "../../shared/user-quotes";
import { discussionNeedsRetry, type FinishedTopicsCursor, type HarnessDiscussion, MAX_DISCUSSION_MESSAGES, MAX_DISCUSSION_TEXT_CHARS, MAX_DISCUSSIONS, MAX_TOPIC_ACTION_CHARS, MAX_TOPIC_TITLE_CHARS } from "../../shared/harness-discussions";
import { wrapButtonMessage } from "../../shared/agent-message-envelope";
import { composedPromptLength, editableMessageId, HARNESS_PROMPT_IMAGE_TYPES, isHarnessThinkingLevel, MAX_MESSAGE_CHARS, messageTokens, QUEUE_ROW_CHARS, overContextWindow, windowMessageChars, windowMessageTokens } from "../../shared/harness-conversation";
import { harnessTaskDataDir, type StorageProject } from "../../shared/project-storage";
import { assertAutoPays, runnableModel } from "./account-model";
import { type Dev3Mode, DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, dev3ConfigId, effectiveDev3Mode, foreignBypassFor, onAutoSubscription, parseDev3ConfigId } from "../../shared/dev3-agent";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { type HarnessAccountWorker, harnessToolEnv, harnessWorkerEnv, piOnlyEnvKeys } from "./account-worker";
import { type HarnessTurnChange, SUBAGENT_AWS_REASON } from "./board";
import { CONTEXT_MANIFEST_EVENT, CONTEXT_MANIFEST_FAILED_EVENT, CONTEXT_SKILLS_EVENT, EXTENSION_FAULT, type HarnessConfirmMessage, type HarnessEvent, type HarnessModelInfo, type HarnessSpend, type HarnessStopCause, type HarnessSystemPart, type HarnessTurnDecision, type HarnessTurnOutcome, type HarnessTurnRequest, MESSAGE_STORED, METER_CUT, STEER_DELIVERED, SUBAGENT_DIR, USAGE_LIMITS_EVENT, WORKER_ANSWERS, WORKER_SILENT } from "./protocol";
import { TopicLineFilter, withoutTopicLine } from "../../shared/harness-answer-topics";
import type { KnowledgeLevel, ProfileTopic } from "../../shared/user-profile";
import { levelNote } from "./level-notes";
import { appendLedger, conversationGeneration, currentConversation, extensionFaults, untoldExtensionFaults, harnessSessionId, type HarnessParked, type HarnessStoppedBy, type LedgerRecord, type LedgerTopicEvent, type LedgerWords, type PlannedRestart, latestRun, lastRunHeld, type PromptPiece, pendingApproval, readLedger, newestLedgerPiVersion, openRetryWait, runMcpProblems, runTopics, sameEvent, runStartsBetween, runStarts, runStats, lastRunInterrupted, unsentRun, runStartOf, runAccounts, runRoute } from "./ledger";
import { ANTHROPIC_PROVIDER } from "./anthropic-catalog";
import { approvalSummary, argsHash, visibleSummary } from "./approvals";
import { answers, approvalWords, type LiveApproval, liveApproval, sameBatch } from "./approval-view";
import { API_KEY_SPEND_PROVIDER, SUBSCRIPTION_SPEND_PROVIDER } from "./edit";
import { type LiveQuestion, type SubagentChat, type SubagentCommands, SubagentDesk, type SubagentDeskLimits, type SubagentRoutes } from "./subagent-desk";
import { namedSubagent } from "./subagent-kind-launch";
import { readSubagentKinds } from "./subagent-kind-store";
import { carriedNotices, readSubagentAnswer, type SubagentNotice, subagentNoticesOf, subagentPart, subagentsStartedAfter, subagentState, toldNotices } from "./subagent-state";
import { type HarnessSubagentCall, type HarnessSubagentReply, restartNotice, type SubagentMessage, subagentNotice, subagentSpend, subagentWaitsNotice } from "./subagents";
import type { HarnessCommandCall, HarnessCommandReply } from "./background-bash";
import { type CommandChat, CommandDesk, type CommandDeskDeps } from "./command-desk";
import { EndCollector } from "./end-collector";
import { commandNotice, commandPart, commandsStartedAfter, commandState, failedBeside, readCommandOutput, runningNotice } from "./command-state";
import { ToolProgress } from "./tool-progress";
import { acquireRunLock, runLockElsewhere, runLockLive } from "./lock";
import { type HarnessAskCall, type HarnessAskReply, NEW_TOPIC } from "./ask-user";
import type { AnswerChoice, EarlierChoice } from "./question-answer";
import { loadPictures, questionPictureFile, readQuestionPicture } from "./question-pictures";
import { aboutAnother, ASKED_CHECK_MS, copyOfQuestion, frontedQuestions, HELD_CHECK_MS, holdFor, heldText, joinedAnswer, type PassReason, type QuestionHolder, questionForCoordinator, reachedUser, receivedQuestion, sourceOfQuestion, userLeads } from "./coordinated-questions";
import type { ReportedDecision } from "./decision-tool";
import { formatTaskRefFor } from "../../shared/task-refs";
import { askedAs, clearedAnswer, earlierAnswer, heldAnswer, heldAnswers, owedSince, passedAnswer } from "./passed-answer";
import type { TaskAnswer } from "./task-question-tool";
import { type QuestionChat, type QuestionClock, QuestionDesk, realQuestionClock } from "./question-desk";
import type { OwnDecisionEvent, QuestionEvent } from "../../shared/attention-report";
import { questionEvent } from "./question-tally";
import { forUser, handOverOwed, MAX_ANSWER_CHARS, noticeRefused, noticeText, type OpenQuestion, type QuestionNotice, questionsAskedAfter, questionState } from "./questions";
import { DiscussionPreviews } from "./discussion-preview";
import type { HarnessDiscussionCall, HarnessDiscussionReply } from "./discussion-tool";
import { checkedAnchor, checkedDiscussionText, checkedMessageId, type DiscussionThread, discussionNotices, type DiscussionLive, discussionsAfter, discussionThreads, discussionView, finishedTopicsPage, shownDiscussions, sourceTopics, leftToAnswer, linkedTopics, namedTopic, newDiscussionId, openTopicsAbout, otherTask, severalTopics, owedAnswer, quotedMessage, removedDiscussions, wordsIn, takenWords, threadOf, topicListing, topicNote, topicPieces, topicResolver, topicText, unansweredMessage, unansweredQuestionOrMessage, unansweredRead, userWrote, withoutUnheardWords, wordsForTask } from "./discussions";
import type { AutonomyInForce } from "../../shared/coordinator-autonomy";
import { awayEntries, awayView, lastUserWords } from "./away";
import { askedBefore, ownDecisions } from "./own-decisions";
import type { OwnTaskDetails } from "./own-task-tool";
import type { JobOrder } from "./start-job-tool";
import { type LinkedTopic, TopicActionCloser, type TopicEvents } from "./topic-actions";
import { type HarnessTopicCall, type HarnessTopicReply, MAX_SETTLE_IDS, NEXT_PARAMETER, storedNext } from "./topic-tool";
import { createLogger } from "../logger";
import { enqueueInbox, fileNotice, type HarnessNoticePart, type InboxDrop, type InboxLogRecord, type InboxMessage, inboxBatch, inboxFileIds, inboxLedgerState, inboxPrompt, inQueueOrder, MAX_INBOX_MESSAGE_CHARS, noticePartOf, readInbox, readInboxLog, readInboxMessage, readQueueSettings, removeInboxMessages, rewriteInboxMessage, writeQueueSettings } from "./inbox";
import { returnLostSteers } from "./lost-steers";
import { requeueUnsentInput } from "./unsent-prompt";
import { batchParts, lineHasUserWords, pastedTextOf, splitComposedPrompt, userPartsReader, withUserParts } from "./user-parts";
import { parseNewsQuote } from "../../shared/harness-news-quote";
import { checkPromptPastes, composePrompt } from "./prompt-pastes";
import { HARNESS_LOCK_TAKEN_OVER, HarnessInboxTakenError, HarnessTaskBusyError, runHarnessTaskTurn, type HarnessTaskTurn } from "./run-turn";
import { type Lease, type RestartGate, restartGate, RestartSealedError } from "../restart-gate";
import { chatWorkKey, type RestartChat, type RestartCommands } from "../../shared/restart-wait";
import { type HarnessAccount, HarnessUnavailableError } from "./runner";
import { NO_AGENT_EXTENSIONS, trustedRefs, turnAgentExtensions, type TurnAgentExtensions, withoutPaused } from "./trusted-tier";
import type { ActiveAgentExtension } from "../extensions";
import { chosenPayment, type ChosenPayment, HarnessPaymentQuestionError, payingNow, type PaymentRoute, pickedPayment } from "./chat-payment";
import { checkPromptImages } from "./prompt-images";
import { appendThinkingTimes, ThinkingClock } from "./thinking-times";
import { LiveUsage, TrailingThrottle, TURN_STATS_PUSH_MS, TurnStatsTracker } from "./turn-stats";
import { dropTakenBack, keepTakenBack, readTakenBack } from "./taken-back";
import { clipMiddle, clipToolArgs, THINKING_LIMIT, toolProgressTail, toolResultView, wireCount } from "./tool-view";
import { endsTurn } from "./host-event";
import { findCardMessages, findUserMessage, readHistoryPage } from "./history-index";
import { replyTurns, turnMarkdown } from "../../shared/harness-reply-markdown";
import { type HarnessHistoryPage, type HarnessUserMessagePlace, type HistoryAnchor, hasWords, MAX_WINDOW_CHARS, messageChars } from "../../shared/harness-history";
import { readHarnessUsage } from "./session-usage";
import { findHarnessSessionFile, findSubagentSessionFile, liveSubagentSessionFile, readHarnessTranscript, readHarnessTranscriptFile, TRANSCRIPT_MESSAGE_LIMIT, readStoredToolCalls, readUserMessageImage, readUserMessageText, readEntriesBetween } from "./transcript";
import type { HarnessHistorySearchParams, HarnessHistorySearchResult } from "../../shared/harness-history-search";
import { cancelHistorySearch, searchHistory } from "./history-search";
import { BUNDLED_PI_SESSION_VERSION, readSessionHeaderVersion, versionRefusal } from "./versions";
import type { HarnessProgressCadence } from "../../shared/harness-progress";
import type { HarnessResponseStyle } from "../../shared/harness-response-style";
import { harnessChatId, harnessOwnerTaskId } from "../../shared/harness-chats";
import { DISCUSSION_TOOL } from "../../shared/harness-discussions";
import { clipBoardsWhole } from "../../shared/clip-boards-whole";
import { boardRecipientKey, forgetBoardBaseline } from "../coordinator-board-baselines";
import { chatContextChange, chatOfferContext, type ChatOfferContext, OfferContextChangedError, openQuestions } from "./offer-context";
import type { HarnessImageGenHost } from "./image-gen-tool";
import type { HarnessTerminalHost } from "./terminal-tool";
import type { HarnessOfferHost } from "./offer-tool";
import type { HarnessTaskWatchHost } from "./task-watch-tool";
import { OWN_AGENT_OFF } from "../../shared/own-agent-name";

/** Pushes carry at most this much of a prompt or an error; the transcript has the whole text. */
export const MAX_PUSHED_PROMPT_CHARS = 8_000;
export const MAX_PUSHED_ERROR_CHARS = 2_000;
/** Text deltas are sent at most this often, or once this many characters wait. */
export const DELTA_FLUSH_MS = 60;
/** A transcript read that raced a message's end is retried this many times in all, then served as is. */
export const MAX_TRANSCRIPT_READS = 3;
/** The user's own older prompts sent beside the newest messages. */
const EARLIER_PROMPT_CHARS = 200_000;
const REPLY_PAGE_MESSAGES = 50;
/** A copied reply stops growing here. */
const MAX_REPLY_CHARS = 4_000_000;
/** How a refused `topicId` of `ask_user` tells what to do instead. */
const TOPIC_INSTEAD = `Omit topicId for the task's open topic, or use "${NEW_TOPIC}" for a separate matter`;
export const DELTA_FLUSH_CHARS = 4_096;
const STOP_WAIT_MS = 15_000;
/** A parked batch runs only within a day of parking (H4b-2a): past it, the agent asks again. */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
/** The user's message of a decision taken with the approval's buttons. */
export const APPROVED_PROMPT = "I approved those calls: go on.";
export const DENIED_PROMPT = "I did not approve those calls: go on without them.";
/** How long a gated batch waits for the user inside its turn before it parks (H4b-2b). */
export const HARNESS_LIVE_CONFIRM_MS = 2 * 60_000;

/** The batch a decision names is no longer the one that waits: another window or dev3 decided it, or it never parked. */
export class HarnessApprovalStaleError extends Error {
	constructor() {
		super("The approval this decision names no longer waits");
		this.name = "HarnessApprovalStaleError";
	}
}

/** Queued messages never decide a parked batch: they go out once the user has decided it, or it expired. */
class HarnessApprovalHeldError extends Error {
	constructor() {
		super("A parked batch waits for the user");
		this.name = "HarnessApprovalHeldError";
	}
}

/** The steers of the turn the model has not got. */
const undelivered = (entry: TaskTurn): Set<string> => new Set([...entry.steers].flatMap(([steerId, steer]) => (steer.delivered ? [] : [steerId])));

/** The words of a reply that ended by itself, one block a paragraph; null for one stopped or failed on the way. */
function finishedText(message: unknown): string | null {
	const { stopReason, content } = message as { stopReason?: unknown; content?: unknown };
	if ((stopReason !== "stop" && stopReason !== "toolUse") || !Array.isArray(content)) return null;
	const words = (content as { type?: unknown; text?: unknown; name?: unknown; arguments?: { text?: unknown } }[]).map((block) => (block.type === "text" ? block.text : block.type === "toolCall" && block.name === DISCUSSION_TOOL ? block.arguments?.text : null));
	return words.filter((each): each is string => typeof each === "string").join("\n\n") || null;
}

interface TaskTurn {
	/** A running turn keeps its route even when the chat selects another account. */
	selectedAccountId?: string;
	/** The user or the account settings named the model, rather than dev3's default. */
	modelPicked?: boolean;
	/** Auto's turn: only a subscription may pay for it. */
	subscriptionOnly?: true;
	/** A turn on an account the user picked, on a subscription now: no API key takes it over while it runs. */
	keepSubscription?: true;
	payment?: PaymentKind;
	approvals: Int32Array;
	foreignCode: boolean;
	cancel: AbortController;
	input?: RetryInput;
	/** The message it carries, as every view shows it until the session holds it. */
	shown?: NonNullable<HarnessConversation["runningPrompt"]>;
	retry?: RetryPlan;
	goOn?: LongRetryPlan;
	planned?: PlannedRestart;
	/** Started by messages in discussions alone: its answers go to their cards, so nothing in the chat itself is due. */
	discussing?: boolean;
	/** Started by a reminder of running commands, and nothing else came since: its card stays where it is. */
	reminder?: true;
	/** A coordinator's primary conversation, known once the turn's context is read. */
	coordinator?: true;
	/** Its topics are on too. */
	topics?: true;
	/** It may write its task's title, note and labels through `describe_task`. */
	ownTask?: true;
	/** It may start a job the user asks for through `start_job`. */
	startsJobs?: true;
	/** What the user wrote to it, their own words only, and the jobs it started; a turn that goes on for another has that one's. */
	heard: HeardWords;
	/** Of work dev3 goes on with by itself: whether it began with topics. */
	keptTopics?: boolean;
	/** The agent ended a step with its reply in the main conversation, and nothing but discussions came after it. */
	replied?: boolean;
	/** The whole reply just ended, until pi says where it stored it. */
	whole?: { text: string; cut?: true };
	/** A whole reply stored with no usable matter line: still to be filed. */
	unlined?: { entryId: string; text: string; cut?: true };
	/** A reply's records could not be written: the run stays for recovery to file. */
	unfiled?: true;
	backoff?: boolean;
	runId: string | null;
	worker: HarnessAccountWorker | null;
	/** Set with `worker`: takes what the provider says of that account's limits. */
	noteUsage?: (event: HarnessEvent) => void;
	/** The agent extensions this turn loads: its worker is the one for this set. */
	extensions: TurnAgentExtensions;
	/** The approved MCP servers it connects, resolved as it starts; none for a `/compact` or someone else's code. */
	mcp?: HarnessTaskTurn["mcp"];
	/** The user's context choices it goes out with: the newest for a new message, the last message's own for anything that goes on. */
	context: { sent: HarnessContextChoices; before: HarnessContextChoices; changes: boolean };
	/** What this turn put in the model's context, with its skills' newest states. */
	manifest?: HarnessContextManifest;
	/** Set once someone asked the turn to stop; its run-end records who. */
	stoppedBy: HarnessStoppedBy | null;
	/** The assistant message being streamed, as already pushed: a view opening mid-reply starts from it. */
	message: HarnessStreamBlock[];
	/** Answers in discussions still being written; set once it started. */
	previews?: DiscussionPreviews;
	/** Assistant messages this turn has ended, each one stored by pi as it ended. */
	messagesEnded: number;
	/** One of them was no failure: the model answered this turn. */
	answered?: true;
	/** The batch the turn asks about right now (H4b-2b); `answered` once the user's one answer went to the worker. */
	live: LiveApproval | null;
	/** Resolves once the turn has ended or the send failed. */
	settled: Promise<void>;
	/** The user's `/compact`: this turn compacts the session instead of prompting. */
	compact?: { instructions?: string };
	/** The user's edit: this turn replaces their newest message, entry `entryId`. */
	edit?: { entryId: string };
	/** Images the user attached to this turn's prompt, checked. */
	images?: HarnessPromptImage[];
	/** Text pasted on it, unless queued messages brought it: then their files hold it. */
	pastes?: string[];
	/** The prompt's pieces when it carries pasted text, and the typed text its live row shows instead of the whole prompt. */
	pieces?: PromptPiece[];
	typed?: string;
	/** Its calls running now, by call id, each to its tool's name: what an Abort may name. */
	running: Map<string, string>;
	/** Its own calls that ended while their batch still runs, by call id: pi stores a batch's results only once all end. */
	ended: Map<string, HarnessToolResult>;
	/** Its numbers, the session's usage after its newest model call, and their pushes; set once it started. */
	stats?: { tracker: TurnStatsTracker; usage: LiveUsage; push: TrailingThrottle; before: Promise<HarnessUsage | null> };
	/**
	 * This run's steers by inbox id, in the order they were sent; `delivered` once pi took one. `agent` holds another
	 * agent's message (its queue row), which the user can neither take back nor edit; `notice` is about a question, a discussion or a subagent.
	 */
	steers: Map<string, TurnSteer>;
	/** The user's Escape made room for their pending steers; until pi takes them. */
	interrupting?: true;
	/** Set as the run's `run-end` is being written: a steer from then on is queued, never recorded against this run. */
	closed?: true;
	/** The model's context window, for the steer's refusal past it; null when unknown. */
	window?: { contextWindow: number; name: string } | null;
	/** The user's own token limits it runs on, as they stood when it started. */
	contextBudget?: HarnessContextBudget;
	/** The user's profile topics as it started. */
	profileTopics?: readonly ProfileTopic[];
	/** Holds an app restart off from the send until the turn's end and the queued turn after it are through. */
	lease: Lease;
}

type HeardWords = { said: string[]; jobs: Set<string> };

type TurnSteer = { delivered: boolean; recalled?: true; typed: string; parts?: HarnessUserPart[]; images: number; pastes: number; news?: number; agent?: HarnessQueueItem; notice?: true; users?: true; spend?: HarnessSpend[]; /** The user's own words in it. */ said?: string[] };

export const TASK_CLOSING_ERROR = "the task is being stopped or closed. Nothing was sent. If it is still open on the board in a minute, send again; a closed task takes messages only after it is reopened";

/** The user's own steers pi has not taken yet, in the order they were sent. */
const pendingUserSteers = (turn: TaskTurn) => [...turn.steers].flatMap(([id, steer]) => (steer.delivered || steer.recalled || steer.agent || steer.notice ? [] : [id]));

/** The user's message as the host checked and built it: what goes to the model and what the row shows. */
interface UserMessage {
	typed: string;
	prompt: string;
	pieces?: PromptPiece[];
	images: HarnessPromptImage[];
	pastes: string[];
	parts?: HarnessUserPart[];
	composed?: true;
}

/** Checks a message the user wrote, as `send` does, and builds its prompt. */
function userMessage(text: string, images: unknown, pastes: unknown, composed?: true): UserMessage {
	const typed = typeof text === "string" ? text.trim() : "";
	const checkedImages = checkPromptImages(images);
	const checkedPastes = checkPromptPastes(pastes);
	if (composedPromptLength(typed, checkedPastes) > MAX_MESSAGE_CHARS) throw new Error(`A message is limited to ${MAX_MESSAGE_CHARS} characters`);
	const { prompt, pieces } = checkedPastes.length ? composePrompt(typed, checkedPastes) : { prompt: typed, pieces: undefined };
	if (!prompt && checkedImages.length === 0) throw new Error("An empty message is not sent");
	const parts = pieces ? splitComposedPrompt(prompt, pieces)?.parts : undefined;
	return { typed, prompt, ...(pieces ? { pieces } : {}), images: checkedImages, pastes: checkedPastes, ...(parts ? { parts } : {}), ...(composed ? { composed } : {}) };
}

/** The user's own filed message, split back into what they typed and pasted. */
function ownMessage(message: InboxMessage): HarnessQueuedMessage {
	const split = message.pieces ? splitComposedPrompt(message.text, message.pieces) : null;
	return { text: split ? split.typed : message.text.trim(), pastes: split?.pastes ?? [], images: message.images ?? [] };
}

/** What a row says of the user's own message: a review's comments and an artifact's words, not the envelope the agent reads. */
function rowText(text: string): string {
	const shown = splitDev3Envelopes(text).flatMap((segment) => {
		if (segment.kind === "reviews") return segment.reviews.map(({ comment, replies }) => replies[replies.length - 1]?.body ?? comment);
		return segment.kind === "artifact-message" ? [segment.body] : segment.kind === "text" ? [userTextWithoutMarks(segment.text)] : [];
	});
	return clip(shown.map((each) => each.trim()).filter(Boolean).join(" · ") || text, QUEUE_ROW_CHARS);
}

function pasteCounts(pastes: readonly string[]): { pastes: number; news?: number } {
	const news = pastes.filter(parseNewsQuote).length;
	return { pastes: pastes.length, ...(news ? { news } : {}) };
}

function queueItem(message: InboxMessage, record: InboxLogRecord | undefined): HarnessQueueItem {
	if (message.from === "user") {
		const own = ownMessage(message);
		return { id: message.id, kind: "you", text: rowText(own.text), images: own.images.length, ...pasteCounts(own.pastes), at: message.at };
	}
	const origin = record?.origin;
	return {
		id: message.id,
		kind: "agent",
		// dev3's own notices come in a tag of their own, which says nothing to the user.
		text: clip(origin?.body ?? message.text.replace(/^<\/?dev3-[a-z-]+>$/gm, "").trim(), QUEUE_ROW_CHARS),
		images: 0,
		pastes: 0,
		...(origin ? { from: origin.from, ...(origin.subject ? { subject: origin.subject } : {}) } : {}),
	};
}

/** Send now while a batch waits for the user's decision: the queue goes after it, never instead of it. */
export class HarnessQueueWaitsError extends Error {
	constructor() {
		super("The queue waits for your decision on the agent's calls");
		this.name = "HarnessQueueWaitsError";
	}
}

/** Whether the user waits for the turn's next step: their message, a review, an answer, a discussion or a button they pressed. */
const userWaits = (turn: TaskTurn | undefined) => !!turn && [...turn.steers.values()].some((steer) => !steer.delivered && !steer.recalled && (steer.users || (!steer.agent && !steer.notice)));

/** A queue a user steer can no longer go into because no turn of this dev3 will take it. */

export class HarnessQueueItemGoneError extends Error {
	constructor() {
		super("That queued message was already sent");
		this.name = "HarnessQueueItemGoneError";
	}
}

/** What a turn is besides its text: who it came from, what it answers, and what it carries. */
interface SendOptions {
	retry?: RetryPlan;
	/** The user moved the retry to another region of the run's own Bedrock model. */
	retryModel?: HarnessModelRef;
	/** A long retry: no new message, and it goes where the chat's composer points now. */
	goOn?: LongRetryPlan;
	planned?: PlannedRestart;
	/** The inbox messages the prompt was built from. */
	inboxIds?: readonly string[];
	parts?: HarnessUserPart[];
	approval?: { run: boolean; binding: HarnessApprovalBinding };
	compact?: { instructions?: string };
	edit?: { entryId: string };
	/** Unchecked: `send` checks them before anything starts. */
	images?: unknown;
	/** Text the user pasted as chips (A2), unchecked like `images`: the host builds the prompt from it. */
	pastes?: unknown;
	/** dev3 wrote the text and the user only sent it: none of it counts as their words. */
	composed?: true;
	/** An edit's: when the message it replaces was sent. Questions asked since go with the old branch. */
	editedAt?: string;
	/** Nobody asked for this send now: a payment question it meets shows in the chat without an alert. */
	quiet?: boolean;
	/** Asked under the turn's lock, from the ledger as it is then; a throw starts nothing. */
	check?: (records: readonly LedgerRecord[]) => void;
}

/** Whether run `runId` ended because its AWS session had. */
function awsEnded(records: readonly LedgerRecord[], runId: string | undefined): boolean {
	return records.some((record) => record.type === "run-end" && record.runId === runId && record.failure?.session === "aws-sso");
}

/**
 * What the turn's opening note tells the agent about its questions, from the ledger under the turn's lock: the open ones,
 * and dismissals it has not heard of. A timeout needs no words of its own there: the question is listed as open. A retry
 * or a resume tells nothing new: its notices arrive as messages, and it answers for the results its prompt already holds.
 * `messages`: in a coordinator's chat, the user's own messages this run takes.
 */
export function turnQuestions(records: readonly LedgerRecord[], options: Pick<SendOptions, "editedAt" | "compact" | "inboxIds" | "approval" | "goOn"> & { retry?: { runId: string; entryId?: string; continuation?: unknown } }, messages?: readonly Omit<LedgerWords, "id">[]): ReturnType<NonNullable<HarnessTaskTurn["question"]>> {
	const droppedDiscussions = options.editedAt ? discussionsAfter(records, options.editedAt) : [];
	const droppedReplies = options.editedAt ? filedRepliesAfter(records, options.editedAt) : [];
	const dropped = new Set(options.editedAt ? questionsAskedAfter(records, options.editedAt) : []);
	const droppedSubagents = new Set(options.editedAt ? subagentsStartedAfter(records, options.editedAt) : []);
	const droppedCommands = options.editedAt ? commandsStartedAfter(records, options.editedAt) : [];
	const state = questionState(records);
	const open = state.open.filter((each) => !dropped.has(each.id)).map(({ id, question }) => ({ id, question }));
	const untold = options.compact || options.retry ? [] : state.notices.filter((each) => each.kind !== "answered" && !dropped.has(each.id) && !options.inboxIds?.includes(each.notice));
	const dismissed = untold.filter((each) => each.kind === "dismissed").map(({ id, question }) => ({ id, question }));
	const { retry } = options;
	const resentCommands = retry ? commandState(records).commands.flatMap(({ end }) => (end && carriedNotices(records, retry.runId).has(end.notice) ? [end.notice] : [])) : [];
	const resent = retry ? [...subagentNoticesOf(records, retry.runId), ...resentCommands] : [];
	const told = [...untold.map((each) => each.notice), ...resent];
	const carried = new Set([...resent, ...(options.inboxIds ?? [])]);
	const subagents = subagentState(records);
	// What a dropped subagent spent was still spent: the session keeps it though no result of it goes there.
	const spend = [...subagents.children.filter((child) => child.end && carried.has(child.end.notice)), ...subagents.notices.flatMap(({ child }) => (droppedSubagents.has(child.id) ? [child] : []))]
		.flatMap((child) => (child.end && subagentSpend(child.end.details)) || []);
	// A retry, and the run after the user's decision on a parked batch, go on with the words of the run before.
	const continued = options.retry?.runId ?? (options.approval ? parkedRunId(records) : undefined);
	const said = messages && (continued ? continuedWords(records, continued) : newWords(records, messages));
	// Every run hears of them, one an agent or a subagent woke too: its reply may belong in one.
	const topics = messages && !options.compact ? topicNote(records, new Set(droppedDiscussions)) : undefined;
	// Words a run before it was already told with are no news.
	const woken = topics && (continued || !said?.length);
	// Every run hears of it until it is handed over; not one that still gets the answer's own notice, which says it.
	const held = heldAnswers(records).flatMap(({ id, question = "", topicId = "" }) => {
		const task = sourceOfQuestion(records, id)?.questionId;
		return task && !dropped.has(id) && !state.notices.some((notice) => notice.id === id) ? [{ id: task, question, topicId }] : [];
	});
	const note = { open, dismissed, ...(messages ? { settle: true as const } : {}), ...(topics ? { topics } : {}), ...(woken ? { woken: true as const } : {}), ...(held.length ? { held } : {}) };
	return {
		...(!options.compact && (open.length || dismissed.length || topics || held.length) ? { note } : {}),
		...(said?.length ? { said } : {}),
		...(told.length ? { told } : {}),
		...(dropped.size ? { dropped: [...dropped] } : {}),
		...(droppedDiscussions.length || droppedReplies.length ? { droppedDiscussions: [...droppedDiscussions, ...droppedReplies] } : {}),
		...(droppedSubagents.size ? { droppedSubagents: [...droppedSubagents] } : {}),
		...(droppedCommands.length ? { droppedCommands } : {}),
		...(spend.length ? { spend } : {}),
	};
}

function newWords(records: readonly LedgerRecord[], messages: readonly Omit<LedgerWords, "id">[]) {
	const taken: string[] = [];
	return messages.map((message) => {
		const id = newDiscussionId(records, randomUUID, taken, "w");
		taken.push(id);
		return { id, ...message };
	});
}

/** The newest run that stopped at a batch for the user's approval. */
function parkedRunId(records: readonly LedgerRecord[]): string | undefined {
	return records.filter((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && !!record.parked).pop()?.runId;
}

/** The user's words of the run another one continues, under the same ids: what that run took, its steers too. */
function continuedWords(records: readonly LedgerRecord[], runId: string) {
	const end = records.find((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && record.runId === runId);
	return takenWords(records, runId, (inbox) => !end?.steersUndelivered?.includes(inbox));
}

/** What the user waits for in the chat: anything but a thread the turn can show them. */
const owesChat = (part: HarnessUserPart, topics: boolean): boolean => part.kind !== "discussion" || (!topics && !part.entryId);

/** How the user's pieces read as one text: several as a list. */
const listed = (pieces: readonly string[]) => (pieces.length > 1 ? pieces.map((each) => `- ${each}`).join("\n") : (pieces[0] ?? ""));

/** What is kept of a message as the user's own words. `quoted`: what was sent holds none, so nothing is quoted from it. */
function saidWords(typed: string, pastes: readonly string[], composed?: true): { text: string; quoted?: true; pieces?: string[] } {
	const words = composed ? [] : userOwnWords(typed);
	// Quoted news is the agent's own: it never answers or allows anything in the user's name.
	const pasted = composed ? [] : pastes.filter((paste) => !parseNewsQuote(paste)).map(userOwnWords);
	const own = topicText(listed(words), pasted.map(listed).filter(Boolean));
	const sent = typed || pastes.join("\n\n");
	if (!own && sent) return { text: rowText(sent), quoted: true };
	// A paste beside typed words often holds a log or somebody else's text: only the typed ones are searched then.
	const pieces = words.length ? words : pasted.flat();
	const partial = pieces.length > 1 || (words.length > 0 && pastes.length > 0);
	return { text: own, ...(partial ? { pieces: topicPieces(pieces) } : {}) };
}

/** The user's messages a turn takes: the queued ones of theirs, else what was sent. None for dev3's own turns. */
function userMessages(dir: string, typed: string, pastes: readonly string[], { inboxIds, compact, approval, composed }: SendOptions): Omit<LedgerWords, "id">[] {
	if (compact || approval) return [];
	if (!inboxIds) return [saidWords(typed, pastes, composed)];
	return inboxIds.flatMap((id) => {
		const filed = readInboxMessage(dir, id);
		if (filed?.from !== "user") return [];
		const own = ownMessage(filed);
		return [{ ...saidWords(own.text, own.pastes, filed.composed), inbox: id, wrote: filed.edited ?? filed.at }];
	});
}

const ownWords = (messages: readonly Omit<LedgerWords, "id">[]): string[] => messages.flatMap((message) => (message.quoted ? [] : (message.pieces ?? [message.text])));

/** The message `origin` became, read page by page as history is: the user's with its words, or the agent's with its call. */
async function storedOrigin(file: string, origin: NonNullable<DiscussionThread["origin"]>): Promise<string | null> {
	const since = Date.parse(origin.at);
	const words = "chat" in origin ? origin.chat.split("\n")[0].slice(0, 200) : "";
	let found: string | null = null;
	let anchor: HistoryAnchor | "tail" = "tail";
	for (;;) {
		const page = await readHistoryPage(file, anchor, REPLY_PAGE_MESSAGES);
		if (!page?.messages.length) return found;
		// Newest first, so the oldest match stands.
		for (let index = page.messages.length - 1; index >= 0; index--) {
			const message = page.messages[index];
			if ("toolCallId" in origin) {
				if (message.role === "assistant" && message.blocks.some((block) => block.kind === "tool" && block.id === origin.toolCallId)) return message.id;
			} else if (message.role === "user" && Date.parse(message.at) >= since && (!words || userOwnWords(message.text).some((piece) => piece.includes(words)))) found = message.id;
		}
		// The user's message is stored after its record, the agent's call before it.
		const edge = "chat" in origin ? page.messages[0] : page.messages[page.messages.length - 1];
		if (!page.hasOlder || Date.parse(edge.at) < since) return found;
		anchor = { before: page.messages[0].id };
	}
}

function noticePart(notice: QuestionNotice): HarnessQuestionPart {
	return { kind: "question", id: notice.id, event: notice.kind, question: notice.question, ...(notice.answer !== undefined ? { answer: notice.answer } : {}), ...(notice.by ? { by: notice.by } : {}) };
}

/** One card of the subagent sheet that waits for the user, and why, as the board says it. */
export interface SetupAsk {
	key: string;
	reason: string;
}

/** What waits to reach the agent outside the queue: about a question, the user's message in a discussion, a subagent's result, or a background command's end. */
interface AgentNotice {
	notice: string;
	kind: QuestionNotice["kind"] | "discussion" | "subagent" | "subagent-restart" | "subagent-waits" | "command" | "commands-running";
	/** The user stopped it, or everything: it wakes nobody. */
	quiet?: boolean;
	/** What the subagent spent. */
	spend?: HarnessSpend[];
	part: HarnessNoticePart;
	text: (idleSeconds: number | null) => string;
}

/** Work that ended beside the conversation: long, and it wakes the agent unless the user stopped it. */
const isResult = (kind: AgentNotice["kind"] | HarnessUserPart["kind"]) => kind === "subagent" || kind === "command";

const remindsOnly = (parts: readonly HarnessUserPart[] | undefined) => !!parts?.length && parts.every((part) => part.kind === "commands-running");

/** The user's own words wake the conversation, even past a Stop; the rest waits for a turn or an open chat. */
const usersOwn = (notice: AgentNotice) => notice.kind === "answered" || notice.kind === "discussion" || notice.kind === "subagent-restart";

/** Older settled questions leave the view's list first: the transcript keeps their text. */
const MAX_SETTLED_QUESTIONS = 200;

function text(value: unknown, max = 200): string | null {
	return typeof value === "string" && value !== "" ? clip(value, max) : null;
}

/** Anything that may have taken an earlier board out of the model's context: the next board goes whole. */
function forgetConversationBoard(conversationKey: string): void {
	forgetBoardBaseline(boardRecipientKey(harnessOwnerTaskId(conversationKey), { conversation: conversationKey }));
}

const clipPrompt = (text: string) => clipBoardsWhole(text, MAX_PUSHED_PROMPT_CHARS);

/** The board names a subagent that asks, so a helper's question never reads as the agent's own (review 2674 N3). */
const subagentQuestion = ({ subagent, calls }: HarnessApproval) => `subagent “${subagent?.label ?? ""}”: ${approvalSummary(calls) ?? ""}`;

function clip(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clipPart(part: HarnessUserPart): HarnessUserPart {
	if (part.kind === "pasted" || part.kind === "subagent" || part.kind === "subagent-restart" || part.kind === "subagent-waits" || part.kind === "command" || part.kind === "commands-running") return part;
	if (part.kind === "question") return part.answer === undefined ? part : { ...part, answer: clip(part.answer, MAX_PUSHED_PROMPT_CHARS) };
	if (part.kind === "discussion") return { ...part, text: clip(part.text, MAX_PUSHED_PROMPT_CHARS) };
	return part.kind === "text" ? { ...part, text: clipPrompt(part.text) } : { ...part, body: clip(part.body, MAX_PUSHED_PROMPT_CHARS) };
}

type StreamKind = HarnessStreamBlock["kind"];

/** The newest messages; when the session lost an entry they hang on, read past the loss as a history page is. */
async function readTail(dir: string, sessionId: string): Promise<{ messages: HarnessTranscriptMessage[]; truncated: boolean }> {
	const tail = await readHarnessTranscript(dir, sessionId);
	const file = tail.broken ? findHarnessSessionFile(dir, sessionId) : null;
	const page = file ? await readHistoryPage(file, "tail", TRANSCRIPT_MESSAGE_LIMIT) : null;
	return page ? { messages: page.messages, truncated: page.hasOlder } : tail;
}

/** What a chat view opens with: `limit` messages with words, or from `from` on, within the window's text limit. */
function newestMessages(all: HarnessTranscriptMessage[], truncated: boolean, view: { limit?: number; from?: string }): { messages: HarnessTranscriptMessage[]; truncated: boolean; earlierPrompts?: HarnessTranscriptMessage[] } {
	if (!view.limit) return { messages: all, truncated };
	const known = view.from ? all.findIndex((message) => message.id === view.from) : -1;
	let wanted = known >= 0 ? known : all.length;
	for (let words = 0; known < 0 && wanted > 0 && words < view.limit; ) if (hasWords(all[--wanted])) words++;
	let first = all.length;
	for (let chars = 0; first > wanted; first--) {
		chars += messageChars(all[first - 1]);
		if (chars > MAX_WINDOW_CHARS && first < all.length) break;
	}
	const prompts: HarnessTranscriptMessage[] = [];
	let chars = 0;
	for (let index = first - 1; index >= 0 && chars < EARLIER_PROMPT_CHARS; index--) {
		const message = all[index];
		if (message.role !== "user" && message.role !== "compaction") continue;
		chars += messageChars(message);
		if (chars > EARLIER_PROMPT_CHARS && prompts.length > 0) break;
		prompts.unshift(message);
	}
	return { messages: all.slice(first), truncated: truncated || first > 0, earlierPrompts: prompts };
}

/**
 * Coalesces pi's per-token text and thinking deltas into a few pushes (each push is a message to every connected
 * renderer). A change of kind flushes first, so the pushes keep pi's order.
 */
class DeltaStream {
	private pending = "";
	private kind: StreamKind = "text";
	private timer: ReturnType<typeof setTimeout> | null = null;
	private closed = false;

	constructor(private send: (kind: StreamKind, delta: string) => void) {}

	add(kind: StreamKind, delta: string): void {
		if (this.closed) return;
		if (kind !== this.kind) {
			this.flush();
			this.kind = kind;
		}
		this.pending += delta;
		if (this.pending.length >= DELTA_FLUSH_CHARS) this.flush();
		else this.timer ??= setTimeout(() => this.flush(), DELTA_FLUSH_MS);
	}

	flush(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
		if (!this.pending) return;
		const delta = this.pending;
		this.pending = "";
		this.send(this.kind, delta);
	}

	close(): void {
		this.closed = true;
	}
}

export interface ConversationTask {
	id: string;
	worktreePath: string | null;
	foreignCode?: boolean;
	/** The dev3 harness account the variant runs on; absent until it is fixed at launch or its first turn. */
	accountId?: string | null;
	/** That account's label when it was fixed: names it once removed. */
	accountLabel?: string | null;
	/** `dev3ConfigId`: the approval mode and the model picked over the account's default. */
	configId?: string | null;
	/** Why Auto chose the account, when it did. */
	accountPick?: import("../../shared/types").Task["accountPick"];
	/** What it uses per provider; see `Task.harnessSubscriptions`. */
	harnessSubscriptions?: TaskSubscriptions | null;
	/** What paid when the account was chosen; see `Task.harnessPayment`. */
	harnessPayment?: ChatPayment | null;
	/** See `Task.foreignBypass`. */
	foreignBypass?: boolean;
	/** The effort picked over the account's default. */
	harnessThinkingLevel?: string | null;
	/** The chat's own token limits, over the ones every chat shares. */
	harnessContextBudget?: HarnessContextBudget | null;
}

/** Where the user's own token limits are kept, and what a model lets them reach. */
export interface ContextBudgetStore {
	shared: () => HarnessContextBudget | null;
	/** Runs `change` on the shared set while nothing else may write it. */
	change: <T>(change: (current: HarnessContextBudget | null, write: (next: HarnessContextBudget | null) => void) => Promise<T>) => Promise<T>;
	/** Stores the chat's own set when it is still `expected`; null when it is not. */
	saveChat: (ids: TaskIds, expected: HarnessContextBudget | null, next: HarnessContextBudget | null) => Promise<ConversationTask | null>;
	model: (accountId: string, model: HarnessModelInfo) => ModelContext | undefined;
	changed: (change: HarnessContextBudgetChange) => void;
}

export interface ConversationDeps {
	dev3Home: string;
	/** dev3 harness accounts (not any terminal agent's) and the default one. */
	harnessAccounts: () => Promise<{ accounts: HarnessComposerAccount[]; activeId: string | null }>;
	/** The account's context limits (H10c), read at every turn's start. */
	contextLimits?: (accountId: string) => HarnessContextLimitsSetting | null;
	/** Which account this chat and its subagents use at each provider; absent: the chat stays on its own. */
	subscriptions?: ChatSubscriptions<ConversationTask>;
	/** The provider turned a turn away for its limit. */
	noteLimit?: (accountId: string, provider: string, untilMs: number | null, turnStartedAt: number) => void;
	/** The model the user picked where a task had none: the default of later ones, if there is none yet. */
	modelPicked?: (model: HarnessModelRef) => Promise<boolean>;
	/** The user's own token limits; absent: none can be set. */
	contextBudget?: ContextBudgetStore;
	/** The account's startup model (its settings.json), when set. */
	defaultModel: (accountId: string) => HarnessModelRef | null;
	/** What Default runs as on the account (its settings.json); absent, the composer steps from pi's default. */
	effortDefaults?: (accountId: string) => HarnessEffortDefaults;
	/** The account's agent dir and env. */
	account: (accountId: string) => Promise<HarnessAccount>;
	/** The account's sign-ins (provider and type only), to leave a subscription's list-price cost out of `/usage`. */
	signIns?: (accountId: string) => HarnessSignIn[];
	/** Takes what a turn's provider says of the account's own limits (`usage-readings.ts`), from the turn's start on. */
	usageSink?: (accountId: string) => (event: HarnessEvent) => void;
	/** Who runs a chat's subagents (`subagent-routing.ts`); without it none starts. */
	subagentRoutes?: {
		/** `asked` hears what waits for the user's choice, each time that changes. */
		chat: (ids: TaskIds, extensionSet: string, asked: (asks: SetupAsk[]) => void) => Omit<SubagentRoutes, "contextLimits">;
		/** The user wrote in the chat, or restarted a subagent: a role they cancelled may be asked about again. */
		userSpoke: (chatId: string) => void;
	};
	worker: (account: HarnessAccount) => HarnessAccountWorker;
	/** The installed agent extensions a turn of that kind may load; absent means none. Only `turnAgentExtensions` reads it. */
	agentExtensions?: (turn: { foreignCode: boolean }) => Promise<ActiveAgentExtension[]>;
	/** The MCP servers a turn of that kind connects (`McpStore.forTurn`); absent means none. */
	mcpServers?: (turn: { foreignCode: boolean; compact: boolean; chatServers: Readonly<Record<string, string>> }) => Promise<NonNullable<HarnessTaskTurn["mcp"]>>;
	push: (event: HarnessConversationEvent) => void;
	/** The bundled pi's version, or null when this build has no chunk (then nothing is refused up front). */
	bundledPiVersion: () => string | null;
	/** Moves the task's card for a turn that started or ended (H4a), in the order it is called for one task. */
	turnStatus: (ids: TaskIds, change: HarnessTurnChange) => Promise<void>;
	/** The approval as the user reads it: in plain words where the task works right in their folder. */
	readApproval?: (project: StorageProject, task: ConversationTask, approval: HarnessApproval) => HarnessApproval;
	/** What the task waits for with no turn running, for its card; null: nothing, or a turn runs. */
	workBeside?: (ids: TaskIds, work: WorkBeside | null) => void;
	/** Puts right a card that says a turn runs when none does here or elsewhere. */
	reconcile: (ids: TaskIds) => Promise<void>;
	/** The task as it is now when it takes queued messages; null when it does not (To Do, finished, hibernated, torn down). */
	liveTask: (ids: TaskIds) => Promise<ConversationTask | null>;
	/** The texts of these notices as they should go now, in the same order (`waited-pr-statuses.ts`). */
	currentNotices?: (ids: TaskIds, waited: readonly InboxMessage[]) => Promise<string[]>;
	/** Refresh the chat's policy after taking its run lock, including when the send started from a stale snapshot. */
	reloadTask?: (ids: TaskIds) => Promise<ConversationTask>;
	/** A reply ended whole: its text, and what it answered in a discussion. Never called for one cut short. */
	replied?: (ids: TaskIds, text: string) => void;
	/** A question was asked or ended, for the anonymous day counters. */
	countQuestion?: (ids: TaskIds, event: QuestionEvent) => void;
	countOwnDecision?: (event: OwnDecisionEvent) => void;
	/** A question went out with one picture per option. */
	asked?: (ids: TaskIds, questionId: string, options: readonly string[]) => void;
	/** A queued file that could not be sent was dropped (never its text). */
	dropped?: (ids: TaskIds, drop: InboxDrop) => void;
	/** Merge the requested field with the other half of configId under the task store lock. */
	saveConfigId?: (ids: TaskIds, change: (current: ConversationTask) => string, options?: { leavesAuto?: boolean; harnessPayment?: ChatPayment | null }) => Promise<ConversationTask>;
	/** Stores the user's answer to a payment question while the chat is still on that account; null when it is not. */
	savePayment?: (ids: TaskIds, payment: ChatPayment) => Promise<ConversationTask | null>;
	/** The mode and its `foreignBypass` mark, in one write. */
	saveMode?: (ids: TaskIds, change: (current: ConversationTask) => { configId: string; foreignBypass: true | undefined }) => Promise<ConversationTask>;
	/** Stores the variant's effort (null: back to the account's default). */
	saveThinkingLevel?: (ids: TaskIds, level: HarnessThinkingLevel | null) => Promise<void>;
	/** Stamps the account a conversation's first turn ran on, with the label that names it once removed. */
	saveAccount?: (ids: TaskIds, account: { accountId: string; accountLabel: string; harnessPayment?: ChatPayment | null }) => Promise<void>;
	/** Stores a switched account with its model and effort, in one write. */
	saveChoice?: (ids: TaskIds, choice: { accountId: string; accountLabel: string; harnessThinkingLevel: HarnessThinkingLevel | null; harnessPayment: ChatPayment | null }, configId: (current: ConversationTask) => string, options?: { leavesAuto?: boolean }) => Promise<ConversationTask>;
	/** The worktree's commit, checked again before an approved batch runs. */
	headSha?: (worktreePath: string) => Promise<string | null>;
	/** How long a gated batch waits for the user inside its turn; default {@link HARNESS_LIVE_CONFIRM_MS}. */
	liveConfirmMs?: number;
	/** Image generation for one conversation; absent: the tool does not exist. */
	imageGen?: (ids: TaskIds) => HarnessImageGenHost;
	/** The terminal of one conversation's own task; absent: the tool does not exist. */
	terminal?: (ids: TaskIds) => HarnessTerminalHost;
	/** What each turn carries beside its message: the task's env and the harness protocol (H4c). Read per turn. */
	turnContext?: (ids: TaskIds) => Promise<HarnessTurnContext>;
	/** Whether `task`'s conversation is a coordinator's: the turn context's rule, for a view read between turns. */
	hasTopics?: (task: ConversationTask) => boolean;
	/** A coordinator's primary conversation on its own code: its menu holds the autonomy switches. */
	coordinatorChat?: (task: ConversationTask) => boolean;
	/** What the user lets a coordinator settle on this board, read at the moment it reports a decision. */
	autonomy?: (projectId: string) => AutonomyInForce;
	/** Writes the title, note and labels of the conversation's own task. */
	describeTask?: (ids: TaskIds, details: OwnTaskDetails) => Promise<HarnessTopicReply>;
	/** Starts a job below the coordinator and says what became of it. */
	startJob?: (ids: TaskIds, order: JobOrder) => Promise<HarnessTopicReply>;
	/** Task `seq` of the board, whatever its status. */
	/** How many of the coordinator's own tasks finished since then, and pull requests merged in them. */
	awayFacts?: (ids: { projectId: string; taskId: string }, since: string) => Promise<Omit<HarnessAwayFacts, "since">>;
	boardTask?: (about: { projectId: string; seq: number }) => Promise<{ seq: number; title: string } | null>;
	/** The coordinator a question of this chat goes to first, and the chat's own task; null: the user is asked. */
	coordinatorFor?: (ids: TaskIds) => Promise<{ coordinator: Omit<QuestionHolder, "until" | "asked">; task: { seq: number; title: string } } | null>;
	/** Another conversation as it is now; `parked`: hibernated, `gone`: finished. Null when it was not found. */
	chatNow?: (ids: TaskIds) => Promise<{ project: StorageProject & { id: string }; task: ConversationTask; state: "live" | "parked" | "gone" } | null>;
	/** Whether that conversation is gone for good, for a null of `chatNow`, which an unreadable board gives too. */
	chatDeleted?: (ids: TaskIds) => Promise<boolean>;
	/** The Task Watch events a topic's action may wait on; absent: none can be linked. */
	topicEvents?: TopicEvents;
	now?: () => number;
	/** Times the agent's blocking questions; the computer's own clock by default. */
	questionClock?: QuestionClock;
	/** Seconds since the last keyboard or mouse input on this computer, or null when unknown. */
	userIdleSeconds?: () => Promise<number | null>;
	/** A turn ended because its AWS session had; `again`: it went on from one that ended so and got no answer either. */
	awsSessionEnded?: (ids: TaskIds, run: { runId: string; accountId: string; again: boolean; subagent?: true }) => void;
	awsJustSignedIn?: (accountId: string) => boolean;
	forgetSubagentAwsSignIn?: (ids: TaskIds, runId: string) => void;
	/** Overrides of how background commands run, for tests. */
	commands?: Omit<CommandDeskDeps, "now">;
	/** How long the ends of work beside an idle agent are collected; `END_WINDOW_MS` when omitted. */
	endWindowMs?: number;
	/** Overrides of the subagents' own limits, for tests. */
	subagentLimits?: Partial<SubagentDeskLimits>;
	/** This computer's network addresses, for the long retry; its own by default. */
	networkAddresses?: () => string;
	/** What an app restart waits for; the host's own gate by default. */
	restartGate?: RestartGate;
}

export interface ChatOfferTarget {
	context: ChatOfferContext;
	questions: { id: string; text: string }[];
	working: boolean;
	/** The user's Run or Don't run is waited for: nothing may read as that decision. */
	approvalOpen: boolean;
}

/** What became of a click on an inline task button; `sent: false` means nothing was sent. */
export type OfferDelivery = { sent: true; mode: "started" | "steered" | "answered" } | { sent: false; reason: "changed" | "busy" | "restart" | "approval" | "refused"; detail?: string };

export interface HarnessTurnContext {
	/** The user's profile topics, unless the label under answers is off. */
	profileTopics?: readonly ProfileTopic[];
	taskEnv?: Record<string, string>;
	claudeDir?: string;
	appendSystemPrompt?: HarnessSystemPart[];
	/** With the protocol in `appendSystemPrompt`: the rules it leaves out come when they matter. */
	laterRules?: HarnessTurnRequest["laterRules"];
	handoffSummary?: string;
	responseStyle?: HarnessResponseStyle;
	subagentKinds?: HarnessTurnRequest["subagentKinds"];
	/** Only an ordinary task's chats: how often a long turn updates the user. */
	progress?: HarnessProgressCadence;
	/** Only a coordinator's primary conversation: the `task_watch` tool and its attention digest. */
	taskWatch?: HarnessTaskWatchHost;
	/** Stores the inline task buttons the turn's `offer_task_message` proposes. */
	messageOffers?: HarnessOfferHost;
	/** Only a coordinator's primary conversation: topics, their tools and the fields its questions carry. */
	topics?: true;
	/** The conversation speaks for its task, so it may describe it. */
	ownTask?: true;
	/** The coordinator dev3 opened from its first screen. */
	startsJobs?: true;
}

type TaskIds = { projectId: string; taskId: string };

export class HarnessNoAccountError extends Error {
	constructor() {
		super("No dev3 harness account is signed in: add one in Settings → Accounts");
		this.name = "HarnessNoAccountError";
	}
}

/** A Claude account that lists neither Opus dev3 may default to: the user picks, dev3 never picks another model. */
export class HarnessModelChoiceError extends Error {
	constructor(reason = "This account's Claude API lists neither Opus 5.6 nor Opus 5.5, so there is no default: pick a model for this chat") {
		super(reason);
		this.name = "HarnessModelChoiceError";
	}
}

/** Every subscription Auto may use is at its limit. Nothing was sent: it goes by itself once one opens. */
export class HarnessLimitWaitError extends Error {
	constructor(readonly until: number | null) {
		super("Every subscription for this model is at its limit. Nothing was sent: dev3 goes on with the first one that opens, or pick another model");
		this.name = "HarnessLimitWaitError";
	}
}

/** The account a switch or a retry names cannot run a turn now; nothing falls back to another one. */
export class HarnessAccountUnavailableError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "HarnessAccountUnavailableError";
	}
}

const log = createLogger("harness");

const commandOwner = (projectId: string, key: string): RestartChat => ({ projectId, taskId: harnessOwnerTaskId(key), chatId: harnessChatId(key) ?? null });

/** Batches one drain may try: each window refusal re-batches, and each message too big alone is dropped. */
const DRAIN_ROUNDS = 32;
/** How often Auto looks for a subscription that opened while it waits for one. */
const LIMIT_RECHECK_MS = 60_000;
/** When a spent subscription is tried again whose provider named no time. */
const LIMIT_UNKNOWN_MS = 15 * 60_000;
/** How often a running turn looks for messages another dev3 process filed. */
const INBOX_WATCH_MS = 1_000;

const thousands = (n: number) => n.toLocaleString("en-US");

/** A message past `MESSAGE_WINDOW_SHARE` of the turn's model window; `maxChars` is the most one message may hold there. */
export class HarnessWindowRefusalError extends Error {
	readonly maxChars: number;
	constructor(
		readonly tokens: number,
		readonly contextWindow: number,
		readonly model: string,
	) {
		super(`This message is about ${thousands(tokens)} tokens; ${windowLimit(model, contextWindow)}: pick a model with a larger context, or send less`);
		this.name = "HarnessWindowRefusalError";
		this.maxChars = windowMessageChars(contextWindow);
	}
}

const windowLimit = (model: string, contextWindow: number) =>
	`${model} takes up to ${thousands(windowMessageTokens(contextWindow))} in one message (80% of its ${thousands(contextWindow)} window, to leave room for the answer)`;

export class HarnessConversations {
	/** The turn running or starting in this dev3, by task id. */
	private turns = new Map<string, TaskTurn>();
	/** By task: what the user wrote for its newest turn. */
	private readonly heardWords = new Map<string, HeardWords>();
	private readonly resumes = new ResumeLane();
	/** The context list being written, by task. */
	private readonly contextWrites = new Map<string, Promise<HarnessContextManifest | null>>();
	/** Tasks `stopTask` is tearing down: nothing new is queued or sent until `reopen`. */
	private closing = new Set<string>();
	/** Chats the user is closing, or closed, for good: unlike `closing`, no send or wake lifts it, only a close that fails. */
	private shut = new Set<string>();
	/** Queued messages a starting drain already put in its turn, per task: no longer the user's to take back or edit. */
	private claimed = new Map<string, Set<string>>();
	/** Chats a send was refused in because an API key would pay, and whether the user was alerted. */
	private readonly paymentAsked = new Map<string, PaymentRoute & { alerted: boolean }>();
	/** The latest queue push per task, so a view that awaited an approval's expiry never lands over a newer one. */
	private queueSeq = new Map<string, number>();
	/** Recalls in flight, by task and steer: a second click joins the first instead of racing it. */
	private recalls = new Map<string, Promise<HarnessSteerRecall>>();
	/** Undo messages on their way, by task and decision: a second press sends nothing. */
	private readonly undoing = new Set<string>();

	private readonly desk: QuestionDesk;
	/** The next look at each question a coordinator has, by chat and question. */
	private readonly heldChecks = new Map<string, () => void>();
	private readonly subagents: SubagentDesk;
	private readonly commands: CommandDesk;
	private readonly ends: EndCollector;
	/** The chats dev3 goes on with by itself later, each with a `retry-wait` in its ledger. */
	private readonly longRetries: LongRetryClock;
	/** Chats whose queue waits for a subscription to open, and when one is expected to. */
	private readonly limitWaits = new Map<string, number | null>();
	/** Chats that hold a message until somebody picks a model, by conversation. */
	private readonly modelWaits = new Map<string, { project: StorageProject & { id: string }; task: ConversationTask }>();
	private readonly limitClock: LongRetryClock;
	/** The roles whose subagents wait for the user's choice, by chat. */
	private readonly roleSetups = new Map<string, SetupAsk[]>();
	/** Chats whose user was called to a subagent's AWS sign-in. */
	private readonly signInWaits = new Set<string>();

	private readonly topicActions?: TopicActionCloser<{ project: StorageProject & { id: string }; task: ConversationTask }>;

	constructor(private deps: ConversationDeps) {
		if (deps.topicEvents) {
			this.topicActions = new TopicActionCloser(deps.topicEvents, {
				linked: ({ project, task }) => linkedTopics(readLedger(this.dir(project, task.id))),
				close: ({ project, task }, topic) => this.closeDoneTopic(project, task, topic),
			});
		}
		this.longRetries = new LongRetryClock({ addresses: deps.networkAddresses });
		this.limitClock = new LongRetryClock({ addresses: deps.networkAddresses });
		this.subagents = new SubagentDesk({ push: (event) => this.deps.push(event), now: () => this.deps.now?.() ?? Date.now(), liveConfirmMs: () => this.liveConfirmMs, usageSink: deps.usageSink, limits: deps.subagentLimits });
		this.ends = new EndCollector(deps.endWindowMs);
		this.commands = new CommandDesk({ now: () => this.deps.now?.() ?? Date.now(), ...deps.commands });
		this.desk = new QuestionDesk({ clock: deps.questionClock ?? realQuestionClock, idleSeconds: deps.userIdleSeconds });
		// One may wait for the user to say who does its role, for as long as they like: that is no work to wait for.
		this.gate.subscribe((state) => {
			if (this.gate.refusesTurns()) this.subagents.holdWaiting();
			this.commands.restartChanged(this.gate.commandMode(), (id) => this.gate.cutsCommand(id));
			if (state.phase === "waiting") this.subagents.restartChanged();
		});
	}
	subagentCount(key: string): number {
		return this.subagents.count(key);
	}

	/** The background commands that end with this dev3. */
	parkCommandsForQuit(): void {
		this.commands.parkForQuit(this.deps.dev3Home);
	}

	restartCommands(): RestartCommands {
		return this.commands.restartCommands();
	}


	private activeAgentExtensions = (turn: { foreignCode: boolean }): Promise<ActiveAgentExtension[]> =>
		this.deps.agentExtensions?.(turn) ?? Promise.resolve([]);

	private get gate(): RestartGate {
		return this.deps.restartGate ?? restartGate;
	}

	private get liveConfirmMs(): number {
		return this.deps.liveConfirmMs ?? HARNESS_LIVE_CONFIRM_MS;
	}

	/** One lease key per conversation: a background chat is its own, in whichever project. */
	private workKey(projectId: string, taskId: string): string {
		return chatWorkKey(projectId, taskId);
	}

	/** Refused for a restart: the queue goes again if the restart fails or is cancelled, or at the next boot if it runs. */
	private drainAfterRestart(project: StorageProject & { id: string }, task: ConversationTask): void {
		this.gate.whenReopened(this.workKey(project.id, task.id), () => void this.drain(project, task, { respectHold: true }).catch(() => {}));
	}

	private dir(project: StorageProject, taskId: string): string {
		return harnessTaskDataDir(this.deps.dev3Home, project, taskId);
	}

	private assertEnabled(): void {
		if (!isOwnHarnessEnabled()) {
			throw new HarnessUnavailableError("disabled", `${OWN_AGENT_OFF} (Settings → Advanced Experience)`);
		}
	}

	/**
	 * The conversation's own account and model. An account not stamped yet is the registry default, else the first
	 * signed-in one (`dev3FallbackAccount`), stamped by the first turn (`send`); only the user moves it (`setAccount`).
	 * Never another account on its own: a removed, signed-out or foreign one disables sending and is named there.
	 */
	async composer(project: StorageProject, task: ConversationTask): Promise<HarnessComposerState> {
		const { accounts, activeId } = await this.deps.harnessAccounts();
		const permissions: Pick<HarnessComposerState, "mode" | "foreignCode" | "contextBudgets" | "coordinator" | "subscription" | "limitWait" | "needsModel"> = { ...this.subscriptionView(task), ...(this.deps.contextBudget ? { contextBudgets: this.budgets(task) } : {}), mode: this.shownMode(task), ...(task.foreignCode ? { foreignCode: true } : {}), ...(this.deps.coordinatorChat?.(task) ? { coordinator: true as const } : {}) };
		// Not fixed yet: the account a dev3 launch would pick, so launch, composer and first turn agree (review 2582 N5).
		const accountId = task.accountId ?? dev3FallbackAccount(accounts, activeId, (account) => account.signedIn)?.id ?? null;
		if (!accountId) return { ...permissions, account: null, choice: null, accounts };
		const found = accounts.find((account) => account.id === accountId);
		const label = found?.label ?? task.accountLabel ?? null;
		// dev3 stamps a label with every account it fixes; an id it never fixed came from a pre-#2578 composer.json.
		const status = found ? (found.signedIn ? "ready" : "signed-out") : task.accountLabel ? "removed" : "not-harness";
		const account = { id: accountId, label, ...(found?.named ? { named: found.named } : {}), signedIn: found?.signedIn === true, status, signIns: found?.signIns } as const;
		if (status !== "ready") return { ...permissions, account, choice: null, accounts };
		const chosen = parseDev3ConfigId(task.configId)?.model ?? this.deps.defaultModel(accountId);
		const held = chosen ? null : this.heldModel(project, task, accountId);
		const model = chosen ?? held;
		const thinkingLevel = isHarnessThinkingLevel(task.harnessThinkingLevel) ? task.harnessThinkingLevel : null;
		const effortDefaults = this.deps.effortDefaults?.(accountId);
		const payment = this.paymentQuestion(project, task, model, label ?? accountId, found?.signIns);
		return { ...permissions, account, choice: { accountId, model, thinkingLevel, ...(held ? { heldModel: true as const } : {}), ...(effortDefaults ? { effortDefaults } : {}) }, ...(payment ? { payment } : {}), accounts };
	}

	/** How the chat came to its account, and what it waits for, for the composer to say. */
	private subscriptionView(task: ConversationTask): Pick<HarnessComposerState, "subscription" | "limitWait" | "needsModel"> {
		if (!this.deps.subscriptions) return {};
		const model = parseDev3ConfigId(task.configId)?.model;
		const kept = model && task.harnessSubscriptions?.[providerFamily(model.provider)];
		const mode = onAutoSubscription(task) ? "auto" : kept?.mode;
		return {
			...(mode ? { subscription: { mode } } : {}),
			...(this.limitWaits.has(task.id) ? { limitWait: { until: this.limitWaits.get(task.id) ?? null } } : {}),
			...(!model && !task.accountId ? { needsModel: true as const } : {}),
		};
	}

	/**
	 * The chat on the account its next request goes to. Auto that lost its subscription moves here, for the chat and all
	 * its subagents of that provider. Throws when the user has to pick a model, or when every subscription is spent.
	 */
	private async subscribe(project: StorageProject & { id: string }, task: ConversationTask): Promise<ConversationTask> {
		const { subscriptions } = this.deps;
		if (!subscriptions) return task;
		const picked = parseDev3ConfigId(task.configId)?.model;
		if (!picked && !task.accountId) {
			this.modelWaits.set(task.id, { project, task });
			throw new HarnessModelChoiceError("Pick a model for this task: dev3 remembers it for the next ones");
		}
		this.modelWaits.delete(task.id);
		const model = picked ?? this.deps.defaultModel(task.accountId as string);
		if (!model) return task;
		const taken = await subscriptions.take({ projectId: project.id, taskId: task.id }, { model, thinkingLevel: task.harnessThinkingLevel });
		if (taken.ok) return taken.task.accountId === taken.accountId ? taken.task : subscriptions.settle({ projectId: project.id, taskId: task.id }, model.provider);
		throw taken.waits ? new HarnessLimitWaitError(taken.until) : new HarnessAccountUnavailableError(taken.refusal.message);
	}

	/** What was to be sent waits in the queue, and goes once a subscription opens. Whether `error` is that wait. */
	private waitsForLimit(project: StorageProject & { id: string }, task: ConversationTask, error: unknown): error is HarnessLimitWaitError {
		if (!(error instanceof HarnessLimitWaitError)) return false;
		const before = this.limitWaits.has(task.id);
		this.limitWaits.set(task.id, error.until);
		// Another account may open sooner: signed in, or let back into Auto.
		this.limitClock.set(task.id, { due: Math.min(error.until ?? Infinity, Date.now() + LIMIT_RECHECK_MS) }, () => void this.drain(project, task, { respectHold: true }).catch((failed) => this.waitsForLimit(project, task, failed)));
		if (!before) {
			this.board({ projectId: project.id, taskId: task.id }, (ids) => this.deps.turnStatus(ids, { kind: "ended", outcome: "error", retrying: true }));
			this.deps.push({ projectId: project.id, taskId: task.id, runId: "", kind: "payment" });
		}
		return true;
	}

	private limitOver(projectId: string, taskId: string): void {
		this.limitClock.delete(taskId);
		if (this.limitWaits.delete(taskId)) this.deps.push({ projectId, taskId, runId: "", kind: "payment" });
	}

	/** The question the chat shows while an API key would pay for what the user gave to a subscription. */
	private paymentQuestion(project: StorageProject, task: ConversationTask, model: HarnessModelRef | null, label: string, signIns: readonly HarnessSignInKind[] | undefined): HarnessPaymentQuestion | null {
		const { accountId } = task;
		if (!accountId || onAutoSubscription(task)) return null;
		const asked = this.paymentAsked.get(task.id);
		const known = asked?.accountId === accountId ? asked.provider : task.harnessPayment?.accountId === accountId ? task.harnessPayment.provider : null;
		const route = { accountId, provider: model?.provider ?? known ?? null };
		if (payingNow(signIns, route) !== "api") return null;
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const chosen = chosenPayment(task.harnessPayment, records, route);
		if (chosen.kind === "api") return null;
		// Nothing says who paid: asked only once something is there to send.
		if (chosen.kind !== "subscription" && asked?.accountId !== accountId && inboxFileIds(dir).length === 0 && !latestRun(records)?.planned) return null;
		return { ...route, label, ...(chosen.kind === "subscription" ? { wasSubscription: true as const } : {}), ...(chosen.declined ? { declined: true as const } : {}) };
	}

	/** Sends nothing an API key would pay for unless the user chose a key for this chat; the chat asks them otherwise. */
	private assertKeyChosen(project: StorageProject & { id?: string }, task: ConversationTask, route: PaymentRoute, chosen: ChosenPayment, quiet: boolean): void {
		if (chosen.kind === "api") return;
		if (route.accountId !== task.accountId) throw new HarnessAccountUnavailableError("The account this reply ran on would now pay with an API key: send it again instead");
		const before = this.paymentAsked.get(task.id);
		const same = before?.accountId === route.accountId && before.provider === route.provider;
		const alert = !quiet && !chosen.declined && !(same && before.alerted);
		this.paymentAsked.set(task.id, { ...route, alerted: alert || (same && before.alerted) });
		const { id } = project;
		if (id && !same) this.deps.push({ projectId: id, taskId: task.id, runId: "", kind: "payment" });
		if (id && alert) this.board({ projectId: id, taskId: task.id }, (ids) => this.deps.turnStatus(ids, { kind: "payment" }));
		throw new HarnessPaymentQuestionError(chosen.kind === "subscription");
	}

	/** The user's answer to the question the chat shows; an answer to one that is gone changes nothing. */
	async answerPayment(project: StorageProject & { id: string }, task: ConversationTask, answer: PaymentRoute & { useKey: boolean }): Promise<{ composer: HarnessComposerState; allowed: boolean }> {
		this.assertEnabled();
		if (!this.deps.savePayment) throw new Error("This dev3 cannot store who pays for a chat");
		const composer = await this.composer(project, task);
		const { payment } = composer;
		if (payment?.accountId !== answer.accountId || payment.provider !== answer.provider) return { composer, allowed: false };
		const { accountId, provider } = payment;
		const saved = await this.deps.savePayment({ projectId: project.id, taskId: task.id }, { accountId, ...(provider ? { provider } : {}), at: new Date().toISOString(), ...(answer.useKey ? { kind: "api" } : { kind: "subscription", declined: true }) });
		if (saved && answer.useKey) this.paymentAsked.delete(task.id);
		this.deps.push({ projectId: project.id, taskId: task.id, runId: "", kind: "payment" });
		return { composer: await this.composer(project, saved ?? (await this.deps.reloadTask?.({ projectId: project.id, taskId: task.id })) ?? task), allowed: !!saved && answer.useKey };
	}

	/** What to store with an account or model the user picks now. Taking a chat off Auto by hand is a choice of what pays today. */
	private async pickedNow(project: StorageProject, task: ConversationTask, accountId: string, model: HarnessModelRef | null, leavesAuto: boolean): Promise<ChatPayment | null> {
		const signIns = await this.signInsOf(accountId);
		const route = { accountId, provider: model?.provider ?? null };
		return leavesAuto ? paymentNow(accountId, route.provider, signIns) : pickedPayment(task.harnessPayment, readLedger(this.dir(project, task.id)), route, signIns);
	}

	private budgets(task: ConversationTask): HarnessContextBudgets {
		return { shared: this.deps.contextBudget?.shared() ?? null, chat: parseContextBudget(task.harnessContextBudget) };
	}

	/**
	 * Saves the token limits for every chat and this chat's own, both or neither, only over the ones the caller saw. The
	 * next turn runs on them; a running one keeps its own.
	 */
	async setContextBudget(project: StorageProject & { id: string }, task: ConversationTask, expected: HarnessContextBudgets, next: HarnessContextBudgets): Promise<HarnessContextBudgetSaved> {
		this.assertEnabled();
		const store = this.deps.contextBudget;
		if (!store) throw new Error("This dev3 cannot store context limits");
		for (const budget of [next.shared, next.chat]) if (budget && Object.keys(budgetProblems(budget)).length > 0) throw new Error("These context limits are out of order or out of range");
		const saved = await store.change(async (shared, write) => {
			if (!sameBudget(shared, expected.shared)) return null;
			const stored = sameBudget(expected.chat, next.chat) ? (sameBudget(parseContextBudget(task.harnessContextBudget), expected.chat) ? task : null) : await store.saveChat({ projectId: project.id, taskId: task.id }, expected.chat, next.chat);
			if (stored && !sameBudget(shared, next.shared)) write(next.shared);
			return stored;
		});
		if (!saved) return { composer: await this.composer(project, (await this.deps.reloadTask?.({ projectId: project.id, taskId: task.id })) ?? task), changed: true };
		if (!sameBudget(expected.shared, next.shared) || !sameBudget(expected.chat, next.chat)) store.changed({ taskId: task.id, budgets: next });
		return { composer: await this.composer(project, saved), changed: false };
	}

	/**
	 * A chat on Default keeps the Claude model its last run took, shown as its model: a new model, or a list that could
	 * not be read this time, never moves a conversation under way.
	 */
	private heldModel(project: StorageProject, task: ConversationTask, accountId: string): HarnessModelRef | null {
		const start = latestRun(readLedger(this.dir(project, task.id)))?.start;
		const model = start?.route?.accountId === accountId && !start.modelPicked ? start.route.model : null;
		return model?.provider === ANTHROPIC_PROVIDER ? model : null;
	}

	/** The first turn fixes an unfixed variant on the account it runs on: a later default change never moves it. */
	private async fixAccount(project: { id: string }, task: ConversationTask, account: HarnessComposerState["account"], model: HarnessModelRef | null): Promise<void> {
		if (!account?.label || (task.accountId === account.id && task.accountLabel === account.label)) return;
		if (!this.deps.saveAccount) throw new Error("This dev3 cannot store a harness task's account");
		await this.deps.saveAccount({ projectId: project.id, taskId: task.id }, {
			accountId: account.id, accountLabel: account.label,
			...(task.accountId === account.id ? {} : { harnessPayment: paymentNow(account.id, model?.provider, account.signIns) }),
		});
	}

	private mode(task: ConversationTask): Dev3Mode {
		return effectiveDev3Mode(task);
	}

	/** What the chat runs under now. A turn whose task changed hands since it began keeps its own gate until it ends. */
	private shownMode(task: ConversationTask): Dev3Mode {
		const entry = this.turns.get(task.id);
		const gate = entry && entry.foreignCode !== !!task.foreignCode ? Atomics.load(entry.approvals, 0) : -1;
		return gate === -1 ? this.mode(task) : gate === 1 ? DEV3_MODE_ASK_CHANGES : DEV3_MODE_NEVER_ASK;
	}

	/**
	 * The route a retry of `runId` runs on: the one its run-start recorded, or, for a run from before routes, the
	 * conversation's own account. Refused when that account cannot run now: never sent on another one instead.
	 */
	private async retryRoute(project: StorageProject, task: ConversationTask, runId: string, current: HarnessComposerChoice | null, moved?: HarnessModelRef): Promise<HarnessComposerChoice> {
		const route = runStartOf(readLedger(this.dir(project, task.id)), runId)?.route;
		if (moved && !(route?.model && sameBedrockModel(route.model, moved))) throw new Error("A retry moves only to another region of the model it ran on");
		if (!route) {
			if (!current || task.accountId !== current.accountId) throw new HarnessNoAccountError();
			return current;
		}
		const { accounts } = await this.deps.harnessAccounts();
		const account = accounts.find((entry) => entry.id === route.accountId);
		if (!account) throw new HarnessAccountUnavailableError("The account this reply ran on is no longer in Settings → Accounts: send it again instead");
		if (!account.signedIn) throw new HarnessAccountUnavailableError("The account this reply ran on is signed out: sign in again, or send it again instead");
		return { accountId: route.accountId, model: moved ?? route.model, thinkingLevel: isHarnessThinkingLevel(route.thinkingLevel) ? route.thinkingLevel : null, ...(current?.heldModel ? { heldModel: true as const } : {}) };
	}

	private approvalsOn(task: ConversationTask): boolean {
		return this.mode(task) === DEV3_MODE_ASK_CHANGES;
	}

	/**
	 * `limit`: only that many of the newest messages, from `from` on when it is among them, and the user's older prompts
	 * apart. Without it, all the tail reader holds.
	 */
	async conversation(project: StorageProject & { id: string }, task: ConversationTask, view: { limit?: number; from?: string } = {}): Promise<HarnessConversation> {
		this.assertEnabled();
		if (!this.turns.has(task.id)) {
			this.board({ projectId: project.id, taskId: task.id }, (ids) => this.deps.reconcile(ids));
			this.reconcileQuestions(project, task);
			// Whatever kept the queue waiting (no account, the setting off, another dev3's lock) may be gone now.
			void this.drain(project, task, { quiet: true });
		}
		this.topicActions?.look(task.id, { project, task });
		const composer = await this.composer(project, task);
		// The transcript and `reply` must describe one moment: a message that ended during the read is in neither.
		for (let attempt = 1; ; attempt++) {
			const turn = this.turns.get(task.id);
			const ended = turn?.messagesEnded;
			const dir = this.dir(project, task.id);
			const sessionId = harnessSessionId(task.id, readLedger(dir));
			const transcript = await readTail(dir, sessionId);
			const now = this.turns.get(task.id);
			if (attempt < MAX_TRANSCRIPT_READS && now && (now !== turn || now.messagesEnded !== ended)) continue;
			// Same tick as the check: pushes already sent are in `reply`, and every later one continues it.
			const runningRunId = now?.runId ?? null;
			const runningMessage = runningRunId ? (now as TaskTurn).message.map((block) => ({ ...block, text: block.kind === "thinking" ? clipMiddle(block.text, THINKING_LIMIT) : block.text })) : null;
			const runningDiscussionPreviews = runningRunId ? (now as TaskTurn).previews?.shown() : undefined;
			const runningEnded = runningRunId ? (now as TaskTurn).messagesEnded : 0;
			const runningToolResults = runningRunId && (now as TaskTurn).ended.size ? Object.fromEntries((now as TaskTurn).ended) : undefined;
			const ledger = readLedger(dir);
			const { messages, truncated, earlierPrompts } = newestMessages(withUserParts(transcript.messages, ledger, readInboxLog(dir)), transcript.truncated, view);
			const approval = this.readable(project, task, this.askingNow(task.id)?.approval ?? (runningRunId ? null : await this.approvalView(project, task, ledger)));
			const state = this.runState(project, task);
			const latest = runningRunId ? null : latestRun(ledger);
			const resumingRunId = now?.planned?.runId ?? (latest?.planned ? latest.start.runId : undefined);
			const target = !now && !state.newerVersion && !runLockLive(dir) ? recoveryFor(dir, ledger, transcript.messages) : null;
			const recovery = target?.view;
			const goesOn = target && longRetryPlan(ledger, transcript.messages);
			if (recovery && goesOn) {
				recovery.action = "retry";
				recovery.goesOn = true;
				delete recovery.nothingRan;
				const wait = this.resumeRetryWait(project, task);
				if (wait) recovery.wait = { due: wait.due, ...(wait.limit ? { limit: wait.limit } : {}), offline: noAnswer(latestRun(ledger)?.end?.error ?? "") };
			}
			if (recovery && target?.unsentInput && target.plan.checkpoint) {
				const { typed, images, parts } = userMessage(target.unsentInput.text, target.unsentInput.images, target.unsentInput.pastes);
				recovery.preview = { text: clipPrompt(typed), at: target.plan.checkpoint.origin, images: images.length, parts: parts?.map(clipPart) };
			}
			const since = now?.runId ? runStartOf(ledger, now.runId)?.at : undefined;
			const runningPrompt = now?.shown && !(since && transcript.messages.some((message) => message.role === "user" && message.at >= since)) ? now.shown : undefined;
			return { sessionId, messages, ...(runningPrompt ? { runningPrompt } : {}), ...(earlierPrompts ? { earlierPrompts } : {}), questions: this.questionsView(project.id, task.id, dir, ledger), ...this.discussionsAndAway(task, dir, ledger), subagents: this.subagentsView(task.id, dir, ledger), commands: this.commandsView(task.id, dir, ledger), approval, extensionFaults: await this.shownExtensionFaults(task, ledger), unsentTurn: runningRunId ? null : unsentRun(ledger), truncated, runningRunId, runningMessage, ...(runningEnded ? { runningEnded } : {}), ...(runningToolResults ? { runningToolResults } : {}), ...(runningDiscussionPreviews?.length ? { runningDiscussionPreviews } : {}), runStarts: runStarts(ledger), runAccounts: this.runAccountLabels(ledger, task, composer.accounts), runStats: runStats(ledger), runMcp: runMcpProblems(ledger), runTopics: runTopics(ledger), ...(resumingRunId ? { resumingRunId } : {}), ...(runningRunId && now?.stats ? { runningStats: now.stats.tracker.snapshot() } : {}), ...(runningRunId && now?.compact ? { runningCompact: true as const } : {}), ...state, interrupted: state.interrupted && !!recovery, ...(recovery ? { recovery } : {}), queued: this.waiting(project, task).length, queue: await this.queueView(project, task), composer };
		}
	}

	/**
	 * A page of the current conversation's stored messages next to one of them. It never opens the session or changes
	 * what the model reads. "gone": the conversation restarted, or the message left the active branch.
	 */
	async history(project: StorageProject & { id: string }, task: ConversationTask, sessionId: string, anchor: HistoryAnchor, limit: number): Promise<HarnessHistoryPage> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const ledger = readLedger(dir);
		const file = sessionId === harnessSessionId(task.id, ledger) ? findHarnessSessionFile(dir, sessionId) : null;
		const page = file ? await readHistoryPage(file, anchor, limit) : null;
		if (!page) return { status: "gone" };
		const messages = withUserParts(page.messages, ledger, readInboxLog(dir));
		const starts = messages.length > 0 ? runStartsBetween(ledger, messages[0].at, messages[messages.length - 1].at) : {};
		const shown = new Set(Object.keys(starts));
		const accounts = this.runAccountLabels(ledger, task, (await this.deps.harnessAccounts()).accounts, shown);
		return { ...page, status: "ok", messages, runs: { starts, accounts, stats: runStats(ledger, shown), mcp: runMcpProblems(ledger, shown), topics: runTopics(ledger, shown) } };
	}

	/** The nearest message the human wrote before or after a stored one: who sent each is in dev3's own records. */
	async findUserMessage(project: StorageProject & { id: string }, task: ConversationTask, sessionId: string, anchor: { before: string } | { after: string }): Promise<HarnessUserMessagePlace> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const ledger = readLedger(dir);
		const file = sessionId === harnessSessionId(task.id, ledger) ? findHarnessSessionFile(dir, sessionId) : null;
		const partsOf = userPartsReader(ledger, readInboxLog(dir));
		const found = file ? await findUserMessage(file, anchor, (line) => lineHasUserWords(line, partsOf)) : null;
		return found ? { status: "ok", ...found } : { status: "gone" };
	}

	/**
	 * Where the chat shows these cards: the stored message, or null for one the running turn has not stored yet. A card
	 * that an edit or a restart took out of the chat is left out.
	 */
	async cardPlaces(project: StorageProject & { id: string }, task: ConversationTask, cards: readonly { cardId: string; at: string }[]): Promise<Map<string, string | null>> {
		this.assertEnabled();
		if (cards.length === 0) return new Map();
		const dir = this.dir(project, task.id);
		const ledger = readLedger(dir);
		const file = findHarnessSessionFile(dir, harnessSessionId(task.id, ledger));
		const places = new Map<string, string | null>(file ? await findCardMessages(file, new Set(cards.map(({ cardId }) => cardId))) : []);
		const runId = this.turns.get(task.id)?.runId;
		const since = runId ? runStartOf(ledger, runId)?.at : undefined;
		for (const { cardId, at } of cards) if (since && at >= since && !places.has(cardId)) places.set(cardId, null);
		return places;
	}

	/** The whole reply of the ended turn whose last message is `entryId`, as Markdown, however many messages it took; null when gone. */
	async replyMarkdown(project: StorageProject & { id: string }, task: ConversationTask, sessionId: string, entryId: string): Promise<string | null> {
		const written: HarnessTranscriptMessage[] = [];
		const starts = new Map<string, string>();
		let anchor: HistoryAnchor = { around: entryId };
		for (let chars = 0; chars < MAX_REPLY_CHARS; ) {
			const page = await this.history(project, task, sessionId, anchor, REPLY_PAGE_MESSAGES);
			if (page.status !== "ok" || (written.length === 0 && page.target !== entryId)) return null;
			const upTo = written.length === 0 ? page.messages.findIndex((message) => message.id === entryId) + 1 : page.messages.length;
			for (const [runId, at] of Object.entries(page.runs.starts)) starts.set(runId, at);
			// Only the words are copied: tool bodies are let go page by page.
			const pieces = page.messages.slice(0, upTo).map((message) => (message.role === "assistant" ? { ...message, blocks: message.blocks.filter((block) => block.kind === "text") } : message));
			written.unshift(...pieces);
			for (const piece of pieces) if (piece.role === "assistant") for (const block of piece.blocks) if (block.kind === "text") chars += block.text.length;
			const end = written[written.length - 1];
			const runAt = [...starts.values()].filter((at) => at <= end.at).sort().pop();
			const begun = runAt ? written[0].at < runAt : written.some((message) => message.role === "user" && !message.steered);
			if (begun || !page.hasOlder) break;
			anchor = { before: written[0].id };
		}
		const turn = replyTurns(written, starts, null).get(written.length - 1);
		return turn ? turnMarkdown(written, turn) : null;
	}

	/** `runAccounts` with a stored name: the registry's, else the one kept with the conversation, else nothing to name it by. */
	private runAccountLabels(ledger: readonly LedgerRecord[], task: ConversationTask, accounts: HarnessComposerState["accounts"], shown?: ReadonlySet<string>): Record<string, HarnessRunAccount> {
		const labels = new Map((accounts ?? []).map((account) => [account.id, account.label]));
		const named: Record<string, HarnessRunAccount> = {};
		for (const [runId, run] of Object.entries(runAccounts(ledger, shown))) {
			const label = labels.get(run.accountId) ?? (run.accountId === task.accountId ? task.accountLabel : null);
			if (label) named[runId] = { ...run, label };
		}
		return named;
	}

	/** `move` takes changes in as they come and keeps their order itself: an alert must not wait for an earlier board write. */
	private board(ids: TaskIds, move: (ids: TaskIds) => Promise<void>): void {
		// The card's move is the turn's last write: a restart waits for it too.
		const lease = this.gate.hold(this.workKey(ids.projectId, ids.taskId));
		void Promise.resolve().then(() => move(ids)).catch(() => {}).then(() => lease.release());
	}

	/** What the ledger says about turns this view did not see: one cut short, or one a newer dev3 ran. */
	private runState(project: StorageProject, task: ConversationTask): { interrupted: boolean; newerVersion: boolean } {
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		// A turn holds the lock from its run-start to its run-end, so a live lock means it still runs, here or in another dev3.
		const interrupted = lastRunInterrupted(records) && !runLockLive(dir);
		const piVersion = this.deps.bundledPiVersion();
		const session = findHarnessSessionFile(dir, harnessSessionId(task.id, records));
		const refusal =
			piVersion &&
			versionRefusal({
				piVersion,
				sessionVersion: BUNDLED_PI_SESSION_VERSION,
				newestLedgerPiVersion: newestLedgerPiVersion(records),
				sessionHeaderVersion: session ? readSessionHeaderVersion(session) : undefined,
			});
		return { interrupted, newerVersion: Boolean(refusal) };
	}

	async models(accountId: string): Promise<HarnessModelOption[]> {
		this.assertEnabled();
		// Listing models loads no extension: the plain worker answers, and the extension store stays off this read path.
		const models = await this.deps.worker({ ...(await this.deps.account(accountId)), extensionSet: "" }).models();
		const listed = models.map((model) => ({ ...model, selector: `${model.provider}/${model.id}` }));
		const startup = this.deps.defaultModel(accountId);
		// Marked as `turnModel` resolves it, so the chip and the Launch dialog name what a turn runs.
		const lead = dev3DefaultModel(listed, startup);
		return dev3ModelOrder(listed, startup).map((entry) => {
			const { thinkingLevels, selector: _selector, ...model } = entry;
			const levels = (thinkingLevels ?? []).filter(isHarnessThinkingLevel);
			return { ...model, ...(levels.length > 1 ? { thinkingLevels: levels } : {}), ...(entry === lead ? { isDefault: true as const } : {}) };
		});
	}

	/**
	 * The model a turn runs and its context window. With none picked, the default the Launch dialog preselects, never
	 * pi's per-provider one, which may be an older model (review 2661 S3); `mustPick` when the account has models but no
	 * default. A list that cannot be read leaves the default null and the window unknown. Throws `HarnessSignInNeededError`
	 * when the pick's provider is signed out, or a `subscriptionOnly` turn has no subscription to pay.
	 */
	private async turnModel(worker: HarnessAccountWorker, extensionSet: string, accountId: string, picked: HarnessModelRef | null, subscriptionOnly: boolean, budget: HarnessContextBudget | null = null): Promise<{ model: HarnessModelRef | null; contextWindow: number | null; name: string | null; mustPick?: true }> {
		// The default comes from the worker the composer lists with: a worker of another extension set may know another list.
		const list = async () => {
			const source = picked || !extensionSet ? worker : this.deps.worker({ ...(await this.deps.account(accountId)), extensionSet: "" });
			return (await source.models()).map((model) => ({ ...model, selector: `${model.provider}/${model.id}` }));
		};
		const [listed, signIns] = await Promise.all([list().catch(() => null), this.signInsOf(accountId)]);
		const head = picked || !listed ? null : dev3DefaultModel(listed, this.deps.defaultModel(accountId));
		if (!picked && !head && listed?.length) return { model: null, contextWindow: null, name: null, mustPick: true };
		const run = picked ? runnableModel(picked, { listed, signIns, subscriptionOnly }) : { model: head && { provider: head.provider, id: head.id }, listed: head ?? undefined };
		assertAutoPays(run.model, { signIns, subscriptionOnly });
		const { model, listed: info } = run;
		if (!listed) return { model, contextWindow: null, name: null };
		const limits = budget && info ? this.deps.contextBudget?.model(accountId, info) : undefined;
		return { model, contextWindow: (limits ? budgetOnModel(budget as HarnessContextBudget, limits).ceiling : info?.contextWindow) ?? null, name: info?.name || (model ? `${model.provider}/${model.id}` : null) };
	}

	private async signInsOf(accountId: string): Promise<HarnessSignIn[] | undefined> {
		return (await this.deps.harnessAccounts()).accounts.find((account) => account.id === accountId)?.signIns;
	}

	/** The user names, by hand, a model Auto's account has no subscription for: from then on the chat is theirs, not Auto's. */
	private async leavesAuto(task: ConversationTask, accountId: string | null | undefined, model: HarnessModelRef | null): Promise<boolean> {
		return !!model && !!accountId && onAutoSubscription(task) && !hasSubscription(await this.signInsOf(accountId), model.provider);
	}

	/** The account's default by name; refused when there is none, since the chat would only stay on the model it holds. */
	private async namedDefault(accountId: string): Promise<HarnessModelRef> {
		const lead = (await this.models(accountId)).find((model) => model.isDefault);
		if (!lead) throw new HarnessModelChoiceError();
		return { provider: lead.provider, id: lead.id };
	}

	/** The model for the variant's next turns, like `/model`: the account stays, and the mode is kept. */
	async setModel(project: StorageProject & { id: string }, task: ConversationTask, model: HarnessModelRef | null, { bySettings = false } = {}): Promise<HarnessComposerState> {
		this.assertEnabled();
		if (model !== null && !(typeof model?.provider === "string" && model.provider && typeof model.id === "string" && model.id && !model.provider.includes("/"))) {
			throw new Error("A model needs a provider and an id, or null for the account's default");
		}
		if (!this.deps.saveConfigId) throw new Error("This dev3 cannot store a harness task's model");
		// Default on a chat that holds its model means today's default, stored by name so the hold ends.
		const { choice } = model ? { choice: null } : await this.composer(project, task);
		const next = choice?.heldModel ? await this.namedDefault(choice.accountId) : model;
		const leavesAuto = await this.leavesAuto(task, task.accountId, model);
		const saved = await this.deps.saveConfigId({ projectId: project.id, taskId: task.id }, (current) => dev3ConfigId(this.mode(current), next), {
			leavesAuto,
			...(task.accountId ? { harnessPayment: await this.pickedNow(project, task, task.accountId, next, leavesAuto) } : {}),
		});
		const moved = next ? await this.followModel(project, task, saved, next, { leavesAuto, bySettings }) : saved;
		// A first message refused for want of a model waits in the queue: the pick is what it waited for.
		if (next) void this.drain(project, moved, { quiet: true }).catch(() => {});
		return this.composer(project, moved);
	}

	/** The first pick is asked for once: every other chat that waits for a model starts on it too. */
	private firstModel(taskId: string, model: HarnessModelRef): void {
		this.modelWaits.delete(taskId);
		void this.deps.modelPicked?.(model).then(async (remembered) => {
			if (!remembered) return;
			for (const [id, { project, task }] of [...this.modelWaits]) {
				this.modelWaits.delete(id);
				const live = this.deps.reloadTask ? await this.deps.reloadTask({ projectId: project.id, taskId: id }) : task;
				if (live && !live.accountId && !parseDev3ConfigId(live.configId)?.model) await this.setModel(project, live, model, { bySettings: true }).catch(() => {});
			}
		});
	}

	/**
	 * A model of another provider runs on what this chat keeps for that one. A model only the account's own API key runs
	 * was picked with its price beside it: that is the explicit choice of the key.
	 */
	private async followModel(project: StorageProject & { id: string }, before: ConversationTask, task: ConversationTask, model: HarnessModelRef, { leavesAuto, bySettings }: { leavesAuto: boolean; bySettings: boolean }): Promise<ConversationTask> {
		const { subscriptions } = this.deps;
		if (!subscriptions) return task;
		const ids = { projectId: project.id, taskId: task.id };
		if (!parseDev3ConfigId(before.configId)?.model && !before.accountId) this.firstModel(task.id, model);
		const { accountId, harnessPayment } = task;
		if (!bySettings && accountId && harnessPayment?.accountId === accountId && harnessPayment.kind === "api" && !hasSubscription(await this.signInsOf(accountId), model.provider)) {
			const same = parseDev3ConfigId(before.configId)?.model?.provider === model.provider && !leavesAuto;
			return same ? task : subscriptions.bind(ids, model.provider, { mode: "key", accountId, ...(task.accountLabel ? { label: task.accountLabel } : {}) });
		}
		// Every one may be spent: the chat then says so at its next message.
		return this.subscribe(project, task).then(() => subscriptions.settle(ids, model.provider)).catch(() => task);
	}

	/** The person's own pick: the only way a chat that already runs in Ask on someone else's code gets Bypass. */
	async setMode(project: StorageProject & { id: string }, task: ConversationTask, mode: Dev3Mode): Promise<HarnessComposerState> {
		this.assertEnabled();
		if (mode !== DEV3_MODE_ASK_CHANGES && mode !== DEV3_MODE_NEVER_ASK) throw new Error("Unknown permission mode");
		if (!this.deps.saveMode) throw new Error("This dev3 cannot store a harness task's permissions");
		const saved = await this.deps.saveMode({ projectId: project.id, taskId: task.id }, (current) => {
			if (!this.turns.has(task.id) && runLockLive(this.dir(project, task.id))) throw new Error("Change permissions in the dev3 running this turn");
			if (this.subagents.elsewhere(this.dir(project, task.id))) throw new Error("Change permissions in the dev3 running this chat's subagents");
			const config = parseDev3ConfigId(current.configId);
			if (!config && current.configId) throw new Error("Unknown chat configuration");
			const configId = dev3ConfigId(mode, config?.model ?? null);
			return { configId, foreignBypass: foreignBypassFor(configId, current.foreignCode) };
		});
		const entry = this.turns.get(task.id);
		if (entry) setFlag(entry.approvals, Number(this.approvalsOn(saved)));
		this.subagents.setApprovals(task.id, this.approvalsOn(saved));
		this.deps.push({ projectId: project.id, taskId: task.id, runId: entry?.runId ?? "", kind: "mode-changed", mode: this.mode(saved) });
		return this.composer(project, saved);
	}

	/** The effort for the variant's next turns, like the model: pi clamps it to what the model offers. */
	async setThinkingLevel(project: StorageProject & { id: string }, task: ConversationTask, level: HarnessThinkingLevel | null): Promise<HarnessComposerState> {
		this.assertEnabled();
		if (level !== null && !isHarnessThinkingLevel(level)) throw new Error("Unknown effort level");
		if (!this.deps.saveThinkingLevel) throw new Error("This dev3 cannot store a harness task's effort");
		await this.deps.saveThinkingLevel({ projectId: project.id, taskId: task.id }, level);
		return this.composer(project, { ...task, harnessThinkingLevel: level });
	}

	/**
	 * Moves the conversation to another account with the model and effort it runs there, stored in one write: never an
	 * account beside a model it cannot run. A running turn and its retries keep their own route (`send`); the next turn
	 * takes this one, and the ledger records the switch for `accountReplayBoundary`.
	 */
	async setAccount(project: StorageProject & { id: string }, task: ConversationTask, accountId: string, model: HarnessModelRef | null, level: HarnessThinkingLevel | null): Promise<HarnessComposerState> {
		this.assertEnabled();
		if (level !== null && !isHarnessThinkingLevel(level)) throw new Error("Unknown effort level");
		if (isAutoAccountId(accountId)) return this.setAutoAccount(project, task, model, level);
		const { accounts } = await this.deps.harnessAccounts();
		const target = accounts.find((account) => account.id === accountId);
		if (!target) throw new HarnessAccountUnavailableError("This account is no longer in Settings → Accounts");
		if (!target.signedIn) throw new HarnessAccountUnavailableError("That account is signed out: sign in again in Settings → Accounts");
		if (model) {
			const option = (await this.models(accountId)).find((entry) => entry.provider === model.provider && entry.id === model.id);
			const moves = task.accountId !== accountId;
			if (moves && option?.unconfirmed) throw new HarnessAccountUnavailableError(`Couldn't check whether that account has ${model.provider}/${model.id}`);
			if (!option || (moves && option.unlisted)) {
				throw new HarnessAccountUnavailableError(`${model.provider}/${model.id} is not available on that account`);
			}
		}
		if (!this.deps.saveChoice) throw new Error("This dev3 cannot store a harness conversation's account");
		const previous = task.accountId ?? null;
		// The mode is read as it is stored: permissions changed while the models were listed are kept, never loosened.
		const leavesAuto = await this.leavesAuto(task, accountId, model);
		const harnessPayment = await this.pickedNow(project, task, accountId, model, leavesAuto);
		const stored = await this.deps.saveChoice({ projectId: project.id, taskId: task.id }, { accountId, accountLabel: target.label, harnessThinkingLevel: level, harnessPayment }, (current) => dev3ConfigId(this.mode(current), model), { leavesAuto });
		const saved = (model && await this.deps.subscriptions?.bind({ projectId: project.id, taskId: task.id }, model.provider, { mode: harnessPayment?.kind === "api" ? "key" : "picked", accountId, label: target.label })) || stored;
		if (model && !task.accountId && !parseDev3ConfigId(task.configId)?.model) this.firstModel(task.id, model);
		this.accountMoved(project, task.id, previous, accountId);
		this.accountSettled(project, saved, !!model);
		return this.composer(project, saved);
	}

	/** The chat's provider back on Auto: it stays where it is while that subscription works. */
	private async setAutoAccount(project: StorageProject & { id: string }, task: ConversationTask, picked: HarnessModelRef | null, level: HarnessThinkingLevel | null): Promise<HarnessComposerState> {
		const { subscriptions, saveThinkingLevel, saveConfigId } = this.deps;
		const model = picked ?? parseDev3ConfigId(task.configId)?.model ?? (await this.composer(project, task)).choice?.model;
		if (!subscriptions || !saveThinkingLevel || !saveConfigId) throw new Error("This dev3 cannot store a harness conversation's account");
		if (!model) throw new HarnessModelChoiceError("Auto needs a model: pick one for this chat");
		const ids = { projectId: project.id, taskId: task.id };
		if (level !== (task.harnessThinkingLevel ?? null)) await saveThinkingLevel(ids, level);
		await saveConfigId(ids, (current) => dev3ConfigId(this.mode(current), model));
		const held = task.accountId && hasSubscription(await this.signInsOf(task.accountId), model.provider) ? { accountId: task.accountId, ...(task.accountLabel ? { label: task.accountLabel } : {}) } : {};
		const bound = await subscriptions.bind(ids, model.provider, { mode: "auto", ...held });
		if (!task.accountId && !parseDev3ConfigId(task.configId)?.model) this.firstModel(task.id, model);
		const saved = await this.subscribe(project, bound).catch(() => bound);
		this.accountSettled(project, saved, true);
		return this.composer(project, saved);
	}

	/** The chat's account is another one from its next request on, by the user's hand or by Auto: what runs now ends where it began. */
	accountMoved(project: StorageProject & { id: string }, taskId: string, previous: string | null, accountId: string): void {
		const turn = this.turns.get(taskId);
		if (turn) turn.selectedAccountId = accountId;
		this.commands.accountChanged(taskId, accountId);
		if (previous === accountId) return;
		const dir = this.dir(project, taskId);
		mkdirSync(dir, { recursive: true });
		appendLedger(dir, { type: "account", at: new Date().toISOString(), accountId, previous });
	}

	/** The user chose who pays: what waited for that goes now. */
	private accountSettled(project: StorageProject & { id: string }, task: ConversationTask, drains: boolean): void {
		const wait = openRetryWait(readLedger(this.dir(project, task.id)));
		this.limitOver(project.id, task.id);
		if (wait?.limit) {
			this.longRetries.delete(task.id);
			this.setRetryClock(project, task, { ...wait, limit: undefined, due: Date.now() });
		} else if (drains) void this.drain(project, task, { quiet: true }).catch(() => {});
	}

	/** The messages waiting in the task's inbox, oldest first; a file that can never be sent is dropped on the way. */
	private waiting(project: StorageProject & { id: string }, task: ConversationTask) {
		const dir = this.dir(project, task.id);
		const onDrop = (drop: InboxDrop) => this.deps.dropped?.({ projectId: project.id, taskId: task.id }, drop);
		const records = readLedger(dir);
		const waiting = readInbox(dir, records, { maxChars: MAX_INBOX_MESSAGE_CHARS, onDrop });
		// A notice is never a row of the queue; one the agent heard another way, or no longer needs, is swept.
		const log = readInboxLog(dir);
		const notices = waiting.filter((message) => noticePartOf(log.get(message.id)));
		if (notices.length === 0) return waiting;
		const untold = new Set([...questionState(records).notices, ...discussionNotices(records), ...subagentState(records).notices, ...subagentState(records).waits].map((notice) => notice.notice));
		removeInboxMessages(dir, notices.filter((message) => !untold.has(message.id)).map((message) => message.id));
		return waiting.filter((message) => !notices.includes(message));
	}

	/** What the running turn has read already; the files stay until it ends. */
	private readSteers(taskId: string): Set<string> {
		return new Set([...(this.turns.get(taskId)?.steers ?? [])].flatMap(([id, steer]) => (steer.delivered ? [id] : [])));
	}

	/** The waiting messages in the order they go: the user's own arrangement first, then the rest as they arrived. */
	private ordered(project: StorageProject & { id: string }, task: ConversationTask): InboxMessage[] {
		const claimed = this.claimed.get(task.id);
		const waiting = this.waiting(project, task).filter((message) => !claimed?.has(message.id));
		return inQueueOrder(waiting, readQueueSettings(this.dir(project, task.id)).order);
	}

	/**
	 * The queue as the tray shows it: what waits, in order, then the running turn's steers pi has not taken yet. A run that
	 * resumes after a restart, or that another dev3 runs, holds nothing: the queue goes after it. Async only
	 * while a batch is parked: an expired one holds nothing, as `drain` sends past it (review 2744 W3).
	 */
	private queueView(project: StorageProject & { id: string }, task: ConversationTask): HarnessQueue | Promise<HarnessQueue> {
		const dir = this.dir(project, task.id);
		const ledger = readLedger(dir);
		const log = readInboxLog(dir);
		const entry = this.turns.get(task.id);
		const idle = !entry;
		const items = this.ordered(project, task).map((message) => queueItem(message, log.get(message.id)));
		for (const [id, steer] of entry?.steers ?? []) {
			if (steer.delivered || steer.recalled || steer.notice) continue;
			items.push(steer.agent ?? { id, kind: "steer", text: rowText(steer.typed), images: steer.images, pastes: steer.pastes, ...(steer.news ? { news: steer.news } : {}), ...(entry?.interrupting ? { interrupting: true as const } : {}) });
		}
		const view: HarnessQueue = { items, together: readQueueSettings(dir).together, held: idle && !latestRun(ledger)?.planned && !openRetryWait(ledger) && !runLockElsewhere(dir) && lastRunHeld(ledger, dir) && !this.sentWaits(project, task, ledger), waitsFor: null };
		if (!idle) return view;
		const parked = pendingApproval(ledger);
		if (!parked) return view;
		return this.approvalExpiry(parked, task).then((expired) => (expired ? view : { ...view, waitsFor: "approval" }));
	}

	private pushQueued(project: StorageProject & { id: string }, task: ConversationTask): void {
		const seq = (this.queueSeq.get(task.id) ?? 0) + 1;
		this.queueSeq.set(task.id, seq);
		const send = (queue: HarnessQueue) => {
			if (this.queueSeq.get(task.id) !== seq) return;
			const count = queue.items.filter((item) => item.kind !== "steer" && !item.steering).length;
			this.deps.push({ projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "", kind: "queued", count, queue });
		};
		const view = this.queueView(project, task);
		if (view instanceof Promise) view.then(send, () => {});
		else send(view);
	}

	/** A parked batch the user can still Run: it holds the queue and a steer typed after it. */
	private async approvalWaits(ledger: readonly LedgerRecord[], task: ConversationTask): Promise<boolean> {
		const parked = pendingApproval(ledger);
		return !!parked && !(await this.approvalExpiry(parked, task));
	}

	/**
	 * The user's message while a turn may run (Enter): steered into the running turn at its next step. With no turn here
	 * it is sent as one; when the turn cannot take it (starting, compacting, stopping, ending, or another dev3 runs it)
	 * it is queued and goes after.
	 */
	async steer(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: { images?: unknown; pastes?: unknown; composed?: true } = {}): Promise<HarnessSteerResult> {
		this.assertEnabled();
		const message = userMessage(text, options.images, options.pastes, options.composed);
		this.userSpoke(project, task);
		const input = { text: message.typed, images: message.images, pastes: message.pastes, ...(message.composed ? { composed: message.composed } : {}) };
		const entry = this.turns.get(task.id);
		if (!entry) {
			const dir = this.dir(project, task.id);
			// Typed during a run that has since ended on a parked batch: it waits, it decides nothing.
			const ledger = readLedger(dir);
			// An open question does not hold it: it goes now, and the question stays open.
			const running = runLockLive(dir);
			const latest = running ? latestRun(ledger) : null;
			if (latest && !latest.end && latest.start.retries && latest.start.checkpoint && matchesInput(input, latest.start.checkpoint)) {
				return { mode: "sent", runId: latest.start.runId };
			}
			const waits = running || (await this.approvalWaits(ledger, task));
			// A turn that started while the expiry was checked takes the message as a steer.
			if (this.turns.has(task.id)) return this.steer(project, task, text, options);
			if (waits) return { mode: "queued", id: this.file(project, task, message).id };
			try {
				const { runId } = await this.send(project, task, text, options);
				return { mode: "sent", runId };
			} catch (error) {
				if (error instanceof HarnessPaymentQuestionError || this.waitsForLimit(project, task, error)) return { mode: "queued", id: this.file(project, task, message, { sent: true }).id };
				if (!(error instanceof RestartSealedError)) throw error;
				return { mode: "queued", id: this.queueForRestart(project, task, message).id };
			}
		}
		// A second window may still offer Send while a relaunched host is already retrying the same input.
		const checkpoint = entry.retry?.checkpoint;
		if (checkpoint && matchesInput(input, checkpoint)) {
			if (!entry.runId) throw new HarnessTaskBusyError(task.id, { pid: process.pid, runId: "starting" });
			return { mode: "sent", runId: entry.runId };
		}
		if (entry.window && overContextWindow(message.prompt.length, entry.window.contextWindow)) {
			throw new HarnessWindowRefusalError(messageTokens(message.prompt.length), entry.window.contextWindow, entry.window.name);
		}
		const filed = this.file(project, task, message, { quiet: true });
		this.steerWaiting(project, task);
		this.pushQueued(project, task);
		return this.turns.get(task.id)?.steers.has(filed.id) ? { mode: "steered", id: filed.id } : { mode: "queued", id: filed.id };
	}

	/**
	 * The user set their level of a topic under an answer written for `written`, or undid it: the profile holds it already,
	 * and the agent is told beside their next message.
	 */
	levelSet(project: StorageProject & { id: string }, task: ConversationTask, change: { topicId: string; level: KnowledgeLevel; written?: KnowledgeLevel; undo?: true }): void {
		this.assertEnabled();
		appendLedger(this.dir(project, task.id), { type: "level-set", at: new Date().toISOString(), id: randomUUID(), ...change });
	}

	/** The run this chat's agent works on now, or null. */
	runningRunOf(taskId: string): string | null {
		return this.turns.get(taskId)?.runId ?? null;
	}

	/** The agent recorded the user's level in a profile topic during `runId`: its answer shows it. */
	levelGuessed(project: StorageProject & { id: string }, task: ConversationTask, guess: { runId: string; topicId: string; previous?: KnowledgeLevel; first?: true }): void {
		appendLedger(this.dir(project, task.id), { type: "level-guess", at: new Date().toISOString(), ...guess });
	}

	/** What an inline task button to this chat is bound to, and what its card says about the chat now. */
	async offerTarget(project: StorageProject & { id: string }, task: ConversationTask): Promise<ChatOfferTarget> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const approvalOpen = this.askingNow(task.id) !== null || (await this.approvalWaits(records, task));
		return { context: chatOfferContext(task.id, records), questions: openQuestions(records), working: this.turns.has(task.id) || runLockLive(dir) || this.subagents.count(task.id) > 0, approvalOpen };
	}

	/**
	 * The user's click on an inline task button in another chat: this chat's Enter, or its question card's answer when
	 * the button names that question. It goes now or not at all: never queued for a moment the user did not see.
	 * A throw means dev3 cannot tell whether it went. `heldId`: a click a restart holds goes through the inbox under that
	 * id, so a send repeated after a crash arrives once.
	 */
	async deliverOffer(project: StorageProject & { id: string }, task: ConversationTask, text: string, expected: ChatOfferContext, answers?: string, heldId?: string): Promise<OfferDelivery> {
		if (heldId && answers === undefined) return this.deliverHeldOffer(project, task, text, expected, heldId);
		const { context, approvalOpen } = await this.offerTarget(project, task);
		if (chatContextChange(expected, context) !== null) return { sent: false, reason: "changed" };
		if (approvalOpen) return { sent: false, reason: "approval" };
		const dir = this.dir(project, task.id);
		const moved = (records: readonly LedgerRecord[]) => chatContextChange(expected, chatOfferContext(task.id, records)) !== null;
		const before = new Set(this.waiting(project, task).map((message) => message.id));
		try {
			if (answers !== undefined) {
				const { answered } = await this.answer(project, task, answers, { text });
				return answered ? { sent: true, mode: "answered" } : { sent: false, reason: "changed" };
			}
			const entry = this.turns.get(task.id);
			if (entry) {
				if (!this.takesSteers(entry)) return { sent: false, reason: this.gate.refusesTurns() ? "restart" : "busy" };
				if (moved(readLedger(dir))) return { sent: false, reason: "busy" };
				await this.steer(project, task, text);
				return { sent: true, mode: "steered" };
			}
			if (runLockLive(dir)) return { sent: false, reason: "busy" };
			await this.send(project, task, text, {
				check: (records) => {
					if (moved(records)) throw new OfferContextChangedError();
				},
			});
			return { sent: true, mode: "started" };
		} catch (error) {
			if (error instanceof OfferContextChangedError) return { sent: false, reason: "changed" };
			if (error instanceof RestartSealedError) return { sent: false, reason: "restart" };
			if (error instanceof HarnessTaskBusyError) return { sent: false, reason: "busy" };
			// Nothing on disk took the text: it was refused whole. Otherwise nobody can say, and it must not go twice.
			const untouched = !moved(readLedger(dir)) && this.waiting(project, task).every((message) => before.has(message.id));
			if (!untouched) throw error;
			return { sent: false, reason: "refused", detail: error instanceof Error ? error.message : String(error) };
		}
	}

	/** Safe to repeat with the same `id`, whatever became of an earlier try. */
	private async deliverHeldOffer(project: StorageProject & { id: string }, task: ConversationTask, text: string, expected: ChatOfferContext, id: string): Promise<OfferDelivery> {
		const dir = this.dir(project, task.id);
		const joins = this.turns.has(task.id);
		const sent = (): OfferDelivery => ({ sent: true, mode: joins ? "steered" : "started" });
		// Asked first: once it is there, it is what moved the chat on.
		const arrived = () => inboxFileIds(dir).includes(id) || inboxLedgerState(readLedger(dir)).taken.has(id);
		const refusal = async (): Promise<OfferDelivery | null> => {
			const { context, approvalOpen } = await this.offerTarget(project, task);
			if (chatContextChange(expected, context) !== null) return { sent: false, reason: "changed" };
			if (approvalOpen) return { sent: false, reason: "approval" };
			const entry = this.turns.get(task.id);
			return this.gate.refusesTurns() && !(entry && this.takesSteers(entry)) ? { sent: false, reason: "restart" } : null;
		};
		try {
			if (arrived()) return sent();
			const refused = await refusal();
			if (refused) return refused;
			if (!this.turns.has(task.id)) {
				await this.assertSendable(project, task, text);
				const late = await refusal();
				if (late) return late;
			}
			if (this.turns.has(task.id)) this.enqueueUser(project, task, text, { id });
			// Until its turn is on record the chat looks unmoved, and the next held click would still fit it.
			else await this.sendFiled(project, task, this.file(project, task, userMessage(text, undefined, undefined), { id, sent: true }));
			return sent();
		} catch (error) {
			return arrived() ? sent() : { sent: false, reason: "refused", detail: error instanceof Error ? error.message : String(error) };
		}
	}

	/** The user sent something since the run that holds the queue, and only a restart kept it from going. A run that took it settles that. */
	private sentWaits(project: StorageProject & { id: string }, task: ConversationTask, ledger: readonly LedgerRecord[]): boolean {
		return this.waiting(project, task).some((message) => message.sent && !ledger.some((record) => record.type === "run-start" && record.inbox?.includes(message.id)));
	}

	/** The user's message while dev3 restarts or waits to: it stays in the queue, which goes once turns start again. */
	private queueForRestart(project: StorageProject & { id: string }, task: ConversationTask, message: UserMessage, later?: true): InboxMessage {
		const filed = this.file(project, task, message, { sent: true, later });
		this.drainAfterRestart(project, task);
		return filed;
	}

	/** Everything about a send that can be refused without starting it, so a sleeping task is not woken for nothing. */
	async assertSendable(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: { images?: unknown; pastes?: unknown; unpaid?: true } = {}): Promise<void> {
		this.assertEnabled();
		userMessage(text, options.images, options.pastes);
		if (this.runState(project, task).newerVersion) throw new Error("A newer dev3 continued this conversation. Update dev3 to continue.");
		const { choice } = await this.composer(project, task);
		if (!choice) throw new HarnessNoAccountError();
		const signIns = await this.signInsOf(choice.accountId);
		const route = { accountId: choice.accountId, provider: choice.model?.provider ?? null };
		if (!options.unpaid && task.accountId && !onAutoSubscription(task) && payingNow(signIns, route) === "api") {
			this.assertKeyChosen(project, task, route, chosenPayment(task.harnessPayment, readLedger(this.dir(project, task.id)), route), true);
		}
		if (choice.model) {
			// Only a sign-in that is missing or not Auto's needs the list to tell.
			if (onAutoSubscription(task) ? hasSubscription(signIns, choice.model.provider) : signIns?.some((signIn) => signIn.provider === choice.model?.provider)) return;
			runnableModel(choice.model, { listed: await this.models(choice.accountId).catch(() => null), signIns, subscriptionOnly: onAutoSubscription(task) });
			return;
		}
		// A list that cannot be read refuses nothing here, as in `turnModel`.
		const models = await this.models(choice.accountId).catch(() => []);
		if (models.length > 0 && !models.some((model) => model.isDefault)) throw new HarnessModelChoiceError();
	}

	/**
	 * `send` for the composer's Send: refused by a restart under way, the message is queued instead of lost. A turn the
	 * composer did not know of takes it as Enter would; `later`, the user's Tab, waits for that turn to end.
	 */
	async sendOrQueue(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: { images?: unknown; pastes?: unknown; later?: true; composed?: true } = {}): Promise<{ runId: string } | { queued: string }> {
		const { later } = options;
		try {
			return (await this.sendBehindKept(project, task, text, options)) ?? (await this.send(project, task, text, { images: options.images, pastes: options.pastes, composed: options.composed }));
		} catch (error) {
			if (error instanceof HarnessTaskBusyError) {
				if (later) return { queued: this.queue(project, task, text, options).id };
				const taken = await this.steer(project, task, text, options);
				return taken.mode === "sent" ? { runId: taken.runId } : { queued: taken.id };
			}
			// Kept in the queue, which goes once the user answers who pays.
			if (error instanceof HarnessPaymentQuestionError || this.waitsForLimit(project, task, error)) return { queued: this.file(project, task, userMessage(text, options.images, options.pastes, options.composed), { sent: true, later }).id };
			if (!(error instanceof RestartSealedError)) throw error;
			return { queued: this.queueForRestart(project, task, userMessage(text, options.images, options.pastes, options.composed), later).id };
		}
	}

	/**
	 * The last turn failed before the conversation had its message: that one goes first, and this one behind it. Null when
	 * there is none, or the queue may not go now; the message is then sent as usual.
	 */
	private async sendBehindKept(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: { images?: unknown; pastes?: unknown; composed?: true; filed?: InboxMessage }): Promise<{ queued: string } | null> {
		const dir = this.dir(project, task.id);
		const free = () => !this.turns.has(task.id) && !runLockLive(dir);
		if (!latestRun(readLedger(dir)) || !free() || this.runState(project, task).newerVersion) return null;
		const message = userMessage(text, options.images, options.pastes, options.composed);
		const records = readLedger(dir);
		const { messages, broken } = await readHarnessTranscript(dir, harnessSessionId(task.id, records));
		const target = broken ? null : recoveryFor(dir, records, messages);
		if (!target?.unsentInput && !target?.view.kept) return null;
		await this.assertSendable(project, task, text, { ...options, unpaid: true });
		if (await this.approvalWaits(readLedger(dir), task) || !free()) return null;
		const next = { text: message.typed, images: message.images, pastes: message.pastes, ...(message.composed ? { composed: message.composed } : {}) };
		if (target.unsentInput && !(await requeueUnsentInput(dir, task.id, next))) return null;
		if (!free()) return null;
		const unpaid = !!(await this.composer(project, task)).payment;
		if (!free()) return null;
		const filed = options.filed ?? this.file(project, task, message, { sent: unpaid || this.gate.refusesTurns() });
		await this.drain(project, task);
		return { queued: filed.id };
	}

	/**
	 * Files the user's message in the queue; every open view hears of it unless `quiet`. `later`: queued with Tab, for after
	 * the running turn. `hold`: their task sleeps, so it only waits.
	 */
	private file(project: StorageProject & { id: string }, task: ConversationTask, message: UserMessage, options: { quiet?: true; sent?: boolean; later?: true; hold?: boolean; id?: string } = {}): InboxMessage {
		if (this.shut.has(task.id) || (!options.hold && this.closing.has(task.id))) throw new Error(TASK_CLOSING_ERROR);
		this.waiting(project, task);
		this.userSpoke(project, task);
		const filed = enqueueInbox(this.dir(project, task.id), message.prompt, { id: options.id, read: this.readSteers(task.id), user: { images: message.images, pieces: message.pieces, composed: message.composed, sent: options.sent, now: !options.later } });
		if (!options.quiet) this.pushQueued(project, task);
		return filed;
	}

	/**
	 * Hands a filed message to the running turn. Recorded in the ledger before the worker hears of it, synchronously after
	 * the checks, so no `run-end` can land in between and settle a steer it never knew. One it cannot take stays queued.
	 */
	private steerFiled(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, message: InboxMessage): boolean {
		const own = ownMessage(message);
		const parts = message.pieces ? splitComposedPrompt(message.text, message.pieces)?.parts : undefined;
		return this.handSteer(project, task, entry, message, { delivered: false, typed: own.text, ...(parts ? { parts } : {}), images: own.images.length, ...pasteCounts(own.pastes) });
	}

	/**
	 * The one way from the inbox into the running turn: everything that waits goes at its next step, in arrival order,
	 * whoever wrote it. Only what the user queued with Tab and dev3's own notices (`afterTurn`) stay for after. One that cannot go holds back the later ones of
	 * its own kind; other senders' go as one turn's traffic at a time, the rest once pi took those. Whether any went.
	 */
	private steerWaiting(project: StorageProject & { id: string }, task: ConversationTask): boolean {
		const entry = this.turns.get(task.id);
		if (!entry || !this.steersNow(project, task, entry)) return false;
		const log = readInboxLog(this.dir(project, task.id));
		let traffic = [...entry.steers.values()].reduce((sum, steer) => sum + (steer.agent && !steer.delivered && !steer.recalled ? steer.typed.length : 0), 0);
		const held = { own: false, traffic: false };
		let handed = false;
		for (const message of this.ordered(project, task)) {
			const kind = message.from === "user" ? "own" : "traffic";
			if (held[kind] || message.afterTurn || (kind === "own" && !message.now)) continue;
			const sent = message.text.trim();
			// Past the model's window: it waits, and the drain after the run says why it cannot go.
			const fits = !(entry.window && overContextWindow(sent.length, entry.window.contextWindow));
			if (!fits || (kind === "traffic" && traffic > 0 && traffic + sent.length > MAX_INBOX_MESSAGE_CHARS)) {
				held[kind] = true;
				continue;
			}
			const taken = kind === "own" ? this.steerFiled(project, task, entry, message)
				: this.handSteer(project, task, entry, message, { delivered: false, typed: sent, parts: batchParts([message], log), images: 0, pastes: 0, agent: { ...queueItem(message, log.get(message.id)), steering: true }, ...(log.get(message.id)?.origin?.from.kind === "extension" ? { users: true as const } : {}) });
			if (!taken) break;
			if (kind === "traffic") traffic += sent.length;
			handed = true;
		}
		return handed;
	}

	/**
	 * The user's own words from outside the message field, such as a review: delivered as their Enter would be. Into the
	 * running turn, or as the next one when idle, beside an open question and ahead of a queue a Stop holds. Filed before
	 * anything else, so it outlives a crash; `id` and `hold` as in `enqueue`. `later`: their "Send later", which waits like Tab.
	 */
	enqueueUser(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: { hold?: boolean; id?: string; composed?: true; later?: true } = {}): { id: string } {
		this.assertEnabled();
		const { id, hold, later } = options;
		const dir = this.dir(project, task.id);
		if (id && (inboxFileIds(dir).includes(id) || inboxLedgerState(readLedger(dir)).taken.has(id))) return { id };
		const message = userMessage(text, undefined, undefined, options.composed);
		const entry = this.turns.get(task.id);
		if (entry?.window && overContextWindow(message.prompt.length, entry.window.contextWindow)) {
			throw new HarnessWindowRefusalError(messageTokens(message.prompt.length), entry.window.contextWindow, entry.window.name);
		}
		const filed = this.file(project, task, message, { id, hold, later, quiet: true, sent: !hold && !entry });
		if (!hold && entry) this.steerWaiting(project, task);
		this.pushQueued(project, task);
		if (!hold && !entry) void this.sendFiled(project, task, filed).catch((error) => log.warn("A user's message waits in the queue", { taskId: task.id.slice(0, 8), error: String(error) }));
		return { id: filed.id };
	}

	/** Starts the turn a filed message of the user's asks for; one that started meanwhile takes it instead. */
	private async sendFiled(project: StorageProject & { id: string }, task: ConversationTask, filed: InboxMessage): Promise<void> {
		// What cannot be sent now is said on the card by the drain, which keeps it.
		const behind = await this.sendBehindKept(project, task, filed.text, { filed, composed: filed.composed }).catch(() => null);
		if (!behind) await this.drain(project, task, { only: filed.id });
	}

	/** The run takes steers now: started, and not compacting, stopping or ending. */
	private takesSteers(entry: TaskTurn): boolean {
		return !this.gate.isSealed() && !!entry.runId && !!entry.worker && !entry.compact && !entry.backoff && !entry.stoppedBy && !entry.closed;
	}

	/** `takesSteers`, and a restart that is called off after all hands over what came meanwhile. */
	private steersNow(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn): boolean {
		if (this.gate.isSealed()) this.drainAfterRestart(project, task);
		return this.takesSteers(entry);
	}

	private handSteer(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, message: InboxMessage, steer: TurnSteer): boolean {
		const runId = entry.runId;
		if (!runId || !entry.worker || !this.takesSteers(entry)) return false;
		// Marked as someone else's code since the turn began: the turn still holds the project's skills, so `/skill:` waits for the next one.
		if (task.foreignCode && !entry.foreignCode) return false;
		const dir = this.dir(project, task.id);
		const levels = steer.agent || steer.notice ? undefined : levelNote(readLedger(dir), entry.profileTopics);
		// The user's own steer only, in the same record: one pi never takes leaves no words.
		const own = message.from === "user" ? ownMessage(message) : null;
		const words = own && saidWords(own.text, own.pastes, message.composed);
		if (words) steer.said = ownWords([words]);
		const said = words && entry.topics ? { id: newDiscussionId(readLedger(dir), randomUUID, [], "w"), ...words, wrote: message.edited ?? message.at } : undefined;
		appendLedger(dir, { type: "steer", runId, at: new Date().toISOString(), inbox: message.id, ...(message.pieces?.length ? { prompt: message.pieces } : {}), ...(said ? { said } : {}), ...(levels ? { levels: levels.told } : {}) });
		entry.steers.set(message.id, steer);
		// A worker that no longer runs it never takes it: its run-end names it undelivered and it waits again.
		entry.worker.steer(runId, { id: message.id, text: message.text, ...(message.images?.length ? { images: message.images } : {}), ...(steer.agent || steer.notice ? { from: "agent" as const } : {}), ...(steer.spend?.length ? { spend: steer.spend } : {}), ...(levels ? { levelNote: levels.text } : {}) });
		if (entry.reminder && !remindsOnly(steer.parts)) {
			entry.reminder = undefined;
			this.boardWorks(project, task);
		}
		if (!steer.agent || steer.users) this.commands.userSpoke(task.id);
		return true;
	}

	/** The user's message for after the running turn (Tab): it waits in the queue; with no turn running it goes now. */
	queue(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: { images?: unknown; pastes?: unknown; composed?: true } = {}): { id: string } {
		this.assertEnabled();
		const filed = this.file(project, task, userMessage(text, options.images, options.pastes, options.composed), { later: true });
		if (!this.turns.has(task.id)) void this.drain(project, task);
		return { id: filed.id };
	}

	/** The user's own queued message, whole: an agent's message is not theirs to edit. Null once it is gone. */
	queuedMessage(project: StorageProject & { id: string }, task: ConversationTask, id: string): HarnessQueuedMessage | null {
		this.assertEnabled();
		const message = this.ordered(project, task).find((each) => each.id === id);
		return message?.from === "user" ? ownMessage(message) : null;
	}

	/** Takes the user's own queued message out of the queue and returns it. `keep`: it goes back into the composer, so it is handed back until a view releases it. */
	takeQueued(project: StorageProject & { id: string }, task: ConversationTask, id: string, keep = false): HarnessQueuedMessage {
		const message = this.queuedMessage(project, task, id);
		if (!message) throw new HarnessQueueItemGoneError();
		const dir = this.dir(project, task.id);
		if (keep) keepTakenBack(dir, id, message);
		removeInboxMessages(dir, [id]);
		this.pushQueued(project, task);
		return message;
	}

	/**
	 * Takes the user's pending steer back for editing, only while the agent can still never see it: the worker decides that
	 * against pi's own drain. Asking twice for one steer gets one answer, and a recalled one is handed back again, after a
	 * restart too, until a view has saved and released it.
	 */
	recallSteer(project: StorageProject & { id: string }, task: ConversationTask, id: string): Promise<HarnessSteerRecall> {
		this.assertEnabled();
		const key = `${task.id}\u0000${id}`;
		const kept = readTakenBack(this.dir(project, task.id)).get(id);
		if (kept) return Promise.resolve({ status: "recalled", message: kept });
		const running = this.recalls.get(key);
		if (running) return running;
		const recall = this.recallOnce(project, task, id);
		this.recalls.set(key, recall);
		const forget = () => void this.recalls.delete(key);
		recall.then(forget, forget);
		return recall;
	}

	private async recallOnce(project: StorageProject & { id: string }, task: ConversationTask, id: string): Promise<HarnessSteerRecall> {
		const entry = this.turns.get(task.id);
		const steer = entry?.steers.get(id);
		// Not this turn's steer (any more): pi never took it if it waits in the queue again, as a run-end hands back.
		if (!entry?.runId || !steer) return this.recallQueued(project, task, id);
		if (steer.delivered) return { status: "delivered" };
		if (steer.agent || steer.notice) throw new Error("Only your own message is yours to take back");
		// Recalled, and a view already released it.
		if (steer.recalled) return { status: "gone" };
		const dir = this.dir(project, task.id);
		const filed = readInboxMessage(dir, id);
		if (!filed) return { status: "gone" };
		const message = ownMessage(filed);
		// A closed turn ended in the worker already: what pi did not take by then it never takes.
		if (!entry.closed && entry.worker) {
			const outcome = await entry.worker.cancelSteer(entry.runId, id).catch(() => "not-running" as const);
			if (outcome === "taken") return { status: "delivered" };
		}
		if (steer.delivered) return { status: "delivered" };
		// The turn was released meanwhile: a drain may already have sent it, so only a message still waiting comes back.
		if (this.turns.get(task.id) !== entry) return this.recallQueued(project, task, id);
		// Its run-end still names it undelivered, which it is; with its file gone it never waits in the queue again.
		steer.recalled = true;
		keepTakenBack(dir, id, message);
		removeInboxMessages(dir, [id]);
		// A planned restart forgets the recalled steer, and the words would count as said from then on.
		appendLedger(dir, { type: "steers-returned", runId: entry.runId, at: new Date().toISOString(), inbox: [id] });
		this.pushQueued(project, task);
		return { status: "recalled", message };
	}

	/** Messages of `task` taken back that no view has released yet, oldest first: what a view that lost an answer, or a restart, takes back. */
	recalledWaiting(project: StorageProject, task: ConversationTask): { id: string; message: HarnessQueuedMessage }[] {
		this.assertEnabled();
		return [...readTakenBack(this.dir(project, task.id))].map(([id, message]) => ({ id, message }));
	}

	/** A view has message `id` saved in its box now: the host stops handing it back. */
	releaseRecalled(project: StorageProject, task: ConversationTask, id: string): void {
		dropTakenBack(this.dir(project, task.id), id);
	}

	/** No longer this turn's steer: back from the queue if it waits there, else delivered when a turn of pi's took it. */
	private recallQueued(project: StorageProject & { id: string }, task: ConversationTask, id: string): HarnessSteerRecall {
		try {
			return { status: "recalled", message: this.takeQueued(project, task, id, true) };
		} catch (error) {
			if (!(error instanceof HarnessQueueItemGoneError)) throw error;
			const taken = this.claimed.get(task.id)?.has(id) || inboxLedgerState(readLedger(this.dir(project, task.id))).taken.has(id);
			return { status: taken ? "delivered" : "gone" };
		}
	}

	/** The user's edit of their queued message's text, in place: its pastes and images stay. */
	updateQueued(project: StorageProject & { id: string }, task: ConversationTask, id: string, text: string): void {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const waiting = this.ordered(project, task).find((each) => each.id === id);
		const filed = waiting?.from === "user" ? readInboxMessage(dir, id) : null;
		if (!filed) throw new HarnessQueueItemGoneError();
		const own = ownMessage(filed);
		const built = userMessage(text, filed.images, own.pastes);
		// The edited text is theirs, whoever wrote it first.
		rewriteInboxMessage(dir, { ...filed, text: built.prompt, composed: undefined, edited: new Date().toISOString(), ...(built.pieces ? { pieces: built.pieces } : { pieces: undefined }) });
		this.pushQueued(project, task);
	}

	/** The user's order for the queue: the ids they name go first, in that order. */
	reorderQueue(project: StorageProject & { id: string }, task: ConversationTask, ids: readonly string[]): void {
		this.assertEnabled();
		if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) throw new Error("An order is a list of message ids");
		const dir = this.dir(project, task.id);
		const waiting = new Set(this.waiting(project, task).map((message) => message.id));
		writeQueueSettings(dir, { ...readQueueSettings(dir), order: [...new Set(ids)].filter((id) => waiting.has(id)) });
		this.pushQueued(project, task);
	}

	/** Whether the queue goes as one turn or one turn per message. */
	setQueueTogether(project: StorageProject & { id: string }, task: ConversationTask, together: boolean): void {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		writeQueueSettings(dir, { ...readQueueSettings(dir), together: together === true });
		this.pushQueued(project, task);
	}

	/**
	 * Send now: while a turn runs, the user's own queued messages (or just `id`) are steered into it, or as soon as it takes
	 * steers. Idle, the queue goes now, a held one included: the user asked. Returns the ids the running turn took.
	 */
	async flushQueue(project: StorageProject & { id: string }, task: ConversationTask, id?: string): Promise<string[]> {
		this.assertEnabled();
		const entry = this.turns.get(task.id);
		if (!entry) {
			const ledger = readLedger(this.dir(project, task.id));
			if (await this.approvalWaits(ledger, task)) throw new HarnessQueueWaitsError();
			if (this.gate.refusesTurns()) throw new RestartSealedError();
			await this.drain(project, task, id ? { only: id } : {});
			return [];
		}
		const asked = this.ordered(project, task).filter((message) => message.from === "user" && (!id || message.id === id));
		for (const message of asked) if (!message.now) rewriteInboxMessage(this.dir(project, task.id), { ...message, now: true });
		this.steerWaiting(project, task);
		this.pushQueued(project, task);
		return asked.filter((message) => entry.steers.has(message.id)).map((message) => message.id);
	}

	/**
	 * Queues a message dev3 delivers to the agent (`dev3 message`, a hand-off, the task's description)
	 * and hands it to the running turn, or drains the inbox now if none runs here.
	 * `first` puts it ahead of what already waits: a task's description is its first message.
	 * `hold` only files it: a hibernated task answers it when it wakes.
	 * `id` is the sender's own: a delivery repeated after a crash, or by another dev3, files nothing twice.
	 * `afterTurn` keeps it out of a running turn; it replaces what still waits about the same thing.
	 */
	enqueue(
		project: StorageProject & { id: string },
		task: ConversationTask,
		text: string,
		options: { first?: boolean; origin?: HarnessAgentMessagePart; hold?: boolean; id?: string; afterTurn?: { about?: string } } = {},
	): { id: string } {
		this.assertEnabled();
		if (this.shut.has(task.id) || (!options.hold && this.closing.has(task.id))) throw new Error(TASK_CLOSING_ERROR);
		const message = text.trim();
		if (!message) throw new Error("An empty message is not sent");
		if (message.length > MAX_INBOX_MESSAGE_CHARS) throw new Error(`A message is limited to ${MAX_INBOX_MESSAGE_CHARS} characters`);
		// Sweeps the files of answered messages first, so they do not count against the inbox's bound.
		this.waiting(project, task);
		const dir = this.dir(project, task.id);
		if (options.origin?.from.kind === "task" && options.origin.from.role === "coordinator") this.noteLead(project, task, "coordinator");
		const known = options.id !== undefined && (inboxFileIds(dir).includes(options.id) || inboxLedgerState(readLedger(dir)).taken.has(options.id));
		const id = known ? (options.id as string) : enqueueInbox(dir, message, { id: options.id, first: options.first, origin: options.origin, read: this.readSteers(task.id), afterTurn: options.afterTurn }).id;
		const about = options.afterTurn?.about;
		if (about) removeInboxMessages(dir, this.ordered(project, task).filter((other) => other.about === about && other.id !== id).map((other) => other.id));
		const steered = !options.hold && this.steerWaiting(project, task);
		this.pushQueued(project, task);
		if (!options.hold && !steered) void this.drain(project, task);
		return { id };
	}

	/**
	 * The user pressed a button an extension drew in the chat. It goes when their own message would: into the running
	 * turn, or as the next one ahead of a queue a Stop holds, behind an open approval. Filed as traffic with its origin,
	 * never `from: "user"`, so nothing here reads its words as the user's. False: a newer dev3 owns the conversation.
	 */
	buttonMessage(project: StorageProject & { id: string }, task: ConversationTask, text: string, extension: { id: string; name: string }): boolean {
		this.assertEnabled();
		if (this.closing.has(task.id)) throw new Error(TASK_CLOSING_ERROR);
		if (this.runState(project, task).newerVersion) return false;
		this.waiting(project, task);
		const origin: HarnessAgentMessagePart = { kind: "agent-message", from: { kind: "extension", id: extension.id, label: extension.name }, body: text };
		const { id } = enqueueInbox(this.dir(project, task.id), wrapButtonMessage(text, extension.name), { origin, read: this.readSteers(task.id) });
		const steered = this.steerWaiting(project, task);
		this.pushQueued(project, task);
		if (!steered) void this.drain(project, task, { only: id });
		return true;
	}

	/**
	 * Sends every queued message as one turn, when the task takes messages and this dev3 can take its
	 * lock; otherwise its holder will. `respectHold` leaves a queue whose last turn was stopped or never
	 * reached pi; `quiet` does too, and keeps a failure off the card (a retry nobody asked for). `answersOnly` sends
	 * nothing but the user's answers and their messages in discussions, which go even past a Stop. A turn that runs here
	 * takes it all as steers instead.
	 */
	async drain(project: StorageProject & { id: string }, task: ConversationTask, options: { quiet?: boolean; respectHold?: boolean; only?: string; answersOnly?: true } = {}): Promise<void> {
		// Taken before the first await: a turn's end hands its queue on without a moment where nothing works.
		const lease = this.gate.admitTurn(this.workKey(project.id, task.id));
		if (!lease) {
			this.drainAfterRestart(project, task);
			return;
		}
		try {
			await this.drainHeld(project, task, options);
			if (!this.turns.has(task.id)) return;
			if (this.steerWaiting(project, task)) this.pushQueued(project, task);
			await this.steerNotices(project, task);
		} finally {
			lease.release();
		}
	}

	private async drainHeld(project: StorageProject & { id: string }, task: ConversationTask, options: { quiet?: boolean; respectHold?: boolean; only?: string; answersOnly?: true }): Promise<void> {
		const ids = { projectId: project.id, taskId: task.id };
		// Lowered by a refusal past the model's window, so the next batch splits; bounded rounds, as a model may change between them.
		let fits = MAX_MESSAGE_CHARS;
		let overWindow: HarnessWindowRefusalError | null = null;
		let round = 0;
		let noticesRefused = false;
		for (let attempt = 1; attempt <= 3 && round < DRAIN_ROUNDS; round++) {
			if (!isOwnHarnessEnabled() || this.turns.has(task.id)) return;
			// Its holder sends them. Trying anyway would hide them from the tray until its lock refused the turn.
			if (runLockElsewhere(this.dir(project, task.id))) return;
			const ledger = readLedger(this.dir(project, task.id));
			// A run planned to resume after a restart goes first. A parked batch waits for the user's decision: nothing goes
			// before it. An expired one no longer waits: the queue goes out, and its turn tells the agent (review 2577 N5).
			if (latestRun(ledger)?.planned) return;
			const parked = pendingApproval(ledger);
			if (parked && !(await this.approvalExpiry(parked, task))) return;
			this.reconcileQuestions(project, task);
			const chat = this.subagentChat(project, task);
			if (this.subagents.held(chat).length) {
				await this.startHeldSubagents(project, task);
				if (this.turns.has(task.id) || runLockElsewhere(chat.dir)) return;
			}
			this.commands.reconcile(this.commandChat(project, task));
			if (this.subagents.dead(chat).length) {
				await this.subagents.reconcile(chat);
				if (this.turns.has(task.id) || runLockElsewhere(chat.dir)) return;
			}
			const held = lastRunHeld(ledger, this.dir(project, task.id));
			// A held run's own retry sends again what it carried; any other turn does it under its lock.
			if (!held) this.returnLostResults(project, task);
			const answersOnly = held || !!options.answersOnly;
			const sent = noticesRefused || this.wakingNotices(project, task, answersOnly).length === 0 ? "none" : await this.sendNotices(project, task, answersOnly, !!options.quiet);
			if (sent === "stop" || options.answersOnly) return;
			if (sent === "refused") {
				noticesRefused = true;
				continue;
			}
			// Reopening the view, or restarting dev3, after a Stop must not start the queue the user stopped.
			if ((options.quiet || options.respectHold) && held && !this.sentWaits(project, task, ledger)) return;
			if (this.ordered(project, task).some((message) => message.about)) await this.refreshNotices(project, task);
			// A task deleted meanwhile, or a board that cannot be read: nothing to send to.
			const live = await this.deps.liveTask(ids).catch(() => null);
			if (!live?.worktreePath || this.closing.has(task.id) || this.turns.has(task.id)) return;
			// A newer dev3 continued this conversation: every turn would be refused, so nothing is taken.
			if (this.runState(project, live).newerVersion) return;
			const ordered = this.ordered(project, live);
			const waiting = options.only ? ordered.filter((message) => message.id === options.only) : ordered;
			const [head] = waiting;
			if (head && overWindow && head.text.trim().length > fits) {
				this.dropOverWindow(project, live, head, overWindow);
				continue;
			}
			const together = readQueueSettings(this.dir(project, live.id)).together;
			const batch = inboxBatch(waiting, fits, { together, maxTrafficChars: MAX_INBOX_MESSAGE_CHARS });
			if (batch.length === 0) return;
			// The chat already asks who pays: taking the messages for a send it refuses would only blink them out of the tray.
			if (options.quiet && (await this.composer(project, live)).payment) return;
			// The same for one that waits for a subscription: it looks first, and takes them only when one is open.
			if (this.limitWaits.has(task.id)) {
				const waits = await this.subscribe(project, live).then(() => null, (error: unknown) => error);
				if (this.waitsForLimit(project, task, waits)) return;
				this.limitOver(project.id, task.id);
			}
			const inboxIds = batch.map((message) => message.id);
			const claimed = this.claimed.get(live.id) ?? new Set<string>();
			this.claimed.set(live.id, claimed);
			for (const id of inboxIds) claimed.add(id);
			let unpaid = false;
			try {
				const [only] = batch;
				if (batch.length === 1 && only.from === "user") {
					// One message of the user's own goes exactly as a send would: its pastes become chips again.
					const own = ownMessage(only);
					await this.send(project, live, own.text, { inboxIds, images: own.images, pastes: own.pastes, quiet: options.quiet });
				} else {
					const parts = batchParts(batch, readInboxLog(this.dir(project, live.id)));
					const images = batch.flatMap((message) => message.images ?? []);
					await this.send(project, live, inboxPrompt(batch), { inboxIds, parts, quiet: options.quiet, ...(images.length ? { images } : {}) });
				}
				this.pushQueued(project, live);
				return;
			} catch (error) {
				if (error instanceof HarnessWindowRefusalError) {
					fits = error.maxChars;
					overWindow = error;
					continue;
				}
				if (error instanceof HarnessInboxTakenError) {
					attempt++;
					continue;
				}
				if (error instanceof RestartSealedError) {
					this.drainAfterRestart(project, task);
					return;
				}
				unpaid = error instanceof HarnessPaymentQuestionError || this.waitsForLimit(project, task, error);
				if (unpaid || error instanceof HarnessTaskBusyError || error instanceof HarnessApprovalHeldError || options.quiet) return;
				// The messages stay queued; the card says why nothing answers them.
				const reason = String((error as Error)?.message ?? error);
				this.board(ids, (target) => this.deps.turnStatus(target, { kind: "ended", outcome: "error", error: reason }));
				return;
			} finally {
				// Sent, the run's start marks them taken; refused, they wait again.
				for (const id of inboxIds) claimed.delete(id);
				if (claimed.size === 0) this.claimed.delete(live.id);
				if (unpaid) this.pushQueued(project, live);
			}
		}
		if (round >= DRAIN_ROUNDS) log.warn("A harness inbox drain stopped at its round cap; what waits goes out on the next enqueue, turn end or boot", { taskId: task.id.slice(0, 8) });
	}

	/** What dev3 filed for after the turn is brought up to date just before it goes. As it was filed, when that fails. */
	private async refreshNotices(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const notices = this.ordered(project, task).filter((message) => message.about);
		const texts = notices.length ? await this.deps.currentNotices?.({ projectId: project.id, taskId: task.id }, notices).catch(() => null) : null;
		if (!texts) return;
		const waiting = new Set(this.ordered(project, task).map((message) => message.id));
		notices.forEach((message, index) => {
			const text = texts[index];
			if (text && text !== message.text && waiting.has(message.id)) rewriteInboxMessage(this.dir(project, task.id), { ...message, text });
		});
	}

	/** A queued message past the model's window even alone: dropped so the queue behind it moves, and the card says why. */
	private dropOverWindow(project: StorageProject & { id: string }, task: ConversationTask, message: InboxMessage, refusal: HarnessWindowRefusalError): void {
		const ids = { projectId: project.id, taskId: task.id };
		removeInboxMessages(this.dir(project, task.id), [message.id]);
		forgetConversationBoard(task.id);
		this.deps.dropped?.(ids, { id: message.id, reason: "overWindow", bytes: Buffer.byteLength(message.text) });
		const tokens = thousands(messageTokens(message.text.trim().length));
		const error = `A queued message of about ${tokens} tokens was not delivered: ${windowLimit(refusal.model, refusal.contextWindow)}. To take messages this long, pick a model with a larger context.`;
		this.board(ids, (target) => this.deps.turnStatus(target, { kind: "ended", outcome: "error", error }));
		this.pushQueued(project, task);
	}

	/**
	 * The user's edit of their newest message (H8 item 8): the session branches at the message's parent and `text` is
	 * sent there. Only while idle: a running turn refuses it as any send does, and a waiting approval must be decided
	 * first. Files the agent changed stay changed.
	 */
	async edit(project: StorageProject & { id: string }, task: ConversationTask, entryId: string, text: string, images?: unknown, pastes?: unknown): Promise<{ runId: string }> {
		this.assertEnabled();
		const busy = this.turns.get(task.id);
		if (busy) throw new HarnessTaskBusyError(task.id, { pid: process.pid, runId: busy.runId ?? "starting" });
		const dir = this.dir(project, task.id);
		const ledger = readLedger(dir);
		if (pendingApproval(ledger)) throw new Error("Decide the waiting approval before editing");
		const { messages } = await readHarnessTranscript(dir, harnessSessionId(task.id, ledger));
		if (editableMessageId(messages) !== entryId) throw new Error("Only your newest message can be edited");
		const editedAt = messages.find((message) => message.id === entryId)?.at;
		// What can refuse the edit comes before the stops, so a refused one leaves the running work alone. The checks after the await share the stops' tick.
		await this.assertSendable(project, task, text, { images, pastes });
		const started = this.turns.get(task.id);
		if (started) throw new HarnessTaskBusyError(task.id, { pid: process.pid, runId: started.runId ?? "starting" });
		if (runLockElsewhere(dir)) throw new HarnessTaskBusyError(task.id, null);
		if (this.gate.refusesTurns()) throw new RestartSealedError();
		// The subagents the old message started work for a branch that is gone: none may go on beside the new one.
		if (editedAt && this.subagents.stop(task.id, "cancelled", { ids: new Set(subagentsStartedAfter(ledger, editedAt)), quiet: true })) await this.subagents.settled(task.id, new Set(subagentsStartedAfter(ledger, editedAt)));
		if (editedAt && this.commands.stop(task.id, "dev3", { ids: new Set(commandsStartedAfter(ledger, editedAt)), quiet: true })) await this.commands.settled(task.id, new Set(commandsStartedAfter(ledger, editedAt)));
		forgetConversationBoard(task.id);
		return this.send(project, task, text, { edit: { entryId }, images, pastes, editedAt });
	}

	/**
	 * The user's `/compact`: pi summarizes the conversation for the model, with the user's instructions if any. The
	 * messages stay in the transcript, and open questions stay open. Refused while a parked batch waits: the next turn decides it.
	 */
	async compact(project: StorageProject & { id: string }, task: ConversationTask, instructions: string): Promise<{ runId: string }> {
		this.assertEnabled();
		const ledger = readLedger(this.dir(project, task.id));
		if (pendingApproval(ledger)) throw new Error("Decide the waiting approval before compacting");
		const trimmed = instructions.trim();
		return this.send(project, task, `/compact ${trimmed}`.trim(), { compact: trimmed ? { instructions: trimmed } : {} });
	}

	/**
	 * A subagent's transcript by its id (H9 slice 3): from the session its start record names, or, for one an older dev3
	 * ran inside the call, from the parent's stored `subagent` result. Null when the conversation has no such subagent.
	 * `entryId` names one stored result: a stored card always passes it, so an old repeated id reads its own child.
	 */
	async subagentTranscript(project: StorageProject & { id: string }, task: ConversationTask, subagentId: string, entryId?: string): Promise<HarnessSubagentTranscript | null> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const started = entryId === undefined ? records.find((record): record is Extract<LedgerRecord, { type: "subagent-started" }> => record.type === "subagent-started" && record.id === subagentId) : undefined;
		const file = started ? liveSubagentSessionFile(dir, started.sessionId) : await findSubagentSessionFile(dir, harnessSessionId(task.id, records), subagentId, entryId);
		const read = file ? await readHarnessTranscriptFile(file) : null;
		if (!read || !started) return read;
		// Its runs share one session: each shows what is its own.
		const next = records.find((record) => record.type === "subagent-started" && record.sessionId === started.sessionId && (record.run ?? 1) > (started.run ?? 1));
		const [from, until] = [started.run ? started.at : "", next?.at ?? ""].map((at) => (at ? Date.parse(at) : null));
		return { ...read, messages: read.messages.filter(({ at }) => !at || ((from === null || Date.parse(at) >= from) && (until === null || Date.parse(at) < until))) };
	}

	/** Messages of the chat's current session that hold `query`: only the host names the folder and the session. */
	async searchHistory(project: StorageProject & { id: string }, task: ConversationTask, search: Pick<HarnessHistorySearchParams, "view" | "query" | "start" | "limit">): Promise<HarnessHistorySearchResult> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		return searchHistory({ ...search, view: `${task.id}\n${search.view}`, dir, sessionId: harnessSessionId(task.id, readLedger(dir)) });
	}

	cancelHistorySearch(task: ConversationTask, view: string): void {
		cancelHistorySearch(`${task.id}\n${view}`);
	}

	/** One image the user attached to message `entryId`, as a data URL; null when gone. */
	async messageImage(project: StorageProject & { id: string }, task: ConversationTask, entryId: string, index: number): Promise<HarnessPictureRead> {
		this.assertEnabled();
		if (typeof entryId !== "string" || typeof index !== "number") return null;
		const dir = this.dir(project, task.id);
		return readUserMessageImage(dir, harnessSessionId(task.id, readLedger(dir)), entryId, index);
	}

	/** The text the user pasted as chip `index` on message `entryId`; null when gone or no longer matching its record. */
	async pastedText(project: StorageProject & { id: string }, task: ConversationTask, entryId: string, index: number): Promise<string | null> {
		this.assertEnabled();
		if (typeof entryId !== "string" || !Number.isInteger(index) || index < 0) return null;
		const dir = this.dir(project, task.id);
		const ledger = readLedger(dir);
		const message = await readUserMessageText(dir, harnessSessionId(task.id, ledger), entryId);
		return message && pastedTextOf(message, ledger, index, readInboxLog(dir));
	}

	/**
	 * An attachment of a message the session has not stored yet, from this task's own records only: a queued or steered
	 * message by its inbox id, or the running turn's prompt by its run id. Null once it is gone (taken back, its turn
	 * ended and settled, or run by another dev3) and for anything malformed: the view then reads the stored message.
	 */
	pendingAttachment(project: StorageProject & { id: string }, task: ConversationTask, source: HarnessPendingSource, kind: "image" | "pasted", index: number): string | null {
		this.assertEnabled();
		if (!Number.isInteger(index) || index < 0 || (kind !== "image" && kind !== "pasted")) return null;
		const dir = this.dir(project, task.id);
		const messages = this.pendingMessages(dir, task.id, source, kind);
		if (!messages) return null;
		if (kind === "image") {
			const image = messages.flatMap((message) => message.images)[index];
			return image && (HARNESS_PROMPT_IMAGE_TYPES as readonly string[]).includes(image.mimeType) && typeof image.data === "string" ? `data:${image.mimeType};base64,${image.data}` : null;
		}
		return messages.flatMap((message) => message.pastes)[index] ?? null;
	}

	/**
	 * The pending messages `source` names, each with its images and pasted texts, in the order the row counts them. Another
	 * agent's message carries neither, and must not hide those of the user's own in the same turn.
	 */
	private pendingMessages(dir: string, taskId: string, source: HarnessPendingSource, kind: "image" | "pasted"): { images: HarnessPromptImage[]; pastes: string[] }[] | null {
		const ofInbox = (id: string) => {
			const filed = readInboxMessage(dir, id);
			if (!filed) return null;
			if (filed.from !== "user") return { images: [], pastes: [] };
			const pastes = filed.pieces ? (splitComposedPrompt(filed.text, filed.pieces)?.pastes ?? []) : [];
			return { images: filed.images ?? [], pastes };
		};
		if ("inbox" in source && typeof source.inbox === "string") {
			const message = ofInbox(source.inbox);
			return message && [message];
		}
		if (!("run" in source) || typeof source.run !== "string") return null;
		// The turn this host runs holds what it sent: a direct send, an edit or a retry is in no inbox file.
		const entry = this.turns.get(taskId);
		const held = entry?.runId === source.run ? entry : undefined;
		if (held && (kind === "image" || held.pastes)) return [{ images: held.images ?? [], pastes: held.pastes ?? [] }];
		const start = readLedger(dir).find((record): record is Extract<LedgerRecord, { type: "run-start" }> => record.type === "run-start" && record.runId === source.run);
		if (!start?.inbox?.length) return null;
		const batch = start.inbox.map(ofInbox);
		return batch.every((message) => message !== null) ? batch : null;
	}

	/** The conversation's totals for `/usage`, read from its session file; a running turn's reply counts once it ends. */
	/** What the newest turn put in the context; null before the first. */
	async context(project: StorageProject & { id: string }, task: ConversationTask): Promise<HarnessContextManifest | null> {
		this.assertEnabled();
		return readContextManifest(this.dir(project, task.id));
	}

	/** The chat's extensions with a fault, without those that were switched off, removed or changed since. */
	private async shownExtensionFaults(task: ConversationTask, ledger: readonly LedgerRecord[]): Promise<ChatExtensionFault[]> {
		const faults = extensionFaults(ledger);
		if (faults.size === 0) return [];
		const active = await turnAgentExtensions(task, this.activeAgentExtensions).catch(() => NO_AGENT_EXTENSIONS);
		return active.extensions.flatMap((ext) => {
			const known = faults.get(ext.id);
			return known?.sha256 === ext.agentSha256 && !known.hidden ? [known.last] : [];
		});
	}

	private pushExtensionFaults(project: StorageProject & { id: string }, task: ConversationTask, runId: string): void {
		void this.shownExtensionFaults(task, readLedger(this.dir(project, task.id))).then((faults) => this.deps.push({ projectId: project.id, taskId: task.id, runId, kind: "extension-faults", faults }));
	}

	private noteExtensionFault(project: StorageProject & { id: string }, task: ConversationTask, runId: string, fault: ExtensionFault): void {
		// Its own call says it, where it matters.
		if (fault.kind === "bad-result") return;
		const dir = this.dir(project, task.id);
		const known = extensionFaults(readLedger(dir)).get(fault.id);
		// The same tool is left out on every turn: once is enough.
		if (!countsToPause(fault.kind) && known?.sha256 === fault.sha256 && known.last.why === fault.why) return;
		appendLedger(dir, { type: "extension-fault", runId, at: new Date().toISOString(), ...fault });
		this.pushExtensionFaults(project, task, runId);
	}

	/** The user's Dismiss: the notice goes, and a paused extension stays paused. */
	hideExtensionFault(project: StorageProject & { id: string }, task: ConversationTask, id: string): void {
		appendLedger(this.dir(project, task.id), { type: "extension-fault-hidden", id, at: new Date().toISOString() });
		this.pushExtensionFaults(project, task, this.turns.get(task.id)?.runId ?? "");
	}

	/** The user's Try again: the extension starts clean in this chat, from the next turn on. */
	clearExtensionFaults(project: StorageProject & { id: string }, task: ConversationTask, id: string): void {
		appendLedger(this.dir(project, task.id), { type: "extension-cleared", id, at: new Date().toISOString() });
		this.pushExtensionFaults(project, task, this.turns.get(task.id)?.runId ?? "");
	}

	contextChoices(project: StorageProject & { id: string }, task: ConversationTask): HarnessContextChoicesState {
		this.assertEnabled();
		return readContextChoices(this.dir(project, task.id));
	}

	/** One click in the Context tab: it waits for the next message; the running turn keeps what it went out with. */
	async changeContext(project: StorageProject & { id: string }, task: ConversationTask, change: HarnessContextChange): Promise<HarnessContextChoicesState> {
		this.assertEnabled();
		return this.tellChoices(project, task, await saveContextChange(this.dir(project, task.id), change));
	}

	/** An MCP server for this chat alone, from its next message on, under the approval the user just gave. */
	async loadServer(project: StorageProject & { id: string }, task: ConversationTask, server: { name: string; approval: string }): Promise<HarnessContextChoicesState> {
		this.assertEnabled();
		return this.tellChoices(project, task, await saveServerLoad(this.dir(project, task.id), server.name, server.approval));
	}

	private tellChoices(project: { id: string }, task: ConversationTask, choices: HarnessContextChoicesState): HarnessContextChoicesState {
		this.deps.push({ projectId: project.id, taskId: task.id, runId: "", kind: "context-choices", choices });
		return choices;
	}

	private async markSent(project: StorageProject & { id: string }, task: ConversationTask, sent: HarnessContextChoices): Promise<void> {
		try {
			this.tellChoices(project, task, await markChoicesApplied(this.dir(project, task.id), sent));
		} catch (error) {
			log.warn("Could not store a chat's context choices", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}

	/** One write at a time: a skills update builds on the list written before it. */
	private storeContext(project: StorageProject & { id: string }, task: ConversationTask, next: (dir: string) => Promise<HarnessContextManifest | null>): Promise<HarnessContextManifest | null> {
		const dir = this.dir(project, task.id);
		const write = (this.contextWrites.get(task.id) ?? Promise.resolve(null)).then(async () => {
			const manifest = await next(dir);
			if (manifest) await writeContextManifest(dir, manifest);
			return manifest;
		}).catch((error) => {
			log.warn("Could not store a turn's context list", { taskId: task.id.slice(0, 8), error: String(error) });
			return null;
		});
		this.contextWrites.set(task.id, write);
		void write.then(() => {
			if (this.contextWrites.get(task.id) === write) this.contextWrites.delete(task.id);
		});
		return write;
	}

	async usage(project: StorageProject & { id: string }, task: ConversationTask): Promise<HarnessUsage> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const read = await readHarnessUsage(dir, harnessSessionId(task.id, readLedger(dir)));
		const subscription = this.subscription(task);
		// An unpriced subagent's spend is kept with no cost: that is unknown, not free.
		const spent = Object.entries(read.costByProvider).filter(([provider, cost]) => provider !== API_KEY_SPEND_PROVIDER || cost > 0);
		const priced = spent.filter(([provider]) => !subscription(provider));
		const onSubscription = priced.length < spent.length || read.subagentOnSubscription;
		const costUsd = priced.length > 0 || read.apiCost > 0 ? priced.reduce((sum, [, cost]) => sum + cost, read.apiCost) : null;
		return { tokens: read.tokens, contextTokens: read.contextTokens, model: read.model, costUsd, subscription: onSubscription, replies: read.replies, freedTokens: read.freedTokens, contextFreed: read.contextFreed, ...(read.limits ? { limits: read.limits } : {}) };
	}

	/** True for a provider whose replies the task's account pays for by subscription: a list price is not the bill there. */
	private subscription(task: ConversationTask): (provider: string) => boolean {
		const signIns = task.accountId ? (this.deps.signIns?.(task.accountId) ?? []) : [];
		return (provider) => provider === SUBSCRIPTION_SPEND_PROVIDER || signIns.some((signIn) => signIn.provider === provider && isSubscriptionSignIn(provider, signIn.type));
	}

	private subagentChat(project: StorageProject & { id: string }, task: ConversationTask): SubagentChat {
		return {
			projectId: project.id,
			key: task.id,
			dir: this.dir(project, task.id),
			extensionFault: (fault) => this.noteExtensionFault(project, task, this.turns.get(task.id)?.runId ?? "", fault),
			lease: () => this.gate.admitTurn(this.workKey(project.id, task.id)),
			pause: (lease, commit, resume) => this.gate.pauseBatch(lease, commit, () => resume(this.gate.hold(this.workKey(project.id, task.id)))),
			restarting: () => this.gate.refusesTurns(),
			afterRestart: (run) => this.gate.whenReopened(`${this.workKey(project.id, task.id)}:subagents`, run),
			changed: () => {
				this.pushSubagents(project, task);
				this.onSignInWaits(project, task);
			},
			confirm: (approval) => this.onSubagentConfirm(project, task, approval),
			waits: (again) => this.onSubagentWaits(project, task, again),
			ended: () => this.workEnded(project, task),
			subscription: this.subscription(task),
			...(this.deps.imageGen && task.worktreePath ? { imageGen: this.deps.imageGen({ projectId: project.id, taskId: task.id }), worktreePath: task.worktreePath } : {}),
			...(this.deps.terminal ? { terminal: this.deps.terminal({ projectId: project.id, taskId: task.id }) } : {}),
			commands: this.subagentCommands(project, task),
			...(this.deps.awsSessionEnded ? { awsSessionEnded: (run) => this.deps.awsSessionEnded?.({ projectId: project.id, taskId: task.id }, { ...run, subagent: true }) } : {}),
			awsJustSignedIn: (accountId) => this.deps.awsJustSignedIn?.(accountId) ?? false,
			forgetAwsSignIn: (runId) => this.deps.forgetSubagentAwsSignIn?.({ projectId: project.id, taskId: task.id }, runId),
		};
	}

	/** Work beside the turns ended, or the card waits for it no longer: the agent hears of it, an idle one of several at once. */
	private workEnded(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const more = !this.turns.has(task.id) && this.commands.finite(task.id) + this.subagents.count(task.id) > 0;
		return this.ends.ended(task.id, more, async () => {
			await this.deliverNotices(project, task);
			this.settleCard(project, task);
		});
	}

	subagentAwsSignInAccount(project: StorageProject & { id: string }, task: ConversationTask, runId: string): { accountId: string; endedAt?: number } | null {
		return this.subagents.awsSignInAccount(this.subagentChat(project, task), runId);
	}

	resumeSubagentAwsSignIn(task: ConversationTask, runId: string, accountId: string): boolean {
		return !!task.worktreePath && this.subagents.resumeAwsSignIn(task.id, runId, accountId, task.worktreePath, task.foreignCode);
	}

	/** Whether the task goes on with no turn of its own: what runs beside it wakes the agent. */
	private worksBeside(project: StorageProject, taskId: string): boolean {
		const dir = this.dir(project, taskId);
		return this.subagents.count(taskId) > 0 || workBeside(readLedger(dir), dir) !== null;
	}

	/** Work beside the turns is over, and nothing took it further: the card must not go on saying the task works. */
	private settleCard(project: StorageProject & { id: string }, task: ConversationTask): void {
		if (this.turns.has(task.id) || this.worksBeside(project, task.id)) return;
		this.board({ projectId: project.id, taskId: task.id }, (ids) => this.deps.reconcile(ids));
	}

	/** Results that came as the turn ended start the next one at once: the card stays where it is. */
	private resultsWait(project: StorageProject & { id: string }, task: ConversationTask): boolean {
		try {
			return this.wakingNotices(project, task, false).length > 0;
		} catch {
			return false;
		}
	}

	/** Tells the card what its task waits for while no turn runs, or what still runs that it waits for no longer. */
	private showWorkBeside(project: StorageProject & { id: string }, task: ConversationTask, records: readonly LedgerRecord[]): void {
		this.deps.workBeside?.({ projectId: project.id, taskId: task.id }, this.turns.has(task.id) ? null : workBeside(records, this.dir(project, task.id)) ?? releasedWork(records));
	}

	/** The running turn's `subagent` call: the child is a run of its own from here, with this turn's extensions, on the account of its role. */
	private async onSubagent(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, request: HarnessTurnRequest, call: HarnessSubagentCall, accountId: string): Promise<HarnessSubagentReply> {
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry || this.closing.has(task.id)) return { ok: false, error: "not started: the turn is ending" };
		const routes = this.subagentRoutes(project, task, entry.extensions.set);
		if (!routes) return { ok: false, error: "not started: dev3 has no accounts to run it on" };
		const chat = this.subagentChat(project, task);
		if (call.params.to !== undefined) return this.onSubagentMessage(chat, task, entry, request, call, call.params, routes);
		const { role: name, model, effort, images, restartOf } = call.params;
		const what = namedSubagent(name, { list: readSubagentKinds, projectId: project.id, before: restartOf ? this.subagents.startedKind(chat, restartOf) : null });
		if (!what.ok) return what;
		const { role, kind } = what;
		if (kind && images?.length && role !== "vision") return { ok: false, error: `not started: "${kind.name}" takes no chat images` };
		const named = await routes.named({ role, ...(kind ? { own: kind } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(call.session ? { session: { ...call.session, accountId } } : {}) });
		if (!named.ok) return named;
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry || this.closing.has(task.id)) return { ok: false, error: "not started: the turn is ending" };
		return this.subagents.answered(chat, this.subagents.launch(chat, request, { ...call, accountId, params: { ...call.params, role } }, routes, named.asked, kind));
	}

	/** The turn's word to a subagent it has: into the run it is in, or as one more run of one that ended. */
	private async onSubagentMessage(chat: SubagentChat, task: ConversationTask, entry: TaskTurn, request: HarnessTurnRequest, call: HarnessSubagentCall, message: SubagentMessage, routes: SubagentRoutes): Promise<HarnessSubagentReply> {
		if (message.stop) return this.subagents.stopFor(chat, message);
		const refused = ({ error }: { error: string }) => ({ ok: false as const, error: `not sent: ${error}` });
		const told = this.subagents.tell(chat, call.toolCallId, message);
		if (told) return told;
		const before = this.subagents.finished(chat, message.to);
		if ("error" in before) return refused(before);
		const works = await routes.check(before.route, before.record.role);
		if (!works.ok) return refused({ error: `${message.to} cannot go on: ${works.error}. Start a new subagent, or tell the user` });
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry || this.closing.has(task.id)) return refused({ error: "the turn is ending" });
		// Another message of the same step may have set it to work meanwhile, and it may even have ended again.
		const now = this.subagents.tell(chat, call.toolCallId, message);
		if (now) return now;
		const finished = this.subagents.finished(chat, message.to);
		return "error" in finished ? refused(finished) : this.subagents.answered(chat, this.subagents.goOn(chat, request, call, message, finished, routes));
	}

	private subagentRoutes(project: StorageProject & { id: string }, task: ConversationTask, extensionSet: string): SubagentRoutes | null {
		const routes = this.deps.subagentRoutes?.chat({ projectId: project.id, taskId: task.id }, extensionSet, (asks) => this.onSetupAsked(project, task, asks));
		return routes ? { ...routes, contextLimits: (id) => this.deps.contextLimits?.(id) ?? undefined } : null;
	}

	/** Subagents wait until the user says who runs them, whether or not a turn runs. */
	private onSetupAsked(project: StorageProject & { id: string }, task: ConversationTask, asks: SetupAsk[]): void {
		const before = this.roleSetups.get(task.id) ?? [];
		if (asks.length) this.roleSetups.set(task.id, asks);
		else this.roleSetups.delete(task.id);
		const ids = { projectId: project.id, taskId: task.id };
		const isIn = (list: SetupAsk[]) => (ask: SetupAsk) => list.some((each) => each.reason === ask.reason);
		const closed = before.filter((ask) => !isIn(asks)(ask)).map((ask) => ask.reason);
		if (closed.length) this.board(ids, (target) => this.deps.turnStatus(target, { kind: "setup-closed", reasons: closed }));
		for (const { reason } of asks.filter((ask) => !isIn(before)(ask))) this.board(ids, (target) => this.deps.turnStatus(target, { kind: "setup", reason }));
		if (before.length && !asks.length) this.boardWorks(project, task);
	}

	/** Calls the user to a subagent whose AWS session ended, once. Its parent is not woken: there is nothing for it to do. */
	private onSignInWaits(project: StorageProject & { id: string }, task: ConversationTask): void {
		const waits = this.subagents.signingIn(task.id).size > 0;
		if (waits === this.signInWaits.has(task.id)) return;
		const ids = { projectId: project.id, taskId: task.id };
		if (waits) {
			this.signInWaits.add(task.id);
			this.board(ids, (target) => this.deps.turnStatus(target, { kind: "setup", reason: SUBAGENT_AWS_REASON }));
			return;
		}
		this.signInWaits.delete(task.id);
		this.board(ids, (target) => this.deps.turnStatus(target, { kind: "setup-closed", reasons: [SUBAGENT_AWS_REASON] }));
		this.boardWorks(project, task);
	}

	/** The agent hears of a subagent that waits for the user; after a while the user is called again too. */
	private onSubagentWaits(project: StorageProject & { id: string }, task: ConversationTask, again: boolean): void {
		if (again) for (const { reason } of this.roleSetups.get(task.id) ?? []) this.board({ projectId: project.id, taskId: task.id }, (target) => this.deps.turnStatus(target, { kind: "setup", reason }));
		void this.deliverNotices(project, task);
	}

	/**
	 * The user's Restart of a subagent that failed: its parent hears it once, looks at what was done already, and starts
	 * another only for what is left. A second click, or a click on a result that is gone, does nothing.
	 */
	async restartSubagent(project: StorageProject & { id: string }, task: ConversationTask, subagentId: string): Promise<{ restarted: boolean }> {
		this.assertEnabled();
		if (!this.subagents.restart(this.subagentChat(project, task), subagentId)) return { restarted: false };
		this.userSpoke(project, task);
		await this.deliverNotices(project, task);
		return { restarted: true };
	}

	/** Goes on with the subagents of a dev3 that is gone: those at work then, and those a restart held back before they began. Only for a task that takes messages now. */
	private async startHeldSubagents(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const ids = { projectId: project.id, taskId: task.id };
		const chat = this.subagentChat(project, task);
		if (!this.subagents.held(chat).length) return;
		const live = await this.deps.liveTask(ids).catch(() => null);
		if (!live?.worktreePath) return;
		const cwd = live.worktreePath;
		const [context, extensions] = await Promise.all([this.deps.turnContext?.(ids), turnAgentExtensions(live, this.activeAgentExtensions).then((all) => withoutPaused(all, extensionFaults(readLedger(chat.dir))))]);
		if (this.closing.has(task.id) || this.turns.has(task.id)) return;
		const routes = this.subagentRoutes(project, task, extensions.set);
		const acquired = acquireRunLock(chat.dir, randomUUID());
		if (!acquired.ok) return;
		try {
			this.subagents.adopt(chat, (held) => held.request.foreignCode !== !!live.foreignCode ? { error: "the task's code ownership changed" } : !routes ? { error: "dev3 has no accounts to run it on" } : {
				routes,
				request: {
					cwd, taskEnv: { DEV3_TASK_ID: task.id, ...context?.taskEnv, DEV3_SUBAGENT: "1", ...(held.request.subagent?.fork ? { DEV3_FORK: "1" } : {}) }, claudeDir: context?.claudeDir,
					trustedExtensions: trustedRefs(extensions),
				},
				approvals: this.approvalsOn(live),
			});
		} finally {
			acquired.lock.release();
		}
		if (this.subagents.count(task.id) > 0) this.boardWorks(project, task);
	}

	/**
	 * The user's Stop of subagent `subagentId`, or of every one. With no turn running, stopping them all also means
	 * "leave it": their results wait for the user's next message instead of waking the agent.
	 */
	stopSubagents(task: ConversationTask, subagentId?: string): { stopped: number } {
		this.assertEnabled();
		if (subagentId !== undefined) return { stopped: this.subagents.stop(task.id, "user-aborted", { id: subagentId }) };
		const running = this.turns.has(task.id);
		return { stopped: this.subagents.stop(task.id, running ? "user-aborted" : "cancelled", { quiet: !running }) };
	}

	private subagentsView(taskId: string, dir: string, records: readonly LedgerRecord[]): HarnessSubagents {
		const handed = this.handedParts(taskId);
		const { children, notices } = subagentState(records);
		const waiting = notices.flatMap(({ child, restart }) => (restart ? [] : (subagentPart(dir, child) ?? [])));
		return { active: this.subagents.active(taskId, dir), results: [...handed.flatMap((part) => (part.kind === "subagent" ? [part] : [])), ...waiting],
			restarted: children.flatMap((child) => (child.restart ? [child.id] : [])) };
	}

	private pushSubagents(project: StorageProject & { id: string }, task: ConversationTask, records = readLedger(this.dir(project, task.id))): void {
		const dir = this.dir(project, task.id);
		if (!records.some((record) => record.type === "subagent-started")) return;
		this.showWorkBeside(project, task, records);
		this.deps.push({ projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "", kind: "subagents", subagents: this.subagentsView(task.id, dir, records) });
	}

	private commandChat(project: StorageProject & { id: string }, task: ConversationTask): CommandChat {
		return {
			projectId: project.id,
			owner: commandOwner(project.id, task.id),
			accountId: this.turns.get(task.id)?.selectedAccountId ?? task.accountId ?? undefined,
			key: task.id,
			dir: this.dir(project, task.id),
			lease: () => this.gate.holdCommand(this.workKey(project.id, task.id)),
			changed: () => this.pushCommands(project, task),
			ended: () => this.workEnded(project, task),
			released: () => void this.workEnded(project, task),
			remind: () => void this.remindOfCommands(project, task),
			userWaits: () => userWaits(this.turns.get(task.id)),
		};
	}

	/** The newest reminder goes to the agent, in place of one it has not read yet. */
	private async remindOfCommands(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const entry = this.turns.get(task.id);
		for (const [id, steer] of entry?.steers ?? []) {
			if (!entry?.worker || !entry.runId || entry.closed || steer.delivered || steer.recalled || !remindsOnly(steer.parts)) continue;
			// Being read right now: this one would only repeat it.
			if ((await entry.worker.cancelSteer(entry.runId, id).catch(() => "taken" as const)) !== "cancelled") return this.commands.skipReminder(task.id);
			steer.recalled = true;
			removeInboxMessages(this.dir(project, task.id), [id]);
		}
		await this.deliverNotices(project, task);
	}

	/** A subagent's commands, on a ledger of its own: they are its business, and end with its run. */
	private subagentCommands(project: StorageProject & { id: string }, task: ConversationTask): SubagentCommands {
		const seen = new Set<string>();
		return {
			call: async ({ id, sessionId, direct }, call) => {
				const chat: CommandChat = { projectId: project.id, owner: commandOwner(project.id, task.id), key: id, dir: join(this.dir(project, task.id), SUBAGENT_DIR, `${sessionId}-commands`), lease: () => this.gate.holdCommand(this.workKey(project.id, task.id)), changed: () => {}, ended: async () => {}, subagent: true };
				// An earlier run of it may have died with its dev3.
				if (!seen.has(id)) this.commands.reconcile(chat);
				seen.add(id);
				if (call.action === "look") return this.commands.look(chat, call);
				if (call.action === "next") return this.commands.next(chat);
				if (call.action === "run" && !this.closing.has(task.id)) return this.commands.run(chat, id, call, !direct(call.toolCallId));
				return this.endCall(id, call);
			},
			end: (id) => this.commands.endAll(id),
		};
	}

	/** What is left of a turn's command calls once it runs nothing more. */
	private async endCall(key: string, call: HarnessCommandCall): Promise<HarnessCommandReply> {
		if (call.action === "abort") this.commands.abort(call.id);
		else if (call.action === "end") await this.commands.endForeground(key);
		else return { ok: false, error: "not started: the turn is ending" };
		return { ok: true, text: "" };
	}

	/**
	 * The running turn's command. One of a codemode script stays the script's: it would lose track of a handle, and a
	 * result that is none would pass for one.
	 */
	private async onCommand(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, call: HarnessCommandCall, accountId: string): Promise<HarnessCommandReply> {
		const chat = this.commandChat(project, task);
		if (call.action === "look") return this.commands.look(chat, call);
		const ending = entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry || this.closing.has(task.id);
		if (ending || call.action !== "run") return this.endCall(task.id, call);
		const fromScript = !entry.running.has(call.toolCallId);
		if (call.background && fromScript) return { ok: false, error: "not started: call bash with background: true directly, not from a script" };
		// The worker knows the mode of the approved batch. The host also checks the live switch at launch.
		const replay = call.restartable && call.neverAsk && !entry.foreignCode && Atomics.load(entry.approvals, 0) === 0 &&
			!call.toolCallId.endsWith(":approved") && call.cwd === task.worktreePath;
		return this.commands.run(chat, runId, call, fromScript, replay ? accountId : undefined);
	}

	/** The user's Stop of background command `commandId`, or of every one. With no turn running nobody is woken for it. */
	stopCommands(task: ConversationTask, commandId?: string): { stopped: number } {
		this.assertEnabled();
		return { stopped: this.commands.stop(task.id, "user", { ...(commandId !== undefined ? { id: commandId } : {}), quiet: !this.turns.has(task.id) }) };
	}

	commandOutput(task: ConversationTask, commandId: string): Promise<HarnessCommandOutput> {
		this.assertEnabled();
		return this.commands.output(task.id, commandId);
	}

	/** dev3 Agent was turned off: nothing of it goes on. */
	stopAllCommands(): void {
		this.commands.stopAll();
	}

	private commandsView(taskId: string, dir: string, records: readonly LedgerRecord[]): HarnessCommands {
		const active = this.commands.active(taskId, dir, records);
		const failed = failedBeside(records, active);
		return {
			active,
			...(failed.length ? { failed } : {}),
			results: [...this.handedParts(taskId).flatMap((part) => (part.kind === "command" ? [part] : [])), ...commandState(records).notices.map((command) => commandPart(dir, command))],
		};
	}

	/** Handed to the running turn, which takes it in at its next step: until then the agent has not read it. */
	private handedParts(taskId: string): HarnessUserPart[] {
		return [...(this.turns.get(taskId)?.steers.values() ?? [])].flatMap((steer) => (steer.notice && !steer.delivered ? (steer.parts ?? []) : []));
	}

	private pushCommands(project: StorageProject & { id: string }, task: ConversationTask, records = readLedger(this.dir(project, task.id))): void {
		if (!records.some((record) => record.type === "command-started")) return;
		this.showWorkBeside(project, task, records);
		this.deps.push({ projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "", kind: "commands", commands: this.commandsView(task.id, this.dir(project, task.id), records) });
	}

	/** Its subagents and its commands: a turn's start, its end and each result it takes change what both lists show. */
	private pushBeside(project: StorageProject & { id: string }, task: ConversationTask): void {
		const records = readLedger(this.dir(project, task.id));
		this.pushSubagents(project, task, records);
		this.pushCommands(project, task, records);
	}

	/** Sends again what a failed turn took and pi never stored. */
	private returnLostResults(project: StorageProject, task: ConversationTask): boolean {
		const dir = this.dir(project, task.id);
		const session = this.sessionFile(project, task.id);
		const subagents = this.subagents.returnLost(dir, session);
		return this.commands.returnLost(dir, session) || subagents;
	}

	private readable(project: StorageProject, task: ConversationTask, approval: HarnessApproval | null): HarnessApproval | null {
		return approval && (this.deps.readApproval?.(project, task, approval) ?? approval);
	}

	/** What waits for the user's Run or Don't run now: the turn's own question, a subagent's, else the parked batch. */
	private pushApproval(project: StorageProject & { id: string }, task: ConversationTask): void {
		const send = (approval: HarnessApproval | null) => this.deps.push({ projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "", kind: "approval", approval: this.readable(project, task, approval) });
		const live = () => this.askingNow(task.id)?.approval ?? null;
		this.showOneQuestion(task.id);
		const now = live();
		if (now || this.turns.has(task.id)) return send(now);
		void this.approvalView(project, task, readLedger(this.dir(project, task.id))).then((parked) => {
			// A turn, or a newer question, took over while the parked batch was read: its own push stands.
			if (!this.turns.has(task.id) && !live()) send(parked);
		}, () => {});
	}

	/** The live confirms of the chat the user has not answered, its own and its subagents': each account's worker may have one. */
	private asking(taskId: string): LiveQuestion[] {
		const { live, runId, worker } = this.turns.get(taskId) ?? {};
		const own = live && !live.answered && runId && worker ? [{ live, show: (shown: boolean) => worker.showConfirm(runId, live.confirmId, shown) }] : [];
		return [...own, ...this.subagents.asking(taskId)];
	}

	/** The one the user sees: the first asked. */
	private askingNow(taskId: string): LiveQuestion["live"] | null {
		return this.asking(taskId).map(({ live }) => live).reduce<LiveQuestion["live"] | null>((first, live) => (first && first.approval.parkedAt <= live.approval.parkedAt ? first : live), null);
	}

	/** One nobody sees must not run out of time: its clock stands still, and starts anew once its card shows. */
	private showOneQuestion(taskId: string): void {
		const now = this.askingNow(taskId);
		for (const { live, show } of this.asking(taskId)) {
			const shown = live === now;
			if (live.shown === shown) continue;
			live.shown = shown;
			if (shown) live.approval.live = { until: new Date((this.deps.now?.() ?? Date.now()) + this.liveConfirmMs).toISOString() };
			show(shown);
		}
	}

	/** A subagent asks the user, or its question closed. It may ask with no turn of its parent running. */
	private onSubagentConfirm(project: StorageProject & { id: string }, task: ConversationTask, approval: HarnessApproval | null): void {
		const ids = { projectId: project.id, taskId: task.id };
		this.pushApproval(project, task);
		if (approval) {
			this.board(ids, (target) => this.deps.turnStatus(target, { kind: "confirm", approval: subagentQuestion(approval) }));
		} else this.boardWorks(project, task);
	}

	/** What a subagent asks the user now, whatever its parent's turn does: the card stays on the user for it. */
	private subagentAsks(taskId: string): string | undefined {
		const [first] = this.subagents.asking(taskId);
		return first && subagentQuestion(first.live.approval);
	}

	/** Back to work once a question closed, unless something else still waits for the user's decision. */
	private boardWorks(project: StorageProject & { id: string }, task: ConversationTask): void {
		const dir = this.dir(project, task.id);
		const entry = this.turns.get(task.id);
		if (entry?.live || this.subagents.asking(task.id).length || this.roleSetups.has(task.id) || this.signInWaits.has(task.id) || (!entry && pendingApproval(readLedger(dir)))) return;
		const open = this.openQuestions(dir);
		this.board({ projectId: project.id, taskId: task.id }, (target) => this.deps.turnStatus(target, { kind: "started", ...(open.length ? { open } : {}) }));
	}

	private subagentNotice(taskId: string, dir: string, { notice, quiet, child, restart }: SubagentNotice): AgentNotice | null {
		if (restart) {
			const part = { kind: "subagent-restart" as const, subagentId: child.id, handle: child.handle, label: visibleSummary(child.label), role: child.role, ...(child.own ? { own: child.own } : {}) };
			return { notice, kind: "subagent-restart", part, text: () => restartNotice(child.handle, child.end.details) };
		}
		const part = subagentPart(dir, child);
		if (!part) return null;
		const spend = subagentSpend(child.end.details);
		return { notice, kind: "subagent", quiet, part, ...(spend ? { spend: [spend] } : {}), text: () => {
			const { children } = subagentState(readLedger(dir));
			return subagentNotice(child.handle, child.end.details, readSubagentAnswer(dir, child), children.filter((each) => !each.end).map((each) => ({ ...each, choosing: this.subagents.choosing(taskId).has(each.id), signingIn: this.subagents.signingIn(taskId).has(each.id) })));
		} };
	}

	private questionChat(project: StorageProject & { id: string }, task: ConversationTask): QuestionChat {
		return {
			key: task.id,
			dir: this.dir(project, task.id),
			expired: () => {
				this.pushQuestions(project, task);
				this.deliverNotices(project, task);
			},
			changed: () => this.pushQuestions(project, task),
		};
	}

	private sessionFile(project: StorageProject, taskId: string): string | null {
		const dir = this.dir(project, taskId);
		return findHarnessSessionFile(dir, harnessSessionId(taskId, readLedger(dir)));
	}

	/** Only with no turn running in any dev3: a running one owns its questions' deadlines and what it was told. */
	private reconcileQuestions(project: StorageProject & { id: string }, task: ConversationTask): void {
		if (this.turns.has(task.id) || runLockLive(this.dir(project, task.id))) return;
		try {
			this.desk.reconcile(this.questionChat(project, task), this.sessionFile(project, task.id));
		} catch (error) {
			log.warn("Could not put a conversation's questions right", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}

	private questionsView(projectId: string, taskId: string, dir: string, records: readonly LedgerRecord[]): HarnessQuestions {
		const heard = this.heard(taskId, records);
		const state = questionState(heard);
		// A deadline a crash left behind holds no turn: the card must not say the agent is waiting.
		const running = this.turns.has(taskId) || runLockLive(dir);
		const aboutTask = ({ id, topicId }: { id: string; topicId?: string }) => {
			const from = sourceOfQuestion(records, id);
			const seq = from?.seq ?? (topicId ? threadOf(records, topicId)?.taskSeq : undefined);
			return seq ? { about: { projectId: from?.projectId ?? projectId, seq } } : {};
		};
		return {
			open: questionOrder(state.open).map(({ deadline, ...question }) => ({ ...question, ...aboutTask(question), ...(deadline && running ? { waitUntil: deadline } : {}) })),
			settled: this.settledView(taskId, heard, state.settled.slice(-MAX_SETTLED_QUESTIONS)),
		};
	}

	private settledView(taskId: string, records: readonly LedgerRecord[], settled: readonly HarnessSettledQuestion[]): HarnessSettledQuestion[] {
		const sources = settled.some((each) => each.fromChat) ? sourceTopics(records) : undefined;
		// Handed to the running turn, which takes it in at its next step: until then the agent has not read it.
		const unread = new Set([...(this.turns.get(taskId)?.steers.values() ?? [])].flatMap((steer) => (steer.notice && !steer.delivered ? (steer.parts ?? []).flatMap((part) => (part.kind === "question" && part.event === "answered" ? [part.id] : [])) : [])));
		return settled.map((each) => ({ ...each, ...(each.answer !== undefined ? { answer: clip(each.answer, MAX_PUSHED_PROMPT_CHARS) } : {}), ...(unread.has(each.id) ? { undelivered: true as const } : {}), ...(sources?.has(each.id) ? { sourceTopicId: sources.get(each.id) } : {}) }));
	}

	private pushQuestions(project: StorageProject & { id: string }, task: ConversationTask): void {
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		this.deps.push({ projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "", kind: "questions", questions: this.questionsView(project.id, task.id, dir, records) });
		if (records.some((record) => record.type === "question-asked" && record.coordinator)) this.showWorkBeside(project, task, records);
		// Asked, decided or dismissed, a topic's question moves whose turn it is.
		if (records.some((record) => record.type === "question-asked" && record.topicId)) this.pushDiscussions(project, task);
	}

	/** At a turn's start and end, which change how questions read: a conversation that has none says nothing. */
	private pushAnyQuestions(project: StorageProject & { id: string }, task: ConversationTask): void {
		if (readLedger(this.dir(project, task.id)).some((record) => record.type.startsWith("question-") || (record.type === "run-end" && record.question))) this.pushQuestions(project, task);
	}

	/** Those that wait for the user in this chat. */
	private openQuestions(dir: string): string[] {
		return forUser(questionState(readLedger(dir))).map((each) => each.question);
	}

	/** The running turn's `ask_user` and `withdraw_question` calls. */
	private async onAskUser(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, call: HarnessAskCall): Promise<HarnessAskReply> {
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was asked" };
		const chat = this.questionChat(project, task);
		const ids = { projectId: project.id, taskId: task.id };
		if (call.action === "withdraw") {
			const { reply, closed } = this.desk.withdraw(chat, call.questionId, call.reason);
			if (closed !== undefined) {
				this.countQuestion(project, task, call.questionId);
				this.questionClosed(project, task, call.questionId, closed);
			}
			return reply;
		}
		const loaded = call.pictures?.length ? await loadPictures(task.worktreePath, call.pictures) : { pictures: [] };
		if ("error" in loaded) return { ok: false, error: loaded.error };
		const route: Parameters<QuestionDesk["ask"]>[5] = {};
		const about = call.taskQuestionId ? await this.taskQuestion(project, task, call.taskQuestionId) : null;
		if (about && "error" in about) return { ok: false, error: `Not asked: ${about.error}` };
		if (about) route.from = about.from;
		const held = entry.coordinator || entry.topics ? null : await this.holderOf(project, task, call);
		if (held) route.coordinator = held.coordinator;
		// That took time: the turn may have ended meanwhile.
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was asked" };
		let topic: Parameters<QuestionDesk["ask"]>[4];
		if (entry.topics) {
			const heard = this.heard(task.id, readLedger(chat.dir));
			const wanted = call.topicId === NEW_TOPIC ? undefined : call.topicId;
			const chosen = wanted ? namedTopic(heard, wanted) : undefined;
			if (wanted && !chosen) return { ok: false, error: `Not asked: there is no topic "${wanted.slice(0, 40)}". ${TOPIC_INSTEAD}` };
			const clash = chosen && otherTask(chosen, call.task);
			if (clash) return { ok: false, error: `Not asked: ${clash}. ${TOPIC_INSTEAD}` };
			// A question passed on about another task or board neither joins nor is refused: it opens its own topic.
			const mayJoin = !about || !aboutAnother(about.from, project.id, call.task);
			const found = !call.topicId && mayJoin && call.task ? openTopicsAbout(heard, call.task, project.id, this.discussionLive(task.id, chat.dir, heard)) : [];
			const joined = found.length === 1 ? found[0].thread : undefined;
			const named = chosen ?? joined;
			const refusal = found.length > 1 ? severalTopics(found) : undefined;
			const open = (questionId: string) => {
				const at = new Date().toISOString();
				if (named) {
					if (named.resolvedAt) appendLedger(chat.dir, { type: "discussion-resolved", at, id: named.id, resolved: false, forQuestion: questionId });
					if (call.task && !named.taskSeq) appendLedger(chat.dir, { type: "topic-named", at, id: named.id, taskSeq: call.task });
					return named.id;
				}
				const opened = newDiscussionId(readLedger(chat.dir), randomUUID);
				appendLedger(chat.dir, { type: "topic-opened", at, id: opened, ...(call.task ? { taskSeq: call.task } : {}), runId, toolCallId: call.toolCallId });
				return opened;
			};
			topic = { ...(chosen ? { id: chosen.id } : {}), task: named?.taskSeq ?? call.task, projectId: project.id, open, ...(joined ? { joined: joined.id } : {}), ...(refusal ? { refusal } : {}) };
		}
		const { reply, asked, id } = this.desk.ask(chat, runId, call, loaded.pictures, topic, route);
		if (asked === undefined) return reply;
		if (id && loaded.pictures.length) this.deps.asked?.(ids, id, call.options);
		if (id && about) {
			this.desk.front(this.questionChat(about.project, about.task), about.from.questionId, id);
			this.pushQuestions(about.project, about.task);
		}
		if (id && !held) this.countQuestion(project, task, id);
		this.pushQuestions(project, task);
		if (!held) this.board(ids, (target) => this.deps.turnStatus(target, { kind: "asked", question: asked }));
		else if (id) void this.tellCoordinator(project, task, id, held.task);
		this.trackWait(task.id, entry);
		return reply.finally(() => this.trackWait(task.id, entry));
	}

	/** One the coordinator had alone counts only when the user answered it here all the same; its copy counts by itself. */
	private countQuestion(project: StorageProject & { id: string }, task: ConversationTask, id: string): void {
		const records = readLedger(this.dir(project, task.id));
		const event = questionEvent(records, id);
		if (event && !reachedUser(records, id)) {
			const settled = questionState(records).settled.find((each) => each.id === id);
			if (copyOfQuestion(records, id) || !settled || settled.outcome === "withdrawn" || settled.by) return;
			const { priority } = event;
			this.deps.countQuestion?.({ projectId: project.id, taskId: task.id }, { kind: "asked", decisions: settled.items?.length ?? 1, ...(priority ? { priority } : {}) });
		}
		if (event) this.deps.countQuestion?.({ projectId: project.id, taskId: task.id }, event);
	}

	/** The turn's clock counts a blocking question as waiting for the user, like a live confirm. */
	private trackWait(taskId: string, entry: TaskTurn): void {
		if (!entry.stats || !entry.runId) return;
		entry.stats.tracker.waiting(!!entry.live || this.desk.waiting(taskId, entry.runId));
		entry.stats.push.now();
	}

	/** A question stopped waiting: every view and the card follow, and so does the other side of one a coordinator passed on. */
	private questionClosed(project: StorageProject & { id: string }, task: ConversationTask, id: string, question: string): void {
		this.pushQuestions(project, task);
		void this.closeOtherSide(project, task, id);
		// The question's end, or the answer it brought, may be all that held dev3's close of a linked topic.
		this.topicActions?.look(task.id, { project, task });
		const dir = this.dir(project, task.id);
		this.board({ projectId: project.id, taskId: task.id }, (target) => {
			const entry = this.turns.get(task.id);
			const approval = (entry ? approvalSummary(entry.live?.approval.calls) : approvalSummary(pendingApproval(readLedger(dir))?.calls)) ?? this.subagentAsks(task.id);
			const open = this.openQuestions(dir);
			return this.deps.turnStatus(target, { kind: "question-closed", question, ...(open.length ? { open } : {}), ...(approval ? { approval } : {}), ...(entry || runLockLive(dir) || this.worksBeside(project, task.id) ? { running: true as const } : {}), ...(this.roleSetups.has(task.id) || this.signInWaits.has(task.id) ? { waits: true as const } : {}) });
		});
	}

	/**
	 * The user's answer to question `id`: one of its options, as the host recorded them (review 2576 W2), or their own
	 * words. It is recorded before anything else and counts once. A call that waits gets it now, a running turn at its next
	 * step; an idle conversation starts one turn with it. False when that question no longer waits.
	 */
	async answer(project: StorageProject & { id: string }, task: ConversationTask, id: string, choice: AnswerChoice | EarlierChoice): Promise<{ answered: boolean }> {
		this.assertEnabled();
		const question = this.desk.answer(this.questionChat(project, task), id, choice);
		this.pushQuestions(project, task);
		if (question === null) return { answered: false };
		this.countQuestion(project, task, id);
		void this.deliverNotices(project, task).finally(() => this.questionClosed(project, task, id, question));
		return { answered: true };
	}

	/** Picture `index` of question `id`, from dev3's own copy; null when there is none. */
	questionPicture(project: StorageProject & { id: string }, task: ConversationTask, id: string, index: number): Promise<HarnessPictureRead> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		return readQuestionPicture(dir, readLedger(dir), id, index);
	}

	questionPictureFile(project: StorageProject & { id: string }, task: ConversationTask, id: string, index: number): string | undefined {
		return questionPictureFile(readLedger(this.dir(project, task.id)), id, index);
	}

	/**
	 * The user closes question `id` without answering it. A call that waits and a running turn hear of it; idle, nothing is
	 * sent: the agent learns of it with the next message it gets.
	 */
	async dismissQuestion(project: StorageProject & { id: string }, task: ConversationTask, id: string): Promise<{ dismissed: boolean }> {
		this.assertEnabled();
		const question = this.desk.dismiss(this.questionChat(project, task), id);
		this.pushQuestions(project, task);
		if (question === null) return { dismissed: false };
		this.countQuestion(project, task, id);
		if (this.turns.has(task.id)) void this.deliverNotices(project, task);
		this.questionClosed(project, task, id, question);
		return { dismissed: true };
	}

	/** Who takes this question before the user, and until when; null when it is the user's at once. */
	private async holderOf(project: StorageProject & { id: string }, task: ConversationTask, call: Extract<HarnessAskCall, { action: "ask" }>): Promise<{ coordinator: Omit<QuestionHolder, "asked">; task: { seq: number; title: string } } | null> {
		const hold = holdFor(call);
		if (hold === null || userLeads(readLedger(this.dir(project, task.id)))) return null;
		const found = await this.deps.coordinatorFor?.({ projectId: project.id, taskId: task.id }).catch((error) => {
			log.warn("Could not look for a task's coordinator", { taskId: task.id.slice(0, 8), error: String(error) });
			return null;
		});
		return found ? { coordinator: { ...found.coordinator, until: new Date(this.clock.now() + hold).toISOString() }, task: found.task } : null;
	}

	private get clock(): QuestionClock {
		return this.deps.questionClock ?? realQuestionClock;
	}

	/** Brings the question to its coordinator, once; whatever fails on the way, the user is asked. */
	private async tellCoordinator(project: StorageProject & { id: string }, task: ConversationTask, id: string, own: { seq: number; title: string }): Promise<void> {
		const question = questionState(readLedger(this.dir(project, task.id))).open.find((each) => each.id === id);
		const holder = question?.coordinator;
		if (!question || !holder) return;
		try {
			const chat = await this.deps.chatNow?.(holder);
			if (chat?.state !== "live") throw new Error("the coordinator takes no messages");
			const dir = this.dir(chat.project, chat.task.id);
			const from = { projectId: project.id, taskId: task.id, questionId: id, ...own };
			const { options, items, recommended } = question;
			if (!receivedQuestion(readLedger(dir), id)) appendLedger(dir, { type: "question-received", at: new Date().toISOString(), from, question: question.question, options, ...(items ? { items } : {}), ...(recommended !== undefined ? { recommended } : {}) });
			const ref = formatTaskRefFor(own.seq, project.id, chat.project.id);
			const text = questionForCoordinator(question, `Task ${ref} "${own.title}"`, Math.max(1, Math.round((Date.parse(holder.until) - this.clock.now()) / 60_000)));
			this.enqueue(chat.project, chat.task, text, { id: `task-question-${id}`, origin: { kind: "agent-message", from: { kind: "task", ref, title: own.title }, subject: `Question ${id}`, body: text } });
		} catch (error) {
			log.warn("A question did not reach its coordinator: the user is asked", { taskId: task.id.slice(0, 8), error: String(error) });
			this.passToUser(project, task, id, "gone");
			return;
		}
		this.checkLater(project, task, id, HELD_CHECK_MS);
	}

	/** The coordinator has it no more: from here on it is an ordinary question to the user. */
	private passToUser(project: StorageProject & { id: string }, task: ConversationTask, id: string, why: PassReason, earlier?: HarnessEarlierAnswer): void {
		const question = this.desk.pass(this.questionChat(project, task), id, why, earlier);
		if (question === null) return;
		this.countQuestion(project, task, id);
		this.pushQuestions(project, task);
		this.board({ projectId: project.id, taskId: task.id }, (target) => this.deps.turnStatus(target, { kind: "asked", question }));
	}

	private checkLater(project: StorageProject & { id: string }, task: ConversationTask, id: string, ms: number): void {
		const key = `${task.id} ${id}`;
		this.heldChecks.get(key)?.();
		this.heldChecks.set(key, this.clock.schedule(() => {
			this.heldChecks.delete(key);
			void this.checkHeld(project, task, id);
		}, ms));
	}

	/**
	 * Looks at a question its coordinator has: the user is asked once that one is gone, asleep or late. One the coordinator
	 * put to the user follows its copy, however long that waits; answered there and never handed over, it comes back with that answer. Never an answer by itself.
	 */
	private async checkHeld(project: StorageProject & { id: string }, task: ConversationTask, id: string): Promise<void> {
		const heldNow = () => {
			const question = questionState(readLedger(this.dir(project, task.id))).open.find((each) => each.id === id);
			return question?.coordinator && { ...question.coordinator, question: question.question, priority: question.priority };
		};
		try {
			const before = heldNow();
			if (!before) return;
			const [chat, own] = await Promise.all([this.deps.chatNow?.(before), this.deps.chatNow?.({ projectId: project.id, taskId: task.id })]);
			const holder = heldNow();
			if (!holder) return;
			if (!own && !(await this.deps.chatDeleted?.({ projectId: project.id, taskId: task.id }))) return this.checkLater(project, task, id, HELD_CHECK_MS);
			if (!own || own.state === "gone") return void (await this.closeOtherSide(project, task, id, true));
			const there = chat && (chat.state === "live" || (chat.state === "parked" && !!holder.asked));
			const copies = chat && holder.asked ? readLedger(this.dir(chat.project, chat.task.id)) : [];
			const kept = heldAnswer(copies, holder.asked);
			const since = kept && owedSince(copies, kept);
			// A coordinator that never hands the answer over would leave the task waiting: the user sends it on themselves.
			const forgotten = !!since && this.clock.now() - Date.parse(since) >= (holdFor({ priority: holder.priority }) ?? 0);
			if (!there || forgotten) {
				this.passToUser(project, task, id, there ? "late" : "gone", kept && earlierAnswer(copies, kept, holder.question));
				if (kept && chat) this.noteHandedOver(chat.project, chat.task, kept.id);
				return;
			}
			if (holder.asked) {
				if (this.takeFromCopy(project, task, id, this.dir(chat.project, chat.task.id), holder.asked)) return;
				return this.checkLater(project, task, id, ASKED_CHECK_MS);
			}
			const left = Date.parse(holder.until) - this.clock.now();
			if (left <= 0) return this.passToUser(project, task, id, "late");
			this.checkLater(project, task, id, Math.min(left, HELD_CHECK_MS));
		} catch (error) {
			log.warn("Could not look at a question a coordinator has", { taskId: task.id.slice(0, 8), error: String(error) });
			this.checkLater(project, task, id, HELD_CHECK_MS);
		}
	}

	/** What the user did with the coordinator's copy `asked`, done to the task's own question. False while the copy waits. */
	private takeFromCopy(project: StorageProject & { id: string }, task: ConversationTask, id: string, copyDir: string, asked: string): boolean {
		const chat = this.questionChat(project, task);
		const mine = questionState(readLedger(chat.dir)).open.find((each) => each.id === id);
		if (!mine) return true;
		const copies = readLedger(copyDir);
		const { open, settled } = questionState(copies);
		if (open.some((each) => each.id === asked)) return false;
		const copy = settled.find((each) => each.id === asked);
		// The task waits until its coordinator says which of the user's words are for it.
		if (copy && handOverOwed(copy)) return false;
		// Held and owed no more, yet still asked: the task was over and is open again.
		if (!copy || copy.outcome === "withdrawn" || copy.held) {
			this.passToUser(project, task, id, "returned", copy?.held && earlierAnswer(copies, copy, mine.question));
			return true;
		}
		const question = copy.outcome === "dismissed" ? this.desk.dismiss(chat, id)
			: this.desk.answerThrough(chat, id, passedAnswer(copy), { projectId: mine.coordinator?.projectId ?? mine.passed?.projectId ?? project.id, seq: mine.coordinator?.seq ?? mine.passed?.seq ?? 0, title: mine.coordinator?.title ?? "", words: "asked", ...askedAs(copies, asked, mine.question) });
		if (question !== null) this.told(project, task, id, question);
		return true;
	}

	/** A question settled from outside this chat: its agent hears of it, then every view and the card follow. */
	private told(project: StorageProject & { id: string }, task: ConversationTask, id: string, question: string): void {
		this.pushQuestions(project, task);
		const answered = questionState(readLedger(this.dir(project, task.id))).settled.some((each) => each.id === id && each.outcome === "answered");
		// As in the chat itself, an idle agent learns of a dismissal with its next message.
		const heard = answered || this.turns.has(task.id) ? this.deliverNotices(project, task) : Promise.resolve();
		void heard.finally(() => this.questionClosed(project, task, id, question));
	}

	/**
	 * A question was settled, or its task is over: the coordinator's copy of it closes the same way, and a copy's end goes
	 * to the task that asked. Whichever side was settled already stays as it is.
	 */
	private async closeOtherSide(project: StorageProject & { id: string }, task: ConversationTask, id: string, over = false): Promise<void> {
		try {
			const dir = this.dir(project, task.id);
			const from = sourceOfQuestion(readLedger(dir), id);
			if (from) {
				const child = await this.deps.chatNow?.(from);
				if (child) this.takeFromCopy(child.project, child.task, from.questionId, dir, id);
			}
			const copy = copyOfQuestion(readLedger(dir), id);
			const holder = copy && (await this.deps.chatNow?.(copy));
			if (!copy || !holder) return;
			const mine = questionState(readLedger(dir)).settled.find((each) => each.id === id);
			if (!mine && !over) return;
			const chat = this.questionChat(holder.project, holder.task);
			// Whatever became of the task's question, a held answer to it is owed no more.
			this.noteHandedOver(holder.project, holder.task, copy.asked);
			const question = mine?.outcome === "answered" ? this.desk.answer(chat, copy.asked, { text: mine.answer ?? "" }, true)
				: mine?.outcome === "dismissed" ? this.desk.dismiss(chat, copy.asked)
				: this.desk.withdraw(chat, copy.asked, over ? "The task that asked is finished or started over" : "The task that asked no longer needs it").closed ?? null;
			if (question === null) return;
			this.countQuestion(holder.project, holder.task, copy.asked);
			this.told(holder.project, holder.task, copy.asked, question);
		} catch (error) {
			log.warn("Could not carry a question's end over to the other task", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}

	/** At boot and on waking: what its coordinator still has is looked at again, and a copy a crash left open closes. */
	resumeHeldQuestions(project: StorageProject & { id: string }, task: ConversationTask): void {
		const records = readLedger(this.dir(project, task.id));
		const { open } = questionState(records);
		if (open.some((each) => each.coordinator)) this.showWorkBeside(project, task, records);
		for (const each of open) if (each.coordinator) void this.checkHeld(project, task, each.id);
		for (const id of frontedQuestions(records)) if (!open.some((each) => each.id === id)) void this.closeOtherSide(project, task, id);
	}

	/** A question of a task under this coordinator, while it may still settle it or put it to the user. `handingOver`: also the one whose answer is held. */
	private async taskQuestion(project: StorageProject & { id: string }, task: ConversationTask, id: string, handingOver = false) {
		const received = receivedQuestion(readLedger(this.dir(project, task.id)), id);
		if (!received) return { error: `no task asked you a question ${id.slice(0, 40)}` };
		const child = await this.deps.chatNow?.(received.from);
		if (!child || child.state === "gone") return { error: "the task that asked it is gone", gone: !!child || !!(await this.deps.chatDeleted?.(received.from)) };
		const { open, settled } = questionState(readLedger(this.dir(child.project, child.task.id)));
		const question = open.find((each) => each.id === id);
		if (!question) return { error: `question ${id} no longer waits: it was ${settled.find((each) => each.id === id)?.outcome ?? "dropped with its conversation"}. Nothing is left to do about it`, gone: true };
		if (question.coordinator?.asked && !handingOver) return { error: `you already asked the user about it (${question.coordinator.asked}). Their answer there goes to the task, or waits for you to hand it over by "user_answer"` };
		if (!question.coordinator) return { error: `the time for you ran out, and the user is asked about ${id} on the task's own card. It is theirs now`, gone: true };
		if (question.coordinator.taskId !== task.id) return { error: "another coordinator has it", gone: true };
		return { project: child.project, task: child.task, from: received.from, question };
	}

	/** The coordinator's own answer to a task: words the user wrote, or a decision inside what the user lets it decide. */
	private async answerTask(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, toolCallId: string, answer: TaskAnswer): Promise<HarnessTopicReply> {
		const refuse = (error: string): HarnessTopicReply => ({ ok: false, error: `Not answered: ${error}` });
		const about = await this.taskQuestion(project, task, answer.questionId, answer.by === "user_answer");
		const own = await this.deps.chatNow?.({ projectId: project.id, taskId: task.id });
		if ("error" in about) {
			// The question no longer waits for this coordinator: a held answer would be asked for in every note.
			if (about.gone && answer.by === "user_answer") {
				const records = readLedger(this.dir(project, task.id));
				for (const { id } of heldAnswers(records)) if (sourceOfQuestion(records, id)?.questionId === answer.questionId) this.noteHandedOver(project, task, id);
			}
			return refuse(about.error ?? "");
		}
		if (entry.stoppedBy || entry.closed || !own || this.turns.get(task.id) !== entry) return refuse("the turn is ending");
		const { question, from } = about;
		if (answer.by === "user_answer") return this.clearAnswer(project, task, about, answer.conditions);
		if (answer.answers.length !== (question.items?.length ?? 1)) return refuse(`the question has ${question.items?.length ?? 1} decisions, and answers has ${answer.answers.length}`);
		const dir = this.dir(project, task.id);
		const { seq, title } = question.coordinator ?? { seq: 0, title: "" };
		const text = joinedAnswer(question.items, answer.answers);
		const chat = this.questionChat(about.project, about.task);
		if (answer.by === "user_words") {
			const unheard = (notice: string) => entry.steers.get(notice)?.delivered === false;
			const records = this.heard(task.id, readLedger(dir));
			const found = wordsForTask(records, answer.quote, question, unheard);
			if (!found) return refuse("those words were not found in what the user wrote in this chat, its topics or beside a reply, or they already settled another question. Quote them exactly; one or two words count only as a whole message written after the question, outside a topic. Or ask the user with ask_user and taskQuestionId");
			const quote = clip(found.words, MAX_DISCUSSION_TEXT_CHARS);
			// Bound before the answer is stored: should that fail, the words stay with this question only.
			appendLedger(dir, { type: "words-used", at: new Date().toISOString(), questionId: question.id, quotedFrom: found.from, text: quote });
			if (this.desk.answerThrough(chat, question.id, text, { projectId: project.id, seq, title, words: "quoted", quote }) === null) return refuse("the question no longer waits");
			this.told(about.project, about.task, question.id, question.question);
			return { ok: true, text: `Answered from the user's words: the task has it. Tell it nothing more about ${question.id}.` };
		}
		const sameBoard = about.project.id === project.id;
		const decisions = (question.items ?? [{ question: question.question, options: question.options, ...(question.recommended !== undefined ? { recommended: question.options[question.recommended] } : {}) }]).map((item, index) => {
			const chosen = item.options.indexOf(answer.answers[index]);
			const advised = item.recommended === undefined ? -1 : item.options.indexOf(item.recommended);
			return { line: answer.lines[index], question: item.question, options: chosen < 0 ? [...item.options, answer.answers[index]] : [...item.options], chosen: chosen < 0 ? item.options.length : chosen, ...(advised >= 0 ? { recommended: advised } : {}), why: answer.why, kinds: answer.kinds };
		});
		const refused = decisions.map((decision) => this.refusedDecision(project, task, decision, about.project.id)).find(Boolean);
		if (refused) return refuse(`${refused}. Use ask_user with taskQuestionId "${question.id}"`);
		if (this.desk.answerThrough(chat, question.id, text, { projectId: project.id, seq, title, words: "own", why: answer.why }) === null) return refuse("the question no longer waits: the user may have answered it on the task's own card");
		for (const decision of decisions) this.keepDecision(project, task, runId, toolCallId, decision, sameBoard ? { seq: from.seq, title: from.title } : undefined);
		this.told(about.project, about.task, question.id, question.question);
		return { ok: true, text: `The task has your decision, as yours and not the user's, and it is recorded in "Decided for you". Tell it nothing more about ${question.id}.` };
	}

	/** The user's own answer, held back while it was not clear what they had written beside it, goes to the task. */
	private clearAnswer(project: StorageProject & { id: string }, task: ConversationTask, about: { project: StorageProject & { id: string }; task: ConversationTask; question: OpenQuestion }, conditions: readonly string[]): HarnessTopicReply {
		const { question } = about;
		// Nothing the model has not got is handed over.
		const records = this.heard(task.id, readLedger(this.dir(project, task.id)));
		const { coordinator } = question;
		const copy = heldAnswer(records, coordinator?.asked);
		if (!coordinator || !copy) return { ok: false, error: `Not answered: no answer of the user's to ${question.id} waits for you. "user_answer" only hands over one that dev3 held back` };
		const text = clearedAnswer(records, copy, conditions);
		if (text === null) return { ok: false, error: "Not answered: a condition is not in what the user wrote since the question was asked. Quote each exactly; one or two words only as their whole message in that question's own topic" };
		if (text.length > MAX_ANSWER_CHARS) return { ok: false, error: "Not answered: too long for one answer. Quote only the condition" };
		if (this.desk.answerThrough(this.questionChat(about.project, about.task), question.id, text, { projectId: project.id, seq: coordinator.seq, title: coordinator.title, words: "asked", ...askedAs(records, copy.id, question.question) }) === null) return { ok: false, error: "Not answered: the question no longer waits" };
		this.noteHandedOver(project, task, copy.id);
		this.told(about.project, about.task, question.id, question.question);
		return { ok: true, text: `The task has the user's answer${conditions.length ? " with those conditions" : ""}. Tell it nothing more about ${question.id}.` };
	}

	/** Marks the held answer to this coordinator's question `id` as owed no more; nothing when it holds none. */
	private noteHandedOver(project: StorageProject & { id: string }, task: ConversationTask, id: string): void {
		const dir = this.dir(project, task.id);
		if (!heldAnswer(readLedger(dir), id)) return;
		appendLedger(dir, { type: "answer-handed-over", at: new Date().toISOString(), id });
		this.pushDiscussions(project, task);
	}

	/** The user wrote to this chat: they lead the task until its coordinator writes again. */
	private userSpoke(project: StorageProject, task: ConversationTask): void {
		this.deps.subagentRoutes?.userSpoke(task.id);
		this.noteLead(project, task, "user");
	}

	/** The task starts on the user's own words. */
	userLeads(project: StorageProject, task: ConversationTask): void {
		this.noteLead(project, task, "user");
	}

	private noteLead(project: StorageProject, task: ConversationTask, by: "user" | "coordinator"): void {
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		if (userLeads(records) === (by === "user")) return;
		mkdirSync(dir, { recursive: true });
		appendLedger(dir, { type: "led", at: new Date().toISOString(), by });
	}

	/**
	 * The ledger as the model has heard it, for a view or a call. Only this dev3's own run is known steer by steer:
	 * in any other run without an end no steer's words count, whether its dev3 lives or not.
	 */
	private heard(taskId: string, records: readonly LedgerRecord[]): readonly LedgerRecord[] {
		const turn = this.turns.get(taskId);
		const run = latestRun(records);
		const unknown = run && !run.end && run.start.runId !== turn?.runId ? run.steers : [];
		return withoutUnheardWords(records, (inbox) => turn?.steers.get(inbox)?.delivered === false || unknown.includes(inbox));
	}

	private discussionLive(taskId: string, dir: string, records: readonly LedgerRecord[]): DiscussionLive {
		const entry = this.turns.get(taskId);
		// Another dev3 may run it: its lock names no run, the ledger does.
		const elsewhere = !entry && runLockLive(dir) ? latestRun(records) : null;
		const pending = new Set([...(entry?.steers ?? [])].flatMap(([id, steer]) => (steer.notice && !steer.delivered ? [id] : [])));
		return { runId: entry?.runId ?? (elsewhere && !elsewhere.end ? elsewhere.start.runId : null), pending };
	}

	private shownDiscussions(task: ConversationTask, dir: string, records: readonly LedgerRecord[]) {
		return shownDiscussions(this.heard(task.id, records), this.discussionLive(task.id, dir, records), this.deps.hasTopics?.(task) ?? false);
	}

	/** One page of the finished topics, newest first, with every settled question of theirs. */
	async finishedTopics(project: StorageProject & { id: string }, task: ConversationTask, after?: FinishedTopicsCursor): Promise<{ topics: HarnessDiscussion[]; settled: HarnessSettledQuestion[]; next: FinishedTopicsCursor | null }> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const heard = this.heard(task.id, records);
		const { topics, next } = finishedTopicsPage(heard, this.discussionLive(task.id, dir, records), this.deps.hasTopics?.(task) ?? false, after);
		const ids = new Set(topics.map((topic) => topic.id));
		const settled = questionState(heard).settled.filter((question) => question.topicId && ids.has(question.topicId));
		return { topics, settled: this.settledView(task.id, heard, settled), next };
	}

	private pushDiscussions(project: StorageProject & { id: string }, task: ConversationTask): void {
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		if (!records.some((record) => record.type === "discussion-opened" || record.type === "topic-opened" || (record.type === "run-start" && record.topics) || (record.type === "steer" && record.topic))) return;
		const { away, ...shown } = this.discussionsAndAway(task, dir, records);
		const ids = { projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "" };
		this.deps.push({ ...ids, kind: "discussions", ...shown });
		// Also when nothing is left: the last entry may have gone with this change.
		this.deps.push({ ...ids, kind: "away", away });
	}

	private discussionsAndAway(task: ConversationTask, dir: string, records: readonly LedgerRecord[]) {
		const shown = this.shownDiscussions(task, dir, records);
		return { ...shown, ...awayView(records, shown.discussions) };
	}

	private pushAway(project: StorageProject & { id: string }, task: ConversationTask): void {
		const dir = this.dir(project, task.id);
		const { away } = this.discussionsAndAway(task, dir, readLedger(dir));
		this.deps.push({ projectId: project.id, taskId: task.id, runId: this.turns.get(task.id)?.runId ?? "", kind: "away", away });
	}

	/** Whether run `runId` owes the chat nothing: it began with only the user's messages in threads they see. */
	private discussionsOnly(dir: string, records: readonly LedgerRecord[], runId: string, topics: boolean): boolean {
		const inbox = runStartOf(records, runId)?.inbox;
		if (!inbox?.length) return false;
		const log = readInboxLog(dir);
		return inbox.every((id) => {
			const part = log.get(id)?.discussion;
			return !!part && !owesChat(part, topics);
		});
	}

	/** The ledger a user's action on a discussion reads and appends to. */
	private discussionLedger(project: StorageProject & { id: string }, task: ConversationTask): { dir: string; records: readonly LedgerRecord[] } {
		this.assertEnabled();
		if (this.runState(project, task).newerVersion) throw new Error("A newer dev3 continued this conversation: open it there");
		const dir = this.dir(project, task.id);
		return { dir, records: this.heard(task.id, readLedger(dir)) };
	}

	/**
	 * The user opens a discussion on text they selected in a stored reply. The reply must be on the conversation's active
	 * branch; the thread is recorded before anything is sent, and the same `messageId` twice opens it once.
	 */
	async discuss(project: StorageProject & { id: string }, task: ConversationTask, params: { anchor: unknown; text: unknown; messageId: unknown }): Promise<{ discussionId: string; /** False for a repeated send of one that is there already. */ started: boolean }> {
		const anchor = checkedAnchor(params.anchor);
		const text = checkedDiscussionText(params.text);
		const notice = checkedMessageId(params.messageId);
		const { dir, records: before } = this.discussionLedger(project, task);
		const sessionId = harnessSessionId(task.id, before);
		const file = findHarnessSessionFile(dir, sessionId);
		const page = file ? await readHistoryPage(file, { around: anchor.entryId }, 1) : null;
		const reply = page?.target === anchor.entryId ? page.messages.find((message) => message.id === anchor.entryId) : undefined;
		if (reply?.role !== "assistant") throw new Error("That reply is no longer part of this conversation");
		// Read again after the await: a double click, or a Restart, may have come between.
		const records = readLedger(dir);
		if (harnessSessionId(task.id, records) !== sessionId) throw new Error("That reply is no longer part of this conversation");
		const opened = records.find((record): record is Extract<LedgerRecord, { type: "discussion-opened" }> => record.type === "discussion-opened" && record.notice === notice);
		if (opened) return { discussionId: opened.id, started: false };
		if (discussionThreads(records).filter((thread) => thread.anchor).length >= MAX_DISCUSSIONS) throw new Error(`A conversation holds at most ${MAX_DISCUSSIONS} discussions`);
		const id = newDiscussionId(records, randomUUID);
		appendLedger(dir, { type: "discussion-opened", at: new Date().toISOString(), id, anchor, anchorAt: reply.at, text, notice });
		this.discussionChanged(project, task);
		return { discussionId: id, started: true };
	}

	/** The user's follow-up in a thread; writing in a resolved one opens it again. */
	async discussionMessage(project: StorageProject & { id: string }, task: ConversationTask, params: { discussionId: string; text: unknown; messageId: unknown }): Promise<void> {
		const text = checkedDiscussionText(params.text);
		const notice = checkedMessageId(params.messageId);
		const { dir, records } = this.discussionLedger(project, task);
		if (records.some((record) => record.type === "discussion-message" && record.notice === notice)) return;
		const thread = threadOf(records, params.discussionId);
		if (!thread) throw new Error("That discussion is no longer part of this conversation");
		if (thread.messages.length >= MAX_DISCUSSION_MESSAGES) throw new Error(`A discussion holds at most ${MAX_DISCUSSION_MESSAGES} messages: start another one`);
		const at = new Date().toISOString();
		if (thread.resolvedAt) appendLedger(dir, { type: "discussion-resolved", at, id: thread.id, resolved: false });
		appendLedger(dir, { type: "discussion-message", at, id: thread.id, text, notice });
		this.discussionChanged(project, task);
	}

	/**
	 * How far the user has seen a thread: nothing the agent hears of, and nothing that moves a turn. `merges`: how many
	 * topics the window saw merged into it. A merge it has not seen writes nothing: the push makes it read again.
	 */
	async readDiscussion(project: StorageProject & { id: string }, task: ConversationTask, discussionId: string, to: string, merges: number): Promise<void> {
		const { dir, records } = this.discussionLedger(project, task);
		const thread = threadOf(records, discussionId);
		if (!thread) throw new Error("That discussion is no longer part of this conversation");
		const sent = Date.parse(to);
		if (Number.isNaN(sent)) throw new Error("A read mark names a message's time");
		const newest = thread.messages.reduce((latest, message) => (message.at > latest ? message.at : latest), "");
		const seen = new Date(sent).toISOString();
		const mark = seen < newest ? seen : newest;
		const current = thread.id === discussionId && (thread.absorbed?.length ?? 0) === merges;
		if (current && mark > (thread.readTo ?? "")) appendLedger(dir, { type: "discussion-read", at: new Date().toISOString(), id: thread.id, to: mark });
		this.pushDiscussions(project, task);
	}

	/** Resolving stops nothing: a turn already answering still does. What the agent had not got yet waits for a reopen. */
	async resolveDiscussion(project: StorageProject & { id: string }, task: ConversationTask, discussionId: string, resolved: boolean): Promise<void> {
		const { dir, records } = this.discussionLedger(project, task);
		const thread = threadOf(records, discussionId);
		if (!thread) throw new Error("That discussion is no longer part of this conversation");
		// Their own close is stored over the agent's or dev3's: only theirs puts away a topic that still owes an answer.
		if (!resolved && !thread.resolvedAt) return;
		appendLedger(dir, { type: "discussion-resolved", at: new Date().toISOString(), id: thread.id, resolved, ...(resolved ? {} : { undo: true as const }) });
		if (resolved) this.pushDiscussions(project, task);
		else {
			this.discussionChanged(project, task);
			// Undo may bring a linked action back.
			this.topicActions?.look(task.id, { project, task });
		}
	}

	/**
	 * The user's Resolve and remove: the thread shows nowhere from now on and cannot come back. The agent's context keeps it
	 * until the next compaction or cleanup, which erases it (`discussion-cleanup.ts`). Refused while the agent has it in hand.
	 */
	async removeDiscussion(project: StorageProject & { id: string }, task: ConversationTask, discussionId: string): Promise<void> {
		const { dir, records } = this.discussionLedger(project, task);
		if (removedDiscussions(records).has(discussionId)) return;
		const thread = discussionThreads(records).find((each) => each.id === discussionId);
		if (!thread) throw new Error("That discussion is no longer part of this conversation");
		if (!thread.anchor) throw new Error("A topic cannot be removed");
		const claimed = this.claimed.get(task.id);
		const busy = discussionView(records, this.discussionLive(task.id, dir, records), discussionId)?.busy;
		if (busy || thread.messages.some((message) => "notice" in message && claimed?.has(message.notice))) throw new Error("The agent is still working on this discussion: remove it once it is done");
		appendLedger(dir, { type: "discussion-removed", at: new Date().toISOString(), id: discussionId });
		this.pushDiscussions(project, task);
	}

	/** The user's Ask again on a message whose turn ended without an answer: it goes once more, under a new notice id. */
	async retryDiscussion(project: StorageProject & { id: string }, task: ConversationTask, discussionId: string, messageId: string): Promise<void> {
		const { dir, records } = this.discussionLedger(project, task);
		const id = topicResolver(records)(discussionId);
		const message = discussionView(records, this.discussionLive(task.id, dir, records), id)?.messages.find((each) => each.id === messageId);
		if (!message) throw new Error("That discussion is no longer part of this conversation");
		if (!discussionNeedsRetry(message)) return;
		const at = new Date().toISOString();
		// Asking again opens a resolved thread, as writing there does; so does one whose close a question only set aside.
		const thread = threadOf(records, id);
		if (thread?.resolvedAt || thread?.asked?.closed) appendLedger(dir, { type: "discussion-resolved", at, id, resolved: false });
		appendLedger(dir, { type: "discussion-notice", at, id, messageId, notice: randomUUID() });
		this.discussionChanged(project, task);
	}

	/** The stored message a discussion began at, for the chat to scroll to; null when it left the conversation. */
	async locateDiscussion(project: StorageProject & { id: string }, task: ConversationTask, discussionId: string): Promise<{ entryId: string | null }> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const thread = threadOf(this.heard(task.id, records), discussionId);
		if (thread?.anchor) return { entryId: thread.anchor.entryId };
		const file = thread?.origin ? findHarnessSessionFile(dir, harnessSessionId(task.id, records)) : null;
		return { entryId: thread?.origin && file ? await storedOrigin(file, thread.origin) : null };
	}

	/** The running turn's `manage_topic`, `settle_question`, `report_decision`, `answer_task_question`, `describe_task` and `start_job` calls. */
	private async onTopic(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, call: HarnessTopicCall): Promise<HarnessTopicReply> {
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was stored" };
		if (call.action === "describe") return entry.ownTask && this.deps.describeTask ? this.deps.describeTask({ projectId: project.id, taskId: task.id }, call.details) : { ok: false, error: "not available in this conversation" };
		if (call.action === "start-job") return this.startJob(project, task, entry, call.order);
		if (call.action === "answer-task") return entry.coordinator ? this.answerTask(project, task, entry, runId, call.toolCallId, call.answer) : { ok: false, error: "not available in this conversation" };
		if (call.action === "decided") return entry.coordinator ? this.recordDecision(project, task, entry, runId, call) : { ok: false, error: "not available in this conversation" };
		if (call.action === "news") return entry.coordinator ? this.reportNews(project, task, entry, runId, call) : { ok: false, error: "not available in this conversation" };
		if (!entry.topics) return { ok: false, error: "not available in this conversation" };
		if (call.action === "reply-end") return { ok: true, text: (entry.unlined && matterAsk(readLedger(this.dir(project, task.id)), entry.unlined.text, entry.unlined.cut)) || "" };
		if (call.action === "reply-line") {
			this.fileUnlined(project, task, entry, runId, call.answer);
			return { ok: true, text: "" };
		}
		return call.action === "settle" ? this.settleQuestion(project, task, entry, call.questionIds, call.answer) : this.manageTopicAction(project, task, entry, runId, call);
	}

	/** The user's words are the yes: without them, from another agent's message say, nothing starts. */
	private async startJob(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, { words, job }: JobOrder): Promise<HarnessTopicReply> {
		if (!entry.startsJobs || !this.deps.startJob) return { ok: false, error: "not available in this conversation" };
		if (!job) return { ok: false, error: "Nothing started: say what the job is" };
		const steered = [...entry.steers.values()].flatMap((steer) => (steer.delivered ? (steer.said ?? []) : []));
		if (wordsIn([...entry.heard.said, ...steered], words) === null) {
			return { ok: false, error: "Nothing started: those words are not in what the user wrote to you now. Quote them exactly, or ask in your reply and end the turn: an answer to ask_user does not count here" };
		}
		// By the words, not the job: a turn sent again may put the same job another way.
		const asked = words.toLowerCase();
		if (entry.heard.jobs.has(asked)) return { ok: false, error: "Those words have already started a job. For another job, quote the words that ask for it" };
		entry.heard.jobs.add(asked);
		return this.deps.startJob({ projectId: project.id, taskId: task.id }, { words, job });
	}

	/** What the coordinator settled itself. It raises no badge and moves no card: the user reads it when they like. */
	private async recordDecision(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, { toolCallId, decision: { task: seq, ...decision } }: Extract<HarnessTopicCall, { action: "decided" }>): Promise<HarnessTopicReply> {
		const about = seq ? await this.deps.boardTask?.({ projectId: project.id, seq }) : undefined;
		if (seq && !about) return { ok: false, error: `Not recorded: there is no task ${seq} on this board. Give the task's number, or 0` };
		// Finding the task took time: the turn may have ended meanwhile.
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was stored" };
		const refused = this.refusedDecision(project, task, decision);
		if (refused) return { ok: false, error: `Not recorded: ${refused}` };
		this.keepDecision(project, task, runId, toolCallId, decision, about ?? undefined);
		return { ok: true, text: "Recorded as your own decision; the user can read it and ask you to undo it. Passing it on, call it yours, never the user's word." };
	}

	/** Why the coordinator may not settle this itself. `board`: the asking task's, whose switches count too. */
	private refusedDecision(project: StorageProject & { id: string }, task: ConversationTask, decision: Pick<ReportedDecision, "question" | "kinds">, board = project.id): string | null {
		const allowed = [project.id, board].map((id) => this.deps.autonomy?.(id).kinds ?? []);
		const off = decision.kinds.filter((kind) => !allowed.every((on) => on.includes(kind)));
		if (off.length) return `the user decides ${off.join(" and ")} on this board. Ask them, and tell the task to wait for their answer`;
		const asked = askedBefore(readLedger(this.dir(project, task.id)), decision.question);
		return asked ? `the user was shown this question (${asked}), so it is theirs to decide. Is it another matter? Then say in the question what it is about` : null;
	}

	private keepDecision(project: StorageProject & { id: string }, task: ConversationTask, runId: string, toolCallId: string, decision: Omit<ReportedDecision, "task">, about?: { seq: number; title: string }): void {
		const { kinds: on, board } = this.deps.autonomy?.(project.id) ?? { kinds: [], board: false };
		appendLedger(this.dir(project, task.id), { type: "decision-made", runId, at: new Date().toISOString(), id: `own-${randomUUID().slice(0, 8)}`, toolCallId, ...decision, setting: { on: [...on], ...(board ? { board: true as const } : {}) }, ...(about ? { task: about } : {}) });
		this.deps.countOwnDecision?.("decided_for_you");
		this.pushAway(project, task);
	}

	/** One line the user must know. It raises no badge; a limit keeps the list to the few that matter. */
	private async reportNews(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, { toolCallId, news }: Extract<HarnessTopicCall, { action: "news" }>): Promise<HarnessTopicReply> {
		const refuse = (error: string): HarnessTopicReply => ({ ok: false, error: `Not listed: ${error}` });
		const text = typeof news.text === "string" ? news.text.replace(/\s+/g, " ").trim() : "";
		if (!AWAY_NEWS_KINDS.includes(news.kind)) return refuse(`kind is ${AWAY_NEWS_KINDS.join(", ")}`);
		if (!text || text.length > MAX_NEWS_CHARS) return refuse(`text is one sentence of at most ${MAX_NEWS_CHARS} characters`);
		if (news.task && !(await this.deps.boardTask?.({ projectId: project.id, seq: news.task }))) return refuse(`there is no task ${news.task} on this board`);
		// Finding the task took time: the turn may have ended meanwhile.
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was stored" };
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		if (records.some((record) => record.type === "news-reported" && record.runId === runId && record.toolCallId === toolCallId)) return { ok: true, text: "Already listed" };
		if (news.topicId && !threadOf(this.heard(task.id, records), news.topicId)) return refuse(`there is no topic ${news.topicId}`);
		const listed = awayEntries(records, []).entries.flatMap((each) => (each.kind === "decided" || each.kind === "answer" || each.seen ? [] : [each]));
		const same = listed.find((each) => each.id !== news.replaces && each.text.toLowerCase() === text.toLowerCase());
		if (same) return refuse(`the user already has this as ${same.id}`);
		const replaced = news.replaces ? listed.find((each) => each.id === news.replaces) : undefined;
		if (news.replaces && !replaced) return refuse(`${news.replaces} is not waiting for the user: they have seen it, or it never was. Leave replaces out`);
		if (!replaced && listed.length >= MAX_UNSEEN_NEWS) return refuse(`${MAX_UNSEEN_NEWS} entries wait for the user, and more would not be read. If this matters more than one of them, call again with replaces:\n${listed.map((each) => `${each.id} (${each.kind}): ${each.text}`).join("\n")}`);
		const at = new Date().toISOString();
		const id = `news-${randomUUID().slice(0, 8)}`;
		appendLedger(dir, { type: "news-reported", runId, at, id, toolCallId, kind: news.kind, text, ...(news.task ? { task: news.task } : {}), ...(news.pr ? { pr: news.pr } : {}), ...(news.topicId ? { topicId: news.topicId } : {}) });
		// The one it replaces is not lost: it stands under Earlier.
		if (replaced) appendLedger(dir, { type: "away-seen", at, ids: [replaced.id] });
		this.pushAway(project, task);
		return { ok: true, text: `Listed as ${id} for the user's return. It tells them, and is no answer or approval of theirs.` };
	}

	private awayNow(project: StorageProject & { id: string }, task: ConversationTask) {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		return { dir, records, ...awayEntries(records, this.shownDiscussions(task, dir, records).discussions) };
	}

	/** The whole list, newest first, whatever became of the conversation or the tasks. */
	async awayList(project: StorageProject & { id: string }, task: ConversationTask): Promise<{ entries: HarnessAwayEntry[]; facts?: HarnessAwayFacts }> {
		const { entries, records } = this.awayNow(project, task);
		const since = lastUserWords(records);
		const counted = since ? await this.deps.awayFacts?.({ projectId: project.id, taskId: task.id }, since) : undefined;
		return { entries, ...(since && counted?.finished ? { facts: { since, ...counted } } : {}) };
	}

	/** The user saw these entries; what came since stays. An answer such news told of is seen with it. */
	seeAway(project: StorageProject & { id: string }, task: ConversationTask, ids: readonly string[]): void {
		const { dir, entries, covered } = this.awayNow(project, task);
		const fresh = entries.filter((entry) => !entry.seen && ids.includes(entry.id)).flatMap((entry) => [entry.id, ...(covered.get(entry.id) ?? [])]);
		if (fresh.length) appendLedger(dir, { type: "away-seen", at: new Date().toISOString(), ids: fresh });
		this.pushAway(project, task);
	}

	/** Where the agent reported the entry; an answer leads to where its topic began. */
	async locateAway(project: StorageProject & { id: string }, task: ConversationTask, id: string): Promise<{ entryId: string | null }> {
		const { dir, records, entries } = this.awayNow(project, task);
		const entry = entries.find((each) => each.id === id);
		if (entry?.kind === "answer") return this.locateDiscussion(project, task, entry.topicId);
		const record = records.find((each) => (each.type === "news-reported" || each.type === "decision-made") && each.id === id) as Extract<LedgerRecord, { type: "news-reported" | "decision-made" }> | undefined;
		const file = record ? findHarnessSessionFile(dir, harnessSessionId(task.id, records)) : null;
		return { entryId: record && file ? await storedOrigin(file, record) : null };
	}

	/**
	 * Sends `text`, the user's own message asking for the undo, and marks the decision once it is on its way. Nothing is
	 * reverted here: the agent does it, and says what came of it. False when it was asked before.
	 */
	async undoDecision(project: StorageProject & { id: string }, task: ConversationTask, id: string, text: string): Promise<{ asked: boolean }> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const key = `${task.id} ${id}`;
		const decision = ownDecisions(readLedger(dir)).find((each) => each.id === id);
		if (!decision || decision.undoAskedAt || this.undoing.has(key)) return { asked: false };
		this.undoing.add(key);
		try {
			await this.steer(project, task, text);
			appendLedger(dir, { type: "decision-undo", at: new Date().toISOString(), id });
			this.deps.countOwnDecision?.("undo_asked");
		} finally {
			this.undoing.delete(key);
		}
		this.pushAway(project, task);
		return { asked: true };
	}

	/** The user's decision given outside the card: only words dev3 finds in what they wrote after the questions. */
	private settleQuestion(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, asked: readonly string[], answer: string): HarnessTopicReply {
		const ids = Array.isArray(asked) ? [...new Set(asked.map(String))] : [];
		if (!ids.length || ids.length > MAX_SETTLE_IDS) return { ok: false, error: `questionIds names 1 to ${MAX_SETTLE_IDS} open questions` };
		const records = this.heard(task.id, readLedger(this.dir(project, task.id)));
		const open = questionState(records).open;
		const missing = ids.find((id) => !open.some((each) => each.id === id));
		if (missing !== undefined) return { ok: false, error: `There is no open question ${missing.slice(0, 40)}: nothing was closed` };
		const questions = open.filter((each) => ids.includes(each.id));
		const found = userWrote(records, answer, questions, (notice) => entry.steers.get(notice)?.delivered === false);
		if (!found) {
			return { ok: false, error: `Those words were not found in what the user wrote after ${ids.join(", ")} was asked, or they already decided another question: nothing was closed. Quote them exactly. One or two words count only as their whole message or typed in the question's own topic, and never for several questions. Or wait for their answer` };
		}
		const words = clip(found.words, MAX_DISCUSSION_TEXT_CHARS);
		const closed = questions.filter((question) => {
			const asked = this.desk.settleFromChat(this.questionChat(project, task), question.id, words, found.from);
			if (asked === null) return false;
			this.countQuestion(project, task, question.id);
			this.questionClosed(project, task, question.id, asked);
			return true;
		});
		if (!closed.length) return { ok: false, error: `${ids.join(", ")} no longer waits` };
		const after = readLedger(this.dir(project, task.id));
		const held = closed.flatMap(({ id }) => (heldAnswer(after, id) ? [sourceOfQuestion(after, id)?.questionId ?? ""] : []));
		return { ok: true, text: `Closed with the user's words: ${closed.map((question) => question.id).join(", ")}.${held.map(heldText).join("")}` };
	}

	/** `manage_topic` behind what it must ask first: the event to link, and whether the linked one is over. */
	private async manageTopicAction(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, call: Extract<HarnessTopicCall, { action: "manage" }>): Promise<HarnessTopicReply> {
		const events = this.deps.topicEvents;
		let link: LedgerTopicEvent | undefined;
		if (call.event) {
			if (!call.userAction) return { ok: false, error: "event goes with action" };
			const linked = events ? await events.link(harnessOwnerTaskId(task.id), call.event) : { error: "Events cannot be waited on here" };
			if ("error" in linked) return { ok: false, error: linked.error };
			link = linked.event;
		}
		let over: LedgerTopicEvent | undefined;
		if (call.topicId && (call.close || call.next === "none" || call.next === "status" || call.userAction)) {
			const records = readLedger(this.dir(project, task.id));
			const id = topicResolver(records)(call.topicId);
			const held = linkedTopics(records).find((each) => each.topicId === id);
			const state = held && (await events?.state(held.event));
			if (state === "gone" || state === "absent") over = held?.event;
		}
		// The turn may have ended while these were asked.
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was stored" };
		const reply = this.manageTopic(project, task, runId, call, (notice) => entry.steers.get(notice)?.delivered === false, link, over);
		if (reply.ok && link) this.topicActions?.look(task.id, { project, task });
		return reply;
	}

	/** `over`: the linked event found no longer pending. Checked and written in one go. */
	private manageTopic(project: StorageProject & { id: string }, task: ConversationTask, runId: string, call: Extract<HarnessTopicCall, { action: "manage" }>, unheard: (notice: string) => boolean, link?: LedgerTopicEvent, over?: LedgerTopicEvent): HarnessTopicReply {
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const refuse = (error: string): HarnessTopicReply => ({ ok: false, error });
		const listing = (id: string): HarnessTopicReply => {
			const after = readLedger(dir);
			return { ok: true, text: topicListing(this.heard(task.id, after), id, this.discussionLive(task.id, dir, after)) };
		};
		const oneLine = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
		const title = call.title?.replace(/\s+/g, " ").trim();
		const text = call.text && withoutTopicLine(call.text).trim();
		const quote = call.quote?.trim();
		const action = call.userAction && { reason: oneLine(call.userAction.reason), where: oneLine(call.userAction.where), todo: oneLine(call.userAction.todo) };
		if (title && title.length > MAX_TOPIC_TITLE_CHARS) return refuse(`A title is limited to ${MAX_TOPIC_TITLE_CHARS} characters`);
		if (text && text.length > MAX_DISCUSSION_TEXT_CHARS) return refuse(`A message is limited to ${MAX_DISCUSSION_TEXT_CHARS} characters`);
		if (action && !Object.values(action).every((line) => line && line.length <= MAX_TOPIC_ACTION_CHARS)) return refuse(`action needs reason, where and todo, one line of up to ${MAX_TOPIC_ACTION_CHARS} characters each`);
		if (call.task !== undefined && !(Number.isInteger(call.task) && call.task > 0)) return refuse("task is the task's number on this board");
		if (call.next !== undefined && !(NEXT_PARAMETER.enum as readonly unknown[]).includes(call.next)) return refuse("next is user, agent, none or status");
		const { next: turn, quiet }: Partial<ReturnType<typeof storedNext>> = call.next ? storedNext(call.next) : {};
		if (action && (call.next !== "user" || call.close || call.mergeInto)) return refuse('action needs next "user", without close or mergeInto');
		// A call the model repeats stores nothing twice.
		const stored = records.find((record): record is Extract<LedgerRecord, { type: "topic-opened" | "topic-heard" | "topic-post" | "topic-action" }> =>
			(record.type === "topic-opened" || record.type === "topic-heard" || record.type === "topic-post" || record.type === "topic-action") && record.runId === runId && record.toolCallId === call.toolCallId);
		if (stored) return listing(topicResolver(records)(stored.id));
		// Nothing the model has not got is quoted or named.
		const heard = this.heard(task.id, records);
		// What may end a linked action: their later words, by the rule that decides a question.
		const ending = call.topicId && call.close ? namedTopic(heard, call.topicId) : undefined;
		const later = quote && ending?.action?.event ? userWrote(heard, quote, [{ at: ending.action.since, topicId: ending.id }], unheard) : null;
		// Typed in the topic, they stand there already: nothing is filed.
		const typed = !!later && !!ending?.messages.some((message) => message.id === later.from);
		const found = quote && !typed ? quotedMessage(heard, quote) : null;
		if (quote && !found && !typed) return refuse("Nothing was stored: quote is not in any message the user wrote in this chat. Copy their exact words from one message. What they typed in a topic counts only to end its linked action, after it was set");
		const writes = !!(found || text || action);
		if (call.next === "user" && !text && !action) return refuse('next "user" needs text or action: the user must see there what is asked of them');
		if (writes && !call.next && !call.close) return refuse("quote and text need next: whose turn it is, user, agent, none or status");
		const at = new Date().toISOString();
		const seq = call.task ? { taskSeq: call.task } : {};
		const next = turn ? { next: turn } : {};
		const write = (topicId: string) => {
			// The quote goes first; `next` belongs to the agent's message when there is one.
			if (found) appendLedger(dir, { type: "topic-heard", at, id: topicId, runId, toolCallId: call.toolCallId, message: found.message, text: found.text, ...(text ? {} : next) });
			if (text) appendLedger(dir, { type: "topic-post", at, id: topicId, runId, toolCallId: call.toolCallId, text, ...next, ...(quiet ? { quiet } : {}) });
			if (action) appendLedger(dir, { type: "topic-action", at, id: topicId, runId, toolCallId: call.toolCallId, ...action, ...(link ? { event: link } : {}) });
		};
		let id: string;
		if (!call.topicId) {
			if (call.mergeInto) return refuse("mergeInto needs a topicId");
			if (call.close) return refuse("Not started: a topic is not born closed. For a complete answer leave close out and set next none");
			if (quiet) return refuse('Not started: a bare "done" or "started" needs no new topic');
			if (!title || !writes) return refuse("A new topic needs a title, next, and text, quote or action");
			if (turn === "none" && !text) return refuse('Not started: next "none" needs text');
			id = newDiscussionId(records, randomUUID);
			appendLedger(dir, { type: "topic-opened", at, id, title, ...seq, runId, toolCallId: call.toolCallId });
			write(id);
		} else {
			const topic = namedTopic(heard, call.topicId);
			if (!topic) return refuse(`There is no topic "${call.topicId.slice(0, 40)}"`);
			id = topic.id;
			if (call.mergeInto) {
				if (quote || text || title || call.close || call.next) return refuse("mergeInto goes without quote, text, title, close and next");
				const target = namedTopic(heard, call.mergeInto);
				if (!target) return refuse(`There is no topic "${call.mergeInto.slice(0, 40)}"`);
				if (target.id === id) return refuse("A topic cannot be merged into itself");
				const clash = otherTask(target, topic.taskSeq) ?? otherTask(target, call.task) ?? otherTask(topic, call.task);
				if (clash) return refuse(`Not merged: ${clash}: topics of different tasks stay apart`);
				// A topic holds one action: the other would be dropped unseen.
				if (topic.action && target.action) return refuse("Not merged: both hold an open action");
				appendLedger(dir, { type: "topic-merged", at, id, into: target.id });
				id = target.id;
			} else {
				if (call.next && !writes && !call.close) return refuse("next goes with quote, text or action");
				// While the request is there, only a close with their later words ends it: no new action or next "none" does.
				const held = topic.action?.event;
				const ends = call.close || turn === "none" || (!!action && !(held && link && sameEvent(held, link)));
				if (held && ends && !sameEvent(held, over) && !later) {
					return refuse(`Not changed: still pending, the user does it in ${topic.action?.where}. Only close ends it, with a quote of what they wrote after it was set (not used for a decision; one or two words only as a whole message or typed here); a new action comes after. Or they close the topic`);
				}
				// An open question is about the topic's task: it takes no other meanwhile.
				const clash = questionState(records).open.some((question) => question.topicId === id) ? otherTask(topic, call.task) : null;
				if (clash) return refuse(`Not changed: ${clash}, and a question in it is open`);
				const waits = call.close ? unansweredQuestionOrMessage(records, topic) : turn === "none" ? owedAnswer(records, topic.id) ?? unansweredMessage(topic) : null;
				if (waits) return refuse(`Not closed: ${waits}`);
				if (topic.messages.length + Number(!!found) + Number(!!text) > MAX_DISCUSSION_MESSAGES * 2) return refuse("This topic is full: start a new one");
				write(id);
				// The matter goes on: in a closed topic it would stay hidden among the done ones.
				if (writes && topic.resolvedAt && !call.close && turn !== "none") appendLedger(dir, { type: "discussion-resolved", at, id, resolved: false });
				// Closed with news in it, it is the agent's close even over the user's: else the news is folded away unread.
				if (call.close && (!topic.resolvedAt || text)) appendLedger(dir, { type: "discussion-resolved", at, id, resolved: true, by: "agent" });
			}
			if (title || call.task) appendLedger(dir, { type: "topic-named", at, id, ...(title ? { title } : {}), ...seq });
		}
		this.pushDiscussions(project, task);
		if (call.mergeInto) this.pushQuestions(project, task);
		return listing(id);
	}

	/** Appends what files `reply` of run `runId` in its topic (`reply-filing.ts`), once. False: not done, still to file. */
	private appendReply(project: StorageProject & { id: string }, task: ConversationTask, runId: string, reply: Reply, pending?: ReadonlySet<string>): boolean {
		try {
			if (this.runState(project, task).newerVersion) return false;
			const dir = this.dir(project, task.id);
			const filed = replyRecords(readLedger(dir), runId, reply, new Date().toISOString(), pending);
			for (const record of filed) appendLedger(dir, record);
			if (filed.length) {
				this.pushDiscussions(project, task);
				this.topicActions?.look(task.id, { project, task });
			}
			return true;
		} catch (error) {
			log.warn("Could not file a reply in its topic", { taskId: task.id.slice(0, 8), error: String(error) });
			return false;
		}
	}

	/** A whole reply pi just stored: filed at once with a usable line, else kept for the run's end. */
	private fileStored(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, reply: { entryId: string; text: string; cut?: true }): void {
		const records = readLedger(this.dir(project, task.id));
		if (!runStartOf(records, runId)?.matters || !withoutTopicLine(reply.text, reply.cut).trim()) return;
		if (matterAsk(records, reply.text, reply.cut)) entry.unlined = reply;
		else if (!this.appendReply(project, task, runId, reply, undelivered(entry))) entry.unfiled = true;
	}

	/** Files the reply still without a line, by what the model answered or in a topic of dev3's own. Does nothing with none. */
	private fileUnlined(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, answer?: string): void {
		const { unlined } = entry;
		entry.unlined = undefined;
		if (unlined && !this.appendReply(project, task, runId, { ...unlined, answer }, undelivered(entry))) entry.unfiled = true;
	}

	/** The run ended by itself. Never throws. */
	private closeReplies(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn): void {
		const { runId } = entry;
		try {
			const dir = this.dir(project, task.id);
			if (!runId || this.runState(project, task).newerVersion || !runStartOf(readLedger(dir), runId)?.matters) return;
			// One reply not filed leaves the whole run to recovery.
			this.fileUnlined(project, task, entry, runId);
			if (entry.unfiled) return;
			appendLedger(dir, { type: "reply-filed", runId, at: new Date().toISOString() });
		} catch (error) {
			log.warn("Could not mark a run's replies filed", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}

	/** After a crash: files the replies of each run that left none filed, from the stored messages. At boot or before a send. */
	private async fileReplies(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const dir = this.dir(project, task.id);
		try {
			const records = readLedger(dir);
			const due = unfiledRuns(records);
			if (!due.length || this.runState(project, task).newerVersion) return;
			const file = findHarnessSessionFile(dir, harnessSessionId(task.id, records));
			for (const run of due) {
				// Without its run-end a run another dev3 holds may still be writing.
				if (!run.ended && runLockLive(dir)) continue;
				const replies = file ? storedReplies(await readEntriesBetween(file, run.from, run.to)) : [];
				const done = replies.map((reply) => this.appendReply(project, task, run.runId, reply));
				if (done.every(Boolean)) appendLedger(dir, { type: "reply-filed", runId: run.runId, at: new Date().toISOString() });
			}
		} catch (error) {
			log.warn("Could not read back a chat's replies", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}

	/** A linked request is over: dev3 closes its topic. Read again, for another dev3 or the user may have got there first. */
	private closeDoneTopic(project: StorageProject & { id: string }, task: ConversationTask, { topicId, event }: LinkedTopic): void {
		if (this.runState(project, task).newerVersion) return;
		const dir = this.dir(project, task.id);
		const thread = discussionThreads(readLedger(dir)).find((each) => each.id === topicId);
		// The user's unanswered message holds it: the agent's reply there looks again.
		if (!thread?.action?.event || !sameEvent(event, thread.action.event) || unansweredMessage(thread)) return;
		appendLedger(dir, { type: "discussion-resolved", at: new Date().toISOString(), id: topicId, resolved: true, by: "dev3", event });
		this.discussionChanged(project, task);
	}

	private discussionChanged(project: StorageProject & { id: string }, task: ConversationTask): void {
		this.pushDiscussions(project, task);
		void this.deliverNotices(project, task);
	}

	/** The thread `id` names, when the agent has read a message of it: only that one takes an answer. `read`: what the answer settles. */
	private answerable(dir: string, entry: TaskTurn, id: string): { thread: DiscussionThread; read: string[]; pending: Set<string> } | null {
		const records = readLedger(dir);
		const pending = undelivered(entry);
		const thread = threadOf(records, id);
		const read = thread && unansweredRead(records, thread, pending);
		return thread && read ? { thread, read, pending } : null;
	}

	/**
	 * The running turn's `reply_in_discussion`. The thread must be one of this conversation's that the agent has read: an id
	 * from another chat, or one it made up, is refused. `done` ends a turn whose main conversation is owed nothing.
	 */
	private async onDiscussion(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, runId: string, call: HarnessDiscussionCall): Promise<HarnessDiscussionReply> {
		if (entry.stoppedBy || entry.closed || this.turns.get(task.id) !== entry) return { ok: false, error: "The turn is ending: nothing was answered" };
		let text: string;
		try {
			text = checkedDiscussionText(typeof call.text === "string" ? withoutTopicLine(call.text) : call.text);
		} catch (error) {
			return { ok: false, error: String((error as Error).message) };
		}
		if (entry.topics && !(NEXT_PARAMETER.enum as readonly unknown[]).includes(call.next)) return { ok: false, error: "next is required: user, agent, none or status" };
		const { next, quiet }: Partial<ReturnType<typeof storedNext>> = entry.topics && call.next ? storedNext(call.next) : {};
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		const found = this.answerable(dir, entry, String(call.discussionId));
		if (!found) return { ok: false, error: `There is no discussion "${String(call.discussionId).slice(0, 40)}" in this conversation. Use the id dev3's message named` };
		const { thread, read, pending } = found;
		// The schema stays as the turn began; what the user sees is asked now.
		const shown = this.deps.hasTopics?.(task) ?? false;
		const seen = !!thread.anchor || shown;
		// Owed to the chat: nothing ends the turn before a reply there.
		if (!seen) entry.replied = false;
		if (!records.some((record) => record.type === "discussion-replied" && record.runId === runId && record.toolCallId === call.toolCallId)) {
			if (thread.messages.length >= MAX_DISCUSSION_MESSAGES * 2) return { ok: false, error: "This discussion is full: write to the user in the main conversation" };
			const at = new Date().toISOString();
			appendLedger(dir, { type: "discussion-replied", at, id: thread.id, runId, toolCallId: call.toolCallId, text, answers: read, ...(next ? { next } : {}), ...(quiet ? { quiet } : {}) });
			// Closed while the turn was answering, a matter that goes on opens again, as with manage_topic.
			if (entry.topics && thread.resolvedAt && next !== "none") appendLedger(dir, { type: "discussion-resolved", at, id: thread.id, resolved: false });
			this.pushDiscussions(project, task);
			// The answer may be all that held dev3's close of a linked topic.
			this.topicActions?.look(task.id, { project, task });
		}
		entry.previews?.accepted(call.toolCallId);
		const after = readLedger(dir);
		const left = leftToAnswer(after, runId, pending).filter((id) => !call.rest?.includes(id));
		const only = (entry.replied ?? this.discussionsOnly(dir, after, runId, shown)) && [...entry.steers.values()].every((steer) => steer.delivered || steer.recalled);
		// An answer owed in any topic keeps the run: another reply of the same batch may have just named it.
		const done = only && left.length === 0 && !call.moreWork && !heldAnswers(after).length;
		const more = left.length ? ` Still to answer: ${left.join(", ")}.` : done ? "" : " Go on with the rest of your work, if any is left.";
		const action = next === "none" ? threadOf(after, thread.id)?.action : undefined;
		const stays = action?.event ? ` The topic stays with the user: its action (${action.where}) is still open, and next "none" does not end it.` : "";
		const owed = next === "none" ? owedAnswer(after, thread.id) : null;
		const waits = owed ? ` The topic still waits for you: ${owed}.` : "";
		const told = seen
			? `The user sees your answer in discussion ${thread.id}.${more} Do not repeat it in the main conversation.${stays}${waits}`
			: `Your answer is recorded in discussion ${thread.id}.${more} The user does not see that topic now: give the answer in your main reply too.${stays}${waits}`;
		return { ok: true, done, text: told };
	}

	private outstandingNotices(project: StorageProject & { id: string }, task: ConversationTask): AgentNotice[] {
		const claimed = this.claimed.get(task.id);
		const questions = this.desk.outstanding(this.questionChat(project, task), () => this.sessionFile(project, task.id))
			.map((notice): AgentNotice => ({ notice: notice.notice, kind: notice.kind, part: noticePart(notice), text: (idle) => noticeText(notice, idle) }));
		const entry = this.turns.get(task.id);
		// The running turn keeps the rule it started with: the tool its notice names must be there.
		const topics = entry ? !!entry.topics : (this.deps.hasTopics?.(task) ?? false);
		const discussions = discussionNotices(readLedger(this.dir(project, task.id)), topics)
			.map((notice): AgentNotice => ({ notice: notice.notice, kind: "discussion", part: notice.part, text: () => notice.text }));
		const dir = this.dir(project, task.id);
		const { notices, waits } = subagentState(readLedger(dir));
		const subagents = notices.flatMap((notice) => this.subagentNotice(task.id, dir, notice) ?? []);
		const choosing = this.subagents.choosing(task.id);
		const waiting = waits.flatMap(({ notice, again, child: { id, handle, label } }): AgentNotice[] => {
			const asks = choosing.get(id);
			if (!asks) return [];
			const minutes = again && Math.max(1, Math.round(((this.deps.now?.() ?? Date.now()) - asks.since) / 60_000));
			return [{ notice, kind: "subagent-waits", part: { kind: "subagent-waits", subagentId: id, handle, label: visibleSummary(label), ...(again ? { again } : {}) }, text: () => subagentWaitsNotice(handle, label, { why: asks.why, ...(minutes ? { minutes } : {}) }) }];
		});
		// What still runs is said once, with the last of them.
		const commands = commandState(readLedger(dir)).notices.map((command, i, all): AgentNotice => ({
			notice: command.end.notice, kind: "command", quiet: command.end.quiet, part: commandPart(dir, command),
			text: () => commandNotice(command, readCommandOutput(dir, command.id), i < all.length - 1 ? [] : commandState(readLedger(dir)).commands.filter((each) => !each.end)),
		}));
		const due = this.commands.reminder(task.id);
		const reminders = due && !toldNotices(currentConversation(readLedger(dir))).has(due.notice)
			? [{ notice: due.notice, kind: "commands-running" as const, part: { kind: "commands-running" as const, commands: due.commands }, text: () => runningNotice(due.commands) }] : [];
		return [...questions, ...discussions, ...waiting, ...subagents, ...commands, ...reminders].filter((notice) => !claimed?.has(notice.notice));
	}

	/** Brings what the agent has not heard about its questions, discussions and subagents to it: into the running turn, or as the turn that wakes it. */
	private async deliverNotices(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		try {
			if (this.turns.has(task.id)) await this.steerNotices(project, task);
			else await this.drain(project, task, { respectHold: true });
		} catch (error) {
			log.warn("Could not deliver a notice; it goes with the next turn", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}

	private async steerNotices(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const entry = this.turns.get(task.id);
		if (!entry || !this.steersNow(project, task, entry)) return;
		let due = this.outstandingNotices(project, task);
		let idle: number | null = null;
		if (due.some((notice) => notice.kind === "timeout")) {
			idle = await this.desk.idleSeconds();
			due = this.outstandingNotices(project, task);
		}
		const dir = this.dir(project, task.id);
		// Results are long, and pi takes every waiting steer at once: one step's share, the rest as pi takes these.
		let results = [...entry.steers.values()].reduce((sum, steer) => sum + (!steer.delivered && steer.parts?.some((part) => isResult(part.kind)) ? steer.typed.length : 0), 0);
		for (const notice of due) {
			const sent = notice.text(idle);
			if (isResult(notice.kind)) {
				if (results > 0 && results + sent.length > MAX_INBOX_MESSAGE_CHARS) continue;
				results += sent.length;
			}
			if (entry.window && overContextWindow(sent.length, entry.window.contextWindow)) continue;
			const { part } = notice;
			const message = fileNotice(dir, notice.notice, sent, part);
			if (!this.handSteer(project, task, entry, message, { delivered: false, typed: message.text, parts: [part], images: 0, pastes: 0, notice: true, ...(usersOwn(notice) ? { users: true as const } : {}), ...(notice.spend ? { spend: notice.spend } : {}) })) return;
		}
	}

	/** The notices that may start a turn: the user's own words always, a timeout or a result only while nothing holds the conversation. */
	private wakingNotices(project: StorageProject & { id: string }, task: ConversationTask, answersOnly: boolean): AgentNotice[] {
		const records = readLedger(this.dir(project, task.id));
		return this.outstandingNotices(project, task).filter((notice) => (usersOwn(notice) || ((notice.kind === "timeout" || notice.kind === "subagent-waits" || notice.kind === "commands-running" || (isResult(notice.kind) && !notice.quiet)) && !answersOnly)) && !noticeRefused(records, notice.notice));
	}

	/**
	 * Sends the notices that may start a turn as one of their own, ahead of the queue. A dismissal alone never starts one.
	 */
	private async sendNotices(project: StorageProject & { id: string }, task: ConversationTask, answersOnly: boolean, quiet: boolean): Promise<"stop" | "none" | "refused"> {
		const dir = this.dir(project, task.id);
		const ready = () => this.wakingNotices(project, task, answersOnly);
		const ids = { projectId: project.id, taskId: task.id };
		const live = await this.deps.liveTask(ids).catch(() => null);
		const idle = ready().some((notice) => notice.kind === "timeout") ? await this.desk.idleSeconds() : null;
		// A turn here, or another dev3's on this chat: whichever host ends it sends them.
		if (!live?.worktreePath || this.closing.has(task.id) || this.turns.has(task.id) || runLockLive(dir)) return "stop";
		if (this.runState(project, live).newerVersion) return "stop";
		const batch = inboxBatch(ready().map((notice) => fileNotice(dir, notice.notice, notice.text(idle), notice.part)), MAX_MESSAGE_CHARS, { maxTrafficChars: MAX_INBOX_MESSAGE_CHARS });
		if (batch.length === 0) return "none";
		const inboxIds = batch.map((message) => message.id);
		const claimed = this.claimed.get(live.id) ?? new Set<string>();
		this.claimed.set(live.id, claimed);
		for (const id of inboxIds) claimed.add(id);
		const parts = batchParts(batch, readInboxLog(dir));
		// A chat that cannot send now would tell the user so with every reminder.
		const silent = quiet || remindsOnly(parts);
		try {
			await this.send(project, live, inboxPrompt(batch), { inboxIds, parts, quiet: silent });
			return "stop";
		} catch (error) {
			if (error instanceof RestartSealedError) this.drainAfterRestart(project, task);
			else if (!(error instanceof HarnessTaskBusyError || error instanceof HarnessInboxTakenError || error instanceof HarnessApprovalHeldError || error instanceof HarnessPaymentQuestionError) && !silent) {
				const reason = String((error as Error)?.message ?? error);
				this.board(ids, (target) => this.deps.turnStatus(target, { kind: "ended", outcome: "error", error: reason }));
			}
			// Too long for this model's window: the queue behind it still goes.
			return error instanceof HarnessWindowRefusalError ? "refused" : "stop";
		} finally {
			for (const id of inboxIds) claimed.delete(id);
			if (claimed.size === 0) this.claimed.delete(live.id);
		}
	}

	/**
	 * The user's decision on the parked batch (H4b-2a), bound to when it parked and its hashes, never to an id the
	 * model's provider chose (review 2577 W4). Run needs a batch that has not expired and that the card could show in
	 * full (W5); the worker then checks the calls against their hashes before any runs.
	 */
	async decide(project: StorageProject & { id: string }, task: ConversationTask, binding: HarnessApprovalBinding, run: boolean): Promise<{ decided: boolean }> {
		this.assertEnabled();
		const running = this.turns.get(task.id);
		if (this.subagents.decide(task.id, binding, run) || (running && this.decideLive(running, binding, run))) {
			// Every open view drops the card now: the one answer is spent.
			this.pushApproval(project, task);
			return { decided: true };
		}
		if (running) return { decided: false };
		const view = await this.approvalView(project, task, readLedger(this.dir(project, task.id)));
		if (!view || !sameBatch(view, binding)) return { decided: false };
		if (run && (view.expired || !view.reviewable)) return { decided: false };
		try {
			await this.send(project, task, run ? APPROVED_PROMPT : DENIED_PROMPT, { approval: { run, binding } });
			return { decided: true };
		} catch (error) {
			if (error instanceof HarnessTaskBusyError || error instanceof HarnessApprovalStaleError) return { decided: false };
			throw error;
		}
	}

	/**
	 * The user's answer to the running turn's live confirm (H4b-2b): bound to the batch it showed, by the same rule
	 * as a parked one, and sent at most once. The worker checks the hashes again and ignores an answer that comes
	 * after the batch parked, so a late Run never runs anything: the parked card asks again.
	 */
	private decideLive(entry: TaskTurn, binding: HarnessApprovalBinding, run: boolean): boolean {
		const live = entry.live;
		if (!live || !entry.runId || !entry.worker || !answers(live, binding, run)) return false;
		live.answered = true;
		entry.worker.answerConfirm(entry.runId, { confirmId: live.confirmId, argsHashes: binding.argsHashes, run });
		return true;
	}

	/** The turn's live confirm opened or closed: the view and the card follow it. */
	private onConfirm(project: StorageProject & { id: string }, task: ConversationTask, entry: TaskTurn, message: HarnessConfirmMessage): void {
		if (!entry.runId) return;
		if (message.type === "confirm") {
			entry.live = liveApproval(message, this.deps.now?.() ?? Date.now(), this.liveConfirmMs);
			this.pushApproval(project, task);
			entry.stats?.tracker.waiting(true);
			entry.stats?.push.now();
			const reason = approvalSummary(entry.live.approval.calls) ?? "";
			this.board({ projectId: project.id, taskId: task.id }, (target) => this.deps.turnStatus(target, { kind: "confirm", approval: reason }));
			return;
		}
		if (entry.live?.confirmId !== message.confirmId) return;
		entry.live = null;
		this.pushApproval(project, task);
		this.trackWait(task.id, entry);
		// A parked batch ends the turn, whose end moves the card; an answer lets the turn go on.
		if (message.outcome !== "parked") this.boardWorks(project, task);
	}

	/** What waits for the user's Run or Don't run and can still run; null when nothing does. */
	async openApproval(project: StorageProject & { id: string }, task: ConversationTask): Promise<HarnessApproval | null> {
		const now = this.askingNow(task.id);
		if (now || this.turns.has(task.id) || this.runState(project, task).newerVersion) return this.readable(project, task, now?.approval ?? null);
		const parked = await this.approvalView(project, task, readLedger(this.dir(project, task.id)));
		return parked && !parked.expired ? this.readable(project, task, parked) : null;
	}

	/** The parked batch as its card shows it: every call in full, as the session stored it, or null where it cannot be. */
	private async approvalView(project: StorageProject, task: ConversationTask, ledger: readonly LedgerRecord[]): Promise<HarnessApproval | null> {
		const parked = pendingApproval(ledger);
		if (!parked) return null;
		const first = parked.calls[0]?.toolCallId;
		const stored = first ? await readStoredToolCalls(this.dir(project, task.id), harnessSessionId(task.id, ledger), first).catch(() => null) : null;
		const calls: HarnessApprovalCall[] = parked.calls.map((call) => {
			const found = stored?.find((each) => each.id === call.toolCallId && each.name === call.name && argsHash(each.arguments) === call.argsHash);
			return { ...call, summary: visibleSummary(call.summary), ...(found ? approvalWords(found) : { detail: null }) };
		});
		return { calls, parkedAt: parked.parkedAt, expired: await this.approvalExpiry(parked, task), reviewable: calls.length > 0 && calls.every((call) => call.detail !== null) };
	}

	/** Why a parked batch can no longer run: a day passed, or the worktree or its commit is not the one it parked on. */
	private async approvalExpiry(parked: HarnessParked & { parkedAt: string }, task: ConversationTask): Promise<HarnessApproval["expired"]> {
		const age = (this.deps.now?.() ?? Date.now()) - Date.parse(parked.parkedAt);
		if (!(age >= 0 && age <= APPROVAL_TTL_MS)) return "age";
		if (!parked.head || !task.worktreePath || task.worktreePath !== parked.worktree || !this.deps.headSha) return "head";
		const head = await this.deps.headSha(task.worktreePath).catch(() => null);
		return head === parked.head ? null : "head";
	}

	/**
	 * What the next turn tells the agent about the parked batch, decided under the task's lock (review 2577 N1). The
	 * approval's own buttons decide only the batch they name; queued messages never decide one that still waits; any
	 * other message the user sends declines it.
	 */
	private async turnDecision(
		task: ConversationTask,
		records: readonly LedgerRecord[],
		inbox: boolean,
		approval?: { run: boolean; binding: HarnessApprovalBinding },
	): Promise<HarnessTurnDecision | undefined> {
		const parked = pendingApproval(records);
		if (approval && !(parked && sameBatch(parked, approval.binding))) throw new HarnessApprovalStaleError();
		if (!parked) return undefined;
		const expired = await this.approvalExpiry(parked, task);
		if (inbox && !expired) throw new HarnessApprovalHeldError();
		return { decision: expired ? "expired" : approval ? (approval.run ? "run" : "deny") : "replaced", calls: parked.calls };
	}

	/** Only boot and the just-ended worker ask for automatic recovery. Opening a chat never does. */
	async retry(project: StorageProject & { id: string }, task: ConversationTask, expected: string, automatic = false, previous?: TaskTurn, model?: HarnessModelRef): Promise<boolean> {
		this.assertEnabled();
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		if (this.turns.get(task.id) !== previous || this.closing.has(task.id) || latestRun(records)?.start.runId !== expected || runLockLive(dir) || this.runState(project, task).newerVersion) return false;
		const { messages } = await readHarnessTranscript(dir, harnessSessionId(task.id, records));
		if (!automatic && longRetryPlan(records, messages)) return this.goOn(project, task, expected, true);
		if (automatic && task.foreignCode) return false;
		const sessionFile = automatic ? findHarnessSessionFile(dir, harnessSessionId(task.id, records)) : null;
		const target = recoveryFor(dir, records, messages, sessionFile);
		if (!target || (!target.plan.continuation && target.view.action !== "retry") || (automatic && !target.plan.automatic)) return false;
		const { entryId, checkpoint } = target.plan;
		const { input } = target;
		if (!input && (!entryId || (checkpoint && !target.plan.untouched))) return false;
		const live = await this.deps.liveTask({ projectId: project.id, taskId: task.id });
		if (!live?.worktreePath || live.id !== task.id || (automatic && live.foreignCode) || this.closing.has(task.id) || this.turns.get(task.id) !== previous || previous?.stoppedBy || (previous?.steers.size && !target.plan.continuation)) return false;
		if (latestRun(readLedger(dir))?.start.runId !== expected) return false;
		// Transfer the in-process reservation straight to send (it claims synchronously). The disk lock arbitrates other hosts.
		if (previous) this.turns.delete(task.id);
		// A legacy user message is already in the session. The worker checks its entry id before continuing.
		// A crash took many chats at once: they must not all come back in one moment.
		const later = automatic && target.view.reason !== "provider" ? this.resumes.next() : 0;
		await this.send(project, live, input?.text ?? "", { ...input, ...(model ? { retryModel: model } : {}), retry: { ...target.plan, automatic, ...(later && target.plan.due ? { due: target.plan.due + later } : {}) } });
		return true;
	}

	/** The account to sign in to AWS for, while `runId` is the chat's newest run and ended because its AWS session had. */
	awsSignInAccount(project: StorageProject, task: ConversationTask, runId: string): string | null {
		const run = latestRun(readLedger(this.dir(project, task.id)));
		return run?.start.runId === runId && run.end?.failure?.session === "aws-sso" && !run.end.stoppedBy ? (run.start.route?.accountId ?? null) : null;
	}

	/** One try at the run that failed, from what its session holds. `early`: the next wait begins at the first step again. */
	private async goOn(project: StorageProject & { id: string }, task: ConversationTask, runId: string, early: boolean): Promise<boolean> {
		const dir = this.dir(project, task.id);
		const stands = () => !this.turns.has(task.id) && !this.closing.has(task.id) && latestRun(readLedger(dir))?.start.runId === runId && !runLockLive(dir);
		if (!stands() || this.runState(project, task).newerVersion) return false;
		const records = readLedger(dir);
		const plan = longRetryPlan(records, (await readHarnessTranscript(dir, harnessSessionId(task.id, records))).messages);
		if (!plan) return false;
		// Asleep, finished or deleted: the wait stays in the ledger, and goes on once the task runs again.
		const live = await this.deps.liveTask({ projectId: project.id, taskId: task.id });
		if (!live?.worktreePath || !stands()) return false;
		await this.send(project, live, "", { goOn: { ...plan, attempt: early ? 0 : openRetryWait(records)?.attempt ?? 0 } });
		return true;
	}

	/** The run ended on something that passes: dev3 goes on with it later. False when it did not, and the user decides. */
	private async waitToGoOn(project: StorageProject & { id: string }, task: ConversationTask, runId: string): Promise<boolean> {
		const dir = this.dir(project, task.id);
		const records = readLedger(dir);
		if (latestRun(records)?.start.runId !== runId || this.closing.has(task.id)) return false;
		const plan = longRetryPlan(records, (await readHarnessTranscript(dir, harnessSessionId(task.id, records))).messages);
		if (!plan || plan.afterSignIn) return false;
		const { attempt, notBefore } = plan;
		const spent = await this.spentSubscription(project, task, plan);
		// A failed send may have been waited out meanwhile.
		if (latestRun(readLedger(dir))?.start.runId !== runId || this.closing.has(task.id)) return false;
		appendLedger(dir, { type: "retry-wait", runId, at: new Date().toISOString(), attempt, due: spent?.due ?? longRetryDue(attempt, Date.now(), notBefore), ...(spent ? { limit: spent.limit } : notBefore ? { notBefore } : {}) });
		this.longRetries.delete(task.id);
		this.resumeRetryWait(project, task);
		return true;
	}

	/** When a chat whose subscription is spent goes on: at once where Auto has another one, else as the first opens; picked by hand, as that one does. */
	private async spentSubscription(project: StorageProject & { id: string }, task: ConversationTask, plan: LongRetryPlan): Promise<{ due: number; limit: "auto" | "picked" } | null> {
		const { subscriptions, noteLimit } = this.deps;
		const run = latestRun(readLedger(this.dir(project, task.id)));
		const { route, at } = run?.start ?? {};
		const kind = run?.end?.failure?.kind;
		if (!subscriptions || !route?.model || (!plan.limit && kind !== "rate-limit")) return null;
		const { model } = route;
		const until = plan.notBefore ?? null;
		if (plan.limit) noteLimit?.(route.accountId, model.provider, until, Date.parse(at ?? ""));
		const taken = await subscriptions.take({ projectId: project.id, taskId: task.id }, { model, thinkingLevel: route.thinkingLevel }).catch(() => null);
		if (!taken) return null;
		const limit = taken.entry.mode === "auto" ? "auto" : "picked";
		if (!taken.ok) return taken.waits ? { limit, due: taken.until ?? Date.now() + LIMIT_RECHECK_MS } : null;
		if (taken.accountId !== route.accountId) return { limit, due: Date.now() };
		return plan.limit ? { limit, due: until ?? Date.now() + LIMIT_UNKNOWN_MS } : null;
	}

	/** The chat's wait, if it is in one, with this dev3's clock on it: after a restart or a hibernation only the ledger knows. */
	resumeRetryWait(project: StorageProject & { id: string }, task: ConversationTask): Extract<LedgerRecord, { type: "retry-wait" }> | null {
		const wait = openRetryWait(readLedger(this.dir(project, task.id)));
		if (!wait || this.longRetries.has(task.id)) return wait;
		this.setRetryClock(project, task, wait);
		return wait;
	}

	private setRetryClock(project: StorageProject & { id: string }, task: ConversationTask, wait: { runId: string; due: number; notBefore?: number; limit?: "auto" | "picked" }): void {
		// Auto may find another subscription open before the one it waits for.
		const due = wait.limit === "auto" ? Math.min(wait.due, Date.now() + LIMIT_RECHECK_MS) : wait.due;
		this.longRetries.set(task.id, { ...wait, due, ...(wait.limit ? { notBefore: due } : {}) }, (early) => {
			this.goOn(project, task, wait.runId, early).catch((error) => {
				// A restart is on its way: this dev3 tries again if it does not come, the next one reads the ledger.
				if (error instanceof RestartSealedError) return this.setRetryClock(project, task, { ...wait, due: Date.now() + 30_000 });
				if (error instanceof HarnessTaskBusyError) return;
				if (error instanceof HarnessLimitWaitError) return this.setRetryClock(project, task, { ...wait, limit: "auto", due: error.until ?? Date.now() + LIMIT_RECHECK_MS });
				const reason = String((error as Error)?.message ?? error);
				log.warn("A chat's long retry could not be sent", { taskId: task.id.slice(0, 8), error: reason });
				this.endRetryWait(project, task, wait.runId, "dev3", error instanceof HarnessPaymentQuestionError ? null : { kind: "ended", outcome: "error", error: reason });
			});
		});
	}

	private endRetryWait(project: StorageProject & { id: string }, task: ConversationTask, runId: string, by: "user" | "dev3", change: HarnessTurnChange | null): boolean {
		const dir = this.dir(project, task.id);
		if (this.turns.has(task.id) || openRetryWait(readLedger(dir))?.runId !== runId) return false;
		appendLedger(dir, { type: "retry-wait-over", runId, at: new Date().toISOString(), by });
		this.longRetries.delete(task.id);
		if (change) this.board({ projectId: project.id, taskId: task.id }, (ids) => this.deps.turnStatus(ids, change));
		this.deps.push({ projectId: project.id, taskId: task.id, runId: "", kind: "retry-wait" });
		this.pushQueued(project, task);
		return true;
	}

	/** The user's Stop trying: the failed reply is theirs again. False once a try has begun or the wait is another run's. */
	stopRetryWait(project: StorageProject & { id: string }, task: ConversationTask, runId: string): boolean {
		this.assertEnabled();
		// As the Stop of a running turn: the card moves on, and nobody is told of what they just did.
		return this.endRetryWait(project, task, runId, "user", { kind: "ended", outcome: "aborted" });
	}

	/** Refresh the same shell and task environment as a turn, without starting a worker or persisting credentials. */
	private async recoverCommands(project: StorageProject & { id: string }, task: ConversationTask): Promise<void> {
		const chat = this.commandChat(project, task);
		const dead = this.commands.dead(chat);
		if (!dead.length) return;
		if (!this.commands.hasHandoff(this.deps.dev3Home, chat, dead)) return this.commands.reconcile(chat);
		const ids = { projectId: project.id, taskId: task.id };
		const allowed = (live: ConversationTask | null) => live && live.id === task.id && live.worktreePath === task.worktreePath &&
			live.accountId === task.accountId && !live.foreignCode && this.mode(live) === DEV3_MODE_NEVER_ASK;
		let env: Record<string, string> | undefined;
		try {
			if (allowed(task) && task.accountId && task.worktreePath && isOwnHarnessEnabled()) {
				const [account, context] = await Promise.all([this.deps.account(task.accountId), this.deps.turnContext?.(ids)]);
				const shell = harnessWorkerEnv(process.env, undefined, account.agentDir);
				for (const key of piOnlyEnvKeys(account.env)) delete shell[key];
				const bin = join(account.agentDir, "bin");
				if (!shell.PATH?.split(delimiter).includes(bin)) shell.PATH = [bin, shell.PATH].filter(Boolean).join(delimiter);
				if (allowed(await this.deps.liveTask(ids))) env = { ...shell, ...harnessToolEnv(process.env), DEV3_TASK_ID: task.id, ...context?.taskEnv };
			}
		} catch {
			log.warn("Could not restore a command's environment", { taskId: task.id.slice(0, 8) });
		}
		if (this.closing.has(task.id) || this.gate.isSealed()) return;
		const acquired = acquireRunLock(chat.dir, randomUUID());
		if (!acquired.ok) return;
		try {
			const launch = env && task.worktreePath && task.accountId && isOwnHarnessEnabled() && !this.runState(project, task).newerVersion
				? { cwd: task.worktreePath, accountId: task.accountId, env } : undefined;
			this.commands.resume(this.deps.dev3Home, chat, launch);
			this.commands.reconcile(chat);
		} finally {
			acquired.lock.release();
		}
	}

	async recoverAtBoot(project: StorageProject & { id: string }, task: ConversationTask): Promise<boolean> {
		// Before anything runs again: an overdue wait is over once, and one with time left keeps it.
		this.reconcileQuestions(project, task);
		await this.subagents.reconcile(this.subagentChat(project, task));
		await this.recoverCommands(project, task);
		await this.startHeldSubagents(project, task).catch((error) => log.warn("The subagents of the last dev3 did not go on", { taskId: task.id.slice(0, 8), error: String(error) }));
		const dir = this.dir(project, task.id);
		const latest = latestRun(readLedger(dir));
		if (latest?.planned) {
			if (this.turns.has(task.id) || this.closing.has(task.id) || runLockLive(dir) || this.runState(project, task).newerVersion) return false;
			try {
				if (latest.start.runId !== latest.planned.point?.runId) throw new Error("Invalid restart run");
				await this.send(project, task, "", { planned: latest.planned.point });
				return true;
			} catch (error) {
				if (error instanceof HarnessTaskBusyError || error instanceof RestartSealedError || error instanceof HarnessPaymentQuestionError) return false;
				// A changed account, approval mode, worktree or history needs the user. What only fails to resume in place goes on by itself (`plannedResume`).
				log.warn("A planned restart was refused", { taskId: task.id.slice(0, 8), runId: latest.start.runId.slice(0, 8), error: String((error as Error)?.message ?? error) });
				const acquired = acquireRunLock(dir, randomUUID());
				if (!acquired.ok) return false;
				const failure = "The planned restart could not be verified. Review this chat before continuing.";
				try {
					const run = latestRun(readLedger(dir));
					if (!run?.planned || run.start.runId !== latest.start.runId) return false;
					appendLedger(dir, {
						type: "run-end", runId: run.start.runId, at: new Date().toISOString(), outcome: "error",
						error: failure,
						piVersion: run.start.piVersion ?? "", steersUndelivered: Array.isArray(run.planned.point?.steers) ? run.planned.point.steers : [],
					});
				} finally { acquired.lock.release(); }
				this.board({ projectId: project.id, taskId: task.id }, ids => this.deps.turnStatus(ids, { kind: "ended", outcome: "error", error: "Review this chat before continuing after restart" }));
				// A chat opened before this still waits for the run to go on.
				this.deps.push({ projectId: project.id, taskId: task.id, runId: latest.start.runId, kind: "turn-ended", outcome: "error", error: failure });
				this.pushQueued(project, task);
				return false;
			}
		}
		if (latest && !latest.end && (latest.steers.length || latest.start.inbox?.length) && !this.turns.has(task.id)) {
			const acquired = acquireRunLock(dir, randomUUID());
			if (!acquired.ok) return false;
			let returned: string[];
			try { returned = returnLostSteers(dir, task.id); } finally { acquired.lock.release(); }
			if (returned.length) this.pushQueued(project, task);
		}
		await this.fileReplies(project, task);
		if (this.resumeRetryWait(project, task)) return false;
		// dev3 went while a long retry had its request out: one more failed try.
		if (latest?.start.longRetry && !latest.end && !this.turns.has(task.id) && !runLockLive(dir) && (await this.waitToGoOn(project, task, latest.start.runId))) {
			this.board({ projectId: project.id, taskId: task.id }, (ids) => this.deps.turnStatus(ids, { kind: "ended", outcome: "error", retrying: true }));
			return false;
		}
		// dev3 may have ended between the worker's death and the try that follows it.
		const lost = latest?.end?.outcome === "interrupted" && !latest.end.stoppedBy;
		if (!latest?.start.checkpoint || (latest.end && !lost) || latest.marked("cancelled")) return false;
		return this.retry(project, task, latest.start.runId, true).catch((error) => {
			if (error instanceof HarnessPaymentQuestionError) return false;
			throw error;
		});
	}

	/** Starts one turn and resolves once it holds the task's lock; the turn's events arrive as pushes. */
	async send(project: StorageProject & { id: string }, task: ConversationTask, text: string, options: SendOptions = {}): Promise<{ runId: string }> {
		const { inboxIds, approval, compact, edit } = options;
		this.assertEnabled();
		if (this.shut.has(task.id)) throw new Error(TASK_CLOSING_ERROR);
		const typed = text.trim();
		const images = checkPromptImages(options.images);
		const pastes = checkPromptPastes(options.pastes);
		// Counted before the prompt is built and hashed, the same way the composer counts it.
		if (composedPromptLength(typed, pastes) > MAX_MESSAGE_CHARS) throw new Error(`A message is limited to ${MAX_MESSAGE_CHARS} characters`);
		const { prompt, pieces } = pastes.length ? composePrompt(typed, pastes) : { prompt: typed, pieces: undefined };
		// The live row shows the chips at once, from the same split the stored message gets.
		const parts = options.parts ?? (pieces ? splitComposedPrompt(prompt, pieces)?.parts : undefined);
		if (!prompt && images.length === 0 && !options.retry?.entryId && !options.goOn && !options.planned) throw new Error("An empty message is not sent");
		if (!task.worktreePath) throw new Error("This harness task has no worktree yet: start it first");
		const busy = this.turns.get(task.id);
		if (busy) throw new HarnessTaskBusyError(task.id, { pid: process.pid, runId: busy.runId ?? "starting" });
		// Admitted with the reservation, before the first await: the restart's seal and a new turn never overlap.
		// A run dev3 itself continues is no new work: refused, its automatic retry or planned resume would be lost.
		const key = this.workKey(project.id, task.id);
		const lease = options.planned || options.retry?.automatic ? this.gate.admit(key) : this.gate.admitTurn(key);
		if (!lease) throw new RestartSealedError();
		// Claimed before the first await: a second send while this one starts is refused, never raced.
		let settle: () => void = () => {};
		const approvals = newFlag();
		// A planned restart skips decide(). Its checkpoint and canRetry verify this mode before dispatch.
		setFlag(approvals, options.planned ? Number(this.approvalsOn(task)) : -1);
		const choices = readContextChoices(this.dir(project, task.id));
		const newMessage = !compact && !approval && !options.retry && !options.goOn && !options.planned;
		if (!inboxIds && newMessage) this.userSpoke(project, task);
		const heard: HeardWords = newMessage ? { said: ownWords(userMessages(this.dir(project, task.id), typed, pastes, options)), jobs: new Set() } : (this.heardWords.get(task.id) ?? { said: [], jobs: new Set() });
		this.heardWords.set(task.id, heard);
		const entry: TaskTurn = { heard, context: { sent: newMessage ? choices.chosen : choices.applied, before: choices.applied, changes: newMessage && JSON.stringify(choices.chosen) !== JSON.stringify(choices.applied) }, lease, approvals, foreignCode: !!task.foreignCode, cancel: new AbortController(), runId: null, worker: null, extensions: NO_AGENT_EXTENSIONS, stoppedBy: null, message: [], messagesEnded: 0, live: null, settled: new Promise((resolve) => (settle = resolve)), ...(compact ? { compact } : {}), ...(edit ? { edit } : {}), ...(images.length ? { images } : {}), ...(pieces ? { pieces, typed, pastes } : {}), running: new Map(), ended: new Map(), steers: new Map() };
		const resumed = options.retry?.runId ?? options.goOn?.runId ?? options.planned?.runId;
		const dir = this.dir(project, task.id);
		// Work dev3 goes on with by itself, after a planned restart, a crash or an error, keeps the rule it started with.
		const kept = options.planned ? !!options.planned.topics : options.retry?.automatic ? !!runStartOf(readLedger(dir), options.retry.runId)?.showsTopics : undefined;
		entry.keptTopics = kept;
		const topicsShown = kept ?? this.deps.hasTopics?.(task) ?? false;
		entry.discussing = resumed ? this.discussionsOnly(dir, readLedger(dir), resumed, topicsShown) : !!inboxIds && !!parts?.length && parts.every((part) => !owesChat(part, topicsShown));
		if (!resumed && remindsOnly(parts)) entry.reminder = true;
		entry.retry = options.retry;
		entry.goOn = options.goOn;
		entry.planned = options.planned;
		// The click's own prompt is kept too: a crash must not make the user click again.
		if (newMessage || approval) entry.input = { text: typed, images, pastes, ...(options.composed ? { composed: options.composed } : {}) };
		if (!compact && !options.planned && !options.goOn && !options.retry?.entryId && !options.retry?.continuation) {
			entry.shown = { text: clipPrompt(pieces ? typed : prompt), at: new Date().toISOString(), ...(parts ? { parts: parts.map(clipPart) } : {}), ...(images.length ? { images: images.length } : {}), ...(edit ? { replaces: edit.entryId } : {}) };
		}
		this.turns.set(task.id, entry);
		const release = () => {
			if (this.turns.get(task.id) === entry) this.turns.delete(task.id);
			settle();
		};
		try {
			// A retry or planned resume goes where its run went, whatever the composer says by then; a newer pick waits for the next turn.
			const routeRun = options.retry?.runId ?? options.planned?.runId;
			if (!routeRun) task = await this.subscribe(project, task);
			const composed = await this.composer(project, task);
			const { account } = composed;
			const choice = routeRun ? await this.retryRoute(project, task, routeRun, composed.choice, options.retryModel) : composed.choice;
			if (!choice) throw new HarnessNoAccountError();
			entry.contextBudget = activeBudget(composed.contextBudgets) ?? undefined;
			entry.modelPicked = choice.model !== null && !choice.heldModel;
			// A planned resume acts unasked: once the chat moved to another account it waits for the user.
			if (options.planned && composed.choice?.accountId !== choice.accountId) throw new HarnessNoAccountError();
			if (!options.retry && !options.planned) await this.fixAccount(project, task, account, choice.model);
			entry.extensions = withoutPaused(await turnAgentExtensions(task, this.activeAgentExtensions), extensionFaults(readLedger(this.dir(project, task.id))));
			// A broken list never blocks the chat: the turn runs without MCP.
			entry.mcp = await this.deps.mcpServers?.({ foreignCode: task.foreignCode === true, compact: entry.compact !== undefined, chatServers: entry.context.sent.serversOn }).catch(() => undefined);
			if (entry.mcp && entry.context.sent.serversOff.length) {
				const off = new Set(entry.context.sent.serversOff);
				entry.mcp = { ...entry.mcp, servers: entry.mcp.servers.filter((server) => !off.has(server.name)), problems: entry.mcp.problems.filter((problem) => !off.has(problem.name)) };
			}
			entry.noteUsage = this.deps.usageSink?.(choice.accountId);
			entry.worker = this.deps.worker({ ...(await this.deps.account(choice.accountId)), extensionSet: entry.extensions.set, chat: task.id });
			// A run's own promise outlives a later move of the chat; a new message goes by the chat as it is now.
			const subscriptionOnly = routeRun ? runStartOf(readLedger(this.dir(project, task.id)), routeRun)?.subscriptionOnly === true : onAutoSubscription(task);
			if (subscriptionOnly) entry.subscriptionOnly = true;
			const { model, contextWindow, name, mustPick } = options.retry && !choice.model && !subscriptionOnly ? { model: null, contextWindow: null, name: null, mustPick: undefined } : await this.turnModel(entry.worker, entry.extensions.set, choice.accountId, choice.model, subscriptionOnly, entry.contextBudget);
			if (mustPick) throw new HarnessModelChoiceError();
			const route = { accountId: choice.accountId, provider: model?.provider ?? null };
			const paying = payingNow(await this.signInsOf(choice.accountId), route);
			if (paying) entry.payment = paying;
			if (!subscriptionOnly) {
				const chosen = chosenPayment(task.harnessPayment, readLedger(dir), route);
				if (paying === "api" && task.accountId) this.assertKeyChosen(project, task, route, chosen, options.quiet === true);
				if (paying === "subscription" || (!model && chosen.kind === "subscription")) entry.keepSubscription = true;
			}
			entry.window = contextWindow !== null ? { contextWindow, name: name ?? "this model" } : null;
			// The composer says so before Send; this is the same refusal for a caller that did not ask first.
			if (contextWindow !== null && overContextWindow(prompt.length, contextWindow)) {
				throw new HarnessWindowRefusalError(messageTokens(prompt.length), contextWindow, name ?? "this model");
			}
			const decide = async (records: readonly LedgerRecord[]) => {
				const fresh = await this.deps.reloadTask?.({ projectId: project.id, taskId: task.id }) ?? task;
				if (!!fresh.foreignCode !== entry.foreignCode) throw new Error("The task's code ownership changed. Send again.");
				// A save racing the read may already have published the user's newer choice.
				if (Atomics.load(approvals, 0) === -1) setFlag(approvals, Number(this.approvalsOn(fresh)));
				return this.turnDecision(task, records, inboxIds !== undefined, approval);
			};
			const question = (records: readonly LedgerRecord[]) => {
				options.check?.(records);
				const dir = this.dir(project, task.id);
				const returned = !options.retry && !options.goOn && !compact && this.returnLostResults(project, task);
				const messages = entry.topics ? userMessages(dir, typed, pastes, options) : undefined;
				return turnQuestions(returned ? readLedger(dir) : records, { ...options, retry: options.retry ?? options.goOn }, messages);
			};
			// A reply a crash left unfiled is in its topic before this run is told the topics.
			if (!options.planned && unfiledRuns(readLedger(dir)).length) {
				// First what that run never took waits again: its filing must not count it as read.
				const acquired = acquireRunLock(dir, randomUUID());
				if (acquired.ok) {
					try { returnLostSteers(dir, task.id); } finally { acquired.lock.release(); }
				}
				await this.fileReplies(project, task);
			}
			return await this.start(project, task, prompt, { ...choice, model }, entry, release, inboxIds, parts, decide, question);
		} catch (error) {
			release();
			// A turn that did start keeps its lease until its end: only one refused before that lets go here.
			if (!entry.runId) entry.lease.release();
			throw error;
		}
	}

	private start(
		project: StorageProject & { id: string },
		task: ConversationTask,
		prompt: string,
		choice: HarnessComposerChoice,
		entry: TaskTurn,
		release: () => void,
		inboxIds?: readonly string[],
		parts?: HarnessUserPart[],
		decide?: (records: readonly LedgerRecord[]) => Promise<HarnessTurnDecision | undefined>,
		question?: HarnessTaskTurn["question"],
	): Promise<{ runId: string }> {
		const worker = entry.worker as HarnessAccountWorker;
		const ids = { projectId: project.id, taskId: task.id };
		let topicLine: TopicLineFilter | null = null;
		const stream = new DeltaStream((kind, written) => {
			if (!entry.runId) return;
			if (kind !== "text") endText();
			const delta = kind === "text" ? (topicLine ??= new TopicLineFilter()).add(written) : written;
			show(kind, delta);
		});
		const show = (kind: StreamKind, delta: string) => {
			if (!entry.runId || !delta) return;
			const last = entry.message[entry.message.length - 1];
			if (last?.kind === kind) last.text += delta;
			else entry.message.push({ kind, text: delta });
			this.deps.push({ ...ids, runId: entry.runId, kind: kind === "text" ? "assistant-delta" : "thinking-delta", delta });
		};
		/** The text written so far is a whole one: what looked like the start of a topic line and was not shows after all. */
		const endText = () => {
			const rest = topicLine?.end() ?? "";
			topicLine = null;
			show("text", rest);
		};
		const progress = new ToolProgress((toolCallId, tail) => {
			if (entry.runId) this.deps.push({ ...ids, runId: entry.runId, kind: "tool-progress", toolCallId, tail });
		});
		const previews = (entry.previews = new DiscussionPreviews({
			threadOf: (id) => {
				const found = entry.stoppedBy ? null : this.answerable(this.dir(project, task.id), entry, id);
				return found ? found.thread.id : null;
			},
			push: (event) => {
				if (entry.runId) this.deps.push({ ...ids, runId: entry.runId, ...event });
			},
			flushMs: DELTA_FLUSH_MS,
		}));
		// Monotonic, as pi's own tool timer: a wall-clock step mid-block would skew the time.
		const thinking = new ThinkingClock(() => this.deps.now?.() ?? performance.now());
		// Thinking blocks that streamed text: only those have a live block for their time to land on.
		const shownThinking = new Set<number>();
		const thinkingEvent = (runId: string, type: string | undefined, index: unknown) => {
			if (typeof index !== "number") return;
			if (type === "thinking_start") thinking.start(index);
			else if (type === "thinking_delta") shownThinking.add(index);
			else if (type === "thinking_end") {
				const durationMs = thinking.end(index);
				if (durationMs === undefined || !shownThinking.has(index)) return;
				stream.flush();
				const last = entry.message[entry.message.length - 1];
				if (last?.kind === "thinking") last.durationMs = (last.durationMs ?? 0) + durationMs;
				this.deps.push({ ...ids, runId, kind: "thinking-done", durationMs });
			}
		};
		const keepThinkingTimes = (message: { timestamp?: unknown }) => {
			shownThinking.clear();
			const times = thinking.take();
			if (typeof message.timestamp !== "number") return;
			appendThinkingTimes(this.dir(project, task.id), message.timestamp, times);
		};
		/** The results the agent takes in: their spend is this turn's. */
		const countSubagents = (taken: readonly HarnessUserPart[] | undefined) => {
			const results = (taken ?? []).flatMap((part) => (part.kind === "subagent" ? [part] : []));
			for (const { subagent } of results) entry.stats?.tracker.subagentEnded(subagent.usage);
			if (results.length) entry.stats?.push.soon();
		};
		const early: HarnessEvent[] = [];
		const forward = (runId: string, event: HarnessEvent) => {
			// A call codemode makes inside its own is not stored with the turn: a card for it would vanish at the reload (review 2571 W3).
			const nested = typeof event.parentToolCallId === "string";
			const toolCallId = typeof event.toolCallId === "string" && !nested ? event.toolCallId : null;
			if (event.type === CONTEXT_MANIFEST_EVENT) {
				const listed = parseHarnessContextManifest(event.manifest);
				if (!listed) return;
				const manifest = (entry.manifest = dateNewTools(listed, entry.manifest ?? readContextManifest(this.dir(project, task.id))));
				this.deps.push({ ...ids, runId, kind: "context", context: manifest });
				void this.storeContext(project, task, async () => manifest);
				return;
			}
			if (event.type === CONTEXT_SKILLS_EVENT) {
				const skills = parseHarnessContextItems(event.items);
				const shown = (manifest: HarnessContextManifest) => this.deps.push({ ...ids, runId, kind: "context", context: manifest });
				if (entry.manifest) {
					const manifest = (entry.manifest = withContextSkills(entry.manifest, skills));
					shown(manifest);
					void this.storeContext(project, task, async () => manifest);
				} else {
					// A `/compact` builds no list of its own: the last turn's gets the new states.
					void this.storeContext(project, task, async (dir) => {
						const manifest = readContextManifest(dir);
						return manifest && withContextSkills(manifest, skills);
					}).then((manifest) => manifest && shown(manifest));
				}
				return;
			}
			if (event.type === USAGE_LIMITS_EVENT) {
				entry.noteUsage?.(event);
				return;
			}
			if (event.type === CONTEXT_MANIFEST_FAILED_EVENT) {
				log.warn("A turn's context list could not be built", { taskId: task.id.slice(0, 8), error: text(event.error, 300) });
				return;
			}
			if (event.type === "message_update") {
				const update = event.assistantMessageEvent as { type?: string; delta?: unknown; contentIndex?: unknown } | undefined;
				if (update?.type?.startsWith("thinking_")) thinkingEvent(runId, update.type, update.contentIndex);
				if (update?.type?.startsWith("toolcall_")) previews.update(update);
				if (typeof update?.delta !== "string") return;
				if (update.type === "text_delta") stream.add("text", update.delta);
				else if (update.type === "thinking_delta") stream.add("thinking", update.delta);
			} else if (event.type === "message_start" && (event.message as { role?: string } | undefined)?.role === "assistant") {
				previews.messageStarted();
			} else if (event.type === "message_end" && (event.message as { role?: string } | undefined)?.role === "assistant") {
				stream.flush();
				endText();
				const { stopReason } = event.message as { stopReason?: unknown };
				const whole = stopReason !== "error" && stopReason !== "aborted";
				if (whole) entry.answered = true;
				previews.messageEnded(whole);
				keepThinkingTimes(event.message as { timestamp?: unknown });
				// pi appends the message to its session in the same tick it emits this: the transcript carries it from here.
				entry.message = [];
				entry.messagesEnded++;
				if (endsTurn(event.message)) {
					entry.replied = true;
				}
				if (whole) {
					this.fileUnlined(project, task, entry, runId);
					const { content } = event.message as { content?: unknown };
					entry.whole = endsTurn(event.message) && Array.isArray(content)
						? { text: content.map((block: { type?: unknown; text?: unknown }) => (block.type === "text" ? block.text : "")).join(""), ...(stopReason === "length" ? { cut: true as const } : {}) }
						: undefined;
				}
				this.deps.push({ ...ids, runId, kind: "assistant-done" });
				const said = finishedText(event.message);
				if (said) this.deps.replied?.(ids, said);
				entry.stats?.tracker.reply(event.message);
				entry.stats?.usage.refresh();
				entry.stats?.push.soon();
			} else if (event.type === MESSAGE_STORED) {
				if (typeof event.entryId === "string") {
					this.deps.push({ ...ids, runId, kind: "assistant-stored", entryId: event.entryId, ended: entry.messagesEnded });
					// Filed now, before pi takes a steer in: nothing newer can be written ahead of it.
					if (entry.topics && entry.whole !== undefined) this.fileStored(project, task, entry, runId, { entryId: event.entryId, ...entry.whole });
					entry.whole = undefined;
				}
			} else if (event.type === "message_end" && (event.message as { role?: string } | undefined)?.role === "toolResult") {
				// Stored with this message: the transcript carries the result from here.
				const id = (event.message as { toolCallId?: unknown }).toolCallId;
				if (typeof id === "string") {
					entry.ended.delete(id);
					this.commands.known(task.id, id);
				}
				const notice = ((event.message as { details?: unknown }).details as { notice?: unknown } | undefined)?.notice;
				if (typeof notice === "string" && this.desk.stored(this.questionChat(project, task), notice)) this.pushQuestions(project, task);
			} else if (event.type === "tool_execution_start" && toolCallId) {
				stream.flush();
				const name = typeof event.toolName === "string" ? event.toolName : "tool";
				entry.running.set(toolCallId, name);
				this.deps.push({ ...ids, runId, kind: "tool-started", toolCallId, name, args: clipToolArgs(name, event.args) });
			} else if (event.type === "tool_execution_update" && toolCallId) {
				progress.update(toolCallId, toolProgressTail(event.partialResult));
			} else if (event.type === "tool_execution_end" && toolCallId) {
				stream.flush();
				entry.running.delete(toolCallId);
				previews.callEnded(toolCallId);
				progress.end(toolCallId);
				const result = toolResultView(event.result, event.isError === true, { toolName: typeof event.toolName === "string" ? event.toolName : undefined, durationMs: event.durationMs });
				entry.ended.set(toolCallId, result);
				// An approved batch is told as one message, never as stored results.
				if (toolCallId.endsWith(":approved")) this.commands.known(task.id, toolCallId);
				this.deps.push({ ...ids, runId, kind: "tool-ended", toolCallId, result });
				entry.stats?.tracker.toolEnded(event.isError === true);
				entry.stats?.push.soon();
			} else if (event.type === "entry_appended" && (event.entry as { type?: unknown } | undefined)?.type === "context_edit") {
				// An edit the agent queued is committed at its step's end, in the file already: the meter shows it now, not at the next reply.
				entry.stats?.usage.refresh();
				forgetConversationBoard(task.id);
			} else if (event.type === WORKER_SILENT || event.type === WORKER_ANSWERS) {
				entry.stats?.tracker.notResponding(event.type === WORKER_SILENT);
				entry.stats?.push.now();
			} else if (event.type === METER_CUT) {
				entry.stats?.usage.refresh();
			} else if (event.type === EXTENSION_FAULT) {
				this.noteExtensionFault(project, task, runId, event.fault as ExtensionFault);
			} else if (event.type === "compaction_start") {
				entry.stats?.tracker.setPhase({ kind: "compacting" });
				entry.stats?.push.now();
			} else if (event.type === "compaction_end") {
				entry.stats?.tracker.setPhase(undefined);
				// A compaction that went through leaves the context unknown until the next reply: the read says so.
				if (event.aborted !== true) {
					entry.stats?.usage.refresh();
					forgetConversationBoard(task.id);
				}
				entry.stats?.push.now();
			} else if (event.type === "auto_retry_start") {
				entry.backoff = true;
				entry.stats?.tracker.setPhase({ kind: "retrying", attempt: wireCount(event.attempt), maxAttempts: wireCount(event.maxAttempts), delayMs: wireCount(event.delayMs) });
				entry.stats?.push.now();
			} else if (event.type === "auto_retry_end" || event.type === "retry_dispatched") {
				entry.backoff = false;
				entry.stats?.tracker.setPhase(undefined);
				entry.stats?.push.now();
				// What arrived during the backoff steers the retried turn.
				if (this.steerWaiting(project, task)) this.pushQueued(project, task);
				void this.deliverNotices(project, task);
			} else if (event.type === STEER_DELIVERED) {
				const steerId = text(event.steerId);
				const steer = steerId ? entry.steers.get(steerId) : undefined;
				if (!steerId || !steer || steer.delivered) return;
				// What streamed before it is one message; what follows answers the steer.
				stream.flush();
				// The run goes on: nobody will say any more where the reply before it belongs.
				this.fileUnlined(project, task, entry, runId);
				steer.delivered = true;
				if (!pendingUserSteers(entry).length) delete entry.interrupting;
				if (!steer.parts?.length || steer.parts.some((part) => owesChat(part, !!entry.topics))) entry.replied = false;
				this.deps.push({ ...ids, runId, kind: "steer-delivered", steerId, prompt: clipPrompt(steer.typed), at: new Date().toISOString(), ...(steer.parts ? { parts: steer.parts.map(clipPart) } : {}), ...(steer.images ? { images: steer.images } : {}) });
				// pi took one: what other senders sent past this step's share goes at the next.
				if (steer.agent) this.steerWaiting(project, task);
				if (steer.notice) {
					this.pushQuestions(project, task);
					this.pushDiscussions(project, task);
					this.pushBeside(project, task);
					countSubagents(steer.parts);
					void this.deliverNotices(project, task);
				}
				this.pushQueued(project, task);
			}
		};
		let started: (runId: string) => void = () => {};
		const startedRun = new Promise<string>((resolve) => (started = resolve));
		// The session as the turn found it, read before the worker starts: what the turn spent is every later read minus
		// this one. An edit moves the session to another branch, where that difference means nothing: it counts events.
		const before = entry.edit ? Promise.resolve(null) : this.usage(project, task).catch(() => null);
		// Known before the run-start and any steer are written: both keep the user's words for topics.
		const context = (this.deps.turnContext?.(ids) ?? Promise.resolve<HarnessTurnContext>({})).then((extra) => {
			const topics = entry.keptTopics === undefined ? extra.topics : entry.keptTopics || undefined;
			entry.topics = topics;
			if (extra.taskWatch) entry.coordinator = true;
			entry.profileTopics = extra.profileTopics;
			entry.ownTask = extra.ownTask && this.approvalsOn(task) ? true : undefined;
			entry.startsJobs = extra.startsJobs;
			return { ...extra, topics, ownTask: entry.ownTask, startsJobs: entry.startsJobs };
		});
		// Open questions keep the card on the user while the turn works and after it ends.
		const openNow = (): { open?: string[]; waits?: true } => {
			const open = this.openQuestions(this.dir(project, task.id));
			return { ...(open.length ? { open } : {}), ...(this.roleSetups.has(task.id) || this.signInWaits.has(task.id) || this.subagentAsks(task.id) ? { waits: true } : {}) };
		};
		// Another dev3 can file a message while this one runs the turn: only its file says so.
		let inboxWatch: ReturnType<typeof setInterval> | undefined;
		const watchInbox = () => {
			const dir = this.dir(project, task.id);
			let seen = new Set(inboxFileIds(dir));
			inboxWatch = setInterval(() => {
				const now = inboxFileIds(dir);
				const arrived = now.some((id) => !seen.has(id) && !entry.steers.has(id));
				seen = new Set(now);
				if (!arrived || this.turns.get(task.id) !== entry) return;
				this.steerWaiting(project, task);
				this.pushQueued(project, task);
			}, INBOX_WATCH_MS);
			inboxWatch.unref?.();
		};
		const turn = context.then((extra) => runHarnessTaskTurn({
			...extra,
			userWrote: !parts || parts.some((part) => part.kind === "text" || part.kind === "pasted"),
			...(this.deps.imageGen ? { imageGen: this.deps.imageGen(ids) } : {}),
			...(this.deps.terminal ? { terminal: this.deps.terminal(ids) } : {}),
			dev3Home: this.deps.dev3Home,
			input: entry.input,
			...(entry.edit ? { unsentEdit: { text: entry.typed ?? prompt, images: entry.images ?? [], pastes: entry.pastes ?? [] } } : {}),
			binding: checkpointBinding(project.id, task.id, task.worktreePath, !!task.foreignCode, this.approvalsOn(task), runRoute(choice), entry.extensions.set, extra.handoffSummary),
			retry: entry.retry,
			goOn: entry.goOn,
			planned: entry.planned,
			pendingSteers: () => [...entry.steers].filter(([, steer]) => !steer.delivered && !steer.recalled).map(([id]) => id),
			pauseBatch: (commit, resume) => this.gate.pauseBatch(entry.lease, commit, () => {
				entry.lease = this.gate.hold(this.workKey(project.id, task.id));
				resume();
			}),
			cancel: entry.cancel.signal,
			canRetry: async () => {
				const current = await this.deps.liveTask(ids);
				// A crash continuation or a planned resume acts unasked, so it pauses once account, model or approvals moved on.
				if (current && (entry.retry?.continuation || entry.planned)) {
					const { choice: fresh } = await this.composer(project, current);
					if (!fresh || fresh.accountId !== choice.accountId || this.approvalsOn(current) !== this.approvalsOn(task)) return false;
					const model = await this.turnModel(worker, entry.extensions.set, fresh.accountId, fresh.model, entry.subscriptionOnly === true).then((run) => run.model, () => null);
					if (!model || model.provider !== choice.model?.provider || model.id !== choice.model.id) return false;
				}
				// A newer account, model or effort waits for the next turn: the retry keeps this run's route (`retryRoute`).
				return !!current && current.id === task.id && current.worktreePath === task.worktreePath &&
					this.approvalsOn(current) === this.approvalsOn(task) && !!current.foreignCode === !!task.foreignCode &&
					!this.closing.has(task.id) && !entry.stoppedBy && this.turns.get(task.id) === entry;
			},
			project,
			task: { id: task.id, worktreePath: task.worktreePath as string, foreignCode: task.foreignCode },
			worker,
			trustedExtensions: trustedRefs(entry.extensions, extensionFaults(readLedger(this.dir(project, task.id)))),
			extensionNotes: untoldExtensionFaults(readLedger(this.dir(project, task.id))).map(extensionNote),
			...(entry.mcp ? { mcp: entry.mcp } : {}),
			contextChoices: entry.context.sent,
			prompt,
			...(entry.images ? { images: entry.images } : {}),
			...(entry.pieces ? { promptPieces: entry.pieces } : {}),
			...(entry.compact ? { compact: entry.compact } : {}),
			...(entry.discussing ? { progressReminders: false as const } : {}),
			...(entry.edit ? { edit: entry.edit } : {}),
			inboxIds,
			stoppedBy: () => entry.stoppedBy,
			undeliveredSteers: () => {
				entry.closed = true;
				return [...entry.steers].filter(([, steer]) => !steer.delivered).map(([id]) => id);
			},
			model: choice.model ?? undefined,
			...(choice.thinkingLevel ? { thinkingLevel: choice.thinkingLevel } : {}),
			route: runRoute(choice),
			...(entry.modelPicked ? { modelPicked: true as const } : {}),
			...(entry.subscriptionOnly ? { subscriptionOnly: true as const } : {}),
			...(entry.keepSubscription ? { keepSubscription: true as const } : {}),
			...(entry.payment ? { payment: entry.payment } : {}),
			contextLimits: this.deps.contextLimits?.(choice.accountId) ?? undefined,
			contextBudget: entry.contextBudget,
			approvals: entry.approvals,
			liveConfirmMs: this.liveConfirmMs,
			onConfirm: (message) => this.onConfirm(project, task, entry, message),
			onAskUser: (runId, call) => this.onAskUser(project, task, entry, runId, call),
			onDiscussion: (runId, call) => this.onDiscussion(project, task, entry, runId, call),
			onTopic: (runId, call) => this.onTopic(project, task, entry, runId, call),
			onSubagent: (request, call) => this.onSubagent(project, task, entry, request, call, choice.accountId),
			onCommand: (runId, call) => this.onCommand(project, task, entry, runId, call, choice.accountId),
			decide,
			question,
			headSha: this.deps.headSha,
			stats: async () => {
				const stats = entry.stats;
				if (!stats) return undefined;
				// The final numbers come from one more read: the last reply or compaction may not have been read yet.
				const [before, now] = await Promise.all([stats.before, this.usage(project, task).catch(() => null)]);
				if (before && now) stats.tracker.sessionRead(before, now);
				return stats.tracker.snapshot(true);
			},
			onStarted: (runId) => {
				entry.runId = runId;
				// Whatever this run is, it takes over from the wait.
				this.longRetries.delete(task.id);
				this.limitOver(project.id, task.id);
				if (entry.planned) {
					const dir = this.dir(project, task.id);
					const history = readInboxLog(dir);
					const { children } = subagentState(readLedger(dir));
					for (const id of entry.planned.steers) {
						const filed = readInboxMessage(dir, id);
						if (!filed) continue;
						const about = noticePartOf(history.get(id));
						// What it is about died with the dev3 that sent it.
						if (about?.kind === "commands-running") continue;
						const agent = filed.from !== "user" && !about;
						const result = about?.kind === "subagent" ? children.find((child) => child.end?.notice === id)?.end : undefined;
						const spend = result && subagentSpend(result.details);
						entry.steers.set(id, { delivered: false, typed: filed.text, images: filed.images?.length ?? 0, pastes: 0,
							...(agent ? { agent: { ...queueItem(filed, history.get(id)), steering: true } } : {}), ...(about ? { notice: true as const, parts: [about] } : {}) });
						worker.steer(runId, { id, text: filed.text, images: filed.images, ...(agent || about ? { from: "agent" as const } : {}), ...(spend ? { spend: [spend] } : {}) });
					}
				}
				const tracker = new TurnStatsTracker(() => this.deps.now?.() ?? Date.now(), this.subscription({ ...task, accountId: choice.accountId }));
				const push = new TrailingThrottle(() => this.deps.push({ ...ids, runId, kind: "turn-stats", stats: tracker.snapshot(), usage: usage.latest }), TURN_STATS_PUSH_MS, () => this.deps.now?.() ?? Date.now());
				const usage = new LiveUsage(
					() => this.usage(project, task),
					() =>
						void before.then((start) => {
							if (start && usage.latest) tracker.sessionRead(start, usage.latest);
							push.now();
						}),
				);
				entry.stats = { tracker, usage, push, before };
				this.board(ids, (target) => this.deps.turnStatus(target, { kind: "started", ...openNow(), ...(this.signInWaits.has(task.id) || this.subagentAsks(task.id) ? { waits: true as const } : {}), ...(entry.reminder ? { reminder: true as const } : {}) }));
				const at = new Date().toISOString();
				if (entry.shown) entry.shown = { ...entry.shown, at };
				this.deps.push({
					...ids,
					runId,
					kind: "turn-started",
					prompt: entry.compact || entry.goOn || entry.retry?.entryId ? "" : clipPrompt(entry.typed ?? prompt),
					at,
					...(!entry.retry?.entryId && parts ? { parts: parts.map(clipPart) } : {}),
					...(!entry.retry?.entryId && entry.images ? { images: entry.images.length } : {}),
					...(entry.compact ? { compact: true as const } : {}),
					...(entry.edit ? { replaces: entry.edit.entryId } : {}),
				});
				if (entry.context.changes) void this.markSent(project, task, entry.context.sent);
				this.pushAnyQuestions(project, task);
				this.pushDiscussions(project, task);
				this.topicActions?.look(task.id, { project, task });
				this.pushBeside(project, task);
				countSubagents(entry.retry?.entryId ? undefined : parts);
				// Stop pressed while the turn was starting: the worker already has it, so this reaches pi's cancel guard.
				if (entry.stoppedBy) worker.abort(runId);
				// A worker that answered before the turn was handed back to us: its first events are not lost.
				for (const event of early.splice(0)) forward(runId, event);
				// What arrived while it started, or still waits from before, steers it from its first step.
				// A queue a Stop held is held no longer: an open tray hears it now goes after this run.
				if (this.steerWaiting(project, task) || this.waiting(project, task).length > 0) this.pushQueued(project, task);
				void this.deliverNotices(project, task);
				watchInbox();
				started(runId);
			},
			onEvent: (event) => {
				if (entry.runId) forward(entry.runId, event);
				else early.push(event);
			},
		}));
		// What arrived during a turn pi answered goes out as the next one. A stopped turn, or one that never
		// reached pi (refused, failed), drains nothing: the next would end the same way, again and again.
		void turn.catch(() => {}).finally(() => clearInterval(inboxWatch));
		const after = (answered: boolean): boolean => answered && entry.runId !== null && !entry.stoppedBy;
		let resultsNext = false;
		void turn
			.then(
				async (result) => {
					// Of a turn that hung as it was stopped.
					void this.commands.endForeground(task.id);
					// The message never reached the model: what it was to change still waits.
					if (entry.context.changes && result.promptSent === false) await this.markSent(project, task, entry.context.before);
					if (entry.runId && (result.outcome === "interrupted" || result.outcome === "error")) this.commands.endUnknown(task.id, entry.runId);
					const drainNext = after(result.outcome === "settled" && result.promptSent !== false);
					resultsNext = drainNext && this.resultsWait(project, task);
					const recover = !entry.stoppedBy && !entry.goOn && (result.outcome === "interrupted" || result.outcome === "error");
					// A run someone stopped waits no more; one that crashed keeps its question's deadline for the next.
					if (entry.runId) this.desk.endRun(this.questionChat(project, task), entry.runId, !!entry.stoppedBy || result.outcome === "settled" || result.outcome === "aborted");
					// A run that did not end by itself, or whose last reply pi never placed, is read back as after a crash.
					// Another dev3 that took the run over files its replies.
					if (entry.topics && result.error !== HARNESS_LOCK_TAKEN_OVER) {
						if ((result.outcome === "settled" || result.outcome === "aborted") && entry.whole === undefined) this.closeReplies(project, task, entry);
						else await this.fileReplies(project, task);
					}
					if (recover && entry.runId && await this.retry(project, task, entry.runId, true, entry).catch(() => false)) {
						stream.close();
						entry.previews?.close();
						progress.close();
						entry.stats?.push.close();
						entry.stats?.usage.close();
						release();
						return false;
					}
					const retrying = !entry.stoppedBy && entry.runId !== null && result.outcome !== "settled" && (await this.waitToGoOn(project, task, entry.runId).catch(() => false));
					this.ended(ids, entry, stream, progress, { outcome: result.outcome, error: result.error, failure: result.failure, stopCause: result.stopCause, ...openNow(), approval: approvalSummary(result.parked) ?? this.subagentAsks(task.id), ...(resultsNext || this.worksBeside(project, task.id) ? { beside: true as const } : {}), ...(retrying ? { retrying: true as const } : {}) }, release, result.promptSent === false);
					const signIn = entry.runId && this.awsSignInAccount(project, task, entry.runId);
					if (entry.runId && signIn) this.deps.awsSessionEnded?.(ids, { runId: entry.runId, accountId: signIn, again: !entry.answered && awsEnded(readLedger(this.dir(project, task.id)), entry.goOn?.runId ?? entry.retry?.runId) });
					this.pushAnyQuestions(project, task);
					this.pushDiscussions(project, task);
					this.pushBeside(project, task);
					// Undelivered steers wait in the queue again; a held or waiting queue shows as such.
					if (entry.steers.size) this.pushQueued(project, task);
					return drainNext;
				},
				async (error) => {
					after(false);
					if (entry.runId) this.desk.endRun(this.questionChat(project, task), entry.runId, !!entry.stoppedBy);
					if (entry.topics) await this.fileReplies(project, task);
					this.ended(ids, entry, stream, progress, { outcome: "error", error: String((error as Error)?.message ?? error) }, release);
					this.pushAnyQuestions(project, task);
					this.pushDiscussions(project, task);
					this.pushBeside(project, task);
					return false;
				},
			)
			// A stopped or failed turn sends nothing queued, except the user's answers and discussion messages.
			.then((drainNext) => this.drain(project, task, drainNext ? {} : { answersOnly: true }).finally(() => resultsNext && this.settleCard(project, task)))
			.catch((error) => log.warn("A harness turn's queued follow-up failed", { taskId: task.id.slice(0, 8), error: String(error) }))
			.finally(() => entry.lease.release());
		// Busy, off or a failed ledger write rejects before the turn starts: the caller hears it.
		return Promise.race([startedRun, turn.then(() => startedRun)]).then((runId) => ({ runId }));
	}

	/** True when a turn of this task was running or starting here; one still starting stops as it starts. Its subagents stop too; its background commands go on. */
	abort(taskId: string, by: HarnessStoppedBy = "user", expected?: string): boolean {
		const entry = this.turns.get(taskId);
		if (!entry || (expected !== undefined && expected !== (entry.runId ?? entry.retry?.runId ?? entry.goOn?.runId ?? entry.planned?.runId))) return false;
		entry.cancel.abort();
		entry.stoppedBy ??= by;
		if (entry.runId && entry.worker) entry.worker.abort(entry.runId);
		this.subagents.stop(taskId, "cancelled", { quiet: true });
		return true;
	}

	/**
	 * The user's Escape with a steer pending: stops the foreground step, and the same run goes on with their steers. Bound
	 * to the run and the steers the view saw, so an Escape that comes late stops nothing. Never a Stop: the queue, other
	 * agents' messages and an open decision stay as they are.
	 */
	async interruptForSteer(project: StorageProject & { id: string }, task: ConversationTask, runId: string, steerIds: readonly string[]): Promise<HarnessSteerInterruptOutcome> {
		const entry = this.turns.get(task.id);
		if (!entry?.worker || !runId || entry.runId !== runId || entry.stoppedBy || entry.closed) return "not-running";
		const pending = () => pendingUserSteers(entry).filter((id) => steerIds.includes(id));
		const ids = pending();
		if (ids.length === 0) return "taken";
		if ((entry.live && !entry.live.answered) || this.desk.waiting(task.id, runId)) return "waits-for-user";
		// A dead worker's turn ends as interrupted: its run-end puts the steers back in the queue.
		const outcome = await entry.worker.interruptForSteer(runId, ids).catch(() => "not-running" as const);
		if ((outcome === "interrupting" || outcome === "next") && pending().length > 0) {
			entry.interrupting = true;
			this.pushQueued(project, task);
		}
		return outcome;
	}

	/**
	 * The user's Abort of one running call (`toolCallId`, inside child `subagentId` when set), bound to the run the view
	 * saw: a click that reaches another run, or a call that already ended, aborts nothing. The turn itself goes on.
	 */
	async abortToolCall(taskId: string, runId: string, toolCallId: string, subagentId?: string): Promise<HarnessToolAbortOutcome> {
		// A subagent may outlive the run that started it: its own id is what binds the click.
		if (subagentId) return this.subagents.abortTool(taskId, subagentId, toolCallId);
		const entry = this.turns.get(taskId);
		if (!entry || !entry.worker || !runId || entry.runId !== runId || entry.stoppedBy) return "stale";
		if (!toolCallId) return "unknown";
		const name = entry.running.get(toolCallId);
		if (name === undefined) return "not-running";
		if (!ABORTABLE_TOOLS.has(name)) return "unsupported";
		try {
			return await entry.worker.abortToolCall(runId, toolCallId);
		} catch {
			// The worker died: its turn ends as interrupted, and nothing is left to abort.
			return "not-running";
		}
	}

	/** Stops the task's turn, its subagents and its background commands and waits for them to end: its worktree is about to go, so nothing is sent until `reopen`. */
	async stopTask(taskId: string, waitMs = STOP_WAIT_MS): Promise<void> {
		this.closing.add(taskId);
		const entry = this.turns.get(taskId);
		const turn = entry && this.abort(taskId, "teardown") ? entry.settled : undefined;
		const children = turn ? 0 : this.subagents.stop(taskId, "cancelled", { quiet: true });
		const commands = this.commands.stop(taskId, "dev3", { quiet: true });
		if (!turn && !children && !commands) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([Promise.all([turn, this.subagents.settled(taskId), this.commands.settled(taskId)]), new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
		clearTimeout(timer);
	}

	/** The task runs again (started, reopened, or the user sends to it): its queue drains again. Throws for a chat the user is closing. */
	reopen(taskId: string): void {
		if (this.shut.has(taskId)) throw new Error(TASK_CLOSING_ERROR);
		this.closing.delete(taskId);
	}

	isShut(taskId: string): boolean {
		return this.shut.has(taskId);
	}

	/** Throws while anything of a stopped chat still runs, here or in another dev3. */
	private assertStopped(taskId: string, dir: string): void {
		if (this.turns.has(taskId) || runLockLive(dir)) throw new Error("The task's turn has not stopped yet: try again in a moment");
		if (this.subagents.count(taskId) > 0) throw new Error("A subagent has not stopped yet: try again in a moment");
		if (this.commands.count(taskId) > 0) throw new Error("A background command has not stopped yet: try again in a moment");
		if (this.subagents.elsewhere(dir)) throw new Error("Another dev3 still runs this chat's subagents: stop them there first");
	}

	/** Throws while another dev3 runs anything of this chat: only that one can stop it. */
	private assertNotElsewhere(taskId: string, dir: string): void {
		if (!this.turns.has(taskId) && runLockLive(dir)) throw new Error("This chat still runs in another dev3: close it there, or try again in a moment");
		if (this.subagents.elsewhere(dir)) throw new Error("Another dev3 still runs this chat's subagents: stop them there first");
		if (this.commands.active(taskId, dir).some((command) => command.elsewhere)) throw new Error("Another dev3 still runs this chat's background commands: stop them there first");
	}

	/** Whether closing this chat would cut something off: work under way, a message it has not read, or a card that waits for the user. */
	private holdsWork(project: StorageProject & { id: string }, task: ConversationTask, dir: string): boolean {
		const records = readLedger(dir);
		return this.turns.has(task.id) || this.longRetries.has(task.id) || this.subagents.count(task.id) > 0 || this.commands.count(task.id) > 0
			|| questionState(records).open.length > 0 || !!pendingApproval(records) || this.waiting(project, task).length > 0;
	}

	/**
	 * The user closes this chat for good: all it runs ends, and nothing starts or queues here from the check on. False, with
	 * nothing stopped: it holds work and the user did not say `force`. `remove` takes it off the task and calls `verify` in
	 * that same write. Throws, with the chat open as before, when something does not stop. The conversation stays on disk.
	 */
	async close(project: StorageProject & { id: string }, task: ConversationTask, force: boolean, remove: (verify: () => void) => Promise<void>): Promise<boolean> {
		const dir = this.dir(project, task.id);
		this.assertNotElsewhere(task.id, dir);
		if (!force && this.holdsWork(project, task, dir)) return false;
		this.shut.add(task.id);
		// Its task may be going to sleep: a close that fails must not lift that hold.
		const held = this.closing.has(task.id);
		try {
			await this.stopTask(task.id);
			await remove(() => {
				this.assertNotElsewhere(task.id, dir);
				this.assertStopped(task.id, dir);
				if (!force && this.holdsWork(project, task, dir)) throw new Error("Something new arrived in this chat: close it again");
			});
		} catch (error) {
			this.shut.delete(task.id);
			if (!held) {
				this.reopen(task.id);
				void this.drain(project, task, { respectHold: true }).catch((failed) => this.waitsForLimit(project, task, failed));
			}
			throw error;
		}
		this.longRetries.delete(task.id);
		this.limitClock.delete(task.id);
		this.limitWaits.delete(task.id);
		this.modelWaits.delete(task.id);
		this.desk.forget(task.id);
		forgetConversationBoard(task.id);
		const records = readLedger(dir);
		const shared = [...frontedQuestions(records), ...questionState(records).open.filter((each) => each.coordinator).map(({ id }) => id)];
		for (const id of shared) await this.closeOtherSide(project, task, id, true);
		return true;
	}

	/**
	 * The user's Restart: the running turn stops, later turns go to a fresh pi session, and the task's description
	 * is its first message again, as a terminal agent's launch prompt is. What waited for the old conversation,
	 * a queue the user stopped included, is dropped with it (review 2585 W1). The old conversation stays on disk.
	 */
	async restart(project: StorageProject & { id: string }, task: ConversationTask, brief: string): Promise<void> {
		this.assertEnabled();
		await this.stopTask(task.id);
		try {
			const dir = this.dir(project, task.id);
			this.assertStopped(task.id, dir);
			mkdirSync(dir, { recursive: true });
			const acquired = acquireRunLock(dir, randomUUID());
			if (!acquired.ok) throw new HarnessTaskBusyError(task.id, acquired.holder);
			try {
				this.desk.forget(task.id);
				removeInboxMessages(dir, [...this.waiting(project, task).map((message) => message.id), ...[...questionState(readLedger(dir)).notices, ...discussionNotices(readLedger(dir)), ...subagentState(readLedger(dir)).notices, ...commandState(readLedger(dir)).notices.map(({ end }) => end)].map((notice) => notice.notice)]);
				forgetConversationBoard(task.id);
				for (const _ of forUser(questionState(readLedger(dir)))) this.deps.countQuestion?.({ projectId: project.id, taskId: task.id }, { kind: "ended", outcome: "never_answered" });
				const fronted = frontedQuestions(readLedger(dir));
				appendLedger(dir, { type: "new-conversation", at: new Date().toISOString(), generation: conversationGeneration(readLedger(dir)) + 1 });
				for (const id of fronted) void this.closeOtherSide(project, task, id, true);
				clearInput(dir);
				// The new conversation has loaded nothing yet: its Context tab reads none until its first turn.
				await this.contextWrites.get(task.id);
				await clearContextManifest(dir);
				await forgetSessionChoices(dir);
			} finally {
				acquired.lock.release();
			}
		} finally {
			this.reopen(task.id);
		}
		// An open view drops the old transcript and reads the new one (review 2585 W3).
		this.deps.push({ projectId: project.id, taskId: task.id, runId: "", kind: "restarted" });
		this.pushQueued(project, task);
		if (brief.trim()) this.enqueue(project, task, brief, { first: true });
		else this.board({ projectId: project.id, taskId: task.id }, (ids) => this.deps.reconcile(ids));
	}

	private ended(
		ids: { projectId: string; taskId: string },
		entry: TaskTurn,
		stream: DeltaStream,
		progress: ToolProgress,
		end: { outcome: HarnessTurnOutcome; error?: string; failure?: HarnessProviderFailure; stopCause?: HarnessStopCause; open?: string[]; approval?: string; beside?: true; retrying?: true },
		release: () => void,
		notRun = false,
	): void {
		const { outcome, error, ...status } = end;
		stream.flush();
		stream.close();
		entry.previews?.close();
		progress.close();
		// The final numbers go out before the end, never dropped with a push still waiting; the view reads usage again at the end.
		if (entry.runId) entry.stats?.push.now();
		entry.stats?.push.close();
		entry.stats?.usage.close();
		release();
		// A send refused before its run started has nothing to end: the caller got the error.
		if (!entry.runId) return;
		this.board(ids, (target) => this.deps.turnStatus(target, { kind: "ended", outcome, error, ...status, ...(entry.reminder ? { reminder: true as const } : {}) }));
		this.deps.push({
			...ids,
			runId: entry.runId,
			kind: "turn-ended",
			outcome,
			...(error ? { error: clip(error, MAX_PUSHED_ERROR_CHARS) } : {}),
			...(end.failure ? { failure: end.failure } : {}),
			...(notRun ? { notRun: true as const } : {}),
			...(end.retrying ? { retrying: true as const } : {}),
		});
	}
}
