/**
 * Sends the user's response style into the conversation, beside the message that starts a run, whenever the context
 * the model sees does not already end on that level: the first run of a conversation, a level changed in settings,
 * or a compaction that summarised the last style message away. An unchanged level adds nothing, so the request stays
 * append-only and the prompt cache holds (decisions/2026/12/20/harness-response-style-as-conversation-message.md).
 */

import { type HarnessResponseStyle, harnessResponseStyle, RESPONSE_STYLE_MESSAGE_TYPE, responseStyleInstruction } from "../../shared/harness-response-style";
import type { ExtensionFactory } from "./turn";

export const RESPONSE_STYLE_EXTENSION = "dev3-response-style";

interface ContextMessage {
	role?: string;
	customType?: string;
	details?: { level?: unknown };
}

/** The level the model sees now: the newest response-style message in its context; null when none is in view. */
export function responseStyleInContext(messages: readonly unknown[]): HarnessResponseStyle | null {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index] as ContextMessage | undefined;
		if (message?.role === "custom" && message.customType === RESPONSE_STYLE_MESSAGE_TYPE) return harnessResponseStyle(message.details?.level);
	}
	return null;
}

export function responseStyleMessage(level: HarnessResponseStyle): { customType: string; content: string; display: false; details: { level: HarnessResponseStyle } } {
	return { customType: RESPONSE_STYLE_MESSAGE_TYPE, content: responseStyleInstruction(level), display: false, details: { level } };
}

export function responseStyleExtension(level: HarnessResponseStyle): ExtensionFactory {
	return (pi) => {
		pi.on("before_agent_start", (_event, ctx) => {
			const seen = responseStyleInContext(ctx.sessionManager.buildSessionProjection().messages);
			return seen === level ? undefined : { message: responseStyleMessage(level) };
		});
	};
}
