/**
 * `runs.jsonl`, dev3's append-only ledger beside pi's session file (design D2). A turn writes
 * a `run-start` before it runs and a `run-end` after, so a start with no end is a turn that
 * died with dev3. Readers skip lines they do not know, and a torn last line.
 */
import { type ChatExtensionFault, countsToPause, EXTENSION_FAULTS_TO_PAUSE, pausesAtOnce } from "../../shared/extension-faults";
import type { ExtensionFault } from "./extension-guard";
import type { HarnessAnswerTopic } from "../../shared/harness-answer-topics";
import type { DecisionKind } from "../../shared/coordinator-autonomy";
import type { AwayNewsKind } from "../../shared/harness-away";
import type { TaskPriority } from "../../shared/types/task-priority";
import type { KnowledgeLevel } from "../../shared/user-profile";
import type { OwnSubagentRef, SubagentRoute } from "../../shared/harness-subagent-roles";
import type { HarnessDiscussionAnchor, TopicTurn } from "../../shared/harness-discussions";
import type { PaymentKind } from "../../shared/harness-accounts";
import type { HarnessMcpProblem } from "../../shared/harness-mcp";
import type { HarnessProviderFailure } from "../../shared/harness-provider-failure";
import { appendFileSync, closeSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { traceBlocking } from "../stall-breadcrumbs";
import { type HarnessAnswerBy, type HarnessApprovalDecision, type HarnessEarlierAnswer, type HarnessParkedCall, type HarnessQuestionItem, type HarnessQuestionPick, type HarnessTurnStats, MAX_RUN_STARTS } from "../../shared/harness-conversation";
import type { PassReason, QuestionHolder, QuestionSource, ReceivedQuestion } from "./coordinated-questions";
import type { HarnessStopCause, HarnessSubagentRole, HarnessTurnOutcome } from "./protocol";
import type { CommandEndDetails } from "./command-state";
import type { SubagentDetails } from "./subagents";
import { readGrowingJsonl } from "./growing-jsonl";
import { readInboxLog } from "./inbox";
import { compareVersions } from "./versions";

export const LEDGER_FILE = "runs.jsonl";

export type HarnessStoppedBy = "user" | "teardown";

export interface LockOwner {
	pid: number;
	/** Random per dev3 process: a reused pid is not the same holder. */
	instance: string;
	runId: string;
	startedAt: string;
}

/** A parked batch and what it was parked against: an approval runs only while both still hold (H4b-2a). */
export interface HarnessParked {
	calls: HarnessParkedCall[];
	/** The worktree's commit when the batch parked; null when it could not be read, which expires the approval. */
	head: string | null;
	worktree: string;
}

/** One piece of a prompt dev3 built from typed and pasted text (A2): the exact substring's length and hash. */
export interface PromptPiece {
	kind: "text" | "pasted";
	chars: number;
	sha256: string;
}

/** What a run was sent on: its retries reuse it, whatever the composer says by then. */
export interface HarnessRunRoute {
	accountId: string;
	model: { provider: string; id: string } | null;
	thinkingLevel: string | null;
}

/**
 * Where a turn goes, and nothing the composer only shows (effort defaults): checkpoint bindings hash it, so a resume
 * rebuilt from the recorded route, or a run an older dev3 started, binds the same.
 */
export function runRoute(choice: HarnessRunRoute): HarnessRunRoute {
	return { accountId: choice.accountId, model: choice.model, thinkingLevel: choice.thinkingLevel };
}

export interface TurnCheckpoint {
	inputHash: string;
	binding: string;
	worktree?: string;
	origin: string;
}

export interface ContinuationPoint {
	entryId: string;
	steers?: string[];
	leaf: string;
	file: string;
	worktree: string;
}

/** A question as older dev3 versions recorded it on a run. */
export interface LegacyQuestion {
	toolCallId: string;
	question: string;
	options: string[];
}

export interface PlannedRestart {
	format: 1;
	runId: string;
	binding: string;
	worktree: string;
	piVersion: string;
	leaf: string;
	/** Digest of the session file as saved: its first `size` bytes, or all of it in a point an older build wrote. */
	file: string;
	size?: number;
	steers: string[];
	steerDigest: string;
	/** The run shows topics: it keeps that rule when it goes on, whatever the setting says then. */
	topics?: true;
	/** Only in a point an older build wrote: a compact the agent had asked for (`dropOldCompactRequest`). */
	compactInstructions?: string;
}

/** The user's own words from the chat as a run took them; `inbox` names the queued message they came from. */
export interface LedgerWords {
	id: string;
	text: string;
	inbox?: string;
	/** When the user wrote it, if a later record took it: only words written after a question settle it. */
	wrote?: string;
	/** `text` holds no words of theirs: no answer is read off it. */
	quoted?: true;
	/** Their words one by one, when no single text was the whole message: a quote is found in one, never across `text`. */
	pieces?: string[];
}

/** The Task Watch event a topic's action waits on, at the version it was linked. */
export interface LedgerTopicEvent {
	projectId: string;
	taskId: string;
	id: string;
	version: string;
}

export const sameEvent = (one: LedgerTopicEvent, other: LedgerTopicEvent | undefined): boolean =>
	one.projectId === other?.projectId && one.taskId === other.taskId && one.id === other.id && one.version === other.version;

/** A picture an `ask_user` question shows: the path the agent gave, the file it was, and its bytes' hash. */
export interface LedgerPicture {
	path: string;
	file: string;
	sha256: string;
}

export interface RunDecision {
	decision: HarnessApprovalDecision;
	calls: HarnessParked["calls"];
	at: string;
	clicked?: true;
}

export type LedgerRecord =
	| { type: "planned-restart"; runId: string; at: string; point: PlannedRestart }
	| { type: "restart-resumed"; runId: string; at: string }
	| { type: "continuation-point"; runId: string; at: string; point: ContinuationPoint }
	| { type: "run-pulse"; runId: string; at: string }
	| { type: "recovery"; runId: string; at: string; state: "partial" | "completed" | "cancelled" | "quit" | /** An older dev3's quit: its turns waited for the user. */ "shutdown" | "blocked" | "failed" | "waiting" | "attempt"; attempt?: number; due?: number }
	| {
			type: "run-start";
			runId: string;
			at: string;
			pid: number;
			instance: string;
			checkpoint?: TurnCheckpoint;
			reviewOnly?: true;
			continuation?: true;
			/** What the runs it goes on for took: cut off in its turn, it is checked against the whole turn again. */
			before?: { inbox: string[]; steers: string[] };
			/** The next start goes on with it however long dev3 was closed. A run an older dev3 left open is not woken weeks later. */
			goesOn?: true;
			/** This run goes on with one that failed on something that passes: `attempt` waits so far without any work done since `origin`'s turn stopped. */
			longRetry?: { attempt: number; origin: string };
			retries?: number;
			/** Written up front: a newer pi that dies mid-turn must still block an older one (W8). */
			piVersion?: string;
			/** The inbox messages this turn took (H4a-2): never sent again unless its run-end hands them back. */
			inbox?: string[];
			/** The prompt's pieces, in order, when it carries pasted text: the only source of a pasted chip. */
			prompt?: PromptPiece[];
			/** Notices the run's opening note told the model, or that the prompt a retry sends again carries. */
			told?: string[];
			/** Level changes its opening note told the agent (`level-notes.ts`). */
			levels?: string[];
			/** Questions an edit left behind on the old branch. */
			droppedQuestions?: string[];
			/** Its final reply is filed in a topic once it is over (`reply-filing.ts`). */
			matters?: true;
			/** The user's own messages this run took (a coordinator's chat only): what a topic quotes and a decision is read from. */
			said?: LedgerWords[];
			/** An older dev3's, each of which opened a topic. Read only. */
			topics?: LedgerWords[];
			/** The run shows topics; one that goes on after a crash keeps that. */
			showsTopics?: true;
			/** Discussions whose reply an edit left behind on the old branch. */
			droppedDiscussions?: string[];
			/** Subagents started from the message an edit replaced: their results go to nobody. */
			droppedSubagents?: string[];
			/** Background commands started from it, the same. */
			droppedCommands?: string[];
			/** What the run was to tell the agent about its parked batch, decided at `at`; `clicked` with the approval's own buttons. */
			decided?: RunDecision;
			/** Written by dev3 before questions had records of their own: the waiting question the run was sent beside. */
			question?: LegacyQuestion;
			/** Also from then: the dismissed question the prompt told the model about. */
			dismissalTold?: string;
			/** The account, model and effort it was sent on; a run from before accounts could change has none. */
			route?: HarnessRunRoute;
			/** The route's model was named by the user or the account settings; without it a Claude chat keeps that model. */
			modelPicked?: true;
			/** Auto's run: its retry or planned resume needs a subscription too, whatever the task was moved to since. */
			subscriptionOnly?: true;
			/** What paid for its model as it started; absent when dev3 could not tell, or an older dev3 ran it. */
			payment?: PaymentKind;
	  }
	/** Run `runId` failed on something that passes: dev3 goes on with it at `due`, or sooner (`long-retry.ts`). */
	| { type: "retry-wait"; runId: string; at: string; attempt: number; due: number; notBefore?: number; /** A spent subscription is why: `auto` looks for another one meanwhile, `picked` waits for this one. */ limit?: "auto" | "picked" }
	/** That wait is over with no try: the user stopped it, or the try cannot be sent. */
	/** An installed extension's agent part had a fault in this chat; `extension-cleared` is the user's Try again, `extension-fault-hidden` their Dismiss: it stays as it is, unmentioned. */
	| ({ type: "extension-fault"; runId: string; at: string } & ExtensionFault)
	| { type: "extension-cleared"; id: string; at: string }
	| { type: "extension-fault-hidden"; id: string; at: string }
	| { type: "retry-wait-over"; runId: string; at: string; by: "user" | "dev3" }
	| {
			type: "run-end";
			runId: string;
			at: string;
			outcome: HarnessTurnOutcome;
			stopCause?: HarnessStopCause;
			error?: string;
			/** Why the provider did not answer; a run an older dev3 ended has none. */
			failure?: HarnessProviderFailure;
			piVersion: string;
			sessionHeaderVersion?: number;
			/** False when the turn ended before pi had the prompt (refused, say): its inbox messages are queued again. */
			promptSent?: boolean;
			/** Who stopped it: the user's Stop, or the task's teardown (finished, hibernated). A deadline is `stopCause`. */
			stoppedBy?: HarnessStoppedBy;
			/** Written by dev3 before questions had records of their own: the `ask_user` question the run ended on. */
			question?: LegacyQuestion;
			/** Also from then: the agent withdrew the question the run carried. */
			questionWithdrawn?: { toolCallId: string; reason: string };
			/** The batch it parked for the user's approval (H4b-2a): waiting until a later turn starts. */
			parked?: HarnessParked;
			/** The turn's numbers (time, calls, tokens, cost); a run an older dev3 ended, or one dev3 died in, has none. */
			stats?: HarnessTurnStats;
			/** The profile topics its answer named, and their levels as it was written. */
			topics?: HarnessAnswerTopic[];
			/** Steers handed to this run that pi never took: they wait in the queue again. */
			steersUndelivered?: string[];
			/** Approved MCP servers that were not usable in this run, and why (redacted): a note under it. */
			mcp?: HarnessMcpProblem[];
	  }
	/**
	 * The user steered run `runId` with inbox message `inbox` (written before the worker hears of it, as `run-start` is):
	 * taken unless that run's `run-end` names it undelivered. `prompt` splits it like a `run-start`'s.
	 */
	| { type: "steer"; runId: string; at: string; inbox: string; prompt?: PromptPiece[]; said?: LedgerWords; /** An older dev3's `said`, which opened a topic. */ topic?: LedgerWords; /** Level changes told beside it. */ levels?: string[] }
	/** The user set their level of a profile topic under an answer written for `written`, or undid that and is back at `level`. */
	| { type: "level-set"; at: string; id: string; topicId: string; level: KnowledgeLevel; written?: KnowledgeLevel; undo?: true }
	/** The agent recorded the user's level in a profile topic during run `runId`: shown under that run's answer. */
	| { type: "level-guess"; runId: string; at: string; topicId: string; previous?: KnowledgeLevel; first?: true }
	/** dev3 died in run `runId`, and pi never stored these steers or its own inbox messages (`lost-steers.ts`): they wait in the queue again. Or the user took this steer back. */
	| { type: "steers-returned"; runId: string; at: string; inbox: string[] }
	/** The user opened a discussion beside a reply (`discussions.ts`). `notice` is its first message's id and how it is sent. */
	| { type: "discussion-opened"; at: string; id: string; anchor: HarnessDiscussionAnchor; anchorAt: string; text: string; notice: string }
	| { type: "discussion-message"; at: string; id: string; text: string; notice: string }
	/** An unanswered message goes again, under a new notice id. */
	| { type: "discussion-notice"; at: string; id: string; messageId: string; notice: string }
	/** The agent answered the messages `answers`, all of which it had read by then. */
	| { type: "discussion-replied"; at: string; id: string; runId: string; toolCallId: string; text: string; answers: string[]; next?: TopicTurn; /** A bare status: it does not count as unread. */ quiet?: true }
	| { type: "discussion-resolved"; at: string; id: string; resolved: boolean; /** Of a close; absent: the user's own. */ by?: "agent" | "dev3"; /** A reopen by the user's Undo. */ undo?: true; /** A reopen only so that question can stand there: ending unanswered, it leaves the close as it was. */ forQuestion?: string; /** Of dev3's close: the request it saw end. */ event?: LedgerTopicEvent; /** Of dev3's close of a topic only the agent's word kept open: `moved` as it was. */ seen?: string; /** Of the reopen or close a filed reply wrote: an edit takes it out with the reply. */ toolCallId?: string }
	/** The user has seen the thread up to the message sent at `to`. */
	| { type: "discussion-read"; at: string; id: string; to: string }
	/** The user removed a discussion for good (`discussion-erase.ts`): it shows nowhere from here on. */
	| { type: "discussion-removed"; at: string; id: string }
	/** Written before a compaction's summary is asked for, or as the agent's cleanup drops them: these threads are not in it. */
	| { type: "discussions-left-out"; at: string; ids: string[]; by?: "cleanup" }
	/** Their text is gone from the session, this ledger and the message log. */
	| { type: "discussions-erased"; at: string; ids: string[] }
	/** What an erased `discussion-opened`, `-message` or `-replied` line became. */
	| { type: "discussion-blank"; at: string; id: string }
	/** The agent started a topic, with its own words in it or with a question (`ask_user`). */
	| { type: "topic-opened"; at: string; id: string; title?: string; /** The title is dev3's, from a filed reply's first line. */ ownTitle?: true; taskSeq?: number; text?: string; next?: TopicTurn; runId: string; toolCallId: string }
	/** An older dev3's: the chat reply of `runId`, copied into the topics whose messages it answers. Read only. */
	| { type: "topic-said"; at: string; ids: string[]; runId: string; text: string; messageId: string }
	/** The agent wrote in a topic on its own. */
	| { type: "topic-post"; at: string; id: string; runId: string; toolCallId: string; text: string; next?: TopicTurn; quiet?: true; /** Filed after newer records of its run: it moves the topic nowhere. */ late?: true }
	/** Run `runId`'s replies are filed (`reply-filing.ts`), never looked at again; with `entryId`, that one reply is. */
	| { type: "reply-filed"; runId: string; at: string; entryId?: string }
	/** An older dev3's: whose turn it is after the reply it was about to copy into the topic. Read only. */
	| { type: "topic-next"; at: string; id: string; runId: string; next: TopicTurn }
	/** The agent quoted `text` into topic `id` from the user's chat message `message`, one of a run's `said`. */
	| { type: "topic-heard"; at: string; id: string; runId: string; toolCallId: string; message: string; text: string; next?: TopicTurn }
	/** What only the user can do in topic `id`. With `event` the topic waits until dev3 sees that request over. */
	| { type: "topic-action"; at: string; id: string; runId: string; toolCallId: string; reason: string; where: string; todo: string; event?: LedgerTopicEvent }
	| { type: "topic-named"; at: string; id: string; title?: string; taskSeq?: number }
	/** The messages and open questions of `id` belong to `into` from here on. */
	| { type: "topic-merged"; at: string; id: string; into: string }
	/** The words run `runId` began with went back to the queue unsent: the turn that takes them records them again. */
	| { type: "input-requeued"; at: string; runId: string }
	/** A subagent the host runs beside the conversation (`subagent-state.ts`); `pid` and `instance` name the dev3 that runs it. */
	| { type: "subagent-started"; fork?: string; at: string; id: string; runId: string; toolCallId: string; handle: string; label: string; role: HarnessSubagentRole; own?: OwnSubagentRef; restartOf?: string; /** From 2 on: it goes on with the session of the earlier run of the same `handle`. */ run?: number; sessionId: string; pid: number; instance: string; /** An older dev3 named it here; now the route does. */ model?: string; modelLabel?: string }
	/** Who runs it: a later setting never moves it. A second one is the user's, for an account that failed before it began. */
	| { type: "subagent-routed"; at: string; id: string; route: SubagentRoute }
	/** It waits for the user to choose who runs it, and `notice` tells its parent. `again`: it still does. */
	| { type: "subagent-waits"; at: string; id: string; notice: string; again?: true }
	/** Its parent wrote to it while it ran or waited; `text` is clipped, its session has it whole. */
	| { type: "subagent-message"; at: string; id: string; text: string }
	/** Another dev3 took over a child that had not begun when its own restarted (`subagent-held.ts`). */
	| { type: "subagent-taken"; at: string; id: string; pid: number; instance: string }
	/** It is over, once; its answer is a file beside its session. `quiet`: the user stopped everything, so it wakes nobody. */
	| { type: "subagent-ended"; at: string; id: string; notice: string; details: SubagentDetails; quiet?: true }
	/** The user pressed Restart on a failed child: its parent is told once, and may start one child with `restartOf` for it. A later one: the notice goes again. */
	| { type: "subagent-restart"; at: string; id: string; notice: string }
	/** The run that took the result died before pi had it: it goes again, under a new id. */
	| { type: "subagent-notice"; at: string; id: string; notice: string }
	/** The session was seen to hold the result, after a run that took it failed. */
	| { type: "subagent-told"; at: string; id: string }
	/** A background command of the agent's `bash` (`command-state.ts`); `pid` and `instance` name the dev3 that runs it. */
	| { type: "command-started"; at: string; id: string; runId: string; toolCallId: string; handle: string; command: string; title?: string; log: string; pid: number; instance: string; service?: true; timeoutMs?: number }
	/** A new host took the command over. Its original start still sets the deadline. */
	| { type: "command-resumed"; at: string; id: string; pid: number; instance: string }
	/** It never ends by itself, so the card does not wait for it. `dev3`: nobody said so, but it ran too long or too quietly. */
	| { type: "command-service"; at: string; id: string; by: "agent" | "dev3" }
	/** It is over, once; the end of its output is a file beside the ledger. `quiet`: the user stopped it with no turn running, so it wakes nobody. */
	| { type: "command-ended"; at: string; id: string; notice: string; details: CommandEndDetails; quiet?: true }
	/** The run that took its end died before pi had it: it goes again, under a new id. */
	| { type: "command-notice"; at: string; id: string; notice: string }
	/** The agent read its end some other way than as that message. */
	| { type: "command-told"; at: string; id: string }
	| { type: "lock-takeover"; at: string; previous: LockOwner; instance: string }
	/** The agent asked the user. `deadline`: its call waits for the answer until then. */
	| { type: "question-asked"; runId?: string; at: string; id: string; toolCallId: string; question: string; options: string[]; deadline?: string; items?: HarnessQuestionItem[]; pictures?: LedgerPicture[]; topicId?: string; context?: string; consequences?: string[]; recommended?: number; priority?: TaskPriority; waits?: string; /** Who has it before the user. */ coordinator?: Omit<QuestionHolder, "asked">; /** A coordinator's: the task's question it is about. */ from?: QuestionSource }
	/** The coordinator put question `id` to the user, as its own question `asked`. */
	| { type: "question-fronted"; at: string; id: string; asked: string }
	/** The coordinator has it no more: the user is asked. */
	| { type: "question-passed"; at: string; id: string; why: PassReason; earlier?: HarnessEarlierAnswer }
	/** In a coordinator's ledger: a task under it asked this. */
	| ({ type: "question-received"; at: string } & ReceivedQuestion)
	/** Whose message is the newest in this chat, written when that changes: the user's or a coordinator's. */
	| { type: "led"; at: string; by: "user" | "coordinator" }
	/** In a coordinator's ledger: the user's words that answered a task's question. `settle_question` takes them no second time. */
	| { type: "words-used"; at: string; questionId: string; quotedFrom: string; text: string }
	/** The coordinator settled this itself instead of asking. The task's title is kept: the task may be gone later. */
	| { type: "decision-made"; runId: string; at: string; id: string; toolCallId: string; line?: string; question: string; options: string[]; chosen: number; recommended?: number; why: string; kinds: DecisionKind[]; /** The switches in force then. */ setting: { on: DecisionKind[]; board?: true }; task?: { seq: number; title: string } }
	/** An older dev3's: the user saw every decision up to and including `through`. Read only. */
	| { type: "decisions-seen"; at: string; through: string }
	/** The agent marked something the user must know (`news-tool.ts`). */
	| { type: "news-reported"; runId: string; at: string; id: string; toolCallId: string; kind: AwayNewsKind; text: string; task?: number; pr?: number; topicId?: string }
	/** The user saw these entries of either list (`away.ts`), or the agent put another in their place. */
	| { type: "away-seen"; at: string; ids: string[] }
	/** The user asked the agent, in a message of theirs, to undo it. */
	| { type: "decision-undo"; at: string; id: string }
	/** `notice` identifies what the agent must be told; the first record that settles a question wins. */
	| { type: "question-answered"; at: string; id: string; text: string; notice: string; picks?: HarnessQuestionPick[]; /** The option picked with words beside it; without them the text is the option. */ option?: number; /** A coordinator's, about a task's question: what else the user typed in its topic, or `held` while the task has not got it (`passed-answer.ts`). */ beside?: string[]; held?: true; by?: HarnessAnswerBy; fromChat?: true; /** The thread message the words were quoted from. */ quotedFrom?: string }
	/** The wait gave up; the question stays open. */
	| { type: "question-timeout"; at: string; id: string; notice: string }
	| { type: "question-closed"; at: string; id: string; by: "user" | "agent"; reason?: string; notice?: string }
	/** The run that took the notice died before pi had it: the notice goes again, under a new id. */
	| { type: "question-notice"; at: string; id: string; notice: string }
	/** The turn that waited ended, so no timeout is due. */
	| { type: "question-wait-over"; at: string; id: string }
	/** pi stored the waiting call's result, which carried `notice`. */
	| { type: "question-told"; at: string; notice: string }
	/** The held answer to this coordinator's question `id` waits for no hand-over: its task has it, or waits no more. */
	| { type: "answer-handed-over"; at: string; id: string }
	/** From dev3 before the records above: the user dismissed the waiting question. */
	| { type: "question-dismissed"; at: string; toolCallId: string; question: string }
	/** The user switched the conversation's account in the composer; `previous` is null when none was stamped. */
	| { type: "account"; at: string; accountId: string; previous: string | null }
	/** The user restarted the task: later turns go to a fresh pi session, and nothing before this record waits. */
	| { type: "new-conversation"; at: string; generation: number };

/** How long each file was after this process added a whole line: still that long, it cannot end mid-line. */
const wholeTo = new Map<string, number>();

/** Whether the file of `size` bytes ends mid-line: a crash tore its last append. */
function endsTorn(path: string, size: number): boolean {
	if (size === 0 || wholeTo.get(path) === size) return false;
	const fd = openSync(path, "r");
	try {
		const last = Buffer.alloc(1);
		readSync(fd, last, 0, 1, size - 1);
		return last[0] !== 0x0a;
	} finally {
		closeSync(fd);
	}
}

export function appendLedger(dir: string, record: LedgerRecord): void {
	const path = join(dir, LEDGER_FILE);
	// After a torn line, start a fresh one, or this record would be glued to it and lost with it.
	traceBlocking("harness log write", () => {
		const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
		const line = `${endsTorn(path, size) ? "\n" : ""}${JSON.stringify(record)}\n`;
		// One write per line with O_APPEND: two writers never interleave inside a line.
		appendFileSync(path, line);
		wholeTo.set(path, size + Buffer.byteLength(line));
	});
}

const isLedgerRecord = (value: unknown): value is LedgerRecord => typeof (value as { type?: unknown } | null)?.type === "string";

/** A run's crash marks: only the newest run's are ever read (`latestRun`). */
const RUN_MARKS: ReadonlySet<string> = new Set(["continuation-point", "recovery", "run-pulse", "planned-restart", "restart-resumed"]);

/** Marks of runs that are over leave memory, never the file. An erasure reads it anew: removed words must not stay. */
function retainLedger(records: readonly LedgerRecord[], from: number): ((record: LedgerRecord) => boolean) | null {
	for (let index = from; from > 0 && index < records.length; index++) if (records[index].type === "discussions-erased") return null;
	let newest: string | undefined;
	for (let index = records.length - 1; index >= 0 && newest === undefined; index--) {
		const record = records[index];
		if (record.type === "run-start") newest = record.runId;
	}
	return (record) => newest === undefined || !RUN_MARKS.has(record.type) || ("runId" in record && record.runId === newest);
}

/**
 * Each line is parsed once per process, so records, and the array until the file changes, are shared between callers:
 * never change them.
 */
export function readLedger(dir: string): readonly LedgerRecord[] {
	return readGrowingJsonl(join(dir, LEDGER_FILE), isLedgerRecord, { retain: retainLedger });
}

/** How many times the task's conversation started over. */
export function conversationGeneration(records: readonly LedgerRecord[]): number {
	let generation = 0;
	for (const record of records) if (record.type === "new-conversation") generation = record.generation;
	return generation;
}

/** pi's session id for the task's current conversation; its file is `<timestamp>_<id>.jsonl` (D2). */
export function harnessSessionId(taskId: string, records: readonly LedgerRecord[] = []): string {
	const generation = conversationGeneration(records);
	return generation ? `dev3-${taskId}-${generation}` : `dev3-${taskId}`;
}

/** Whether a session file in the task's folder holds one of its conversations, the current one or a restarted one. */
export function isHarnessSessionFile(fileName: string, taskId: string): boolean {
	return fileName.endsWith(`_dev3-${taskId}.jsonl`) || new RegExp(`_dev3-${taskId.replace(/[^\w-]/g, "")}-\\d+\\.jsonl$`).test(fileName);
}

const conversations = new WeakMap<readonly LedgerRecord[], readonly LedgerRecord[]>();

/** The records of the current conversation: a restart leaves nothing of the one before waiting or held. */
export function currentConversation(records: readonly LedgerRecord[]): readonly LedgerRecord[] {
	// The same array for the same ledger: what is kept per array is kept after a Restart too.
	let current = conversations.get(records);
	if (!current) {
		let from = records.length;
		while (from > 0 && records[from - 1].type !== "new-conversation") from--;
		current = from ? records.slice(from) : records;
		conversations.set(records, current);
	}
	return current;
}

/** The newest pi that ever started or ended a turn here; an older pi refuses to continue (W8). */
export function newestLedgerPiVersion(records: readonly LedgerRecord[]): string | undefined {
	let newest: string | undefined;
	for (const record of records) {
		if ((record.type !== "run-end" && record.type !== "run-start") || !record.piVersion) continue;
		if (!newest || compareVersions(record.piVersion, newest) > 0) newest = record.piVersion;
	}
	return newest;
}

/** The run-start of `runId`, if the ledger has it. */
export function runStartOf(records: readonly LedgerRecord[], runId: string): Extract<LedgerRecord, { type: "run-start" }> | undefined {
	for (const record of records) if (record.type === "run-start" && record.runId === runId) return record;
	return undefined;
}

/**
 * The time before which this conversation's replies may have been written on another account than `accountId`, or null
 * when none was. Signed or encrypted reasoning from before it must not be replayed (`chat-account-switch` decision).
 * A run without a route ran on the account the conversation was locked to: the `previous` of the first switch, else
 * the account of the first routed run. `now` closes a differing newest run.
 */
export function accountReplayBoundary(all: readonly LedgerRecord[], accountId: string, now = Date.now()): number | null {
	const records = currentConversation(all);
	const first = records.find((record) => record.type === "account" || (record.type === "run-start" && record.route));
	// Nothing routed and no switch yet: every run so far ran on the account the conversation is locked to.
	if (!first) return null;
	// A switch away from an unstamped account: what its runs ran on is unknown, so they never match.
	const locked = first.type === "account" ? first.previous : first.type === "run-start" ? first.route?.accountId : null;
	const starts = records.filter((record) => record.type === "run-start");
	let boundary: number | null = null;
	starts.forEach((start, index) => {
		if ((start.route ? start.route.accountId : locked) === accountId) return;
		const next = starts[index + 1];
		boundary = next ? Date.parse(next.at) : now;
	});
	return boundary;
}

/** Keep an interrupted request ahead of its queue until it recovers or the user chooses what goes next. */
export function lastRunHeld(records: readonly LedgerRecord[], dir: string): boolean {
	const run = latestRun(records);
	if (!run) return false;
	const { end, start } = run;
	if (!end) {
		if (run.planned || run.marked("cancelled")) return true;
		if (!start.checkpoint || run.completed) return false;
		if (!start.inbox?.length) return true;
		// Checkpointing traffic for a possible human steer must not hold unrelated queued work.
		const log = readInboxLog(dir);
		return [...start.inbox, ...run.steers].some(id => {
			const record = log.get(id);
			return !record || record.human || record.user;
		});
	}
	return end.stoppedBy === "user" || end.promptSent === false || end.outcome === "refused" ||
		(!end.stoppedBy && (end.outcome === "error" || end.outcome === "interrupted"));
}

/**
 * The end of the newest run that reached pi, or null: what it ended on (a question, a parked batch) waits until a
 * later turn the model had, the user's answer included, replaces it from its start. A run that never reached pi
 * (refused, failed before its prompt) decided nothing, so what waits stays (review 2576 N2).
 */
function newestReachedEnd(all: readonly LedgerRecord[]): Extract<LedgerRecord, { type: "run-end" }> | null {
	return newestReachedRun(all)?.end ?? null;
}

/** The newest run that reached pi (or still may), with its end once written. */
function newestReachedRun(all: readonly LedgerRecord[]): { start: Extract<LedgerRecord, { type: "run-start" }>; end: Extract<LedgerRecord, { type: "run-end" }> | null } | null {
	const records = currentConversation(all);
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of records) if (record.type === "run-end") ends.set(record.runId, record);
	for (let index = records.length - 1; index >= 0; index--) {
		const record = records[index];
		if (record.type !== "run-start") continue;
		const end = ends.get(record.runId);
		if (end && (end.promptSent === false || end.outcome === "refused")) continue;
		return { start: record, end: end ?? null };
	}
	return null;
}

