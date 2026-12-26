/**
 * What of a pi session event leaves the worker: only what the host reads. pi repeats a finished message in up to four
 * events and the whole run in the last one, and a tool of an extension may return any amount.
 */
import type { HarnessEvent } from "./protocol";
import { clipMiddle, toolProgressTail } from "./tool-view";

/** Far above what a card shows (`TOOL_TEXT_LIMIT`), and nothing a thread notices. */
const STRING_LIMIT = 200_000;

type Fields = Record<string, unknown>;
type Block = { type?: string } & Fields;
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value, (_key, each) => (typeof each === "string" ? clipMiddle(each, STRING_LIMIT) : each))) as T;

/** The words and what its card reads of `details`; an image is told by its kind. */
function shownResult(result: unknown): unknown {
	const { content, ...rest } = (result ?? {}) as { content?: unknown } & Fields;
	if (!Array.isArray(content)) return result;
	return { ...rest, content: content.map((block: Block) => (block?.type === "image" ? { type: block.type, mimeType: block.mimeType } : block)) };
}

function shownMessage(message: Fields): Fields {
	const { role, customType, content } = message;
	if (role === "assistant") return { ...message, content: Array.isArray(content) ? content.map(({ type }: Block) => ({ type })) : [] };
	if (role === "toolResult") return { role, toolCallId: message.toolCallId, toolName: message.toolName, isError: message.isError, details: { notice: (message.details as Fields | undefined)?.notice } };
	return { role, customType };
}

export function hostEvent(event: { type: string } & Fields): HarnessEvent {
	const { type } = event;
	try {
		if (type === "message_update") {
			const { partial: _partial, ...delta } = (event.assistantMessageEvent ?? {}) as Fields;
			return { type, assistantMessageEvent: delta };
		}
		if (type === "agent_end" || type === "turn_end") {
			const { messages: _messages, message: _message, toolResults: _toolResults, ...rest } = event;
			return plain(rest as HarnessEvent);
		}
		if (type === "message_start" || type === "message_end") return plain({ ...event, message: shownMessage((event.message ?? {}) as Fields) });
		if (type === "entry_appended") return { type, entry: { type: (event.entry as Fields | undefined)?.type } };
		if (type === "tool_execution_update") return plain({ ...event, partialResult: { content: [{ type: "text", text: toolProgressTail(event.partialResult) }] } });
		if (type === "tool_execution_end") return plain({ ...event, result: shownResult(event.result) });
		return plain(event);
	} catch {
		return { type, unserializable: true };
	}
}
