import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { tailLines } from "../shared/dev-server-log";

const NEWLINE = 0x0a;

export interface LogTailIo {
	openSync(path: string, flags: string): number;
	fstatSync(fd: number): { size: number };
	readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
	closeSync(fd: number): void;
}

const nodeIo: LogTailIo = { openSync, fstatSync, readSync, closeSync };

/**
 * The last `lines` lines of a file, read backwards from its end in `chunkBytes`
 * windows — an append-only log is never trimmed, so reading all of it would grow
 * without bound (and fail past the engine's max string length).
 */
export function readLogTail(path: string, lines: number, chunkBytes = 64 * 1024, io: LogTailIo = nodeIo): string {
	const fd = io.openSync(path, "r");
	try {
		const size = io.fstatSync(fd).size;
		const chunks: Uint8Array[] = [];
		let position = size;
		let newlines = 0;
		// One newline more than asked: the window then starts mid-line at worst, and
		// tailLines drops that partial (possibly split-UTF-8) head.
		while (position > 0 && newlines <= lines) {
			const length = Math.min(chunkBytes, position);
			position -= length;
			const chunk = new Uint8Array(length);
			const read = io.readSync(fd, chunk, 0, length, position);
			const filled = chunk.subarray(0, read);
			for (const byte of filled) if (byte === NEWLINE) newlines++;
			chunks.unshift(filled);
		}
		return tailLines(Buffer.concat(chunks).toString("utf8"), lines);
	} finally {
		io.closeSync(fd);
	}
}
