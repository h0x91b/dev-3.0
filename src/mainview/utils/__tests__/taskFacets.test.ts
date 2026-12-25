import type { CodingAgent, Label, Task } from "../../../shared/types";
import {
	isAttentionTask,
	isTaskStalled,
	STALLED_AFTER_HOURS,
	taskQueryContext,
	taskStatusValues,
	buildFilterGroups,
	type FacetResolver,
	type FilterFunnelOption,
} from "../taskFacets";
import { matchesTaskQuery } from "../taskSearch";

const claude: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	configurations: [{ id: "c1", name: "Default" }],
	defaultConfigId: "c1",
};
const codex: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	configurations: [{ id: "x1", name: "Default" }],
	defaultConfigId: "x1",
};

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		seq: 1,
		projectId: "p1",
		title: "Task",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: "builtin-claude",
		configId: "c1",
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

const bugLabel: Label = { id: "l-bug", name: "Bug", color: "#ef4444" };
const featureLabel: Label = { id: "l-feat", name: "Feature", color: "#22c55e" };

describe("taskQueryContext", () => {
	const resolver: FacetResolver = {
		agents: [claude, codex],
		labelsFor: () => [bugLabel],
		statusValuesFor: () => ["in-progress", "Agent is Working"],
		priorityFor: () => "P1",
		hasPortFor: () => true,
		isAttentionFor: () => false,
		prNumberFor: () => 123,
	};

	it("resolves each facet field from the resolver", () => {
		const c = taskQueryContext(makeTask(), resolver);
		expect(c.labelNames).toEqual(["Bug"]);
		expect(c.agentName).toBe("Claude");
		expect(c.statusValues).toEqual(["in-progress", "Agent is Working"]);
		expect(c.priorityValue).toBe("p1");
		expect(c.hasPort).toBe(true);
		expect(c.isAttention).toBe(false);
		expect(c.prNumber).toBe(123);
	});
});

describe("taskStatusValues", () => {
	const waiting = { name: "Waiting on Others" };
	const builtInQuery = "status:review-by-user status:review-by-colleague status:in-progress status:review-by-ai";
	const matches = (task: Task, column: { name: string } | undefined, query: string) =>
		matchesTaskQuery(task, query, taskQueryContext(task, {
			agents: [],
			labelsFor: () => [],
			statusValuesFor: (t) => taskStatusValues(t, column, "Your Review"),
			priorityFor: () => "P3",
			hasPortFor: () => false,
			isAttentionFor: () => false,
		}));

	it("keeps a custom-column task out of built-in status selections (#1804)", () => {
		const parked = makeTask({ status: "review-by-user", customColumnId: "col-wait" });
		expect(matches(parked, waiting, builtInQuery)).toBe(false);
		expect(matches(parked, waiting, 'status:"Your Review"')).toBe(false);
	});

	it("falls back to the underlying status when the custom column no longer exists", () => {
		const dangling = makeTask({ status: "review-by-user", customColumnId: "deleted" });
		expect(matches(dangling, undefined, builtInQuery)).toBe(true);
	});
});

describe("buildFilterGroups", () => {
	const statusCandidates: FilterFunnelOption[] = [
		{ facet: "status", value: "in-progress", label: "Agent is Working" },
		{ facet: "status", value: "review-by-user", label: "Your Review" },
		{ facet: "status", value: "On Hold", label: "On Hold", color: "#abcdef" },
	];
	const priorityCandidates: FilterFunnelOption[] = [
		{ facet: "priority", value: "P0", label: "P0 — Highest" },
		{ facet: "priority", value: "P1", label: "P1 — High" },
		{ facet: "priority", value: "P2", label: "P2 — Normal" },
		{ facet: "priority", value: "P3", label: "P3 — Low" },
		{ facet: "priority", value: "P4", label: "P4 — Lowest" },
	];
	const candidates = { priorityCandidates, statusCandidates, flagLabels: { attention: "Needs attention", port: "Has running port", home: "Home", hidden: "Hidden from sidebar", hibernated: "Hibernated", keptAlive: "Kept alive" }, typeLabels: { standard: "Standard", coordinator: "Coordinator", "pr-review": "PR review", "board-cleanup": "Board cleanup" } };

	function resolverFor(): FacetResolver {
		const labelsById: Record<string, Label[]> = {
			working: [bugLabel],
			parked: [featureLabel],
		};
		const ports = new Set(["parked"]);
		return {
			agents: [claude, codex],
			labelsFor: (task) => labelsById[task.id] ?? [],
			statusValuesFor: (task) =>
				task.customColumnId === "col" ? taskStatusValues(task, { name: "On Hold" }, "Your Review") : taskStatusValues(task, undefined, "Agent is Working"),
			priorityFor: (task) => task.priority ?? "P2",
			hasPortFor: (task) => ports.has(task.id),
		isAttentionFor: (task) => isAttentionTask(task),
		};
	}

	it("leads with PRIORITY, lists present values, hides empty groups, sorts labels/agents", () => {
		const tasks = [
			makeTask({ id: "working", status: "in-progress", priority: "P0", agentId: "builtin-codex", configId: "x1" }),
			makeTask({ id: "parked", status: "review-by-user", customColumnId: "col", agentId: "builtin-claude", configId: "c1" }),
		];
		const groups = buildFilterGroups(tasks, resolverFor(), candidates);
		// PRIORITY is the first group.
		expect(groups[0].id).toBe("priority");
		const byId = Object.fromEntries(groups.map((g) => [g.id, g.options]));

		// PRIORITY: only present levels (P0 explicit, P2 default), candidate order.
		expect(byId.priority.map((o) => o.value)).toEqual(["P0", "P2"]);
		// STATUS: every candidate, in candidate order, present or not.
		expect(byId.status.map((o) => o.value)).toEqual(["in-progress", "review-by-user", "On Hold"]);
		// LABELS + AGENTS sorted alphabetically.
		expect(byId.labels.map((o) => o.label)).toEqual(["Bug", "Feature"]);
		expect(byId.agents.map((o) => o.label)).toEqual(["Claude", "Codex"]);
		// FLAGS: attention (the review task) + port (the parked task).
		expect(byId.flags.map((o) => `${o.facet}:${o.value}`)).toEqual(["is:attention", "has:port"]);
	});
});

