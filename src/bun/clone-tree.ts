import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";

/** About 10 ms of clonefile(2) on a free machine. */
export const MAX_ENTRIES_PER_CLONE = 1_000;

/** Whether `dir` holds at most `limit` entries, its folders' included. Stops counting beyond that. */
function fits(dir: string, limit: number): boolean {
	let left = limit;
	const open = [dir];
	for (let at = open.pop(); at !== undefined; at = open.pop()) {
		const entries = readdirSync(at, { withFileTypes: true });
		left -= entries.length;
		if (left < 0) return false;
		for (const entry of entries) if (entry.isDirectory()) open.push(`${at}/${entry.name}`);
	}
	return true;
}

type Clone = (src: string, dst: string) => void;

/**
 * Clones the folder `src` as `dst`, which must not exist. `dst` appears only when it is complete: an app that is killed
 * halfway leaves a draft beside it, which the next try removes, and never a folder that a setup script takes for whole.
 */
export function cloneFolder(src: string, dst: string, clone: Clone, limit = MAX_ENTRIES_PER_CLONE): void {
	const draft = `${dst}.dev3-draft`;
	rmSync(draft, { recursive: true, force: true });
	try {
		cloneInParts(src, draft, clone, limit);
		renameSync(draft, dst);
	} catch (error) {
		rmSync(draft, { recursive: true, force: true });
		throw error;
	}
}

/**
 * Clones a tree in parts. One clonefile(2) of a whole `node_modules` is one APFS transaction, and every rename and new
 * file on the volume waits for it, on the app's main thread too: a worker thread of its own does not help.
 * See decisions/2026/12/26/clone-in-parts.md. `clone` must not follow a link and throws when it fails.
 */
function cloneInParts(src: string, dst: string, clone: Clone, limit: number): void {
	const { mode } = statSync(src);
	mkdirSync(dst, { mode: 0o700 });
	for (const entry of readdirSync(src, { withFileTypes: true })) {
		const [from, to] = [`${src}/${entry.name}`, `${dst}/${entry.name}`];
		if (entry.isDirectory() && !fits(from, limit)) cloneInParts(from, to, clone, limit);
		else clone(from, to);
	}
	chmodSync(dst, mode & 0o7777);
}
