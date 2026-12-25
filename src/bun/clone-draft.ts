import { copyFile, open } from "node:fs/promises";
import { constants } from "node:fs";
import { createLogger } from "./logger";

const log = createLogger("clone-draft");

const BLOCK = 64 * 1024;
/** Below this a whole write costs next to nothing, and it is the simpler one. */
const WORTH_CLONING = 1024 * 1024;

/** How many leading bytes of `next` are those of `old`, in whole blocks. Compared, not deduced from what changed. */
function sharedStart(old: Uint8Array, next: Uint8Array): number {
	const end = Math.min(old.length, next.length);
	let at = 0;
	while (at + BLOCK <= end && Buffer.compare(old.subarray(at, at + BLOCK), next.subarray(at, at + BLOCK)) === 0) at += BLOCK;
	return at;
}

let refusalLogged = false;

/**
 * Fills `draft` with `next` by cloning `source`, which shares its blocks instead of writing them, and writing only from
 * the first difference on. `old` is the content the caller holds of `source`; `unchanged` proves that `source` still is
 * that very file, and it is asked both before the clone and after it. False means `draft` must not be used: write it whole.
 */
export async function draftFromClone(source: string, draft: string, old: Uint8Array, next: Uint8Array, unchanged: () => boolean): Promise<boolean> {
	const kept = sharedStart(old, next);
	if (kept < WORTH_CLONING || !unchanged()) return false;
	try {
		// Forced: a plain copy here would write more than the whole file.
		await copyFile(source, draft, constants.COPYFILE_FICLONE_FORCE);
		if (!unchanged()) return false;
		const file = await open(draft, "r+");
		try {
			if ((await file.stat()).size !== old.length) return false;
			for (let at = kept; at < next.length; ) {
				const { bytesWritten } = await file.write(next, at, next.length - at, at);
				if (bytesWritten === 0) return false;
				at += bytesWritten;
			}
			if (next.length < old.length) await file.truncate(next.length);
			return (await file.stat()).size === next.length;
		} finally {
			await file.close();
		}
	} catch (error) {
		if (!refusalLogged) log.warn("A file could not be cloned: it is written whole", { error: String(error) });
		refusalLogged = true;
		return false;
	}
}
