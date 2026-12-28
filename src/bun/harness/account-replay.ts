import { rewriteContext } from "./context-rewrite";
import type { ExtensionFactory } from "./turn";

type Block = { type?: string; [key: string]: unknown };
type Message = { role?: string; timestamp?: unknown; content?: unknown };

/**
 * One assistant reply as pi sends a reply from another model: no thinking blocks, no signatures, plain text. pi keys its
 * own rule on provider, api and model only, so a reply from another account of the same model would replay reasoning
 * signed or encrypted for that account (`decisions/2026/12/21/chat-account-switch.md`).
 */
export function withoutReplay<T extends Message>(message: T): T {
	if (!Array.isArray(message.content)) return message;
	const content = (message.content as Block[]).flatMap((block): Block[] => {
		if (block.type === "thinking") return [];
		if (block.type === "text") return [{ type: "text", text: block.text }];
		if (block.type === "toolCall" && "thoughtSignature" in block) {
			const { thoughtSignature: _signature, ...rest } = block;
			return [rest];
		}
		return [block];
	});
	return { ...message, content };
}

/** The messages a request carries, replies written before `before` (epoch ms) stripped of what only their account may replay. */
export function stripForeignReplay<T extends Message>(messages: readonly T[], before: number): T[] {
	return messages.map((message) => {
		if (message.role !== "assistant") return message;
		// A reply with no time is older than any switch dev3 could record.
		const at = typeof message.timestamp === "number" ? message.timestamp : Number.NEGATIVE_INFINITY;
		return at < before ? withoutReplay(message) : message;
	});
}

/** Applies {@link stripForeignReplay} to every model call of the turn. */
export function accountReplayContext(before: number): ExtensionFactory {
	return (pi) => rewriteContext(pi, (messages) => stripForeignReplay(messages as Message[], before) as typeof messages);
}
