/**
 * Approvals for the own harness (design D3, H4b-2a/2b), worker side: which calls wait for the user, how their
 * batch waits live and then parks, and what the next turn tells the agent once the user decided. Opt-in; the default never asks.
 * The pi module is never imported here: only types, which the bundler erases.
 */
import { createHash } from "node:crypto";
import { visibleApprovalText } from "../../shared/visible-text";
import { BACKGROUND_COMMAND_TOOL } from "../../shared/harness-conversation";
import type { HarnessApprovalDecision, HarnessParkedCall } from "../../shared/harness-conversation";
import type { HarnessLiveCall } from "./protocol";
import type { ExtensionFactory } from "./turn";

/** The names dev3 gives its own extensions in a turn; pi loads each as `<inline:name>`. */
export const ASK_USER_EXTENSION = "dev3-ask-user";
export const TOOL_SEARCH_EXTENSION = "tool-search";
export const TOOL_SEARCH_TOOL = "tool_search";
export const TOOL_LOAD_TOOL = "tool_load";
export const TOOL_UNLOAD_TOOL = "tool_unload";
export const SUBAGENT_EXTENSION = "dev3-subagent";
export const BACKGROUND_EXTENSION = "dev3-background";
export const CONTEXT_EXTENSION = "dev3-context";
export const TASK_WATCH_EXTENSION = "dev3-task-watch";
export const SKILLS_EXTENSION = "dev3-skills";
export const OFFER_EXTENSION = "dev3-message-offer";
export const DISCUSSION_EXTENSION = "dev3-discussions";
export const TERMINAL_EXTENSION = "dev3-terminal";
export const READ_TERMINAL_TOOL = "read_terminal";
export const TOPIC_EXTENSION = "dev3-topics";
export const DECISION_EXTENSION = "dev3-own-decisions";
export const OWN_TASK_EXTENSION = "dev3-own-task";
export const START_JOB_EXTENSION = "dev3-start-job";

/**
 * The tools that never wait for an approval, by identity: pi's own read-only built-ins and the tools
 * dev3's own extensions add below. An extension may register a tool under any of these names and replace the original
 * without a warning, so the name alone proves nothing (review 2577 W3); pi's `sourceInfo.path` says who registered it.
 */
const UNGATED_TOOLS: ReadonlyMap<string, string> = new Map([
	["read", "builtin:read"],
	["grep", "builtin:grep"],
	["find", "builtin:find"],
	["ls", "builtin:ls"],
	["ask_user", `<inline:${ASK_USER_EXTENSION}>`],
	// Closes one of the agent's own open questions and nothing else: no file, no consent.
	["withdraw_question", `<inline:${ASK_USER_EXTENSION}>`],
	// They change only which tools the model is told about: every call of a loaded tool is still gated.
	[TOOL_SEARCH_TOOL, `<inline:${TOOL_SEARCH_EXTENSION}>`],
	[TOOL_LOAD_TOOL, `<inline:${TOOL_SEARCH_EXTENSION}>`],
	[TOOL_UNLOAD_TOOL, `<inline:${TOOL_SEARCH_EXTENSION}>`],
	// Starting a subagent changes nothing by itself; each of its own changing calls is gated in its turn.
	["subagent", `<inline:${SUBAGENT_EXTENSION}>`],
	// It reads or stops only what this chat's own approved `bash` calls started.
	[BACKGROUND_COMMAND_TOOL, `<inline:${BACKGROUND_EXTENSION}>`],
	// They change only what the model is sent, never a file: the session file and the user's history keep everything.
	["context_list", `<inline:${CONTEXT_EXTENSION}>`],
	["context_edit", `<inline:${CONTEXT_EXTENSION}>`],
	["context_read", `<inline:${CONTEXT_EXTENSION}>`],
	["context_fold", `<inline:${CONTEXT_EXTENSION}>`],
	// They read only skill files the catalog already lists, as `read` may, and change only what the model holds.
	["skill_load", `<inline:${SKILLS_EXTENSION}>`],
	["skill_unload", `<inline:${SKILLS_EXTENSION}>`],
	["skill_status", `<inline:${SKILLS_EXTENSION}>`],
	// Changes only the coordinator's own watch memo (acks, snoozes, next checks): never a task, a file or the board.
	["task_watch", `<inline:${TASK_WATCH_EXTENSION}>`],
	// Shows the user a card; only their click on it sends anything.
	["offer_task_message", `<inline:${OFFER_EXTENSION}>`],
	// Shows the user other agents' permission requests; only their click answers one.
	["show_permission_requests", `<inline:${OFFER_EXTENSION}>`],
	// Reads the task's own terminal tabs and can type nothing there.
	[READ_TERMINAL_TOOL, `<inline:${TERMINAL_EXTENSION}>`],
	// Words for the user in a thread they opened, and nothing else.
	["reply_in_discussion", `<inline:${DISCUSSION_EXTENSION}>`],
	// The same for a coordinator's topics; settling records only words the host finds in the user's own messages.
	["manage_topic", `<inline:${TOPIC_EXTENSION}>`],
	["settle_question", `<inline:${TOPIC_EXTENSION}>`],
	// Tells the user what the coordinator decided; it approves nothing.
	["report_decision", `<inline:${DECISION_EXTENSION}>`],
	// One line for the user to read; it approves nothing.
	["report_news", `<inline:${DECISION_EXTENSION}>`],
	// Words for a task that asked; the host checks they are the user's, or within what the user lets the coordinator decide.
	["answer_task_question", `<inline:${DECISION_EXTENSION}>`],
	// The title, note and labels of the conversation's own task, which the call cannot name: no file, no command, no other task.
	["describe_task", `<inline:${OWN_TASK_EXTENSION}>`],
	// A job the host finds in the user's own words of this turn, in a folder where that job asks before each change.
	["start_job", `<inline:${START_JOB_EXTENSION}>`],
]);

