/**
 * One-shot subagents for the own harness (H9): the parent's `subagent` tool runs a child pi session with a clean
 * context inside the parent's turn, in the same account worker, and returns only the child's final answer and usage.
 * Children are depth 1 (no `subagent` tool, no `ask_user`), at most {@link MAX_LIVE_SUBAGENTS} live per turn, and
 * stopped by the parent's stop. The pi module is never imported here: only types, which the bundler erases.
 */
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { callSummary, SUBAGENT_EXTENSION } from "./approvals";

export { SUBAGENT_EXTENSION };
import { type HarnessConfirmAnswer, type HarnessConfirmSubagent, type HarnessEvent, type HarnessSubagentEvent, type HarnessSubagentRole, type HarnessTurnUsage, type HarnessTurnOutcome, type HarnessTurnRequest, type HarnessTurnResult, SUBAGENT_CONFIRM_WAIT, SUBAGENT_DIR, SUBAGENT_EVENT_TASK_CHARS, SUBAGENT_TOOL } from "./protocol";
import type { ExtensionFactory, HarnessTurnHandle } from "./turn";
import { NO_CONTEXT_CHOICES } from "../../shared/harness-context-choices";
import { HARNESS_THINKING_LEVELS, type HarnessToolAbortOutcome } from "../../shared/harness-conversation";
import { isUserAbort, type ToolCallAborts } from "./tool-abort";

/** Children's session files, inside the task's conversation folder: older builds read that folder non-recursively. */
export const SUBAGENT_ROLES: readonly HarnessSubagentRole[] = ["worker", "scout"];
/** The scout's whole tool list: it reads, so it never waits for an approval. */
export const SCOUT_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];
export const MAX_LIVE_SUBAGENTS = 4;
/** What the parent's model gets of a child's answer, at most; the tail is kept, where an answer concludes. */
export const SUBAGENT_RESULT_LIMIT = 50_000;
export const MAX_TASK_CHARS = 100_000;
/** The child's events the host sees, on the parent's run: its tool calls and its waits for the user, never its text. */
const FORWARDED_CHILD_EVENTS = new Set(["tool_execution_start", "tool_execution_update", "tool_execution_end", SUBAGENT_CONFIRM_WAIT]);
const MAX_LABEL_CHARS = 80;
const PROGRESS_LINES = 20;

export interface SubagentLimits {
	/** A child's wall deadline unless the call asks for another. */
	wallMs: number;
	/** The longest wall deadline a call may ask for. */
	maxWallMs: number;
	/** How long a child may stay silent while none of its tools runs. */
	idleMs: number;
	/** How long a stopped child gets to stop before it counts as interrupted. */
	abortGraceMs: number;
}

export const DEFAULT_SUBAGENT_LIMITS: SubagentLimits = {
	wallMs: 20 * 60_000,
	maxWallMs: 60 * 60_000,
	idleMs: 10 * 60_000,
	abortGraceMs: 10_000,
};

/** What the child is told instead of dev3's task protocol: it helps, the parent owns the task. */
export const SUBAGENT_PREAMBLE = [
	"You are a one-shot subagent: another agent delegated one self-contained piece of its task to you.",
	"Do only that piece, in the working directory you were given. You cannot ask the user anything: if you need a decision, stop and say so in your answer.",
	"Never change the dev3 task itself: do not run `dev3 task`, `dev3 overview`, `dev3 label`, `dev3 note`, `dev3 message` or `dev3 pr`, and do not commit or push unless the task says so.",
	"Your last message is all the delegating agent receives: make it a complete, concise answer with the facts, paths and results it needs.",
].join("\n");

export interface SubagentParams {
	task: string;
	/** Set by the tool when it cut the task to {@link MAX_TASK_CHARS}. */
	taskTruncated?: boolean;
	label?: string;
	role?: HarnessSubagentRole;
	model?: string;
	/** The child's effort, checked against its model's levels; omitted: the task's, else the account's default for the child's model. */
	thinkingLevel?: string;
	timeoutMinutes?: number;
}

