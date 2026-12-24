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
	failBoardWrite.on = false;
});

/** The dev3 records exactly as `tasks.json` holds them: what a hidden save must leave untouched, byte for byte. */
function dev3Bytes(): string[] {
	return (JSON.parse(readFileSync(BOARD_FILE, "utf8")) as Task[]).filter((t) => t.agentId === DEV3_AGENT_ID).map((t) => JSON.stringify(t));
}

describe("dev3 tasks in tasks.json (dev3-harness-is-a-launch-variant)", () => {
	it("refuses to create a dev3 task while the setting is off", async () => {
		await expect(data.addTask(project, "run it", "todo", { agentId: DEV3_AGENT_ID })).rejects.toThrow(/dev3 Agent/);
		expect(existsSync(BOARD_FILE)).toBe(false);
	});

	it("stamps new coordinator permissions before legacy imports can supply a mode", async () => {
		setOwnHarnessEnabled(true);
		writeFileSync(`${testHome}/settings.json`, JSON.stringify({ harnessApprovals: true }));
		const extras = { agentId: DEV3_AGENT_ID, taskType: "coordinator" as const };
		const fresh = await data.addTask(project, "native", "todo", extras);
		const ask = await data.addTask(project, "ask", "todo", { ...extras, configId: "dev3-ask-changes" });
		const foreign = await data.addTask(project, "foreign", "todo", { ...extras, foreignCode: true });
		expect([fresh.configId, ask.configId, foreign.configId]).toEqual(["dev3-never-ask", "dev3-ask-changes", "dev3-never-ask"]);
		writeFileSync(`${testHome}/settings.json`, JSON.stringify({ defaultLaunchAgentId: DEV3_AGENT_ID, defaultLaunchConfigId: "dev3-ask-changes" }));
		expect((await data.addTask(project, "foreign", "todo", { ...extras, foreignCode: true })).configId).toBe("dev3-ask-changes");
		expect((await data.getTask(project, fresh.id)).configId).toBe("dev3-never-ask");
	});

	it("keeps a dev3 task in tasks.json beside every other task and never writes the legacy file", async () => {
		setOwnHarnessEnabled(true);
		const board = await data.addTask(project, "board task");
		const dev3 = await data.addTask(project, "dev3 task", "todo", { agentId: DEV3_AGENT_ID });
		expect(readFile(BOARD_FILE).map((t) => [t.id, t.agentId])).toEqual([[board.id, null], [dev3.id, DEV3_AGENT_ID]]);
		expect(existsSync(HARNESS_FILE)).toBe(false);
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

	it("lets a To Do task without a worktree launch on dev3, but only while the setting is on", async () => {
		const todo = await data.addTask(project, "not started", "todo", { agentId: "builtin-claude" });
		await expect(data.updateTask(project, todo.id, { agentId: DEV3_AGENT_ID })).rejects.toThrow(/dev3 Agent/);
		setOwnHarnessEnabled(true);
		expect(await data.updateTask(project, todo.id, { agentId: DEV3_AGENT_ID, status: "in-progress" })).toMatchObject({ agentId: DEV3_AGENT_ID, status: "in-progress" });
	});

	it("lets the Launch dialog give a To Do dev3 task another agent: nothing runs yet", async () => {
		setOwnHarnessEnabled(true);
		const dev3 = await data.addTask(project, "dev3 task", "todo", { agentId: DEV3_AGENT_ID });
		const updated = await data.updateTask(project, dev3.id, { agentId: "builtin-claude", configId: "claude-default", status: "in-progress" });
		expect(updated).toMatchObject({ agentId: "builtin-claude", configId: "claude-default", status: "in-progress" });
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

	it("wraps an array file whose records were all imported already", async () => {
		writeFileSync(BOARD_FILE, JSON.stringify([boardRecord({ id: "board000-0000-0000-0000-000000000000", seq: 1 })]));
		writeFileSync(HARNESS_FILE, JSON.stringify([legacy({ id: "h3000000-0000-0000-0000-000000000000", seq: 4, importedAt: "2026-12-01T00:00:00.000Z" })]));
		await data.importLegacyHarnessTasks(project);
		expect(JSON.parse(readFileSync(HARNESS_FILE, "utf8"))).toMatchObject({ importedInto: "tasks.json", records: [{ importedAt: "2026-12-01T00:00:00.000Z" }] });
		expect(readFile(BOARD_FILE).map((t) => t.title)).toEqual(["board"]);
	});

	it("reads the envelope too, importing a record in it that was never stamped", async () => {
		writeFileSync(BOARD_FILE, JSON.stringify([boardRecord({ id: "board000-0000-0000-0000-000000000000", seq: 1 })]));
		writeFileSync(HARNESS_FILE, JSON.stringify({ importedInto: "tasks.json", records: [legacy({ id: "h2000000-0000-0000-0000-000000000000", seq: 2, title: "free" })] }));
		await data.importLegacyHarnessTasks(project);
		expect(readFile(BOARD_FILE).map((t) => [t.title, t.agentId])).toEqual([["board", null], ["free", DEV3_AGENT_ID]]);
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

	it("carries a task's composer.json pick over as its own account and model, and drops a terminal agent's config", async () => {
		seedLegacy();
		const composer = (id: string, body: unknown) => {
			mkdirSync(`${DATA_DIR}/harness/${id}`, { recursive: true });
			writeFileSync(`${DATA_DIR}/harness/${id}/composer.json`, JSON.stringify(body));
		};
		composer("h2000000-0000-0000-0000-000000000000", { accountId: "acc-9", model: { provider: "fake", id: "fake-text" } });
		const legacyFile = JSON.parse(readFileSync(HARNESS_FILE, "utf8")) as Array<Record<string, unknown>>;
		legacyFile[0] = { ...legacyFile[0], configId: "claude-default", accountId: "claude-acc", bedrockProfile: "prof" };
		writeFileSync(HARNESS_FILE, JSON.stringify(legacyFile));
		await data.importLegacyHarnessTasks(project);
		const byId = new Map(readFile(BOARD_FILE).map((t) => [t.id.slice(0, 2), t]));
		expect(byId.get("h2")).toMatchObject({ accountId: "acc-9", configId: "dev3-never-ask|model=fake/fake-text" });
		const h1 = byId.get("h1") as Task;
		expect(h1.configId).toBe("dev3-never-ask");
		expect(["accountId", "bedrockProfile"].filter((key) => key in h1)).toEqual([]);
	});

	it("keeps the retired global approvals toggle as each imported variant's mode, with or without a pick", async () => {
		seedLegacy();
		writeFileSync(`${testHome}/settings.json`, JSON.stringify({ harnessApprovals: true }));
		for (const [id, body] of [
			["h2000000-0000-0000-0000-000000000000", { accountId: "acc-2", model: { provider: "fake", id: "fake-text" } }],
		] as const) {
			mkdirSync(`${DATA_DIR}/harness/${id}`, { recursive: true });
			writeFileSync(`${DATA_DIR}/harness/${id}/composer.json`, JSON.stringify(body));
		}
		await data.importLegacyHarnessTasks(project);
		const byId = new Map(readFile(BOARD_FILE).map((t) => [t.id.slice(0, 2), t]));
		expect(byId.get("h1")).toMatchObject({ configId: "dev3-ask-changes" });
		expect("accountId" in (byId.get("h1") as Task)).toBe(false);
		expect(byId.get("h2")).toMatchObject({ accountId: "acc-2", configId: "dev3-ask-changes|model=fake/fake-text" });
	});

	it("labels a carried account only when the harness registry holds it: a pre-#2578 pi id keeps no label (review 2582 W3)", async () => {
		seedLegacy();
		mkdirSync(`${testHome}/harness-accounts`, { recursive: true });
		writeFileSync(`${testHome}/harness-accounts/accounts.json`, JSON.stringify({ version: 1, defaultId: "acc-h", accounts: [{ id: "acc-h", label: "Harness work", createdAt: 1 }] }));
		for (const [id, accountId] of [["h1000000-0000-0000-0000-000000000000", "acc-h"], ["h2000000-0000-0000-0000-000000000000", "pi-acc"]] as const) {
			mkdirSync(`${DATA_DIR}/harness/${id}`, { recursive: true });
			writeFileSync(`${DATA_DIR}/harness/${id}/composer.json`, JSON.stringify({ accountId }));
		}
		await data.importLegacyHarnessTasks(project);
		const byId = new Map(readFile(BOARD_FILE).map((t) => [t.id.slice(0, 2), t]));
		expect(byId.get("h1")).toMatchObject({ accountId: "acc-h", accountLabel: "Harness work" });
		expect(byId.get("h2")).toMatchObject({ accountId: "pi-acc" });
		expect("accountLabel" in (byId.get("h2") as Task)).toBe(false);
	});

	it("still loads the board when the harness accounts file is unreadable: the carried account just has no label (review 2582 D1)", async () => {
		seedLegacy();
		mkdirSync(`${testHome}/harness-accounts`, { recursive: true });
		writeFileSync(`${testHome}/harness-accounts/accounts.json`, "{ not json");
		const id = "h1000000-0000-0000-0000-000000000000";
		mkdirSync(`${DATA_DIR}/harness/${id}`, { recursive: true });
		writeFileSync(`${DATA_DIR}/harness/${id}/composer.json`, JSON.stringify({ accountId: "acc-h" }));
		writeFileSync(BOARD_FILE, JSON.stringify([boardRecord({ id: "d1", seq: 90, agentId: DEV3_AGENT_ID, configId: null })]));
		await data.importLegacyHarnessTasks(project);
		await expect(data.loadTasks(project)).resolves.toBeInstanceOf(Array);
		const tasks = readFile(BOARD_FILE);
		expect(tasks.find((t) => t.id === id)).toMatchObject({ accountId: "acc-h" });
		expect("accountLabel" in (tasks.find((t) => t.id === id) as Task)).toBe(false);
		expect(tasks.find((t) => t.id === "d1")).toMatchObject({ configId: "dev3-never-ask" });
	});

	it("gives dev3 rows already on the board without a mode their legacy variant at boot, once (review 2582 W1)", async () => {
		writeFileSync(`${testHome}/settings.json`, JSON.stringify({ harnessApprovals: true }));
		mkdirSync(`${testHome}/harness-accounts`, { recursive: true });
		writeFileSync(`${testHome}/harness-accounts/accounts.json`, JSON.stringify({ version: 1, defaultId: null, accounts: [{ id: "acc-h", label: "Harness work", createdAt: 1 }] }));
		const rows = [
			boardRecord({ id: "d1", seq: 1, agentId: DEV3_AGENT_ID, configId: null }),
			boardRecord({ id: "d2", seq: 2, taskType: "coordinator", status: "in-progress", agentId: DEV3_AGENT_ID, configId: "claude-default" }),
			boardRecord({ id: "d3", seq: 3, agentId: DEV3_AGENT_ID, configId: "dev3-never-ask", accountId: "kept" }),
			boardRecord({ id: "t1", seq: 4, agentId: "builtin-claude", configId: "claude-default" }),
			boardRecord({ id: "d4", seq: 5, agentId: DEV3_AGENT_ID, configId: null, accountId: "own" }),
		];
		writeFileSync(BOARD_FILE, JSON.stringify(rows));
		mkdirSync(`${DATA_DIR}/harness/d1`, { recursive: true });
		writeFileSync(`${DATA_DIR}/harness/d1/composer.json`, JSON.stringify({ accountId: "acc-h", model: { provider: "fake", id: "fake-text" } }));
		mkdirSync(`${DATA_DIR}/harness/d4`, { recursive: true });
		writeFileSync(`${DATA_DIR}/harness/d4/composer.json`, JSON.stringify({ accountId: "acc-h" }));
		await data.importLegacyHarnessTasks(project);
		const byId = new Map(readFile(BOARD_FILE).map((t) => [t.id, t]));
		expect(byId.get("d1")).toMatchObject({ configId: "dev3-ask-changes|model=fake/fake-text", accountId: "acc-h", accountLabel: "Harness work" });
		expect(byId.get("d2")).toMatchObject({ configId: "dev3-ask-changes" });
		expect("accountId" in (byId.get("d2") as Task)).toBe(false);
		// An account already on the task stays: the backfill only gives a mode.
		expect(byId.get("d4")).toMatchObject({ configId: "dev3-ask-changes", accountId: "own" });
		// A row with its own mode, and a terminal task, are left exactly as they were.
		expect(byId.get("d3")).toMatchObject({ configId: "dev3-never-ask", accountId: "kept" });
		expect(byId.get("t1")).toMatchObject({ configId: "claude-default" });
		// Once every row parses there is nothing left to do: the boot does not write again.
		const before = readFileSync(BOARD_FILE, "utf8");
		writeFileSync(`${testHome}/settings.json`, JSON.stringify({ harnessApprovals: false }));
		await data.importLegacyHarnessTasks(project);
		expect(readFileSync(BOARD_FILE, "utf8")).toBe(before);
	});

	it("keeps variants of one group on their shared seq", () => {
		const board = [boardRecord({ id: "a", seq: 5, groupId: "g1", variantIndex: 1 })];
		const { imported } = data.importLegacyHarnessRecords(board, [legacy({ id: "b", seq: 5, groupId: "g1", variantIndex: 2 }) as data.LegacyHarnessRecord]);
		expect(imported.map((t) => t.seq)).toEqual([5]);
	});
});
