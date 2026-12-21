/**
 * The model's own `compact` (H10b): it asks, and pi compacts the session once the agent is about to settle, never
 * mid-stream. At most once per dev3 turn, so a model cannot loop on it (coordinator ruling). Once it ran, the turn
 * resumes the agent from the summary without a new user message. A request that did not run, or failed, is told to
 * the next turn through a notice the turn stores as it ends (review 2690 W1).
 */

import type { ExtensionFactory } from "./turn";

export const COMPACT_TOOL = "compact";
export const COMPACT_REQUESTED =
	"Compaction requested: finish this reply now. dev3 then compacts the conversation, unless pi has compacted by then, and resumes you from the summary, unless your reply ends waiting for the user (an ask_user question, a call they must approve; a plain-text question is repeated after the resume). To free space now, use context_edit.";
export const COMPACT_REFUSED = "compact was already called in this turn; it runs once, when you finish.";
/**
 * The compact tool's description, and the standing context policy every meter line over the soft limit points back to:
 * one cleanup pass aiming at the target the meter names, not a few percent every few calls.
 */
export const COMPACT_DESCRIPTION =
	"Summarise the conversation so far to free most of your context. It runs when you finish your reply, at most once per turn, and dev3 then resumes you from the summary, unless your reply ends waiting for the user (an ask_user question, a call they must approve; a plain-text question is repeated after the resume). " +
	"Once the meter says you are over the soft limit, act before more substantial work, unless the user has said they are testing how the context fills: plan one large manual cleanup aiming at the target the meter names, not small edits every few messages. Start from context_list, then batch targeted context_edit calls and context_fold finished topics in as few calls as possible, stale bulky tool output first, keeping every active user instruction word for word, exact facts, ids and paths, the work still open and the next step. " +
	"The target is an aim: missing it is no reason to compact. Compact only when the user asks, or as a last resort when selective cleanup cannot keep the next steps clear of pi's compaction point; then go on with the task from the summary. " +
	"Judge by the next meter line: the tokens a tool says it freed are an estimate of what it removed, not your usage. If the meter still reads high because what is left is needed, or is the fixed prompt, carry on: no further cleanup until new work has filled the context again. " +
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
}

/** `onCompaction` gets the compaction's end, which the turn waits for before it reports. */
export function compactExtension(onCompaction: (done: Promise<void>) => void): CompactHandle {
	let state: CompactState = { kind: "idle" };
	let instructions = "";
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
			async execute(_toolCallId: string, params: { instructions?: string }) {
				if (state.kind !== "idle") {
					const text = state.kind === "done" || state.kind === "skipped" ? COMPACT_REFUSED_RAN : COMPACT_REFUSED;
					return { content: [{ type: "text" as const, text }], details: { requested: false } };
				}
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
	return { factory, notice: () => compactNotice(state), takeResume };
}