/** A call of a batch that waited for the user's approval and did not run. */
export interface SubagentNotRun {
	name: string;
	summary: string;
	/** It asked for the approval; the others only waited with it. */
	gated: boolean;
}

/** The tool result's details: what the parent transcript records of a child, and what the meter adds. */
export interface SubagentDetails {
	/**
	 * The child's run id, `<parent run>:sub:<spawn>` (`SubagentPool.nextSpawn`): unique in the task and stored, so stable across reloads (the
	 * inspector's tab id). Never the tool call id, which providers may repeat or leave empty (review 2676 W1).
	 */
	subagentId: string;
	/** The parent's `subagent` call this child answers. */
	toolCallId: string;
	label: string;
	role: HarnessSubagentRole;
	model?: string;
	/** The model's display name ("Haiku 5.5") as the account knows it; absent for a model it does not. */
	modelLabel?: string;
	/** The child's session file, relative to the task's conversation folder. */
	sessionFile?: string;
	outcome: HarnessTurnOutcome;
	/** Why it stopped early, when it did. */
	/** `user-aborted`: the user's Abort of this one call; `cancelled`: the parent turn's Stop. */
	stopCause?: "wall-deadline" | "idle-deadline" | "cancelled" | "user-aborted";
	error?: string;
	usage: HarnessTurnUsage;
	/** From the moment the child got its slot. */
	durationMs: number;
	/** How long it waited for a slot first. */
	queuedMs: number;
	notRun: SubagentNotRun[];
	/** Tool calls the child started; absent on results stored before it was counted. */
	toolCalls?: number;
	/** The answer was longer than {@link SUBAGENT_RESULT_LIMIT} and its head was cut. */
	truncated?: true;
	/** The task was longer than the child takes, and its tail was cut. */
	taskTruncated?: true;
}

export const NO_USAGE: HarnessTurnUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, priced: false, billing: "api" };

/** Starts a child turn: `startHarnessTurn` with the parent's pi and agent dir, passed in so this file never imports it. */
export type StartChildTurn = (request: HarnessTurnRequest, onEvent: (event: HarnessEvent) => void, source: HarnessConfirmSubagent) => HarnessTurnHandle;

/**
 * pi's session id for one spawn: unique per parent run and spawn, never derived from the tool call id alone, which
 * some providers send empty or repeat (review 2665 W1). The child's file is found through `details.sessionFile`.
 */
export function subagentSessionId(parentSessionId: string, parentRunId: string, spawn: string): string {
	return `${parentSessionId}-sub-${createHash("sha256").update(`${parentRunId}:${spawn}`).digest("hex").slice(0, 16)}`;
}

/** `provider/id`, or a bare id on the parent's provider. */
export function resolveSubagentModel(model: string | undefined, parent: { provider: string; id: string } | undefined): { provider: string; id: string } | undefined {
	const wanted = model?.trim();
	if (!wanted) return parent;
	const slash = wanted.indexOf("/");
	if (slash > 0 && slash < wanted.length - 1) return { provider: wanted.slice(0, slash), id: wanted.slice(slash + 1) };
	return parent ? { provider: parent.provider, id: wanted } : undefined;
}

export function subagentWallMs(timeoutMinutes: number | undefined, limits: SubagentLimits): number {
	if (timeoutMinutes === undefined || !Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) return limits.wallMs;
	return Math.min(timeoutMinutes * 60_000, limits.maxWallMs);
}

/**
 * Why the call's effort cannot run on the child's model, or null when it can. A model the account does not know is left
 * to the child's turn, which refuses it with its own error.
 */
