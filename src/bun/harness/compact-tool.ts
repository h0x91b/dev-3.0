/**
 * The model's own `compact` (H10b): it asks, and pi compacts the session once the agent is about to settle, never
 * mid-stream. At most once per dev3 turn, so a model cannot loop on it (coordinator ruling). Once it ran, the turn
 * resumes the agent from the summary without a new user message. A request that did not run, or failed, is told to
 * the next turn through a notice the turn stores as it ends (review 2690 W1).
 */

import { MIN_RESERVE_TOKENS } from "../../shared/harness-context-limits";
import { tokens } from "./meter";
import type { ExtensionFactory } from "./turn";

export const COMPACT_TOOL = "compact";
export const COMPACT_REQUESTED =
	"Compaction requested: finish this reply now. dev3 then compacts the conversation, unless pi has compacted by then, and resumes you from the summary, unless your reply ends waiting for the user (an ask_user question, a call they must approve; a plain-text question is repeated after the resume). To free space now, use context_edit.";
export const COMPACT_REFUSED = "compact was already called in this turn; it runs once, when you finish.";
/**
 * The compact tool's description, and the standing context policy the meter's cleanup lines point back to: a cleanup
 * that starts at the soft limit goes on until a meter reading at its target.
 */
export const COMPACT_DESCRIPTION =
	"Summarise the conversation so far to free most of your context. It runs when you finish your reply, at most once per turn, and dev3 then resumes you from the summary, unless your reply ends waiting for the user (an ask_user question, a call they must approve; a plain-text question is repeated after the resume). " +
	"Once the meter says you are over the soft limit, a cleanup is on, across calls and turns, until the meter reads its target: falling back under the soft limit does not end it. Clean before more substantial work, but answer a waiting user first, and skip it if they are testing how the context fills. Start from context_list, then context_edit and context_fold finished topics in few large batches, stale bulky tool output first, keeping every active user instruction word for word, unanswered requests, exact facts, ids and paths, evidence you still need, the work still open and the next step. " +
	"Only the meter's reading ends it: tokens a tool says it freed are an estimate, and the first line after a batch still predates it. Never clear what you need just to reach it: if nothing more is safe to clear, carry on; the meter pauses by itself and says why. " +
	"Missing the target is no reason to compact. Compact only when the user asks, or as a last resort when selective cleanup cannot keep the next steps clear of pi's compaction point; then go on with the task from the summary. dev3 declines a call while that room is left. " +
	"Never lose the task: compact's instructions must keep the user's goal, their constraints, what is done, and the concrete next step (file paths, line numbers).";

/** The refusal once this turn's compaction already ran: nothing more is queued, so the agent must not stop for it. */
export const COMPACT_REFUSED_RAN =
	"compact already ran in this turn and runs once per turn. Free space with context_edit instead; pi still compacts by itself at its hard limit. Keep working.";
/** The custom message that tells the next turn its compact did not happen. */
export const COMPACT_NOTICE_TYPE = "dev3.compact-notice";
/** The custom message that resumes the agent after its own compact, in the same dev3 turn. */
export const COMPACT_RESUME_TYPE = "dev3.compact-resume";
export const COMPACT_RESUME =
	"[dev3] The conversation was compacted at your request. Go on with the task now from the next step in the summary, and do not treat the compaction as the end of the task. If your last reply asked the user something, repeat the question in one line and stop. If nothing is left to do, say so in one line.";

/**
 * The room one next step needs below pi's compaction point before dev3 runs the model's compact: pi's own default
 * reserve, the reply room it keeps on any large window. A policy choice, not a guarantee (decisions record
 * `decline-premature-model-compact`).
 */
export const COMPACT_NEXT_STEP_TOKENS = MIN_RESERVE_TOKENS;

/** Where the user can always compact: the composer command, which this tool's guard never sees. */
const USER_COMPACT = "If the user asked for a compaction, tell them to send /compact, which always runs.";

/** What the guard reads at the call: pi's context usage, its compaction settings for the model, the branch, queued cleanup. */
export interface CompactGuardInput {
	usage: { tokens: number | null; contextWindow: number } | undefined;
	settings: { enabled: boolean; reserveTokens: number } | undefined;
	branch: readonly { type: string; message?: { role?: string; stopReason?: string; usage?: Record<string, unknown> } }[];
	/** Whether context_edit or context_fold queued drafts in this call that commit only at its end. */
	cleanupQueued: boolean;
}

