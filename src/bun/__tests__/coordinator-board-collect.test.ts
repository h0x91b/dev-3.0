import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const getProject = vi.fn();
const loadTasks = vi.fn();
vi.mock("../data", () => ({
	getProject: (...a: unknown[]) => getProject(...a),
	loadTasks: (...a: unknown[]) => loadTasks(...a),
}));

const { BOARD_FULL_REFRESH_MS, collectCoordinatorBoard, coordinatorBoardEpilogue, coordinatorBoardTrailer } = await import("../coordinator-board");
const { clearBoardBaselines, forgetBoardBaseline, forgetTerminalBoardBaselines } = await import("../coordinator-board-baselines");

const NOW = new Date("2026-08-25T18:00:00.000Z");

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: "aaaaaaaa-1111-2222-3333-444444444444",
		projectId: "p1",
		seq: 1620,
		variantIndex: null,
		title: "Fix auth race",
		description: "",
		status: "in-progress",
		agentId: null,
		configId: null,
		createdAt: "2026-08-25T10:00:00.000Z",
		updatedAt: "2026-08-25T10:00:00.000Z",
		...overrides,
	} as unknown as Task;
}

const project = { id: "p1", name: "dev-3.0" } as unknown as Project;

describe("collectCoordinatorBoard", () => {
	// The coordinator asked for what it is managing: To Do is not started and
	// finished tasks have their own, time-boxed section.
	it("keeps only tasks that are neither in To Do nor finished", async () => {
		const snap = await collectCoordinatorBoard(project, [
			task({ id: "a1", seq: 1, status: "todo" }),
			task({ id: "a2", seq: 2, status: "in-progress" }),
			task({ id: "a3", seq: 3, status: "user-questions" }),
			task({ id: "a4", seq: 4, status: "review-by-user" }),
		], NOW);

		expect(snap.live.map((r) => r.seq).sort()).toEqual([2, 3, 4]);
	});

	it("shows completed and cancelled tasks finished inside the 24-hour window, freshest first", async () => {
		const snap = await collectCoordinatorBoard(project, [
			task({ id: "a1", seq: 1, status: "completed", movedAt: "2026-08-25T09:00:00.000Z" }),
			task({ id: "a2", seq: 2, status: "completed", movedAt: "2026-08-25T16:00:00.000Z" }),
			task({ id: "a3", seq: 3, status: "cancelled", movedAt: "2026-08-25T17:00:00.000Z" }),
			// Finished before the window opened: dropped.
			task({ id: "a4", seq: 4, status: "completed", movedAt: "2026-08-23T16:00:00.000Z" }),
		], NOW);

		expect(snap.finished.map((r) => r.seq)).toEqual([3, 2, 1]);
		expect(snap.live).toHaveLength(0);
	});

	// Only a LIVE sibling makes a seq ambiguous, which is what decides whether
	// the row has to carry a UUID the coordinator can address.
	it("marks a seq as shared only while two live tasks answer to it", async () => {
		const snap = await collectCoordinatorBoard(project, [
			task({ id: "a1", seq: 7, variantIndex: 1, status: "in-progress" }),
			task({ id: "a2", seq: 7, variantIndex: 2, status: "in-progress" }),
			task({ id: "a3", seq: 8, variantIndex: 1, status: "in-progress" }),
			// A finished sibling does not make the live seq 8 look shared.
			task({ id: "a4", seq: 8, variantIndex: 2, status: "completed", movedAt: "2026-08-25T17:00:00.000Z" }),
		], NOW);

		expect(snap.live.filter((r) => r.seq === 7).every((r) => r.seqShared)).toBe(true);
		expect(snap.live.find((r) => r.seq === 8)?.seqShared).toBe(false);
	});

	// `statusEnteredAt` is stamped on every status change and is the precise
	// answer to "how long has it been sitting there"; older tasks fall back to
	// movedAt, then createdAt — "unknown" is reserved for a task with no stamp.
	it("dates the stint from statusEnteredAt, then movedAt, then createdAt", async () => {
		const snap = await collectCoordinatorBoard(project, [
			task({ id: "a1", seq: 1, statusEnteredAt: "2026-08-25T17:19:00.000Z", movedAt: "2026-08-25T12:00:00.000Z" }),
			task({ id: "a2", seq: 2, statusEnteredAt: undefined, movedAt: "2026-08-25T12:00:00.000Z" }),
			task({ id: "a3", seq: 3, statusEnteredAt: undefined, movedAt: undefined }),
		], NOW);

		const since = new Map(snap.live.map((r) => [r.seq, r.columnSince]));
		expect(since.get(1)).toBe("2026-08-25T17:19:00.000Z");
		expect(since.get(2)).toBe("2026-08-25T12:00:00.000Z");
		expect(since.get(3)).toBe("2026-08-25T10:00:00.000Z");
	});

	// A task created before the priority field existed must band as P3 on the
	// board, the same value `priorityRank` sorts it with.
	it("carries the custom column name, hibernated flag and priority (default P3) onto the row", async () => {
		const withColumn = {
			id: "p1",
			name: "dev-3.0",
			customColumns: [{ id: "c9", name: "On hold" }],
		} as unknown as Project;

		const snap = await collectCoordinatorBoard(withColumn, [
			task({ id: "a1", seq: 1, status: "in-progress", customColumnId: "c9", hibernated: true, priority: "P0" }),
			task({ id: "a2", seq: 2, priority: undefined }),
		], NOW);

		const [first, second] = [snap.live.find((r) => r.seq === 1)!, snap.live.find((r) => r.seq === 2)!];
		expect(first.column).toBe("On hold");
		expect(first.hibernated).toBe(true);
		expect(first.priority).toBe("P0");
		expect(second.priority).toBe("P3");
	});
});

