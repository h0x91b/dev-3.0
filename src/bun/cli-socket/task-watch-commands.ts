import type { Handler } from "./shared";
import { loadAnnotatedWatchSnapshot } from "../task-watch-memory-service";

export const taskWatchHandlers: Record<string, Handler> = {
	/** `dev3 task watch list`: read-only snapshot of what a parent task watches, with its memory overlaid. */
	"taskWatch.snapshot": async (params) => {
		const parentRef = typeof params.parentTaskId === "string" ? params.parentTaskId.trim() : "";
		if (!parentRef) throw new Error("parentTaskId is required");
		const includeClosed = params.includeClosed === true;
		return loadAnnotatedWatchSnapshot({
			parentRef,
			projectId: typeof params.projectId === "string" && params.projectId ? params.projectId : undefined,
			includeClosed,
			// `--all` shows everything: closed children and the ones this parent muted.
			includeMuted: includeClosed,
		});
	},
};
