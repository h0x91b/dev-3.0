import { describe, it, expect } from "vitest";
import { groupTasksIntoTiers, type TierGroupingContext } from "../sidebarTiers";
import type { Task } from "../../../shared/types";

function makeTask(overrides: Partial<Task> & { id: string }): Task {
	return {
		seq: 1,
		projectId: "p1",
		title: "Task",
		description: "desc",
		status: "in-progress",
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

function ctx(overrides?: Partial<TierGroupingContext>): TierGroupingContext {
	return {
		scope: "project",
		sortOrder: "oldest-first",
		orderedCustomColumns: [],
		...overrides,
	};
}

function ids(tasks: Task[]): string[] {
	return tasks.map((t) => t.id);
}

/** Convenience: map tier kinds in render order. */
function kinds(tiers: ReturnType<typeof groupTasksIntoTiers>): string[] {
	return tiers.map((t) => t.kind);
}

// ============================================================
// Tier boundaries — which status lands in which tier
// ============================================================

describe("groupTasksIntoTiers — tier membership by status", () => {
	it("full active set produces NEEDS YOU → WAITING with all PR reviews on top", () => {
		const tasks = [
			makeTask({ id: "working", status: "in-progress" }),
			makeTask({ id: "ai", status: "review-by-ai" }),
			makeTask({ id: "review", status: "review-by-user" }),
			makeTask({ id: "question", status: "user-questions" }),
			makeTask({ id: "pr-hot", status: "review-by-colleague" }),
			makeTask({ id: "pr-cold", status: "review-by-colleague" }),
		];
		const tiers = groupTasksIntoTiers(tasks, ctx());
		expect(kinds(tiers)).toEqual(["needs-you", "waiting"]);
		expect(ids(tiers[0].tasks).sort()).toEqual(["pr-cold", "pr-hot", "question", "review"]);
		expect(ids(tiers[1].tasks).sort()).toEqual(["ai", "working"]);
	});
});

// ============================================================
// Non-actionable statuses stay in WAITING
// ============================================================

// ============================================================
// Priority banding within a tier
// ============================================================

// ============================================================
// Oldest-movedAt / seq tiebreak within a band
// ============================================================

// ============================================================
// Custom-column tiers — ordering + positioning between NEEDS YOU and WAITING
// ============================================================

describe("groupTasksIntoTiers — custom columns", () => {
	it("custom columns are keyed per project so two projects' columns do not merge (global scope)", () => {
		const tasks = [
			makeTask({ id: "p1-hold", projectId: "p1", status: "in-progress", customColumnId: "onhold" }),
			makeTask({ id: "p2-hold", projectId: "p2", status: "in-progress", customColumnId: "onhold" }),
		];
		const tiers = groupTasksIntoTiers(tasks, ctx({
			scope: "global",
			orderedCustomColumns: [
				{ projectId: "p1", columnId: "onhold" },
				{ projectId: "p2", columnId: "onhold" },
			],
		}));
		expect(kinds(tiers)).toEqual(["custom", "custom"]);
		expect(ids(tiers[0].tasks)).toEqual(["p1-hold"]);
		expect(ids(tiers[1].tasks)).toEqual(["p2-hold"]);
	});
});

// ============================================================
// Empty-tier omission
// ============================================================

// ============================================================
// Purity — the input array is not mutated
// ============================================================

describe("groupTasksIntoTiers — purity", () => {
	it("does not mutate or reorder the caller's array", () => {
		const tasks = [
			makeTask({ id: "b", status: "review-by-user", priority: "P4" }),
			makeTask({ id: "a", status: "review-by-user", priority: "P0" }),
		];
		const snapshot = ids(tasks);
		groupTasksIntoTiers(tasks, ctx());
		expect(ids(tasks)).toEqual(snapshot);
	});
});

// ============================================================
// In-band order follows the global setting
// ============================================================

// ============================================================
// Has Questions leads NEEDS YOU
// ============================================================

describe("groupTasksIntoTiers — user-questions lead NEEDS YOU", () => {
	const question = (id: string, extra: Partial<Task> = {}) => makeTask({ id, status: "user-questions", ...extra });
	const review = (id: string, extra: Partial<Task> = {}) => makeTask({ id, status: "review-by-user", ...extra });

	it("puts a P4 question above P0 reviews and PR reviews", () => {
		const tasks = [
			review("p0-review", { priority: "P0" }),
			makeTask({ id: "p0-pr", status: "review-by-colleague", priority: "P0" }),
			question("p4-question", { priority: "P4" }),
		];
		expect(ids(groupTasksIntoTiers(tasks, ctx())[0].tasks)).toEqual(["p4-question", "p0-review", "p0-pr"]);
	});
});

describe("groupTasksIntoTiers — coordinators tier", () => {
	const coord = (id: string, overrides: Partial<Task> = {}) => makeTask({ id, taskType: "coordinator", ...overrides });

	it("orders coordinators by band then clock, and omits the tier when there are none", () => {
		const tiers = groupTasksIntoTiers([coord("p2", { priority: "P2" }), coord("p1", { priority: "P1" })], ctx());
		expect(ids(tiers[0].tasks)).toEqual(["p1", "p2"]);
		expect(kinds(groupTasksIntoTiers([makeTask({ id: "w" })], ctx()))).toEqual(["waiting"]);
	});
});
