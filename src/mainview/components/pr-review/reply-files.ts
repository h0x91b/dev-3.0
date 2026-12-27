import { createContext, useMemo } from "react";
import { api } from "../../rpc";

/** At most this many distinct worktree images are read for one reply (review 2572 W4). */
export const MAX_IMAGES_PER_REPLY = 40;

/** One reply's worktree files: images read by the host, at most `MAX_IMAGES_PER_REPLY`, only for as long as the reply is shown. */
export interface ReplyFiles {
	readonly projectId: string;
	/** The chat's key (`harnessConversationKey`). */
	readonly taskId: string;
	/** `version` names the bytes shown (`src/shared/reply-media.ts`). */
	readImage(src: string): Promise<{ dataUrl: string; version?: string } | null>;
	/** A stream link for a video or audio file in the worktree; rejects for anything else. */
	mediaUrl(src: string): Promise<{ url: string; version?: string }>;
	/** Names a 3D model in the worktree; null for anything else. */
	findModel(src: string): Promise<{ version: string } | null>;
	/** Web addresses the reader chose to load: Streamdown draws a reply anew when it finishes, and the choice outlives that. */
	asked: Set<string>;
}

export const ReplyFilesContext = createContext<ReplyFiles | null>(null);

/** A fresh reader per reply, so a later reply naming the same file shows the file as it is now (review 2572 W3). */
export function useReplyFiles(projectId: string, taskId: string): ReplyFiles {
	return useMemo(() => {
		const reads = new Map<string, ReturnType<ReplyFiles["readImage"]>>();
		return {
			projectId,
			taskId,
			asked: new Set(),
			readImage(src) {
				let read = reads.get(src);
				if (read) return read;
				if (reads.size >= MAX_IMAGES_PER_REPLY) return Promise.resolve(null);
				read = api.request
					.readHarnessImage({ projectId, taskId, src })
					.then(({ dataUrl, version }) => (dataUrl ? { dataUrl, version } : null))
					.catch(() => null);
				reads.set(src, read);
				return read;
			},
			findModel: (src) => api.request.findHarnessModel({ projectId, taskId, src }).catch(() => null),
			mediaUrl: (src) =>
				api.request.getHarnessMediaUrl({ projectId, taskId, src }).then((result) => {
					if (!result) throw new Error("Not a playable file in this task's worktree");
					return result;
				}),
		};
	}, [projectId, taskId]);
}
