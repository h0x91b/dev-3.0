import type { Handler } from "./shared";
import { loadTaskWatchSnapshot } from "../task-watch-snapshot";

export const taskWatchHandlers: Record<string, Handler> = {
	/** `dev3 task watch list`: read-only snapshot of what a parent task watches. */
	"taskWatch.snapshot": async (params) => {
		const parentRef = typeof params.parentTaskId === "string" ? params.parentTaskId.trim() : "";
		if (!parentRef) throw new Error("parentTaskId is required");
		return loadTaskWatchSnapshot({
			parentRef,
			projectId: typeof params.projectId === "string" && params.projectId ? params.projectId : undefined,
			includeClosed: params.includeClosed === true,
		});
	},
};