describe("coordinatorBoardEpilogue", () => {
	beforeEach(() => {
		clearBoardBaselines();
		getProject.mockReset();
		loadTasks.mockReset();
		getProject.mockResolvedValue(project);
		loadTasks.mockResolvedValue([task({ id: "a1", seq: 42, status: "in-progress" })]);
	});

	it("renders the board for a coordinator task", async () => {
		const text = await coordinatorBoardEpilogue(task({ taskType: "coordinator" }), "r");

		expect(text).toContain("<dev3-board");
		expect(text).toContain("seq:42");
	});

	// The trailer rides on every message dev3 delivers; only a coordinator's job
	// is the board, and every other task would just pay bytes for it.
	it("adds nothing for an ordinary or pr-review task", async () => {
		expect(await coordinatorBoardEpilogue(task(), "r")).toBe("");
		expect(await coordinatorBoardEpilogue(task({ taskType: "pr-review" }), "r")).toBe("");
		expect(loadTasks).not.toHaveBeenCalled();
	});

	// A message that arrives without its trailer is worth incomparably more than
	// a message that does not arrive.
	it("returns an empty trailer instead of throwing when the board or project cannot be read", async () => {
		loadTasks.mockRejectedValue(new Error("tasks.json is locked"));

		await expect(coordinatorBoardEpilogue(task({ taskType: "coordinator" }), "r")).resolves.toBe("");

		// Same when the project is gone.
		loadTasks.mockResolvedValue([]);
		getProject.mockRejectedValue(new Error("no such project"));
		await expect(coordinatorBoardEpilogue(task({ taskType: "coordinator" }), "r")).resolves.toBe("");
	});
});

