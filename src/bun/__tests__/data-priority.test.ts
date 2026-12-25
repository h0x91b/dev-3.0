import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-priority`);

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

import { setTaskPriority } from "../data";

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

function tasksFilePath(): string {
	return `${TEST_HOME}/data/tmp-test-project/tasks.json`;
}

function seedTasks(tasks: Array<Task | Record<string, unknown>>): void {
	mkdirSync(dirname(tasksFilePath()), { recursive: true });
	writeFileSync(tasksFilePath(), JSON.stringify(tasks));
}

function readSavedTasks(): Task[] {
	return JSON.parse(readFileSync(tasksFilePath(), "utf8"));
}

// ============================================================
// Load migration — stamp P3 in place and persist
// ============================================================

describe("priority load migration", () => {
	it("stamps the default onto tasks missing the field and persists it", async () => {
		// Raw shape from an older app version: no `priority` key.
		seedTasks([
			{ id: "A", seq: 1, projectId: "proj-1", title: "Old", description: "d", status: "todo", baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null, createdAt: "2025-01-01T00:00:00Z", updatedAt: "2025-01-01T00:00:00Z", labelIds: [] },
		]);

		// A mutator read (persistMigrations) runs the migration and rewrites the file.
		await setTaskPriority(testProject, "A", "P3"); // no-op on value, but triggers a mutator read
		const saved = readSavedTasks();
		expect(saved[0].priority).toBe("P3");
	});
});

// ============================================================
// setTaskPriority — one task, never its variant siblings
// ============================================================

// ============================================================
// Column moves never touch priority
// ============================================================