export function subagentThinkingLevelError(
	level: string | undefined,
	model: { provider: string; id: string } | undefined,
	levelsOf: ((model: { provider: string; id: string }) => readonly string[] | undefined) | undefined,
): string | null {
	if (level === undefined) return null;
	// pi's schema check already refuses a word outside the enum; a caller that skips it (codemode) still lands here.
	if (!(HARNESS_THINKING_LEVELS as readonly string[]).includes(level)) return `thinkingLevel must be one of ${HARNESS_THINKING_LEVELS.join(", ")}`;
	const levels = model && levelsOf?.(model);
	if (!model || !levels || levels.includes(level)) return null;
	return `thinkingLevel "${level}" is not available on ${model.provider}/${model.id}; supported levels: ${levels.join(", ")}`;
}

/** The child's turn: the parent's account, worktree, trust and approvals, with a clean context and its own session. */
export function subagentRequest(
	parent: HarnessTurnRequest,
	spawn: string,
	params: SubagentParams,
	model: { provider: string; id: string } | undefined,
	parentSessionFile: string | undefined,
): HarnessTurnRequest {
	const sessionDir = join(parent.sessionDir, SUBAGENT_DIR);
	return {
		runId: `${parent.runId}:sub:${spawn}`,
		taskId: parent.taskId,
		cwd: parent.cwd,
		sessionDir,
		sessionId: subagentSessionId(parent.sessionId, parent.runId, spawn),
		prompt: params.task,
		...(model ? { model } : {}),
		// The call's effort (already checked), else the task's, which pi clamps to the child's model.
		...(params.thinkingLevel ? { thinkingLevel: params.thinkingLevel } : parent.thinkingLevel ? { thinkingLevel: parent.thinkingLevel } : {}),
		foreignCode: parent.foreignCode,
		...(parent.projectTrusted !== undefined ? { projectTrusted: parent.projectTrusted } : {}),
		taskEnv: { ...parent.taskEnv, DEV3_SUBAGENT: "1" },
		...(parent.taskEnvUnset ? { taskEnvUnset: parent.taskEnvUnset } : {}),
		...(parent.extensionPaths ? { extensionPaths: parent.extensionPaths } : {}),
		...(parent.trustedExtensions ? { trustedExtensions: parent.trustedExtensions } : {}),
		// A skill the user hid from this chat's agent is hidden from the agents it starts.
		...(parent.contextChoices?.hiddenSkills.length ? { contextChoices: { ...NO_CONTEXT_CHOICES, hiddenSkills: parent.contextChoices.hiddenSkills } } : {}),
		appendSystemPrompt: [{ part: "subagent-preamble", text: SUBAGENT_PREAMBLE }],
		...(parent.defaultTools ? { defaultTools: parent.defaultTools } : {}),
		// The hard limit holds for a child's session too; it gets no soft-limit words, having no context tools.
		...(parent.contextLimits ? { contextLimits: parent.contextLimits } : {}),
		...(parent.contextBudget ? { contextBudget: parent.contextBudget } : {}),
		// A child asks live through the parent's card; unanswered, its batch parks, which for a one-shot child means not run.
		...(parent.approvals ? { approvals: parent.approvals, ...(parent.liveConfirmMs ? { liveConfirmMs: parent.liveConfirmMs } : {}) } : {}),
		subagent: {
			role: params.role ?? "worker",
			...(parentSessionFile ? { parentSession: relative(sessionDir, parentSessionFile) } : {}),
		},
	};
}

/** At most `size` children run at once; the rest wait in call order. A stop releases the waiters as cancelled. */
export class SubagentPool {
	private running = 0;
	private readonly waiting: { start: () => void; cancel: () => void }[] = [];
	private readonly live = new Set<HarnessTurnHandle>();
	/** Live children by run id, which is their `subagentId`: a call inside one is aborted through it. */
	private readonly byRun = new Map<string, HarnessTurnHandle>();
	private stopped = false;
	private spawned = 0;
	/** A child did not stop within its grace, or still held its session when the turn closed (review 2665 W3). */
	hung = false;

	/** `resumedAt`: the session entry a planned restart resumed from. The run id stays, while this count starts over. */
	constructor(private readonly size: number = MAX_LIVE_SUBAGENTS, private readonly resumedAt?: string) {}

