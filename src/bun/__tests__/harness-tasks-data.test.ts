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
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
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

/** The dev3 records exactly as `tasks.json` holds them: what a hidden save must leave untouched, byte for byte. */
function dev3Bytes(): string[] {
	return (JSON.parse(readFileSync(BOARD_FILE, "utf8")) as Task[]).filter((t) => t.agentId === DEV3_AGENT_ID).map((t) => JSON.stringify(t));
}

describe("dev3 tasks in tasks.json (dev3-harness-is-a-launch-variant)", () => {
	it("refuses to create a dev3 task while the setting is off", async () => {
		await expect(data.addTask(project, "run it", "todo", { agentId: DEV3_AGENT_ID })).rejects.toThrow(/Own harness/);
		expect(existsSync(BOARD_FILE)).toBe(false);
	});

	it("keeps a dev3 task in tasks.json beside every other task and never writes the legacy file", async () => {
		setOwnHarnessEnabled(true);
		const board = await data.addTask(project, "board task");
		const dev3 = await data.addTask(project, "dev3 task", "todo", { agentId: DEV3_AGENT_ID });
		expect(readFile(BOARD_FILE).map((t) => [t.id, t.agentId])).toEqual([[board.id, null], [dev3.id, DEV3_AGENT_ID]]);
		expect(existsSync(HARNESS_FILE)).toBe(false);
	});

	it("never turns a dev3 task into a terminal task, whatever a launch path stamps", async () => {
		setOwnHarnessEnabled(true);
		const dev3 = await data.addTask(project, "dev3 task", "todo", { agentId: DEV3_AGENT_ID });
		const updated = await data.updateTask(project, dev3.id, { agentId: "builtin-claude", configId: "claude-default", accountId: "acc", status: "in-progress" });
		expect(updated).toMatchObject({ agentId: DEV3_AGENT_ID, configId: null, status: "in-progress" });
		expect(updated.accountId).toBeUndefined();
	});
});

describe("hidden while the setting is off (S4)", () => {
	async function seed(): Promise<{ board: Task; dev3: Task }> {
		setOwnHarnessEnabled(true);
		const board = await data.addTask(project, "board task");
		const dev3 = await data.addTask(project, "dev3 task", "todo", { agentId: DEV3_AGENT_ID, groupId: "g1", variantIndex: 1 });
		setOwnHarnessEnabled(false);
		return { board, dev3 };
	}

	it("hides dev3 tasks from loadTasks and getTask but not from loadTasksUnfiltered", async () => {
		const { board, dev3 } = await seed();
		expect((await data.loadTasks(project)).map((t) => t.id)).toEqual([board.id]);
		await expect(data.getTask(project, dev3.id)).rejects.toThrow(/Task not found/);
		expect((await data.loadTasksUnfiltered(project)).map((t) => t.id)).toEqual([board.id, dev3.id]);
		expect((await data.loadHiddenHarnessTasks(project)).map((t) => t.id)).toEqual([dev3.id]);

		setOwnHarnessEnabled(true);
		expect((await data.loadTasks(project)).map((t) => t.id)).toEqual([board.id, dev3.id]);
		expect(await data.loadHiddenHarnessTasks(project)).toEqual([]);
	});

	it("leaves the hidden records byte for byte through every save path", async () => {
		const { board, dev3 } = await seed();
		await data.updateTask(project, board.id, { title: "renamed" });
		expect((await data.loadTasksUnfiltered(project)).find((t) => t.id === dev3.id)).toMatchObject({ title: "dev3 task", agentId: DEV3_AGENT_ID });
		// The first write moved cold payload (history) to its sidecar; from here on the record must not change at all.
		const before = dev3Bytes();
		await data.updateTaskWith(project, board.id, () => ({ updates: { overview: "note" }, result: null }));
		await data.saveTasks(project, (await data.loadTasks(project)).map((t) => ({ ...t, title: "x" })));
		await data.addTask(project, "added while off");
		await data.deleteTask(project, board.id);
		expect(dev3Bytes()).toEqual(before);
		expect(before).toHaveLength(1);
	});

	it("allocates around hidden records: no new task takes a hidden seq, no new variant a hidden index", async () => {
		const { dev3 } = await seed();
		const next = await data.addTask(project, "after");
		expect(next.seq).toBe(dev3.seq + 1);
		const sibling = await data.addTask(project, "sibling", "todo", { groupId: "g1", autoVariantIndex: true, seq: dev3.seq });
		expect(sibling.variantIndex).toBe(2);
	});

	it("remembers hidden ids so the push seam drops their events", async () => {
		const { board, dev3 } = await seed();
		await data.loadTasks(project);
		expect(isHiddenHarnessTaskId(dev3.id)).toBe(true);
		expect(isHiddenHarnessTaskId(board.id)).toBe(false);
		expect(pushNamesHiddenHarnessTask({ taskId: dev3.id })).toBe(true);
		expect(pushNamesHiddenHarnessTask({ projectId: "p1", task: { ...board, agentId: DEV3_AGENT_ID } })).toBe(true);
		expect(pushNamesHiddenHarnessTask({ projectId: "p1", task: board })).toBe(false);
		setOwnHarnessEnabled(true);
		expect(pushNamesHiddenHarnessTask({ taskId: dev3.id })).toBe(false);
	});
});

