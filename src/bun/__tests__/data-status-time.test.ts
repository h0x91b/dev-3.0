import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Project } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-status-time`);

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
}));

vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(TEST_HOME, { recursive: true });
});

afterEach(() => {
	vi.useRealTimers();
});

import { addProjectFocusMs, addTask, addTaskFocusMs, getTask, loadProjectFocus, updateTask } from "../data";
import { loadEffectiveTaskHistory } from "../task-blobs";

const testProject: Project = {
	id: "proj-1",
	name: "Test",
	path: "/tmp/test-project",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const MIN = 60_000;

describe("usage limit", () => {
	async function limitedTask() {
		const task = await addTask(testProject, "Limited task");
		return updateTask(testProject, task.id, { status: "user-questions", usageLimit: {} });
	}

	it("clears on resume, even after returning to questions", async () => {
		const task = await limitedTask();
		expect((await getTask(testProject, task.id))?.usageLimit).toEqual({});
		await updateTask(testProject, task.id, { status: "in-progress" });
		const next = await updateTask(testProject, task.id, { status: "user-questions" });
		expect(next.usageLimit).toBeUndefined();
	});

	it("clears when only the custom column changes", async () => {
		const task = await limitedTask();
		const moved = await updateTask(testProject, task.id, { customColumnId: "waiting" });
		expect(moved.status).toBe("user-questions");
		expect(moved.usageLimit).toBeUndefined();
	});

	it("clears on hibernation", async () => {
		const task = await limitedTask();
		const sleeping = await updateTask(testProject, task.id, { hibernated: true });
		expect(sleeping.usageLimit).toBeUndefined();
	});
});

describe("status-duration accumulation", () => {
	it("seeds statusEnteredAt at creation, then credits the leaving status on each transition", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-07-01T00:00:00.000Z"));
		const task = await addTask(testProject, "Timed task"); // todo @ t0
		expect(task.statusEnteredAt).toBe("2026-07-01T00:00:00.000Z");
		expect(task.statusDurations ?? {}).toEqual({});

		vi.setSystemTime(new Date("2026-07-01T00:10:00.000Z")); // +10m
		let u = await updateTask(testProject, task.id, { status: "in-progress" });
		expect(u.statusDurations).toEqual({ todo: 10 * MIN });
		expect(u.statusEnteredAt).toBe("2026-07-01T00:10:00.000Z");

		vi.setSystemTime(new Date("2026-07-01T00:40:00.000Z")); // +30m in-progress
		u = await updateTask(testProject, task.id, { status: "review-by-user" });
		expect(u.statusDurations).toEqual({ todo: 10 * MIN, "in-progress": 30 * MIN });

		vi.setSystemTime(new Date("2026-07-01T00:45:00.000Z")); // +5m review-by-user
		u = await updateTask(testProject, task.id, { status: "completed" });
		expect(u.statusDurations).toEqual({
			todo: 10 * MIN,
			"in-progress": 30 * MIN,
			"review-by-user": 5 * MIN,
		});

	});

	it("accumulates repeat visits to the same status", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-07-02T00:00:00.000Z"));
		const task = await addTask(testProject, "Bouncy");

		vi.setSystemTime(new Date("2026-07-02T00:05:00.000Z"));
		await updateTask(testProject, task.id, { status: "in-progress" }); // todo 5m

		vi.setSystemTime(new Date("2026-07-02T00:20:00.000Z"));
		await updateTask(testProject, task.id, { status: "user-questions" }); // in-progress 15m

		vi.setSystemTime(new Date("2026-07-02T00:25:00.000Z"));
		await updateTask(testProject, task.id, { status: "in-progress" }); // user-questions 5m

		vi.setSystemTime(new Date("2026-07-02T00:35:00.000Z"));
		const u = await updateTask(testProject, task.id, { status: "completed" }); // in-progress +10m
		expect(u.statusDurations).toEqual({
			todo: 5 * MIN,
			"in-progress": 25 * MIN, // 15 + 10
			"user-questions": 5 * MIN,
		});
	});

	it("does not touch status timing on non-status updates", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-07-03T00:00:00.000Z"));
		const task = await addTask(testProject, "T");
		vi.setSystemTime(new Date("2026-07-03T00:05:00.000Z"));
		const u = await updateTask(testProject, task.id, { overview: "hi" });
		expect(u.statusEnteredAt).toBe("2026-07-03T00:00:00.000Z"); // unchanged
		expect(u.statusDurations ?? {}).toEqual({});
	});
});

describe("addTaskFocusMs", () => {
	it("accumulates focus time without bumping updatedAt or history", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-07-04T00:00:00.000Z"));
		const task = await addTask(testProject, "T");
		const beforeUpdatedAt = task.updatedAt;

		vi.setSystemTime(new Date("2026-07-04T01:00:00.000Z"));
		await addTaskFocusMs(testProject, task.id, 90_000);
		await addTaskFocusMs(testProject, task.id, 30_000);

		const got = await getTask(testProject, task.id);
		expect(got.focusMs).toBe(120_000);
		expect(got.focusByHour).toBeUndefined(); // no split given (older caller shape)
		expect(got.updatedAt).toBe(beforeUpdatedAt);
		// History lives in the task's sidecar; still only the seeded 'created' entry.
		expect(await loadEffectiveTaskHistory(testProject, got)).toHaveLength(1);
	});

	it("merges the per-hour split into focusByHour alongside the counter", async () => {
		const task = await addTask(testProject, "T");
		await addTaskFocusMs(testProject, task.id, 90_000, { "493000": 60_000, "493001": 30_000 });
		await addTaskFocusMs(testProject, task.id, 15_000, { "493001": 15_000 });
		const got = await getTask(testProject, task.id);
		expect(got.focusMs).toBe(105_000);
		expect(got.focusByHour).toEqual({ "493000": 60_000, "493001": 45_000 });
	});

	it("ignores non-positive deltas and unknown task ids", async () => {
		const task = await addTask(testProject, "T");
		await addTaskFocusMs(testProject, task.id, 0);
		await addTaskFocusMs(testProject, task.id, -50);
		await addTaskFocusMs(testProject, "nope", 1000);
		const got = await getTask(testProject, task.id);
		expect(got.focusMs ?? 0).toBe(0);
	});
});

describe("addProjectFocusMs", () => {
	it("accumulates board time per project with its hour split, and ignores non-positive deltas", async () => {
		expect(await loadProjectFocus()).toEqual({});
		await addProjectFocusMs("p1", 90_000, { "493000": 60_000, "493001": 30_000 });
		await addProjectFocusMs("p1", 15_000, { "493001": 15_000 });
		await addProjectFocusMs("p2", 5_000, { "493001": 5_000 });
		await addProjectFocusMs("p2", 0, { "493001": 9_000 });
		expect(await loadProjectFocus()).toEqual({
			p1: { focusMs: 105_000, focusByHour: { "493000": 60_000, "493001": 45_000 } },
			p2: { focusMs: 5_000, focusByHour: { "493001": 5_000 } },
		});
	});

	it("normalizes malformed entries on read so readers and the next write never trip over them", async () => {
		writeFileSync(
			`${TEST_HOME}/project-focus.json`,
			JSON.stringify({
				p1: { focusMs: 5 },
				p2: "junk",
				p3: { focusMs: "x", focusByHour: { "493000": 100, "493001": "NaN", "493002": null, "493003": -4 } },
				p4: { focusMs: 7, focusByHour: [1, 2] },
			}),
		);
		expect(await loadProjectFocus()).toEqual({
			p1: { focusMs: 5, focusByHour: {} },
			p3: { focusMs: 0, focusByHour: { "493000": 100 } },
			p4: { focusMs: 7, focusByHour: {} },
		});
		await addProjectFocusMs("p1", 1_000, { "493000": 1_000 });
		expect((await loadProjectFocus()).p1).toEqual({ focusMs: 1_005, focusByHour: { "493000": 1_000 } });
	});

	it("leaves an unreadable file alone instead of rewriting it with one project", async () => {
		const file = `${TEST_HOME}/project-focus.json`;
		writeFileSync(file, "{ not json");
		await expect(addProjectFocusMs("p1", 1_000)).rejects.toThrow();
		expect(readFileSync(file, "utf8")).toBe("{ not json");
		expect(await loadProjectFocus()).toEqual({});
	});
});