/** dev3's own `grep` and `find` (`file-search.ts`): they only read too, and only dev3 passes pi tools with this source. */
const OWN_SEARCH_TOOLS: ReadonlyMap<string, string> = new Map([["grep", "<sdk:grep>"], ["find", "<sdk:find>"]]);

export const PARKED_REASON =
	"Not run: it waits for the user's approval. If they approve, dev3 runs it itself and its output arrives as a message: do not call it again.";
export const PARKED_BATCH_REASON =
	"Not run: another call in this message waits for the user's approval. If they approve, dev3 runs this one with it: do not call it again.";
export const DENIED_REASON =
	"Not run: the user declined it. Go on without it, or use ask_user if you cannot.";
export const DENIED_BATCH_REASON =
	"Not run: the user declined another call in this message, so none of it ran. Go on without them, or use ask_user if you cannot.";
export const CHANGED_AFTER_APPROVAL_REASON =
	"Not run: its arguments changed after the user approved them. Go on without it, or use ask_user if you cannot.";
/** A gated call beside one dev3 held to show its rules (`rules-on-time.ts`). */
export const RULES_FIRST_REASON = "Not run: dev3 held another call of this message to show you its rules first. Call this one again if you still need it.";
/** A gated call with no approval of its own. */
export const NEVER_ASKED_REASON =
	"Not run: the user was never asked about this call. Go on without it, or use ask_user if you cannot.";
export const TOOL_REPLACED_REASON =
	"Not run: another tool answers to this name since the user was asked. Go on without it, or use ask_user if you cannot.";
/** The approval's custom message (`pi.sendMessage` shape), read back by the transcript. */
export const APPROVAL_MESSAGE_TYPE = "dev3.approval";
/** What dev3 tells the model of one call's output after an approval, at most. */
export const APPROVED_OUTPUT_LIMIT = 30_000;

type ToolCallBlock = { type: "toolCall"; id: string; name: string; arguments: unknown };

/**
 * Whether a call waits for the user: all but the ungated tools above, an unknown tool included. A tool's own
 * `readOnlyHint` is never trusted: an MCP server sets it for any tool it likes (review 2577 W3).
 */
export function isGatedTool(name: string, sourcePath: string | undefined): boolean {
	return sourcePath === undefined || (UNGATED_TOOLS.get(name) !== sourcePath && OWN_SEARCH_TOOLS.get(name) !== sourcePath);
}

