import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync } from "node:fs";
import type { Project, TaskHistoryEntry } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-history`);

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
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

import { addTask, updateTask } from "../data";
import { loadEffectiveTaskHistory } from "../task-blobs";

/**
 * A task's history no longer rides on the Task object — saving archives it into
 * the task's sidecar and leaves `history: []` in tasks.json. Every assertion
 * below is about the history a READER sees (`dev3 task show --history`), so they
 * go through the same merge that handler uses.
 */
async function historyOf(task: { id: string; history?: TaskHistoryEntry[] }): Promise<TaskHistoryEntry[]> {
	return loadEffectiveTaskHistory(testProject, task);
}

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

describe("task title/overview history", () => {
	it("appends a title or overview entry per edit, in a chronological, append-only log", async () => {
		const task = await addTask(testProject, "v1");
		await updateTask(testProject, task.id, { customTitle: "v2" });
		await updateTask(testProject, task.id, { overview: "o1" });
		const updated = await updateTask(testProject, task.id, { customTitle: "v3" });
		const history = await historyOf(updated);
		expect(history.map((entry) => entry.changed)).toEqual(["created", "title", "overview", "title"]);
		expect(history.map((entry) => entry.title)).toEqual(["v1", "v2", "v2", "v3"]);
		expect(history.map((entry) => entry.overview)).toEqual([null, null, "o1", "o1"]);
	});
});

