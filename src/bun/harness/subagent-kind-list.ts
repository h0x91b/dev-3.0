/**
 * Tells the agent which subagents the user defined, as a message in the conversation: the tool's schema stays the same
 * for everyone, so adding or changing one never costs a chat its prompt cache. Sent when the context the model sees does
 * not end on this very list: on the first run, after an edit of the list, and when a compaction took it away. The same
 * way as the response style (decisions/2026/12/20/harness-response-style-as-conversation-message.md).
 */
import { runAsksAgain } from "./response-style";
import type { ExtensionFactory } from "./turn";

export const SUBAGENT_KIND_LIST_EXTENSION = "dev3-subagent-kinds";
export const SUBAGENT_KIND_LIST_MESSAGE_TYPE = "dev3.subagent-kinds";
/** Sent only over an earlier list: a chat that never had one is told nothing. */
export const NO_SUBAGENT_KINDS = "[dev3] The user has no subagents of their own now. The earlier list no longer holds: only the built-in roles are left.";

interface ContextMessage {
	role?: string;
	customType?: string;
	content?: unknown;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => String((part as { text?: unknown } | null)?.text ?? "")).join("");
}

/** What to send so the newest list in view is `list`; null when it already is. */
export function kindListToSend(messages: readonly unknown[], list: string | null): string | null {
	const last = ([...messages].reverse() as ContextMessage[]).find((message) => message?.role === "custom" && message.customType === SUBAGENT_KIND_LIST_MESSAGE_TYPE);
	const wanted = list ?? (last ? NO_SUBAGENT_KINDS : null);
	return wanted === null || (last && textOf(last.content) === wanted) ? null : wanted;
}

const message = (content: string) => ({ customType: SUBAGENT_KIND_LIST_MESSAGE_TYPE, content, display: false });

export function subagentKindListExtension(list: string | null): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (_event, ctx) => {
			const text = kindListToSend(ctx.sessionManager.buildSessionProjection().messages, list);
			return text === null ? undefined : { message: message(text) };
		});
		pi.on("session_compact", (event, ctx) => {
			const text = kindListToSend(ctx.sessionManager.buildSessionProjection().messages, list);
			if (text !== null && runAsksAgain(ctx.sessionManager.getBranch(), event.willRetry)) pi.sendMessage(message(text), { deliverAs: "steer" });
		});
	};
}
