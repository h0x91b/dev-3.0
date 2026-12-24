import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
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

import { _resetDataCaches, addTask, DataFileReadError, deleteTask, getTask, loadTasks, loadTasksUnfiltered, saveTasks, updateTask, updateTaskWith } from "../data";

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
	it("parses the file once for a run of changes, reads and creations", async () => {
		await updateTask(project, "aaa", { overview: "one" });
		await updateTask(project, "bbb", { overview: "two" });
		await addTask(project, "new task");
		await updateTask(project, "aaa", { overview: "three" });
		expect((await loadTasks(project)).map((t) => t.overview)).toEqual(["three", "two", null, null]);
		expect(reads.parses).toBe(1);
	});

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

	it("serves what the file holds, not what the caller passed", async () => {
		await updateTask(project, "aaa", { overview: undefined, sessionState: { panes: undefined } as never });
		const cached = (await loadTasks(project))[0];
		_resetDataCaches();
		expect(cached).toStrictEqual((await loadTasks(project))[0]);
	});

	it("persists a backfill that a plain read had already cached", async () => {
		const { priority: _priority, ...legacy } = task("aaa", 1);
		writeFileSync(file, JSON.stringify([legacy]));
		expect((await loadTasks(project))[0].priority).toBe("P3");
		expect(onDisk()[0].priority).toBeUndefined();
		await updateTask(project, "aaa", {});
		expect(onDisk()[0].priority).toBe("P3");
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

	it("keeps an atomic replacement of the same size", async () => {
		await updateTask(project, "bbb", { overview: "xxxx" });
		writeFileSync(`${file}.swap`, edited("bbb", { overview: "zzzz" }));
		renameSync(`${file}.swap`, file);
		await updateTask(project, "aaa", { overview: "ours" });
		expect(onDisk().map((t) => t.overview)).toEqual(["ours", "zzzz", null]);
	});

	it("compares the bytes while a filesystem clock tick could hide a second write", async () => {
		await updateTask(project, "bbb", { overview: "xxxx" });
		// ext4 hands a freed inode straight back: same inode, size and tick, other content.
		const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
		frozenStat.value = { dev, ino, size, mtimeNs, ctimeNs };
		writeFileSync(file, edited("bbb", { overview: "wwww" }));
		await updateTask(project, "aaa", { overview: "ours" });
		expect(onDisk().map((t) => t.overview)).toEqual(["ours", "wwww", null]);
	});

	it("stops reading the file once its identity is old enough to be proof", async () => {
		await loadTasks(project);
		await new Promise((resolve) => setTimeout(resolve, 80));
		await loadTasks(project);
		reads.disk = 0;
		await loadTasks(project);
		await updateTask(project, "aaa", {});
		expect(reads.disk).toBe(0);
	});

	it("does not take a future or whole-second timestamp for proof", async () => {
		const future = new Date(Date.now() + 60_000);
		utimesSync(file, future, future);
		await loadTasks(project);
		await loadTasks(project);
		expect(reads.disk).toBe(2);
		const stat = statSync(file, { bigint: true });
		const second = BigInt(Math.floor(Date.now() / 1000) - 1) * 1_000_000_000n;
		frozenStat.value = { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: second, ctimeNs: second };
		await loadTasks(project);
		reads.disk = 0;
		await loadTasks(project);
		expect(reads.disk).toBe(1);
	});
});

