import { createHash } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { readInboxMessage } from "./inbox";
import { worktreeIdentity } from "./continuation";
import type { PlannedRestart } from "./ledger";
import { ADDS_NOTHING } from "./session-path";
import type { PiModule } from "./turn";
import type { NormalizedBuildSystemPromptOptions, SessionEntry } from "@earendil-works/pi-coding-agent";
import { applyBasePrompt, type PromptEngine } from "./base-prompt";

type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];
type Manager = Session["sessionManager"];

export function syncFile(path: string): void {
	const fd = openSync(path, "r+");
	try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** Of the first `size` bytes, or of the whole file. */
export function sessionDigest(path: string, size = Number.POSITIVE_INFINITY): string {
	const hash = createHash("sha256");
	const chunk = Buffer.allocUnsafe(128 * 1024);
	const fd = openSync(path, "r");
	try {
		for (let left = size; ;) {
			const read = left > 0 ? readSync(fd, chunk, 0, Math.min(chunk.length, left), null) : 0;
			if (!read) return hash.digest("hex");
			hash.update(chunk.subarray(0, read));
			left -= read;
		}
	} finally { closeSync(fd); }
}

/** The active branch must contain exactly one result per call in its final batch, including failed calls. */
export function completeBatch(manager: Pick<Manager, "getBranch">): boolean {
	const results = new Map<string, string>();
	for (const entry of manager.getBranch().reverse()) {
		if (ADDS_NOTHING.has(entry.type)) continue;
		if (entry.type !== "message") return false;
		const message = entry.message;
		if (message.role === "toolResult") {
			if (results.has(message.toolCallId)) return false;
			results.set(message.toolCallId, message.toolName);
			continue;
		}
		if (message.role !== "assistant" || !results.size || message.stopReason === "aborted" || message.stopReason === "error") return false;
		const calls = message.content.filter(block => block.type === "toolCall");
		return calls.length === results.size && calls.every(call => results.get(call.id) === call.name && results.delete(call.id));
	}
	return false;
}

export function steerDigest(dir: string, ids: string[]): string {
	const hash = createHash("sha256");
	if (!Array.isArray(ids) || new Set(ids).size !== ids.length) throw new Error("Invalid pending steers");
	for (const id of ids) {
		const message = typeof id === "string" && readInboxMessage(dir, id);
		if (!message) throw new Error("A pending steer changed before restart");
		hash.update(JSON.stringify(message));
	}
	return hash.digest("hex");
}

/** Every line after the saved bytes is a whole record beside the conversation: a cache warm-up that came back after the save. */
function addsNothingAfter(file: string, size: number): boolean {
	if (statSync(file).size === size) return true;
	return readFileSync(file).subarray(size).toString("utf8").split("\n").every((line) => {
		if (!line) return true;
		try {
			return ADDS_NOTHING.has((JSON.parse(line) as SessionEntry).type);
		} catch {
			return false;
		}
	});
}

/** Why the chat is not the one that was saved for the restart, or null when it is. */
export function changedSession(point: PlannedRestart, file: string | undefined, cwd: string): string | null {
	if (point.format !== 1 || typeof point.leaf !== "string" || !point.leaf || !point.worktree ||
		(point.compactInstructions !== undefined && typeof point.compactInstructions !== "string") ||
		(point.size !== undefined && !(Number.isSafeInteger(point.size) && point.size > 0))) return "restart-point";
	if (!file) return "session-missing";
	if (worktreeIdentity(cwd) !== point.worktree) return "worktree";
	if (sessionDigest(file, point.size) !== point.file) return "session-content";
	return point.size !== undefined && !addsNothingAfter(file, point.size) ? "entries-after-save" : null;
}

/**
 * How a chat {@link changedSession} passed goes on. `batch`: straight from the results, as if nothing happened.
 * `history`: that is not proven, but every call has its result, so a message asks the model to go on.
 */
export type PlannedResume = { how: "batch" } | { how: "history" | "refused"; why: string };

/** Tells the host how a planned restart that did not simply resume went, for the log. */
export const PLANNED_RESUME = "dev3_planned_resume";

export function plannedResume(manager: Pick<Manager, "getBranch">, point: PlannedRestart, samePi: boolean): PlannedResume {
	const branch = manager.getBranch();
	const leaf = branch.findIndex((entry) => entry.id === point.leaf);
	if (leaf < 0) return { how: "refused", why: "leaf-missing" };
	const after = branch.slice(leaf + 1).filter((entry) => !ADDS_NOTHING.has(entry.type));
	if (after.some((entry) => entry.type === "message" || entry.type === "branch_summary")) return { how: "refused", why: "messages-after-batch" };
	if (!everyCallAnswered(branch)) return { how: "refused", why: "unanswered-call" };
	if (!samePi) return { how: "history", why: "pi-version" };
	if (after.length) return { how: "history", why: `after-batch:${after[0].type}` };
	return completeBatch(manager) ? { how: "batch" } : { how: "history", why: "batch-unmatched" };
}

function everyCallAnswered(branch: ReturnType<Manager["getBranch"]>): boolean {
	const answered = new Set<string>();
	for (let at = branch.length - 1; at >= 0; at--) {
		const entry = branch[at];
		if (entry.type !== "message") continue;
		const { message } = entry;
		if (message.role === "toolResult") answered.add(message.toolCallId);
		if (message.role !== "assistant") continue;
		const calls = message.content.filter((block) => block.type === "toolCall");
		return message.stopReason !== "aborted" && message.stopReason !== "error" && calls.length > 0 && calls.every((call) => answered.has(call.id));
	}
	return false;
}

/** The custom message that takes back an older build's promise to compact. */
export const OLD_COMPACT_REQUEST_TYPE = "dev3.compact-dropped";
export const OLD_COMPACT_REQUEST =
	"[dev3] Your compact request will not run: dev3 was updated and you no longer have that tool. Nothing was compacted and nothing is queued, so do not stop for it: go on with the task.";

/**
 * A point an older build wrote may hold the agent's compact request, whose result told it to finish and be resumed.
 * Without this the agent would stop and wait for a resume that never comes.
 */
export async function dropOldCompactRequest(session: Pick<Session, "sendCustomMessage">, point: PlannedRestart): Promise<void> {
	if (point.compactInstructions === undefined) return;
	await session.sendCustomMessage({ customType: OLD_COMPACT_REQUEST_TYPE, content: OLD_COMPACT_REQUEST, display: false });
}

/** pi 1.7.0 has agent.continue(), but only AgentSession owns compaction, retries and before-settle handlers. */
export async function resumeBatch(session: Session, signal: AbortSignal, prepare: Session["agent"]["prepareNextTurnWithContext"], sections: Readonly<Record<string, string>>, engine: PromptEngine): Promise<void> {
	const runtime = session as unknown as {
		_startRun(): Promise<void>;
		_prepareRun(): Promise<unknown[]>;
		_baseSystemPromptOptions: NormalizedBuildSystemPromptOptions;
		_runSystemPromptOptions?: NormalizedBuildSystemPromptOptions;
	};
	const agent = session.agent;
	if (!prepare || typeof runtime._startRun !== "function" || typeof runtime._prepareRun !== "function") {
		throw new Error("This pi version cannot resume a planned restart");
	}
	const { messages, tools } = agent.state;
	let index = messages.length - 1;
	while (index >= 0 && messages[index].role !== "assistant") index--;
	const message = messages[index];
	if (message?.role !== "assistant") throw new Error("Missing batch before restart");
	const toolResults = messages.slice(index + 1).filter(m => m.role === "toolResult");
	if (!toolResults.length) throw new Error("Missing tool results before restart");
	const original = runtime._prepareRun;
	// Replace only the starting prompt. An empty message list runs the existing context through pi's normal loop.
	runtime._prepareRun = async () => {
		runtime._prepareRun = original;
		// No `before_agent_start` runs here: without its sections pi would tell the model they were removed.
		const base = runtime._baseSystemPromptOptions;
		const options = { ...base, sections: { ...base.sections }, toolGuidelines: { ...base.toolGuidelines } };
		applyBasePrompt(engine, options);
		Object.assign(options.sections, sections);
		runtime._runSystemPromptOptions = options;
		const next = await prepare({ message, toolResults, context: { messages, tools }, newMessages: [] }, signal);
		if (next?.context) agent.state.messages = next.context.messages;
		if (signal.aborted) throw new Error("Stopped before resuming");
		return next?.messages ?? [];
	};
	try { await runtime._startRun(); } finally { runtime._prepareRun = original; }
}
