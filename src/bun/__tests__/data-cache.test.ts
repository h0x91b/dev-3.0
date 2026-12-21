import { describe, it, expect, vi, beforeEach } from "vitest";
import { mkdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { readTaskIndex, taskFileIdentity, taskIndexPath } from "../../shared/task-context-index";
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

import { _resetDataCaches, loadProjects, loadTasks, saveTasks } from "../data";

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

function writeProjectsFile(projects: Project[]): void {
	mkdirSync(HOME, { recursive: true });
	writeFileSync(`${HOME}/projects.json`, JSON.stringify(projects, null, 2));
}

function loadingTasksLogCount(): number {
	return logDebug.mock.calls.filter(([msg]) => msg === "Loading tasks").length;
}

function loadingProjectsLogCount(): number {
	return logDebug.mock.calls.filter(([msg]) => msg === "Loading all projects").length;
}

beforeEach(() => {
	rmSync(HOME, { recursive: true, force: true });
	mkdirSync(HOME, { recursive: true });
	_resetDataCaches();
	logDebug.mockClear();
});

describe("CLI context index", () => {
	const file = `${HOME}/data/${SLUG}/tasks.json`;

	it("publishes ordered identities without task content on save", async () => {
		await saveTasks(makeProject(), [makeTask(), makeTask({ id: "t2", seq: 2, agentId: "builtin-claude" })]);
		expect(readTaskIndex(file, taskFileIdentity(file))).toEqual([
			{ id: "t1", seq: 1, agentId: null },
			{ id: "t2", seq: 2, agentId: "builtin-claude" },
		]);
	});

	it("keeps the board save successful when the index cannot be written", async () => {
		mkdirSync(taskIndexPath(file), { recursive: true });
		await saveTasks(makeProject(), [makeTask()]);
		expect(await loadTasks(makeProject())).toMatchObject([{ id: "t1" }]);
	});
});

describe("tasks read cache", () => {
	it("serves repeated loads from cache as independent copies, without re-reading the file", async () => {
		const project = makeProject();
		writeTasksFile([makeTask()]);

		const first = await loadTasks(project);
		expect(first).toHaveLength(1);
		expect(loadingTasksLogCount()).toBe(1);

		const second = await loadTasks(project);
		expect(second).toHaveLength(1);
		expect(second[0].id).toBe("t1");
		// Cache hit: no second disk read.
		expect(loadingTasksLogCount()).toBe(1);

		// Cache hits return independent copies.
		expect(second).not.toBe(first);
		expect(second[0]).not.toBe(first[0]);

		first[0].title = "mutated";
		first.push(makeTask({ id: "phantom" }));
		const third = await loadTasks(project);
		expect(third).toHaveLength(1);
		expect(third[0].title).toBe("task one");
	});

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

	// Every write in data.ts lands via atomicWriteFile's rename(), so a replaced
	// file always has a new inode. That makes the cache safe even when the new
	// payload has the identical byte length AND the timestamps are forced back —
	// the case that would otherwise serve a stale board (missing task) forever.
	it("re-reads a same-size, same-mtime replacement (inode differs)", async () => {
		const project = makeProject();
		const file = `${HOME}/data/${SLUG}/tasks.json`;
		const frozen = new Date("2026-05-05T05:05:05.000Z");

		writeTasksFile([makeTask({ id: "aaaaa" })]);
		utimesSync(file, frozen, frozen);
		expect((await loadTasks(project))[0].id).toBe("aaaaa");
		expect(loadingTasksLogCount()).toBe(1);
		const before = statSync(file, { bigint: true });

		writeFileSync(`${file}.swap`, JSON.stringify([makeTask({ id: "bbbbb" })], null, 2));
		renameSync(`${file}.swap`, file);
		utimesSync(file, frozen, frozen);

		// Only the inode may differ — size and mtime are byte-for-byte identical.
		const after = statSync(file, { bigint: true });
		expect(after.size).toBe(before.size);
		expect(after.mtimeNs).toBe(before.mtimeNs);

		const reloaded = await loadTasks(project);
		expect(reloaded[0].id).toBe("bbbbb");
		expect(loadingTasksLogCount()).toBe(2);
	});

	it("still returns empty list when tasks file is missing", async () => {
		const project = makeProject();
		const tasks = await loadTasks(project);
		expect(tasks).toEqual([]);
	});
});

describe("projects read cache", () => {
	it("serves repeated loads from cache and re-reads after external change", async () => {
		writeProjectsFile([makeProject()]);

		const first = await loadProjects();
		expect(first).toHaveLength(1);
		expect(loadingProjectsLogCount()).toBe(1);

		const second = await loadProjects();
		expect(second).toHaveLength(1);
		expect(loadingProjectsLogCount()).toBe(1);
		second[0].name = "mutated"; // cache hits are independent copies
		expect((await loadProjects())[0].name).toBe("cache-project");
		expect(loadingProjectsLogCount()).toBe(1);

		writeProjectsFile([makeProject(), makeProject({ id: "p2", path: "/tmp/dev3-cache-project-2" })]);
		utimesSync(`${HOME}/projects.json`, new Date(), new Date(Date.now() + 5000));
		const third = await loadProjects();
		expect(third).toHaveLength(2);
	});
});
