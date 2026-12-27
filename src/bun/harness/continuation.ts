import { closeSync, openSync, readSync, statSync } from "node:fs";
import type { ContinuationPoint } from "./ledger";
import { imageRefusal } from "./image-refusal";
import { LIMITS_ENTRY_TYPE, STAMP_ENTRY_TYPE, STYLE_ENTRY_TYPE } from "./meter";
import { SUBAGENT_TOOL } from "./protocol";
import type { PiModule } from "./turn";

/** How much of a cut-off call's arguments the message quotes. */
const CUT_CALL_CHARS = 400;

/** Tells an agent whose turn dev3's end cut off to go on, naming the calls whose outcome nobody knows. */
export function continuationMessage(branch: readonly Entry[], startedSubagent?: (toolCallId: string) => string | undefined): string {
	const started: string[] = [];
	const cut = unansweredCalls(branch).filter(({ id, name }) => {
		const child = name === SUBAGENT_TOOL ? startedSubagent?.(id) : undefined;
		if (child) started.push(`- ${child}`);
		return !child;
	});
	return ["dev3: You were interrupted mid-task: dev3 or your process ended while you worked.",
		...(cut.length ? [
			"These calls were cut off, so nobody knows whether they took effect, and a command may even still run:",
			...cut.map((call) => `- ${callText(call)}`),
			"Check their effect first. Run one again only when you see that it did not happen.",
		] : ["Every call above that shows a result has finished."]),
		...(started.length ? ["These subagents of yours had started and go on by themselves. Do not start them again: each result comes in a [dev3] message.", ...started] : []),
		"Then continue from where you stopped, without repeating completed work.",
	].join("\n");
}

function callText({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }): string {
	const text = name === "bash" && typeof args?.command === "string" ? args.command : JSON.stringify(args ?? {});
	return `${name}: ${text.length > CUT_CALL_CHARS ? `${text.slice(0, CUT_CALL_CHARS)}…` : text}`;
}

/** The calls dev3's end cut off, as an agent reads them. */
export const cutCalls = (branch: readonly Entry[]): string[] => unansweredCalls(branch).map(callText);

/** The calls of the newest reply that have no result. */
function unansweredCalls(branch: readonly Entry[]) {
	const answered = new Set<string>();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "message") continue;
		const { message } = entry;
		if (message.role === "user") return [];
		if (message.role === "toolResult") answered.add(message.toolCallId);
		// A failed reply's calls never ran.
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		return message.content.flatMap((block) => (block.type === "toolCall" && !answered.has(block.id) ? [block] : []));
	}
	return [];
}

/** For a chat a planned restart could not pick up in place: unlike after a crash, every result is known. */
export const RESTARTED_MESSAGE = "dev3: dev3 was restarted while you worked. Every tool call above finished and its result is recorded. Continue from where you stopped, without repeating finished work.";

/** A new directory at the same path isn't the worktree that received the request. */
export function worktreeIdentity(path: string): string | undefined {
	try {
		const stat = statSync(path, { bigint: true });
		if (stat.isDirectory()) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
	} catch { /* Missing worktree: no automatic continuation. */ }
}

export function sessionStamp(file: string | undefined): string | undefined {
	if (!file) return;
	try {
		const stat = statSync(file, { bigint: true });
		if (stat.isFile()) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
	} catch { /* Missing history: no automatic continuation. */ }
}

/** Whether the session is the one a point was noted for, unchanged or only appended to: dev3 can end between a line and its point. */
export function sameSession(file: string | undefined, noted: string | undefined): boolean {
	const now = sessionStamp(file);
	if (!file || !now || !noted) return false;
	if (now === noted) return true;
	const [device, inode, size] = now.split(":");
	const [notedDevice, notedInode, notedSize] = noted.split(":");
	return device === notedDevice && inode === notedInode && Number(size) > Number(notedSize) && endsWithLine(file, Number(size));
}

/** A line cut in half by a power loss would swallow the next one. */
function endsWithLine(file: string, size: number): boolean {
	const last = Buffer.alloc(1);
	const fd = openSync(file, "r");
	try {
		return readSync(fd, last, 0, 1, size - 1) === 1 && last[0] === 0x0a;
	} finally {
		closeSync(fd);
	}
}

type Manager = ReturnType<PiModule["SessionManager"]["open"]>;

