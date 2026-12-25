import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Project, SharedImage, Task } from "../../shared/types";
import { dueSharedMediaIds, LARGE_SHARED_MEDIA_BYTES, sharedMediaRetention } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/shared-media-retention`);

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
}));

import { runSharedMediaRetention, tombstonePrunedClips } from "../shared-media-retention";

const DAY = 24 * 60 * 60 * 1000;
const CLOSED_AT = Date.parse("2026-11-01T00:00:00.000Z");
const LARGE = LARGE_SHARED_MEDIA_BYTES;
const STORE = `${TEST_HOME}/worktrees/my-project/shared-images`;

/** `n` large clips shown just before the close; index 0 is the oldest, so the newest has the highest index. */
function clips(n: number, overrides: (i: number) => Partial<SharedImage> = () => ({})): SharedImage[] {
	return Array.from({ length: n }, (_, i) => ({
		id: `c${i}`,
		storedPath: `${STORE}/shared-${i}.mp4`,
		originalPath: `/renders/${i}.mp4`,
		name: `${i}.mp4`,
		mime: "video/mp4",
		bytes: LARGE,
		createdAt: CLOSED_AT - DAY + i * 1000,
		...overrides(i),
	}));
}

function closedTask(media: SharedImage[], status: Task["status"] = "completed", id = "t1"): Task {
	return { id, status, movedAt: new Date(CLOSED_AT).toISOString(), updatedAt: new Date(CLOSED_AT).toISOString(), sharedVideos: media } as Task;
}

const due = (task: Task, at: number) => dueSharedMediaIds(task, at).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

describe("sharedMediaRetention tiers", () => {
	const task = closedTask(clips(20));

	it("keeps the newest 15 large clips in the first week, removing the rest at the close", () => {
		expect(due(task, CLOSED_AT - 1)).toEqual([]);
		expect(due(task, CLOSED_AT)).toEqual(["c0", "c1", "c2", "c3", "c4"]);
		expect(due(task, CLOSED_AT + 7 * DAY - 1)).toHaveLength(5);
	});
});

describe("sharedMediaRetention rollout grace", () => {
	// The machine's first retention run happens 10 days after this task closed.
	const START = CLOSED_AT + 10 * DAY;
	const task = closedTask(clips(20));

	it("removes nothing for a week after the first run from a task closed before it", () => {
		// Without the grace, the first run would cut this task straight to 3.
		expect(dueSharedMediaIds(task, START)).toHaveLength(17);
		expect(due(task, START)).toEqual([]);
		expect(due(task, START + 7 * DAY - 1)).toEqual([]);
	});

	function due(t: Task, at: number) {
		return dueSharedMediaIds(t, at, START);
	}
});

describe("sharedMediaRetention exemptions", () => {
	it("never touches an open task, whatever its age", () => {
		for (const status of ["in-progress", "review-by-user", "todo"] as Task["status"][]) {
			const task = closedTask(clips(20), status);
			expect(due(task, CLOSED_AT + 365 * DAY)).toEqual([]);
			expect(sharedMediaRetention(task).every((v) => v.removesAt === null && v.reason === "open-task")).toBe(true);
		}
	});

	it("never removes a pinned item, and a pin does not take a keep slot", () => {
		const task = closedTask(clips(5, (i) => (i === 4 || i === 0 ? { pinnedAt: 1 } : {})));
		expect(due(task, CLOSED_AT + 365 * DAY)).toEqual(["c1", "c2", "c3"]);
		// At day 30 the newest UNPINNED clip (c3) is the one kept.
		expect(due(task, CLOSED_AT + 30 * DAY)).toEqual(["c1", "c2"]);
		expect(sharedMediaRetention(task).find((v) => v.id === "c4")).toEqual({ id: "c4", removesAt: null, reason: "pinned" });
	});
});

describe("runSharedMediaRetention", () => {
	const project = { id: "p1", path: "/my/project" } as Project;

	beforeEach(() => {
		rmSync(TEST_HOME, { recursive: true, force: true });
		mkdirSync(STORE, { recursive: true });
	});
	afterAll(() => rmSync(TEST_HOME, { recursive: true, force: true }));

	function board(tasks: Task[]) {
		const updated: string[] = [];
		return {
			tasks,
			updated,
			loadProjects: async () => [project],
			loadTasks: async () => tasks,
			updateTaskWith: async <T>(_p: Project, taskId: string, mutator: (task: Task, all?: readonly Task[]) => { updates: Partial<Task>; result: T }) => {
				const idx = tasks.findIndex((t) => t.id === taskId);
				const { updates, result } = mutator(tasks[idx], tasks);
				tasks[idx] = { ...tasks[idx], ...updates };
				return { task: tasks[idx], result };
			},
			onTaskUpdated: (_p: Project, task: Task) => updated.push(task.id),
		};
	}

	it("deletes what is due on closed tasks as tombstones and leaves open tasks alone", async () => {
		const closed = closedTask(clips(17), "completed", "closed");
		const open = closedTask(clips(17, (i) => ({ id: `o${i}`, storedPath: `${STORE}/open-${i}.mp4` })), "in-progress", "open");
		for (const item of [...closed.sharedVideos!, ...open.sharedVideos!]) writeFileSync(item.storedPath, "x");
		const b = board([closed, open]);

		const result = await runSharedMediaRetention({ ...b, now: () => CLOSED_AT + DAY });

		expect(result).toMatchObject({ removed: 2, failed: 0 });
		expect(existsSync(closed.sharedVideos![0].storedPath)).toBe(false);
		expect(existsSync(closed.sharedVideos![1].storedPath)).toBe(false);
		expect(existsSync(closed.sharedVideos![2].storedPath)).toBe(true);
		expect(open.sharedVideos!.every((item) => existsSync(item.storedPath))).toBe(true);
		expect(b.tasks[0].sharedVideos!.slice(0, 2).every((item) => item.removedAt === CLOSED_AT + DAY)).toBe(true);
		expect(b.tasks[1].sharedVideos!.every((item) => !item.removedAt)).toBe(true);
		expect(b.updated).toEqual(["closed"]);
	});

	it("re-decides under the lock: a task reopened or a clip pinned after the snapshot loses nothing", async () => {
		const snapshot = [closedTask(clips(17), "completed", "reopened"), closedTask(clips(17, (i) => ({ id: `p${i}`, storedPath: `${STORE}/pin-${i}.mp4` })), "completed", "pinned")];
		for (const task of snapshot) for (const item of task.sharedVideos!) writeFileSync(item.storedPath, "x");
		// What the lock sees: the first task was reopened, every clip of the second was pinned.
		const locked = [
			{ ...snapshot[0], status: "in-progress" },
			{ ...snapshot[1], sharedVideos: snapshot[1].sharedVideos!.map((item) => ({ ...item, pinnedAt: 1 })) },
		] as Task[];
		const b = board(locked);
		const result = await runSharedMediaRetention({ ...b, loadTasks: async () => snapshot, now: () => CLOSED_AT + DAY });
		expect(result).toMatchObject({ removed: 0, failed: 0 });
		for (const task of snapshot) expect(task.sharedVideos!.every((item) => existsSync(item.storedPath))).toBe(true);
		expect(locked.flatMap((task) => task.sharedVideos!).every((item) => !item.removedAt)).toBe(true);
	});
});

describe("tombstonePrunedClips", () => {
	it("tombstones only clips whose file the prune reported unlinking, never a merely missing one", async () => {
		const tasks = [closedTask(clips(3), "completed", "closed")];
		const project = { id: "p1" } as Project;
		const media = tasks[0].sharedVideos!;
		const count = await tombstonePrunedClips(
			{
				now: () => 77,
				// Nothing exists: c1 and c2 look missing (say, an unmounted volume), but only c0 was pruned.
				exists: (_path: string) => false,
				loadProjects: async () => [project],
				loadTasks: async () => tasks,
				updateTaskWith: async <T>(_p: Project, taskId: string, mutator: (task: Task, all?: readonly Task[]) => { updates: Partial<Task>; result: T }) => {
					const idx = tasks.findIndex((t) => t.id === taskId);
					const { updates, result } = mutator(tasks[idx], tasks);
					tasks[idx] = { ...tasks[idx], ...updates };
					return { task: tasks[idx], result };
				},
			},
			[media[0].storedPath],
		);
		expect(count).toBe(1);
		expect(tasks[0].sharedVideos!.map((item) => item.removedAt)).toEqual([77, undefined, undefined]);
	});
});
