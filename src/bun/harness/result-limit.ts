/**
 * The most a tool may hand the model and the chat's history. pi's own tools stop at 50 KB; one of an extension or an MCP
 * server has no limit, and a 100 MB result would be stored, read back by every view and refused by every provider.
 */
import { clipMiddle } from "./tool-view";
import type { ExtensionFactory } from "./turn";

/** About 250k tokens: more than a model can still work with. */
export const RESULT_CHARS = 1_000_000;

type Block = { type: string; text?: string };

/**
 * `content` within the limit, or null when it already is. Its last line says what is gone: a card shows a result's end,
 * and shortens the middle again.
 */
export function limitedContent(content: readonly Block[], limit = RESULT_CHARS): Block[] | null {
	let left = limit;
	let cut = false;
	const total = content.reduce((sum, block) => sum + (block.type === "text" ? block.text?.length ?? 0 : 0), 0);
	const kept = content.map((block) => {
		if (block.type !== "text" || typeof block.text !== "string") return block;
		const text = left > 0 ? clipMiddle(block.text, left) : `… ${block.text.length} characters not shown …`;
		left -= Math.min(left, block.text.length);
		if (text === block.text) return block;
		cut = true;
		return { ...block, text };
	});
	return cut ? [...kept, { type: "text", text: `dev3: this result was ${total} characters long and was cut to ${limit}. The rest is not stored: ask the tool for less at a time.` }] : null;
}

export const resultLimit: ExtensionFactory = (pi) => {
	pi.on("tool_result", (event) => {
		// A call a codemode script made goes to the script, which may well cut it down itself.
		if (event.parentToolCallId) return undefined;
		const content = limitedContent(event.content);
		return content ? { content: content as typeof event.content } : undefined;
	});
};
