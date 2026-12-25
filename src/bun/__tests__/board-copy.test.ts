import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, Task } from "../../shared/types";
import { BOARD_COPY_TASK_FIELDS } from "../../shared/board-copy";

const home = vi.hoisted(() => ({ current: "" }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }),
}));
vi.mock("../paths", () => ({
	get DEV3_HOME() {
		return home.current;
	},
}));
vi.mock("../cow-clone", () => ({ detectClonePaths: () => Promise.resolve([]) }));
vi.mock("../file-lock", () => ({
	withFileLock: async <T>(_filePath: string, fn: () => Promise<T>): Promise<T> => fn(),
}));

let tempHome: string;
let projectDir: string;
let pushes: Array<{ name: string; payload: any }>;

type Data = typeof import("../data");
type BoardCopy = typeof import("../board-copy");

async function load(): Promise<{ data: Data; copy: BoardCopy }> {
	const data = await import("../data");
	const copy = await import("../board-copy");
	const { setPushMessage } = await import("../rpc-handlers/shared-pure");
	// A copy still running when its test ends must report to that test, not to the next one.
	const own = pushes;
	setPushMessage((name, payload) => own.push({ name, payload }));
	return { data, copy };
}

/** A fresh dev3 home, as on a new machine or after the data folder was wiped. */
function freshHome(): void {
	tempHome = mkdtempSync(join(tmpdir(), "dev3-board-copy-home-"));
	home.current = join(tempHome, ".dev3.0");
	mkdirSync(home.current, { recursive: true });
	vi.resetModules();
}

function makeTask(project: Project, overrides: Partial<Task>): Task {
	return {
		id: crypto.randomUUID(),
		seq: 1,
		projectId: project.id,
		title: "Task",
		description: "Task",
		status: "todo",
		priority: "P3",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		relations: [],
		agentId: null,
		configId: null,
		createdAt: "2026-10-01T00:00:00.000Z",
		updatedAt: "2026-10-01T00:00:00.000Z",
		labelIds: [],
		notes: [],
		customTitle: null,
		titleEditedByUser: false,
		customColumnId: null,
		overview: null,
		userOverview: null,
		history: [],
		...overrides,
	};
}

async function enabledProject(data: Data, extra: Partial<Project> = {}): Promise<Project> {
	const project = await data.addProject(projectDir, "Board Copy Project");
	return data.updateProject(project.id, { boardCopy: true, ...extra });
}

const boardDir = () => join(projectDir, ".dev3", "board");
const listDir = (sub: string) => (existsSync(join(boardDir(), sub)) ? readdirSync(join(boardDir(), sub)).sort() : []);
const readJson = (rel: string) => JSON.parse(readFileSync(join(boardDir(), rel), "utf8"));

beforeEach(() => {
	freshHome();
	projectDir = mkdtempSync(join(tmpdir(), "dev3-board-copy-project-"));
	pushes = [];
});

afterEach(async () => {
	const copy = await import("../board-copy");
	copy.stopBoardCopy();
	vi.useRealTimers();
	for (const dir of [join(projectDir, ".dev3", "board"), join(projectDir, ".dev3", "board", "tasks")]) {
		try {
			chmodSync(dir, 0o755);
		} catch {
			// not created by this test
		}
	}
	rmSync(projectDir, { recursive: true, force: true });
	rmSync(tempHome, { recursive: true, force: true });
});

describe("board copy export", () => {
	it("never copies secrets, accounts, session ids or machine-local handles", async () => {
		const { data, copy } = await load();
		const project = await enabledProject(data, { env: { API_TOKEN: "SECRET-ENV-VALUE" } });
		await data.saveTasks(project, [
			makeTask(project, {
				seq: 1,
				status: "in-progress",
				worktreePath: "/secret/worktree/path",
				tmuxSocket: "SECRET-SOCKET",
				accountId: "SECRET-ACCOUNT",
				importedSessionId: "SECRET-IMPORTED-SESSION",
				sessionState: { claudeSessionId: "SECRET-SESSION-ID" } as unknown as Task["sessionState"],
				keepAlive: { enabled: true } as Task["keepAlive"],
			}),
		]);
		await copy.runBoardCopy(project.id);

		const everything = ["board.json", ...listDir("tasks").map((f) => `tasks/${f}`)]
			.map((rel) => readFileSync(join(boardDir(), rel), "utf8"))
			.join("\n");
		for (const secret of ["SECRET-ENV-VALUE", "API_TOKEN", "/secret/worktree/path", "SECRET-SOCKET", "SECRET-ACCOUNT", "SECRET-IMPORTED-SESSION", "SECRET-SESSION-ID"]) {
			expect(everything).not.toContain(secret);
		}
		const task = readJson(`tasks/${listDir("tasks")[0]}`);
		for (const key of Object.keys(task)) expect(BOARD_COPY_TASK_FIELDS as readonly string[]).toContain(key);
		expect(task).not.toHaveProperty("keepAlive");
	});

	it("writes only changed files, and removes deleted and renamed tasks", async () => {
		const { data, copy } = await load();
		const project = await enabledProject(data);
		const a = makeTask(project, { seq: 1, title: "Alpha", notes: [{ id: "n", content: "x", source: "user", createdAt: "t", updatedAt: "t" }] });
		const b = makeTask(project, { seq: 2, title: "Beta" });
		await data.saveTasks(project, [a, b]);
		const first = await copy.exportBoardCopy(await data.getProject(project.id));
		expect(first.written).toBe(6); // README, .gitignore, 2 tasks, 1 notes, board.json

		const again = await copy.exportBoardCopy(await data.getProject(project.id));
		expect(again).toMatchObject({ written: 0, removed: 0 });

		await data.saveTasks(project, [{ ...b, title: "Beta renamed" }]);
		const third = await copy.exportBoardCopy(await data.getProject(project.id));
		expect(listDir("tasks")).toEqual(["2-beta-renamed.json"]);
		expect(listDir("notes")).toEqual([]);
		expect(third).toMatchObject({ written: 2, removed: 3 });
		expect(readJson("board.json").taskFiles).toEqual(["2-beta-renamed.json"]);
		expect(readdirSync(boardDir(), { recursive: true }).some((f) => String(f).includes(".tmp-"))).toBe(false);
	});
});

