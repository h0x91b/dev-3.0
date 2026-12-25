/**
 * The daily pass over the pictures of closed tasks' dev3 Agent chats. Each chat is worked on under its run lock, and the
 * files go under the board's lock, on the task as read there: a task reopened meanwhile keeps everything.
 * decisions/2026/12/25/closed-chat-images-go-after-30-days.md
 */
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, statSync, unlinkSync } from "node:fs";
import { readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { chatImagesRemoveAt, daysAfterClose, taskClosedAt } from "../shared/chat-image-retention";
import type { Project, Task } from "../shared/types";
import { taskSharedMedia } from "../shared/types";
import { type ChatImageFile, chatFolders, chatImageFiles, chatSessionFiles } from "./chat-image-files";
import { acquireRunLock, type RunLock } from "./harness/lock";
import { recordRemovedImages, type RemovedImage } from "./harness/removed-images";
import { inlineImagesIn, slimClosedSession } from "./harness/stored-images";

export interface ChatImageRetentionDeps {
	loadProjects(): Promise<Project[]>;
	loadTasks(project: Project): Promise<Task[]>;
	/** Reads the task under the board's lock; the pass never changes the record. */
	updateTaskWith<T>(project: Project, taskId: string, mutator: (task: Task) => { updates: Partial<Task>; result: T }): Promise<{ task: Task; result: T }>;
	/** `<project data>/harness/<task id>`. */
	taskDir(project: Project, taskId: string): string;
	now(): number;
	/** This machine's first run (rollout grace). */
	startedAt: number;
	freeBytes?: (dir: string) => Promise<number>;
	unlink?: (path: string) => void;
}

export interface ChatImageRetentionResult {
	removed: number;
	freedBytes: number;
	failed: number;
	/** Chats left for another day: a turn runs there, or another task names one of their files. */
	skipped: number;
	/** Sessions whose images were still inside them, moved out in this run. */
	converted: number;
}

const freeBytesOf = async (dir: string): Promise<number> => {
	const { bavail, bsize } = await statfs(dir);
	return bavail * bsize;
};

/** Every place a board names a file of some chat: such a file stays, whoever's task it is on. */
function mentionedChatFiles(tasks: readonly Task[]): string {
	return tasks
		.flatMap((task) => [
			...taskSharedMedia(task).filter((item) => !item.removedAt).map((item) => item.storedPath),
			...(taskClosedAt(task) === null ? [task.description ?? "", task.overview ?? "", ...(task.notes ?? []).map((note) => note.content)] : []),
		])
		.filter((text) => text.includes("harness"))
		.join("\n");
}

class Pass {
	readonly result: ChatImageRetentionResult = { removed: 0, freedBytes: 0, failed: 0, skipped: 0, converted: 0 };

	constructor(
		private readonly deps: ChatImageRetentionDeps,
		private readonly now: number,
		private readonly mentioned: string,
	) {}

	isDue(task: Task): boolean {
		const at = chatImagesRemoveAt(task, this.deps.startedAt);
		return at !== null && at <= this.now;
	}

	private async stillDue(project: Project, task: Task): Promise<boolean> {
		return (await this.deps.updateTaskWith(project, task.id, (current) => ({ updates: {}, result: this.isDue(current) }))).result;
	}

	async chat(project: Project, task: Task, dir: string): Promise<void> {
		const inline = await this.sessionToConvert(dir);
		if (!inline && chatImageFiles(dir).length === 0) return;
		const acquired = acquireRunLock(dir, randomUUID());
		if (!acquired.ok) {
			this.result.skipped++;
			return;
		}
		try {
			if (!(await this.stillDue(project, task))) return;
			if (inline) await this.convert(dir, inline, acquired.lock);
			await this.remove(project, task, dir);
		} finally {
			acquired.lock.release();
		}
	}

	/** One session a run: a chat no turn opened since images got files of their own still holds them inside. */
	private async sessionToConvert(dir: string): Promise<{ dir: string; file: string; bytes: number } | null> {
		if (this.result.converted > 0) return null;
		for (const session of chatSessionFiles(dir)) {
			if (inlineImagesIn(await readFile(session.file)).count === 0) continue;
			const free = await (this.deps.freeBytes ?? freeBytesOf)(session.dir).catch(() => 0);
			if (free >= 2 * session.bytes) return session;
		}
		return null;
	}

	private async convert(chat: string, session: { dir: string; file: string; bytes: number }, lock: RunLock): Promise<void> {
		const stored = () => chatImageFiles(chat).reduce((sum, file) => sum + file.bytes, 0);
		const before = stored();
		if (!(await slimClosedSession(session.file, session.dir, () => !lock.touch()))) {
			this.result.failed++;
			return;
		}
		this.result.converted++;
		// The files it wrote are counted when they go.
		this.result.freedBytes += Math.max(0, session.bytes - statSync(session.file).size - (stored() - before));
	}

	private async remove(project: Project, task: Task, chat: string): Promise<void> {
		const files = chatImageFiles(chat).filter((file) => !this.mentioned.includes(file.name));
		// An image's name in the chat comes from its base64, which nobody can make again once the file is gone.
		const hashes = new Map<ChatImageFile, string>();
		for (const file of files) {
			if (file.kind !== "image") continue;
			const bytes = await readFile(join(file.folder, file.name)).catch(() => null);
			if (bytes) hashes.set(file, createHash("sha256").update(bytes.toString("base64")).digest("hex"));
		}
		await this.deps.updateTaskWith(project, task.id, (current) => {
			if (this.isDue(current)) this.removeNow(files, hashes, daysAfterClose(taskClosedAt(current) as number, this.now));
			return { updates: {}, result: null };
		});
	}

	/** The list first, then the files: whatever is cut short reads as removed or as still there. */
	private removeNow(files: readonly ChatImageFile[], hashes: ReadonlyMap<ChatImageFile, string>, days: number): void {
		const at = new Date(this.now).toISOString();
		for (const folder of new Set(files.map((file) => file.folder))) {
			const mine = files.filter((file) => file.folder === folder && (file.kind !== "image" || hashes.has(file)));
			const list = mine.filter((file) => file.kind !== "leftover").map((file): [string, RemovedImage] => [file.name, { at, days, ...(hashes.has(file) ? { data: hashes.get(file) } : {}) }]);
			try {
				if (!lstatSync(folder).isDirectory()) continue;
				if (list.length > 0) recordRemovedImages(folder, new Map(list));
			} catch {
				this.result.failed += mine.length;
				continue;
			}
			for (const file of mine) {
				try {
					(this.deps.unlink ?? unlinkSync)(join(folder, file.name));
					this.result.removed++;
					this.result.freedBytes += file.bytes;
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.result.failed++;
				}
			}
		}
	}
}

export async function runChatImageRetention(deps: ChatImageRetentionDeps): Promise<ChatImageRetentionResult> {
	const projects = await deps.loadProjects();
	const boards = await Promise.all(projects.map(async (project) => ({ project, tasks: await deps.loadTasks(project) })));
	const pass = new Pass(deps, deps.now(), mentionedChatFiles(boards.flatMap(({ tasks }) => tasks)));
	for (const { project, tasks } of boards) {
		for (const task of tasks) {
			if (!pass.isDue(task)) continue;
			for (const chat of chatFolders(deps.taskDir(project, task.id))) {
				// One odd chat never keeps the others waiting.
				await pass.chat(project, task, chat).catch(() => pass.result.failed++);
			}
		}
	}
	return pass.result;
}
