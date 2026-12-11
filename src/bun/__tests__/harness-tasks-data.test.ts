import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const { testHome } = vi.hoisted(() => ({ testHome: `${process.env.DEV3_TEST_ROOT}/harness-tasks-data` }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: testHome }));
vi.mock("../cow-clone", () => ({ detectClonePaths: vi.fn(() => Promise.resolve([])) }));
vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

import * as data from "../data";
import {
	_resetHarnessVisibility,
	isHiddenHarnessTaskId,
	pushNamesHiddenHarnessTask,
	setOwnHarnessEnabled,
} from "../harness-visibility";

const PROJECT_PATH = "/tmp/dev3-harness-project";
const DATA_DIR = `${testHome}/data/tmp-dev3-harness-project`;
const BOARD_FILE = `${DATA_DIR}/tasks.json`;
const HARNESS_FILE = `${DATA_DIR}/harness-tasks.json`;

const project = {
	id: "p1",
	path: PROJECT_PATH,
	name: "harness-project",
	defaultBaseBranch: "main",
	labels: [],
	customColumns: [],
} as unknown as Project;

function readFile(file: string): Task[] {
	return JSON.parse(readFileSync(file, "utf8")) as Task[];
}

function boardRecord(overrides: Partial<Task>): Task {
	return {
		id: "b0000000-0000-0000-0000-000000000000",
		seq: 1,
		projectId: "p1",
		title: "board",
		description: "board",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		tmuxSocket: "dev3",
		...overrides,
	} as Task;
}

beforeEach(() => {
	rmSync(testHome, { recursive: true, force: true });
	mkdirSync(DATA_DIR, { recursive: true });
	data._resetDataCaches();
	_resetHarnessVisibility();
});

describe("harness-tasks.json", () => {
	it("refuses to create a harness task while the setting is off", async () => {
		await expect(data.addTask(project, "run it", "todo", { agentHost: "harness" })).rejects.toThrow(/Own harness/);
		expect(existsSync(HARNESS_FILE)).toBe(false);
	});

	it("keeps harness tasks out of tasks.json and allocates seqs across both files", async () => {
		setOwnHarnessEnabled(true);
		const board = await data.addTask(project, "board task");
		const harness = await data.addTask(project, "harness task", "todo", { agentHost: "harness" });
		const next = await data.addTask(project, "another board task");

		expect([board.seq, harness.seq, next.seq]).toEqual([1, 2, 3]);
		expect(readFile(BOARD_FILE).map((t) => t.id)).toEqual([board.id, next.id]);
		expect(readFile(HARNESS_FILE).map((t) => t.id)).toEqual([harness.id]);
		expect(harness.agentHost).toBe("harness");
	});

	it("never creates the harness file for a board without harness tasks", async () => {
		await data.addTask(project, "board task");
		expect(existsSync(HARNESS_FILE)).toBe(false);
	});
});

