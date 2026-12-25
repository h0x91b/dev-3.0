import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { constants, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import type { Task } from "../../shared/types";

/** APFS and its clones, acted out: node cannot clone on macOS and CI runs on Linux. The real ones run in `board-file-cache-processes.test.ts`. */
const { home, disk } = vi.hoisted(() => ({
	home: `${process.env.DEV3_TEST_ROOT}/board-clone-write`,
	disk: {
		clones: 0, wholeWrites: 0, cloneRefused: false,
		beforeClone: null as (() => void) | null, afterClone: null as ((draft: string) => void) | null,
		/** The process ends here: its rename is never made. */
		diesBeforeRename: null as (() => void) | null,
	},
}));
vi.mock("node:fs", async (original) => {
	const actual = await original<typeof import("node:fs")>();
	return { ...actual, statfsSync: () => ({ type: 26 }) };
});
vi.mock("node:fs/promises", async (original) => {
	const actual = await original<typeof import("node:fs/promises")>();
	return {
		...actual,
		copyFile: async (from: string, to: string, mode?: number) => {
			if (mode !== constants.COPYFILE_FICLONE_FORCE) throw new Error("A copy that may write the whole file");
			if (disk.cloneRefused || from.endsWith("/whole.json")) throw Object.assign(new Error("not supported"), { code: "ENOTSUP" });
			disk.beforeClone?.();
			await actual.copyFile(from, to);
			disk.clones++;
			disk.afterClone?.(to);
		},
		writeFile: (path: string, data: string) => { disk.wholeWrites++; return actual.writeFile(path, data); },
		rename: (from: string, to: string) => (disk.diesBeforeRename ? new Promise(disk.diesBeforeRename) : actual.rename(from, to)),
	};
});

import { readBoard, resetBoardCache, writeBoard } from "../board-file-cache";

const file = `${home}/board.json`;
const none = () => [];
const task = (n: number, text = "") => ({ id: `t${n}`, seq: n, title: `Задача ${n} 🦊`, description: text || "d".repeat(40_000) }) as unknown as Task;
const board = (count = 60) => Array.from({ length: count }, (_, n) => task(n));
const changed = (tasks: readonly Task[], at: number, text: string) => tasks.map((each, i) => (i === at ? ({ ...each, overview: text } as Task) : each));
const text = () => readFileSync(file, "utf8");
const { platform } = process;

/** A board of 2.4 MB, known to the cache as a released version left it. */
async function known(): Promise<readonly Task[]> {
	writeFileSync(file, JSON.stringify(board()));
	const { tasks } = await readBoard(file, none);
	Object.assign(disk, { clones: 0, wholeWrites: 0 });
	return tasks;
}

beforeEach(() => {
	rmSync(home, { recursive: true, force: true });
	mkdirSync(home, { recursive: true });
	Object.defineProperty(process, "platform", { value: "darwin" });
	Object.assign(disk, { clones: 0, wholeWrites: 0, cloneRefused: false, beforeClone: null, afterClone: null, diesBeforeRename: null });
	resetBoardCache();
});
afterEach(() => { Object.defineProperty(process, "platform", { value: platform }); });
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("a board written into a clone of itself", () => {
	it("holds the bytes of a whole write", async () => {
		const next = changed(await known(), 50, "ours");
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk).toMatchObject({ clones: 1, wholeWrites: 0 });
	});

	it.each([
		["its last tasks went", (tasks: readonly Task[]) => tasks.slice(0, 40)],
		["a task near its end shrank", (tasks: readonly Task[]) => tasks.map((each, i) => (i === 55 ? task(55, "short") : each))],
		["nothing in it changed", (tasks: readonly Task[]) => [...tasks]],
	])("ends where the new board ends when %s", async (_name, change) => {
		const next = change(await known());
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk).toMatchObject({ clones: 1, wholeWrites: 0 });
	});

	it("equals a whole write byte by byte over 250 random edits", async () => {
		let seed = 7;
		const random = (below: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0; return Math.floor((seed / 2 ** 32) * below); };
		const whole = `${home}/whole.json`;
		let tasks: readonly Task[] = await known();
		writeFileSync(whole, text());
		await readBoard(whole, none);
		for (let edit = 0, fresh = 1_000; edit < 250; edit++) {
			const at = random(tasks.length);
			const size = random(4) === 0 ? random(90_000) : random(300);
			const next = [...tasks];
			const kind = random(10);
			if (kind < 6) next[at] = { ...next[at], description: `${"d".repeat(35_000)}${"я🦊x".repeat(Math.ceil(size / 5))}` } as Task;
			else if (kind === 6) next.push(task(fresh++));
			else if (kind === 7 && next.length > 40) next.splice(at, 1 + random(3));
			else if (kind === 8) next.push(...next.splice(at, 1));
			else next[at] = { ...next[at], overview: `edit ${edit}` } as Task;
			await writeBoard(file, next, none);
			await writeBoard(whole, next, none);
			const bytes = readFileSync(file);
			expect(bytes.equals(readFileSync(whole)), `edit ${edit}`).toBe(true);
			expect(bytes.equals(Buffer.from(JSON.stringify(next))), `edit ${edit}`).toBe(true);
			// Now and then another process has it in memory for the first time.
			if (edit % 40 === 0) resetBoardCache();
			tasks = (await readBoard(file, none)).tasks;
			await readBoard(whole, none);
		}
		expect(disk.clones).toBeGreaterThan(100);
	}, 60_000);
});

