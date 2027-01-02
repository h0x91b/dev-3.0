import type { ChatExtensionFault } from "./extension-faults";
import type { DecisionKind } from "./coordinator-autonomy";
import type { TaskPriority } from "./types/task-priority";
import type { HarnessSubagentRole, OwnSubagentRef, RouteProblem, SubagentRoute } from "./harness-subagent-roles";
import { type HarnessImageGenResult, IMAGE_GEN_TOOL } from "./image-gen";
import type { HarnessAway } from "./harness-away";
import { type HarnessNewsQuote, NEWS_QUOTE_HEADER, parseNewsQuote } from "./harness-news-quote";
import type { ChatHandoff } from "./harness-chats";
import type { HarnessDiscussion, HarnessDiscussionPart, HarnessDiscussionPreview } from "./harness-discussions";
import type { HarnessAnswerTopic } from "./harness-answer-topics";
import type { HarnessMcpProblem } from "./harness-mcp";
import type { HarnessProviderFailure } from "./harness-provider-failure";
import type { HarnessContextManifest } from "./harness-context";
import type { HarnessContextChoicesState } from "./harness-context-choices";
import type { HarnessContextBudgets, ModelContext } from "./harness-context-budget";
import { type BorrowedSignIn, type HarnessSignIn, type HarnessSignInKind, hasSubscription, providerFamily } from "./harness-accounts";

/**
 * What the renderer sees of a harness task's conversation (design D4, H2b, H3a): user messages,
 * assistant messages as text, thinking and tool blocks, the composer's account and model, and the
 * live turn's push events.
 */

/** A tool's result, clipped for the wire: what a card shows, not what the model saw. */
export interface HarnessToolResult {
	text: string;
	isError: boolean;
	/** The unified patch an edit made (pi's `details.patch`). */
	patch?: string;
	/** dev3 held the call back (an approval, a cancel): it never ran, and nothing failed. */
	notRun?: true;
	/** The question an `ask_user` call asked, as its result names it. */
	questionId?: string;
	/** That call waited, and its result is the user's answer. */
	answered?: true;
	/** A `subagent` call's child, as a dev3 that ran it inside the call stored it (H9). */
	subagent?: HarnessSubagentSummary;
	/** A `subagent` call started this child and returned: its answer arrives later as a `HarnessSubagentPart`. */
	subagentStarted?: HarnessSubagentStart;
	/** The agent shortened this result in its own context (H10a): it reads this instead of the text here. */
	contextReplacement?: string;
	/** Tool start to result, as pi timed it; absent when the call never ran or pi recorded no time (results before pi 1.7). */
	durationMs?: number;
	/**
	 * A `bash` call's exit code: the code pi's error names, or 0 inferred for a result that did not fail (pi's bash fails
	 * every non-zero exit). Absent when it never exited (timeout, abort). Show `exit N` only with `isError`.
	 */
	exitCode?: number;
	/** A `bash` call whose command went on in the background: no exit code yet, and its end comes on its own. */
	background?: true;
	/** Lines of the whole text, set only when `text` was clipped: what a card counts ("184 lines") then. */
	lines?: number;
	/** The user aborted this call while it ran: `text` is its partial output, and the model was told not to rerun it. */
	userAborted?: true;
	/** The stored card of an `offer_task_message` or `show_permission_requests` call: it asks the host for everything it shows. */
	offerId?: string;
	/** An `image_gen` call's image, or why there is none. */
	imageGen?: HarnessImageGenResult;
}

/**
 * The answer to the user's Abort of one running call. `aborting`: its cancel is on its way, the call settles as
 * aborted. `not-running`: it already ended (or never started under that id). `stale`: the chat runs another turn, or
 * none. `unsupported`: the tool cannot stop on its own. `ambiguous`: the provider gave two running calls one id.
 * `unknown`: no id at all.
 */
export type HarnessToolAbortOutcome = "aborting" | "not-running" | "stale" | "unsupported" | "ambiguous" | "unknown";

/** dev3's own tool that starts a subagent: the host and the renderer name it from here. */
export const SUBAGENT_TOOL = "subagent";
/** A coordinator's tool that starts a job the user just asked for. */
export const START_JOB_TOOL = "start_job";

/** What an agent writes to a subagent it started stands between these in the subagent's session. */
export const AGENT_MESSAGE_OPEN = "<agent-message>\n";
export const AGENT_MESSAGE_CLOSE = "\n</agent-message>";

/** How each of them starts in the session. */
export const AGENT_MESSAGE_LEAD = "[dev3] Message from the agent that started you.";

/** What a subagent's first message holds besides: the task it was started with. */
export const withoutAgentMessages = (text: string): string => text.split(AGENT_MESSAGE_LEAD)[0].trim();

/** The messages of its parent's that one user message of a subagent's session holds, as they were written. */
export const agentMessages = (text: string): string[] => text.split(AGENT_MESSAGE_OPEN).slice(1).map((rest) => rest.split(AGENT_MESSAGE_CLOSE)[0]);

/** dev3's own tool that shows or stops a command of `bash` that runs in the background. */
export const BACKGROUND_COMMAND_TOOL = "background_command";

/** The tools a user may abort one call of while the turn goes on. A subagent is not a call: `stopHarnessSubagent` stops it. */
export const ABORTABLE_TOOLS: ReadonlySet<string> = new Set(["bash", IMAGE_GEN_TOOL]);

/** What a `subagent` call returned at once: the child it started, which goes on without it. */
export interface HarnessSubagentStart {
	subagentId: string;
	/** The short name the agent and the user call it by (`sub-1a2b3c4d`). */
	handle: string;
	label: string;
	role: HarnessSubagentRole;
	own?: OwnSubagentRef;
	/** It started with a copy of the parent's conversation. */
	fork?: boolean;
	/** From 2 on: it goes on with what it did before, on a new message of its parent's. */
	run?: number;
	/** What the call did when it started none: wrote to one that had not ended, or stopped it. */
	act?: "message" | "stop";
	/** The call did not start it: the user had to choose who runs it first. */
	choosing?: true;
}

/** `setup`: dev3 finds who runs it. `choosing`: it has not started and waits for the user to say who does. `approval`: it runs, and one of its calls waits for the user. */
export type HarnessSubagentState = "setup" | "choosing" | "queued" | "running" | "approval" | "aws-sign-in" | "stopping";

/** A subagent that has not finished, as the area above the composer lists it. */
export interface HarnessActiveSubagent extends HarnessSubagentStart {
	toolCallId: string;
	state: HarnessSubagentState;
	model: string | null;
	modelLabel: string | null;
	/** Clipped; the transcript has it whole. */
	task: string;
	/** What its parent wrote to it since, clipped, oldest first. */
	messages?: string[];
	startedAt: string;
	/** Who runs it, once that is settled. Holds the account's name: a view masks it. */
	route?: SubagentRoute;
	/** Another dev3 process runs it: only that one can stop it. */
	elsewhere?: true;
}

/** The conversation's subagents: those at work in launch order, and finished ones the agent has not read yet, in the order they finished. */
export interface HarnessSubagents {
	active: HarnessActiveSubagent[];
	results: HarnessSubagentPart[];
	/** Finished ones the user pressed Restart on, by id: once is enough. */
	restarted: string[];
}

