import { createContext, useMemo } from "react";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import type { ChatMediaRequest } from "../../shared/reply-media";
import type { ReviewComment } from "../../shared/review";
import { type SharedImage, type SharedMediaLists, taskSharedMedia, type Task } from "../../shared/types";
import { api } from "../rpc";

/** The task's Media and review beside a chat: what a reply's pictures are matched with. */
export const TaskMediaContext = createContext<{ media: readonly SharedImage[]; review: readonly ReviewComment[] }>({ media: [], review: [] });

/** The value of `TaskMediaContext` for a task, the same until its files or comments change. */
export function useTaskMedia(task: SharedMediaLists | undefined, review: readonly ReviewComment[] | undefined) {
	return useMemo(() => ({ media: task ? taskSharedMedia(task) : [], review: review ?? [] }), [task?.sharedImages, task?.sharedVideos, task?.sharedAudio, task?.sharedModels, review]);
}

/** Comments on one stored file that nobody has closed yet, sent or not. */
export function openMediaComments(review: readonly ReviewComment[], mediaId: string | undefined): number {
	if (!mediaId) return 0;
	return review.filter(({ anchor, resolvedAt }) => {
		if (resolvedAt) return false;
		if (anchor.kind === "image-region" || anchor.kind === "video-time" || anchor.kind === "model-view") return anchor.imageId === mediaId;
		return anchor.kind === "media-compare" && (anchor.a.imageId === mediaId || anchor.b.imageId === mediaId);
	}).length;
}

/** What the media viewer is told when a chat opens it (`dev3:openImageViewer`). */
export interface OpenedFromChat {
	/** The chat's key (`harnessConversationKey`): comments on `mediaIds` go to it. */
	conversation: string;
	mediaIds: readonly string[];
	/** The moment a clip was at in the chat. */
	startAt?: { id: string; time: number };
}

interface Opening {
	projectId: string;
	/** The chat's key. */
	taskId: string;
	/** The block's files in the order the chat shows them; `at` is the one the user opened. */
	files: readonly ChatMediaRequest[];
	at: number;
	time?: number;
	trigger: HTMLElement;
	/** Only adds the files to a viewer still open on this task: they arrived after it. */
	late?: true;
}

/** The whole history with the block's files side by side at its end, so previous and next walk the block first. */
function viewerList(task: Task, ids: readonly (string | null)[]): SharedImage[] {
	const media = taskSharedMedia(task);
	const block = [...new Set(ids)].flatMap((id) => media.find((item) => item.id === id) ?? []);
	return [...media.filter((item) => !block.includes(item)), ...block];
}

/** Opens the task's media viewer on the stored copy of a file the chat shows. Resolves to the ids, null where there is no copy. */
export async function openReplyMedia({ projectId, taskId, files, at, time, trigger, late }: Opening): Promise<(string | null)[]> {
	const { task, ids } = await api.request.keepHarnessMedia({ projectId, taskId, items: [...files] });
	const id = ids[at];
	if (!id) return ids;
	const images = viewerList(task, ids);
	const from: OpenedFromChat = { conversation: taskId, mediaIds: ids.filter((each) => each !== null), ...(time !== undefined && { startAt: { id, time } }) };
	window.dispatchEvent(new CustomEvent("dev3:openImageViewer", { detail: { projectId, taskId: harnessOwnerTaskId(taskId), images, index: images.findIndex((item) => item.id === id), trigger, from, late } }));
	return ids;
}
