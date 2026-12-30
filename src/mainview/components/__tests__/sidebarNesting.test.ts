import type { Task } from "../../../shared/types";
import { nestTiers, visibleTasks, type SidebarNode } from "../sidebarNesting";
import type { SidebarTier } from "../sidebarTiers";

const tier = (kind: "coordinators" | "needs-you" | "waiting", ...ids: string[]): SidebarTier => ({
	kind,
	key: kind,
	tasks: ids.map((id) => ({ id }) as Task),
});
const parents = (map: Record<string, string>) => (id: string) => map[id] ?? null;
const outline = (nodes: SidebarNode[]): unknown[] => nodes.map((n) => (n.children.length ? [n.task.id, outline(n.children)] : n.task.id));

describe("nestTiers", () => {
	it("lifts a waiting parent to the tier of the child that needs the user, and counts only that tier's own tasks", () => {
		const result = nestTiers([tier("needs-you", "x", "child"), tier("waiting", "parent", "y")], parents({ child: "parent" }));
		expect(result.map((r) => [r.kind, outline(r.nodes), r.count])).toEqual([
			["needs-you", ["x", ["parent", ["child"]]], 2],
			["waiting", ["y"], 1],
		]);
	});

	it("moves a coordinator into NEEDS YOU while its children need the user, and leaves the others on top", () => {
		const tiers = [tier("coordinators", "idle", "coord"), tier("needs-you", "question", "review"), tier("waiting", "busy", "idle-child")];
		const result = nestTiers(tiers, parents({ question: "coord", review: "coord", busy: "coord", "idle-child": "idle" }));
		expect(result.map((r) => [r.kind, outline(r.nodes), r.count])).toEqual([
			["coordinators", [["idle", ["idle-child"]]], 1],
			["needs-you", [["coord", ["question", "review", "busy"]]], 2],
		]);
	});

	it("skips an ancestor that is not listed", () => {
		const [result] = nestTiers([tier("waiting", "top", "leaf")], parents({ leaf: "finished", finished: "top" }));
		expect(outline(result.nodes)).toEqual([["top", ["leaf"]]]);
	});

	it("never drops a task when origins form a cycle", () => {
		const [result] = nestTiers([tier("waiting", "a", "b", "c")], parents({ a: "b", b: "a", c: "a" }));
		expect(visibleTasks(result.nodes, () => false).map((t) => t.id).sort()).toEqual(["a", "b", "c"]);
	});
});
