import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const { home, reads, frozenStat, folderFs, renamed } = vi.hoisted(() => ({
	home: `${process.env.DEV3_TEST_ROOT}/board-file-cache`,
	reads: { parses: 0, disk: 0 },
	frozenStat: { value: null as unknown },
	/** What `statfs` says of every folder; the root answers 26, as APFS does. */
	folderFs: { type: 0 },
	/** Runs after a rename reached the board file, before the writer hears of it. */
	renamed: { then: null as (() => Promise<void>) | null },
}));
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: (message: string) => { if (message === "Loading tasks") reads.parses++; },
		info: vi.fn(), warn: vi.fn(), error: vi.fn(),
	}),
}));
vi.mock("node:fs", async (original) => {
	const actual = await original<typeof import("node:fs")>();
	return {
		...actual,
		statSync: (path: string, options?: object) => (frozenStat.value && path.endsWith("/tasks.json") ? frozenStat.value : actual.statSync(path, options as never)),
		statfsSync: (path: string) => ({ type: path === "/" ? 26 : folderFs.type }),
	};
});
vi.mock("node:fs/promises", async (original) => {
	const actual = await original<typeof import("node:fs/promises")>();
	return {
		...actual,
		rename: async (from: string, to: string) => {
			await actual.rename(from, to);
			if (to.endsWith("/tasks.json")) await renamed.then?.();
		},
		readFile: (path: string, options?: object) => { if (path.endsWith("/tasks.json")) reads.disk++; return actual.readFile(path, options as never); },
	};
});

import { _resetDataCaches, addTask, DataFileReadError, deleteTask, loadTasks, saveTasks, updateTask, updateTaskWith } from "../data";

const project = { id: "p1", name: "cache", path: "/tmp/board-cache", defaultBaseBranch: "main", labels: [], customColumns: [] } as unknown as Project;
const dir = `${home}/data/tmp-board-cache`;
const file = `${dir}/tasks.json`;
const FIELDS = { projectId: "p1", status: "todo", priority: "P3", relations: [], history: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
const task = (id: string, seq: number, extra: object = {}) => ({ id, seq, title: id, description: id, ...FIELDS, notes: [{ id: `n-${id}`, content: "заметка 🦊 \u2028", source: "ai", createdAt: "", updatedAt: "" }], ...extra });
const onDisk = () => JSON.parse(readFileSync(file, "utf8")) as Task[];

beforeEach(() => {
	rmSync(home, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, JSON.stringify([task("aaa", 1), task("bbb", 2), task("ccc", 3)]));
	_resetDataCaches();
	frozenStat.value = null;
	folderFs.type = 0;
	renamed.then = null;
	reads.parses = 0;
	reads.disk = 0;
});

describe("reuse between changes", () => {
	it("writes exactly the compact JSON of the whole board, whatever changed", async () => {
		const expectCanonical = () => expect(readFileSync(file, "utf8")).toBe(JSON.stringify(onDisk()));
		await updateTask(project, "bbb", { overview: "длиннее \"quoted\" \\ 🦊" });
		expectCanonical();
		await deleteTask(project, "aaa");
		expectCanonical();
		await addTask(project, "new task");
		expectCanonical();
		const [first, ...rest] = await loadTasks(project);
		await saveTasks(project, [...rest, first]);
		expectCanonical();
		expect(onDisk()[2].id).toBe("bbb");
		await saveTasks(project, []);
		expect(readFileSync(file, "utf8")).toBe("[]");
		await saveTasks(project, [first]);
		expectCanonical();
		expect(onDisk()[0].notes).toEqual(first.notes);
	});
});

describe("a change by somebody else is never overwritten", () => {
	const edited = (id: string, extra: object) => JSON.stringify(onDisk().map((t) => (t.id === id ? { ...t, ...extra } : t)));

	it("keeps an external edit made between two changes", async () => {
		await updateTask(project, "aaa", { overview: "ours" });
		writeFileSync(file, edited("bbb", { overview: "theirs, longer" }));
		await updateTask(project, "ccc", { overview: "ours too" });
		expect(onDisk().map((t) => t.overview)).toEqual(["ours", "theirs, longer", "ours too"]);
	});

	it("keeps a same-size edit in place, even with its mtime put back", async () => {
		await updateTask(project, "bbb", { overview: "xxxx" });
		await loadTasks(project);
		const before = statSync(file);
		writeFileSync(file, edited("bbb", { overview: "yyyy" }));
		utimesSync(file, before.atime, before.mtime);
		expect(statSync(file).size).toBe(before.size);
		await updateTask(project, "aaa", { overview: "ours" });
		expect(onDisk().map((t) => t.overview)).toEqual(["ours", "yyyy", null]);
	});
});

describe("reading a change made by somebody else", () => {
	it("never serves a separator slip as a board", async () => {
		await updateTask(project, "aaa", { overview: "ours" });
		const good = readFileSync(file, "utf8");
		const hole = `[${onDisk().map((t) => (t.id === "bbb" ? "" : JSON.stringify(t))).join(",")}]`;
		for (const broken of [hole, good.replace(',{"id":"bbb"', ',,{"id":"bbb"'), good.replace(',{"id":"bbb"', '{"id":"bbb"'), good.replace(/]$/, ",]"), `${good}]`, good.replace(',{"id":"bbb"', '],[{"id":"bbb"')]) {
			expect(broken).not.toBe(good);
			writeFileSync(file, broken);
			await expect(updateTask(project, "ccc", { overview: "x" })).rejects.toBeInstanceOf(DataFileReadError);
			writeFileSync(file, good);
			expect(await loadTasks(project)).toHaveLength(3);
		}
	});

	it("agrees with a full parse over random edits, and writes the same file", async () => {
		let seed = 7;
		const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		await updateTask(project, "aaa", { overview: "start" });
		for (let round = 0; round < 80; round++) {
			const board = onDisk() as unknown as Array<Record<string, unknown>>;
			for (let edits = 1 + random(3); edits > 0; edits--) {
				const at = random(board.length + 1);
				const kind = random(5);
				if (kind === 0) board.splice(at, 0, { ...task(`r${round}-${edits}`, 100 + round * 3 + edits), customTitle: null, extra: "é🦊".repeat(random(4)) });
				else if (kind === 1 && board.length > 1) board.splice(at, 1 + random(2));
				else if (kind === 2) board.reverse();
				else if (board[at]) board[at] = { ...board[at], overview: "x".repeat(random(6)) };
			}
			writeFileSync(file, JSON.stringify(board, null, random(8) === 0 ? 2 : undefined));
			const incremental = await loadTasks(project);
			if (random(2) === 0 && incremental.length > 0) {
				const { id } = incremental[random(incremental.length)];
				await updateTask(project, id, { overview: `own ${round}` });
				expect(readFileSync(file, "utf8")).toBe(JSON.stringify(onDisk()));
				const own = onDisk().find((t) => t.id === id);
				expect(own?.overview).toBe(`own ${round}`);
				expect(onDisk()).toEqual(incremental.map((t) => (t.id === id ? own : t)));
			}
			const served = await loadTasks(project);
			if (round % 5 === 0) {
				_resetDataCaches();
				expect(served).toStrictEqual(await loadTasks(project));
			}
			if (random(3) === 0) await addTask(project, `added ${round}`);
		}
	});
});

