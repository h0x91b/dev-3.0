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

const { coordinatorBoardTrailer } = await import("../coordinator-board");
const { clearBoardBaselines } = await import("../coordinator-board-baselines");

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

describe("coordinatorBoardTrailer", () => {
	beforeEach(() => clearBoardBaselines());

	const at = (ms: number) => new Date(NOW.getTime() + ms);
	const board = (count: number, change: (t: Task) => Task = (t) => t) =>
		Array.from({ length: count }, (_, i) => change(task({ id: `t${i}`, seq: 100 + i, title: `Task ${i}`, statusEnteredAt: "2026-08-25T17:00:00.000Z" })));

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

	it("reports a task sent back to To Do with its new column, and a deleted one as deleted", () => {
		const tasks = board(10);
		coordinatorBoardTrailer(project, tasks, "r", NOW);
		const next = tasks.filter((t) => t.id !== "t2").map((t) => (t.id === "t3" ? { ...t, status: "todo" } as Task : t));
		const delta = coordinatorBoardTrailer(project, next, "r", at(1_000));
		expect(delta).toMatch(/<seq:103>\s+P\d\s+To Do/);
		expect(delta).toMatch(/<seq:102>\s+deleted/);
	});

	it("lists the last few finished tasks and counts the rest, but never hides one that is news", () => {
		const live = board(4);
		const finished = Array.from({ length: 30 }, (_, i) => task({ id: `f${i}`, seq: 500 + i, status: "completed", movedAt: at(-60_000 * (i + 1)).toISOString() }));
		const rows = (text: string) => text.split("\n").filter((line) => /^<seq:5\d\d>/.test(line)).length;
		const first = coordinatorBoardTrailer(project, [...live, ...finished], "r", NOW);
		expect(rows(first)).toBe(5);
		expect(first).toContain('finished-24h="30"');
		expect(first).toContain("(25 more finished earlier");
		const more = Array.from({ length: 8 }, (_, i) => task({ id: `n${i}`, seq: 580 + i, status: "completed", movedAt: at(1_000).toISOString() }));
		expect(rows(coordinatorBoardTrailer(project, [...live, ...finished, ...more], "r", at(2_000)))).toBe(8);
	});
});
