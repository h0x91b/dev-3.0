import { type RefObject, useEffect } from "react";
import type { HarnessDiscussion } from "../../shared/harness-discussions";
import { discussionUnread, markDiscussionSeen } from "./discussion-store";

/** Reads a thread once `answer`, its newest agent message, is on screen in a focused window.
 * `redraw` follows a read that changed something; `shown` is what else can replace the node. */
export function useReadWhenSeen(answer: RefObject<HTMLElement | null>, projectId: string, taskId: string, discussion: HarnessDiscussion | undefined, redraw?: () => void, shown?: unknown): void {
	useEffect(() => {
		const node = answer.current;
		if (!discussion || !node) return;
		let seen = false;
		const mark = () => {
			// The mark counts in every browser: a window nobody looks at reads nothing.
			if (!seen || !document.hasFocus()) return;
			const unread = discussionUnread(taskId, discussion);
			markDiscussionSeen(projectId, taskId, discussion);
			if (unread) redraw?.();
		};
		const observer = new IntersectionObserver((changes) => {
			seen = changes[changes.length - 1].isIntersecting;
			mark();
		});
		observer.observe(node);
		window.addEventListener("focus", mark);
		return () => {
			observer.disconnect();
			window.removeEventListener("focus", mark);
		};
	}, [projectId, taskId, discussion, shown]);
}
