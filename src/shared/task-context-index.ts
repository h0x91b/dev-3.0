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
	return describeIdentity(statSync(file, { bigint: true }));
}

type FileStamp = Record<"dev" | "ino" | "size" | "mtimeNs" | "ctimeNs", bigint>;

function describeIdentity({ dev, ino, size, mtimeNs, ctimeNs }: FileStamp): string {
	return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`;
}

/** Room for the start of the index, which names the board file: the rest rarely changes between two saves. */
const INDEX_START = 256;

/** The index of `tasks`, still without the board file it belongs to: {@link stampTaskIndex} adds it before each write. */
export function taskIndexOf(tasks: readonly TaskIdentity[]): Buffer {
	const rows = JSON.stringify(tasks.map(({ id, seq, agentId }) => ({ id, seq, agentId })));
	return Buffer.from(`${" ".repeat(INDEX_START)}${rows}}`);
}

/** Names `source`, the board file the rows describe, in place. */
export function stampTaskIndex(index: Buffer, source: FileStamp): Buffer {
	index.write(`{"version":1,"source":${JSON.stringify(describeIdentity(source))},"rows":`.padEnd(INDEX_START), "latin1");
	return index;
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
