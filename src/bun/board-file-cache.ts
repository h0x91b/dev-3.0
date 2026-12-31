import { readFile, stat, statfs } from "node:fs/promises";
import { dirname } from "node:path";
import type { Task } from "../shared/types";
import { atomicWriteFile } from "./atomic-write";
import { draftFromClone, writeTail, type Tail } from "./clone-draft";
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
	/** Each task as `JSON.stringify` writes it. A task that stays keeps its very piece, so nothing copies the whole board. */
	pieces: readonly Uint8Array[];
	/** The file is compact JSON made of exactly `pieces`. False for a pretty-printed one, or one that lacks a backfilled field. */
	exact: boolean;
	/** The identity alone proves the content. Until then the bytes on disk are compared too. */
	settled: boolean;
}

export interface FileIdentity {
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
/** Boards being parsed: whoever asks for the same file meanwhile waits for that parse instead of making another. */
const parsing = new Map<string, { identity: FileIdentity; read: Promise<BoardRead> }>();

export function resetBoardCache(): void {
	boards.clear();
	arriving.clear();
	parsing.clear();
	uniqueStamps.clear();
}

/** The tasks last read or written here, whether or not the file still holds them. */
export function tasksInMemory(file: string): readonly Task[] | undefined {
	return boards.get(file)?.tasks;
}

/** A large board is worked through in parts of about this size, and the main thread serves others in between. */
const PART_BYTES = 1024 * 1024;
const letOthersRun = () => new Promise<void>((resolve) => setImmediate(resolve));

async function identityOf(file: string): Promise<FileIdentity | null> {
	try {
		const { dev, ino, size, mtimeNs, ctimeNs } = await stat(file, { bigint: true });
		if (process.platform === "darwin" && !uniqueStamps.has(dev)) await checkVolume(file, dev);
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
async function checkVolume(file: string, dev: bigint): Promise<void> {
	try {
		const [folder, root] = await Promise.all([statfs(dirname(file)), statfs("/")]);
		uniqueStamps.set(dev, folder.type === root.type);
	} catch {
		// Fall back to comparing bytes until the volume can be identified.
	}
}

function stampsAreUnique({ dev }: FileIdentity): boolean {
	return uniqueStamps.get(dev) === true;
}
/** By volume: asking takes two system calls, and one change of a task would ask five times. */
const uniqueStamps = new Map<bigint, boolean>();

/**
 * Elsewhere a later write can repeat an identity, but only inside one tick of the filesystem clock (ext4 also reuses
 * the inode at once), so an identity proves the content only when the file was already older than a tick at `statAtMs`.
 * Linux ticks every 1-10 ms; a whole-second stamp may come from FAT or HFS+, which tick every 1-2 s.
 */
function isSettled(identity: FileIdentity, statAtMs: number): boolean {
	const { mtimeNs, ctimeNs } = identity;
	if (stampsAreUnique(identity)) return true;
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
	const identity = await identityOf(file);
	if (!identity && boards.get(file) === board) boards.delete(file);
	if (identity && next && !compareBytes && isSameFile(next.identity, identity) && stampsAreUnique(identity)) return next;
	if (!board || !identity || !sameIdentity(board.identity, identity)) return null;
	if (board.settled && !compareBytes) return board;
	const onDisk = await readFile(file).catch(() => null);
	if (!onDisk || !holds(onDisk, board)) return null;
	board.settled = isSettled(identity, statAt);
	return board;
}

/** Length of the compact JSON array made of `pieces`. */
function sizeOf(pieces: readonly Uint8Array[]): number {
	let size = pieces.length === 0 ? 2 : pieces.length + 1;
	for (const { length } of pieces) size += length;
	return size;
}

const COMMA = 0x2c;
const OPEN = 0x5b;
const CLOSE = 0x5d;

function hasPiece(bytes: Buffer, at: number, piece: Uint8Array): boolean {
	return at + piece.length <= bytes.length && bytes.compare(piece, 0, piece.length, at, at + piece.length) === 0;
}

function holds(bytes: Buffer, { pieces, exact }: CachedBoard): boolean {
	if (!exact || bytes.length !== sizeOf(pieces) || bytes[0] !== OPEN) return false;
	let at = 1;
	for (const piece of pieces) {
		if (!hasPiece(bytes, at, piece)) return false;
		at += piece.length + 1;
		if (bytes[at - 1] !== (at === bytes.length ? CLOSE : COMMA)) return false;
	}
	return pieces.length > 0 || bytes[1] === CLOSE;
}

/** What of a file has to be parsed: `bytes[start .. end)`, between `head` and `tail` tasks known from before. */
interface Unknown {
	head: number;
	tail: number;
	start: number;
	end: number;
}

/**
 * Another process usually changes one task of thousands, so only what lies between the tasks whose bytes match the
 * content known before at the start and at the end needs a parse. Null when that proves nothing.
 */
function difference(bytes: Buffer, known: CachedBoard | undefined): Unknown | null {
	if (!known?.exact || known.pieces.length === 0 || bytes[0] !== OPEN || bytes[bytes.length - 1] !== CLOSE) return null;
	const { pieces } = known;
	// The last task never joins the head: it ends in `]`, not in the comma that starts the next one.
	let head = 0;
	let start = 1;
	while (head < pieces.length - 1 && hasPiece(bytes, start, pieces[head]) && bytes[start + pieces[head].length] === COMMA) start += pieces[head++].length + 1;
	// A tail task counts together with the comma before it, which head and tail share when tasks were only removed.
	let tail = 0;
	let end = bytes.length - 1;
	while (pieces.length - tail - 1 > head) {
		const piece = pieces[pieces.length - tail - 1];
		const at = end - piece.length;
		if (at < start || bytes[at - 1] !== COMMA || !hasPiece(bytes, at, piece)) break;
		end = at - 1;
		tail++;
	}
	const removedOnly = end === start - 1 && tail > 0;
	return end > start || removedOnly ? { head, tail, start, end } : null;
}

/** Where a task that begins after `from` starts, as far as its first two fields tell. */
function nextTask(bytes: Buffer, from: number, end: number): number {
	const edge = '},{"id":"';
	const uuid = 36;
	for (let at = bytes.indexOf(edge, from); at !== -1 && at < end; at = bytes.indexOf(edge, at + 1)) {
		if (bytes.toString("latin1", at + edge.length + uuid, at + edge.length + uuid + 8) === '","seq":') return at + 2;
	}
	return end + 1;
}

/**
 * Parses a list of tasks part by part. A cut at a wrong place is harmless: two texts that are each a valid list are,
 * joined by the comma between them, the same list as the whole, and if either is not valid the rest is parsed at once.
 */
async function parseTasks(bytes: Buffer, start: number, end: number): Promise<Task[]> {
	const tasks: Task[] = [];
	for (let at = start; at < end; ) {
		const next = at + PART_BYTES < end ? nextTask(bytes, at + PART_BYTES, end) : end + 1;
		const parse = (to: number) => traceBlocking("board parse", () => JSON.parse(`[${bytes.toString("utf8", at, to)}]`) as Task[]);
		let part: Task[];
		try {
			part = parse(next - 1);
			at = next;
		} catch (error) {
			if (next > end) throw error;
			part = parse(end);
			at = end + 1;
		}
		for (const task of part) tasks.push(task);
		if (at < end) await letOthersRun();
	}
	return tasks;
}

/** Freezes fresh tasks and notes how each is stored. Exact when `bytes` holds just that from `start` to `end`. */
async function settleTasks(tasks: readonly Task[], bytes: Buffer, start: number, end: number): Promise<{ pieces: Uint8Array[]; exact: boolean }> {
	const pieces: Uint8Array[] = [];
	let exact = true;
	let at = start;
	for (let part = 0; pieces.length < tasks.length; part = 0) {
		traceBlocking("board parse", () => {
			while (pieces.length < tasks.length && part < PART_BYTES) {
				const task = tasks[pieces.length];
				const json = Buffer.from(JSON.stringify(task));
				exact &&= hasPiece(bytes, at, json) && (at + json.length === end || bytes[at + json.length] === COMMA);
				// The file's own bytes are held anyway: a slice of them costs nothing more.
				pieces.push(exact ? bytes.subarray(at, at + json.length) : json);
				at += json.length + 1;
				part += json.length;
				deepFreeze(task);
			}
		});
		if (pieces.length < tasks.length) await letOthersRun();
	}
	return { pieces, exact: exact && at === end + 1 };
}

async function parseBoard(bytes: Buffer, known: CachedBoard | undefined, normalize: NormalizeTasks) {
	const compact = bytes[0] === OPEN && bytes[bytes.length - 1] === CLOSE;
	const part = traceBlocking("board parse", () => difference(bytes, known));
	const start = part?.start ?? 1;
	const end = part?.end ?? bytes.length - 1;
	let fresh: Task[] | null = null;
	if (compact && end > start) fresh = await parseTasks(bytes, start, end).catch(() => null);
	else if (part) fresh = [];
	const using = fresh ? part : null;
	fresh ??= JSON.parse(bytes.toString("utf8")) as Task[];
	const head = using ? known!.tasks.slice(0, using.head) : [];
	const tail = using && using.tail > 0 ? known!.tasks.slice(-using.tail) : [];
	const tasks = [...head, ...fresh, ...tail];
	const pending = normalize(tasks);
	// After the backfill, so a task that gained a field is not taken for what the file holds.
	const settled = await settleTasks(fresh, bytes, using ? start : 1, using ? end : bytes.length - 1);
	const pieces = [...(using ? known!.pieces.slice(0, using.head) : []), ...settled.pieces, ...(using && using.tail > 0 ? known!.pieces.slice(-using.tail) : [])];
	return { tasks, pending, pieces, exact: settled.exact || (compact && bytes.length === 2) };
}

/**
 * The board at `file`: from memory while the file is provably the one last read or written here, else parsed afresh.
 * Throws what reading or parsing throws. `compareBytes` accepts no proof but the content itself.
 */
export async function readBoard(file: string, normalize: NormalizeTasks, compareBytes = false): Promise<BoardRead> {
	const cached = await provenBoard(file, compareBytes);
	if (cached) return { tasks: cached.tasks, pending: cached.pending };

	const statAt = Date.now();
	const before = await identityOf(file);
	const running = parsing.get(file);
	if (before && running && !compareBytes && sameIdentity(running.identity, before) && stampsAreUnique(before)) return running.read;
	const read = parseFile(file, normalize, before, statAt);
	if (!before) return read;
	const entry = { identity: before, read };
	parsing.set(file, entry);
	try {
		return await read;
	} finally {
		if (parsing.get(file) === entry) parsing.delete(file);
	}
}

async function parseFile(file: string, normalize: NormalizeTasks, before: FileIdentity | null, statAt: number): Promise<BoardRead> {
	log.debug("Loading tasks", { file });
	const replaced = boards.get(file);
	const bytes = await readFile(file);
	const after = await identityOf(file);
	const { tasks, pending, pieces, exact } = await parseBoard(bytes, replaced, normalize);
	const wholeFile = before && after && sameIdentity(before, after) && Number(before.size) === bytes.length;
	// A write that finished during this read has cached a newer board; keep that one.
	if (wholeFile && boards.get(file) === replaced) {
		boards.set(file, { identity: before, tasks, pending, pieces, exact, settled: isSettled(before, statAt) });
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

/** Which tasks are not the very objects of `previous` at their places. Null when tasks came, went or moved. */
function changedPlaces(tasks: readonly Task[], previous: CachedBoard | undefined): number[] | null {
	const known = previous?.tasks;
	if (!known || known.length !== tasks.length) return null;
	const changed: number[] = [];
	for (let i = 0; i < tasks.length; i++) {
		if (tasks[i] === known[i]) continue;
		if (tasks[i].id !== known[i].id) return null;
		changed.push(i);
	}
	return changed;
}

interface StoredBoard {
	stored: Task[];
	pieces: Uint8Array[];
	/** The first place that differs from `previous`; the number of tasks when none does. */
	first: number;
	/** The changed places when every task kept its own, else null. */
	changed: number[] | null;
}

/** The board as it will be stored: `tasks` as JSON keeps them, backfilled, sharing every task that did not change. */
function storedBoard(tasks: readonly Task[], previous: CachedBoard | undefined, normalize: NormalizeTasks): StoredBoard {
	const changed = changedPlaces(tasks, previous);
	const known = previous?.tasks ?? [];
	const byId = changed ? null : new Map(known.map(({ id }, at) => [id, at]));
	const stored: Task[] = changed ? known.slice() : new Array(tasks.length);
	const pieces: Uint8Array[] = changed ? previous!.pieces.slice() : new Array(tasks.length);
	const fresh: number[] = [];
	const place = (i: number) => {
		const index = byId ? byId.get(tasks[i].id) : i;
		if (index !== undefined && sameFields(tasks[i], known[index])) {
			stored[i] = known[index];
			pieces[i] = previous!.pieces[index];
			return;
		}
		if (tasks[i].cardOnly) throw new Error(`Task ${tasks[i].id} came without its long texts and must not be saved`);
		// A copy for the backfill, which sets fields of the task itself and nothing deeper.
		stored[i] = { ...tasks[i] };
		fresh.push(i);
	};
	if (changed) for (const i of changed) place(i);
	else for (let i = 0; i < tasks.length; i++) place(i);
	const rewritten = fresh.map((i) => stored[i]);
	// A missing number is the only field filled in by looking at the others.
	normalize(rewritten.some((task) => task.seq === undefined) ? stored : rewritten);
	for (const i of fresh) {
		// A changed task goes through JSON, so the cache holds what the file holds and never an object the caller still owns.
		const json = JSON.stringify(stored[i]);
		pieces[i] = Buffer.from(json);
		stored[i] = JSON.parse(json) as Task;
		deepFreeze(stored[i]);
	}
	let first = fresh[0] ?? pieces.length;
	if (!changed) for (first = 0; first < pieces.length && pieces[first] === previous?.pieces[first]; ) first++;
	return { stored, pieces, first, changed };
}

/** The file from the task at `first` on, in parts. The comma or bracket before that task belongs to it. */
function tailOf(pieces: readonly Uint8Array[], size: number, first: number): Tail {
	// Counted from the end: that is where a change usually is.
	let at = pieces.length === 0 ? 0 : size - 1;
	for (let i = first; i < pieces.length; i++) at -= pieces[i].length + 1;
	function* parts(): Generator<Uint8Array, void> {
		if (pieces.length === 0) return yield Buffer.from("[]");
		const part = spare ?? Buffer.allocUnsafe(PART_BYTES);
		spare = null;
		try {
			let length = 0;
			for (let i = first; i < pieces.length; i++) {
				if (length + pieces[i].length + 2 > PART_BYTES) {
					yield part.subarray(0, length);
					length = 0;
				}
				part[length++] = i === 0 ? OPEN : COMMA;
				if (pieces[i].length + 2 > PART_BYTES) {
					yield part.subarray(0, length);
					yield pieces[i];
					length = 0;
				} else {
					part.set(pieces[i], length);
					length += pieces[i].length;
				}
			}
			part[length++] = CLOSE;
			yield part.subarray(0, length);
		} finally {
			spare = part;
		}
	}
	return { at, size, pieces: parts() };
}
/** Filled again and again: fresh memory for every part costs more than the copy into it. A part is written before the next is asked for. */
let spare: Buffer | null = null;

/** Whether `file` is, right now, the very file whose bytes `board` holds. Only an identity that never repeats says so. */
async function stillHolds(file: string, board: CachedBoard): Promise<boolean> {
	const identity = board.settled && stampsAreUnique(board.identity) ? await identityOf(file) : null;
	return identity !== null && sameIdentity(board.identity, identity);
}

export interface WrittenBoard {
	tasks: readonly Task[];
	/** The places whose task differs from the board before; null when tasks came, went or moved. */
	changed: readonly number[] | null;
	/** The file as it is now. Null when somebody replaced it at once. */
	identity: FileIdentity | null;
}

/**
 * Atomically replaces `file` with `tasks` as compact JSON and keeps them cached; The caller
 * holds the file's lock. On APFS only the part from the first changed task on reaches the disk
 * (decisions/2026/12/25/board-writes-clone-the-file.md), and no step works through all bytes of the board
 * (decisions/2026/12/26/board-kept-as-one-piece-per-task.md).
 */
export async function writeBoard(file: string, tasks: readonly Task[], normalize: NormalizeTasks): Promise<WrittenBoard> {
	const previous = boards.get(file);
	const { stored, pieces, first, changed } = traceBlocking("board encode", () => storedBoard(tasks, previous, normalize));
	const size = sizeOf(pieces);
	const board = { tasks: stored, pending: [], pieces, exact: true };
	/** The finished temporary file, once it is written. */
	let written: FileIdentity | null = null;
	const whole = size <= PART_BYTES ? Buffer.concat(Array.from(tailOf(pieces, size, 0).pieces, (part) => Buffer.from(part))) : async (temp: string) => { written = await writeTail(temp, "w", tailOf(pieces, size, 0)); };
	try {
		await traceJob("board write", () => atomicWriteFile(file, whole, {
			draft: async (temp) => {
				if (!previous?.exact || !previous.settled) return false;
				written = await draftFromClone(file, temp, Number(previous.identity.size), tailOf(pieces, size, first), () => stillHolds(file, previous));
				return written !== null;
			},
			beforeRename: async (temp) => {
				written ??= await identityOf(temp);
				if (written) arriving.set(file, { ...board, identity: written, settled: false });
			},
		}));
	} finally {
		arriving.delete(file);
	}
	const identity = await identityOf(file);
	if (!identity || Number(identity.size) !== size) {
		boards.delete(file);
		return { tasks: stored, changed, identity: null };
	}
	// Whoever replaced the file between our rename and this stat is caught by the inode, or else by its bytes.
	const ours = written !== null && isSameFile(written, identity) && stampsAreUnique(identity);
	boards.set(file, { ...board, identity, settled: ours });
	return { tasks: stored, changed, identity };
}
