import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-movements`);

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
	OPS_DIR: `${TEST_HOME}/ops`,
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

import { addTask, getTask, updateTask, _resetDataCaches } from "../data";

const testProject: Project = {
	id: "proj-1",
	name: "Test",
	path: "/tmp/test-movements",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const TASKS_FILE = `${TEST_HOME}/data/tmp-test-movements/tasks.json`;

function readTasksFile(): Task[] {
	return JSON.parse(readFileSync(TASKS_FILE, "utf8")) as Task[];
}

describe("board movements are recorded because nothing else retains them", () => {
	// Creation is stamped at its column; completion is not its own kind but the
	// destination of an ordinary move, so nothing double-fires.
	it("stamps creation, then appends one movement per status change, keeping where it came from", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-05T09:00:00.000Z"));
		const task = await addTask(testProject, "Moving task");

		vi.setSystemTime(new Date("2026-09-05T09:10:00.000Z"));
		await updateTask(testProject, task.id, { status: "in-progress" });
		vi.setSystemTime(new Date("2026-09-05T09:20:00.000Z"));
		const done = await updateTask(testProject, task.id, { status: "completed" });

		expect(done.movements?.map((m) => [m.kind, m.from ?? null, m.to, m.at])).toEqual([
			["created", null, "todo", "2026-09-05T09:00:00.000Z"],
			["status", "todo", "in-progress", "2026-09-05T09:10:00.000Z"],
			["status", "in-progress", "completed", "2026-09-05T09:20:00.000Z"],
		]);
	});

	// The on-disk invariants in AGENTS.md: a version that has never heard of
	// `movements` must round-trip the field rather than erase it.
	it("survives a write by a version that does not know the field", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-05T09:00:00.000Z"));
		const task = await addTask(testProject, "Round-tripped task");
		vi.setSystemTime(new Date("2026-09-05T09:05:00.000Z"));
		await updateTask(testProject, task.id, { status: "in-progress" });
		const before = readTasksFile();
		expect(before[0].movements).toHaveLength(2);

		// Exactly what an older version does: parse tasks.json into objects it
		// types without `movements`, touch a field it does know, serialize back.
		const asOldVersion = JSON.parse(readFileSync(TASKS_FILE, "utf8")) as Array<Record<string, unknown>>;
		asOldVersion[0] = { ...asOldVersion[0], title: "Renamed by an old build" };
		writeFileSync(TASKS_FILE, JSON.stringify(asOldVersion, null, 2));
		_resetDataCaches();

		const after = await getTask(testProject, task.id);
		expect(after?.title).toBe("Renamed by an old build");
		expect(after?.movements).toEqual(before[0].movements);
	});
});
