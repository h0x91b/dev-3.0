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
import type { HarnessEvent, HarnessSubagentRole, HarnessTurnUsage, HarnessTurnOutcome, HarnessTurnRequest, HarnessTurnResult } from "./protocol";
import type { ExtensionFactory, HarnessTurnHandle } from "./turn";

export const SUBAGENT_TOOL = "subagent";
/** Children's session files, inside the task's conversation folder: older builds read that folder non-recursively. */
export const SUBAGENT_DIR = "subagents";
export const SUBAGENT_ROLES: readonly HarnessSubagentRole[] = ["worker", "scout"];
/** The scout's whole tool list: it reads, so it never waits for an approval. */
export const SCOUT_TOOLS: readonly string[] = ["read", "grep", "find", "ls"];
export const MAX_LIVE_SUBAGENTS = 4;
/** What the parent's model gets of a child's answer, at most; the tail is kept, where an answer concludes. */
export const SUBAGENT_RESULT_LIMIT = 50_000;
const MAX_TASK_CHARS = 100_000;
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
	label?: string;
	role?: HarnessSubagentRole;
	model?: string;
	timeoutMinutes?: number;
}

/** A call that did not run because it waited for the user's approval. */
export interface SubagentNotRun {
	name: string;
	summary: string;
}

/** The tool result's details: what the parent transcript records of a child, and what the meter adds. */
export interface SubagentDetails {
	/** The parent's tool call id: stable across reloads, the inspector's tab id. */
	subagentId: string;
	label: string;
	role: HarnessSubagentRole;
	model?: string;
	/** The child's session file, relative to the task's conversation folder. */
	sessionFile?: string;
	outcome: HarnessTurnOutcome;
	/** Why it stopped early, when it did. */
	stopCause?: "wall-deadline" | "idle-deadline" | "cancelled";
	error?: string;
	usage: HarnessTurnUsage;
	durationMs: number;
	notRun: SubagentNotRun[];
	/** The answer was longer than {@link SUBAGENT_RESULT_LIMIT} and its head was cut. */
	truncated?: true;
}

export const NO_USAGE: HarnessTurnUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

/** Starts a child turn: `startHarnessTurn` with the parent's pi and agent dir, passed in so this file never imports it. */
export type StartChildTurn = (request: HarnessTurnRequest, onEvent: (event: HarnessEvent) => void) => HarnessTurnHandle;

