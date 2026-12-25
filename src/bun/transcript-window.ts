import { closeSync, fstatSync, openSync, readSync } from "node:fs";

/**
 * Reading an agent transcript without ever holding all of it.
 *
 * A long Codex session grows past 2 GiB, and Bun 1.3.14 does not throw when a
 * file decodes to more than JSC's 2^31-1 characters: `readFileSync(path, "utf-8")`
 * trips a release assertion and kills the whole process, from a Worker too.
 * Above the budget only the head and the tail are read, cut on line boundaries so
 * every JSONL record that survives is whole. The head keeps how the session
 * started (its metadata, the first request); the tail keeps where it stands now,
 * which is what a retelling renders. See
 * decisions/2026/12/13/read-oversized-transcripts-head-and-tail.md.
 */

/** Files up to this size are read whole; above it, a head + tail window of this size. */
export const TRANSCRIPT_READ_BUDGET_BYTES = 256 * 1024 * 1024;
/** Share of the window spent on the start of the session; the rest goes to its end. */
export const TRANSCRIPT_HEAD_SHARE = 0.2;

const NEWLINE = 0x0a;
const MIB = 1024 * 1024;

export interface TranscriptWindow {
	text: string;
	/** Size of the file when it was opened. */
	sizeBytes: number;
	/** Bytes of the middle that were not read; 0 when the file was read whole. */
	omittedBytes: number;
	headBytes: number;
	tailBytes: number;
}

function readExactly(fd: number, length: number, position: number): Buffer {
	const buffer = Buffer.allocUnsafe(length);
	let filled = 0;
	while (filled < length) {
		const read = readSync(fd, buffer, filled, length - filled, position + filled);
		if (read === 0) break;
		filled += read;
	}
	return filled === length ? buffer : buffer.subarray(0, filled);
}

/**
 * The transcript's text, whole when it fits `budgetBytes`, otherwise its first
 * `headShare` and last remaining part of that budget, each trimmed to whole lines.
 * Throws like `readFileSync` when the file cannot be opened.
 */
export function readTranscriptWindow(
	path: string,
	budgetBytes: number = TRANSCRIPT_READ_BUDGET_BYTES,
	headShare: number = TRANSCRIPT_HEAD_SHARE,
): TranscriptWindow {
	const fd = openSync(path, "r");
	try {
		// Size as of opening: a live session keeps appending, and the window must not
		// chase it. Bytes written after this point belong to the next read.
		const sizeBytes = fstatSync(fd).size;
		if (sizeBytes <= budgetBytes) {
			const whole = readExactly(fd, sizeBytes, 0);
			return { text: whole.toString("utf8"), sizeBytes, omittedBytes: 0, headBytes: whole.length, tailBytes: 0 };
		}

		const headBudget = Math.floor(budgetBytes * headShare);
		const tailBudget = budgetBytes - headBudget;

		const rawHead = readExactly(fd, headBudget, 0);
		const headEnd = rawHead.lastIndexOf(NEWLINE) + 1;
		const head = rawHead.subarray(0, headEnd);

		const tailStart = sizeBytes - tailBudget;
		const rawTail = readExactly(fd, tailBudget, tailStart);
		// The byte before the window may itself end a line; then nothing is partial.
		const startsOnLine = readExactly(fd, 1, tailStart - 1)[0] === NEWLINE;
		const firstBreak = startsOnLine ? -1 : rawTail.indexOf(NEWLINE);
		const tail = startsOnLine ? rawTail : firstBreak < 0 ? rawTail.subarray(rawTail.length) : rawTail.subarray(firstBreak + 1);

		return {
			text: head.toString("utf8") + tail.toString("utf8"),
			sizeBytes,
			omittedBytes: sizeBytes - head.length - tail.length,
			headBytes: head.length,
			tailBytes: tail.length,
		};
	} finally {
		closeSync(fd);
	}
}

/**
 * The whole transcript as text, in pieces of whole lines of about `pieceBytes`, so a
 * long session is never in memory at once. A line longer than that comes in one piece.
 */
export function* transcriptPieces(path: string, pieceBytes: number = 8 * MIB): Generator<string> {
	const fd = openSync(path, "r");
	try {
		let buffer = Buffer.allocUnsafe(Math.min(pieceBytes, fstatSync(fd).size + 1));
		let held = 0;
		for (;;) {
			const read = readSync(fd, buffer, held, buffer.length - held, null);
			const filled = held + read;
			if (read === 0) {
				if (filled > 0) yield buffer.toString("utf8", 0, filled);
				return;
			}
			const end = buffer.subarray(0, filled).lastIndexOf(NEWLINE) + 1;
			if (end > 0) yield buffer.toString("utf8", 0, end);
			buffer.copyWithin(0, end, filled);
			held = filled - end;
			if (held === buffer.length) buffer = Buffer.concat([buffer], buffer.length * 2);
		}
	} finally {
		closeSync(fd);
	}
}


function mib(bytes: number): string {
	return `${Math.round(bytes / MIB)} MB`;
}

/** The fidelity warning a windowed read leaves on the parsed conversation. */
export function transcriptWindowWarning(window: TranscriptWindow): string | null {
	if (window.omittedBytes <= 0) return null;
	return `Transcript is ${mib(window.sizeBytes)}: read its first ${mib(window.headBytes)} and last ${mib(window.tailBytes)}; ` +
		`the ${mib(window.omittedBytes)} between them were skipped.`;
}
