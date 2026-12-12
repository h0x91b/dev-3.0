/**
 * What of a pi tool call reaches the renderer (H3a): clipped text, never pi's raw payloads. A tool's output and
 * a write's content can run to megabytes, and every push goes to every connected renderer.
 */
import type { HarnessToolResult } from "../../shared/harness-conversation";

/** A result's text and each string argument keep this many characters: half from the start, half from the end. */
export const TOOL_TEXT_LIMIT = 8_000;
/** An edit's patch is the card's whole body, so it gets more room. */
export const TOOL_PATCH_LIMIT = 32_000;
/** A running tool's output tail, sent with each progress push. */
export const TOOL_TAIL_LIMIT = 4_000;

export function clipMiddle(text: string, limit: number): string {
	if (text.length <= limit) return text;
	const half = Math.floor(limit / 2);
	return `${text.slice(0, half)}\n… ${text.length - 2 * half} characters not shown …\n${text.slice(text.length - half)}`;
}

function clipTail(text: string, limit: number): string {
	return text.length <= limit ? text : `…${text.slice(text.length - limit)}`;
}

/** Each string clipped; any other value larger than the limit as JSON becomes its clipped JSON text. */
export function clipToolArgs(args: unknown): Record<string, unknown> {
	if (!args || typeof args !== "object" || Array.isArray(args)) return {};
	const clipped: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
		if (typeof value === "string") clipped[key] = clipMiddle(value, TOOL_TEXT_LIMIT);
		else {
			const json = JSON.stringify(value) ?? "";
			clipped[key] = json.length > TOOL_TEXT_LIMIT ? clipMiddle(json, TOOL_TEXT_LIMIT) : value;
		}
	}
	return clipped;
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
	return { text: clipMiddle(contentText(content), TOOL_TEXT_LIMIT), isError, ...(patch ? { patch } : {}) };
}

/** The end of a running tool's output, from a `tool_execution_update`'s partial result. */
export function toolProgressTail(partialResult: unknown): string {
	return clipTail(contentText((partialResult as { content?: unknown } | undefined)?.content), TOOL_TAIL_LIMIT);
}