/** A `bash` command that runs beside the conversation, as the area above the composer lists it. */
export interface HarnessActiveCommand {
	commandId: string;
	/** The short name the agent calls it by (`cmd-1a2b3c4d`). */
	handle: string;
	toolCallId: string;
	/** Clipped and made visible. */
	command: string;
	/** The agent's own words for it: a command from before titles, or one that moved by itself, has none. */
	title?: string;
	state: "running" | "stopping";
	/** How long it had run when this was sent: a view counts on from there, on its own clock. */
	elapsedMs: number;
	/** Another dev3 process runs it: only that one can stop it. */
	elsewhere?: true;
	/** Silent or running for so long that dev3 no longer waits for its end: it may hang. */
	stuck?: true;
	/** A server or a watcher, as the agent said: it need not end. */
	service?: true;
}

/** A look at a running background command. */
export interface HarnessCommandOutput {
	/** The end of its output so far; null once it has ended, or when this dev3 does not run it. */
	output: string | null;
	/** Since its last output; null when it printed nothing yet, absent when dev3 cannot tell. */
	quietMs?: number | null;
}

/** A background command that ended badly while others run on: the views name it until the user has seen it or written. */
export interface HarnessFailedCommand {
	commandId: string;
	/** Clipped and made visible. */
	command: string;
	title?: string;
	cause: "exited" | "timed-out" | "interrupted";
	/** Only for one that exited. */
	exitCode?: number;
}

/** What a chat with no turn running waits for: work whose end wakes the agent, so the task is not done. */
export interface HarnessBackgroundWork {
	subagents: number;
	commands: number;
	/** The card waited for these commands as long as it does: they run on, and it says so where it went. */
	released?: true;
	/** The one that has run longest, clipped and made visible. */
	command?: string;
	title?: string;
	/** How long it had run when this was sent. */
	elapsedMs?: number;
	/** The coordinator its question waits for; `asked`: that one asked the user. */
	coordinator?: { seq: number; asked?: true };
}

/** The conversation's background commands: those running in launch order, and ended ones the agent has not read yet. */
export interface HarnessCommands {
	active: HarnessActiveCommand[];
	results: HarnessCommandPart[];
	/** Oldest first; absent when there is none. */
	failed?: HarnessFailedCommand[];
}

/** An ended background command, delivered to the agent as a message dev3 wrote. */
export interface HarnessCommandPart {
	kind: "command";
	commandId: string;
	handle: string;
	toolCallId: string;
	command: string;
	title?: string;
	/** `interrupted`: dev3 closed or restarted while it ran. */
	cause: "exited" | "stopped" | "timed-out" | "interrupted";
	/** Only for one that exited. */
	exitCode?: number;
	durationMs?: number;
	/** The end of its output, clipped and made visible. */
	output: string;
}

/** A background command that still runs, as a reminder names it. */
export interface HarnessRunningCommand {
	commandId: string;
	handle: string;
	command: string;
	title?: string;
	elapsedMs: number;
	/** Since its last output; null when it printed nothing yet, absent when dev3 could not tell. */
	quietMs?: number | null;
}

/** dev3's reminder that the agent's background commands still run. */
export interface HarnessCommandsRunningPart {
	kind: "commands-running";
	commands: HarnessRunningCommand[];
}

/** The user's Restart of a failed subagent, delivered to the agent as a message dev3 wrote. */
export interface HarnessSubagentRestartPart {
	kind: "subagent-restart";
	subagentId: string;
	handle: string;
	label: string;
	role: HarnessSubagentRole;
	own?: OwnSubagentRef;
}

/** A subagent that waits for the user to choose who runs it, as its parent was told. `again`: it was told before. */
export interface HarnessSubagentWaitsPart {
	kind: "subagent-waits";
	subagentId: string;
	handle: string;
	label: string;
	again?: true;
}

/** A finished subagent's result, delivered to the agent as a message dev3 wrote. */
export interface HarnessSubagentPart {
	kind: "subagent";
	handle: string;
	toolCallId: string;
	subagent: HarnessSubagentSummary;
	/** Its answer, clipped and made visible; the agent got more of it. */
	answer: string;
	stopCause?: "wall-deadline" | "idle-deadline" | "cancelled" | "user-aborted" | "agent-stopped";
	error?: string;
	/** What its parent wrote to it while it ran or waited, clipped, oldest first. */
	messages?: string[];
	/** A message came too late for this run: it goes on with it, and another result follows. */
	goesOn?: true;
}

/** One subagent as its result describes it: what its card shows once it is over. */
export interface HarnessSubagentSummary {
	/** `<parent run>:sub:<spawn>`: the transcript RPC's key and the inspector's tab id. Results stored before v1.67 may repeat theirs. */
	subagentId: string;
	/** The stored result's pi entry id; absent on a result pushed before it was stored. Names that one result even when an old id repeats. */
	entryId?: string;
	/** The card's identity: `subagentId`, or `entry:<entryId>` for a result stored before ids were unique. */
	cardId: string;
	label: string;
	role: HarnessSubagentRole;
	own?: OwnSubagentRef;
	/** It started with a copy of the parent's conversation. */
	fork?: boolean;
	model: string | null;
	/** The model's display name, when the account knew it. */
	modelLabel: string | null;
	/** Who ran it; absent when nobody could, and on results stored before roles had accounts. */
	route?: SubagentRoute;
	/** Why nobody could run it. */
	problem?: RouteProblem;
	/** Why its provider did not answer. */
	failure?: HarnessProviderFailure;
	/** From 2 on: it went on with its earlier work. */
	run?: number;
	outcome: HarnessTurnOutcome;
	usage: HarnessSubagentUsage;
	durationMs: number;
	/** Calls it asked to run that never ran: gated and unanswered, or waiting beside those. */
	notRun: number;
	/** Tool calls it started; absent on results stored before v1.68. */
	toolCalls?: number;
}

export type HarnessBlock =
	/** Markdown from the agent. */
	| { kind: "text"; text: string }
	/** `durationMs`: pi's start of it to its end, as dev3 timed the stream; absent when no dev3 watched it stream. */
	| { kind: "thinking"; text: string; redacted?: true; shortened?: true; durationMs?: number }
	/** A tool call; `result` is absent until the tool has ended. */
	| { kind: "tool"; id: string; name: string; args: Record<string, unknown>; result?: HarnessToolResult; shortened?: true };

/** The blocks a message streams before pi stores it: text and thinking (tools arrive as their own events). */
export type HarnessStreamBlock = Extract<HarnessBlock, { kind: "text" | "thinking" }>;

interface HarnessMessageBase {
	/** pi's session entry id. */
	id: string;
	/** ISO time of the session entry. */
	at: string;
	/** The agent folded this message into a topic summary in its own context: the id of the message carrying it. */
	topic?: string;
	/** Entries between this message and the one before it are missing from the session file. */
	gap?: true;
}

/** A finished topic the agent folded into one summary in its own context (`context_fold`); the history keeps it whole. */
export interface HarnessTopicFold {
	messages: number;
	userMessages: number;
	/** User messages it kept word for word. */
	kept: number;
	done: string;
	decided: string;
	open: string;
	freedTokens: number;
}

/** Who sent a message dev3 delivered to the agent, as dev3 recorded it at delivery: never read back out of the text. */
export type HarnessMessageSender =
	/** `ref` is the sender's `<seq:N>` (or id) as the receiver resolves it; `role` its task type, when not standard. */
	| { kind: "task"; ref: string; title?: string; role?: string }
	/** An external sender (`dev3 message --as-sender`): self-asserted, it attributes and does not prove. */
	| { kind: "external"; id: string; label: string }
	/** A reminder this task's own agent set earlier (`dev3 message --in`, `--remind-me-in`). `label` is what an older dev3 shows. */
	| { kind: "reminder"; label: string }
	/** The user pressed a button this extension drew in the chat: `label` is its name, the words are its own. */
	| { kind: "extension"; id: string; label: string };

