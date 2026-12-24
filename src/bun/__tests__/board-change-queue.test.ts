import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const { home, writes } = vi.hoisted(() => ({
	home: `${process.env.DEV3_TEST_ROOT}/board-change-queue`,
	writes: { board: 0, fail: null as Error | null, before: null as (() => Promise<void>) | null },
}));
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../atomic-write", async (original) => {
	const actual = await original<typeof import("../atomic-write")>();
	return {
		...actual,
		atomicWriteFile: async (...args: Parameters<typeof actual.atomicWriteFile>) => {
			if (args[0].endsWith("/tasks.json")) {
				writes.board++;
				await writes.before?.();
				if (writes.fail) throw writes.fail;
			}
			return actual.atomicWriteFile(...args);
		},
	};
});

import { shareBoardWrite } from "../board-change-queue";
import { _resetDataCaches, addTask, deleteTask, loadTasks, setTaskPriority, updateTask, updateTaskWith } from "../data";
import { FileLockTimeoutError } from "../file-lock";
import { LOCK_PATIENCE_MS } from "../file-lock-limits";

const project = { id: "p1", name: "queue", path: "/tmp/board-queue", defaultBaseBranch: "main", labels: [], customColumns: [] } as unknown as Project;
const dir = `${home}/data/tmp-board-queue`;
const file = `${dir}/tasks.json`;
const IDS = Array.from({ length: 12 }, (_, i) => `task-${i}`);
const seedTask = (id: string, i: number) => ({
	id, seq: i + 1, title: id, description: id, projectId: "p1", status: "todo", priority: "P3", relations: [], history: [], notes: [], labelIds: [],
	createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
});
const onDisk = () => JSON.parse(readFileSync(file, "utf8")) as Task[];
const statuses = (count: number) => onDisk().slice(0, count).map((task) => task.status);

beforeEach(() => {
	rmSync(home, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, JSON.stringify(IDS.map(seedTask)));
	_resetDataCaches();
	Object.assign(writes, { board: 0, fail: null, before: null });
});
afterEach(() => void vi.useRealTimers());

describe("changes that wait together", () => {
	it("share one write and all land", async () => {
		const moved = await Promise.all(IDS.map((id) => updateTask(project, id, { status: "in-progress" })));
		expect(moved.map((task) => task.id)).toEqual(IDS);
		expect(statuses(IDS.length)).toEqual(IDS.map(() => "in-progress"));
		expect(writes.board).toBeLessThanOrEqual(2);
	});

	it("run in the order they were asked for, each on what the one before left, and keep every step", async () => {
		const seen: string[] = [];
		const move = (status: Task["status"]) => updateTaskWith(project, IDS[0], (current) => {
			seen.push(current.status);
			return { updates: { status }, result: null };
		});
		await Promise.all([move("in-progress"), move("user-questions"), setTaskPriority(project, IDS[0], "P1"), updateTask(project, IDS[0], { status: "in-progress" }, { ifStatus: "todo" }), move("review-by-user")]);
		expect(seen).toEqual(["todo", "in-progress", "user-questions"]);
		expect(onDisk()[0]).toMatchObject({ status: "review-by-user", priority: "P1" });
		expect(onDisk()[0].movements?.map(({ to }) => to)).toEqual(["in-progress", "user-questions", "review-by-user"]);
		expect(writes.board).toBe(1);
	});

	it("ask whether a queued change is still wanted on what the one before it left, and skip it if not", async () => {
		const asked: string[] = [];
		const move = (status: Task["status"], wanted: boolean) => updateTask(project, IDS[0], { status }, { stillWanted: (task) => (asked.push(task.status), wanted) });
		const [, skipped] = await Promise.all([move("in-progress", true), move("user-questions", false), move("review-by-user", true)]);
		expect(asked).toEqual(["todo", "in-progress", "in-progress"]);
		expect(skipped.status).toBe("in-progress");
		expect(onDisk()[0].movements?.map(({ to }) => to)).toEqual(["in-progress", "review-by-user"]);
	});

	it("are reported done only once the file holds them, and nobody reads them before", async () => {
		let release = () => {};
		writes.before = () => new Promise((resolve) => { release = resolve; });
		let done = false;
		const change = updateTask(project, IDS[0], { overview: "new" }).then(() => { done = true; });
		await vi.waitFor(() => expect(writes.board).toBe(1));
		expect((await loadTasks(project))[0].overview).toBeNull();
		expect(done).toBe(false);
		release();
		await change;
		expect(onDisk()[0].overview).toBe("new");
	});

	it("do not suffer from one that throws", async () => {
		const outcomes = await Promise.allSettled([
			updateTask(project, IDS[0], { overview: "one" }),
			updateTaskWith(project, IDS[1], () => { throw new Error("refused"); }),
			updateTask(project, "nobody", { overview: "x" }),
			updateTask(project, IDS[2], { overview: "three" }),
		]);
		expect(outcomes.map(({ status }) => status)).toEqual(["fulfilled", "rejected", "rejected", "fulfilled"]);
		expect(onDisk().slice(0, 3).map((task) => task.overview ?? null)).toEqual(["one", null, "three"]);
	});

	it("all fail when their write fails, and leave neither file nor memory changed", async () => {
		writes.fail = new Error("disk full");
		const outcomes = await Promise.allSettled([updateTask(project, IDS[0], { overview: "one" }), updateTask(project, IDS[0], { overview: "x" }, { ifStatus: "completed" }), updateTask(project, IDS[1], { overview: "two" })]);
		expect(outcomes.map((outcome) => outcome.status === "rejected" && String(outcome.reason))).toEqual(IDS.slice(0, 3).map(() => "Error: disk full"));
		expect((await loadTasks(project)).map((task) => task.overview)).toEqual(IDS.map(() => null));
		writes.fail = null;
		await updateTask(project, IDS[2], { overview: "three" });
		expect(onDisk().slice(0, 3).map((task) => task.overview ?? null)).toEqual([null, null, "three"]);
	});

	it("keep their unsaved board from whoever comes in after another process broke their lock", async () => {
		let release = () => {};
		writes.before = () => new Promise((resolve) => { release = resolve; });
		const stuck = updateTask(project, IDS[0], { overview: "one" });
		await vi.waitFor(() => expect(writes.board).toBe(1));
		writes.before = null;
		rmSync(`${file}.lock`, { recursive: true });
		const created = await addTask(project, "new");
		expect(onDisk().map((task) => task.id)).toEqual([...IDS, created.id]);
		await deleteTask(project, IDS[1]);
		expect(onDisk().map((task) => task.id)).not.toContain(IDS[1]);
		release();
		await stuck;
	});

	it("mix with creations and deletions, which keep a write of their own", async () => {
		const [created] = await Promise.all([addTask(project, "new"), updateTask(project, IDS[0], { overview: "one" }), deleteTask(project, IDS[1]), updateTask(project, IDS[2], { overview: "three" })]);
		expect(onDisk().map((task) => task.id).sort()).toEqual([...IDS.filter((id) => id !== IDS[1]), created.id].sort());
		expect(onDisk().filter((task) => task.overview).map((task) => task.overview)).toEqual(["one", "three"]);
		expect(existsSync(`${file}.lock`)).toBe(false);
	});
});

