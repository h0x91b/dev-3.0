/** A dev3 Agent turn's card status and alerts while the board file is really locked: real store and lock. */
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/card-delivery`);

vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../paths", async (original) => ({ ...(await original<object>()), DEV3_HOME: TEST_HOME, OPS_DIR: `${TEST_HOME}/ops` }));
// The real lock and the queue for it, both given up after 40 ms instead of 15 s.
vi.mock("../file-lock-limits", async (original) => ({ ...(await original<object>()), LOCK_PATIENCE_MS: 40 }));
vi.mock("../file-lock", async (original) => {
	const real = await original<typeof import("../file-lock")>();
	return { ...real, withFileLock: <T>(file: string, fn: () => Promise<T>) => real.withFileLock(file, fn, { timeout: 40, retries: 0, staleThreshold: 60_000 }) };
});
vi.mock("../turn-attention", () => ({ raiseTurnAttention: vi.fn(async () => {}), withdrawTurnAttention: vi.fn() }));
vi.mock("../rpc-handlers/harness-conversation", () => ({ drainHarnessInbox: vi.fn(async () => undefined) }));
// What the lifecycle does with such a move, less its side effects: read, ask the guard, ask it again and write under the lock.
vi.mock("../rpc-handlers", async () => {
	const store = await import("../data");
	return {
		moveTaskIf: vi.fn(async (params: { projectId: string; taskId: string; newStatus: Task["status"]; keepCustomColumn: boolean; ifStatus: string }, guard: (task: Task) => boolean) => {
			const project = await store.getProject(params.projectId);
			const task = await store.getTask(project, params.taskId);
			if (!guard(task)) return task;
			return store.updateTask(project, task.id, { status: params.newStatus, ...(params.keepCustomColumn ? {} : { customColumnId: null }) }, { ifStatus: params.ifStatus, stillWanted: guard });
		}),
	};
});

import { requireTestSandbox } from "../../../test-isolation";
import * as data from "../data";
import { setOwnHarnessEnabled } from "../harness-visibility";
import { applyHarnessTurnChange } from "../harness-turn-status";
import { moveTaskIf } from "../rpc-handlers";
import { raiseTurnAttention } from "../turn-attention";

const project = { id: "p1", name: "app", path: "/tmp/busy-board", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2026-01-01T00:00:00Z", customColumns: [{ id: "col", name: "On hold", color: "#000", llmInstruction: "" }] } as unknown as Project;
const realSetTimeout = globalThis.setTimeout;
const ids = { projectId: "p1", taskId: "t1" };
const dataDir = `${TEST_HOME}/data/tmp-busy-board`;
const board = `${dataDir}/tasks.json`;
const LONG_AGO = "2026-01-01T00:00:00.000Z";

const seed = (over: Partial<Task> = {}) => writeFileSync(board, JSON.stringify([{
	id: "t1", seq: 1, projectId: "p1", title: "T", description: "d", status: "review-by-user", priority: "P3", baseBranch: "main", worktreePath: null, branchName: null,
	groupId: null, variantIndex: null, agentId: "builtin-dev3", configId: "dev3-never-ask", createdAt: LONG_AGO, updatedAt: LONG_AGO, movedAt: LONG_AGO, labelIds: [], customColumnId: null, ...over,
}]));
const card = () => (JSON.parse(readFileSync(board, "utf8")) as Task[])[0];
/** Waits for a write that has landed but not let go of the lock yet. */
const lock = () => vi.waitFor(() => mkdirSync(`${board}.lock`), { timeout: 5_000 });
const unlock = () => rmdirSync(`${board}.lock`);
const moves = () => vi.mocked(moveTaskIf).mock.calls.map(([params]) => params.newStatus);

beforeEach(() => {
	requireTestSandbox();
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(dataDir, { recursive: true });
	writeFileSync(`${TEST_HOME}/projects.json`, JSON.stringify([project]));
	data._resetDataCaches();
	vi.clearAllMocks();
	// Backoffs run twenty times faster.
	vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realSetTimeout(run, ms >= 1_000 ? ms / 20 : ms)) as typeof setTimeout);
	setOwnHarnessEnabled(true);
	seed();
});

afterEach(async () => {
	// A write still letting go of its lock would take the next test's.
	await vi.waitFor(() => expect(existsSync(`${board}.lock`)).toBe(false), { timeout: 5_000 });
	setOwnHarnessEnabled(false);
	vi.restoreAllMocks();
});

describe("a dev3 Agent turn while the board is locked", () => {
	it("lands the newest status once the lock goes, and only that one", async () => {
		await lock();
		await applyHarnessTurnChange(ids, { kind: "started" });
		expect(card().status).toBe("review-by-user");
		await applyHarnessTurnChange(ids, { kind: "asked", question: "Which db?" });
		await applyHarnessTurnChange(ids, { kind: "ended", outcome: "settled", open: ["Which db?"] });
		unlock();
		await vi.waitFor(() => expect(card().status).toBe("user-questions"), { timeout: 5_000 });
		expect(moves().slice(1)).toEqual(["user-questions"]);
		expect(raiseTurnAttention).toHaveBeenCalledTimes(1);
	});
});
