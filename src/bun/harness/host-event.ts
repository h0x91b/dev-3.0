/**
 * What of a pi session event leaves the worker: only what the host reads. pi repeats a finished message in up to four
 * events and the whole run in the last one, and a tool of an extension may return any amount.
 */
import { DISCUSSION_TOOL } from "../../shared/harness-discussions";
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

/** Whether an assistant message is the answer its turn stops at: no call to go on from. */
export function endsTurn(message: unknown): boolean {
	const { stopReason, content } = message as { stopReason?: unknown; content?: unknown };
	return (stopReason === "stop" || stopReason === "length") && Array.isArray(content) && !content.some((block) => (block as Block | null)?.type === "toolCall");
}

/** What the host reads of a whole reply: its words, for the user's topics and the media in it, and those of a discussion answer. */
function shownBlock({ type, text, name, arguments: args }: Block): Fields {
	if (type === "text") return { type, text };
	return type === "toolCall" && name === DISCUSSION_TOOL ? { type, name, arguments: { text: (args as Fields | undefined)?.text } } : { type };
}

/** `ended`: the message is whole. While it is written, or once it is cut short, only the kinds of its blocks go out. */
function shownMessage(message: Fields, ended: boolean): Fields {
	const { role, customType, content, stopReason } = message;
	if (role === "assistant") {
		const whole = ended && stopReason !== "error" && stopReason !== "aborted";
		return { ...message, content: Array.isArray(content) ? content.map((block: Block) => (whole ? shownBlock(block) : { type: block.type })) : [] };
	}
	if (role === "toolResult") return { role, toolCallId: message.toolCallId, toolName: message.toolName, isError: message.isError, details: { notice: (message.details as Fields | undefined)?.notice } };
	return { role, customType };
}

export function hostEvent(event: { type: string } & Fields): HarnessEvent {
	const { type } = event;
	try {
		if (type === "message_update") {
			const { partial, ...delta } = (event.assistantMessageEvent ?? {}) as Fields;
			// Its arguments show in their thread as they are written: the host must know which call they are.
			const call = delta.type === "toolcall_start" ? ((partial as Fields | undefined)?.content as Block[] | undefined)?.[delta.contentIndex as number] : undefined;
			return { type, assistantMessageEvent: call?.name === DISCUSSION_TOOL ? { ...delta, toolCall: { id: call.id, name: call.name } } : delta };
		}
		if (type === "agent_end" || type === "turn_end") {
			const { messages: _messages, message: _message, toolResults: _toolResults, ...rest } = event;
			return plain(rest as HarnessEvent);
		}
		if (type === "message_start" || type === "message_end") return plain({ ...event, message: shownMessage((event.message ?? {}) as Fields, type === "message_end") });
		if (type === "entry_appended") return { type, entry: { type: (event.entry as Fields | undefined)?.type } };
		if (type === "tool_execution_update") return plain({ ...event, partialResult: { content: [{ type: "text", text: toolProgressTail(event.partialResult) }] } });
		if (type === "tool_execution_end") return plain({ ...event, result: shownResult(event.result) });
		return plain(event);
	} catch {
		return { type, unserializable: true };
	}
}
