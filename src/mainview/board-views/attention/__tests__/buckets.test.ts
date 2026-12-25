import type { Task } from "../../../../shared/types";
import { fillBuckets, normalizeAttentionLayout, type AttentionBucket } from "../buckets";

function task(seq: number, overrides: Partial<Task> = {}): Task {
	return {
		id: `t${seq}`, seq, projectId: "p1", title: `task ${seq}`, description: "", status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
		customColumnId: null, labelIds: [], notes: [], history: [], ...overrides,
	};
}

// A stand-in matcher: the query is a status name, `*` matches anything.
const byStatus = (t: Task, q: string) => q === "*" || q.split(" ").includes(t.status);
const bucket = (id: string, query: string, sort: AttentionBucket["sort"] = "priority"): AttentionBucket => ({ id, name: "", query, sort });

describe("normalizeAttentionLayout", () => {
	it("keeps an empty list: the user removed every bucket on purpose", () => {
		expect(normalizeAttentionLayout({ buckets: [] }).buckets).toEqual([]);
	});
});

describe("fillBuckets", () => {
	it("puts a task in the first bucket it matches, so nothing shows twice", () => {
		const tasks = [task(1, { status: "user-questions" }), task(2)];
		const [first, second] = fillBuckets(tasks, [bucket("a", "user-questions"), bucket("b", "*")], byStatus);
		expect(first.tasks.map((t) => t.seq)).toEqual([1]);
		expect(second.tasks.map((t) => t.seq)).toEqual([2]);
	});

	it("gives tasks the Active switch hides only to a bucket that names a status", () => {
		const matches = (t: Task, q: string) => q === "*" || q.split(" ").includes(`status:${t.status}`);
		const shown = [task(1, { status: "todo" })];
		const hidden = [task(2, { status: "completed" })];
		const [any, done] = fillBuckets(shown, [bucket("any", "*"), bucket("done", "status:completed")], matches, hidden);
		expect(any.tasks.map((t) => t.seq)).toEqual([1]);
		expect(done.tasks.map((t) => t.seq)).toEqual([2]);
	});
});

