/**
 * `runs.jsonl`, dev3's append-only ledger beside pi's session file (design D2). A turn writes
 * a `run-start` before it runs and a `run-end` after, so a start with no end is a turn that
 * died with dev3. Readers skip lines they do not know, and a torn last line.
 */
import type { HarnessMcpProblem } from "../../shared/harness-mcp";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { type FailedAgentExtension, type HarnessClosedQuestion, type HarnessParkedCall, type HarnessQuestion, type HarnessTurnStats, MAX_RUN_STARTS } from "../../shared/harness-conversation";
import type { HarnessStopCause, HarnessTurnOutcome } from "./protocol";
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

export interface PlannedRestart {
	format: 1;
	runId: string;
	binding: string;
	worktree: string;
	piVersion: string;
	leaf: string;
	file: string;
	steers: string[];
	steerDigest: string;
	/** Only in a point an older build wrote: a compact the agent had asked for (`dropOldCompactRequest`). */
	compactInstructions?: string;
}

export type LedgerRecord =
	| { type: "planned-restart"; runId: string; at: string; point: PlannedRestart }
	| { type: "restart-resumed"; runId: string; at: string }
	| { type: "continuation-point"; runId: string; at: string; point: ContinuationPoint }
	| { type: "run-pulse"; runId: string; at: string }
	| { type: "recovery"; runId: string; at: string; state: "partial" | "completed" | "cancelled" | "shutdown" | "blocked" | "failed" | "waiting" | "attempt"; attempt?: number; due?: number }
	| {
			type: "run-start";
			runId: string;
			at: string;
			pid: number;
			instance: string;
			checkpoint?: TurnCheckpoint;
			reviewOnly?: true;
			continuation?: true;
			retries?: number;
			/** Written up front: a newer pi that dies mid-turn must still block an older one (W8). */
			piVersion?: string;
			/** The inbox messages this turn took (H4a-2): never sent again unless its run-end hands them back. */
			inbox?: string[];
			/** The prompt's pieces, in order, when it carries pasted text: the only source of a pasted chip. */
			prompt?: PromptPiece[];
			/** The `ask_user` question this run was sent beside, not as its answer: it stays waiting through the run. */
			question?: HarnessQuestion;
			/** The question the user dismissed, which this run's prompt told the model about (`dismissed` note). */
			dismissalTold?: string;
			/** The account, model and effort it was sent on; a run from before accounts could change has none. */
			route?: HarnessRunRoute;
	  }
	| {
			type: "run-end";
			runId: string;
			at: string;
			outcome: HarnessTurnOutcome;
			stopCause?: HarnessStopCause;
			error?: string;
			piVersion: string;
			sessionHeaderVersion?: number;
			/** False when the turn ended before pi had the prompt (refused, say): its inbox messages are queued again. */
			promptSent?: boolean;
			/** Who stopped it: the user's Stop, or the task's teardown (finished, hibernated). A deadline is `stopCause`. */
			stoppedBy?: HarnessStoppedBy;
			/** The `ask_user` question it ended on: waiting until a later turn starts (H4b-1). */
			question?: HarnessQuestion;
			/** The agent withdrew the waiting question this run carried (`withdraw_question`), with its reason. */
			questionWithdrawn?: { toolCallId: string; reason: string };
			/** The batch it parked for the user's approval (H4b-2a): waiting until a later turn starts. */
			parked?: HarnessParked;
			/** The installed agent extension that failed to load, so the turn never ran (H5b-2): the view offers Disable. */
			extension?: FailedAgentExtension;
			/** The turn's numbers (time, calls, tokens, cost); a run an older dev3 ended, or one dev3 died in, has none. */
			stats?: HarnessTurnStats;
			/** Steers handed to this run that pi never took: they wait in the queue again. */
			steersUndelivered?: string[];
			/** Approved MCP servers that were not usable in this run, and why (redacted): a note under it. */
			mcp?: HarnessMcpProblem[];
	  }
	/**
	 * The user steered run `runId` with inbox message `inbox` (written before the worker hears of it, as `run-start` is):
	 * taken unless that run's `run-end` names it undelivered. `prompt` splits it like a `run-start`'s.
	 */
	| { type: "steer"; runId: string; at: string; inbox: string; prompt?: PromptPiece[] }
	| { type: "lock-takeover"; at: string; previous: LockOwner; instance: string }
	/** The user dismissed the waiting `ask_user` question `toolCallId` without answering it: it no longer waits. */
	| { type: "question-dismissed"; at: string; toolCallId: string; question: string }
	/** The user switched the conversation's account in the composer; `previous` is null when none was stamped. */
	| { type: "account"; at: string; accountId: string; previous: string | null }
	/** The user restarted the task: later turns go to a fresh pi session, and nothing before this record waits. */
	| { type: "new-conversation"; at: string; generation: number };

