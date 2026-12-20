/**
 * The model's own `compact` (H10b): it asks, and pi compacts the session once the agent is about to settle, never
 * mid-stream. At most once per dev3 turn, so a model cannot loop on it (coordinator ruling). A request that did not
 * run, or failed, is told to the next turn through a notice the turn stores as it ends (review 2690 W1).
 */

import type { ExtensionFactory } from "./turn";

export const COMPACT_TOOL = "compact";
export const COMPACT_REQUESTED =
	"Compaction requested: dev3 runs it when you finish this turn, unless pi has compacted by then. Your next turn then starts from a summary of the conversation so far. To free space now, use context_edit.";
export const COMPACT_REFUSED = "compact was already called in this turn; it runs once, when you finish.";
/** The custom message that tells the next turn its compact did not happen. */
export const COMPACT_NOTICE_TYPE = "dev3.compact-notice";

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
}

/** `onCompaction` gets the compaction's end, which the turn waits for before it reports. */
export function compactExtension(onCompaction: (done: Promise<void>) => void): CompactHandle {
	let state: CompactState = { kind: "idle" };
	let instructions = "";
	const factory: ExtensionFactory = (pi) => {
		// pi's own compaction after the request (its hard limit, mid-run) already freed the context: ours would be redundant.
		pi.on("session_compact", () => {
			if (state.kind === "requested") state = { kind: "skipped" };
			else if (state.kind === "running") state = { kind: "done" };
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
				"Summarise the conversation so far to free most of your context. It runs when you finish this turn, at most once per turn. Once the meter says you are over the soft limit, free space with context_edit or compact before a step that could reach pi's compaction point, unless the user is deliberately testing how the context fills. Never lose the task: the instructions must keep the user's goal, their constraints, what is done, and the concrete next step (file paths, line numbers).",
			promptSnippet: "Summarise the conversation to free context, once you finish this turn",
			parameters: {
				type: "object",
				properties: { instructions: { type: "string", description: "What the summary must keep: the user's goal, constraints, what is done, and the concrete next step with file paths and line numbers" } },
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { instructions?: string }) {
				if (state.kind !== "idle") return { content: [{ type: "text" as const, text: COMPACT_REFUSED }], details: { requested: false } };
				state = { kind: "requested" };
				instructions = (params.instructions ?? "").trim();
				return { content: [{ type: "text" as const, text: COMPACT_REQUESTED }], details: { requested: true } };
			},
		});
	};
	return { factory, notice: () => compactNotice(state) };
}
