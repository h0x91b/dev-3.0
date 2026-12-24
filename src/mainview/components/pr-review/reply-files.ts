import { createContext, useMemo } from "react";
import { api } from "../../rpc";

/** At most this many distinct worktree images are read for one reply (review 2572 W4). */
export const MAX_IMAGES_PER_REPLY = 40;

/** One reply's worktree files: images read by the host, at most `MAX_IMAGES_PER_REPLY`, only for as long as the reply is shown. */
export interface ReplyFiles {
	readImage(src: string): Promise<string | null>;
	/** A stream link for a video or audio file in the worktree; rejects for anything else. */
	mediaUrl(src: string): Promise<string>;
	/** Web addresses the reader chose to load: Streamdown draws a reply anew when it finishes, and the choice outlives that. */
	asked: Set<string>;
}

export const ReplyFilesContext = createContext<ReplyFiles | null>(null);

/** A fresh reader per reply, so a later reply naming the same file shows the file as it is now (review 2572 W3). */
export function useReplyFiles(projectId: string, taskId: string): ReplyFiles {
	return useMemo(() => {
		const reads = new Map<string, Promise<string | null>>();
		return {
			asked: new Set(),
			readImage(src) {
				let read = reads.get(src);
				if (read) return read;
				if (reads.size >= MAX_IMAGES_PER_REPLY) return Promise.resolve(null);
				read = api.request
					.readHarnessImage({ projectId, taskId, src })
					.then((result) => result.dataUrl)
					.catch(() => null);
				reads.set(src, read);
				return read;
			},
			mediaUrl: (src) =>
				api.request.getHarnessMediaUrl({ projectId, taskId, src }).then((result) => {
					if (!result) throw new Error("Not a playable file in this task's worktree");
					return result.url;
				}),
		};
	}, [projectId, taskId]);
}
