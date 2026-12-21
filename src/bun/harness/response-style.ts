/**
 * Sends the user's response style into the conversation whenever the context the model sees does not already hold
 * it verbatim: beside the message that starts a run (the first run of a conversation, a level changed in settings,
 * a compaction or a context edit that took it away), and as a steer after pi's own compaction inside a run. An
 * unchanged level adds nothing, so the request stays append-only and the prompt cache holds
 * (decisions/2026/12/20/harness-response-style-as-conversation-message.md).
 */

import { type HarnessResponseStyle, harnessResponseStyle, RESPONSE_STYLE_MESSAGE_TYPE, responseStyleInstruction } from "../../shared/harness-response-style";
import type { ExtensionFactory } from "./turn";

export const RESPONSE_STYLE_EXTENSION = "dev3-response-style";

interface ContextMessage {
	role?: string;
	customType?: string;
	content?: unknown;
	details?: { level?: unknown };
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((part) => ((part as { type?: string; text?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "")).join("");
}

/** Whether the newest style message in view is `level` with its words intact: a context edit can keep the level and replace the text. */
export function responseStyleShown(messages: readonly unknown[], level: HarnessResponseStyle): boolean {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as ContextMessage | undefined;
		if (message?.role !== "custom" || message.customType !== RESPONSE_STYLE_MESSAGE_TYPE) continue;
		return harnessResponseStyle(message.details?.level) === level && textOf(message.content) === responseStyleInstruction(level);
	}
	return false;
}

export function responseStyleMessage(level: HarnessResponseStyle): { customType: string; content: string; display: false; details: { level: HarnessResponseStyle } } {
	return { customType: RESPONSE_STYLE_MESSAGE_TYPE, content: responseStyleInstruction(level), display: false, details: { level } };
}

interface BranchEntry {
	type: string;
	message?: { role?: string };
}

/**
 * Whether the run asks the model again after this compaction without a new run starting: pi retries an overflowed
 * reply, or it compacted between a tool result and the next reply. After a finished reply the run ends, and the
 * next run's `before_agent_start` sends the style; a steer then would buy an extra call that answers only the style.
 */
export function runAsksAgain(branch: readonly unknown[], willRetry: boolean): boolean {
	if (willRetry) return true;
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index] as BranchEntry;
		if (entry.type === "custom_message") return true;
		if (entry.type === "message") return entry.message?.role !== "assistant";
	}
	return false;
}

export function responseStyleExtension(level: HarnessResponseStyle): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (_event, ctx) =>
			responseStyleShown(ctx.sessionManager.buildSessionProjection().messages, level) ? undefined : { message: responseStyleMessage(level) },
		);
		// pi compacts by itself inside a run, where no `before_agent_start` fires: a steer reaches the next reply.
		pi.on("session_compact", (event, ctx) => {
			if (responseStyleShown(ctx.sessionManager.buildSessionProjection().messages, level)) return;
			if (!runAsksAgain(ctx.sessionManager.getBranch(), event.willRetry)) return;
			pi.sendMessage(responseStyleMessage(level), { deliverAs: "steer" });
		});
	};
}