/** pi's session id for the child of one tool call: derived, so the child's file is found from the call alone. */
export function subagentSessionId(parentSessionId: string, toolCallId: string): string {
	return `${parentSessionId}-sub-${createHash("sha256").update(toolCallId).digest("hex").slice(0, 16)}`;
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

/** The child's turn: the parent's account, worktree, trust and approvals, with a clean context and its own session. */
export function subagentRequest(
	parent: HarnessTurnRequest,
	toolCallId: string,
	params: SubagentParams,
	model: { provider: string; id: string } | undefined,
	parentSessionFile: string | undefined,
): HarnessTurnRequest {
	const sessionDir = join(parent.sessionDir, SUBAGENT_DIR);
	return {
		runId: `${parent.runId}:sub:${toolCallId}`,
		taskId: parent.taskId,
		cwd: parent.cwd,
		sessionDir,
		sessionId: subagentSessionId(parent.sessionId, toolCallId),
		prompt: params.task,
		...(model ? { model } : {}),
		foreignCode: parent.foreignCode,
		...(parent.projectTrusted !== undefined ? { projectTrusted: parent.projectTrusted } : {}),
		taskEnv: { ...parent.taskEnv, DEV3_SUBAGENT: "1" },
		...(parent.extensionPaths ? { extensionPaths: parent.extensionPaths } : {}),
		...(parent.trustedExtensions ? { trustedExtensions: parent.trustedExtensions } : {}),
		appendSystemPrompt: [SUBAGENT_PREAMBLE],
		...(parent.defaultTools ? { defaultTools: parent.defaultTools } : {}),
		// A child never waits live for the user yet: its gated batch parks, which for a one-shot child means not run.
		...(parent.approvals ? { approvals: true } : {}),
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
	private stopped = false;

	constructor(private readonly size: number = MAX_LIVE_SUBAGENTS) {}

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

	track(handle: HarnessTurnHandle): () => void {
		this.live.add(handle);
		return () => this.live.delete(handle);
	}

	get liveCount(): number {
		return this.live.size;
	}

	/** The parent stops: every live child is stopped and every waiting call gives up. */
	async stopAll(graceMs: number): Promise<void> {
		this.stopped = true;
		for (const waiter of this.waiting.splice(0)) waiter.cancel();
		await Promise.all([...this.live].map((handle) => handle.abort(graceMs)));
	}

	/** Stops every child, then waits until each has closed its session, at most `graceMs` past the stop. */
	async drain(graceMs: number): Promise<void> {
		const live = [...this.live];
		await this.stopAll(graceMs);
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([Promise.all(live.map((handle) => handle.done)), new Promise((resolve) => (timer = setTimeout(resolve, graceMs)))]);
		clearTimeout(timer);
	}
}

function clipTail(text: string, limit: number): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	return { text: `[… the first ${text.length - limit} characters of the answer were cut]\n${text.slice(text.length - limit)}`, truncated: true };
}

function formatCost(cost: number): string {
	return cost > 0 ? `, $${cost.toFixed(4)}` : "";
}

/** The tool result the parent's model sees, with the details its transcript keeps. */
export function subagentToolResult(details: SubagentDetails, answer: string): { content: { type: "text"; text: string }[]; details: SubagentDetails; isError: boolean } {
	const clipped = clipTail(answer, SUBAGENT_RESULT_LIMIT);
	const finalDetails: SubagentDetails = { ...details, ...(clipped.truncated ? { truncated: true as const } : {}) };
	const failed = details.outcome !== "settled";
	const why = details.stopCause === "wall-deadline" ? "it ran past its time limit" : details.stopCause === "idle-deadline" ? "it went silent" : details.stopCause === "cancelled" ? "the turn was stopped" : details.error;
	const lines: string[] = [];
	if (clipped.text) lines.push(clipped.text);
	if (failed) lines.push(`The subagent did not finish (${details.outcome}${why ? `: ${why}` : ""}).`);
	if (details.notRun.length > 0) {
		lines.push(`These calls waited for the user's approval and did not run: ${details.notRun.map((call) => call.summary).join("; ")}. Do them yourself, or delegate again once the user agrees.`);
	}
	const { usage } = details;
	lines.push(`[subagent "${details.label}" · ${details.outcome} · ${Math.round(details.durationMs / 1000)} s · ${usage.input} in / ${usage.output} out tokens${formatCost(usage.cost)}]`);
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
	const base = { subagentId: toolCallId, label, role, ...(modelName ? { model: modelName } : {}) };
	const startedAt = performance.now();
	if (!(await host.pool.acquire(signal))) {
		return { details: { ...base, outcome: "aborted", stopCause: "cancelled", usage: NO_USAGE, durationMs: 0, notRun: [] }, answer: "" };
	}
	const request = subagentRequest(host.parent, toolCallId, { ...params, role }, model, host.parentSessionFile());
	let toolsRunning = 0;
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
		idleTimer = toolsRunning > 0 ? null : setTimeout(() => stop("idle-deadline"), limits.idleMs);
	};
	const onEvent = (event: HarnessEvent) => {
		if (event.type === "tool_execution_start") toolsRunning += 1;
		else if (event.type === "tool_execution_end") toolsRunning = Math.max(0, toolsRunning - 1);
		armIdle();
		const line = progressLine(event);
		if (line && onProgress) {
			progress.push(line);
			if (progress.length > PROGRESS_LINES) progress.shift();
			onProgress(progress.join("\n"), { ...base });
		}
	};
	const onAbort = () => stop("cancelled");
	let result: HarnessTurnResult;
	let untrack: () => void = () => {};
	const wallTimer = setTimeout(() => stop("wall-deadline"), subagentWallMs(params.timeoutMinutes, limits));
	try {
		handle = host.startChild(request, onEvent);
		untrack = host.pool.track(handle);
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
		armIdle();
		result = await handle.done;
	} finally {
		clearTimeout(wallTimer);
		if (idleTimer) clearTimeout(idleTimer);
		signal?.removeEventListener("abort", onAbort);
		untrack();
		host.pool.release();
	}
	const details: SubagentDetails = {
		...base,
		...(result.sessionFile ? { sessionFile: relative(host.parent.sessionDir, result.sessionFile) } : {}),
		outcome: result.outcome,
		...(stopCause ? { stopCause } : {}),
		...(result.error ? { error: result.error } : {}),
		usage: result.usage ?? NO_USAGE,
		durationMs: Math.round(performance.now() - startedAt),
		notRun: (result.parked ?? []).filter((call) => call.gated).map((call) => ({ name: call.name, summary: call.summary })),
	};
	return { details, answer: result.lastText };
}

/** The parent's `subagent` tool. Never gated itself: each child's own changing calls are (`UNGATED_TOOLS`). */
export function subagentExtension(host: SubagentToolHost): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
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
					timeoutMinutes: { type: "number", minimum: 1, maximum: DEFAULT_SUBAGENT_LIMITS.maxWallMs / 60_000, description: "Time limit; default 20" },
				},
				required: ["task"],
				additionalProperties: false,
			} as never,
			async execute(toolCallId: string, params: SubagentParams, signal: AbortSignal | undefined, onUpdate: ((update: { content: { type: "text"; text: string }[]; details: unknown }) => void) | undefined, ctx: { model?: { provider: string; id: string } }) {
				const task = params.task?.trim();
				if (!task) throw new Error("subagent needs a task: it was empty");
				const parentModel = ctx?.model ? { provider: ctx.model.provider, id: ctx.model.id } : host.parent.model;
				const { details, answer } = await runSubagent(host, toolCallId, { ...params, task: task.slice(0, MAX_TASK_CHARS) }, parentModel, signal, (text, partial) =>
					onUpdate?.({ content: [{ type: "text", text }], details: partial }),
				);
				return subagentToolResult(details, answer);
			},
		} as never);
	};
}