const OWN_TURN_TOOLS: ReadonlySet<string> = new Set(["context_list", "context_edit", "context_fold", "skill_load", "skill_unload", "skill_status", "ask_user", "withdraw_question", "reply_in_discussion", "manage_topic", "settle_question", "report_decision", "report_news", "answer_task_question", "describe_task", "start_job", TOOL_LOAD_TOOL, TOOL_UNLOAD_TOOL]);

/**
 * dev3's context tools queue edits for the run they are called in; an approved batch runs before the next run starts,
 * which would drop them unseen (review 2686 W1). A skill's body and a loaded tool are tracked by their own stored
 * result, which an approved batch does not write. A question asked there would hold up the approved work behind it. dev3 does not run any of them
 * for the model: it is told to call them again.
 */
export function runsOnlyInItsTurn(name: string, sourcePath: string | undefined): boolean {
	return OWN_TURN_TOOLS.has(name) && sourcePath === UNGATED_TOOLS.get(name);
}

/** A call the user's message overtook before it ran; the user decided nothing about it. */
export const INTERRUPTED_REASON = "Not run: the user interrupted with a new message first. That is neither approval nor refusal of this call.";
/** An approved call dev3 had not started when the user's next message cut in. */
export const APPROVED_INTERRUPTED_TEXT = "Not run: the user interrupted with a new message before this approved call started. Ask again if it is still needed.";
/** What dev3 reports for a parked call it did not run on approval. */
export const CALL_AGAIN_TEXT = "Not run: this tool only works inside your own turn. Call it again if you still need it.";

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.keys(value as Record<string, unknown>)
				.sort()
				.map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
		);
	}
	return value;
}

/** sha256 of a call's arguments, independent of key order: the same call parked and approved hashes the same. */
export function argsHash(args: unknown): string {
	return createHash("sha256").update(JSON.stringify(canonical(args ?? {}))).digest("hex");
}

/**
 * A call's summary as one visible line, wherever it leaves the host: the board's reason, a toast, an aria-live
 * announcement (review 2590 W3). Escaping is idempotent, so a summary escaped by the worker passes unchanged.
 */
export function visibleSummary(summary: string): string {
	return visibleApprovalText(summary.replace(/\s+/g, " ").trim());
}

/** The parked batch in one line for the board: its first call that asked, and how many more wait with it. */
export function approvalSummary(parked: readonly HarnessParkedCall[] | undefined): string | undefined {
	if (!parked?.length) return undefined;
	const first = visibleSummary((parked.find((call) => call.gated) ?? parked[0]).summary);
	return parked.length > 1 ? `${first} (+${parked.length - 1} more)` : first;
}

/** One line for a parked call's card and the board's reason. */
export function callSummary(name: string, args: unknown): string {
	const record = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
	const detail = [record.command, record.path, record.file_path].find((value): value is string => typeof value === "string" && value.trim() !== "");
	const line = visibleSummary(detail ?? "");
	const how = name === "bash" && (record.background === true || record.service === true) ? "bash in the background" : name;
	return line ? `${how}: ${line.length > 200 ? `${line.slice(0, 199)}…` : line}` : name;
}

/**
 * pi runs the calls of every assistant message but one cut short: `length` (it fails them, their arguments may be
 * incomplete), `error` or `aborted` (it runs nothing). Only the calls pi would run are held; the rest are never
 * offered for approval (review 2577 W1). Not `stopReason === "toolUse"`: pi also runs calls under `stop`, and a
 * provider that reports one would get them run unasked.
 */
export function piRunsCalls(message: { stopReason?: unknown }): boolean {
	return message.stopReason !== "length" && message.stopReason !== "error" && message.stopReason !== "aborted";
}

function toolCalls(message: { content?: unknown }): ToolCallBlock[] {
	const content = Array.isArray(message.content) ? (message.content as Partial<ToolCallBlock>[]) : [];
	return content.filter((block): block is ToolCallBlock => block?.type === "toolCall" && typeof block.id === "string" && typeof block.name === "string");
}

/**
 * The user's answer to a live confirm; any failure to get one (a timeout, an abort, an error) is `park`. `interrupted`:
 * the user's own message cut in before they were asked, so nothing runs and nothing waits for them.
 */
