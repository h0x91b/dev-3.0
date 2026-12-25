import type { Epic, Task } from "../../../../shared/types";
import type { BoardLineageNode } from "../../board-service";
import { buildEpicForest, buildTaskTree, type TreeNode } from "../tree-model";

function task(id: string, seq: number, overrides: Partial<Task> = {}): Task {
	return {
		id, seq, projectId: "p1", title: `Task ${seq}`, description: "", status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
		labelIds: [], ...overrides,
	} as Task;
}

const childOf = (parentId: string, projectId = "p1") => ({ origin: { kind: "task" as const, taskId: parentId, projectId } });

const outsideParent: BoardLineageNode = {
	id: "far", projectId: "p9", projectName: "Elsewhere", seq: 900, variantIndex: null, status: "in-progress", title: "Far parent",
};

function shape(nodes: readonly TreeNode[]): unknown[] {
	return nodes.map((node) => {
		const label = node.kind === "group" ? node.key : node.kind === "ghost" ? `ghost ${node.ref.seq}` : `${node.matches ? "" : "~"}${node.key}`;
		return node.children.length ? [label, shape(node.children)] : label;
	});
}

describe("buildTaskTree", () => {
	it("nests tasks under their lineage origin, newest first", () => {
		const tasks = [task("a", 1), task("b", 2, childOf("a")), task("c", 3, childOf("a")), task("d", 4, childOf("c")), task("e", 5)];
		const roots = buildTaskTree({ tasks, scopeTasks: tasks, lineageNode: () => null });
		expect(shape(roots)).toEqual(["p1#5", ["p1#1", [["p1#3", ["p1#4"]], "p1#2"]]]);
	});

	it("collapses variants into one node, and children of any variant hang under it", () => {
		const tasks = [
			task("v1", 7, { groupId: "g", variantIndex: 1 }),
			task("v2", 7, { groupId: "g", variantIndex: 2 }),
			task("kid", 8, childOf("v2")),
		];
		const roots = buildTaskTree({ tasks, scopeTasks: tasks, lineageNode: () => null });
		expect(shape(roots)).toEqual([["p1#7", ["p1#8"]]]);
		expect(roots[0].kind === "task" && roots[0].tasks.map((t) => t.id)).toEqual(["v1", "v2"]);
	});

	it("shows a parent from another project as a ghost root", () => {
		const tasks = [task("a", 1, childOf("far", "p9")), task("b", 2, childOf("far", "p9"))];
		const roots = buildTaskTree({ tasks, scopeTasks: tasks, lineageNode: (id) => (id === "far" ? outsideParent : null) });
		expect(shape(roots)).toEqual([["ghost 900", ["p1#2", "p1#1"]]]);
		expect(roots[0]).toMatchObject({ kind: "ghost", key: "ghost:p9#900", matches: false });
	});

	it("keeps a non-matching ancestor as context and drops non-matching leaves", () => {
		const scope = [task("a", 1), task("b", 2, childOf("a")), task("c", 3)];
		const roots = buildTaskTree({ tasks: [scope[1]], scopeTasks: scope, lineageNode: () => null });
		expect(shape(roots)).toEqual([["~p1#1", ["p1#2"]]]);
	});

	it("survives an origin cycle", () => {
		const tasks = [task("a", 1, childOf("b")), task("b", 2, childOf("a"))];
		const roots = buildTaskTree({ tasks, scopeTasks: tasks, lineageNode: () => null });
		const count = (list: readonly TreeNode[]): number => list.reduce((n, node) => n + 1 + count(node.children), 0);
		expect(count(roots)).toBe(2);
	});
});

describe("buildEpicForest", () => {
	const a: Epic = { id: "ea", name: "alpha", color: "#22c55e", archived: false, createdAt: 2 };
	const b: Epic = { id: "eb", name: "Beta", color: "#3b82f6", archived: false, createdAt: 1 };
	const gone: Epic = { id: "ez", name: "Archived one", color: "#ef4444", archived: true, createdAt: 0 };
	const forest = (tasks: Task[], opts: { scopeTasks?: Task[]; lineageOnly?: boolean; lineage?: BoardLineageNode } = {}) =>
		buildEpicForest(
			{ tasks, scopeTasks: opts.scopeTasks ?? tasks, epics: [gone, b, a], lineageNode: (id) => (opts.lineage?.id === id ? opts.lineage : null) },
			{ lineageOnly: opts.lineageOnly ?? false },
		);

	it("keeps a child in its own epic as a root there, even when its parent is in another", () => {
		const tasks = [task("p", 1, { epicId: "ea" }), task("c", 2, { ...childOf("p"), epicId: "eb" }), task("cc", 3, { ...childOf("c"), epicId: "eb" })];
		expect(shape(forest(tasks))).toEqual([["epic:ea", ["p1#1"]], ["epic:eb", [["p1#2", ["p1#3"]]]]]);
	});
});
