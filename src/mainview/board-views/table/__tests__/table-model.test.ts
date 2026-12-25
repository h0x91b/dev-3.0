import { describe, expect, it } from "vitest";
import type { BoardColumnSlot, CustomColumn, Task } from "../../../../shared/types";
import { defaultTableLayout, normalizeTableLayout, sortTableTasks, type TableSortContext } from "../table-model";

function task(overrides: Partial<Task>): Task {
	return {
		id: "t", seq: 1, projectId: "p1", title: "Task", description: "", status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
		...overrides,
	} as Task;
}

const reviewCol = { id: "c-review", name: "QA", color: "#fff" } as CustomColumn;
const columns: BoardColumnSlot[] = [
	{ type: "builtin", status: "todo" },
	{ type: "builtin", status: "in-progress" },
	{ type: "custom", col: reviewCol, members: [{ projectId: "p1", columnId: "c-review" }] },
	{ type: "builtin", status: "completed" },
];

const ctx: TableSortContext = {
	columns,
	agentName: (id) => ({ a1: "Claude", a2: "Codex" })[id ?? ""] ?? "",
	projectName: (id) => ({ p1: "Alpha", p2: "Beta" })[id] ?? "",
	taskSeqById: (id) => ({ parent1: 5, parent2: 2 })[id] ?? null,
	labelNames: (task) => (task.labelIds ?? []).map((id) => ({ x: "Bug", y: "Alpha" })[id] ?? ""),
};

describe("normalizeTableLayout", () => {
	it("falls back to the default for garbage", () => {
		expect(normalizeTableLayout(42, "project")).toEqual(defaultTableLayout("project"));
		expect(normalizeTableLayout({ columns: "x" }, "project")).toEqual(defaultTableLayout("project"));
	});

	it("drops unknown and duplicate columns and restores the canonical order", () => {
		const layout = normalizeTableLayout({ columns: ["priority", "bogus", "title", "priority"], sort: ["seq", "asc"] }, "project");
		expect(layout.columns).toEqual(["title", "priority"]);
		expect(layout.sort).toEqual(["seq", "asc"]);
	});

	it("always keeps the title column", () => {
		expect(normalizeTableLayout({ columns: ["seq"] }, "project").columns).toEqual(["seq", "title"]);
	});
});

describe("sortTableTasks", () => {
	const a = task({ id: "a", seq: 3, title: "banana", status: "completed", priority: "P2", agentId: "a2", projectId: "p2",
		createdAt: "2026-10-03T00:00:00Z", branchName: "feat/b", labelIds: ["x", "y"], prNumber: 12 });
	const b = task({ id: "b", seq: 1, title: "Apple", status: "todo", priority: "P0", agentId: "a1", projectId: "p1",
		createdAt: "2026-10-01T00:00:00Z", branchName: null, origin: { kind: "task", taskId: "parent1", projectId: "p1" } });
	const c = task({ id: "c", seq: 2, title: "cherry", status: "in-progress", customColumnId: "c-review", agentId: null,
		createdAt: "2026-10-02T00:00:00Z", branchName: "feat/a", labelIds: ["x"], origin: { kind: "task", taskId: "parent2", projectId: "p1" } });
	const all = [a, b, c];
	const ids = (sort: Parameters<typeof sortTableTasks>[1]) => sortTableTasks(all, sort, ctx).map((t) => t.id);

	it("sorts by seq both ways", () => {
		expect(ids(["seq", "asc"])).toEqual(["b", "c", "a"]);
		expect(ids(["seq", "desc"])).toEqual(["a", "c", "b"]);
	});

	it("sorts priority by urgency, P0 first, missing as the default priority", () => {
		expect(ids(["priority", "asc"])).toEqual(["b", "a", "c"]);
	});

	it("keeps empty values last in both directions", () => {
		const idle = task({ id: "idle", seq: 9, createdAt: "" });
		expect(sortTableTasks([idle, ...all], ["activity", "asc"], ctx).map((t) => t.id).pop()).toBe("idle");
		expect(ids(["branch", "desc"])).toEqual(["a", "c", "b"]);
		expect(ids(["agent", "desc"])).toEqual(["a", "b", "c"]);
	});

	describe("live coordinators", () => {
		const coord = (id: string, overrides: Partial<Task> = {}) =>
			task({ id, seq: 0, title: "zzz", priority: "P4", taskType: "coordinator", status: "in-progress", ...overrides });
		const first = (tasks: Task[], sort: Parameters<typeof sortTableTasks>[1]) => sortTableTasks(tasks, sort, ctx).map((t) => t.id);

		it("come first under any sort column and direction", () => {
			const k = coord("k");
			for (const sort of [["activity", "desc"], ["title", "asc"], ["priority", "asc"], ["priority", "desc"], ["seq", "desc"]] as const) {
				expect(first([...all, k], sort)[0]).toBe("k");
			}
		});
	});
});
