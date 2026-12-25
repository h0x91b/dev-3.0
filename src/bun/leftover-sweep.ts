/**
 * Removes the temporary files a killed dev3 leaves behind: half-written boards, copies of a chat's session or image, and
 * the full command output the dev3 Agent's pi keeps in the temp folder. Each kind has its own proof that the file is ours
 * and abandoned; what is not proven stays. decisions/2026/12/25/what-the-leftover-sweep-may-delete.md
 */
import { appendFile, lstat, mkdir, open, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { TASKS_FILE_NAME } from "../shared/project-storage";
import { pidAlive, runLockLive } from "./harness/lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";

const log = createLogger("leftover-sweep");

const DAY_MS = 24 * 60 * 60_000;
export const LEFTOVER_AGE_MS = DAY_MS;
/** A long chat may still read the output of an old command. */
export const OUTPUT_KEEP_DAYS = 7;

/** `atomicWriteFile`'s name for a board on its way to disk: the writer's pid and a counter. */
const BOARD_TEMP = /^tasks\.json\.tmp-(\d+)-\d+$/;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** `slimStoredSession`'s copy of a session, and a stored image being written. */
const SESSION_TEMP = new RegExp(`^(.+_dev3-.+\\.jsonl)\\.tmp-${UUID}$`);
const IMAGE_TEMP = new RegExp(`^([0-9a-f]{64})\\.tmp-${UUID}$`);
const PI_OUTPUT = /^pi-bash-[0-9a-f]{16}\.log$/;
const OUTPUT_LIST = /^(\d{4}-\d{2}-\d{2})\.txt$/;

export interface SweepOptions {
	/** The folders that hold a project's `tasks.json` and `harness/`. */
	dataDirs: readonly string[];
	outputLists?: string;
	temp?: string;
	now?: number;
	alive?: (pid: number) => boolean;
	chatRuns?: (dir: string) => boolean;
	/** Only log what would go. */
	rehearse?: boolean;
}

export interface SweepResult {
	removed: number;
	freedMb: number;
	/** Old and abandoned, but the file they were to replace is missing or damaged: the only good copy, perhaps. */
	kept: number;
}

const outputListsDir = (): string => join(DEV3_HOME, "harness-output-files");

let noting: Promise<unknown> = Promise.resolve();

/** Remembers a file pi wrote a command's full output to. Its name alone does not say whose it is: the user may run pi too. */
export function noteOutputFile(path: string, dir = outputListsDir(), now = new Date()): Promise<unknown> {
	if (!PI_OUTPUT.test(basename(path)) || path.includes("\n")) return noting;
	noting = noting.then(async () => {
		await mkdir(dir, { recursive: true });
		await appendFile(join(dir, `${now.toISOString().slice(0, 10)}.txt`), `${path}\n`);
	}).catch((error) => log.warn("Could not note a command's output file", { error: String((error as NodeJS.ErrnoException).code ?? error) }));
	return noting;
}

const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);

/** Files named after the one they were to replace, which `pattern` captures. */
async function copiesIn(dir: string, pattern: RegExp): Promise<{ path: string; of: string }[]> {
	return (await namesIn(dir)).flatMap((name) => {
		const of = pattern.exec(name)?.[1];
		return of ? [{ path: join(dir, name), of: join(dir, of) }] : [];
	});
}

/** The size of an old regular file of ours; null for anything else, a symlink too. */
async function abandoned(path: string, now: number): Promise<number | null> {
	const stat = await lstat(path).catch(() => null);
	if (!stat?.isFile() || now - stat.mtimeMs < LEFTOVER_AGE_MS) return null;
	return typeof process.getuid !== "function" || stat.uid === process.getuid() ? stat.size : null;
}

/** Whether the file reads as whole by its first and last bytes; a board is 30 MB, so it is not parsed. */
async function looksWhole(path: string, first: string, last: string): Promise<boolean> {
	const file = await open(path, "r").catch(() => null);
	if (!file) return false;
	try {
		const { size } = await file.stat();
		const ends = Buffer.alloc(Math.min(size, 64));
		await file.read(ends, 0, ends.length, 0);
		if (!ends.toString("latin1").trimStart().startsWith(first)) return false;
		await file.read(ends, 0, ends.length, Math.max(0, size - ends.length));
		return ends.toString("latin1").trimEnd().endsWith(last);
	} catch {
		return false;
	} finally {
		await file.close();
	}
}

