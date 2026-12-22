import type { ExtensionFactory } from "./turn";

type Block = { type?: string; text?: unknown; [key: string]: unknown };
type Message = { role?: string; content?: unknown; stopReason?: string; errorMessage?: string; provider?: string; model?: string };
type ModelRef = { provider: string; id: string };

/** What the model reads in place of an image it cannot take. */
export const IMAGE_LEFT_OUT = "(image left out: the provider refused it for this model)";

/**
 * A provider refusing image input, as each words it: Bedrock ("doesn't support the image field"), OpenAI ("image_url is
 * only supported by certain models"), OpenRouter ("support image input"), and the plain "does not support images".
 */
const REFUSAL = new RegExp([
	String.raw`\b(?:does(?:n['’]t| not)|do not|cannot|can['’]t) (?:support|accept) (?:the |an? )?(?:images?|image[_ ]url|image input|vision)\b(?! (?:larger|bigger|over|above|generation|output|format|with|detail)\b)`,
	String.raw`\bimages?(?: inputs?| content)? (?:is |are )?(?:not supported|unsupported)\b`,
	String.raw`\bunsupported content type:? image_url\b`,
	String.raw`\bimage_url is only supported by certain models\b`,
	String.raw`\bsupport image input\b`,
	String.raw`\bnot a multimodal model\b`,
].join("|"), "i");

export function imageInputRefused(error: string | undefined): boolean {
	return !!error && REFUSAL.test(error);
}

/** True once the history holds a reply from `model` that failed because the provider refused an image. */
export function modelRefusedImages(messages: readonly Message[], model: ModelRef | undefined): boolean {
	if (!model) return false;
	return messages.some((message) => message.role === "assistant" && message.stopReason === "error" &&
		message.provider === model.provider && message.model === model.id && imageInputRefused(message.errorMessage));
}

function withoutImageBlocks(content: Block[]): Block[] {
	const result: Block[] = [];
	for (const block of content) {
		if (block.type !== "image") result.push(block);
		else if (result[result.length - 1]?.text !== IMAGE_LEFT_OUT) result.push({ type: "text", text: IMAGE_LEFT_OUT });
	}
	return result;
}

/** Every image of the user's, the tool results' and extensions' messages replaced by {@link IMAGE_LEFT_OUT}; nothing else changes. */
export function withoutImages<T extends Message>(messages: readonly T[]): T[] {
	return messages.map((message) => {
		if ((message.role !== "user" && message.role !== "toolResult" && message.role !== "custom") || !Array.isArray(message.content)) return message;
		const blocks = message.content as Block[];
		return blocks.some((block) => block.type === "image") ? { ...message, content: withoutImageBlocks(blocks) } : message;
	});
}

/**
 * Leaves every image out of the model calls of a model whose provider already refused one in this conversation, so
 * the turn after the refusal (dev3's own retry, a Retry, the next message) goes through. The session keeps the images.
 */
export function imageRefusalContext(): ExtensionFactory {
	return (pi) => {
		pi.on("context", (event, ctx) => {
			const messages = event.messages as Message[];
			if (!modelRefusedImages(messages, ctx.model)) return;
			return { messages: withoutImages(messages) as typeof event.messages };
		});
	};
}