/** A message another agent sent, as dev3 delivered it: sender, subject and body from the delivery's own record. */
export interface HarnessAgentMessagePart {
	kind: "agent-message";
	from: HarnessMessageSender;
	subject?: string;
	body: string;
}

/** Known sender of a delivered prompt. Absence is never evidence of a human sender. */
export type HarnessInboxOrigin = "user" | HarnessAgentMessagePart;

/** `images`: how many of the turn's images, in order, came with these words, when several messages went as one turn. */
export interface HarnessTextPart {
	kind: "text";
	text: string;
	images?: number;
}

/**
 * One piece of a user-role turn. Only the host makes an `agent-message` part, from what it recorded when it
 * delivered that message; text that merely looks like an envelope stays `text`.
 */
export type HarnessUserPart = HarnessTextPart | HarnessAgentMessagePart | HarnessPastedPart | HarnessQuestionPart | HarnessDiscussionPart | HarnessSubagentPart | HarnessSubagentRestartPart | HarnessSubagentWaitsPart | HarnessCommandPart | HarnessCommandsRunningPart;

/**
 * Text the user pasted as a chip (A2): it went to the model inside the prompt, and the host matched it against its own
 * record of what it sent. Only its size travels; `readHarnessPastedText` reads the text by `index`.
 */
export interface HarnessPastedPart {
	kind: "pasted";
	/** Its place among the message's pasted texts. */
	index: number;
	lines: number;
	chars: number;
	/** It is a line of "While you were away" the user asks about: the agent's words, not theirs. */
	news?: HarnessNewsQuote;
}

/** A block of a user message the agent folded into its summary in its own context (`context_edit` fold). */
export interface HarnessBlockFold {
	/** Its number in the message, as the agent's tools name it. */
	block: number;
	kind: "fenced" | "image";
	lines?: number;
	chars?: number;
	/** What the agent's context holds in its place. */
	summary: string;
	/** Where it sits in the stored text, so a pasted chip that is exactly this block can say it is folded. */
	at?: [number, number];
	/** The pasted chip it is, by `HarnessPastedPart.index`. */
	paste?: number;
	/** The image it is, by `HarnessMessageImage.index`. */
	image?: number;
}

export const isPastedPart = (part: HarnessUserPart): part is HarnessPastedPart => part.kind === "pasted";

/** A message longer than this is refused rather than sent; pasted text counts, as part of the prompt. About 1 MB. */
export const MAX_MESSAGE_CHARS = 1_000_000;

/**
 * A message estimated past this share of the model's context window is refused before it is sent: it would leave no
 * room to answer, and once stored it would stay the newest message of every later request.
 */
export const MESSAGE_WINDOW_SHARE = 0.8;

/** A message's tokens as the context tools estimate them: four characters each. */
export const messageTokens = (chars: number): number => Math.ceil(chars / 4);

/** The most tokens one message may hold on a context window of `contextWindow` tokens. */
export const windowMessageTokens = (contextWindow: number): number => Math.floor(contextWindow * MESSAGE_WINDOW_SHARE);

/** The most characters one message may hold on that window: `overContextWindow` passes them and refuses one more. */
export const windowMessageChars = (contextWindow: number): number => windowMessageTokens(contextWindow) * 4;

/** Whether a message of `chars` characters is too big for a context window of `contextWindow` tokens; an unknown window passes. */
export function overContextWindow(chars: number, contextWindow: number | null | undefined): boolean {
	return typeof contextWindow === "number" && contextWindow > 0 && messageTokens(chars) > windowMessageTokens(contextWindow);
}

/** A paste this long becomes a chip instead of filling the message box. */
export const PASTE_CHIP_MIN_LINES = 20;
export const PASTE_CHIP_MIN_CHARS = 2_000;
/** Per message; their text counts toward the message's own character limit. */
export const MAX_PROMPT_PASTES = 8;

