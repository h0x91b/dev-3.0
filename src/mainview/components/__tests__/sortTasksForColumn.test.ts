import { describe, it, expect } from "vitest";
import { sortTasksForColumn } from "../sortTasks";
import type { Task } from "../../../shared/types";

let nextSeq = 1;

function makeTask(overrides: Partial<Task> & { id: string }): Task {
	return {
		seq: nextSeq++,
		projectId: "p1",
		title: "Task",
		description: "desc",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

function ids(tasks: Task[]): string[] {
	return tasks.map((t) => t.id);
}

/** ISO stamp N days into 2025-02, so ordering is obvious from the day number. */
function day(n: number): string {
	return `2025-02-${String(n).padStart(2, "0")}T00:00:00Z`;
}

describe("sortTasksForColumn — oldest-first (default)", () => {
	it("keeps priority as the topmost key — every P0 above every P1", () => {
		const tasks = [
			makeTask({ id: "p1-stale", priority: "P1", statusEnteredAt: day(1) }),
			makeTask({ id: "p0-fresh", priority: "P0", statusEnteredAt: day(9) }),
		];
		expect(ids(sortTasksForColumn(tasks, "oldest-first"))).toEqual(["p0-fresh", "p1-stale"]);
	});
});

describe("sortTasksForColumn — completed / cancelled columns", () => {
	it("shows the freshest finish on top regardless of the sort setting", () => {
		const tasks = [
			makeTask({ id: "old", status: "completed", movedAt: day(1) }),
			makeTask({ id: "recent", status: "completed", movedAt: day(9) }),
		];
		for (const order of ["oldest-first", "newest-first"] as const) {
			expect(ids(sortTasksForColumn(tasks, order, "completed"))).toEqual(["recent", "old"]);
		}
	});
});

