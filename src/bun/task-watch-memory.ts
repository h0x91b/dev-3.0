import { mkdir, readFile } from "node:fs/promises";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { DEV3_HOME } from "./paths";
import {
	applyWatchMemoryOp,
	parseWatchMemory,
	WatchMemoryError,
	watchedTargets,
	type WatchMemoryFile,
	type WatchMemoryOp,
	type WatchTargetKey,
	type WatchTargetMemory,
} from "../shared/task-watch-memory";

export { watchedTargets };

// New directory: older app versions never read it, nothing existing is moved.
const WATCH_MEMORY_DIR = `${DEV3_HOME}/task-watch`;

export function watchMemoryPath(parentTaskId: string): string {
	if (!/^[0-9a-zA-Z-]{8,64}$/.test(parentTaskId)) throw new WatchMemoryError(`Invalid parent task id "${parentTaskId}".`);
	return `${WATCH_MEMORY_DIR}/${parentTaskId}.json`;
}

async function readRaw(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

function corrupt(path: string, error: unknown): WatchMemoryError {
	const why = error instanceof Error ? error.message : String(error);
	return new WatchMemoryError(`${why} Nothing was changed; inspect or remove ${path} to start over.`);
}

/** The parent's memory, or null when it has none. Never writes — reading acknowledges nothing. */
export async function loadWatchMemory(parentTaskId: string): Promise<WatchMemoryFile | null> {
	const path = watchMemoryPath(parentTaskId);
	const text = await readRaw(path);
	if (text === null) return null;
	try {
		return parseWatchMemory(text, parentTaskId);
	} catch (error) {
		throw corrupt(path, error);
	}
}

export interface WatchMemoryMutation {
	record: WatchTargetMemory | null;
	changed: boolean;
	rev: number;
}

/**
 * Read-modify-write one op under the file lock. The op is re-applied to what is
 * on disk at that moment, so two agents editing different fields (or targets)
 * of the same parent both land.
 */
export async function mutateWatchMemory(
	parentTaskId: string,
	target: WatchTargetKey,
	op: WatchMemoryOp,
	nowMs: number = Date.now(),
	closed?: ReadonlySet<string>,
): Promise<WatchMemoryMutation> {
	const path = watchMemoryPath(parentTaskId);
	const mutation = await withFileLock(path, async () => {
		const text = await readRaw(path);
		let current: WatchMemoryFile | null = null;
		if (text !== null) {
			try {
				current = parseWatchMemory(text, parentTaskId);
			} catch (error) {
				throw corrupt(path, error);
			}
		}
		const result = applyWatchMemoryOp(current, parentTaskId, target, op, nowMs, closed);
		if (result.changed) {
			await mkdir(WATCH_MEMORY_DIR, { recursive: true });
			await atomicWriteFile(path, `${JSON.stringify(result.file, null, 2)}\n`);
		}
		return { record: result.record, changed: result.changed, rev: result.file.rev };
	});
	if (mutation.changed) notifyChanged(parentTaskId);
	return mutation;
}

type WatchMemoryListener = (parentTaskId: string) => void;
const listeners = new Set<WatchMemoryListener>();

/**
 * Fired in the app process after every mutation that changed the file, so a wake
 * timer can re-arm on a new nextCheck or snooze without polling. Returns an unsubscribe.
 */
export function onWatchMemoryChanged(listener: WatchMemoryListener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function notifyChanged(parentTaskId: string): void {
	for (const listener of listeners) {
		try {
			listener(parentTaskId);
		} catch {
			// A listener's failure must never fail the write that already landed.
		}
	}
}