describe("a large board, parsed part by part", () => {
	const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
	/** Texts and nested lists that look exactly like the border between two tasks. */
	const decoy = (n: number) => ({
		description: `"},{"id":"${uuid(n)}","seq":1,` + "я🦊".repeat(1_500),
		notes: Array.from({ length: 20 }, (_, i) => ({ id: uuid(9_000 + i), seq: i, content: "x".repeat(400) })),
	});
	const board = () => Array.from({ length: 250 }, (_, n) => ({ ...task("", n + 1, decoy(n)), id: uuid(n) }));

	it("is what one parse of the whole file gives, and is written back byte for byte", async () => {
		writeFileSync(file, JSON.stringify(board()));
		expect(statSync(file).size).toBeGreaterThan(4_000_000);
		const loaded = await loadTasks(project);
		expect(loaded).toMatchObject(onDisk());
		await updateTask(project, uuid(100), { overview: "ours" });
		expect(readFileSync(file, "utf8")).toBe(JSON.stringify(onDisk()));
		expect(onDisk().map(({ overview, relations: _r, history: _h, updatedAt: _u, ...rest }) => ({ ...rest, overview: overview ?? null })))
			.toMatchObject(board().map(({ relations: _r, history: _h, updatedAt: _u, ...rest }) => ({ ...rest, overview: rest.id === uuid(100) ? "ours" : null })));
	});

	it("is refused when it is broken far from its start", async () => {
		const text = JSON.stringify(board());
		const at = text.indexOf('"notes":', 3_500_000);
		writeFileSync(file, text.slice(0, at) + text.slice(at + 1));
		await expect(updateTask(project, uuid(1), { overview: "x" })).rejects.toBeInstanceOf(DataFileReadError);
		writeFileSync(file, text.replace(/]$/, ",]"));
		await expect(updateTask(project, uuid(1), { overview: "x" })).rejects.toBeInstanceOf(DataFileReadError);
	});
});

describe("a broken or missing file", () => {
	it("refuses a change on a corrupt file, leaves it alone and recovers with it", async () => {
		await updateTask(project, "aaa", { overview: "ours" });
		const good = readFileSync(file, "utf8");
		writeFileSync(file, good.slice(0, -20));
		await expect(updateTask(project, "aaa", { overview: "lost" })).rejects.toBeInstanceOf(DataFileReadError);
		expect(await loadTasks(project)).toEqual([]);
		expect(readFileSync(file, "utf8")).toBe(good.slice(0, -20));
		writeFileSync(file, good);
		await updateTask(project, "bbb", { overview: "back" });
		expect(onDisk().map((t) => t.overview)).toEqual(["ours", "back", null]);
	});
});

describe("the shared copy cannot be changed by its readers", () => {
	it("fails a change that edits a loaded task in place and leaves the file as it was", async () => {
		await updateTask(project, "aaa", { overview: "ours" });
		const before = readFileSync(file);
		await expect(updateTaskWith(project, "aaa", (current) => {
			current.notes!.push({ id: "n9", content: "in place", source: "user", createdAt: "", updatedAt: "" });
			return { updates: { overview: "after" }, result: null };
		})).rejects.toThrow(TypeError);
		expect(readFileSync(file).equals(before)).toBe(true);
		await updateTask(project, "aaa", { overview: "next" });
		expect(onDisk()[0]).toMatchObject({ overview: "next", notes: task("aaa", 1).notes });
	});
});