describe("shareBoardWrite", () => {
	it("runs a change in its caller's async context", async () => {
		const context = new AsyncLocalStorage<string>();
		const ask = (name: string) => context.run(name, () => shareBoardWrite(file, async () => context.getStore()));
		expect(await Promise.all([ask("first"), ask("second")])).toEqual(["first", "second"]);
	});

	it("lets go of the lock between two holds while changes keep coming", async () => {
		let holds = 0;
		let last: unknown = null;
		const again = async (left: number): Promise<void> => {
			await shareBoardWrite(file, async (board) => {
				if (board !== last) holds++;
				last = board;
				await new Promise((resolve) => setTimeout(resolve, 20));
			});
			if (left > 0) await again(left - 1);
		};
		await Promise.all(Array.from({ length: 4 }, () => again(3)));
		// 16 changes of 20 ms: at most three fit into the 50 ms a hold takes changes in.
		expect(holds).toBeGreaterThanOrEqual(5);
	});

	it("gives a waiting change up after the lock's patience, and not the one that runs", async () => {
		vi.useFakeTimers();
		let nested: unknown;
		const outer = shareBoardWrite(file, async () => {
			nested = await shareBoardWrite(file, async () => "never").catch((error: unknown) => error);
			return "done";
		});
		await vi.advanceTimersByTimeAsync(LOCK_PATIENCE_MS + 1);
		expect(await outer).toBe("done");
		expect(nested).toBeInstanceOf(FileLockTimeoutError);
	});

	it("fails like the file lock while another process keeps it", async () => {
		mkdirSync(`${file}.lock`);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const change = shareBoardWrite(file, async () => "never").catch((error: unknown) => error);
		await vi.advanceTimersByTimeAsync(LOCK_PATIENCE_MS + 1);
		expect(await change).toBeInstanceOf(FileLockTimeoutError);
		rmSync(`${file}.lock`, { recursive: true });
		await vi.advanceTimersByTimeAsync(LOCK_PATIENCE_MS);
		const next = shareBoardWrite(file, async () => "landed");
		await vi.advanceTimersByTimeAsync(100);
		expect(await next).toBe("landed");
	});
});
