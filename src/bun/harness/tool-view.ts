/**
 * What of a pi tool call reaches the renderer (H3a): clipped text, never pi's raw payloads. A tool's output and
 * a write's content can run to megabytes, and every push goes to every connected renderer.
 */
import { CHANGED_AFTER_APPROVAL_REASON, DENIED_BATCH_REASON, DENIED_REASON, PARKED_BATCH_REASON, PARKED_REASON } from "./approvals";
import type { HarnessBlock, HarnessToolResult, HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { ASK_USER_BATCH_REASON, CANCELLED_TOOL_REASON } from "./turn";

/** Results dev3's own extensions give a call they held back. */
const NOT_RUN_REASONS: ReadonlySet<string> = new Set([
	ASK_USER_BATCH_REASON,
	CANCELLED_TOOL_REASON,
	PARKED_REASON,
	PARKED_BATCH_REASON,
	DENIED_REASON,
	DENIED_BATCH_REASON,
	CHANGED_AFTER_APPROVAL_REASON,
]);

/** A result's text and each string argument keep this many characters: half from the start, half from the end. */
export const TOOL_TEXT_LIMIT = 8_000;
/** An edit's patch is the card's whole body, so it gets more room. */
export const TOOL_PATCH_LIMIT = 32_000;
/** A running tool's output tail, sent with each progress push. */
export const TOOL_TAIL_LIMIT = 4_000;
/** Thinking can run long; the card shows it collapsed, so it gets a text limit of its own. */
export const THINKING_LIMIT = 16_000;
/** Characters of tool and thinking bodies one transcript response carries, newest first; older ones are shortened. */
export const TRANSCRIPT_BODY_BUDGET = 1_000_000;
/** What a shortened body keeps: enough to recognise it. */
export const SHORTENED_LIMIT = 600;

/** The args each known tool's card renders; the rest (an edit's `edits`, say) never reaches the renderer. */
const SHOWN_ARGS: Record<string, readonly string[]> = {
	bash: ["command", "timeout"],
	read: ["path", "offset", "limit"],
	edit: ["path"],
	write: ["path", "content"],
};

export function clipMiddle(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const half = Math.floor(limit / 2);
	return `${text.slice(0, half)}\n… ${text.length - 2 * half} characters not shown …\n${text.slice(text.length - half)}`;
}

function clipTail(text: string, limit: number): string {
	return text.length <= limit ? text : `…${text.slice(text.length - limit)}`;
}

/** The args a card shows (all of them for a tool it does not know), each string clipped; a large value becomes clipped JSON text. */
export function clipToolArgs(name: string, args: unknown, limit = TOOL_TEXT_LIMIT): Record<string, unknown> {
	if (!args || typeof args !== "object" || Array.isArray(args)) return {};
	const shown = SHOWN_ARGS[name];
	const clipped: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
		if (shown && !shown.includes(key)) continue;
		if (typeof value === "string") clipped[key] = clipMiddle(value, limit);
		else {
			const json = JSON.stringify(value) ?? "";
			clipped[key] = json.length > limit ? clipMiddle(json, limit) : value;
		}
	}
	return clipped;
}

function bodySize(block: HarnessBlock): number {
	if (block.kind === "thinking") return block.text.length;
	if (block.kind !== "tool") return 0;
	return JSON.stringify(block.args).length + (block.result?.text.length ?? 0) + (block.result?.patch?.length ?? 0);
}

function shorten(block: HarnessBlock): HarnessBlock {
	if (block.kind === "thinking") return block.text.length > SHORTENED_LIMIT ? { ...block, text: clipMiddle(block.text, SHORTENED_LIMIT), shortened: true } : block;
	if (block.kind !== "tool" || bodySize(block) <= SHORTENED_LIMIT) return block;
	const result = block.result && {
		...block.result,
		text: clipMiddle(block.result.text, SHORTENED_LIMIT),
		...(block.result.patch ? { patch: clipMiddle(block.result.patch, SHORTENED_LIMIT * 2) } : {}),
	};
	return { ...block, args: clipToolArgs(block.name, block.args, SHORTENED_LIMIT), ...(result ? { result } : {}), shortened: true };
}

/**
 * Bounds one transcript response (review 2571 W4): tool and thinking bodies are kept whole newest first, up to
 * `TRANSCRIPT_BODY_BUDGET`; older ones are shortened. The messages' own text is never cut.
 */
export function fitTranscriptBudget(messages: HarnessTranscriptMessage[], budget = TRANSCRIPT_BODY_BUDGET): HarnessTranscriptMessage[] {
	let used = 0;
	const fitted = [...messages];
	for (let m = fitted.length - 1; m >= 0; m--) {
		const message = fitted[m];
		if (message.role !== "assistant") continue;
		const blocks = [...message.blocks];
		for (let b = blocks.length - 1; b >= 0; b--) {
			used += bodySize(blocks[b]);
			if (used > budget) blocks[b] = shorten(blocks[b]);
		}
		fitted[m] = { ...message, blocks };
	}
	return fitted;
}

/** pi's tool result content: text blocks joined, an image named rather than shipped. */
function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block: { type?: string; text?: unknown; mimeType?: unknown }) => {
			if (block?.type === "text" && typeof block.text === "string") return block.text;
			if (block?.type === "image") return `[image${typeof block.mimeType === "string" ? `: ${block.mimeType}` : ""}]`;
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

/** A tool's result as a card shows it, from `tool_execution_end` or a stored `toolResult` message. */
export function toolResultView(result: unknown, isError: boolean): HarnessToolResult {
	const { content, details } = (result ?? {}) as { content?: unknown; details?: { patch?: unknown } };
	const patch = typeof details?.patch === "string" && details.patch ? clipMiddle(details.patch, TOOL_PATCH_LIMIT) : undefined;
	const text = contentText(content);
	const notRun = isError && NOT_RUN_REASONS.has(text);
	return { text: clipMiddle(text, TOOL_TEXT_LIMIT), isError, ...(patch ? { patch } : {}), ...(notRun ? { notRun: true as const } : {}) };
}

/** The end of a running tool's output, from a `tool_execution_update`'s partial result. */
export function toolProgressTail(partialResult: unknown): string {
	return clipTail(contentText((partialResult as { content?: unknown } | undefined)?.content), TOOL_TAIL_LIMIT);
}