describe("coordinatorBoardTrailer", () => {
	beforeEach(() => clearBoardBaselines());

	const at = (ms: number) => new Date(NOW.getTime() + ms);
	const board = (count: number, change: (t: Task) => Task = (t) => t) =>
		Array.from({ length: count }, (_, i) => change(task({ id: `t${i}`, seq: 100 + i, title: `Task ${i}`, statusEnteredAt: "2026-08-25T17:00:00.000Z" })));

	it("sends the whole board first, then nothing while nothing changed, even as ages move on", () => {
		const tasks = board(100);
		const first = coordinatorBoardTrailer(project, tasks, "r", NOW);
		expect(first).toContain("<dev3-board at=");
		expect(first).not.toContain("since=");
		expect(first.split("\n").filter((line) => line.startsWith("<seq:"))).toHaveLength(100);

		expect(coordinatorBoardTrailer(project, tasks, "r", at(26_000))).toBe("");
		expect(coordinatorBoardTrailer(project, tasks, "r", at(10 * 60_000))).toBe("");
	});

	// The case that started this: two reports 26s apart on a 100-row board, one status changed.
	it("sends only the row that changed, against the board the recipient last got", () => {
		const tasks = board(100);
		coordinatorBoardTrailer(project, tasks, "r", NOW);
		const moved = tasks.map((t) => (t.id === "t7" ? { ...t, status: "review-by-user", statusEnteredAt: at(20_000).toISOString() } as Task : t));
		const delta = coordinatorBoardTrailer(project, moved, "r", at(26_000));

		expect(delta).toContain(`since="${NOW.toISOString()}"`);
		expect(delta).toContain('live="100"');
		const rows = delta.split("\n").filter((line) => line.startsWith("<seq:"));
		expect(rows).toHaveLength(1);
		expect(rows[0]).toContain("<seq:107>");
		const full = coordinatorBoardTrailer(project, moved, "other", at(26_000));
		expect(delta.length * 10).toBeLessThan(full.length);
	});

	it("lists exactly the three rows whose status changed on the next delivery, on a 27 live + 73 finished board", () => {
		const long = (i: number) => `A synthetic task title long enough to reach the sixty-four cap ${i}`;
		const live = board(27, (t) => ({ ...t, title: long(t.seq) }) as Task);
		const done = Array.from({ length: 73 }, (_, i) => task({ id: `d${i}`, seq: 500 + i, title: long(500 + i), status: "completed", movedAt: "2026-08-25T15:00:00.000Z" }));
		const first = coordinatorBoardTrailer(project, [...live, ...done], "r", NOW);
		expect(first.length).toBeGreaterThan(8_000);
		const moved = live.map((t) => (["t3", "t9", "t20"].includes(t.id) ? { ...t, status: "review-by-user", statusEnteredAt: at(30_000).toISOString() } as Task : t));
		const delta = coordinatorBoardTrailer(project, [...moved, ...done], "r", at(71_000));
		expect(delta.split("\n").filter((line) => line.startsWith("<seq:")).map((line) => line.split(" ")[0])).toEqual(["<seq:103>", "<seq:109>", "<seq:120>"]);
		expect(delta).toContain('live="27" finished-24h="73"');
	});

	it("keeps one baseline per recipient", () => {
		const tasks = board(10);
		expect(coordinatorBoardTrailer(project, tasks, "a", NOW)).toContain("<dev3-board");
		expect(coordinatorBoardTrailer(project, tasks, "b", NOW)).toContain("<dev3-board");
		expect(coordinatorBoardTrailer(project, tasks, "a", at(1_000))).toBe("");
	});

	it("goes whole again once the baseline is forgotten or an hour old", () => {
		const tasks = board(10);
		coordinatorBoardTrailer(project, tasks, "task:x", NOW);
		forgetBoardBaseline("task:x");
		expect(coordinatorBoardTrailer(project, tasks, "task:x", at(1_000))).not.toContain("since=");
		forgetTerminalBoardBaselines("x");
		expect(coordinatorBoardTrailer(project, tasks, "task:x", at(2_000))).not.toContain("since=");
		expect(coordinatorBoardTrailer(project, tasks, "task:x", at(BOARD_FULL_REFRESH_MS + 1_000))).not.toContain("since=");
	});

	it("reports a task sent back to To Do with its new column, and a deleted one as deleted", () => {
		const tasks = board(10);
		coordinatorBoardTrailer(project, tasks, "r", NOW);
		const next = tasks.filter((t) => t.id !== "t2").map((t) => (t.id === "t3" ? { ...t, status: "todo" } as Task : t));
		const delta = coordinatorBoardTrailer(project, next, "r", at(1_000));
		expect(delta).toMatch(/<seq:103>\s+P\d\s+To Do/);
		expect(delta).toMatch(/<seq:102>\s+deleted/);
	});

	// A finished task leaving the 24-hour window is not news, and a row only cut by the
	// cap never left the board: neither may read as a removal.
	it("does not report a finished task aging out, nor rows past the cap, as removed", () => {
		const live = board(120);
		const done = task({ id: "done", seq: 900, status: "completed", movedAt: "2026-08-24T18:30:00.000Z" });
		coordinatorBoardTrailer(project, [...live, done], "r", NOW);
		expect(coordinatorBoardTrailer(project, [...live, done], "r", at(60 * 60_000 - 1))).toBe("");
		const moved = live.map((t) => (t.id === "t110" ? { ...t, priority: "P0" } as Task : t));
		const delta = coordinatorBoardTrailer(project, [...moved, done], "r", at(60 * 60_000 - 1));
		expect(delta.split("\n").filter((line) => line.startsWith("<seq:"))).toEqual([expect.stringContaining("<seq:210>")]);
		expect(delta).not.toContain("deleted");
	});

	it("sends the whole board instead of a delta that lists most of it", () => {
		const tasks = board(4);
		coordinatorBoardTrailer(project, tasks, "r", NOW);
		const next = tasks.map((t) => ({ ...t, priority: "P0" }) as Task);
		expect(coordinatorBoardTrailer(project, next, "r", at(1_000))).not.toContain("since=");
	});
});
