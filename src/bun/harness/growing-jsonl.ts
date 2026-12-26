/**
 * Reads a JSONL file that only ever grows, and parses each of its lines once per process. The next read takes the bytes
 * after the last whole line alone. A file that was cut, rewritten or put in place of another is read from the start.
 */
import { type BigIntStats, closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { traceBlocking } from "../stall-breadcrumbs";

interface ReadFile<T> {
	inode: bigint;
	/** Whole file when last read; the same size with another `modified` was written over. */
	size: number;
	modified: bigint;
	/** Bytes parsed for good: up to the end of the last whole line. */
	parsed: number;
	/** The last of those bytes: others in their place mean another content. */
	tail: Buffer;
	records: T[];
	/** The last line while no line break ends it. It may still be half written, so it is parsed again when the file grows. */
	open: T | null;
}

const TAIL_BYTES = 256;
/** File bytes whose records stay in memory, over all files; the least recently read ones go first. */
const KEPT_BYTES = 64 * 1024 * 1024;
const files = new Map<string, ReadFile<unknown>>();
let keptBytes = 0;

function forget(path: string): void {
	const file = files.get(path);
	if (!file) return;
	files.delete(path);
	keptBytes -= file.size;
}

function keep(path: string, file: ReadFile<unknown>): void {
	files.set(path, file);
	keptBytes += file.size;
	for (const oldest of files.keys()) {
		if (keptBytes <= KEPT_BYTES) return;
		forget(oldest);
	}
}

function parse<T>(text: string, isRecord: (value: unknown) => value is T): T | null {
	if (!text.trim()) return null;
	try {
		const value: unknown = JSON.parse(text);
		return isRecord(value) ? value : null;
	} catch {
		// A line torn by a crash, or not finished yet.
		return null;
	}
}

/** The bytes from `from` to `to`, or null when the file got shorter meanwhile. */
function bytesOf(fd: number, from: number, to: number): Buffer | null {
	const bytes = Buffer.allocUnsafe(to - from);
	for (let done = 0; done < bytes.length; ) {
		const count = readSync(fd, bytes, done, bytes.length - done, from + done);
		if (!count) return null;
		done += count;
	}
	return bytes;
}

/** What `known` misses of the file, or null when the file is not a longer `known`. */
function grownBytes(fd: number, known: ReadFile<unknown> | undefined, stat: BigIntStats): Buffer | null {
	const size = Number(stat.size);
	if (!known || known.inode !== stat.ino || size <= known.size) return null;
	const from = known.parsed - known.tail.length;
	const bytes = bytesOf(fd, from, size);
	return bytes?.subarray(0, known.tail.length).equals(known.tail) ? bytes.subarray(known.tail.length) : null;
}

/** Every record of the file, in order; none when there is no file. The array is the caller's, its records are shared: never change one. */
export function readGrowingJsonl<T>(path: string, isRecord: (value: unknown) => value is T): T[] {
	return traceBlocking("harness log read", () => readRecords(path, isRecord));
}

function readRecords<T>(path: string, isRecord: (value: unknown) => value is T): T[] {
	let fd: number;
	try {
		fd = openSync(path, "r");
	} catch (error) {
		const { code } = error as NodeJS.ErrnoException;
		if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
		forget(path);
		return [];
	}
	try {
		const stat = fstatSync(fd, { bigint: true });
		const known = files.get(path) as ReadFile<T> | undefined;
		let file: ReadFile<T>;
		if (known && known.inode === stat.ino && known.size === Number(stat.size) && known.modified === stat.mtimeNs) file = known;
		else {
			const grown = grownBytes(fd, known, stat);
			const bytes = grown ?? readFileSync(fd);
			const start = grown && known ? known.parsed : 0;
			const records = grown && known ? known.records : [];
			const whole = bytes.lastIndexOf(0x0a) + 1;
			for (const line of bytes.toString("utf8", 0, whole).split("\n")) {
				const record = parse(line, isRecord);
				if (record) records.push(record);
			}
			file = {
				inode: stat.ino,
				size: start + bytes.length,
				modified: stat.mtimeNs,
				parsed: start + whole,
				tail: whole ? Buffer.from(bytes.subarray(Math.max(0, whole - TAIL_BYTES), whole)) : grown && known ? known.tail : Buffer.alloc(0),
				records,
				open: parse(bytes.toString("utf8", whole), isRecord),
			};
		}
		forget(path);
		keep(path, file);
		return file.open === null ? file.records.slice() : [...file.records, file.open];
	} finally {
		closeSync(fd);
	}
}
