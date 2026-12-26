/** What a dev3 Agent reply and the task's Media agree on: which stored copy a shown file is. */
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

/** Copies made without a click stop here, per task: past it a clip is copied when the user opens it. */
export const REPLY_CLIPS_AUTO_BYTES = 1024 * 1024 * 1024;

export function storedReplyMedia(media: readonly SharedImage[], version: string | undefined): SharedImage | undefined {
	return version ? media.find((item) => !item.removedAt && item.versions?.includes(version)) : undefined;
}