	/** Names each spawn of the run, in call order: `3`, or `<entry>.3` after a planned restart, whose first pool already used `3`. */
	nextSpawn(): string {
		this.spawned += 1;
		return this.resumedAt ? `${this.resumedAt}.${this.spawned}` : String(this.spawned);
	}

	/** Resolves true once a slot is free, false when the turn stopped first. */
	acquire(signal?: AbortSignal): Promise<boolean> {
		if (this.stopped || signal?.aborted) return Promise.resolve(false);
		if (this.running < this.size) {
			this.running += 1;
			return Promise.resolve(true);
		}
		return new Promise((resolve) => {
			const entry = {
				start: () => {
					signal?.removeEventListener("abort", entry.cancel);
					this.running += 1;
					resolve(true);
				},
				cancel: () => {
					const index = this.waiting.indexOf(entry);
					if (index >= 0) this.waiting.splice(index, 1);
					signal?.removeEventListener("abort", entry.cancel);
					resolve(false);
				},
			};
			signal?.addEventListener("abort", entry.cancel, { once: true });
			this.waiting.push(entry);
		});
	}

	release(): void {
		this.running -= 1;
		const next = this.waiting.shift();
		if (next && !this.stopped) next.start();
	}

	track(handle: HarnessTurnHandle, runId?: string): () => void {
		this.live.add(handle);
		if (runId) this.byRun.set(runId, handle);
		return () => {
			this.live.delete(handle);
			if (runId && this.byRun.get(runId) === handle) this.byRun.delete(runId);
		};
	}

	/** The user's Abort of one call inside the live child `subagentId`. */
	abortToolCall(subagentId: string, toolCallId: string): HarnessToolAbortOutcome {
		return this.byRun.get(subagentId)?.abortToolCall(toolCallId) ?? "not-running";
	}

	get liveCount(): number {
		return this.live.size;
	}

	/** Hands the user's answer to the live child waiting on that confirm; false when none is. */
	answerConfirm(answer: HarnessConfirmAnswer): boolean {
		for (const handle of this.live) if (handle.answerConfirm(answer)) return true;
		return false;
	}

	/** The parent stops: every live child is stopped and every waiting call gives up. */
	async stopAll(graceMs: number): Promise<void> {
		this.stopped = true;
		for (const waiter of this.waiting.splice(0)) waiter.cancel();
		await Promise.all([...this.live].map((handle) => handle.abort(graceMs)));
	}

	/**
	 * Stops every child, then waits until each has closed its session: up to `graceMs` for the stop and as long again
	 * for the close. A child still open then is left behind, and the pool counts as hung.
	 */
	async drain(graceMs: number): Promise<void> {
		const live = [...this.live];
		await this.stopAll(graceMs);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const closed = await Promise.race([
			Promise.all(live.map((handle) => handle.done)).then(() => true),
			new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), graceMs))),
		]);
		clearTimeout(timer);
		if (!closed) this.hung = true;
	}
}

function clipTail(text: string, limit: number): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	return { text: `[… the first ${text.length - limit} characters of the answer were cut]\n${text.slice(text.length - limit)}`, truncated: true };
}

/** Dollars only for what the account pays per token: a subscription's list price is not the user's bill. */
function formatCost(usage: HarnessTurnUsage): string {
	// Nothing spent: a child that never reached its model has no price to show (review 2665 D5).
	if (usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0) return "";
	if (usage.billing === "subscription") return ", on a subscription";
	if (!usage.priced) return ", unpriced";
	return `, $${usage.cost.toFixed(4)}`;
}

