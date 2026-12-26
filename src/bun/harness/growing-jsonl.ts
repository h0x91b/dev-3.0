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
	records: readonly T[];
	/** The last line while no line break ends it. It may still be half written, so it is parsed again when the file grows. */
	open: T | null;
	/** What readers get, the same until the file changes: `records`, and `open` after them. */
	view: readonly T[];
	/** File bytes of the records kept, what the limit counts. */
	kept: number;
}

export interface GrowingOptions<T> {
	/** Judged whenever more was read: which records stay in memory. `from` is where the new ones start. Null: read the whole file again. */
	retain?: (records: readonly T[], from: number) => ((record: T) => boolean) | null;
	/** Bytes of records kept over all files. */
	limit?: number;
}

const TAIL_BYTES = 256;
/** File bytes whose records stay in memory, over all files; the least recently read ones go first, never the one just read. */
const KEPT_BYTES = 64 * 1024 * 1024;
const files = new Map<string, ReadFile<unknown>>();
let keptBytes = 0;
/** The file bytes of each parsed record. */
const lineBytes = new WeakMap<object, number>();

function forget(path: string): void {
	const file = files.get(path);
	if (!file) return;
	files.delete(path);
	keptBytes -= file.kept;
}

function keep(path: string, file: ReadFile<unknown>, limit: number): void {
	files.set(path, file);
	keptBytes += file.kept;
	for (const oldest of files.keys()) {
		if (keptBytes <= limit || oldest === path) return;
		forget(oldest);
	}
}

function parse<T extends object>(text: string, isRecord: (value: unknown) => value is T): T | null {
	if (!text.trim()) return null;
	try {
		const value: unknown = JSON.parse(text);
		if (!isRecord(value)) return null;
		lineBytes.set(value, Buffer.byteLength(text) + 1);
		return value;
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

/** `known` with `bytes` after it, or the file of `bytes` alone; null when `retain` wants the whole file again. */
function readOn<T extends object>(known: ReadFile<T> | undefined, bytes: Buffer, stat: BigIntStats, isRecord: (value: unknown) => value is T, retain: GrowingOptions<T>["retain"]): ReadFile<T> | null {
	const start = known?.parsed ?? 0;
	const whole = bytes.lastIndexOf(0x0a) + 1;
	const added: T[] = [];
	for (const line of bytes.toString("utf8", 0, whole).split("\n")) {
		const record = parse(line, isRecord);
		if (record) added.push(record);
	}
	const all = known ? known.records.concat(added) : added;
	const stays = retain?.(all, known?.records.length ?? 0);
	if (stays === null && known) return null;
	const records = stays ? all.filter(stays) : all;
	const open = parse(bytes.toString("utf8", whole), isRecord);
	const view = open === null ? records : [...records, open];
	return {
		inode: stat.ino,
		size: start + bytes.length,
		modified: stat.mtimeNs,
		parsed: start + whole,
		tail: whole ? Buffer.from(bytes.subarray(Math.max(0, whole - TAIL_BYTES), whole)) : (known?.tail ?? Buffer.alloc(0)),
		records,
		open,
		view,
		kept: view.reduce((sum, record) => sum + (lineBytes.get(record) ?? 0), 0),
	};
}

/**
 * Every record of the file, in order; none when there is no file. The array is shared, the same while the file is
 * unchanged, and so are its records: change neither.
 */
export function readGrowingJsonl<T extends object>(path: string, isRecord: (value: unknown) => value is T, options: GrowingOptions<T> = {}): readonly T[] {
	return traceBlocking("harness log read", () => readRecords(path, isRecord, options));
}

function readRecords<T extends object>(path: string, isRecord: (value: unknown) => value is T, { retain, limit = KEPT_BYTES }: GrowingOptions<T>): readonly T[] {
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
		let file: ReadFile<T> | null = null;
		if (known && known.inode === stat.ino && known.size === Number(stat.size) && known.modified === stat.mtimeNs) file = known;
		else {
			const grown = grownBytes(fd, known, stat);
			if (grown) file = readOn(known, grown, stat, isRecord, retain);
		}
		// A read from the start never asks for another one.
		file ??= readOn(undefined, readFileSync(fd), stat, isRecord, retain) as ReadFile<T>;
		forget(path);
		keep(path, file, limit);
		return file.view;
	} finally {
		closeSync(fd);
	}
}