describe("the read seam while the setting is off", () => {
	async function seed(): Promise<{ board: Task; harness: Task }> {
		setOwnHarnessEnabled(true);
		const board = await data.addTask(project, "board task");
		const harness = await data.addTask(project, "harness task", "todo", { agentHost: "harness" });
		setOwnHarnessEnabled(false);
		return { board, harness };
	}

	it("hides harness tasks from loadTasks and getTask but not from loadTasksUnfiltered", async () => {
		const { board, harness } = await seed();
		expect((await data.loadTasks(project)).map((t) => t.id)).toEqual([board.id]);
		await expect(data.getTask(project, harness.id)).rejects.toThrow(/Task not found/);
		expect((await data.loadTasksUnfiltered(project)).map((t) => t.id)).toEqual([board.id, harness.id]);
		expect((await data.loadHiddenHarnessTasks(project)).map((t) => t.id)).toEqual([harness.id]);

		setOwnHarnessEnabled(true);
		expect((await data.loadTasks(project)).map((t) => t.id)).toEqual([board.id, harness.id]);
		expect(await data.loadHiddenHarnessTasks(project)).toEqual([]);
	});

	it("never erases a hidden harness task when a board task is written", async () => {
		const { board, harness } = await seed();
		await data.updateTask(project, board.id, { title: "renamed" });
		await data.deleteTask(project, board.id);
		expect(readFile(HARNESS_FILE).map((t) => t.id)).toEqual([harness.id]);
	});

	it("keeps hidden harness tasks when a caller replaces the board it could see", async () => {
		const { board, harness } = await seed();
		await data.saveTasks(project, (await data.loadTasks(project)).map((t) => ({ ...t, title: "x" })));
		expect(readFile(BOARD_FILE).map((t) => t.id)).toEqual([board.id]);
		expect(readFile(HARNESS_FILE).map((t) => t.id)).toEqual([harness.id]);
	});

	it("remembers hidden ids so the push seam drops their events", async () => {
		const { board, harness } = await seed();
		await data.loadTasks(project);
		expect(isHiddenHarnessTaskId(harness.id)).toBe(true);
		expect(isHiddenHarnessTaskId(board.id)).toBe(false);
		expect(pushNamesHiddenHarnessTask({ taskId: harness.id })).toBe(true);
		expect(pushNamesHiddenHarnessTask({ projectId: "p1", task: { ...board, agentHost: "harness" } })).toBe(true);
		expect(pushNamesHiddenHarnessTask({ projectId: "p1", task: board })).toBe(false);
		setOwnHarnessEnabled(true);
		expect(pushNamesHiddenHarnessTask({ taskId: harness.id })).toBe(false);
	});
});

describe("seq collisions an older build can cause", () => {
	it("re-seqs the harness task, keeps its id and records the old seq as an alias", async () => {
		setOwnHarnessEnabled(true);
		const harness = await data.addTask(project, "harness task", "todo", { agentHost: "harness" });
		// An older build allocates from tasks.json alone, so it hands out seq 1 again.
		writeFileSync(BOARD_FILE, JSON.stringify([boardRecord({ id: "old00000-0000-0000-0000-000000000000", seq: harness.seq })]));
		data._resetDataCaches();

		const read = (await data.loadTasks(project)).find((t) => t.id === harness.id)!;
		expect(read.seq).toBe(2);
		expect(read.seqAliases).toEqual([1]);
		// A pure read does not write; the next mutator read persists the repair.
		expect(readFile(HARNESS_FILE)[0].seq).toBe(1);
		await data.updateTask(project, "old00000-0000-0000-0000-000000000000", { title: "touched" });
		expect(readFile(HARNESS_FILE)[0]).toMatchObject({ id: harness.id, seq: 2, seqAliases: [1] });
	});

	it("does not treat variants sharing one group as a collision", () => {
		const board = [boardRecord({ id: "a", seq: 5, groupId: "g1", variantIndex: 1 })];
		const harness = [boardRecord({ id: "b", seq: 5, groupId: "g1", variantIndex: 2, agentHost: "harness" })];
		expect(data.resolveHarnessSeqCollisions(board, harness)).toBe(false);
		expect(harness[0].seq).toBe(5);
	});
});

describe("a broken harness-tasks.json", () => {
	const BROKEN = "{ not json";

	it("leaves every board write working and the broken file untouched", async () => {
		const board = await data.addTask(project, "board task");
		writeFileSync(HARNESS_FILE, BROKEN);
		data._resetDataCaches();

		const added = await data.addTask(project, "another board task");
		await data.updateTask(project, board.id, { title: "renamed" });
		expect(readFile(BOARD_FILE).map((t) => [t.id, t.title])).toEqual([[board.id, "renamed"], [added.id, "another board task"]]);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe(BROKEN);
	});

	it("refuses a new harness task rather than writing over the records it cannot read", async () => {
		setOwnHarnessEnabled(true);
		writeFileSync(HARNESS_FILE, BROKEN);
		await expect(data.addTask(project, "harness task", "todo", { agentHost: "harness" })).rejects.toThrow(/cannot be read/);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe(BROKEN);
	});
});