/** The tool result the parent's model sees, with the details its transcript keeps. */
export function subagentToolResult(details: SubagentDetails, answer: string): { content: { type: "text"; text: string }[]; details: SubagentDetails; isError: boolean } {
	const clipped = clipTail(answer, SUBAGENT_RESULT_LIMIT);
	const finalDetails: SubagentDetails = { ...details, ...(clipped.truncated ? { truncated: true as const } : {}) };
	const failed = details.outcome !== "settled";
	const why = details.stopCause === "wall-deadline" ? "it ran past its time limit" : details.stopCause === "idle-deadline" ? "it went silent" : details.stopCause === "cancelled" ? "the turn was stopped" : details.stopCause === "user-aborted" ? "the user aborted it" : details.error;
	const lines: string[] = [];
	if (clipped.text) lines.push(clipped.text);
	if (failed) lines.push(`The subagent did not finish (${details.outcome}${why ? `: ${why}` : ""}).`);
	const asked = details.notRun.filter((call) => call.gated);
	const withThem = details.notRun.filter((call) => !call.gated);
	if (asked.length > 0) {
		const siblings = withThem.length > 0 ? `, and these waited with them: ${withThem.map((call) => call.summary).join("; ")}` : "";
		lines.push(`These calls waited for the user's approval and did not run: ${asked.map((call) => call.summary).join("; ")}${siblings}. Do them yourself, or delegate again once the user agrees.`);
	}
	if (details.taskTruncated) lines.push(`The task was longer than ${MAX_TASK_CHARS} characters: the subagent got only its beginning.`);
	const { usage } = details;
	const queued = details.queuedMs >= 1000 ? ` (after ${Math.round(details.queuedMs / 1000)} s waiting for a slot)` : "";
	lines.push(`[subagent "${details.label}" · ${details.outcome} · ${Math.round(details.durationMs / 1000)} s${queued} · ${usage.input} in / ${usage.output} out tokens${formatCost(usage)}]`);
	return { content: [{ type: "text", text: lines.join("\n\n") }], details: finalDetails, isError: failed };
}

function labelOf(params: SubagentParams): string {
	const label = params.label?.trim() || params.task.trim().split("\n")[0];
	return label.length > MAX_LABEL_CHARS ? `${label.slice(0, MAX_LABEL_CHARS - 1)}…` : label;
}

/** One line of the parent tool's progress per child tool call, as the existing tool card shows a tail. */
function progressLine(event: HarnessEvent): string | null {
	if (event.type !== "tool_execution_start") return null;
	return `→ ${callSummary(String(event.toolName ?? "tool"), event.args)}`;
}

export interface SubagentToolHost {
	parent: HarnessTurnRequest;
	pool: SubagentPool;
	startChild: StartChildTurn;
	/** The parent's session file once it exists: the child's header points back at it. */
	parentSessionFile: () => string | undefined;
	limits?: Partial<SubagentLimits>;
	/** The parent turn's own event stream: the host learns of each child through it. */
	emit?: (event: HarnessSubagentEvent) => void;
	/** A model's effort levels (pi's `getSupportedThinkingLevels`); undefined for a model the account does not know. */
	thinkingLevels?: (model: { provider: string; id: string }) => readonly string[] | undefined;
	/** A model's display name; undefined for a model the account does not know. */
	modelLabel?: (model: { provider: string; id: string }) => string | undefined;
	/** The parent turn's abortable calls: the `subagent` tool registers through it, so the user can abort one child. */
	aborts?: ToolCallAborts;
}