export type LiveConfirmAnswer = "run" | "deny" | "park" | "interrupted";

/**
 * One live confirm open at a time across a turn and its subagents (H9): the host shows one card per task. The rest
 * wait in order; one whose turn stops while it waits gets `fallback` at once, never after the open one.
 */
export class ConfirmQueue {
	private busy = false;
	private readonly waiting: (() => void)[] = [];

	run<T>(signal: AbortSignal, fallback: T, show: () => Promise<T>): Promise<T> {
		return new Promise<T>((resolve) => {
			const start = () => {
				signal.removeEventListener("abort", onAbort);
				this.busy = true;
				// A show() that throws at once fails closed like one that rejects, and frees the queue (review 2674 N1).
				Promise.resolve()
					.then(show)
					.then(resolve, () => resolve(fallback))
					.finally(() => {
						this.busy = false;
						this.waiting.shift()?.();
					});
			};
			const onAbort = () => {
				const index = this.waiting.indexOf(start);
				if (index < 0) return;
				this.waiting.splice(index, 1);
				resolve(fallback);
			};
			if (signal.aborted) return resolve(fallback);
			if (!this.busy) return start();
			signal.addEventListener("abort", onAbort, { once: true });
			this.waiting.push(start);
		});
	}
}
export type LiveConfirm = (calls: HarnessLiveCall[]) => Promise<LiveConfirmAnswer>;
/** A call's arguments as pi will hand them to `tool_call` (prepared, coerced, validated); throws where pi would fail the call. */
export type ValidateArgs = (name: string, args: unknown) => unknown;
/** The hash nothing matches: a call whose arguments dev3 could not validate never runs as approved. */
const UNMATCHABLE = "";

/**
 * Holds every call of an assistant message that has a gated one until the user decides. pi awaits `message_end`
 * before it runs any call, so with `confirm` (H4b-2b) the batch first waits for the user inside the turn: Run lets it
 * through, Don't run blocks every call and the model goes on. Anything else parks it: each call is blocked
 * and terminating, and pi answers an unknown tool or bad arguments before `tool_call`, so such a sibling keeps the
 * batch from ending: the next model request is cut at its start instead (review 2576 B1). A question in
 * such a message waits with its batch, and never lets a sibling past. Nested calls are never held: only an approved or read-only
 * call makes them.
 *
 * A Run approves the tool and arguments the card showed, taken before it asks; `approved` checks both where the
 * call executes.
 */
