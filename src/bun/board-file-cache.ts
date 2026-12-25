import { statfsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Task } from "../shared/types";
import { atomicWriteFile } from "./atomic-write";
import { draftFromClone } from "./clone-draft";
import { createLogger } from "./logger";
import { traceBlocking, traceJob } from "./stall-breadcrumbs";

const log = createLogger("board-file-cache");

/**
 * The parsed `tasks.json` of each board, kept between task changes. Other processes write the same file, so an entry
 * is only a guess about the disk until {@link readBoard} proves it, and its tasks are deep-frozen because every reader
 * and mutator gets these very objects. See `decisions/2026/12/24/parsed-board-kept-in-memory.md`.
 */
interface CachedBoard {
	identity: FileIdentity;
	/** The file as parsed and backfilled. Deep-frozen: a caller that writes to a task throws instead of changing it for all. */
	tasks: readonly Task[];
	/** Backfills present in `tasks` but not yet in the file: a mutator must persist them. */
	pending: readonly string[];
	/** The file's exact content. */
	bytes: Buffer;
	/** Task `i` is `bytes[starts[i] .. starts[i + 1] - 1)`. Null when the file is not compact JSON or lacks a backfilled field. */
	starts: readonly number[] | null;
	/** The identity alone proves the content. Until then the bytes on disk are compared too. */
	settled: boolean;
}

interface FileIdentity {
	dev: bigint;
	ino: bigint;
	size: bigint;
	mtimeNs: bigint;
	ctimeNs: bigint;
}

export interface BoardRead {
	/** Shared with every other reader and frozen. Copy a task to change it. */
	tasks: readonly Task[];
	pending: readonly string[];
}

/** Fills in fields older records lack, in place, and names the backfills the file should receive. */
export type NormalizeTasks = (tasks: Task[]) => string[];

const boards = new Map<string, CachedBoard>();
/** Boards on their way to disk: a read may meet the new file before the write that made it hears of its own rename. */
const arriving = new Map<string, CachedBoard>();

export function resetBoardCache(): void {
	boards.clear();
	arriving.clear();
}

/** Synchronous: it takes microseconds, and an asynchronous one costs a turn of a busy main loop under the board's lock. */
function identityOf(file: string): FileIdentity | null {
	try {
		const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
		return { dev, ino, size, mtimeNs, ctimeNs };
	} catch {
		return null;
	}
}

function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
	return a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.dev === b.dev;
}

/** The rename that put `temp` in place changed nothing but its ctime. */
function isSameFile(temp: FileIdentity, placed: FileIdentity): boolean {
	return temp.dev === placed.dev && temp.ino === placed.ino && temp.size === placed.size && temp.mtimeNs === placed.mtimeNs;
}

const NS_PER_MS = 1_000_000n;
const NS_PER_SECOND = 1_000_000_000n;

/**
 * APFS never hands out an inode number twice and stamps in nanoseconds, so there no two contents share an identity.
 * Its type number is not fixed, but every macOS dev3 runs on starts from an APFS volume.
 */
function stampsAreUnique(file: string): boolean {
	try {
		return process.platform === "darwin" && statfsSync(dirname(file)).type === statfsSync("/").type;
	} catch {
		return false;
	}
}

/**
 * Elsewhere a later write can repeat an identity, but only inside one tick of the filesystem clock (ext4 also reuses
 * the inode at once), so an identity proves the content only when the file was already older than a tick at `statAtMs`.
 * Linux ticks every 1-10 ms; a whole-second stamp may come from FAT or HFS+, which tick every 1-2 s.
 */
function isSettled(file: string, { mtimeNs, ctimeNs }: FileIdentity, statAtMs: number): boolean {
	if (stampsAreUnique(file)) return true;
	const newest = mtimeNs > ctimeNs ? mtimeNs : ctimeNs;
	const tickMs = newest % NS_PER_SECOND === 0n ? 2_500n : 50n;
	return BigInt(statAtMs) * NS_PER_MS - newest > tickMs * NS_PER_MS;
}

function deepFreeze(value: object): void {
	if (Object.isFrozen(value)) return;
	for (const key in value) {
		const child = (value as Record<string, unknown>)[key];
		if (typeof child === "object" && child !== null) deepFreeze(child);
	}
	Object.freeze(value);
}

async function provenBoard(file: string, compareBytes: boolean): Promise<CachedBoard | null> {
	const board = boards.get(file);
	const next = arriving.get(file);
	if (!board && !next) return null;
	const statAt = Date.now();
	const identity = identityOf(file);
	if (!identity) boards.delete(file);
	if (identity && next && !compareBytes && isSameFile(next.identity, identity) && stampsAreUnique(file)) return next;
	if (!board || !identity || !sameIdentity(board.identity, identity)) return null;
	if (board.settled && !compareBytes) return board;
	const onDisk = await readFile(file).catch(() => null);
	if (!onDisk?.equals(board.bytes)) return null;
	board.settled = isSettled(file, identity, statAt);
	return board;
}