describe("on APFS, where no two contents share a file identity", () => {
	const { platform } = process;
	beforeEach(() => {
		Object.defineProperty(process, "platform", { value: "darwin" });
		folderFs.type = 26;
	});
	afterEach(() => {
		Object.defineProperty(process, "platform", { value: platform });
	});

	it("reads the file once, however soon our own writes follow each other", async () => {
		for (const overview of ["one", "two", "three"]) {
			await updateTask(project, "aaa", { overview });
			expect((await loadTasks(project))[0].overview).toBe(overview);
		}
		expect(reads.disk).toBe(2); // The parse and the hourly backup.
	});

	it("knows our new file before our own write has noted it", async () => {
		await updateTask(project, "aaa", { overview: "one" });
		const inode = () => statSync(file).ino;
		const old = inode();
		reads.disk = 0;
		reads.parses = 0;
		let early: string | null | undefined;
		renamed.then = async () => {
			expect(inode()).not.toBe(old);
			early = (await loadTasks(project))[0].overview;
		};
		await updateTask(project, "aaa", { overview: "two" });
		expect(early).toBe("two");
		expect(reads).toEqual({ parses: 0, disk: 0 });
	});

	it.each([
		["another volume", () => { folderFs.type = 17; }],
		["another system", () => { Object.defineProperty(process, "platform", { value: "linux" }); }],
	])("still compares the bytes of a fresh file on %s", async (_name, change) => {
		change();
		await updateTask(project, "aaa", { overview: "one" });
		reads.disk = 0;
		await loadTasks(project);
		expect(reads.disk).toBe(1);
	});

	it("does not take a file that replaced ours right after the rename for our own", async () => {
		await updateTask(project, "bbb", { overview: "xxxx" });
		const theirs = JSON.stringify(onDisk().map((t) => (t.id === "bbb" ? { ...t, overview: "zzzz" } : t)));
		await updateTask(project, "aaa", { overview: "ours" });
		// The stat after our rename already meets their file.
		const { dev, ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
		frozenStat.value = { dev, ino: ino + 1n, size, mtimeNs, ctimeNs };
		await updateTask(project, "aaa", { overview: "mine" });
		writeFileSync(file, theirs);
		expect((await loadTasks(project))[1].overview).toBe("zzzz");
	});
});

describe("reading a change made by somebody else", () => {
	const parsedSizes = () => {
		const spy = vi.spyOn(JSON, "parse");
		return () => { const sizes = spy.mock.calls.map(([text]) => String(text).length); spy.mockRestore(); return sizes; };
	};

	it("parses only the changed tasks", async () => {
		writeFileSync(file, JSON.stringify(Array.from({ length: 200 }, (_, i) => task(`t${i}`, i + 1, { overview: null }))));
		await updateTask(project, "t7", { overview: "ours" });
		await loadTasks(project);
		writeFileSync(file, JSON.stringify(onDisk().map((t) => (t.id === "t90" ? { ...t, overview: "theirs" } : t))));
		const sizes = parsedSizes();
		const tasks = await loadTasks(project);
		expect(Math.max(...sizes())).toBeLessThan(1000);
		expect(tasks.filter((t) => t.overview).map((t) => [t.id, t.overview])).toEqual([["t7", "ours"], ["t90", "theirs"]]);
	});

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

	it("does not trust task offsets in a file whose JSON is spelled differently", async () => {
		// One byte longer than JSON.stringify writes the first task, one byte shorter for the second.
		const [first, second, third] = [task("aaa", 1), task("bbb", 1000), task("ccc", 3)].map((t) => JSON.stringify({ ...t, notes: [] }));
		writeFileSync(file, `[${first.replace('"seq":', '"seq": ')},${second.replace(":1000", ":1e3")},${third}]`);
		const complete = await loadTasks(project);
		await saveTasks(project, complete);
		const spelled = onDisk().map((t) => JSON.stringify(t));
		writeFileSync(file, `[${spelled[0].replace('"seq":', '"seq": ')},${spelled[1].replace(":1000", ":1e3")},${spelled[2]}]`);
		_resetDataCaches();
		await updateTask(project, "ccc", { overview: "ours" });
		expect(onDisk().map((t) => [t.seq, t.overview])).toEqual([[1, null], [1000, null], [3, "ours"]]);
		expect(readFileSync(file, "utf8")).toBe(JSON.stringify(onDisk()));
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

	it("does not bring deleted tasks back when the file is gone", async () => {
		await updateTask(project, "aaa", { overview: "ours" });
		unlinkSync(file);
		expect(await loadTasks(project)).toEqual([]);
		await expect(updateTask(project, "aaa", { overview: "x" })).rejects.toThrow("Task not found");
		await addTask(project, "first");
		expect(onDisk()).toHaveLength(1);
	});
});

describe("the shared copy cannot be changed by its readers", () => {
	it.each([["loadTasks", loadTasks], ["loadTasksUnfiltered", loadTasksUnfiltered]])("throws on any change to a task from %s", async (_name, load) => {
		for (const read of ["parsed", "cached", "after our own write"]) {
			if (read === "after our own write") await updateTask(project, "aaa", { overview: "ours" });
			for (const loaded of await load(project)) {
				expect(() => { loaded.title = "changed"; }).toThrow(TypeError);
				expect(() => { delete loaded.overview; }).toThrow(TypeError);
				expect(() => loaded.notes?.push({} as never)).toThrow(TypeError);
				expect(() => { loaded.notes![0].content = "changed"; }).toThrow(TypeError);
			}
		}
		expect((await loadTasks(project)).map((t) => t.title)).toEqual(["aaa", "bbb", "ccc"]);
	});

	it("gives every reader the same tasks in an array of its own", async () => {
		const [one, two] = [await loadTasks(project), await loadTasks(project)];
		expect(two.every((loaded, i) => loaded === one[i])).toBe(true);
		one.reverse().pop();
		expect((await loadTasks(project)).map((t) => t.id)).toEqual(["aaa", "bbb", "ccc"]);
	});

	it("gives a caller of one task a copy of its own, changed or not", async () => {
		const own = [await getTask(project, "aaa"), await updateTask(project, "aaa", { overview: "ours" }), await updateTask(project, "aaa", {}), await updateTask(project, "aaa", { title: "no" }, { ifStatus: "completed" })];
		for (const mine of own) mine.title = "changed";
		expect(await getTask(project, "aaa")).toMatchObject({ title: "aaa", overview: "ours" });
		await updateTask(project, "bbb", { overview: "x" });
		expect(onDisk()[0]).toMatchObject({ title: "aaa", overview: "ours" });
	});

	it("lets no mutator write to a task, its own or a neighbour", async () => {
		await updateTask(project, "aaa", { overview: "ours" });
		await expect(updateTaskWith(project, "aaa", (current) => {
			current.title = "half";
			return { updates: { overview: "after" }, result: null };
		})).rejects.toThrow(TypeError);
		await expect(updateTaskWith(project, "aaa", (_current, all) => {
			(all as Task[])[1].title = "applied";
			return { updates: { overview: "after" }, result: null };
		})).rejects.toThrow(TypeError);
		await updateTask(project, "ccc", { overview: "x" });
		expect(onDisk().map((t) => t.title)).toEqual(["aaa", "bbb", "ccc"]);
	});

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

	it("neither freezes nor follows an object the caller still owns", async () => {
		const labelIds = ["one"];
		await updateTask(project, "aaa", { labelIds });
		labelIds.push("two");
		await updateTask(project, "bbb", { overview: "x" });
		expect(onDisk()[0].labelIds).toEqual(["one"]);
		expect((await loadTasks(project))[0].labelIds).toEqual(["one"]);
	});
});
