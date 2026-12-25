import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

import { _resetDataCaches, addTask, deleteTask, loadTasks, setTaskPriority, updateTask, updateTaskWith } from "../data";

const project = { id: "p1", name: "queue", path: "/tmp/board-queue", defaultBaseBranch: "main", labels: [], customColumns: [] } as unknown as Project;
const dir = `${home}/data/tmp-board-queue`;
const file = `${dir}/tasks.json`;
const IDS = Array.from({ length: 12 }, (_, i) => `task-${i}`);
const seedTask = (id: string, i: number) => ({
	id, seq: i + 1, title: id, description: id, projectId: "p1", status: "todo", priority: "P3", relations: [], history: [], notes: [], labelIds: [],
	createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
});
const onDisk = () => JSON.parse(readFileSync(file, "utf8")) as Task[];

beforeEach(() => {
	rmSync(home, { recursive: true, force: true });
	mkdirSync(dir, { recursive: true });
	writeFileSync(file, JSON.stringify(IDS.map(seedTask)));
	_resetDataCaches();
	Object.assign(writes, { board: 0, fail: null, before: null });
});
afterEach(() => void vi.useRealTimers());

describe("changes that wait together", () => {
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
});