/** Runs one child to its end under the wall and idle deadlines and the parent's stop. */
export async function runSubagent(
	host: SubagentToolHost,
	toolCallId: string,
	params: SubagentParams,
	parentModel: { provider: string; id: string } | undefined,
	signal: AbortSignal | undefined,
	onProgress?: (text: string, details: Partial<SubagentDetails>) => void,
): Promise<{ details: SubagentDetails; answer: string }> {
	const limits = { ...DEFAULT_SUBAGENT_LIMITS, ...host.limits };
	const role = params.role ?? "worker";
	const label = labelOf(params);
	const model = resolveSubagentModel(params.model, parentModel);
	const modelName = model ? `${model.provider}/${model.id}` : undefined;
	const modelLabel = model ? host.modelLabel?.(model)?.trim() || undefined : undefined;
	const spawn = host.pool.nextSpawn();
	const base = {
		subagentId: `${host.parent.runId}:sub:${spawn}`,
		toolCallId,
		label,
		role,
		...(modelName ? { model: modelName } : {}),
		...(modelLabel ? { modelLabel } : {}),
		...(params.taskTruncated ? { taskTruncated: true as const } : {}),
	};
	const queuedAt = performance.now();
	if (!(await host.pool.acquire(signal))) {
		return { details: { ...base, outcome: "aborted", stopCause: isUserAbort(signal) ? "user-aborted" : "cancelled", usage: NO_USAGE, durationMs: 0, queuedMs: Math.round(performance.now() - queuedAt), notRun: [] }, answer: "" };
	}
	const startedAt = performance.now();
	let toolsRunning = 0;
	let toolCalls = 0;
	let waitingForUser = false;
	let stopCause: SubagentDetails["stopCause"];
	let idleTimer: ReturnType<typeof setTimeout> | null = null;
	const progress: string[] = [];
	let handle: HarnessTurnHandle | null = null;
	const stop = (cause: NonNullable<SubagentDetails["stopCause"]>) => {
		stopCause ??= cause;
		void handle?.abort(limits.abortGraceMs);
	};
	const armIdle = () => {
		if (idleTimer) clearTimeout(idleTimer);
		idleTimer = toolsRunning > 0 || waitingForUser ? null : setTimeout(() => stop("idle-deadline"), limits.idleMs);
	};
	const onEvent = (event: HarnessEvent) => {
		if (event.type === SUBAGENT_CONFIRM_WAIT) waitingForUser = event.waiting === true;
		if (FORWARDED_CHILD_EVENTS.has(event.type)) host.emit?.({ type: "subagent_event", subagentId: base.subagentId, event });
		if (event.type === "tool_execution_start") {
			toolsRunning += 1;
			toolCalls += 1;
		}
		else if (event.type === "tool_execution_end") toolsRunning = Math.max(0, toolsRunning - 1);
		armIdle();
		const line = progressLine(event);
		if (line && onProgress) {
			progress.push(line);
			if (progress.length > PROGRESS_LINES) progress.shift();
			onProgress(progress.join("\n"), { ...base });
		}
	};
	const onAbort = () => stop(isUserAbort(signal) ? "user-aborted" : "cancelled");
	let result: HarnessTurnResult;
	let untrack: () => void = () => {};
	const wallTimer = setTimeout(() => stop("wall-deadline"), subagentWallMs(params.timeoutMinutes, limits));
	let started = false;
	try {
		const request = subagentRequest(host.parent, spawn, { ...params, role }, model, host.parentSessionFile());
		host.emit?.({
			type: "subagent_start",
			subagentId: base.subagentId,
			toolCallId,
			label,
			role,
			...(modelName ? { model: modelName } : {}),
			...(modelLabel ? { modelLabel } : {}),
			task: params.task.length > SUBAGENT_EVENT_TASK_CHARS ? `${params.task.slice(0, SUBAGENT_EVENT_TASK_CHARS - 1)}…` : params.task,
			startedAt: new Date().toISOString(),
			sessionId: request.sessionId,
		});
		started = true;
		handle = host.startChild(request, onEvent, { subagentId: base.subagentId, label });
		untrack = host.pool.track(handle, request.runId);
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
		armIdle();
		result = await handle.done;
	} catch (error) {
		// Every start the host saw gets its end, even one whose child failed to run at all (review 2676 N1).
		if (started) host.emit?.({ type: "subagent_end", subagentId: base.subagentId, outcome: "error", usage: NO_USAGE, durationMs: Math.round(performance.now() - startedAt) });
		throw error;
	} finally {
		clearTimeout(wallTimer);
		if (idleTimer) clearTimeout(idleTimer);
		signal?.removeEventListener("abort", onAbort);
		untrack();
		host.pool.release();
	}
	if (result.outcome === "interrupted") host.pool.hung = true;
	const details: SubagentDetails = {
		...base,
		...(result.sessionFile ? { sessionFile: relative(host.parent.sessionDir, result.sessionFile) } : {}),
		outcome: result.outcome,
		...(stopCause ? { stopCause } : {}),
		...(result.error ? { error: result.error } : {}),
		usage: result.usage ?? NO_USAGE,
		durationMs: Math.round(performance.now() - startedAt),
		queuedMs: Math.round(startedAt - queuedAt),
		notRun: (result.parked ?? []).map((call) => ({ name: call.name, summary: call.summary, gated: call.gated })),
		toolCalls,
	};
	host.emit?.({ type: "subagent_end", subagentId: base.subagentId, outcome: details.outcome, usage: details.usage, durationMs: details.durationMs });
	return { details, answer: result.lastText };
}