export function approvalGate(onPark: (calls: HarnessParkedCall[]) => void, confirm?: LiveConfirm, validate: ValidateArgs = (_name, args) => args, policy: true | Int32Array = true, approved: ApprovedCalls = new ApprovedCalls(), heldFirst: (callId: string, name: string, input: unknown) => boolean = () => false, switchedOff: (name: string) => boolean = () => false): ExtensionFactory {
	return (pi) => {
		const parked = new Map<string, boolean>();
		const denied = new Map<string, boolean>();
		const interrupted = new Set<string>();
		const besideHeld = new Set<string>();
		pi.on("turn_start", (_event, ctx) => {
			if (parked.size > 0) ctx.abort();
		});
		pi.on("message_end", async (event) => {
			const message = event.message as { role?: string; content?: unknown; stopReason?: string };
			if (message.role !== "assistant") return;
			// Fail closed: until this message is decided, no gated call of it has an approval.
			approved.reset(true);
			if (!piRunsCalls(message) || parked.size > 0) return;
			// Sample once per batch. A policy change never answers an existing confirm or releases a held call.
			if (policy !== true && Atomics.load(policy, 0) === 0) return approved.reset(false);
			// One snapshot: the card and the approval describe the same calls.
			const calls = structuredClone(toolCalls(message));
			if (calls.length === 0) return;
			const sources = new Map(pi.getAllTools().map((tool) => [tool.name, tool.sourceInfo?.path]));
			// A tool the user switched off cannot run: there is nothing to ask about.
			const gated = calls.map((call) => (sources.has(call.name) || !switchedOff(call.name)) && isGatedTool(call.name, sources.get(call.name)));
			if (!gated.some(Boolean)) return;
			// dev3 answers such a call with its rules instead of running it: the user is asked once it is made again.
			const held = calls.map((call) => heldFirst(call.id, call.name, call.arguments));
			if (held.some(Boolean)) {
				calls.forEach((call, index) => gated[index] && !held[index] && besideHeld.add(call.id));
				return;
			}
			const batch = calls.map((call, index) => ({ toolCallId: call.id, name: call.name, argsHash: argsHash(call.arguments), gated: gated[index], summary: callSummary(call.name, call.arguments), ...sourceOf(sources.get(call.name)) }));
			const bound = calls.map((call) => ({ toolCallId: call.id, name: call.name, source: sources.get(call.name), argsHash: validatedHash(validate, call) }));
			// Fail closed: a confirm that throws parks, it never runs.
			const answer = confirm ? await confirm(batch.map((call, index) => ({ ...call, arguments: calls[index].arguments }))).catch(() => "park" as const) : "park";
			if (answer === "run") {
				approved.approve(bound);
				return;
			}
			if (answer === "interrupted") {
				for (const call of calls) interrupted.add(call.id);
				return;
			}
			const undecided = answer === "deny" ? denied : parked;
			calls.forEach((call, index) => undecided.set(call.id, gated[index]));
			if (answer === "park") onPark(batch);
		});
		pi.on("tool_call", (event) => {
			if (interrupted.has(event.toolCallId)) return { block: true, reason: INTERRUPTED_REASON };
			if (besideHeld.has(event.toolCallId)) return { block: true, reason: RULES_FIRST_REASON };
			const deniedGated = denied.get(event.toolCallId);
			if (deniedGated !== undefined) return { block: true, reason: deniedGated ? DENIED_REASON : DENIED_BATCH_REASON };
			const gated = parked.get(event.toolCallId);
			if (gated === undefined) return undefined;
			return { block: true, reason: gated ? PARKED_REASON : PARKED_BATCH_REASON, terminate: true };
		});
	};
}

function sourceOf(source: string | undefined): { source?: string } {
	return source === undefined ? {} : { source };
}

/** The hash of a call's arguments in the form its tool executes with. */
export function validatedHash(validate: ValidateArgs, call: Pick<ToolCallBlock, "name" | "arguments">): string {
	try {
		return argsHash(validate(call.name, structuredClone(call.arguments)));
	} catch {
		return UNMATCHABLE;
	}
}

interface ExecutableTool {
	name: string;
	execute: (toolCallId: string, params: never, ...rest: never[]) => Promise<unknown>;
}

/**
 * `tool` for one approved call: it executes only with the approved arguments, on a copy of its own.
 */
export function approvedTool<T extends ExecutableTool>(tool: T, approvedHash: string): T {
	const execute = async (toolCallId: string, params: never, ...rest: never[]) => {
		const own = structuredClone(params);
		if (argsHash(own) !== approvedHash) throw new Error(CHANGED_AFTER_APPROVAL_REASON);
		return tool.execute(toolCallId, own, ...rest);
	};
	return { ...tool, execute };
}

interface BoundCall {
	toolCallId: string;
	name: string;
	source: string | undefined;
	argsHash: string;
}

/**
 * What the user approved of the newest assistant message, checked where a call executes: each approval runs once,
 * and a gated call without one is refused. Under bypass every call passes untouched. Calls a tool makes itself
 * (`ctx.executeTool`) never come here, as nested calls are never held.
 */
export class ApprovedCalls {
	private asking = true;
	private calls: BoundCall[] = [];

	/** Whether the newest assistant message was held to the user's approval. */
	get asks(): boolean {
		return this.asking;
	}

	/** A new assistant message: earlier approvals are void, and `asking` says whether this one needs any. */
	reset(asking: boolean): void {
		this.asking = asking;
		this.calls = [];
	}

	approve(calls: readonly BoundCall[]): void {
		this.calls = [...calls];
	}