describe("board copy restore", () => {
	async function seedAndExport(): Promise<{ project: Project; tasks: Task[] }> {
		const { data, copy } = await load();
		const project = await enabledProject(data, {
			labels: [{ id: "lab-1", name: "bug", color: "#ef4444" }],
			customColumns: [{ id: "col-1", name: "Blocked", color: "#f97316", llmInstruction: "" }],
		});
		const done = makeTask(project, { seq: 1, title: "Done", status: "completed", branchName: "feat/done", prNumber: 12, labelIds: ["lab-1"] });
		const running = makeTask(project, { seq: 2, title: "Running", status: "in-progress", branchName: "feat/run", worktreePath: "/wt/run", customColumnId: "col-1" });
		const todo = makeTask(project, {
			seq: 3, title: "Later", relations: [{ type: "blocked-by", taskId: done.id }],
			notes: [{ id: "n1", content: "Remember this", source: "user", createdAt: "2026-10-02T00:00:00.000Z", updatedAt: "2026-10-02T00:00:00.000Z" }],
		});
		await data.saveTasks(project, [done, running, todo]);
		await copy.runBoardCopy(project.id);
		return { project, tasks: [done, running, todo] };
	}

	it("round trip: a wiped dev3 home re-adds the folder and restores every task", async () => {
		const { tasks } = await seedAndExport();
		freshHome();
		const { data, copy } = await load();
		const readded = await data.addProject(projectDir, "Board Copy Project");
		const offer = await copy.boardCopyOfferForNewProject(readded);
		expect(offer).toMatchObject({ status: "ok", taskCount: 3 });

		const result = await copy.restoreBoardCopy(readded.id);
		expect(result).toEqual({ ok: true, restored: 3, missing: 0 });

		const restored = await data.loadTasks(readded);
		const byId = new Map(restored.map((t) => [t.id, t]));
		for (const original of tasks) {
			const back = byId.get(original.id)!;
			expect(back).toBeDefined();
			expect(back.projectId).toBe(readded.id);
			expect(back.worktreePath).toBeNull();
			for (const field of ["seq", "title", "description", "labelIds", "notes", "relations", "createdAt", "prNumber"] as const) {
				expect(back[field]).toEqual(original[field]);
			}
		}
		const running = byId.get(tasks[1].id)!;
		expect(running).toMatchObject({ status: "todo", branchName: null, customColumnId: null });
		expect(running.movements?.[running.movements.length - 1]).toMatchObject({ from: "in-progress", to: "todo" });
		expect(byId.get(tasks[0].id)).toMatchObject({ status: "completed", branchName: "feat/done" });

		const project = await data.getProject(readded.id);
		expect(project.boardCopy).toBe(true);
		expect(project.labels).toEqual([{ id: "lab-1", name: "bug", color: "#ef4444" }]);
		expect(project.customColumns?.map((c) => c.id)).toEqual(["col-1"]);
	});

	it("never overwrites a board that has tasks", async () => {
		const { project } = await seedAndExport();
		const { data, copy } = await load();
		expect(await copy.boardCopyOfferForNewProject(project)).toBeNull();
		expect(await copy.restoreBoardCopy(project.id)).toEqual({ ok: false, reason: "board-not-empty" });
		expect((await data.loadTasks(project)).length).toBe(3);
	});

	it("restores only allowlisted fields from a hand-edited task file", async () => {
		await seedAndExport();
		const name = listDir("tasks").find((file) => file.startsWith("3-"))!;
		const crafted = { ...readJson(`tasks/${name}`), scheduledLaunch: { at: "2020-01-01T00:00:00.000Z", targetStatus: "in-progress", variants: [] }, accountId: "acc-1" };
		writeFileSync(join(boardDir(), "tasks", name), JSON.stringify(crafted));
		freshHome();
		const { data, copy } = await load();
		const readded = await data.addProject(projectDir, "P");
		expect(await copy.restoreBoardCopy(readded.id)).toMatchObject({ ok: true, restored: 3 });
		const later = (await data.loadTasks(readded)).find((t) => t.seq === 3)!;
		expect(later.scheduledLaunch).toBeUndefined();
		expect(later.accountId).toBeUndefined();
	});
});