/** Whether the file ends mid-line: a crash tore its last append. */
function endsTorn(path: string): boolean {
	if (!existsSync(path)) return false;
	const size = statSync(path).size;
	if (size === 0) return false;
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
	const lead = endsTorn(path) ? "\n" : "";
	// One write per line with O_APPEND: two writers never interleave inside a line.
	appendFileSync(path, `${lead}${JSON.stringify(record)}\n`);
}

export function readLedger(dir: string): LedgerRecord[] {
	const path = join(dir, LEDGER_FILE);
	if (!existsSync(path)) return [];
	const records: LedgerRecord[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const record = JSON.parse(line) as LedgerRecord;
			if (record && typeof record.type === "string") records.push(record);
		} catch {
			// A torn line from a crash mid-append.
		}
	}
	return records;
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

/** The records of the current conversation: a restart leaves nothing of the one before waiting or held. */
function currentConversation(records: LedgerRecord[]): LedgerRecord[] {
	for (let index = records.length - 1; index >= 0; index--) if (records[index].type === "new-conversation") return records.slice(index + 1);
	return records;
}

/** The newest pi that ever started or ended a turn here; an older pi refuses to continue (W8). */
export function newestLedgerPiVersion(records: LedgerRecord[]): string | undefined {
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
	const records = currentConversation(all as LedgerRecord[]);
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
export function lastRunHeld(records: LedgerRecord[], dir: string): boolean {
	const run = latestRun(records);
	if (!run) return false;
	const { end, start } = run;
	if (!end) {
		if (run.planned || run.marked("cancelled")) return true;
		if (!start.checkpoint || run.marked("completed")) return false;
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
function newestReachedEnd(all: LedgerRecord[]): Extract<LedgerRecord, { type: "run-end" }> | null {
	return newestReachedRun(all)?.end ?? null;
}

/** The newest run that reached pi (or still may), with its end once written. */
function newestReachedRun(all: LedgerRecord[]): { start: Extract<LedgerRecord, { type: "run-start" }>; end: Extract<LedgerRecord, { type: "run-end" }> | null } | null {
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
 * The `ask_user` question the agent waits on (H4b-1): the one its newest run ended on, or the one that run was sent
 * beside and carried, running, stopped or dead alike. Only a run started without it, the answer's, ends the wait.
 */
export function pendingQuestion(records: LedgerRecord[]): HarnessQuestion | null {
	const run = newestReachedRun(records);
	const question = run?.end?.question ?? run?.start.question ?? null;
	return question && !closedQuestionIds(records).has(question.toolCallId) ? question : null;
}

/** The waiting question came through a turn sent beside it: other messages now stand between it and its answer. */
export function questionCarried(records: LedgerRecord[]): boolean {
	const run = newestReachedRun(records);
	return !run?.end?.question && !!run?.start.question && !closedQuestionIds(records).has(run.start.question.toolCallId);
}

/** The current conversation's questions closed without an answer, oldest first; a call id closes once. */
export function closedQuestions(records: LedgerRecord[]): HarnessClosedQuestion[] {
	const closed = new Map<string, HarnessClosedQuestion>();
	for (const record of currentConversation(records)) {
		if (record.type === "question-dismissed" && !closed.has(record.toolCallId)) closed.set(record.toolCallId, { toolCallId: record.toolCallId, by: "user", at: record.at });
		if (record.type === "run-end" && record.questionWithdrawn && !closed.has(record.questionWithdrawn.toolCallId)) {
			closed.set(record.questionWithdrawn.toolCallId, { toolCallId: record.questionWithdrawn.toolCallId, by: "agent", at: record.at, reason: record.questionWithdrawn.reason });
		}
	}
	return [...closed.values()];
}

function closedQuestionIds(records: LedgerRecord[]): Set<string> {
	return new Set(closedQuestions(records).map((closed) => closed.toolCallId));
}

/**
 * The question the user dismissed that the model has not been told about yet: no run that reached pi named it since.
 * The next turn's prompt carries a note saying it was dismissed, never an answer.
 */
export function untoldDismissal(records: LedgerRecord[]): { toolCallId: string; question: string } | null {
	const current = currentConversation(records);
	const unreached = new Set<string>();
	for (const record of current) if (record.type === "run-end" && (record.promptSent === false || record.outcome === "refused")) unreached.add(record.runId);
	for (let index = current.length - 1; index >= 0; index--) {
		const record = current[index];
		if (record.type === "run-start" && record.dismissalTold && !unreached.has(record.runId)) return null;
		if (record.type === "question-dismissed") return { toolCallId: record.toolCallId, question: record.question };
	}
	return null;
}

/** The batch waiting for the user's approval, with when it parked (H4b-2a). */
export function pendingApproval(records: LedgerRecord[]): (HarnessParked & { parkedAt: string }) | null {
	const end = newestReachedEnd(records);
	return end?.parked ? { ...end.parked, parkedAt: end.at } : null;
}

/** The newest turn, if it ended before its prompt reached the model: the window that sent it gets the text back. */
export function unsentRun(records: LedgerRecord[]): { runId: string; outcome: HarnessTurnOutcome; error?: string } | null {
	const current = currentConversation(records);
	let last: string | null = null;
	for (const record of current) if (record.type === "run-start") last = record.runId;
	const end = last ? current.find((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && record.runId === last) : undefined;
	if (!end || end.promptSent !== false) return null;
	return { runId: end.runId, outcome: end.outcome, ...(end.error ? { error: end.error } : {}) };
}

/** The agent extension the newest turn failed on, until a later turn starts: the view still offers to disable it. */
export function failedExtensionRun(records: LedgerRecord[]): (FailedAgentExtension & { runId: string }) | null {
	const current = currentConversation(records);
	let last: string | null = null;
	for (const record of current) if (record.type === "run-start") last = record.runId;
	if (!last) return null;
	const end = current.find((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && record.runId === last);
	return end?.extension ? { ...end.extension, runId: last } : null;
}

/** When each run of the current conversation started, by run id: written before pi sees the prompt. */
export function runStarts(records: LedgerRecord[]): Record<string, string> {
	const starts = currentConversation(records).flatMap((record) => (record.type === "run-start" ? [[record.runId, record.at] as const] : []));
	return Object.fromEntries(starts.slice(-MAX_RUN_STARTS));
}

/** The account each run `runStarts` names was sent on, by run id; a run from before routes has none. */
export function runAccounts(records: LedgerRecord[]): Record<string, string> {
	const shown = new Set(Object.keys(runStarts(records)));
	const accounts: Record<string, string> = {};
	for (const record of currentConversation(records)) {
		if (record.type === "run-start" && record.route && shown.has(record.runId)) accounts[record.runId] = record.route.accountId;
	}
	return accounts;
}

/** The numbers the runs `runStarts` names ended with, by run id: a footer for each, never one for a run long gone. */
export function runStats(records: LedgerRecord[]): Record<string, HarnessTurnStats> {
	const shown = new Set(Object.keys(runStarts(records)));
	const stats: Record<string, HarnessTurnStats> = {};
	for (const record of currentConversation(records)) {
		if (record.type === "run-end" && record.stats && shown.has(record.runId)) stats[record.runId] = record.stats;
	}
	return stats;
}

/** A stale unmatched start cannot make a later settled turn, or a new conversation, look interrupted. */
export function latestRun(records: LedgerRecord[]) {
	const current = currentConversation(records);
	for (let i = current.length - 1; i >= 0; i--) {
		const start = current[i];
		if (start.type !== "run-start") continue;
		const following = current.slice(i + 1);
		const end = following.find((r): r is Extract<LedgerRecord, { type: "run-end" }> => r.type === "run-end" && r.runId === start.runId);
		const marks = following.filter((r): r is Extract<LedgerRecord, { type: "recovery" }> => r.type === "recovery" && r.runId === start.runId);
		const marked = (state: typeof marks[number]["state"]) => marks.some((m) => m.state === state);
		const last = marks[marks.length - 1];
		const retries = marks.reduce((used, m) => Math.max(used, m.attempt ?? 0), start.retries ?? 0);
		const steers = following.flatMap(r => r.type === "steer" && r.runId === start.runId ? [r.inbox] : []);
		let boundary: Extract<LedgerRecord, { type: "continuation-point" }> | undefined;
		let planned: Extract<LedgerRecord, { type: "planned-restart" }> | undefined;
		let pulse: string | undefined;
		for (const r of following) {
			if (!("runId" in r) || r.runId !== start.runId) continue;
			if (r.type === "recovery" && r.state === "partial") boundary = undefined;
			if (r.type === "continuation-point") boundary = r;
			if (r.type === "planned-restart") planned = r;
			if (r.type === "restart-resumed") planned = undefined;
			if (r.type === "run-pulse") pulse = r.at;
		}
		return { start, end, marked, last, retries, steers, boundary, pulse, planned: !end && !marked("cancelled") ? planned : undefined };
	}
	return null;
}

export function lastRunInterrupted(records: LedgerRecord[]): boolean {
	const run = latestRun(records);
	return !!run && !run.planned && !run.end && !run.marked("completed") && !run.marked("cancelled");
}

/** The MCP servers each shown run could not use (ledger `run-end.mcp`), by run id: a note under that run. */
export function runMcpProblems(records: LedgerRecord[]): Record<string, HarnessMcpProblem[]> {
	const shown = new Set(Object.keys(runStarts(records)));
	const problems: Record<string, HarnessMcpProblem[]> = {};
	for (const record of currentConversation(records)) {
		if (record.type === "run-end" && record.mcp?.length && shown.has(record.runId)) problems[record.runId] = record.mcp;
	}
	return problems;
}

/** Turns that started and never ended: they died with the dev3 that ran them. */
export function unfinishedRuns(records: LedgerRecord[]): string[] {
	const open = new Set<string>();
	for (const record of records) {
		if (record.type === "run-start") open.add(record.runId);
		else if (record.type === "run-end") open.delete(record.runId);
	}
	return [...open];
}