export async function sweepLeftovers({ dataDirs, outputLists = outputListsDir(), temp = tmpdir(), now = Date.now(), alive = pidAlive, chatRuns = runLockLive, rehearse = false }: SweepOptions): Promise<SweepResult> {
	const result = { removed: 0, freedMb: 0, kept: 0 };
	const remove = async (path: string, size: number) => {
		try {
			if (!rehearse) await unlink(path);
			log.info(rehearse ? "Would remove a leftover file" : "Removed a leftover file", { path, sizeMb: Math.round(size / 104_858) / 10 });
			result.removed++;
			result.freedMb += size / 1_048_576;
		} catch {
			// Gone already, or not ours to delete: the next sweep looks again.
		}
	};
	const removeCopy = async (path: string, whole: () => Promise<boolean>) => {
		const size = await abandoned(path, now);
		if (size === null) return;
		if (await whole()) return remove(path, size);
		result.kept++;
		log.warn("Kept a leftover copy: the file it was to replace is missing or damaged", { path, sizeMb: Math.round(size / 1_048_576) });
	};

	for (const dir of dataDirs) {
		for (const name of await namesIn(dir)) {
			const pid = Number(BOARD_TEMP.exec(name)?.[1] ?? 0);
			// A living pid may be a reused one; the file then waits for a later sweep.
			if (pid > 0 && !alive(pid)) await removeCopy(join(dir, name), () => looksWhole(join(dir, TASKS_FILE_NAME), "[", "]"));
		}
		const chats = join(dir, "harness");
		for (const task of await namesIn(chats)) {
			const main = join(chats, task);
			for (const chat of [main, ...(await namesIn(join(main, "chats"))).map((id) => join(main, "chats", id))]) {
				const images = join(chat, "images");
				const sessions = await copiesIn(chat, SESSION_TEMP);
				const pictures = await copiesIn(images, IMAGE_TEMP);
				if (sessions.length + pictures.length === 0 || chatRuns(chat)) continue;
				for (const { path, of } of sessions) await removeCopy(path, () => looksWhole(of, '{"type":"session"', "}"));
				for (const { path, of } of pictures) await removeCopy(path, async () => (await lstat(of).catch(() => null))?.isFile() === true);
			}
		}
	}

	for (const name of await namesIn(outputLists)) {
		const day = OUTPUT_LIST.exec(name)?.[1];
		if (!day || now - Date.parse(day) < (OUTPUT_KEEP_DAYS + 1) * DAY_MS) continue;
		const list = join(outputLists, name);
		const paths = (await readFile(list, "utf8").catch(() => "")).split("\n");
		for (const path of paths) {
			if (dirname(path) !== temp.replace(/(.)\/+$/, "$1") || !PI_OUTPUT.test(basename(path))) continue;
			const size = await abandoned(path, now);
			if (size !== null) await remove(path, size);
		}
		if (!rehearse) await unlink(list).catch(() => {});
	}
	result.freedMb = Math.round(result.freedMb * 10) / 10;
	return result;
}

const REHEARSED_FOR_MS = 20 * 60 * 60_000;

/**
 * Whether files may go yet. The first sweep on a machine only lists them in the log, and `mark` keeps when that was, so
 * a launch soon after it is still too early.
 */
export async function sweepMayDelete(mark = join(DEV3_HOME, "leftover-sweep.json"), now = Date.now()): Promise<boolean> {
	const listedAt = await readFile(mark, "utf8").then((text) => Date.parse((JSON.parse(text) as { listedAt: string }).listedAt)).catch(() => Number.NaN);
	if (Number.isFinite(listedAt)) return now - listedAt >= REHEARSED_FOR_MS;
	await writeFile(mark, `${JSON.stringify({ listedAt: new Date(now).toISOString() })}\n`);
	return false;
}