/** The parent's `subagent` tool. Never gated itself: each child's own changing calls are (`UNGATED_TOOLS`). */
export function subagentExtension(host: SubagentToolHost): ExtensionFactory {
	return (pi) => {
		const tool = {
			name: SUBAGENT_TOOL,
			label: "Subagent",
			exposure: "model-only",
			executionMode: "parallel",
			description:
				`Delegate one self-contained piece of work to a fresh agent with a clean context; you get back only its final answer and its usage. Several calls in one message run in parallel (${MAX_LIVE_SUBAGENTS} at a time). The subagent works in the same directory with the same tools, cannot ask the user, and cannot start subagents. Role "scout" can only read (read, grep, find, ls).`,
			promptSnippet: "Delegate a self-contained task to a subagent with a clean context",
			promptGuidelines: [
				"Use subagent for work that is self-contained and would flood your context (a wide search, a review, an independent change); give it everything it needs in the task, since it sees none of this conversation.",
				"Parallel subagents share the working directory: give them disjoint files, or use role scout for read-only work.",
			],
			parameters: {
				type: "object",
				properties: {
					task: { type: "string", minLength: 1, description: "The complete task, with every fact the subagent needs: it sees nothing else" },
					label: { type: "string", description: "A few words naming the task, shown to the user" },
					role: { type: "string", enum: [...SUBAGENT_ROLES], description: "worker (default): all tools; scout: read-only" },
					model: { type: "string", description: "provider/model id, or a model id on your provider; omit to use your own model" },
					thinkingLevel: { type: "string", enum: [...HARNESS_THINKING_LEVELS], description: "Reasoning effort for the subagent, one its model supports; omit to use the task's effort, else that model's default (not your own effort)" },
					timeoutMinutes: { type: "number", minimum: 1, maximum: DEFAULT_SUBAGENT_LIMITS.maxWallMs / 60_000, description: "Time limit; default 20" },
				},
				required: ["task"],
				additionalProperties: false,
			} as never,
			async execute(toolCallId: string, params: SubagentParams, signal: AbortSignal | undefined, onUpdate: ((update: { content: { type: "text"; text: string }[]; details: unknown }) => void) | undefined, ctx: { model?: { provider: string; id: string } }) {
				const task = params.task?.trim();
				if (!task) throw new Error("subagent needs a task: it was empty");
				const parentModel = ctx?.model ? { provider: ctx.model.provider, id: ctx.model.id } : host.parent.model;
				const levelError = subagentThinkingLevelError(params.thinkingLevel, resolveSubagentModel(params.model, parentModel), host.thinkingLevels);
				if (levelError) throw new Error(levelError);
				const taskTruncated = task.length > MAX_TASK_CHARS;
				const childTask = taskTruncated ? `${task.slice(0, MAX_TASK_CHARS)}\n\n[The task was cut here: it was longer than ${MAX_TASK_CHARS} characters.]` : task;
				const { details, answer } = await runSubagent(host, toolCallId, { ...params, task: childTask, taskTruncated }, parentModel, signal, (text, partial) =>
					onUpdate?.({ content: [{ type: "text", text }], details: partial }),
				);
				return subagentToolResult(details, answer);
			},
		};
		pi.registerTool((host.aborts ? host.aborts.wrap(tool as never) : tool) as never);
	};
}

