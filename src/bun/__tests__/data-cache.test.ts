import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const { logDebug, testHome } = vi.hoisted(() => ({
	logDebug: vi.fn(),
	testHome: `${process.env.DEV3_TEST_ROOT}/data-cache`,
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: logDebug,
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: testHome,
}));

vi.mock("../cow-clone", () => ({
	detectClonePaths: vi.fn(() => Promise.resolve([])),
}));

vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

import { _resetDataCaches, loadTasks, saveTasks } from "../data";

const HOME = testHome;
const PROJECT_PATH = "/tmp/dev3-cache-project";
const SLUG = "tmp-dev3-cache-project";

function makeProject(overrides: Partial<Project> = {}): Project {
	return {
		id: "p1",
		path: PROJECT_PATH,
		name: "cache-project",
		defaultBaseBranch: "main",
		labels: [],
		customColumns: [],
		...overrides,
	} as Project;
}

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		seq: 1,
		projectId: "p1",
		title: "task one",
		description: "task one",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		labelIds: [],
		notes: [],
		customTitle: null,
		titleEditedByUser: false,
		customColumnId: null,
		overview: null,
		userOverview: null,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		tmuxSocket: "dev3",
		...overrides,
	} as Task;
}

function writeTasksFile(tasks: Task[]): void {
	mkdirSync(`${HOME}/data/${SLUG}`, { recursive: true });
	writeFileSync(`${HOME}/data/${SLUG}/tasks.json`, JSON.stringify(tasks, null, 2));
}

beforeEach(() => {
	rmSync(HOME, { recursive: true, force: true });
	mkdirSync(HOME, { recursive: true });
	_resetDataCaches();
	logDebug.mockClear();
});

describe("tasks read cache", () => {
	it("re-reads after saveTasks or an external write changes the file", async () => {
		const project = makeProject();
		writeTasksFile([makeTask()]);

		await loadTasks(project);
		await saveTasks(project, [makeTask(), makeTask({ id: "t2", seq: 2 })]);

		const reloaded = await loadTasks(project);
		expect(reloaded).toHaveLength(2);

		writeTasksFile([makeTask(), makeTask({ id: "t2", seq: 2 }), makeTask({ id: "t3", seq: 3 })]);
		// Force a distinct mtime in case writes land within the same clock tick.
		utimesSync(`${HOME}/data/${SLUG}/tasks.json`, new Date(), new Date(Date.now() + 5000));

		expect(await loadTasks(project)).toHaveLength(3);
	});
});