/** Verify the conversation, not the outcome of its tools. Only the agent can check what actually happened. */
export function canContinue(manager: Manager, point: ContinuationPoint, cwd: string): boolean {
	if (!sameSession(manager.getSessionFile(), point.file)) return false;
	if (!point.worktree || worktreeIdentity(cwd) !== point.worktree) return false;
	const branch = manager.getBranch();
	if (!branch.some((entry) => entry.id === point.leaf)) return false;
	const index = branch.findIndex(e => e.id === point.entryId && e.type === "message" && e.message.role === "user");
	if (index < 0) return false;
	const tail = branch.slice(index + 1);
	if (tail.filter(e => e.type === "message" && e.message.role === "user").length !== (point.steers?.length ?? 0)) return false;
	// A refused image dev3 left out: a later call in the same run shows the turn went on past it.
	const wentOn = (index: number) => tail.slice(index + 1).some(e => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "toolUse");
	const leftOut = new Set(tail.flatMap((e) => (e.type === "context_edit" && e.replacement === null ? [e.targetId] : [])));
	return tail.every((entry, index) => {
		if (entry.type === "branch_summary") return false;
		if (entry.type !== "message") return true;
		const m = entry.message;
		if (m.role === "user" || m.role === "system" || m.role === "toolResult") return true;
		if (m.role === "assistant" && m.stopReason === "error" && m.content.length === 0 && imageRefusal(m.errorMessage) && wentOn(index)) return true;
		// A failed try pi took out of the context, to ask again.
		if (m.role === "assistant" && m.stopReason === "error" && leftOut.has(entry.id)) return true;
		if (m.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") return false;
		// A final answer is one only until a message the run took after it.
		return m.content.some(block => block.type === "toolCall") || tail.slice(index + 1).some(e => e.type === "message" && e.message.role === "user");
	});
}

/** The hidden message a retry sends to start the model on what the session already holds. */
export const RETRY_NOTE_TYPE = "dev3-retry";
const ANSWER_MESSAGE = "Continue answering the last user message.";
const GO_ON_MESSAGE = "dev3: The model could not be reached for a while. Every tool call above finished and its result is recorded. Continue from where you stopped, without repeating finished work.";

type Entry = ReturnType<Manager["getBranch"]>[number];

/** Entries dev3 or pi writes anew for every request: they go with the failed one they were written for. */
const PER_REQUEST: ReadonlySet<string> = new Set([STAMP_ENTRY_TYPE, LIMITS_ENTRY_TYPE, STYLE_ENTRY_TYPE]);

/**
 * Where the session stood before the requests at its end that got nothing back, or null when none did. A long retry goes
 * on from there: a night offline leaves neither its failures nor its notes in what the model and the user read.
 */
export function beforeFailedRequests(branch: readonly Entry[]): string | null {
	let point: string | null = null;
	const failed = new Set<string>();
	for (let index = branch.length - 1; index > 0; index--) {
		const entry = branch[index];
		if (entry.type === "message" ? entry.message.role === "assistant" && entry.message.stopReason === "error" && entry.message.content.length === 0 : entry.type === "custom_message" && entry.customType === RETRY_NOTE_TYPE) {
			failed.add(entry.id);
			point = branch[index - 1].id;
			continue;
		}
		const passing = entry.type === "model_change" || entry.type === "thinking_level_change" || entry.type === "custom_message" ||
			(entry.type === "custom" && PER_REQUEST.has(entry.customType)) ||
			// pi leaves a failed reply out of the context with an edit that follows it.
			(entry.type === "context_edit" && branch.slice(0, index).some((each) => each.id === entry.targetId && each.type === "message" && each.message.role === "assistant" && each.message.stopReason === "error"));
		if (!passing) break;
	}
	return point;
}

/** What tells the model to go on: the plain request again, or where its work stands and whether every result is known. */
export function goOnNote(branch: readonly Entry[]): { customType: string; content: string; display: false } {
	let content = ANSWER_MESSAGE;
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "message") continue;
		const { message } = entry;
		if (message.role === "user") break;
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		content = unansweredCalls(branch).length ? continuationMessage(branch) : GO_ON_MESSAGE;
		break;
	}
	return { customType: RETRY_NOTE_TYPE, content, display: false };
}
