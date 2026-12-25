import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Project, SharedImage, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/shared-media-delete`);

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

import { deleteSharedMedia, isInProjectSharedMediaPool, planSharedMediaDelete, SharedMediaDeleteError } from "../shared-media-delete";

const STORE = `${TEST_HOME}/worktrees/my-project/shared-images`;
const SOURCE = `${TEST_HOME}/renders`;
const project = { id: "p1", path: "/my/project" } as Project;

function clip(id: string, overrides: Partial<SharedImage> = {}): SharedImage {
	return {
		id,
		storedPath: `${STORE}/shared-${id}.mp4`,
		originalPath: `${SOURCE}/${id}.mp4`,
		name: `${id}.mp4`,
		mime: "video/mp4",
		bytes: 100,
		createdAt: 1_000,
		...overrides,
	};
}

function taskWith(media: SharedImage[], id = "t1"): Task {
	return { id, sharedVideos: media } as Task;
}

/** An in-memory board: updateTaskWith applies the mutator to the stored task like data.updateTaskWith does. */
function board(tasks: Task[]) {
	return {
		tasks,
		updateTaskWith: async <T>(_project: Project, taskId: string, mutator: (task: Task, all?: readonly Task[]) => { updates: Partial<Task>; result: T }) => {
			const idx = tasks.findIndex((t) => t.id === taskId);
			const { updates, result } = mutator(tasks[idx], tasks);
			tasks[idx] = { ...tasks[idx], ...updates };
			return { task: tasks[idx], result };
		},
	};
}

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(STORE, { recursive: true });
	mkdirSync(SOURCE, { recursive: true });
});

afterAll(() => rmSync(TEST_HOME, { recursive: true, force: true }));

describe("planSharedMediaDelete", () => {
	it("refuses a record whose stored path lies outside the shared-images pool", () => {
		const outside = clip("a", { storedPath: `${TEST_HOME}/worktrees/my-project/uploads/a.mp4` });
		expect(() => planSharedMediaDelete(project, taskWith([outside]), [], ["a"])).toThrow(/outside the shared media pool/);
		const etc = clip("b", { storedPath: "/etc/hosts.mp4" });
		expect(() => planSharedMediaDelete(project, taskWith([etc]), [], ["b"])).toThrow(SharedMediaDeleteError);
	});

	it("accepts only a file directly in THIS project's pool: no traversal, no other project's pool", () => {
		expect(isInProjectSharedMediaPool(project, `${STORE}/shared-a.mp4`)).toBe(true);
		for (const path of [
			`${TEST_HOME}/worktrees/other-project/shared-images/shared-a.mp4`,
			`${TEST_HOME}/worktrees/../shared-images/shared-a.mp4`,
			`${STORE}/../../other-project/shared-images/shared-a.mp4`,
			`${STORE}/./shared-a.mp4`,
			`${STORE}/nested/shared-a.mp4`,
			"/repo/.dev3/worktrees/shared-images/shared-a.mp4",
		]) {
			expect(isInProjectSharedMediaPool(project, path), path).toBe(false);
		}
		const foreign = clip("f", { storedPath: `${TEST_HOME}/worktrees/other-project/shared-images/shared-f.mp4` });
		expect(() => planSharedMediaDelete(project, taskWith([foreign]), [], ["f"])).toThrow(/outside the shared media pool/);
	});

	it("refuses a stored file another live record still points at", () => {
		const a = clip("a");
		const other = taskWith([{ ...clip("z"), storedPath: a.storedPath }], "t2");
		expect(() => planSharedMediaDelete(project, taskWith([a]), [other], ["a"])).toThrow(/shared with another record/);
	});
});

describe("deleteSharedMedia", () => {
	it("tombstones the record and unlinks only the stored file", async () => {
		const a = clip("a");
		const keep = clip("b");
		writeFileSync(a.storedPath, "x".repeat(100));
		writeFileSync(keep.storedPath, "y".repeat(100));
		writeFileSync(a.originalPath, "x".repeat(50)); // rewritten after the show: no clone
		const b = board([taskWith([a, keep])]);

		const { task, summary } = await deleteSharedMedia(project, "t1", ["a"], { ...b, now: () => 42 });

		expect(existsSync(a.storedPath)).toBe(false);
		expect(existsSync(keep.storedPath)).toBe(true);
		expect(existsSync(a.originalPath)).toBe(true);
		expect(existsSync(STORE)).toBe(true);
		const removed = task.sharedVideos?.find((item) => item.id === "a");
		expect(removed).toMatchObject({ removedAt: 42, storedPath: a.storedPath, name: "a.mp4" });
		expect(task.sharedVideos?.find((item) => item.id === "b")?.removedAt).toBeUndefined();
		expect(summary).toMatchObject({ count: 1, bytes: 100, failed: [], skipped: [] });
	});

	it("revives the record when the unlink fails, so the user can retry", async () => {
		const a = clip("a");
		writeFileSync(a.storedPath, "x");
		const b = board([taskWith([a])]);
		const { task, summary } = await deleteSharedMedia(project, "t1", ["a"], {
			...b,
			unlink: () => { throw new Error("EBUSY: resource busy"); },
		});
		expect(summary.count).toBe(0);
		expect(summary.failed).toEqual([{ id: "a", reason: "EBUSY: resource busy" }]);
		expect(task.sharedVideos?.[0].removedAt).toBeUndefined();
		expect(existsSync(a.storedPath)).toBe(true);
	});

	it("touches nothing when a requested id is refused", async () => {
		const a = clip("a");
		writeFileSync(a.storedPath, "x");
		const outside = clip("o", { storedPath: `${TEST_HOME}/elsewhere.mp4` });
		writeFileSync(outside.storedPath, "x");
		const b = board([taskWith([a, outside])]);
		await expect(deleteSharedMedia(project, "t1", ["a", "o"], b)).rejects.toThrow(/outside the shared media pool/);
		expect(existsSync(a.storedPath)).toBe(true);
		expect(existsSync(outside.storedPath)).toBe(true);
		expect(b.tasks[0].sharedVideos?.every((item) => !item.removedAt)).toBe(true);
	});
});

describe("deleteSharedMedia sharer check", () => {
	it("plans from the board the lock hands it, so a sharer it holds blocks the delete", async () => {
		const a = clip("a");
		writeFileSync(a.storedPath, "x");
		const tasks = [taskWith([a])];
		const b = board(tasks);
		// Another task starts pointing at the same file after any earlier read, before the lock.
		tasks.push(taskWith([{ ...clip("z"), storedPath: a.storedPath }], "t2"));
		await expect(deleteSharedMedia(project, "t1", ["a"], b)).rejects.toThrow(/shared with another record/);
		expect(existsSync(a.storedPath)).toBe(true);
	});
});

