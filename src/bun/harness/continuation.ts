import { statSync } from "node:fs";
import type { ContinuationPoint } from "./ledger";
import { imageRefusal } from "./image-refusal";
import { LIMITS_ENTRY_TYPE, STAMP_ENTRY_TYPE, STYLE_ENTRY_TYPE } from "./meter";
import type { PiModule } from "./turn";

export const CONTINUATION_MESSAGE = "dev3: You were interrupted mid-task. I don't know which actions finished. Check where you left off and what actually happened, then continue from there without repeating completed work.";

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

type Manager = ReturnType<PiModule["SessionManager"]["open"]>;

/** Verify the conversation, not the outcome of its tools. Only the agent can check what actually happened. */
export function canContinue(manager: Manager, point: ContinuationPoint, cwd: string): boolean {
	if (!point.file || sessionStamp(manager.getSessionFile()) !== point.file || manager.getLeafId() !== point.leaf) return false;
	if (!point.worktree || worktreeIdentity(cwd) !== point.worktree) return false;
	const branch = manager.getBranch();
	const index = branch.findIndex(e => e.id === point.entryId && e.type === "message" && e.message.role === "user");
	if (index < 0) return false;
	const tail = branch.slice(index + 1);
	if (tail.filter(e => e.type === "message" && e.message.role === "user").length !== (point.steers?.length ?? 0)) return false;
	// A refused image dev3 left out: a later call in the same run shows the turn went on past it.
	const wentOn = (index: number) => tail.slice(index + 1).some(e => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "toolUse");
	return tail.every((entry, index) => {
		if (entry.type === "branch_summary") return false;
		if (entry.type !== "message") return true;
		const m = entry.message;
		if (m.role === "user" || m.role === "system" || m.role === "toolResult") return true;
		if (m.role === "assistant" && m.stopReason === "error" && m.content.length === 0 && imageRefusal(m.errorMessage) && wentOn(index)) return true;
		if (m.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") return false;
		return m.content.some(block => block.type === "toolCall");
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
	const results = new Set<string>();
	let content = ANSWER_MESSAGE;
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry.type !== "message") continue;
		const { message } = entry;
		if (message.role === "user") break;
		if (message.role === "toolResult") results.add(message.toolCallId);
		if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") continue;
		content = message.content.every((block) => block.type !== "toolCall" || results.has(block.id)) ? GO_ON_MESSAGE : CONTINUATION_MESSAGE;
		break;
	}
	return { customType: RETRY_NOTE_TYPE, content, display: false };
}