describe("the one-time import of harness-tasks.json", () => {
	const legacy = (overrides: Record<string, unknown>) => ({ ...boardRecord({}), agentHost: "harness", agentId: null, ...overrides });

	function seedLegacy(): void {
		writeFileSync(BOARD_FILE, JSON.stringify([boardRecord({ id: "board000-0000-0000-0000-000000000000", seq: 1 })]));
		writeFileSync(HARNESS_FILE, JSON.stringify([
			legacy({ id: "h1000000-0000-0000-0000-000000000000", seq: 1, title: "collides", seqAliases: [3], worktreePath: "/x/harness-worktrees/p/h1000000/worktree" }),
			legacy({ id: "h2000000-0000-0000-0000-000000000000", seq: 2, title: "free" }),
			legacy({ id: "h3000000-0000-0000-0000-000000000000", seq: 4, title: "done before", importedAt: "2026-12-01T00:00:00.000Z" }),
		]));
	}

	it("shows not-yet-imported records on a pure read without writing anything", async () => {
		seedLegacy();
		const legacyBytes = readFileSync(HARNESS_FILE, "utf8");
		setOwnHarnessEnabled(true);
		const tasks = await data.loadTasks(project);
		expect(tasks.map((t) => [t.title, t.seq, t.agentId])).toEqual([["board", 1, null], ["collides", 3, DEV3_AGENT_ID], ["free", 2, DEV3_AGENT_ID]]);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe(legacyBytes);
		expect(readFile(BOARD_FILE)).toHaveLength(1);
	});

	it("copies them into tasks.json, stamps importedAt in place, and is a no-op the second time", async () => {
		seedLegacy();
		await data.importLegacyHarnessTasks(project);
		const board = readFile(BOARD_FILE);
		expect(board.map((t) => [t.id.slice(0, 2), t.seq, t.agentId])).toEqual([["bo", 1, null], ["h1", 3, DEV3_AGENT_ID], ["h2", 2, DEV3_AGENT_ID]]);
		const imported = board.find((t) => t.id.startsWith("h1")) as Task & Record<string, unknown>;
		expect(imported.worktreePath).toBe("/x/harness-worktrees/p/h1000000/worktree");
		expect(["agentHost", "seqAliases", "importedAt"].filter((key) => key in imported)).toEqual([]);
		const stamped = JSON.parse(readFileSync(HARNESS_FILE, "utf8")) as Array<{ id: string; importedAt?: string }>;
		expect(stamped.map((r) => [r.id.slice(0, 2), typeof r.importedAt])).toEqual([["h1", "string"], ["h2", "string"], ["h3", "string"]]);
		expect(stamped[2].importedAt).toBe("2026-12-01T00:00:00.000Z");

		const boardBytes = readFileSync(BOARD_FILE, "utf8");
		const legacyBytes = readFileSync(HARNESS_FILE, "utf8");
		data._resetDataCaches();
		await data.importLegacyHarnessTasks(project);
		expect(readFileSync(BOARD_FILE, "utf8")).toBe(boardBytes);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe(legacyBytes);
	});

	it("imports whatever the setting says, and the imported tasks are then simply hidden", async () => {
		seedLegacy();
		await data.importLegacyHarnessTasks(project);
		expect((await data.loadTasks(project)).map((t) => t.title)).toEqual(["board"]);
		expect(readFile(BOARD_FILE)).toHaveLength(3);
	});

	it("only stamps a record a crash left already copied", async () => {
		seedLegacy();
		const copied = { ...boardRecord({ id: "h2000000-0000-0000-0000-000000000000", seq: 2, title: "free" }), agentId: DEV3_AGENT_ID };
		writeFileSync(BOARD_FILE, JSON.stringify([boardRecord({ id: "board000-0000-0000-0000-000000000000", seq: 1 }), copied]));
		await data.importLegacyHarnessTasks(project);
		expect(readFile(BOARD_FILE).filter((t) => t.id.startsWith("h2"))).toHaveLength(1);
	});

	it("imports nothing from a broken file, leaves it alone, and keeps the board working", async () => {
		const board = await data.addTask(project, "board task");
		writeFileSync(HARNESS_FILE, "{ not json");
		data._resetDataCaches();
		await data.importLegacyHarnessTasks(project);
		await data.updateTask(project, board.id, { title: "renamed" });
		expect(readFile(BOARD_FILE).map((t) => t.title)).toEqual(["renamed"]);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe("{ not json");
	});

	it("keeps variants of one group on their shared seq", () => {
		const board = [boardRecord({ id: "a", seq: 5, groupId: "g1", variantIndex: 1 })];
		const { imported } = data.importLegacyHarnessRecords(board, [legacy({ id: "b", seq: 5, groupId: "g1", variantIndex: 2 }) as data.LegacyHarnessRecord]);
		expect(imported.map((t) => t.seq)).toEqual([5]);
	});
});
