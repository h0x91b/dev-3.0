/** What a dev3 Agent reply and the task's Media agree on: which stored copy a shown file is. */
import type { HarnessPendingSource } from "./harness-conversation";
import type { SharedImage } from "./types/shared-media";

/** One `<media>` file of a reply, as the chat asks for its stored copy. */
export interface ReplyMediaRequest {
	src: string;
	alt?: string;
	/** `SharedImage.versions` entry the chat has on screen: a file changed since is not what the user is looking at. */
	version?: string;
	/** The copy an earlier Expand made: a web file is not downloaded again. */
	id?: string;
}

/** A picture the chat holds itself, not a file a reply names. */
export type ChatImageRef =
	| { of: "message"; entryId: string; index: number }
	| { of: "pending"; source: HarnessPendingSource; index: number }
	| { of: "question"; questionId: string; index: number }
	| { of: "generated"; imageId: string };

/** One such picture, as the chat asks for its stored copy. */
export interface ChatImageRequest {
	image: ChatImageRef;
	alt?: string;
}

export type ChatMediaRequest = ReplyMediaRequest | ChatImageRequest;

/** A `SharedImage.versions` entry that names a chat's own picture; undefined for a queued one, which may still be edited. */
export function chatImageVersion(conversation: string, image: ChatImageRef): string | undefined {
	switch (image.of) {
		case "message": return `chat:${conversation}/${image.entryId}/${image.index}`;
		case "question": return `chat:${conversation}/question/${image.questionId}/${image.index}`;
		case "generated": return `generated:${image.imageId}`;
		default: return undefined;
	}
}

/** Copies made without a click stop here, per task: past it a clip is copied when the user opens it. */
export const REPLY_CLIPS_AUTO_BYTES = 1024 * 1024 * 1024;

export function storedReplyMedia(media: readonly SharedImage[], version: string | undefined): SharedImage | undefined {
	return version ? media.find((item) => !item.removedAt && item.versions?.includes(version)) : undefined;
}
