/**
 * One append-only file per review thread, so a reply to the agent points at the thread instead of repeating it
 * (`decisions/2026/12/31/review-reply-current-exchange.md`). It sits in the task's `messages/`, like spilled messages.
 */

import { appendFile, mkdir, readFile } from "node:fs/promises";
import { renderReviewHistory, type ReviewComment } from "../shared/review";
import type { Project, Task } from "../shared/types";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { taskDir } from "./git";

/** Bring the thread's file up to date and return its path. Throws when it cannot be written. */
export async function saveReviewHistory(project: Project, task: Task, comment: ReviewComment): Promise<string> {
	const dir = `${taskDir(project, task)}/messages`;
	const path = `${dir}/review-${encodeURIComponent(comment.id)}.md`;
	const content = renderReviewHistory(comment);
	await mkdir(dir, { recursive: true });
	await withFileLock(path, async () => {
		const existing = await readFile(path, "utf8").catch((err: NodeJS.ErrnoException) => {
			if (err.code === "ENOENT") return "";
			throw err;
		});
		// Already this far or further: a later send wrote it.
		if (existing.startsWith(content)) return;
		if (content.startsWith(existing)) await appendFile(path, content.slice(existing.length), "utf8");
		// The root comment or its anchor changed under the thread.
		else await atomicWriteFile(path, content);
	});
	return path;
}