/**
 * The question an older dev3 left waiting: its newest run ended on it, or was sent beside it. The next turn turns it
 * into a `question-asked` record (`run-turn.ts`), so any later run may go beside it.
 */
export function legacyQuestion(records: readonly LedgerRecord[]): (LegacyQuestion & { at: string }) | null {
	const run = newestReachedRun(records);
	if (run?.end?.question) return { ...run.end.question, at: run.end.at };
	return run?.start.question ? { ...run.start.question, at: run.start.at } : null;
}

/** Questions an older dev3 closed unanswered; `notice` only on the newest dismissal the model has not heard of. */
export function legacySettledQuestions(records: readonly LedgerRecord[]): { toolCallId: string; question: string; outcome: "dismissed" | "withdrawn"; at: string; reason?: string; notice?: string }[] {
	const current = currentConversation(records);
	const unreached = new Set(current.flatMap((record) => (record.type === "run-end" && (record.promptSent === false || record.outcome === "refused") ? [record.runId] : [])));
	const closed = new Map<string, ReturnType<typeof legacySettledQuestions>[number]>();
	let untold: string | null = null;
	for (const record of current) {
		if (record.type === "run-start" && record.dismissalTold && !unreached.has(record.runId)) untold = null;
		if (record.type === "question-dismissed" && !closed.has(record.toolCallId)) {
			closed.set(record.toolCallId, { toolCallId: record.toolCallId, question: record.question, outcome: "dismissed", at: record.at });
			untold = record.toolCallId;
		}
		if (record.type === "run-end" && record.questionWithdrawn && !closed.has(record.questionWithdrawn.toolCallId)) {
			const { toolCallId, reason } = record.questionWithdrawn;
			closed.set(toolCallId, { toolCallId, question: "", outcome: "withdrawn", at: record.at, reason });
		}
	}
	const waiting = untold === null ? undefined : closed.get(untold);
	if (waiting) waiting.notice = `dismissed:${waiting.toolCallId}`;
	return [...closed.values()];
}