/** A parse of the file: `tasks[head .. head + fresh)` came out of `bytes[start .. end)`, the rest was already known. */
interface ParsedBoard {
	tasks: Task[];
	fresh: number;
	start: number;
	end: number;
	/** Offsets of the known tasks before and after the fresh ones. */
	before: readonly number[];
	after: readonly number[];
}

function parseWhole(bytes: Buffer): ParsedBoard {
	const tasks = JSON.parse(bytes.toString("utf8")) as Task[];
	return { tasks, fresh: tasks.length, start: 1, end: bytes.length - 1, before: [], after: [] };
}

/**
 * Another process usually changes one task of thousands, so parse only what lies between the tasks whose bytes match
 * the content known before at the start and at the end. Null when that proves nothing; the whole file is parsed then.
 */
function parseDifference(bytes: Buffer, known: CachedBoard | undefined): ParsedBoard | null {
	const starts = known?.starts;
	if (!known || !starts || known.tasks.length === 0 || bytes[0] !== 0x5b || bytes[bytes.length - 1] !== 0x5d) return null;
	const { bytes: old, tasks } = known;
	const shift = bytes.length - old.length;
	const matches = (from: number, to: number, by: number) => to + by <= bytes.length && old.compare(bytes, from + by, to + by, from, to) === 0;
	// The last task never joins the head: it ends in `]`, not in the comma that starts the next one.
	let head = 0;
	while (head < tasks.length - 1 && matches(starts[head], starts[head + 1], 0)) head++;
	const start = starts[head];
	// A tail task counts together with the comma before it, which head and tail share when tasks were only removed.
	let tail = tasks.length;
	while (tail - 1 > head && starts[tail - 1] + shift >= start && matches(starts[tail - 1] - 1, starts[tail], shift)) tail--;
	const end = starts[tail] - 1 + shift;
	const removedOnly = end === start - 1 && tail < tasks.length;
	if (end <= start && !removedOnly) return null;
	try {
		const fresh = removedOnly ? [] : (JSON.parse(`[${bytes.toString("utf8", start, end)}]`) as Task[]);
		return {
			tasks: [...tasks.slice(0, head), ...fresh, ...tasks.slice(tail)],
			fresh: fresh.length,
			start,
			end,
			before: starts.slice(0, head),
			after: starts.slice(tail + 1).map((offset) => offset + shift),
		};
	} catch {
		return null;
	}
}

/** Where each task sits in `bytes`, or null unless every fresh one is there exactly as `JSON.stringify` writes it. */
function locate(bytes: Buffer, { tasks, fresh, start, end, before, after }: ParsedBoard): number[] | null {
	const starts = [...before, start];
	for (const task of tasks.slice(before.length, before.length + fresh)) {
		const from = starts[starts.length - 1];
		const json = Buffer.from(JSON.stringify(task));
		if (!json.equals(bytes.subarray(from, from + json.length))) return null;
		starts.push(from + json.length + 1);
	}
	return starts[starts.length - 1] === end + 1 ? [...starts, ...after] : null;
}

/**
 * The board at `file`: from memory while the file is provably the one last read or written here, else parsed afresh.
 * Throws what reading or parsing throws. `compareBytes` accepts no proof but the content itself.
 */
export async function readBoard(file: string, normalize: NormalizeTasks, compareBytes = false): Promise<BoardRead> {
	const cached = await provenBoard(file, compareBytes);
	if (cached) return { tasks: cached.tasks, pending: cached.pending };

	log.debug("Loading tasks", { file });
	const replaced = boards.get(file);
	const statAt = Date.now();
	const before = identityOf(file);
	const bytes = await readFile(file);
	const after = identityOf(file);
	const parsed = traceBlocking("board parse", () => parseDifference(bytes, replaced) ?? parseWhole(bytes));
	const { tasks } = parsed;
	const pending = normalize(tasks);
	// After the backfill, so a task that gained a field counts as changed and the next write stores it.
	const starts = locate(bytes, parsed);
	tasks.forEach(deepFreeze);
	const wholeFile = before && after && sameIdentity(before, after) && Number(before.size) === bytes.length;
	// A write that finished during this read has cached a newer board; keep that one.
	if (wholeFile && boards.get(file) === replaced) {
		boards.set(file, { identity: before, tasks, pending, bytes, starts, settled: isSettled(file, before, statAt) });
	}
	return { tasks, pending };
}