describe("a clone that cannot be proven is not used", () => {
	/** Differs only in the part a clone would keep, and not in size. */
	const theirs = () => {
		const json = JSON.stringify(board()).replace("Задача 3 ", "Ничьих 3 ");
		expect(Buffer.byteLength(json)).toBe(Buffer.byteLength(text()));
		return json;
	};

	it("writes the whole board when another process replaces the file before the clone", async () => {
		const next = changed(await known(), 50, "ours");
		disk.beforeClone = () => {
			writeFileSync(`${file}.theirs`, theirs());
			renameSync(`${file}.theirs`, file);
		};
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk).toMatchObject({ clones: 1, wholeWrites: 1 });
	});

	it("does not clone a file that is no longer the one it read", async () => {
		const next = changed(await known(), 50, "ours");
		writeFileSync(`${file}.theirs`, theirs());
		renameSync(`${file}.theirs`, file);
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk).toMatchObject({ clones: 0, wholeWrites: 1 });
	});

	it("does not clone where two contents can share a file identity", async () => {
		const next = changed(await known(), 50, "ours");
		Object.defineProperty(process, "platform", { value: "linux" });
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk).toMatchObject({ clones: 0, wholeWrites: 1 });
	});

	it("writes the whole board when the clone came out short", async () => {
		const next = changed(await known(), 50, "ours");
		disk.afterClone = (draft) => truncateSync(draft, 1_000_000);
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk.wholeWrites).toBe(1);
	});

	it("writes the whole board when the file system refuses, and leaves nothing behind", async () => {
		const next = changed(await known(), 50, "ours");
		disk.cloneRefused = true;
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk).toMatchObject({ clones: 0, wholeWrites: 1 });
		expect(readdirSync(home)).toEqual(["board.json"]);
	});
});

describe("around a clone", () => {
	it("leaves the old board whole when the process ends before the rename", async () => {
		const before = await known();
		const next = changed(before, 50, "never seen");
		await new Promise<void>((resolve) => {
			disk.diesBeforeRename = resolve;
			void writeBoard(file, next, none);
		});
		expect(disk.clones).toBe(1);
		expect(text()).toBe(JSON.stringify(board()));
		// The next launch finds that board and the dead one's draft, and goes on.
		disk.diesBeforeRename = null;
		resetBoardCache();
		const after = changed((await readBoard(file, none)).tasks, 51, "after");
		await writeBoard(file, after, none);
		expect(text()).toBe(JSON.stringify(after));
	});

	it("keeps the cache equal to the file, and sees the next change of an older version", async () => {
		const next = changed(await known(), 50, "ours");
		await writeBoard(file, next, none);
		const cached = (await readBoard(file, none)).tasks;
		expect(cached[50]).toMatchObject({ overview: "ours" });
		resetBoardCache();
		expect((await readBoard(file, none)).tasks).toEqual(cached);
		// An older version reads our file and replaces all of it.
		const older = changed(JSON.parse(text()) as Task[], 2, "older");
		writeFileSync(`${file}.tmp-1-1`, JSON.stringify(older));
		renameSync(`${file}.tmp-1-1`, file);
		const last = changed((await readBoard(file, none)).tasks, 55, "ours again");
		disk.clones = 0;
		await writeBoard(file, last, none);
		expect(disk.clones).toBe(1);
		expect(JSON.parse(text()).flatMap(({ overview }: Task) => overview ?? [])).toEqual(["older", "ours", "ours again"]);
	});

	it("writes a small board whole", async () => {
		writeFileSync(file, JSON.stringify(board(10)));
		const next = changed((await readBoard(file, none)).tasks, 9, "ours");
		await writeBoard(file, next, none);
		expect(text()).toBe(JSON.stringify(next));
		expect(disk.clones).toBe(0);
	});
});
