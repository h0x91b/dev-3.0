import { copyFile, open } from "node:fs/promises";
import { type BigIntStats, constants, fstatSync } from "node:fs";
import { createLogger } from "./logger";

const log = createLogger("clone-draft");

/** Below this a whole write costs next to nothing, and it is the simpler one. */
const WORTH_CLONING = 1024 * 1024;

/** A file's content from offset `at` to its end, in pieces made one by one as they are written. */
export interface Tail {
	at: number;
	/** Length of the finished file. */
	size: number;
	/** Each is valid only until the next is asked for. */
	pieces: Iterable<Uint8Array>;
}

/** Writes `tail` into the existing or new `file` and cuts off whatever stood behind its end. Answers the finished file, or null when
 * it was not `before` long. */
export async function writeTail(path: string, flags: "r+" | "w", { at, size, pieces }: Tail, before = 0): Promise<BigIntStats | null> {
	const file = await open(path, flags);
	try {
		// Asking an open file for its size is instant.
		if (flags === "r+" && fstatSync(file.fd).size !== before) return null;
		let end = at;
		for (const piece of pieces) {
			for (let done = 0; done < piece.length; ) {
				const { bytesWritten } = await file.write(piece, done, piece.length - done, end);
				if (bytesWritten === 0) throw new Error("The disk took none of the bytes");
				done += bytesWritten;
				end += bytesWritten;
			}
		}
		if (before > size) await file.truncate(size);
		const written = fstatSync(file.fd, { bigint: true });
		if (end !== size || Number(written.size) !== size) throw new Error("The file did not come out as long as its content");
		return written;
	} finally {
		// A clone is on a local APFS volume, where nothing is left to go wrong here, and waiting would cost a turn of a busy
		// main thread. Synchronously it is the most expensive call of all: 0.1-6 ms.
		const closed = file.close();
		if (flags === "w") await closed;
		else closed.catch((error) => log.warn("A finished file did not close", { error: String(error) }));
	}
}

let refusalLogged = false;

/**
 * Fills `draft` by cloning `source`, which shares its blocks instead of writing them, and writing only `tail`. The
 * caller vouches that the bytes of `source` before `tail.at` are those of the new content; `unchanged` proves that
 * `source` is the very file the caller holds, `sourceSize` long; it is asked after the clone, and as an identity never
 * comes back, that covers the time before it. Null means `draft` must not be used: write it whole.
 */
export async function draftFromClone(source: string, draft: string, sourceSize: number, tail: Tail, unchanged: () => Promise<boolean>): Promise<BigIntStats | null> {
	if (tail.at < WORTH_CLONING || tail.at > sourceSize) return null;
	try {
		// Forced: a plain copy here would write more than the whole file.
		await copyFile(source, draft, constants.COPYFILE_FICLONE_FORCE);
		return (await unchanged()) ? await writeTail(draft, "r+", tail, sourceSize) : null;
	} catch (error) {
		if (!refusalLogged) log.warn("A file could not be cloned: it is written whole", { error: String(error) });
		refusalLogged = true;
		return null;
	}
}