/** The batch waiting for the user's approval, with when it parked (H4b-2a). */
export function pendingApproval(records: readonly LedgerRecord[]): (HarnessParked & { parkedAt: string }) | null {
	const end = newestReachedEnd(records);
	return end?.parked ? { ...end.parked, parkedAt: end.at } : null;
}

/** The newest turn, if it ended before its prompt reached the model: the window that sent it gets the text back. */
export function unsentRun(records: readonly LedgerRecord[]): { runId: string; outcome: HarnessTurnOutcome; error?: string } | null {
	const current = currentConversation(records);
	let last: string | null = null;
	for (const record of current) if (record.type === "run-start") last = record.runId;
	const end = last ? current.find((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && record.runId === last) : undefined;
	if (!end || end.promptSent !== false) return null;
	return { runId: end.runId, outcome: end.outcome, ...(end.error ? { error: end.error } : {}) };
}

/** What this chat knows of its extensions' faults, by id: of one code each, since the user last cleared it. */
export function extensionFaults(records: readonly LedgerRecord[]): Map<string, { sha256: string; count: number; last: ChatExtensionFault; hidden?: boolean }> {
	const byId = new Map<string, { sha256: string; count: number; last: ChatExtensionFault; hidden?: boolean }>();
	for (const record of currentConversation(records)) {
		if (record.type === "extension-cleared") byId.delete(record.id);
		if (record.type === "extension-fault-hidden" && byId.has(record.id)) byId.set(record.id, { ...byId.get(record.id)!, hidden: true });
		if (record.type !== "extension-fault") continue;
		const { id, name, sha256, kind, why, at } = record;
		const before = byId.get(id);
		const known = before?.sha256 === sha256 ? before : undefined;
		const count = (known?.count ?? 0) + (countsToPause(kind) ? 1 : 0);
		const paused = known?.last.paused || pausesAtOnce(kind) || count >= EXTENSION_FAULTS_TO_PAUSE;
		// What paused it stays the reason shown.
		byId.set(id, { sha256, count, last: known?.last.paused ? known.last : { id, name, kind, why, paused, at } });
	}
	return byId;
}

/** Faults since the newest run began that its agent was not told of: a load fault it heard of in that very run. */
export function untoldExtensionFaults(records: readonly LedgerRecord[]): Extract<LedgerRecord, { type: "extension-fault" }>[] {
	const current = currentConversation(records);
	const start = current.map((record) => record.type).lastIndexOf("run-start");
	return current.slice(start + 1).filter((record): record is Extract<LedgerRecord, { type: "extension-fault" }> => record.type === "extension-fault" && countsToPause(record.kind) && !pausesAtOnce(record.kind));
}

/** The wait the newest run is in, until another run starts or it is called off. */
export function openRetryWait(records: readonly LedgerRecord[]): Extract<LedgerRecord, { type: "retry-wait" }> | null {
	for (let index = records.length - 1; index >= 0; index--) {
		const record = records[index];
		if (record.type === "retry-wait") return record;
		if (record.type === "retry-wait-over" || record.type === "run-start" || record.type === "new-conversation") return null;
	}
	return null;
}

/** The current conversation's runs, without the long retries that did nothing: a night of them would crowd out the rest. */
function startsShown(records: readonly LedgerRecord[]): (readonly [string, string])[] {
	const starts = currentConversation(records).filter((record) => record.type === "run-start");
	return starts.flatMap(({ runId, at, longRetry }, index) => (longRetry && (starts[index + 1]?.longRetry?.attempt ?? 0) > longRetry.attempt ? [] : [[runId, at] as const]));
}

/** When each run of the current conversation started, by run id: written before pi sees the prompt. */
export function runStarts(records: readonly LedgerRecord[]): Record<string, string> {
	const starts = startsShown(records);
	return Object.fromEntries(starts.slice(-MAX_RUN_STARTS));
}

const newestRuns = (records: readonly LedgerRecord[]): ReadonlySet<string> => new Set(Object.keys(runStarts(records)));

/**
 * When the runs that wrote messages stored from `from` to `to` started, by run id, with the one that started next: a
 * message belongs to the last run started at or before it, so the next start says where the last one's messages end.
 */
export function runStartsBetween(records: readonly LedgerRecord[], from: string, to: string): Record<string, string> {
	const starts = startsShown(records);
	let first = 0;
	while (first + 1 < starts.length && starts[first + 1][1] <= from) first++;
	const next = starts.findIndex(([, at]) => at > to);
	return Object.fromEntries(starts.slice(first, next < 0 ? undefined : next + 1));
}

/** The account each run `runStarts` names was sent on, by run id; a run from before routes has none. */
export function runAccounts(records: readonly LedgerRecord[], shown = newestRuns(records)): Record<string, { accountId: string; provider: string | null }> {
	const accounts: Record<string, { accountId: string; provider: string | null }> = {};
	for (const record of currentConversation(records)) {
		if (record.type === "run-start" && record.route && shown.has(record.runId)) accounts[record.runId] = { accountId: record.route.accountId, provider: record.route.model?.provider ?? null };
	}
	return accounts;
}

/** The numbers the runs `runStarts` names ended with, by run id: a footer for each, never one for a run long gone. */
export function runStats(records: readonly LedgerRecord[], shown = newestRuns(records)): Record<string, HarnessTurnStats> {
	const stats: Record<string, HarnessTurnStats> = {};
	for (const record of currentConversation(records)) {
		if (record.type === "run-end" && record.stats && shown.has(record.runId)) stats[record.runId] = record.stats;
	}
	return stats;
}

/** The profile topics of each shown run's answer, by run id: the levels its agent recorded first, then those it named. */
export function runTopics(records: readonly LedgerRecord[], shown = newestRuns(records)): Record<string, HarnessAnswerTopic[]> {
	const topics: Record<string, HarnessAnswerTopic[]> = {};
	for (const record of currentConversation(records)) {
		if ((record.type !== "run-end" && record.type !== "level-guess") || !shown.has(record.runId)) continue;
		const run = (topics[record.runId] ??= []);
		const add = (topic: HarnessAnswerTopic) => {
			const known = run.findIndex((each) => each.id === topic.id);
			if (known < 0) run.push(topic);
			else run[known] = { ...topic, ...run[known] };
		};
		if (record.type === "run-end") for (const topic of record.topics ?? []) add(topic);
		else add({ id: record.topicId, guess: { ...(record.previous ? { previous: record.previous } : {}), ...(record.first ? { first: true } : {}) } });
	}
	return Object.fromEntries(Object.entries(topics).filter(([, run]) => run.length));
}

/** A stale unmatched start cannot make a later settled turn, or a new conversation, look interrupted. */
export function latestRun(records: readonly LedgerRecord[]) {
	const current = currentConversation(records);
	for (let i = current.length - 1; i >= 0; i--) {
		const start = current[i];
		if (start.type !== "run-start") continue;
		const following = current.slice(i + 1);
		const end = following.find((r): r is Extract<LedgerRecord, { type: "run-end" }> => r.type === "run-end" && r.runId === start.runId);
		const marks = following.filter((r): r is Extract<LedgerRecord, { type: "recovery" }> => r.type === "recovery" && r.runId === start.runId);
		const marked = (state: typeof marks[number]["state"]) => marks.some((m) => m.state === state);
		const last = marks.filter((m) => m.state !== "quit").pop();
		const retries = marks.reduce((used, m) => Math.max(used, m.attempt ?? 0), start.retries ?? 0);
		const returned = returnedSteers(following, start.runId);
		const steers = following.flatMap(r => r.type === "steer" && r.runId === start.runId && !returned.includes(r.inbox) ? [r.inbox] : []);
		let boundary: Extract<LedgerRecord, { type: "continuation-point" }> | undefined;
		let planned: Extract<LedgerRecord, { type: "planned-restart" }> | undefined;
		let pulse: string | undefined;
		/** Its last request failed, and nothing came after. */
		let stalled = false;
		/** It gave its final answer; a message taken after that opens the turn again. */
		let completed = false;
		let answeredSteers = 0;
		for (const r of following) {
			if (!("runId" in r) || r.runId !== start.runId) continue;
			if (r.type === "recovery" && r.state !== "quit") stalled = r.state === "failed" || r.state === "blocked";
			if (r.type === "recovery" && r.state === "completed") {
				completed = true;
				answeredSteers = boundary?.point.steers?.length ?? 0;
			}
			if (r.type === "continuation-point") {
				stalled = false;
				if ((r.point.steers?.length ?? 0) > answeredSteers) completed = false;
			}
			if (r.type === "recovery" && r.state === "partial") boundary = undefined;
			if (r.type === "continuation-point") boundary = r;
			if (r.type === "planned-restart") planned = r;
			if (r.type === "restart-resumed") planned = undefined;
			if (r.type === "run-pulse") pulse = r.at;
		}
		return { start, end, marked, last, retries, steers, boundary, pulse, stalled, completed, planned: !end && !marked("cancelled") ? planned : undefined };
	}
	return null;
}

export function lastRunInterrupted(records: readonly LedgerRecord[]): boolean {
	const run = latestRun(records);
	return !!run && !run.planned && !run.end && !run.completed && !run.marked("cancelled");
}

/** The MCP servers each shown run could not use (ledger `run-end.mcp`), by run id: a note under that run. */
export function runMcpProblems(records: readonly LedgerRecord[], shown = newestRuns(records)): Record<string, HarnessMcpProblem[]> {
	const problems: Record<string, HarnessMcpProblem[]> = {};
	for (const record of currentConversation(records)) {
		if (record.type === "run-end" && record.mcp?.length && shown.has(record.runId)) problems[record.runId] = record.mcp;
	}
	return problems;
}

/** The steers, and messages it began with, of `runId` that went back to the queue after dev3 died in it, or to the user. */
export function returnedSteers(records: readonly LedgerRecord[], runId: string): string[] {
	return records.flatMap((record) => (record.type === "steers-returned" && record.runId === runId ? record.inbox : []));
}

/** The same for every run at once: asking `returnedSteers` for each record reads the whole ledger each time. */
export function steerReturned(records: readonly LedgerRecord[]): (runId: string, inbox: string) => boolean {
	const returned = new Map<string, Set<string>>();
	for (const record of records) {
		if (record.type !== "steers-returned") continue;
		const ofRun = returned.get(record.runId) ?? new Set();
		for (const inbox of record.inbox) ofRun.add(inbox);
		returned.set(record.runId, ofRun);
	}
	return (runId, inbox) => !!returned.get(runId)?.has(inbox);
}

/** Turns that started and never ended: they died with the dev3 that ran them. */
export function unfinishedRuns(records: readonly LedgerRecord[]): string[] {
	const open = new Set<string>();
	for (const record of records) {
		if (record.type === "run-start") open.add(record.runId);
		else if (record.type === "run-end") open.delete(record.runId);
	}
	return [...open];
}