describe("buildFilterGroups — SPACES group", () => {
	const baseResolver: FacetResolver = {
		agents: [],
		labelsFor: () => [],
		statusValuesFor: (task) => [task.status],
		priorityFor: (task) => task.priority ?? "P2",
		hasPortFor: () => false,
		isAttentionFor: (task) => isAttentionTask(task),
	};
	const spaceCandidates = {
		priorityCandidates: [{ facet: "priority" as const, value: "P2", label: "P2 — Normal" }],
		statusCandidates: [{ facet: "status" as const, value: "in-progress", label: "Agent is Working" }],
		flagLabels: { attention: "Needs attention", port: "Has running port", home: "Home", hidden: "Hidden from sidebar", hibernated: "Hibernated", keptAlive: "Kept alive" },
		typeLabels: { standard: "Standard", coordinator: "Coordinator", "pr-review": "PR review", "board-cleanup": "Board cleanup" },
	};

	it("lists every space present in the pool, alphabetically, after STATUS", () => {
		const spacesByProject: Record<string, string[]> = {
			p1: ["Labs", "Client X"],
			p2: ["Client X"],
			p3: [],
		};
		const groups = buildFilterGroups(
			[
				makeTask({ id: "a", projectId: "p1" }),
				makeTask({ id: "b", projectId: "p2" }),
				makeTask({ id: "c", projectId: "p3" }),
			],
			{ ...baseResolver, spaceNamesFor: (task) => spacesByProject[task.projectId] ?? [] },
			spaceCandidates,
		);
		const ids = groups.map((g) => g.id);
		expect(ids).toContain("spaces");
		expect(ids.indexOf("spaces")).toBeGreaterThan(ids.indexOf("status"));
		const spaceGroup = groups.find((g) => g.id === "spaces")!;
		// p3 is in no space, so the computed Home option trails the real ones.
		expect(spaceGroup.options.map((o) => o.label)).toEqual(["Client X", "Labs", "Home"]);
		expect(spaceGroup.options.filter((o) => o.facet === "space").map((o) => o.value)).toEqual(["Client X", "Labs"]);
	});
});

describe("is:stalled", () => {
	const HOUR = 60 * 60 * 1000;
	const entered = "2026-01-01T00:00:00Z";
	const enteredMs = Date.parse(entered);
	const atLimit = enteredMs + STALLED_AFTER_HOURS * HOUR;

	it("never flags a hibernated task: its agent is gone, not hung", () => {
		const task = makeTask({ status: "in-progress", statusEnteredAt: entered, hibernated: true });
		expect(isTaskStalled(task, atLimit)).toBe(false);
	});
});

describe("has:pr / pr: context", () => {
	const base: FacetResolver = { agents: [], labelsFor: () => [], statusValuesFor: () => [], priorityFor: () => "P3", hasPortFor: () => false, isAttentionFor: () => false };
	const cache = (number: number, state: string | null) => ({
		number, url: `https://github.com/o/r/pull/${number}`, ciStatus: null, reviewState: null, unresolvedCount: null,
		mergeState: { mergeable: null, status: null, state }, checks: [], prTitle: null, isDraft: null, cachedAt: "2026-01-01T00:00:00Z",
	});

	it("a finished task's frozen OPEN reads as unknown, so pr:open skips it", () => {
		for (const status of ["completed", "cancelled"] as const) {
			const task = makeTask({ status, prNumber: 5, prStatusCache: cache(5, "OPEN"), pullRequests: [{ number: 5, url: "u", state: "OPEN", firstSeenAt: "" }] });
			expect(taskQueryContext(task, base).prState).toBeNull();
			expect(taskQueryContext(task, { ...base, prNumberFor: () => 5, prStateFor: () => "OPEN" }).prState).toBeNull();
			expect(taskQueryContext(task, base).hasPr).toBe(true);
		}
	});

	it("a live PR with no known state never borrows another PR's state", () => {
		const task = makeTask({ prNumber: 5, prStatusCache: cache(5, "MERGED") });
		const c = taskQueryContext(task, { ...base, prNumberFor: () => 9 });
		expect(c.hasPr).toBe(true);
		expect(c.prState).toBeNull();
	});
});