export type CompactVerdict =
	| { kind: "run" }
	/** Fresh usage plus a next step fits under pi's compaction point. */
	| { kind: "room"; used: number; compactsAt: number; free: number }
	/** Cleanup since the last reply is not measured yet: its figure predates the cleanup, or the cleanup is still queued. */
	| { kind: "unmeasured"; compactsAt: number };

const positive = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** Whether a branch entry is a reply that reported its whole request's size, as pi counts context. */
function measured(entry: CompactGuardInput["branch"][number]): boolean {
	const message = entry.type === "message" ? entry.message : undefined;
	if (message?.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return false;
	const usage = message.usage ?? {};
	return positive(usage.totalTokens) + positive(usage.input) + positive(usage.output) + positive(usage.cacheRead) + positive(usage.cacheWrite) > 0;
}

/** Whether a context edit landed after the newest measured reply, so no reply has measured the context since. */
function editedSinceMeasured(branch: CompactGuardInput["branch"]): boolean {
	for (let index = branch.length - 1; index >= 0; index--) {
		if (measured(branch[index])) return false;
		if (branch[index].type === "context_edit") return true;
	}
	return false;
}

/**
 * Whether the model's compact runs. Only a clear case declines: a known window, pi's auto-compaction on, and either
 * cleanup no reply has measured yet or fresh usage that leaves a next step under pi's own threshold. Everything else
 * (unknown size, compaction off, a context near its limit) runs as before.
 */
export function compactVerdict(input: CompactGuardInput): CompactVerdict {
	const { usage, settings } = input;
	if (!usage || usage.tokens === null || !(usage.contextWindow > 0) || !settings?.enabled) return { kind: "run" };
	// pi compacts once the context is above this (shouldCompact: tokens > window - reserve).
	const compactsAt = usage.contextWindow - settings.reserveTokens;
	if (!(compactsAt > 0)) return { kind: "run" };
	if (input.cleanupQueued || editedSinceMeasured(input.branch)) return { kind: "unmeasured", compactsAt };
	if (usage.tokens + COMPACT_NEXT_STEP_TOKENS > compactsAt) return { kind: "run" };
	return { kind: "room", used: usage.tokens, compactsAt, free: compactsAt - usage.tokens };
}

/** The tool result for a declined call: room, and how to go on; nothing is queued and the agent must not stop. */
export function compactDeclined(verdict: Exclude<CompactVerdict, { kind: "run" }>): string {
	const point = tokens(verdict.compactsAt);
	const step = tokens(COMPACT_NEXT_STEP_TOKENS);
	const again = `Call compact again only when a meter line leaves less than ${step} below ${point}; pi compacts by itself past ${point}.`;
	if (verdict.kind === "unmeasured")
		return `compact declined, nothing is queued: your context edits since the last reply are not measured yet, so the current figure predates them. Keep working on the task, do not stop; the next meter line shows the result. ${again} ${USER_COMPACT}`;
	return `compact declined, nothing is queued: the context holds ${tokens(verdict.used)} tokens and pi compacts past ${point}, so ${tokens(verdict.free)} are free, more than the ${step} a next step needs. Keep working on the task, do not stop, and do no cleanup just to make compact run; one the meter says is on still goes on. ${again} ${USER_COMPACT}`;
}

/** What the guard reads from the turn: pi's compaction settings for a model, and whether cleanup is queued. */
export interface CompactGuard {
	settings(model: { provider: string; id: string } | undefined): { enabled: boolean; reserveTokens: number } | undefined;
	cleanupQueued(): boolean;
}

/** The parts of pi's tool context the guard reads; absent, the request runs as before. */
interface GuardContext {
	model?: { provider: string; id: string };
	getContextUsage?: () => CompactGuardInput["usage"];
	sessionManager?: { getBranch(): unknown[] };
}

type CompactState = { kind: "idle" | "requested" | "running" | "done" | "skipped" } | { kind: "failed"; error: string } | { kind: "stopped" };

/** What the next turn is told about this turn's request, or null when there is nothing to tell. */
export function compactNotice(state: CompactState): string | null {
	switch (state.kind) {
		case "requested":
			return "Your compact request from the last turn did not run: that turn ended before you finished (an approval, a question, a stop or an error). Call compact again if you still need it.";
		case "running":
		case "stopped":
			return "Your compact request from the last turn was stopped before it finished, so nothing was compacted. Call compact again if you still need it.";
		case "failed":
			return `Your compact request from the last turn failed: ${state.error}. Nothing was compacted.`;
		default:
			return null;
	}
}

export interface CompactHandle {
	factory: ExtensionFactory;
	/** The notice for the next turn, read as the turn ends. */
	notice(): string | null;
	/** Whether the agent should be resumed now: its request was met by a compaction after its last reply. True once. */
	takeResume(): boolean;
	pending(): string | undefined;
}

/** `onCompaction` gets the compaction's end, which the turn waits for before it reports. */
/** Without `guard`, every first request runs, as before the guard (a subagent, a test). */
export function compactExtension(onCompaction: (done: Promise<void>) => void, guard?: CompactGuard, pending?: string): CompactHandle {
	let state: CompactState = { kind: pending === undefined ? "idle" : "requested" };
	let instructions = pending ?? "";
	// A reply after pi's own compaction means the run already went on from the summary: no resume is owed.
	let repliedSince = false;
	let resumed = false;
	const factory: ExtensionFactory = (pi) => {
		// pi's own compaction after the request (its hard limit, mid-run) already freed the context: ours would be redundant.
		pi.on("session_compact", () => {
			if (state.kind === "requested") state = { kind: "skipped" };
			else if (state.kind === "running") state = { kind: "done" };
			repliedSince = false;
		});
		pi.on("message_end", (event) => {
			if (event.message.role === "assistant") repliedSince = true;
		});
		pi.on("session_compact_failed", (event) => {
			if (state.kind === "running") state = event.aborted ? { kind: "stopped" } : { kind: "failed", error: event.errorMessage || "unknown error" };
		});
		pi.on("agent_before_settle", (_event, ctx) => {
			// Messages waiting for the run: compacting now would end it under them. The request waits for a later settle.
			if (state.kind !== "requested" || ctx.hasPendingMessages()) return undefined;
			state = { kind: "running" };
			// ctx.compact stops the settling run first, then summarises; it reports through these callbacks only.
			onCompaction(
				new Promise<void>((resolve) =>
					ctx.compact({
						customInstructions: instructions || undefined,
						onComplete: () => resolve(),
						onError: (error) => {
							if (state.kind === "running") state = { kind: "failed", error: error.message };
							resolve();
						},
					}),
				),
			);
			return undefined;
		});
		pi.registerTool({
			name: COMPACT_TOOL,
			label: "Compact",
			exposure: "model-only",
			description:
				COMPACT_DESCRIPTION,
			promptSnippet: "Summarise the conversation to free context, once you finish this turn",
			parameters: {
				type: "object",
				properties: { instructions: { type: "string", description: "What the summary must keep: the user's goal, constraints, what is done, and the concrete next step with file paths and line numbers" } },
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { instructions?: string }, _signal?: unknown, _onUpdate?: unknown, ctx?: GuardContext) {
				if (state.kind !== "idle") {
					const text = state.kind === "done" || state.kind === "skipped" ? COMPACT_REFUSED_RAN : COMPACT_REFUSED;
					return { content: [{ type: "text" as const, text }], details: { requested: false } };
				}
				// Decided before anything promises a stop; a declined call queues nothing and leaves the request open.
				const verdict =
					guard && ctx?.getContextUsage && ctx.sessionManager
						? compactVerdict({
								usage: ctx.getContextUsage(),
								settings: guard.settings(ctx.model),
								branch: ctx.sessionManager.getBranch() as CompactGuardInput["branch"],
								cleanupQueued: guard.cleanupQueued(),
							})
						: { kind: "run" as const };
				if (verdict.kind !== "run") return { content: [{ type: "text" as const, text: compactDeclined(verdict) }], details: { requested: false } };
				state = { kind: "requested" };
				instructions = (params.instructions ?? "").trim();
				return { content: [{ type: "text" as const, text: COMPACT_REQUESTED }], details: { requested: true } };
			},
		});
	};
	const takeResume = () => {
		const owed = !resumed && (state.kind === "done" || (state.kind === "skipped" && !repliedSince));
		if (owed) resumed = true;
		return owed;
	};
	return { factory, notice: () => compactNotice(state), takeResume, pending: () => state.kind === "requested" ? instructions : undefined };
}
