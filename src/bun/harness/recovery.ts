import { createHash } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProviderFailure } from "../../shared/harness-provider-failure";
import type { HarnessPromptImage, HarnessRecovery, HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { type InboxLogRecord, readInboxLog } from "./inbox";
import { splitRecordedPrompt } from "./user-parts";
import { pidAlive } from "./lock";
import { sameSession, sessionStamp } from "./continuation";
import { composePrompt } from "./prompt-pastes";
import { type ContinuationPoint, latestRun, type LedgerRecord, pendingApproval, returnedSteers, type RunDecision, type TurnCheckpoint } from "./ledger";
import { MAX_HELD_WAIT_MS, MAX_RETRIES, RECOVERY_WINDOW_MS, retryDelay, transientFailure, permanentFailure } from "./retry";

export interface RetryInput {
	text: string;
	images: HarnessPromptImage[];
	pastes: string[];
	/** dev3 wrote the text; the user only sent it. */
	composed?: true;
	/** An edit, or a message with a note beside it: only the stored message goes on, for sent anew it would lose that. */
	storedOnly?: true;
}

export interface RetryPlan {
	runId: string;
	automatic: boolean;
	/** Only the user may send it again, and only as the message the session already holds. */
	untouched?: boolean;
	entryId?: string;
	continuation?: ContinuationPoint;
	attempt: number;
	due?: number;
	checkpoint?: TurnCheckpoint;
}

const inputFile = (dir: string) => join(dir, "retry-input.json");
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function matchesInput(input: RetryInput, checkpoint: TurnCheckpoint): boolean {
	return digest(JSON.stringify(input)) === checkpoint.inputHash;
}

export function clearInput(dir: string): void {
	rmSync(inputFile(dir), { force: true });
}

/** Keep one exact input for the gap before pi stores the user entry. The ledger only holds its digest. */
export function saveInput(dir: string, input: RetryInput, binding: string, origin: string): TurnCheckpoint {
	const body = JSON.stringify(input);
	clearInput(dir);
	writeFileSync(inputFile(dir), body, { mode: 0o600, flag: "wx" });
	return { inputHash: digest(body), binding, origin };
}

export function readInput(dir: string, checkpoint: TurnCheckpoint): RetryInput | null {
	try {
		const body = readFileSync(inputFile(dir), "utf8");
		return digest(body) === checkpoint.inputHash ? JSON.parse(body) : null;
	} catch {
		return null;
	}
}

export function checkpointBinding(...scope: unknown[]): string {
	return digest(JSON.stringify(scope));
}

function failureReason(end: Extract<LedgerRecord, { type: "run-end" }> | undefined, shutdown: boolean): HarnessRecovery["reason"] {
	if (shutdown) return "shutdown";
	if (!end) return "interrupted";
	if (end.stopCause || end.outcome === "interrupted") return "worker";
	const error = end.error ?? "";
	if (end.failure && !end.failure.kind.endsWith("-limit")) return "auth";
	if (/\b(?:401|403|unauthorized|forbidden|authentication|invalid[_ ]api[_ ]?key|not signed in)\b/i.test(error)) return "auth";
	if (permanentFailure(error)) return "rejected";
	return transientFailure(error) ? "provider" : "failed";
}

type UserMessage = Extract<HarnessTranscriptMessage, { role: "user" }>;

/** The prompt word for word as pi stored it, and without the notes pi put after it about the images it resized. */
const storedTexts = (user: UserMessage) => (user.imageNotes ? [user.text + user.imageNotes, user.text] : [user.text]);

/** `send` trimmed a wordless message off the batch's start or end: the stored prompt does not prove it was there. */
const trimmedBatch = (records: readonly InboxLogRecord[]) => records.length > 1 && (!records[0].chars || !records[records.length - 1].chars);

/** Whether the stored turn is what the run was given, whoever wrote it: it goes on as stored history, so nobody's words become another's. */
function knownTurn(dir: string, inbox: string[], steers: string[], point: Pick<ContinuationPoint, "entryId" | "steers">, recent: HarnessTranscriptMessage[]): boolean {
	const delivered = point.steers ?? [];
	if (delivered.length !== steers.length || delivered.some((id, i) => id !== steers[i])) return false;
	if (!inbox.length && !steers.length) return true;
	const users = recent.filter((m): m is UserMessage => m.role === "user");
	if (users.length !== steers.length + 1 || users[0].id !== point.entryId) return false;
	const log = readInboxLog(dir);
	for (const [index, ids] of [inbox, ...steers.map(id => [id])].entries()) {
		if (!ids.length) continue;
		const records = ids.flatMap(id => log.get(id) ?? []);
		if (records.length !== ids.length || trimmedBatch(records) || !storedTexts(users[index]).some((text) => splitRecordedPrompt(text, records))) return false;
	}
	return true;
}

/** Where a turn stands whose messages are stored and which no model has read. */
function unreadPoint(sessionFile: string | null | undefined, user: UserMessage | undefined, checkpoint: TurnCheckpoint | undefined): ContinuationPoint | undefined {
	const file = sessionStamp(sessionFile ?? undefined);
	return file && user && checkpoint?.worktree ? { entryId: user.id, leaf: user.id, file, worktree: checkpoint.worktree } : undefined;
}

/**
 * What the newest run was to tell the agent about its parked batch, while the session does not hold it. A batch the user
 * approved may have run before the crash: it is never run again, and the agent hears that nobody knows.
 */
export function untoldDecision(records: readonly LedgerRecord[], messages: readonly HarnessTranscriptMessage[]): RunDecision | undefined {
	const run = latestRun(records);
	const decided = run?.start.decided;
	// A run that settled told it, wherever a compaction put that since.
	if (!decided || run?.end?.outcome === "settled" || messages.some((m) => m.role === "approval" && Date.parse(m.at) >= Date.parse(decided.at) && decided.calls.some((call) => m.parked.includes(call.toolCallId)))) return undefined;
	return decided.decision === "run" ? { ...decided, decision: "unknown" } : decided;
}

/** Its worker fell silent before the model was asked anything: nothing the next try would do differently. */
const hungEarly = (end: Extract<LedgerRecord, { type: "run-end" }> | undefined): boolean => end?.stopCause === "unresponsive-worker" && end.stats?.modelCalls === 0;

/** The runs before `start` that tried the same message and hung the same way, unbroken. */
function hungBefore(records: readonly LedgerRecord[], start: Extract<LedgerRecord, { type: "run-start" }>): boolean {
	const origin = start.checkpoint?.origin;
	if (!origin) return false;
	const runs = records.filter((record): record is typeof start => record.type === "run-start");
	const previous = runs[runs.findIndex((run) => run.runId === start.runId) - 1];
	return previous?.checkpoint?.origin === origin && hungEarly(records.find((record): record is Extract<LedgerRecord, { type: "run-end" }> => record.type === "run-end" && record.runId === previous.runId));
}

export function recoveryFor(dir: string, records: readonly LedgerRecord[], messages: HarnessTranscriptMessage[], sessionFile?: string | null) {
	const run = latestRun(records);
	if (!run || run.planned) return null;
	const { start, end, marked, last, retries, steers } = run;
	if (end?.stoppedBy || marked("cancelled") || run.completed || end?.outcome === "refused" || end?.extension || end?.parked || end?.question) return null;
	if (end && end.outcome !== "interrupted" && end.outcome !== "error" && !end.stopCause) return null;

	const { checkpoint, runId } = start;
	if (!end && checkpoint && pidAlive(start.pid)) return null;
	const since = Date.parse(checkpoint?.origin ?? start.longRetry?.origin ?? start.at);
	const recent = messages.filter((m) => Date.parse(m.at) >= since);
	const user = recent.find((m): m is UserMessage => m.role === "user");
	const tail = recent[recent.length - 1];
	// A crash between the final answer and run-end must never repeat the request.
	if (tail?.role === "assistant" && !tail.error && !tail.stopped && !tail.blocks.some((b) => b.kind === "tool")) return null;
	const input = checkpoint && readInput(dir, checkpoint);
	const mismatched = checkpoint && (!input || (user && (
		!storedTexts(user).includes(input.pastes.length ? composePrompt(input.text, input.pastes).prompt : input.text) ||
		(user.images?.length ?? 0) !== input.images.length
	)));
	const quit = marked("quit");
	const orphan = !end && !run.stalled;
	// A chat that took the harness down twice is not started a third time. One that dev3's own end cut off is.
	const needsUser = (start.continuation && !orphan) || start.reviewOnly || mismatched || start.question || pendingApproval(records) || (user && untoldDecision(records, recent));
	const answered = marked("partial") || recent.some((m) => m !== user && m.role !== "images-left-out" && m.role !== "approval" && (m.role !== "assistant" || !m.error || m.blocks.length > 0));
	const workerLost = end?.outcome === "interrupted" && (end.stopCause === "worker-stopped" || end.stopCause === "unresponsive-worker");
	// A task's first message, or another agent's: stored exactly as it was given, and the crash came before any answer.
	const unheard = (orphan || workerLost) && !!user && !steers.length && knownTurn(dir, start.inbox ?? [], [], { entryId: user.id }, recent);
	const ambiguous = needsUser || steers.length || (start.inbox?.length && !unheard) || answered;
	const reason = failureReason(end, quit || marked("shutdown"));
	const failure = readProviderFailure(end?.failure);
	// Only a run that ended in order can say so.
	const nothingRan = end?.outcome === "error" && !end.stopCause && !answered && !start.continuation && start.decided?.decision !== "run";
	// A provider that refused before it said anything: the stored message can go again, however it was sent or pi stored it.
	const untouched = nothingRan && failure?.phase === "before-reply" && !!user && !steers.length && !start.reviewOnly && !start.question && !pendingApproval(records);
	const repeatable = !ambiguous && !!(user || (input && !input.storedOnly));
	const action = repeatable || untouched ? "retry" : "review";
	// The session never got the message. A direct one lives only in the saved input; a queued one waits in the queue again.
	// A long run's prompt can be older than `messages`: its replies say it was stored.
	const unsentInput = !recent.some((m) => m.role === "user" || m.role === "assistant") && !start.inbox?.length && !start.continuation && !start.decided?.clicked && !input?.storedOnly ? input || undefined : undefined;
	const returned = !!start.inbox?.length && (end?.promptSent === false || returnedSteers(records, runId).some((id) => start.inbox?.includes(id)));
	const kept = returned || (!!unsentInput && action === "review");
	const hungTwice = action === "retry" && !answered && hungEarly(end) && hungBefore(records, start);
	const view: HarnessRecovery = { runId, action, reason, retries, ...(failure ? { failure } : {}), ...(start.route?.model ? { ranOn: { accountId: start.route.accountId, model: start.route.model } } : {}), ...(nothingRan ? { nothingRan: true as const } : {}), ...(kept ? { kept: true as const } : {}), ...(hungTwice ? { hungTwice: true as const } : {}) };
	const age = Date.now() - since;
	const waitingUntil = last?.state === "waiting" ? last.due : undefined;
	// A quit is nobody's failed try, so any number of them are gone on from.
	const attempt = quit ? 1 : waitingUntil !== undefined ? retries : retries + 1;
	const due = waitingUntil ?? Math.max(last?.due ?? 0, Date.now() + retryDelay(retries));
	// A partial reply is never a manual Retry. Only dev3 itself, at boot or once the worker died, can claim a verified model boundary.
	const { boundary, pulse } = run;
	const idle = Date.now() - Math.max(since, pulse ? Date.parse(pulse) : since, boundary ? Date.parse(boundary.at) : since);
	// What the dead worker never took waits in the queue again.
	const taken = [...(start.before?.steers ?? []), ...steers.filter((id) => !end?.steersUndelivered?.includes(id))];
	// A message came before the model's first word: the session holds them all and no reply, so it starts from there.
	const unread = !boundary && !marked("partial") && !start.continuation && recent.every((m) => m.role === "user") && !!taken.length ? unreadPoint(sessionFile, user, checkpoint) : undefined;
	const from = boundary?.point ?? unread;
	// A steer the model had not answered yet has no point of its own.
	const point = from?.steers?.some((id, index) => id !== taken[index]) ? undefined : from && { ...from, ...(taken.length ? { steers: taken } : {}) };
	const continuation = sessionFile && (orphan || workerLost) && !needsUser && (marked("partial") || start.continuation || unread) && !run.stalled &&
		point && sameSession(sessionFile, point.file) && (!user || user.id === point.entryId) &&
		knownTurn(dir, start.before?.inbox ?? start.inbox ?? [], taken, point, recent) ? point : undefined;
	const automatic = (!!continuation || repeatable) && idle >= 0 && (idle <= RECOVERY_WINDOW_MS || (!!start.goesOn && (orphan || workerLost))) && !!input && !hungTwice && !(run.stalled && last?.state === "blocked") && !marked("shutdown") && (orphan || workerLost || reason === "provider") &&
		Number.isSafeInteger(due) && due - Date.now() <= MAX_HELD_WAIT_MS && age >= 0 && Number.isInteger(attempt) && attempt >= 1 && attempt <= MAX_RETRIES;
	const plan: RetryPlan = {
		runId, automatic, untouched, entryId: continuation?.entryId ?? user?.id, checkpoint, attempt, continuation,
		due,
	};
	return { view, plan, input, unsentInput };
}
