/**
 * The model's own `compact` (H10b): it asks, and pi compacts the session once the agent is about to settle, never
 * mid-stream. At most once per dev3 turn, so a model cannot loop on it (coordinator ruling).
 */

import type { ExtensionFactory } from "./turn";

export const COMPACT_TOOL = "compact";
export const COMPACT_QUEUED =
	"Compaction is queued: it runs when you finish this turn, and your next turn starts from a summary of the conversation so far. To free space now, use context_edit.";
export const COMPACT_REFUSED = "compact was already called in this turn; it runs once, when you finish.";

/** `onCompaction` gets the compaction's end, which the turn waits for before it reports. */
export function compactExtension(onCompaction: (done: Promise<void>) => void): ExtensionFactory {
	return (pi) => {
		let called = false;
		let instructions: string | null = null;
		pi.on("agent_before_settle", (_event, ctx) => {
			if (instructions === null) return undefined;
			const customInstructions = instructions || undefined;
			instructions = null;
			// ctx.compact stops the settling run first, then summarises; it reports through these callbacks only.
			onCompaction(new Promise<void>((resolve) => ctx.compact({ customInstructions, onComplete: () => resolve(), onError: () => resolve() })));
			return undefined;
		});
		pi.registerTool({
			name: COMPACT_TOOL,
			label: "Compact",
			exposure: "model-only",
			description:
				"Summarise the conversation so far to free most of your context. It runs when you finish this turn, at most once per turn. Give instructions to say what the summary must keep.",
			promptSnippet: "Summarise the conversation to free context, once you finish this turn",
			parameters: {
				type: "object",
				properties: { instructions: { type: "string", description: "What the summary must keep, for example open tasks and file paths" } },
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { instructions?: string }) {
				if (called) return { content: [{ type: "text" as const, text: COMPACT_REFUSED }], details: { queued: false } };
				called = true;
				instructions = (params.instructions ?? "").trim();
				return { content: [{ type: "text" as const, text: COMPACT_QUEUED }], details: { queued: true } };
			},
		});
	};
}
