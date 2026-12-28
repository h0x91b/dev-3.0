/**
 * The images the user attached to a chat, by name. The agent sees each one's name in its context and passes the ones a
 * `vision` subagent needs; the host then finds exactly those in this chat's own session, and nothing else of it travels.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { CHAT_IMAGE_REF, chatImageLabel } from "../../shared/harness-chat-images";
import { type HarnessPromptImage, MAX_PROMPT_IMAGES } from "../../shared/harness-conversation";
import { rewriteContext } from "./context-rewrite";
import { checkPromptImages } from "./prompt-images";
import { readRemovedImages, removedImageReason } from "./removed-images";
import { goneImageOf, readStoredImage, STORED_IMAGES_DIR, storedImageOf } from "./stored-images";
import { findHarnessSessionFile, headOf, linesFromEnd, parseLine } from "./transcript";
import type { ExtensionFactory } from "./turn";

type Block = { type?: string; data?: unknown; mimeType?: unknown };

/** Named by its bytes: the same in every turn and after a restart, and no other chat's image answers to it by position. */
export const chatImageRef = (data: string): string => refOfHash(createHash("sha256").update(data).digest("hex"));

const refOfHash = (hash: string): string => `img-${hash.slice(0, 12)}`;

/** Why the image a name stood for cannot be used any more, when dev3 removed it from this chat; null otherwise. */
export function removedChatImage(dir: string, ref: string): string | null {
	if (!CHAT_IMAGE_REF.test(ref)) return null;
	const removed = [...readRemovedImages(join(dir, STORED_IMAGES_DIR)).values()].find(({ data }) => data !== undefined && refOfHash(data) === ref);
	return removed ? `the image ${ref} is gone: ${removedImageReason(removed)}. It cannot be used again; ask the user for it if you need it` : null;
}

/** The name an image block had or has, or null: a removed one keeps its name, so an earlier mention of it still makes sense. */
function nameOf(block: Block): string | null {
	if (block.type === "image" && typeof block.data === "string") return chatImageRef(block.data);
	const hash = goneImageOf(block)?.gone?.data;
	return hash ? refOfHash(hash) : null;
}

/** Each attached image with its name before it. The stored session stays as it was, and so does what the user sees. */
export function withImageNames<T>(messages: readonly T[]): T[] {
	return messages.map((item) => {
		const message = item as { role?: string; content?: unknown };
		if (message.role !== "user" || !Array.isArray(message.content) || !message.content.some((block: Block) => block.type === "image" || goneImageOf(block))) return item;
		const content = (message.content as Block[]).flatMap((block) => {
			const name = nameOf(block);
			return name ? [{ type: "text", text: chatImageLabel(name) }, block] : [block];
		});
		return { ...item, content };
	});
}

/** Before `imageRefusalContext`: an image the chat's own model cannot take keeps its name, so it can still be delegated. */
export function chatImageNames(): ExtensionFactory {
	return (pi) => rewriteContext(pi, withImageNames);
}

/** The named images from the chat's active branch, in the order asked for, or why the subagent cannot get them. */
export async function readChatImages(dir: string, sessionId: string, refs: readonly string[]): Promise<{ images: HarnessPromptImage[] } | { error: string }> {
	const wanted = [...new Set(refs)];
	if (wanted.length === 0) return { images: [] };
	if (wanted.length > MAX_PROMPT_IMAGES) return { error: `A subagent takes at most ${MAX_PROMPT_IMAGES} images` };
	const malformed = wanted.find((ref) => typeof ref !== "string" || !CHAT_IMAGE_REF.test(ref));
	if (malformed !== undefined) return { error: `${JSON.stringify(malformed)} is not a chat image: use a name such as img-0123456789ab, as it stands before the image. A file in the worktree goes into the task as a path instead` };
	const found = new Map<string, HarnessPromptImage>();
	const file = findHarnessSessionFile(dir, sessionId);
	if (file) {
		let parent: string | null | undefined;
		for await (const line of linesFromEnd(file)) {
			const { head } = headOf(line);
			if (!head || head.type === "session") continue;
			if (parent !== undefined && head.id !== parent) continue;
			parent = head.parentId;
			if (head.type === "message" && head.role === "user") {
				const content = parseLine(line)?.message?.content;
				for (const block of Array.isArray(content) ? (content as Block[]) : []) {
					const stored = storedImageOf(block);
					const data = stored ? readStoredImage(dir, stored) : block?.data;
					if (block?.type !== "image" || typeof data !== "string") continue;
					const ref = chatImageRef(data);
					if (wanted.includes(ref)) found.set(ref, { data, mimeType: String(block.mimeType) });
				}
			}
			if (parent === null || found.size === wanted.length) break;
		}
	}
	const missing = wanted.filter((ref) => !found.has(ref));
	const removed = missing.map((ref) => removedChatImage(dir, ref)).find((why) => why !== null);
	if (removed) return { error: removed };
	if (missing.length > 0) return { error: `${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not in this chat` };
	try {
		return { images: checkPromptImages(wanted.map((ref) => found.get(ref))) };
	} catch (error) {
		return { error: String((error as Error)?.message ?? error) };
	}
}