/** Lines as the chip counts them: a trailing newline ends the last line, it does not start one. */
export function pastedLineCount(text: string): number {
	if (text === "") return 0;
	return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

export function isChipPaste(text: string): boolean {
	return text.length >= PASTE_CHIP_MIN_CHARS || pastedLineCount(text) >= PASTE_CHIP_MIN_LINES;
}

/** Between the typed text and each paste in the prompt the host builds: fixed, so the split walks exact lengths. */
export const PROMPT_SEPARATOR = "\n\n";

function fenceFor(text: string): string {
	let longest = 0;
	for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
	return "`".repeat(Math.max(3, longest + 1));
}

function pasteHeader(text: string): string {
	if (parseNewsQuote(text)) return NEWS_QUOTE_HEADER;
	const lines = pastedLineCount(text);
	return `Pasted text (${lines === 1 ? "1 line" : `${lines} lines`}):\n`;
}

/** A paste as the model reads it: under a header, fenced longer than any backtick run inside it. */
export function pastedPiece(text: string): string {
	const fence = fenceFor(text);
	return `${pasteHeader(text)}${fence}\n${text}\n${fence}`;
}

/**
 * The length of the prompt the host builds from `typed` (trimmed) and `pastes`: the one count both the composer and
 * the host hold against `MAX_MESSAGE_CHARS`, taken without building or hashing anything.
 */
export function composedPromptLength(typed: string, pastes: readonly string[]): number {
	const pieces = (typed ? 1 : 0) + pastes.length;
	const pasted = pastes.reduce((sum, text) => sum + pasteHeader(text).length + 2 * fenceFor(text).length + 2 + text.length, 0);
	return typed.length + pasted + Math.max(0, pieces - 1) * PROMPT_SEPARATOR.length;
}

/** An image the user attaches to a message: pi takes it as base64 (`ImageContent`) and stores it in the session. */
export interface HarnessPromptImage {
	/** Base64 of the file's bytes, no `data:` prefix. */
	data: string;
	mimeType: string;
}

/** A message the session has not stored yet: a queued or steered one by its inbox id, or the running turn's prompt. */
export type HarnessPendingSource = { inbox: string } | { run: string };

/** The image types every vision model takes; the host checks the bytes, not the declared type. */
export const HARNESS_PROMPT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;
/** Per message: how many images, how large each, and all of them together (one RPC carries them). */
export const MAX_PROMPT_IMAGES = 8;
export const MAX_PROMPT_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_PROMPT_IMAGES_BYTES = 16 * 1024 * 1024;

/** A stored picture as a data URL; null when it is gone, `removed` when dev3 took its file after the task closed. */
export type HarnessPictureRead = string | null | { removed: true };

/** An image on a stored user message: only what to ask for, its bytes are read one at a time on demand. */
export interface HarnessMessageImage {
	/** Its place among the message's images, for `readHarnessMessageImage`. */
	index: number;
	mimeType: string;
	/** Its decoded size and pixel size, read by the host; absent when it could not tell. */
	bytes?: number;
	width?: number;
	height?: number;
}

export type HarnessTranscriptMessage = HarnessMessageBase &
	(
		| {
				role: "user";
				/** As pi stored it, without {@link imageNotes}. */
				text: string;
				/** What pi added after the text about images it resized: recovery compares the stored prompt with it, no view shows it. */
				imageNotes?: string;
				/** Set when dev3 delivered this turn from its inbox and every piece matches what it recorded. */
				parts?: HarnessUserPart[];
				/** Images the user attached, as metadata: never their bytes. */
				images?: HarnessMessageImage[];
				/** Blocks the agent folded in its own context; this message keeps them whole. */
				folds?: HarnessBlockFold[];
				/** It carries a topic the agent folded, starting with it. */
				topicFold?: HarnessTopicFold;
				/** The user edited it: it replaced an earlier message, which stays in the session on its own branch. */
				edited?: true;
				/** The user steered the running turn with it: pi took it in at a step boundary, mid-run. */
				steered?: true;
				/** Only on turns older dev3 versions ran: whether it went beside the waiting question or answered it. */
				question?: { kind: "aside" | "answer"; toolCallId: string };
		  }
		| {
				role: "assistant";
				blocks: HarnessBlock[];
				/** `provider/model` that wrote it. */
				model?: string;
				/** Set when it ended in an error. */
				error?: string;
				/** Why the provider did not answer, when dev3 could tell. */
				failure?: HarnessProviderFailure;
				/** pi cut this reply short. Only the run ledger says who stopped it. */
				stopped?: true;
				/** The agent dropped this reply, with its tool results, from its own context (H10a); it stays here. */
				dropped?: true;
		  }
		| {
				/** What came of a parked batch (H4b-2a), as dev3's extension recorded it in the session. */
				role: "approval";
				decision: HarnessApprovalDecision;
				/** The parked calls' ids. */
				parked: string[];
				/** The calls dev3 ran after the user approved them, with their results; empty otherwise. */
				blocks: HarnessBlock[];
		  }
		| {
				/** dev3's instruction to resume an interrupted turn. Plain-text readers keep the original. */
				role: "crash-continuation";
				blocks: [{ kind: "text"; text: string }];
				error?: never;
				stopped?: never;
		  }
		| {
				/** The provider refused images for this model, so dev3 left them out. Plain-text readers keep the original. */
				role: "images-left-out";
				/** Whether any was the user's own attachment, and any a tool's. */
				attached: boolean;
				returned: boolean;
				/** The model takes no image from a tool in this chat: later ones are left out too. */
				toolImages: boolean;
				/** The request held more images than the provider takes: the oldest are left out. */
				tooMany: boolean;
				blocks: [{ kind: "text"; text: string }];
				error?: never;
				stopped?: never;
		  }
		| {
				/** pi summarized what came before for the model (`/compact`, or its own limit); the messages stay here. */
				role: "compaction";
				/** The context's size before, when pi recorded it. */
				tokensBefore: number | null;
		  }
	);

/** What the user decided about a parked batch, or why it could not run. */
export type HarnessApprovalDecision = "run" | "deny" | "replaced" | "expired" | "changed" | "unknown";

/** One call of a batch parked for the user's approval (H4b-2a). */
export interface HarnessParkedCall {
	toolCallId: string;
	name: string;
	/** sha256 of the arguments as stored in the session: checked again before the call runs. */
	argsHash: string;
	/** Whether this call is what asked for the approval; the rest of its batch only waits with it. */
	gated: boolean;
	/** One line for the card: a bash command, a path, or the tool's name. */
	summary: string;
	/** An MCP tool's server approval when it parked: replayed only while that same approval is loaded. */
	mcpApproval?: string;
	/** Who registered the tool when it parked (pi's `sourceInfo.path`): another one under the same name never runs. */
	source?: string;
}

/** A parked call as the card shows it: in full, so the user sees exactly what Run would run (review 2577 W5). */
export interface HarnessApprovalCall extends HarnessParkedCall {
	/** A bash command as is, any other call's arguments as JSON; null when too large to review here, or no longer stored as parked. */
	detail: string | null;
	/** The agent's own words for a background command: beside the command, never in its place. */
	title?: string;
	/** The file it writes, in a plain folder: the card then asks in plain words. */
	file?: HarnessApprovalFile;
}

/** Exactly one of `content`, the whole new text, and `edits`. */
export interface HarnessApprovalFile {
	/** From the folder, or in full when `outside`. */
	path: string;
	exists: boolean;
	outside?: true;
	content?: string;
	edits?: { before: string; after: string }[];
}

/** A batch the agent's last turn parked, waiting for the user. */
export interface HarnessApproval {
	calls: HarnessApprovalCall[];
	/** When the host parked it: with the calls' hashes, what a decision is bound to (review 2577 W4). */
	parkedAt: string;
	/** Why it can no longer run: the worktree's HEAD moved, or it waited past its age. Null while it can. */
	expired: "head" | "age" | null;
	/** False when a call could not be shown in full: Run is not offered, the user can still decline or write. */
	reviewable: boolean;
	/** Asked inside the running turn (H4b-2b): answered there, or parked once `until` passes unanswered. */
	live?: { until: string };
	/** Asked by a subagent (H9), whether or not its parent's turn still runs: unanswered, its calls do not run and the subagent stops; Don't run lets it go on. */
	subagent?: { id: string; label: string };
	/** The task works right in this folder of the user's. */
	folder?: string;
}

/** What a decision names: the batch parked at `parkedAt` with exactly these argument hashes, in order. */
export interface HarnessApprovalBinding {
	parkedAt: string;
	argsHashes: string[];
}

/** One decision of a decision sheet: options to pick from, or none for the user's own words. */
export interface HarnessQuestionItem {
	question: string;
	options: string[];
	/** Any number of options may be picked, not one. */
	multiple?: true;
	/** The option the agent advises: marked, never picked for the user. */
	recommended?: string;
}

/** The answer to one item: option indexes, the user's own words, or both. */
export interface HarnessQuestionPick {
	options: number[];
	text?: string;
}

/** What dev3 adds for the agent under the answer to a picture question whose file is no longer what the user saw. */
export const changedPictureNote = (path: string, copy: string): string => `[dev3] ${path} changed after the user was asked. The picture they chose: ${copy}`;

/** An answer as the user gave it, without that note: the chat shows it as their own words. */
export const answerWithoutNote = (answer: string): string => answer.replace(/\n\n\[dev3\] [^\n]+ changed after the user was asked\. The picture they chose: [^\n]+$/, "");

/** A question that no longer waits. `undelivered`: the user answered, and the agent has not read it yet. */
export interface HarnessSettledQuestion {
	id: string;
	toolCallId: string;
	outcome: "answered" | "dismissed" | "withdrawn";
	at: string;
	answer?: string;
	/** Why the agent withdrew it. */
	reason?: string;
	undelivered?: true;
	/** From the host's record, for a decision sheet and a picture question: the transcript may clip the call. */
	options?: string[];
	items?: HarnessQuestionItem[];
	pictures?: number;
	/** What was picked: one entry per item, or one for a picture question. */
	picks?: HarnessQuestionPick[];
	/** The option picked with words beside it; `answer` holds both. */
	option?: number;
	/** A coordinator's answer dev3 held back from the task that asked: what else the user wrote there was unclear. */
	held?: true;
	/** Of a held answer: no hand-over is owed any more. */
	handedOver?: true;
	/** What the user typed in its topic beside the answer, which goes to that task too. */
	beside?: string[];
	/** The topic it belongs to, with what its card needs once the transcript is out of reach. */
	topicId?: string;
	question?: string;
	/** The agent recorded it from the user's own words. */
	fromChat?: true;
	/** It came through the task's coordinator. */
	by?: HarnessAnswerBy;
	/** The thread holding the message those words came from, merges followed; absent when unknown. */
	sourceTopicId?: string;
}

/**
 * The coordinator a task's question was answered through. `own`: it decided, and that is never the user's word; `quoted`:
 * what the user had already told it; `asked`: the user answered it in the coordinator's chat.
 */
export interface HarnessAnswerBy {
	/** Its board. */
	projectId: string;
	seq: number;
	title: string;
	words: "own" | "quoted" | "asked";
	why?: string;
	quote?: string;
	/** The coordinator's wording of the question, when it differs. */
	askedAs?: string;
}

/** An open question the agent asked with `ask_user`: only its own card, or a call naming its id, answers it. */
export interface HarnessQuestion {
	/** Stable, unique in the conversation; a provider may repeat a `toolCallId`. */
	id: string;
	toolCallId: string;
	question: string;
	/** Short answers to pick from; empty when the answer is free text. */
	options: string[];
	/** A decision sheet: every item is answered, all in one go. `options` is empty then. */
	items?: HarnessQuestionItem[];
	/** How many pictures it shows, one per option, read by index (`readHarnessQuestionPicture`). */
	pictures?: number;
	/** A coordinator's question: the topic it belongs to, what the reader must know first, what each option leads to and the advised one. */
	topicId?: string;
	context?: string;
	consequences?: string[];
	recommended?: number;
	/** Its own, never its task's; absent on a question of an older dev3, which reads as the default. */
	priority?: TaskPriority;
	/** The agent's one line on what waits for the answer: a P0, P1 or P2 has it. */
	waits?: string;
	at?: string;
	/** The agent's turn is held for the answer until then. */
	waitUntil?: string;
	/** The agent waited, heard that nobody answered, and went on. */
	timedOut?: true;
	/** A coordinator's question: the task it is about, on its board. */
	about?: { projectId: string; seq: number };
	/** The task's coordinator has it first, until then; `asked`: it put it to the user in its own chat. The user may answer here all the same. */
	coordinator?: { projectId: string; taskId: string; seq: number; title: string; until: string; asked?: string };
	/** The coordinator had it, and now the user is asked: it said nothing in time, is not there, or gave it back. */
	passed?: { why: "late" | "gone" | "returned"; projectId: string; seq: number; earlier?: HarnessEarlierAnswer };
}

/** What the user already answered in the coordinator's chat, never brought to the task. They send it on or answer anew. */
export interface HarnessEarlierAnswer {
	answer: string;
	/** The coordinator's own wording of the question, where it is not the task's. */
	asked?: string;
	/** What they typed beside it, before and after the answer: it may be about something else. */
	before?: string[];
	after?: string[];
}

/** The conversation's questions: the open ones in the order to answer them (`questionOrder`), and the settled ones. */
export interface HarnessQuestions {
	open: HarnessQuestion[];
	settled: HarnessSettledQuestion[];
}

/** A decision a coordinator made itself, kept as the question it was. Never the user's word. */
export interface HarnessOwnDecision {
	id: string;
	at: string;
	/** What was decided, in one line; absent in what an older dev3 kept. */
	line?: string;
	question: string;
	options: string[];
	/** Indexes into `options`. */
	chosen: number;
	/** What the task that asked advised. */
	recommended?: number;
	why: string;
	/** What it was about, and which switches were on then; `board`: the board's own ones. */
	kinds: DecisionKind[];
	setting: { on: DecisionKind[]; board?: true };
	/** The task that asked, as it was called then. */
	task?: { seq: number; title: string };
	seen?: true;
	/** The user asked the agent to undo it. Whether it did is said in the chat. */
	undoAskedAt?: string;
}

/** What dev3 told the agent about one of its questions, delivered as a message. */
export interface HarnessQuestionPart {
	kind: "question";
	id: string;
	event: "answered" | "timeout" | "dismissed";
	question: string;
	answer?: string;
	by?: HarnessAnswerBy;
}

export interface HarnessModelRef {
	provider: string;
	id: string;
}

export interface HarnessModelOption extends HarnessModelRef {
	name: string;
	/** The model's context window in tokens, when the runtime knows it. */
	contextWindow?: number;
	/** The effort levels pi offers for it, `off` first; absent for a model without reasoning. */
	thinkingLevels?: HarnessThinkingLevel[];
	/** Resolved for this account's model list only, never a user pick. */
	defaultEffort?: HarnessThinkingLevel;
	/** The model reads images; absent: pi swaps an attached image for a note that it was left out. */
	images?: true;
	/** GPT-6.3 Astra on a ChatGPT sign-in: it runs dev3's own window and token limits (`CHATGPT_ASTRA_LIMITS`). */
	chatgptAstra?: true;
	/** Where the next turn on it cleans up and compacts (`contextPoints`); absent while its window is unknown. */
	limits?: HarnessUsageLimits;
	/** The account's own list was read and lacks it: another chat is never moved to this account for it. */
	unlisted?: true;
	/** The account's own list could not be read, so nobody knows whether it serves the model. */
	unconfirmed?: true;
	/** No live list exists for this sign-in: a built-in catalog names the model, so access to it was never confirmed. */
	catalogOnly?: true;
	/** What a chat with no model picked runs on this account. No model has it when the user must pick one. */
	isDefault?: true;
	/** Its standard token limits and what the user's own may reach; absent with an unknown window. */
	context?: ModelContext;
}

/** What saving token limits did; `changed`: another window saved first, so nothing was written and `composer` is the current state. */
export interface HarnessContextBudgetSaved {
	composer: HarnessComposerState;
	changed: boolean;
}

/** Token limits were saved: the set every chat shares, and the exception of the one chat it was saved from. */
export interface HarnessContextBudgetChange {
	taskId: string;
	budgets: HarnessContextBudgets;
}

/**
 * `wanted` as an account lists it: the exact provider and id, else the one entry with that id under another provider
 * key (ChatGPT's `openai` vs Codex's `openai-codex`). Never a guess between two keys, never another model. For agents
 * that sign in outside dev3; a dev3 account goes by `modelOnAccount`, which also knows who pays.
 */
export function sameModelOn<M extends HarnessModelRef>(models: readonly M[], wanted: HarnessModelRef): M | undefined {
	const exact = models.find((model) => model.provider === wanted.provider && model.id === wanted.id);
	if (exact) return exact;
	const keyed = models.filter((model) => model.id === wanted.id);
	return keyed.length === 1 ? keyed[0] : undefined;
}

/**
 * `wanted` as a dev3 account runs it: the exact provider and id, else the same ChatGPT model under the account's other
 * ChatGPT key when a subscription pays there. Never another provider, which would be another bill.
 */
export function modelOnAccount<M extends HarnessModelRef>(models: readonly M[], wanted: HarnessModelRef, signIns: readonly HarnessSignInKind[] | undefined): M | undefined {
	const named = models.filter((model) => model.id === wanted.id);
	return named.find((model) => model.provider === wanted.provider)
		?? named.find((model) => providerFamily(model.provider) === providerFamily(wanted.provider) && hasSubscription(signIns, model.provider));
}

/** pi's reasoning effort levels (`ThinkingLevel`), lowest first. */
export const HARNESS_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type HarnessThinkingLevel = (typeof HARNESS_THINKING_LEVELS)[number];

/** The level pi runs for `level` on a model offering `levels` (pi-ai's `clampThinkingLevel`): the next one up, else down. */
export function clampEffort(level: HarnessThinkingLevel, levels: readonly HarnessThinkingLevel[]): HarnessThinkingLevel | null {
	if (levels.includes(level)) return level;
	const at = HARNESS_THINKING_LEVELS.indexOf(level);
	const up = HARNESS_THINKING_LEVELS.slice(at + 1).find((candidate) => levels.includes(candidate));
	const down = HARNESS_THINKING_LEVELS.slice(0, at).reverse().find((candidate) => levels.includes(candidate));
	return up ?? down ?? null;
}

export function isHarnessThinkingLevel(value: unknown): value is HarnessThinkingLevel {
	return typeof value === "string" && (HARNESS_THINKING_LEVELS as readonly string[]).includes(value);
}

/** Tokens by kind; `cacheWrite1h` is the part of `cacheWrite` kept for an hour, which costs 2x input instead of 1.25x. */
export interface HarnessTokens {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cacheWrite1h?: number;
}

/** A conversation's token and cost totals (`/usage`), over the whole active branch, compacted turns included. */
export interface HarnessUsage {
	tokens: HarnessTokens;
	/** What the newest reply's request held; null before the first reply and after a compaction until the next one. */
	contextTokens: number | null;
	/** The model of the newest reply. */
	model: HarnessModelRef | null;
	/** USD at list prices, without replies on a subscription sign-in (list price is not what the user pays there). */
	costUsd: number | null;
	/** Some replies ran on a subscription sign-in, so their cost is left out. */
	subscription: boolean;
	replies: number;
	/** Roughly what the agent's own context edits took out of its context (H10a), over the whole active branch. */
	freedTokens: number;
	/**
	 * Roughly what the edits committed since the newest reply took out of `contextTokens`: the context now is about
	 * their difference, an estimate until the next reply measures it again. 0 when there are none, or no context.
	 */
	contextFreed: number;
	/** Where the last turn's cleanup starts and pi compacts, in tokens of `window`; only for a model on dev3's own window. */
	limits?: HarnessUsageLimits;
}

export interface HarnessUsageLimits {
	window: number;
	cleanupAt: number;
	/** Null when the account's own pi settings decide it. */
	compactAt: number | null;
}

/**
 * What a running turn is busy with besides its calls: pi compacting the context, or waiting to retry a failed request.
 * `not-responding`: its worker has been silent for a while; a Stop still works.
 */
export type HarnessTurnPhase = { kind: "not-responding" } | { kind: "compacting" } | { kind: "retrying"; attempt: number; maxAttempts: number; delayMs: number };

/** A turn's own numbers: so far while it runs (`turn-stats`, `runningStats`), in total once it ended (`runStats`). */
export interface HarnessTurnStats {
	/** Measured on the host: at the push while it runs, start to end once it ended. Waiting on the user included. */
	elapsedMs: number;
	/** The part of `elapsedMs` a live approval sat waiting on the user. */
	waitedMs: number;
	/** Assistant replies that reached the model and came back with tokens. */
	modelCalls: number;
	/** The turn's own tool calls that ended, a codemode call's nested ones and subagents' own left out. */
	toolCalls: number;
	failedToolCalls: number;
	/** What the provider processed over every call, ended subagents included. */
	tokens: HarnessTokens;
	/** The part of `tokens` that subagents spent. */
	subagentTokens: number;
	/** USD at list prices over the calls billed per token; null when none was. */
	costUsd: number | null;
	/** Only while it runs. */
	phase?: HarnessTurnPhase;
}

export interface HarnessComposerAccount {
	id: string;
	/** The stored name. Never shown on its own: `harness-account-label.ts` names an account. */
	label: string;
	named?: "auto" | "user";
	/** False when its last verification found no provider sign-in: it cannot run a turn. */
	signedIn: boolean;
	/** What it is signed in with, each with its own owner: one account can hold two people's sign-ins. */
	signIns?: HarnessSignIn[];
	borrowed?: BorrowedSignIn;
}

/** The account a run was sent on, and the provider that served it. `label` names it once it is removed. */
export interface HarnessRunAccount {
	accountId: string;
	provider: string | null;
	label: string;
}

export interface HarnessComposerChoice {
	accountId: string;
	/** Null: pi starts on the account's own default. */
	model: HarnessModelRef | null;
	/** `model` is the one the chat already runs on Default, not a pick. */
	heldModel?: true;
	/** Null: the account's default effort (its settings), else pi's. */
	thinkingLevel: HarnessThinkingLevel | null;
	/** What Default runs as on this account, from its settings.json; absent when dev3 cannot read them. */
	effortDefaults?: HarnessEffortDefaults;
}

/** pi's `defaultThinkingLevel` and `modelThinkingLevels` (keyed `provider/id`) of an account's settings. */
export interface HarnessEffortDefaults {
	global: HarnessThinkingLevel | null;
	models: Record<string, HarnessThinkingLevel>;
}

/** pi's own effort when no setting names one (`DEFAULT_THINKING_LEVEL`). */
export const PI_DEFAULT_THINKING_LEVEL: HarnessThinkingLevel = "medium";

/** The level Default runs on `model` (`thinkingLevelFor` in turn.ts), clamped to what the model offers; null without levels. */
export function defaultEffortOf(
	model: { provider: string; id: string; thinkingLevels?: readonly HarnessThinkingLevel[] } | undefined,
	defaults: HarnessEffortDefaults | undefined,
): HarnessThinkingLevel | null {
	const levels = model?.thinkingLevels ?? [];
	if (!model || levels.length === 0) return null;
	const wanted = defaults?.models[`${model.provider}/${model.id}`] ?? defaults?.global ?? PI_DEFAULT_THINKING_LEVEL;
	return clampEffort(wanted, levels);
}

export type HarnessAccountStatus = "ready" | "signed-out" | "removed" | "not-harness";

/** The account whose API key would pay, and what the user said of it so far. */
export interface HarnessPaymentQuestion {
	accountId: string;
	/** Null: the account's default model, not known by name. */
	provider: string | null;
	label: string;
	/** The chat was on a subscription there; without it dev3 cannot tell who paid. */
	wasSubscription?: true;
	/** The user said no: the chat stays stopped. */
	declined?: true;
}

export interface HarnessComposerState {
	/** Effective tool policy: an old chat on someone else's code runs in Ask whatever it stores. */
	mode?: import("./dev3-agent").Dev3Mode;
	/** The chat works on someone else's code: the permissions control says so. */
	foreignCode?: boolean;
	/** A coordinator's primary chat: its menu holds what it decides itself. */
	coordinator?: true;
	/**
	 * The conversation's account: picked at launch, stamped by its first turn, or switched in the composer; the registry
	 * default until then; null when there is none. `label` is the stored one once removed. `not-harness`: an id dev3
	 * never stamped (a pre-#2578 pi account).
	 */
	account: { id: string; label: string | null; named?: "auto" | "user"; signedIn: boolean; status: HarnessAccountStatus; signIns?: HarnessSignIn[] } | null;
	/** Null when that account cannot run a turn: the composer is disabled and names it. */
	choice: HarnessComposerChoice | null;
	/** How the account of the chat's provider was chosen: kept by Auto, picked by hand, or an API key picked by hand. */
	subscription?: { mode: import("./provider-subscriptions").TaskSubscription["mode"] };
	/** What was sent waits until one of Auto's subscriptions opens, at `until` when that is known. */
	limitWait?: { until: number | null };
	/** No model was picked or remembered: it waits for the user's choice. */
	needsModel?: true;
	/** The chat waits for the user: an API key would now pay for what they gave to a subscription. */
	payment?: HarnessPaymentQuestion;
	/** The user's own token limits: every chat's, and this chat's exception. */
	contextBudgets?: HarnessContextBudgets;
	/** Every dev3 harness account, to switch to from the composer; only a signed-in one can be picked. */
	accounts?: HarnessComposerAccount[];
}

/** One row of the queue a harness task's next turn takes: the composer's "Up next" tray. */
export interface HarnessQueueItem {
	id: string;
	/** `you`: the user queued it; `steer`: handed to the running turn, not taken by it yet; `agent`: dev3 delivered it. */
	kind: "you" | "steer" | "agent";
	/** The typed text, or an agent message's body, clipped to `QUEUE_ROW_CHARS`. */
	text: string;
	images: number;
	pastes: number;
	/** How many of the pastes are quoted news. */
	news?: number;
	/** Who sent an `agent` row, when dev3 recorded it. */
	from?: HarnessMessageSender;
	subject?: string;
	/** When the user queued their own row: ↑ pulls back the newest, whatever the tray order. */
	at?: string;
	/** An `agent` row handed to the running turn: it lands at the next step, not after the run. */
	steering?: true;
	/** A `steer` row the user's Escape made room for: the agent stops its step and takes this next. */
	interrupting?: true;
}

export interface HarnessQueue {
	/** In the order they go; steers (and steering agent rows) last, as pi takes them at the run's next step (the tray shows them first). */
	items: HarnessQueueItem[];
	/** The queue goes as one turn (the default), or one turn per row. */
	together: boolean;
	/** The user's Stop holds it: it goes when they send again or press Send now. */
	held: boolean;
	/** What it waits behind: a parked approval, which a queued message never decides. */
	waitsFor: "approval" | null;
}

/** A queue row carries at most this much of its text; the whole message is read when the user edits it. */
export const QUEUE_ROW_CHARS = 500;

/** How the host took a message sent while a turn may be running. */
/** What became of a send whose answer the view lost; `answer` is what the lost one said. */
export type HarnessDelivery = { status: "delivered"; answer: unknown } | { status: "refused"; error: string } | { status: "unknown" };

export type HarnessSteerResult = { mode: "steered"; id: string } | { mode: "queued"; id: string } | { mode: "sent"; runId: string };

/** A queued message of the user's own, whole, to edit or take back into the composer. */
export interface HarnessQueuedMessage {
	text: string;
	pastes: string[];
	images: HarnessPromptImage[];
}

/**
 * The user took a pending steer back. `recalled`: it can never reach the agent, and here it is whole; `delivered`: the
 * agent already read it; `gone`: it no longer waits (sent in a later turn, or removed).
 */
export type HarnessSteerRecall = { status: "recalled"; message: HarnessQueuedMessage } | { status: "delivered" } | { status: "gone" };

/**
 * What the user's Escape did for their pending steers. `interrupting`: the work in the foreground was told to stop, and
 * the run goes on with them; `next`: nothing was in the way, they go with the request the run is about to make;
 * `taken`: pi has them already, nothing stopped; `waits-for-user`: a decision or a question is open, nothing stopped.
 */
export type HarnessSteerInterruptOutcome = "interrupting" | "next" | "taken" | "waits-for-user" | "not-running";

/** How many of the newest run starts the host sends and the view keeps: an older run settled long ago. */
export const MAX_RUN_STARTS = 50;

export interface HarnessRecovery {
	runId: string;
	action: "retry" | "review";
	reason: "interrupted" | "worker" | "provider" | "failed" | "shutdown" | "auth" | "rejected";
	/** Only before the actual user entry exists. The renderer never feeds this preview back to the worker. */
	preview?: { text: string; at: string; parts?: HarnessUserPart[]; images: number };
	retries: number;
	failure?: HarnessProviderFailure;
	/** What the failed run was sent on, and a retry runs on, wherever the message box points now. Absent for a run without a stored route. */
	ranOn?: { accountId: string; model: HarnessModelRef };
	/** No part of a reply arrived and no tool started, so there is nothing to check. Absent when dev3 cannot tell. */
	nothingRan?: true;
	/** The message never reached the conversation: dev3 holds it, and it goes with the user's next one. */
	kept?: true;
	/** dev3 stopped retrying early: the agent stopped responding twice in a row before it reached the model. */
	hungTwice?: true;
	/** The failure passes by itself, and Retry goes on from the stored conversation without repeating what ran. */
	goesOn?: true;
	/** dev3 tries again by itself at `due` (epoch ms), or sooner once the network returns. */
	wait?: { due: number; /** A spent subscription is why: `auto` takes another one that opens, `picked` waits for this one. */ limit?: "auto" | "picked"; /** No network, or nothing answered at all; otherwise the service has trouble. */ offline: boolean };
}

export interface HarnessConversation {
	/** pi's id of the session these messages are stored in: a Restart starts another. */
	sessionId: string;
	handoff?: ChatHandoff & { summary?: string };
	recovery?: HarnessRecovery;
	/** The newest messages only, oldest first. */
	messages: HarnessTranscriptMessage[];
	/** Older messages exist that `messages` leaves out. */
	truncated: boolean;
	/**
	 * The user's own recent messages, and compactions, older than `messages`, oldest first: what the composer recalls and
	 * edits when one long turn fills `messages`. Only with a `limit`.
	 */
	earlierPrompts?: HarnessTranscriptMessage[];
	/** The turn running in this dev3, if any. */
	runningRunId: string | null;
	/**
	 * The message of the turn at work here, while the session does not hold it yet. With no `runningRunId` the turn is
	 * still starting. `replaces`: the stored message it edits.
	 */
	runningPrompt?: { text: string; at: string; parts?: HarnessUserPart[]; images?: number; replaces?: string };
	/** The newest run waits to go on after an app restart, under this same id: it did not end, and its events are still to come. */
	resumingRunId?: string;
	/** How many assistant messages the running turn had finished, all of them in `messages`' session, at this read. */
	runningEnded?: number;
	/** The running turn's unstored assistant message as streamed so far; later pushes continue it. Null with no turn. */
	runningMessage: HarnessStreamBlock[] | null;
	/** The answers in discussions the running turn is writing, as shown so far. */
	runningDiscussionPreviews?: HarnessDiscussionPreview[];
	/** The running turn's calls that already ended while their batch goes on, by call id: the transcript has them only once all end. */
	runningToolResults?: Record<string, HarnessToolResult>;
	/** The running turn is the user's `/compact`. */
	runningCompact?: true;
	/** When the newest runs of this conversation started (ledger `run-start.at`), by run id: what tells stored messages apart by run. */
	runStarts: Record<string, string>;
	/** The running turn's numbers so far; later `turn-stats` pushes replace them. */
	runningStats?: HarnessTurnStats;
	/**
	 * The account each run was sent on, by run id, as its label (the stored one once removed): the transcript marks where
	 * it changed. A run from before the conversation could change account has none.
	 */
	runAccounts?: Record<string, HarnessRunAccount>;
	/** The ended runs' numbers (ledger `run-end.stats`), by run id; a run from before dev3 kept them has none. */
	runStats: Record<string, HarnessTurnStats>;
	/** Approved MCP servers the ended runs could not use, by run id (ledger `run-end.mcp`); absent from an older host. */
	runMcp?: Record<string, HarnessMcpProblem[]>;
	/** The profile topics the ended runs' answers named (ledger `run-end.topics`), by run id; absent from an older host. */
	runTopics?: Record<string, HarnessAnswerTopic[]>;
	/** The last turn started and never ended, and no dev3 runs it now: it died with the dev3 that ran it. */
	interrupted: boolean;
	/** A newer dev3 continued this conversation: this one refuses its turns, so the composer is disabled. */
	newerVersion: boolean;
	/** Messages queued for the agent (the user's own, `dev3 message`, the description) that no turn has taken yet. */
	queued: number;
	/** Those messages as the tray shows them, with the running turn's steers pi has not taken yet. */
	queue: HarnessQueue;
	questions: HarnessQuestions;
	/** The discussions beside its replies; absent from an older host. */
	discussions?: HarnessDiscussion[];
	/** "While you were away" and "Decided for you"; absent in a chat that never had an entry. */
	away?: HarnessAway;
	/** How many of a coordinator's topics are finished, all of them; `discussions` carries only the newest. */
	finishedTopics?: number;
	/** Absent from an older host. */
	subagents?: HarnessSubagents;
	/** Absent from an older host. */
	commands?: HarnessCommands;
	/** The batch the last turn parked for the user's approval, while no turn has decided it. */
	approval: HarnessApproval | null;
	/** Installed extensions that had a fault here, one each: paused ones, and those the chat still runs with. Absent from an older host. */
	extensionFaults?: ChatExtensionFault[];
	/** The newest turn ended before its prompt reached the model; null while a turn runs. */
	unsentTurn: { runId: string; outcome: string; error?: string } | null;
	composer: HarnessComposerState;
}

interface HarnessConversationEventBase {
	projectId: string;
	taskId: string;
	runId: string;
}

/** How a harness turn ended, a subagent's included. */
export type HarnessTurnOutcome =
	/** `prompt()` resolved: the run settled, or an extension handled the input. */
	| "settled"
	/** Aborted on request and `abort()` returned. */
	| "aborted"
	/** `abort()` never returned (a hung extension); the session was dropped without waiting. */
	| "interrupted"
	/** Setup or the run failed; `error` says why. */
	| "error"
	/** Never started: the session or its ledger was written by a newer pi (D2 version refusal). */
	| "refused";

/** A subagent's token use and cost (H9); `cost` is the user's bill only when `priced` and billed per token. */
export interface HarnessSubagentUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	priced: boolean;
	billing: "subscription" | "api";
}

