import { describe, it, expect, vi, beforeEach } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Project, Task } from "../../shared/types";

const { testHome, failBoardWrite } = vi.hoisted(() => ({ testHome: `${process.env.DEV3_TEST_ROOT}/harness-tasks-data`, failBoardWrite: { on: false } }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: testHome }));
vi.mock("../cow-clone", () => ({ detectClonePaths: vi.fn(() => Promise.resolve([])) }));
vi.mock("../atomic-write", async (importOriginal) => {
	const real = await importOriginal<typeof import("../atomic-write")>();
	return {
		...real,
		atomicWriteFile: (file: string, content: string | Uint8Array) =>
			failBoardWrite.on && file.endsWith("/tasks.json") ? Promise.reject(new Error("disk full")) : real.atomicWriteFile(file, content),
	};
});
vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

import * as data from "../data";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { _resetHarnessVisibility, setOwnHarnessEnabled } from "../harness-visibility";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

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
	failBoardWrite.on = false;
});

/** The dev3 records exactly as `tasks.json` holds them: what a hidden save must leave untouched, byte for byte. */
function dev3Bytes(): string[] {
	return (JSON.parse(readFileSync(BOARD_FILE, "utf8")) as Task[]).filter((t) => t.agentId === DEV3_AGENT_ID).map((t) => JSON.stringify(t));
}

describe("dev3 tasks in tasks.json (dev3-harness-is-a-launch-variant)", () => {
	it("refuses to create a dev3 task while the setting is off", async () => {
		await expect(data.addTask(project, "run it", "todo", { agentId: DEV3_AGENT_ID })).rejects.toThrow(OWN_AGENT_NAME);
		expect(existsSync(BOARD_FILE)).toBe(false);
	});

	it("never turns a started dev3 task into a terminal task, whatever a launch path stamps", async () => {
		setOwnHarnessEnabled(true);
		const dev3 = await data.addTask(project, "dev3 task", "todo", { agentId: DEV3_AGENT_ID });
		await data.updateTask(project, dev3.id, { status: "in-progress" });
		const updated = await data.updateTask(project, dev3.id, { agentId: "builtin-claude", configId: "claude-default", accountId: "acc", status: "review-by-user" });
		// Its own mode (the W1 backfill's default), never the terminal agent's config.
		expect(updated).toMatchObject({ agentId: DEV3_AGENT_ID, configId: "dev3-never-ask", status: "review-by-user" });
		expect(updated.accountId).toBeUndefined();
	});

	it("never turns a terminal task that already ran into a dev3 task", async () => {
		setOwnHarnessEnabled(true);
		const started = await data.addTask(project, "terminal task", "todo", { agentId: "builtin-claude" });
		await data.updateTask(project, started.id, { status: "in-progress", worktreePath: "/wt/terminal" });
		await expect(data.updateTask(project, started.id, { agentId: DEV3_AGENT_ID })).rejects.toThrow(/already ran in a terminal/);
		const done = await data.addTask(project, "finished", "todo", { agentId: "builtin-claude" });
		await data.updateTask(project, done.id, { status: "completed" });
		await expect(data.updateTask(project, done.id, { agentId: DEV3_AGENT_ID, status: "in-progress" })).rejects.toThrow(/already ran in a terminal/);
		const parked = await data.addTask(project, "back in To Do", "todo", { agentId: "builtin-claude" });
		await data.updateTask(project, parked.id, { worktreePath: "/wt/parked" });
		await expect(data.updateTask(project, parked.id, { agentId: DEV3_AGENT_ID })).rejects.toThrow(/already ran in a terminal/);
		expect(readFile(BOARD_FILE).map((t) => t.agentId)).toEqual(["builtin-claude", "builtin-claude", "builtin-claude"]);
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

	it("copies them into tasks.json, stamps importedAt in place, and is a no-op the second time", async () => {
		seedLegacy();
		await data.importLegacyHarnessTasks(project);
		const board = readFile(BOARD_FILE);
		expect(board.map((t) => [t.id.slice(0, 2), t.seq, t.agentId])).toEqual([["bo", 1, null], ["h1", 3, DEV3_AGENT_ID], ["h2", 2, DEV3_AGENT_ID]]);
		const imported = board.find((t) => t.id.startsWith("h1")) as Task & Record<string, unknown>;
		expect(imported.worktreePath).toBe("/x/harness-worktrees/p/h1000000/worktree");
		expect(["agentHost", "seqAliases", "importedAt"].filter((key) => key in imported)).toEqual([]);
		const envelope = JSON.parse(readFileSync(HARNESS_FILE, "utf8")) as { importedInto: string; records: Array<{ id: string; importedAt?: string }> };
		expect(envelope.importedInto).toBe("tasks.json");
		const stamped = envelope.records;
		expect(stamped.map((r) => [r.id.slice(0, 2), typeof r.importedAt])).toEqual([["h1", "string"], ["h2", "string"], ["h3", "string"]]);
		expect(stamped[2].importedAt).toBe("2026-12-01T00:00:00.000Z");

		const boardBytes = readFileSync(BOARD_FILE, "utf8");
		const legacyBytes = readFileSync(HARNESS_FILE, "utf8");
		data._resetDataCaches();
		await data.importLegacyHarnessTasks(project);
		expect(readFileSync(BOARD_FILE, "utf8")).toBe(boardBytes);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe(legacyBytes);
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

	it("leaves the legacy file an envelope a build from before the import cannot iterate, so it never shows the tasks twice", async () => {
		seedLegacy();
		await data.importLegacyHarnessTasks(project);
		const parsed = JSON.parse(readFileSync(HARNESS_FILE, "utf8")) as unknown;
		expect(Array.isArray(parsed)).toBe(false);
		// Exactly how pre-import builds read it: `for (const task of tasks)` over the parsed file.
		expect(() => {
			for (const _ of parsed as Task[]) void _;
		}).toThrow(TypeError);
	});

	it("writes tasks.json before it stamps: a failed board write leaves the legacy file untouched", async () => {
		seedLegacy();
		const boardBytes = readFileSync(BOARD_FILE, "utf8");
		const legacyBytes = readFileSync(HARNESS_FILE, "utf8");
		failBoardWrite.on = true;
		await expect(data.importLegacyHarnessTasks(project)).rejects.toThrow(/disk full/);
		expect(readFileSync(HARNESS_FILE, "utf8")).toBe(legacyBytes);
		expect(readFileSync(BOARD_FILE, "utf8")).toBe(boardBytes);

		failBoardWrite.on = false;
		await data.importLegacyHarnessTasks(project);
		expect(readFile(BOARD_FILE).filter((t) => t.agentId === DEV3_AGENT_ID)).toHaveLength(2);
	});
});