	/** `tool`, registered by `source`, as the turn may execute it. */
	guard<T extends ExecutableTool>(tool: T, source: string | undefined): T {
		const execute = async (toolCallId: string, params: never, ...rest: never[]) => {
			if (!this.asking) return tool.execute(toolCallId, params, ...rest);
			// A provider may repeat an id within a message: pi executes such calls in order, as the card listed them.
			const index = this.calls.findIndex((call) => call.toolCallId === toolCallId);
			if (index < 0) {
				if (isGatedTool(tool.name, source)) throw new Error(NEVER_ASKED_REASON);
				return tool.execute(toolCallId, params, ...rest);
			}
			const [call] = this.calls.splice(index, 1);
			if (call.name !== tool.name || call.source !== source) throw new Error(TOOL_REPLACED_REASON);
			return approvedTool(tool, call.argsHash).execute(toolCallId, params, ...rest);
		};
		return { ...tool, execute };
	}
}

/** A call dev3 ran after the user approved it: what the transcript shows and the model reads. */
export interface ApprovedRun {
	/** The parked call's id with `:approved`: its own card, apart from the parked one. */
	id: string;
	name: string;
	args: unknown;
	result: { content: unknown; details?: unknown };
	isError: boolean;
	/** pi's time for the call; absent on older runs. */
	durationMs?: number;
}

/** An approved call runs beside the parked one, under an id of its own. */
export const approvedCallId = (toolCallId: string): string => `${toolCallId}:approved`;

export interface ApprovalDetails {
	decision: HarnessApprovalDecision;
	parked: string[];
	ran: ApprovedRun[];
}

const NOTHING_TO_SHOW: Record<Exclude<HarnessApprovalDecision, "run">, string> = {
	deny: "The user did not approve the calls of your last message, so none of them ran.",
	replaced: "The user wrote a new message instead of approving the calls of your last message, so none of them ran.",
	expired:
		"The approval of the calls in your last message expired (the worktree's commit changed or a day passed), so none of them ran. Ask again if they are still needed.",
	changed: "The calls of your last message no longer match what was parked, so dev3 ran none of them.",
	unknown:
		"The user approved the calls of your last message, and dev3 stopped while it ran them. Their results above say they were not run, but any of them may have run, fully or in part. Check what actually happened before you go on. The approval is used up: a call that still has to run needs a new one.",
};

function outputText(content: unknown): string {
	const text = Array.isArray(content)
		? (content as { type?: string; text?: unknown }[]).map((block) => (block?.type === "text" && typeof block.text === "string" ? block.text : block?.type ? `[${block.type}]` : "")).join("\n")
		: String(content ?? "");
	return text.length > APPROVED_OUTPUT_LIMIT ? `${text.slice(0, APPROVED_OUTPUT_LIMIT)}\n… output cut at ${APPROVED_OUTPUT_LIMIT} characters …` : text;
}

/** The custom message that tells the agent what became of its parked batch, ahead of the user's text. */
export function approvalMessage(details: ApprovalDetails): { customType: string; content: string; display: true; details: ApprovalDetails } {
	const content =
		details.decision === "run"
			? [
					"The user approved the calls of your last message, and dev3 ran them for you. Their results above say they were not run; these replace them:",
					...details.ran.map((run) => `\n${run.name} (${run.isError ? "failed" : "done"}):\n${outputText(run.result.content)}`),
				].join("\n")
			: NOTHING_TO_SHOW[details.decision];
	return { customType: APPROVAL_MESSAGE_TYPE, content, display: true, details };
}

/** The parked calls as the session stored them, when each still matches its record; null when any does not. */
export function matchParkedCalls(messages: readonly unknown[], parked: readonly HarnessParkedCall[]): { message: unknown; calls: ToolCallBlock[] } | null {
	if (parked.length === 0) return null;
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as { role?: string; content?: unknown; stopReason?: string };
		if (message?.role !== "assistant") continue;
		const calls = toolCalls(message);
		if (!calls.some((call) => call.id === parked[0].toolCallId)) continue;
		if (!piRunsCalls(message)) return null;
		const matched = parked.map((record) => calls.find((call) => call.id === record.toolCallId && call.name === record.name && argsHash(call.arguments) === record.argsHash));
		return matched.every(Boolean) && calls.length === parked.length ? { message, calls: matched as ToolCallBlock[] } : null;
	}
	return null;
}
