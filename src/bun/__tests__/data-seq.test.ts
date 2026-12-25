import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-seq`);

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

import { loadTasks, updateTask } from "../data";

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

function tasksBackupDirPath(): string {
	return `${TEST_HOME}/data/tmp-test-project/tasks-backups`;
}

function seedTasks(tasks: unknown[]): void {
	mkdirSync(dirname(tasksFilePath()), { recursive: true });
	writeFileSync(tasksFilePath(), JSON.stringify(tasks));
}

function readSavedTasks(): Task[] {
	return JSON.parse(readFileSync(tasksFilePath(), "utf8"));
}

function makeRawTask(overrides: Partial<Task> & { id: string }): Record<string, unknown> {
	return {
		projectId: "proj-1",
		title: "Task",
		description: "desc",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

// ============================================================
// Backfill tests
// ============================================================

describe("loadTasks — seq backfill", () => {
	it("keeps backfilled seq in memory without writing to disk, stable across loads", async () => {
		seedTasks([makeRawTask({ id: "a" }), makeRawTask({ id: "b" })]);

		const first = await loadTasks(testProject);
		expect(first.map((t) => t.seq)).toEqual([1, 2]);
		expect(readSavedTasks()[0].seq).toBeUndefined();
		expect((await loadTasks(testProject)).map((t) => t.seq)).toEqual([1, 2]);
	});
});

// ============================================================
// addTask seq tests
// ============================================================

// ============================================================
// addTask variant index tests
// ============================================================

describe("additive task fields", () => {
	it("preserves runtimeState and unknown fields across ordinary updates", async () => {
		seedTasks([{
			...makeRawTask({ id: "a", seq: 1 }),
			runtimeState: {
				runtime: "preparing",
				stage: "creating-worktree",
				runId: "run-1",
				updatedAt: 123,
			},
			futureFieldFromNewerVersion: { enabled: true },
		}]);

		await updateTask(testProject, "a", { title: "Updated title" });

		const saved = readSavedTasks()[0] as Task & { futureFieldFromNewerVersion?: { enabled: boolean } };
		expect(saved.runtimeState).toEqual({
			runtime: "preparing",
			stage: "creating-worktree",
			runId: "run-1",
			updatedAt: 123,
		});
		expect(saved.futureFieldFromNewerVersion).toEqual({ enabled: true });
	});
});

describe("tasks.json hourly backups", () => {
	it("does not block task save when backup write fails", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-04-22T10:00:00.000Z"));

		const originalTasks = [{ ...makeRawTask({ id: "a", title: "Original", description: "Original" }), seq: 1 }];
		seedTasks(originalTasks);

		// Make the backup dir unwritable by pre-creating a file where mkdir would put the dir
		const backupDir = tasksBackupDirPath();
		writeFileSync(backupDir, "block"); // file in place of directory → mkdir will fail

		await expect(updateTask(testProject, "a", { title: "Updated" })).resolves.toBeDefined();
		expect(readSavedTasks()[0].title).toBe("Updated");

		rmSync(backupDir);
	});
});