/** A subagent's own transcript, read from its session file by `subagentId`; the renderer never sees the path. */
export interface HarnessSubagentTranscript {
	messages: HarnessTranscriptMessage[];
	truncated: boolean;
}

export type HarnessConversationEvent = HarnessConversationEventBase &
	(
		| { kind: "turn-started"; prompt: string; at: string; parts?: HarnessUserPart[]; images?: number; compact?: true; replaces?: string }
		| { kind: "assistant-delta"; delta: string }
		| { kind: "thinking-delta"; delta: string }
		/** The thinking just streamed ended: its time goes on the last thinking block, added up when two stream as one. */
		| { kind: "thinking-done"; durationMs: number }
		/** One assistant message finished; the next delta starts a new one. */
		| { kind: "assistant-done" }
		/** The message that finished as the run's `ended`-th is stored as `entryId`: it can be named before the turn ends. */
		| { kind: "assistant-stored"; entryId: string; ended: number }
		/** `args` are clipped like a stored tool block's. */
		| { kind: "tool-started"; toolCallId: string; name: string; args: Record<string, unknown> }
		/** The end of the tool's output so far; each one replaces the last. */
		| { kind: "tool-progress"; toolCallId: string; tail: string }
		| { kind: "tool-ended"; toolCallId: string; result: HarnessToolResult }
		/**
		 * `extension`: the agent extension whose failed load stopped the turn; the view offers to disable it.
		 * `notRun`: the turn ended before its prompt reached the model, so the message was never sent.
		 */
		| { kind: "extension-faults"; faults: ChatExtensionFault[] }
		| { kind: "turn-ended"; outcome: string; error?: string; failure?: HarnessProviderFailure; notRun?: true; /** dev3 goes on with it by itself later. */ retrying?: true }
		/** The wait before dev3 tries again was called off: read the conversation again. */
		| { kind: "retry-wait" }
		/**
		 * The running turn's numbers so far, each push replacing the last. `usage` is the whole session's after the newest
		 * model call (its context included), null until the turn's first call ended.
		 */
		| { kind: "turn-stats"; stats: HarnessTurnStats; usage: HarnessUsage | null }
		/** What the running turn put in the model's context, sent once its session is built. */
		| { kind: "context"; context: HarnessContextManifest }
		/** The user changed the chat's context, or a message went out with what they changed. */
		| { kind: "context-choices"; choices: HarnessContextChoicesState }
		/** The inbox changed; `runId` is the running turn's, or empty. */
		| { kind: "queued"; count: number; queue: HarnessQueue }
		/** pi took the user's steer `steerId` into the running turn: its row goes here, after what streamed so far. */
		| { kind: "steer-delivered"; steerId: string; prompt: string; at: string; parts?: HarnessUserPart[]; images?: number }
		/** The user restarted the task: what the view shows belongs to the old conversation. */
		| { kind: "restarted" }
		| { kind: "mode-changed"; mode: import("./dev3-agent").Dev3Mode }
		/** The chat began or stopped asking who pays (`HarnessComposerState.payment`): the view reads it again. */
		| { kind: "payment" }
		/** The questions changed: this replaces what the view has. */
		| { kind: "questions"; questions: HarnessQuestions }
		/** The discussions changed: this replaces what the view has. */
		| { kind: "discussions"; discussions: HarnessDiscussion[]; finishedTopics?: number }
		/** One of those two lists changed: this replaces what the view has. */
		| { kind: "away"; away: HarnessAway | undefined }
		/** An answer in a discussion as it is written: `text` continues what the view has at `from`. */
		| ({ kind: "discussion-preview"; from: number } & HarnessDiscussionPreview)
		/** These calls ended without an answer: what they showed goes. */
		| { kind: "discussion-preview-dropped"; toolCallIds: string[] }
		/** The running turn asks before a call that can change things (`approval.live`), or stopped asking (null). */
		| { kind: "approval"; approval: HarnessApproval | null }
		/** The subagents changed: this replaces what the view has. `runId` is the running turn's, or empty. */
		| { kind: "subagents"; subagents: HarnessSubagents }
		/** The background commands changed: this replaces what the view has. `runId` is the running turn's, or empty. */
		| { kind: "commands"; commands: HarnessCommands }
		/**
		 * A subagent (H9) began to work, as the `subagent` call `toolCallId` of run `runId`, which may have ended by then.
		 * `subagentId` names it in the events below and in `getHarnessSubagentTranscript`; `task` is clipped.
		 */
		| { kind: "subagent-started"; subagentId: string; toolCallId: string; label: string; role: HarnessSubagentRole; own?: OwnSubagentRef; model: string | null; modelLabel: string | null; task: string; startedAt: string }
		/** A subagent's own tool calls, shaped like the turn's own `tool-*` events. */
		| { kind: "subagent-tool-started"; subagentId: string; toolCallId: string; name: string; args: Record<string, unknown> }
		| { kind: "subagent-tool-progress"; subagentId: string; toolCallId: string; tail: string }
		| { kind: "subagent-tool-ended"; subagentId: string; toolCallId: string; result: HarnessToolResult }
		| { kind: "subagent-ended"; subagentId: string; outcome: HarnessTurnOutcome; usage: HarnessSubagentUsage; durationMs: number }
	);

/**
 * The message the user can edit (H8 item 8): the newest user message, when they wrote it themselves and no compaction
 * came after it. Null otherwise. The host checks the same rule again before it branches the session.
 */
export function editableMessageId(messages: readonly HarnessTranscriptMessage[]): string | null {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message.role === "compaction") return null;
		if (message.role !== "user") continue;
		return message.parts?.some((part) => part.kind === "agent-message" || part.kind === "question" || part.kind === "discussion" || part.kind === "subagent" || part.kind === "subagent-restart" || part.kind === "subagent-waits" || part.kind === "command" || part.kind === "commands-running") ? null : message.id;
	}
	return null;
}
