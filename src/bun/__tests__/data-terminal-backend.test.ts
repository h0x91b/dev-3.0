import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/data-terminal-backend`);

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
	_resetDataCaches();
});

import { _resetDataCaches, loadTasks, readTaskTerminalBackend, setTaskTerminalBackend, updateTask } from "../data";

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

/** Raw on-disk shape written by a build that predates `terminalBackend`. */
function legacyRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "A",
		seq: 1,
		projectId: "proj-1",
		title: "Old task",
		description: "d",
		status: "todo",
		priority: "P3",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		labelIds: [],
		...overrides,
	};
}

function seedTasks(tasks: Array<Record<string, unknown>>): void {
	mkdirSync(dirname(tasksFilePath()), { recursive: true });
	writeFileSync(tasksFilePath(), JSON.stringify(tasks, null, 2));
}

function readSavedTasks(): Array<Record<string, unknown>> {
	return JSON.parse(readFileSync(tasksFilePath(), "utf8"));
}

/** Fresh process / app reload: nothing may be served from an in-memory cache. */
async function reloadTasks(): Promise<Task[]> {
	_resetDataCaches();
	return loadTasks(testProject);
}

// ============================================================
// Legacy records — absence means effective tmux, forever
// ============================================================

describe("legacy records without terminalBackend", () => {
	it("decodes to effective tmux and is never backfilled by a cold read, a cached read, or an unrelated write", async () => {
		seedTasks([legacyRecord()]);
		const [task] = await loadTasks(testProject);
		expect(readTaskTerminalBackend(task)).toEqual({ ok: true, backend: "tmux", present: false });
		expect(readSavedTasks()[0]).not.toHaveProperty("terminalBackend");

		const [warm] = await loadTasks(testProject); // second read hits the tasks cache
		expect(warm).not.toHaveProperty("terminalBackend");

		await updateTask(testProject, "A", { status: "in-progress" });
		const saved = readSavedTasks()[0];
		expect(saved.status).toBe("in-progress");
		expect(saved).not.toHaveProperty("terminalBackend");
	});
});

// ============================================================
// New tasks on Windows — stamped at creation, never by the resolver
// ============================================================

// ============================================================
// The machine-local new-task preference, through the creation seam
// ============================================================

// ============================================================
// Explicit identities — persistence and round-trip
// ============================================================

// ============================================================
// Invalid stored values — fail honestly, never select native
// ============================================================

// ============================================================
// Cache paths
// ============================================================

// ============================================================
// old → new → old compatibility
// ============================================================

describe("old/new/old compatibility", () => {
	/** An older build rewrites the file: it spreads unknown fields through untouched. */
	function simulateOldVersionWrite(mutate: (task: Record<string, unknown>) => void): void {
		const tasks = readSavedTasks();
		for (const task of tasks) mutate(task);
		writeFileSync(tasksFilePath(), JSON.stringify(tasks, null, 2));
	}

	it("keeps the identity when an older build edits the same record", async () => {
		seedTasks([legacyRecord()]);
		await setTaskTerminalBackend(testProject, "A", "native");

		simulateOldVersionWrite((t) => {
			t.title = "Edited by an old build";
			t.updatedAt = "2026-01-01T00:00:00Z";
		});

		const [reloaded] = await reloadTasks();
		expect(reloaded.title).toBe("Edited by an old build");
		expect(readTaskTerminalBackend(reloaded)).toEqual({ ok: true, backend: "native", present: true });

		// An older build dropping the field degrades back to effective tmux, not native.
		simulateOldVersionWrite((t) => {
			delete t.terminalBackend; // a hypothetical old build that rebuilt the record
		});
		const [dropped] = await reloadTasks();
		expect(readTaskTerminalBackend(dropped)).toEqual({ ok: true, backend: "tmux", present: false });
	});
});