/** Same fields holding the same values. A cached task and its nested values are frozen, so the same reference is the same content. */
function sameFields(task: Task, cached: Task): boolean {
	if (task === cached) return true;
	const a = task as unknown as Record<string, unknown>;
	const b = cached as unknown as Record<string, unknown>;
	let count = 0;
	for (const key in a) {
		if (a[key] !== b[key]) return false;
		count++;
	}
	for (const _key in b) count--;
	return count === 0;
}

/** The board as it will be stored: `tasks` as JSON keeps them, backfilled, sharing every task that did not change. */
function storedBoard(tasks: readonly Task[], previous: CachedBoard | undefined, normalize: NormalizeTasks) {
	let byId: Map<string, number> | undefined;
	const indexOf = (task: Task, i: number) => {
		if (previous?.tasks[i]?.id === task.id) return i;
		byId ??= new Map(previous?.tasks.map((known, index) => [known.id, index]));
		return byId.get(task.id);
	};
	const sources = tasks.map((task, i) => {
		const index = indexOf(task, i);
		return index !== undefined && previous && sameFields(task, previous.tasks[index]) ? index : null;
	});
	// A changed task goes through JSON, so the cache holds what the file holds and never an object the caller still owns.
	const stored = tasks.map((task, i) => (sources[i] === null ? (JSON.parse(JSON.stringify(task)) as Task) : (previous as CachedBoard).tasks[sources[i]]));
	normalize(stored);
	return { stored, sources };
}

/** The bytes of `JSON.stringify(stored)`, copying the known bytes of every task that came from `previous`. */
function encodeBoard(stored: readonly Task[], sources: readonly (number | null)[], previous: CachedBoard | undefined) {
	const known = previous?.starts;
	const starts = [1];
	const chunks: { at: number; chunk: Uint8Array }[] = [];
	for (let i = 0; i < stored.length; ) {
		const at = starts[i];
		const source = sources[i];
		if (!known || source === null) {
			const chunk = Buffer.from(JSON.stringify(stored[i++]));
			chunks.push({ at, chunk });
			starts.push(at + chunk.length + 1);
			continue;
		}
		// Neighbours that stayed neighbours are copied together, the commas between them included.
		let last = source;
		for (i++; i < stored.length && sources[i] === last + 1; i++) starts.push(at + known[++last] - known[source]);
		starts.push(at + known[last + 1] - known[source]);
		chunks.push({ at, chunk: previous.bytes.subarray(known[source], known[last + 1] - 1) });
	}
	const bytes = Buffer.allocUnsafe(Math.max(2, starts[stored.length]));
	bytes[0] = 0x5b; // [
	for (const { at, chunk } of chunks) {
		bytes.set(chunk, at);
		bytes[at + chunk.length] = 0x2c; // ,
	}
	bytes[bytes.length - 1] = 0x5d; // ]
	return { bytes, starts };
}

/** Whether `file` is, right now, the very file whose bytes `board` holds. Only an identity that never repeats says so. */
function stillHolds(file: string, board: CachedBoard): boolean {
	const identity = board.settled && stampsAreUnique(file) ? identityOf(file) : null;
	return identity !== null && sameIdentity(board.identity, identity);
}

/**
 * Atomically replaces `file` with `tasks` as compact JSON and keeps them cached. The caller holds the file's lock. On APFS
 * only the part from the first changed task on reaches the disk (decisions/2026/12/25/board-writes-clone-the-file.md).
 */
export async function writeBoard(file: string, tasks: readonly Task[], normalize: NormalizeTasks): Promise<void> {
	const previous = boards.get(file);
	const { stored, bytes, starts, sources } = traceBlocking("board encode", () => {
		const next = storedBoard(tasks, previous, normalize);
		return { ...next, ...encodeBoard(next.stored, next.sources, previous) };
	});
	for (let i = 0; i < stored.length; i++) if (sources[i] === null) deepFreeze(stored[i]);
	const board = { tasks: stored, pending: [], bytes, starts };
	let written: FileIdentity | null = null;
	try {
		await traceJob("board write", () => atomicWriteFile(file, bytes, {
			draft: async (temp) => !!previous && draftFromClone(file, temp, previous.bytes, bytes, () => stillHolds(file, previous)),
			beforeRename: (temp) => {
				written = identityOf(temp);
				if (written) arriving.set(file, { ...board, identity: written, settled: false });
			},
		}));
	} finally {
		arriving.delete(file);
	}
	const identity = identityOf(file);
	if (!identity || Number(identity.size) !== bytes.length) {
		boards.delete(file);
		return;
	}
	// Whoever replaced the file between our rename and this stat is caught by the inode, or else by its bytes.
	const ours = written !== null && isSameFile(written, identity) && stampsAreUnique(file);
	boards.set(file, { ...board, identity, settled: ours });
}
