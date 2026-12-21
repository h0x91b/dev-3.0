import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { Task } from "./types";

export type TaskIdentity = Pick<Task, "id"> & Partial<Pick<Task, "seq" | "agentId">>;

export function taskIndexPath(file: string): string {
	return `${dirname(file)}/task-context.json`;
}

// As in data.ts, atomic replacement changes the inode even for a same-size save.
// Include ctime for in-place edits and the device for copied boards.
export function taskFileIdentity(file: string): string {
	const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
	return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
}

export function serializeTaskIndex(file: string, tasks: TaskIdentity[]): string {
	return JSON.stringify({
		version: 1,
		source: taskFileIdentity(file),
		rows: tasks.map(({ id, seq, agentId }) => ({ id, seq, agentId })),
	});
}

export function readTaskIndex(file: string, source: string): TaskIdentity[] | null {
	try {
		const index = JSON.parse(readFileSync(taskIndexPath(file), "utf8"));
		if (index.version !== 1 || index.source !== source || !Array.isArray(index.rows)) return null;
		for (const row of index.rows) {
			if (typeof row.id !== "string" || (row.seq != null && typeof row.seq !== "number")
				|| (row.agentId != null && typeof row.agentId !== "string")) return null;
		}
		return index.rows;
	} catch {
		return null;
	}
}
