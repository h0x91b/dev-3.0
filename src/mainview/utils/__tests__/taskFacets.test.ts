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
import en from "../../i18n/translations/en";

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

describe("isAttentionTask", () => {
	it("is true for attention statuses", () => {
		expect(isAttentionTask(makeTask({ status: "user-questions" }))).toBe(true);
		expect(isAttentionTask(makeTask({ status: "review-by-user" }))).toBe(true);
	});

	it("is false for a working task", () => {
		expect(isAttentionTask(makeTask({ status: "in-progress" }))).toBe(false);
	});

	it("is true for every PR-review task", () => {
		expect(isAttentionTask(makeTask({ status: "review-by-colleague" }))).toBe(true);
	});
});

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

	it("reports the agent the main pane runs when the task picked none", () => {
		const pane = { agentCmd: "codex", sessionId: null, agentId: "builtin-codex", configId: "x1", agentFromDefault: true };
		const c = taskQueryContext(makeTask({ agentId: null, configId: null, worktreePath: "/wt", sessionState: { panes: [pane] } }), resolver);
		expect(c.agentName).toBe("Codex");
	});

	it("reports a null agent name when unassigned", () => {
		const c = taskQueryContext(makeTask({ agentId: null }), resolver);
		expect(c.agentName).toBeNull();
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

	it("gives a custom-column task only its column name", () => {
		expect(taskStatusValues(makeTask({ status: "review-by-user" }), waiting, "Your Review")).toEqual(["Waiting on Others"]);
	});

	it("gives a built-in task its status id and label", () => {
		expect(taskStatusValues(makeTask({ status: "review-by-user" }), undefined, "Your Review")).toEqual(["review-by-user", "Your Review"]);
	});

	it("keeps a custom-column task out of built-in status selections (#1804)", () => {
		const parked = makeTask({ status: "review-by-user", customColumnId: "col-wait" });
		expect(matches(parked, waiting, builtInQuery)).toBe(false);
		expect(matches(parked, waiting, 'status:"Your Review"')).toBe(false);
	});

	it("matches a custom-column task by its column, and with no status filter", () => {
		const parked = makeTask({ status: "review-by-user", customColumnId: "col-wait" });
		expect(matches(parked, waiting, `${builtInQuery} status:"Waiting on Others"`)).toBe(true);
		expect(matches(parked, waiting, "")).toBe(true);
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

	it("drops the FLAGS group entirely when no task is attention or has a port", () => {
		const tasks = [makeTask({ id: "working", status: "in-progress" })];
		const groups = buildFilterGroups(tasks, resolverFor(), candidates);
		expect(groups.find((g) => g.id === "flags")).toBeUndefined();
		expect(groups.find((g) => g.id === "status")?.options.map((o) => o.value)).toEqual(["in-progress", "review-by-user", "On Hold"]);
	});

	it("offers is:hibernated only while a hibernated task is in the pool", () => {
		const flagsOf = (tasks: Task[]) => buildFilterGroups(tasks, resolverFor(), candidates)
			.find((g) => g.id === "flags")?.options.map((o) => `${o.facet}:${o.value}`) ?? [];
		expect(flagsOf([makeTask({ id: "awake", status: "in-progress" })])).not.toContain("is:hibernated");
		expect(flagsOf([makeTask({ id: "sleep", status: "in-progress", hibernated: true })])).toEqual(["is:hibernated"]);
		const dead = makeTask({ id: "dead", status: "in-progress", worktreePath: "/tmp/wt", runtimeState: { runtime: "idle", updatedAt: 0 } });
		expect(flagsOf([dead])).toEqual(["is:hibernated"]);
		const exited = makeTask({ id: "exited", status: "in-progress", worktreePath: "/tmp/wt", agentExitedAt: "2026-11-13T10:00:00.000Z" });
		expect(flagsOf([exited])).toEqual(["is:hibernated"]);
		expect(taskQueryContext(dead, resolverFor()).isHibernated).toBe(true);
	});

	it("offers is:keepalive only while a kept-alive task is in the pool", () => {
		const flagsOf = (tasks: Task[]) => buildFilterGroups(tasks, resolverFor(), candidates)
			.find((g) => g.id === "flags")?.options.map((o) => `${o.facet}:${o.value}`) ?? [];
		expect(flagsOf([makeTask({ id: "plain", status: "in-progress" })])).not.toContain("is:keepalive");
		const kept = makeTask({ id: "kept", status: "in-progress", keepAlive: { enabled: true } });
		expect(flagsOf([kept])).toContain("is:keepalive");
		expect(taskQueryContext(kept, resolverFor()).isKeptAlive).toBe(true);
	});

	it("drops the TYPES group when every task is standard", () => {
		const groups = buildFilterGroups([makeTask({ id: "working" })], resolverFor(), candidates);
		expect(groups.map((g) => g.id)).not.toContain("types");
	});

	it("lists present task types after STATUS, standard first, then the TASK_TYPES order", () => {
		const tasks = [
			makeTask({ id: "a", taskType: "pr-review" }),
			makeTask({ id: "b" }),
			makeTask({ id: "c", taskType: "coordinator" }),
		];
		const groups = buildFilterGroups(tasks, resolverFor(), candidates);
		const ids = groups.map((g) => g.id);
		expect(ids.indexOf("types")).toBe(ids.indexOf("status") + 1);
		const types = groups.find((g) => g.id === "types")!.options;
		expect(types.map((o) => `${o.facet}:${o.value}`)).toEqual(["type:standard", "type:coordinator", "type:pr-review"]);
		expect(types.map((o) => o.label)).toEqual(["Standard", "Coordinator", "PR review"]);
	});

	it("puts an untyped task in the query context as standard, so type:standard finds it", () => {
		const untyped = makeTask({ id: "b" });
		expect(taskQueryContext(untyped, resolverFor()).taskType).toBe("standard");
		expect(matchesTaskQuery(untyped, "type:standard", taskQueryContext(untyped, resolverFor()))).toBe(true);
		const coord = makeTask({ id: "c", taskType: "coordinator" });
		expect(matchesTaskQuery(coord, "type:standard", taskQueryContext(coord, resolverFor()))).toBe(false);
	});

	it("returns only the STATUS group for an empty task list", () => {
		// A status filter set on an empty board must still be editable.
		expect(buildFilterGroups([], resolverFor(), candidates).map((g) => g.id)).toEqual(["status"]);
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

	it("appends the computed Home option last when some project is in no space", () => {
		const spacesByProject: Record<string, string[]> = { p1: ["Labs"], p2: [] };
		const groups = buildFilterGroups(
			[makeTask({ id: "a", projectId: "p1" }), makeTask({ id: "b", projectId: "p2" })],
			{ ...baseResolver, spaceNamesFor: (task) => spacesByProject[task.projectId] ?? [] },
			spaceCandidates,
		);
		const spaceGroup = groups.find((g) => g.id === "spaces")!;
		expect(spaceGroup.options.map((o) => o.label)).toEqual(["Labs", "Home"]);
		const home = spaceGroup.options[spaceGroup.options.length - 1];
		// A flag token, so it can never collide with a space literally named Home.
		expect(home.facet).toBe("is");
		expect(home.value).toBe("home");
	});

	it("omits Home when every project belongs to a space", () => {
		const groups = buildFilterGroups(
			[makeTask({ id: "a", projectId: "p1" })],
			{ ...baseResolver, spaceNamesFor: () => ["Labs"] },
			spaceCandidates,
		);
		const spaceGroup = groups.find((g) => g.id === "spaces")!;
		expect(spaceGroup.options.map((o) => o.label)).toEqual(["Labs"]);
	});

	it("reports null space names where the surface cannot resolve them", () => {
		expect(taskQueryContext(makeTask(), baseResolver).spaceNames).toBeNull();
	});

	it("drops the group when the surface supplies no space resolver (single project board)", () => {
		const groups = buildFilterGroups([makeTask()], baseResolver, spaceCandidates);
		expect(groups.map((g) => g.id)).not.toContain("spaces");
	});

	it("puts the task's own spaces into the query context", () => {
		const c = taskQueryContext(makeTask({ projectId: "p1" }), {
			...baseResolver,
			spaceNamesFor: () => ["Client X"],
		});
		expect(c.spaceNames).toEqual(["Client X"]);
	});
});

describe("is:stalled", () => {
	const HOUR = 60 * 60 * 1000;
	const entered = "2026-01-01T00:00:00Z";
	const enteredMs = Date.parse(entered);
	const atLimit = enteredMs + STALLED_AFTER_HOURS * HOUR;

	it("flags an agent-time status once its activity clock is quiet for the threshold", () => {
		const task = makeTask({ status: "in-progress", statusEnteredAt: entered });
		expect(isTaskStalled(task, atLimit - 1)).toBe(false);
		expect(isTaskStalled(task, atLimit)).toBe(true);
		expect(isTaskStalled(makeTask({ status: "review-by-ai", statusEnteredAt: entered }), atLimit)).toBe(true);
	});

	it("never flags a hibernated task: its agent is gone, not hung", () => {
		const task = makeTask({ status: "in-progress", statusEnteredAt: entered, hibernated: true });
		expect(isTaskStalled(task, atLimit)).toBe(false);
	});

	it("never flags a waiting, finished or custom-column task", () => {
		for (const status of ["todo", "user-questions", "review-by-user", "completed"] as const) {
			expect(isTaskStalled(makeTask({ status, statusEnteredAt: entered }), atLimit + HOUR)).toBe(false);
		}
		expect(isTaskStalled(makeTask({ statusEnteredAt: entered, customColumnId: "col" }), atLimit)).toBe(false);
	});

	it("falls back to movedAt/createdAt for tasks without a status stamp", () => {
		expect(isTaskStalled(makeTask({ createdAt: entered }), atLimit)).toBe(true);
	});

	it("is computed into the query context against the given clock", () => {
		const task = makeTask({ statusEnteredAt: entered });
		const resolver = { agents: [], labelsFor: () => [], statusValuesFor: () => [], priorityFor: () => "P3", hasPortFor: () => false, isAttentionFor: () => false };
		expect(matchesTaskQuery(task, "is:stalled", taskQueryContext(task, resolver, atLimit))).toBe(true);
		expect(matchesTaskQuery(task, "is:stalled", taskQueryContext(task, resolver, enteredMs + HOUR))).toBe(false);
	});

	it("help text names the same threshold the code uses", () => {
		expect(en["help.filters.dsl.body"]).toContain(`${STALLED_AFTER_HOURS} hours`);
	});
});

describe("has:pr / pr: context", () => {
	const base: FacetResolver = { agents: [], labelsFor: () => [], statusValuesFor: () => [], priorityFor: () => "P3", hasPortFor: () => false, isAttentionFor: () => false };
	const cache = (number: number, state: string | null) => ({
		number, url: `https://github.com/o/r/pull/${number}`, ciStatus: null, reviewState: null, unresolvedCount: null,
		mergeState: { mergeable: null, status: null, state }, checks: [], prTitle: null, isDraft: null, cachedAt: "2026-01-01T00:00:00Z",
	});

	it("has no PR and no state without one", () => {
		const c = taskQueryContext(makeTask(), base);
		expect(c.hasPr).toBe(false);
		expect(c.prState).toBeNull();
	});

	it("prefers the live PR state over the persisted one", () => {
		const task = makeTask({ prNumber: 5, prStatusCache: cache(5, "OPEN") });
		const c = taskQueryContext(task, { ...base, prNumberFor: () => 5, prStateFor: () => "MERGED" });
		expect(c.hasPr).toBe(true);
		expect(c.prState).toBe("merged");
	});

	it("falls back to the sticky PR's status cache, then its ledger entry", () => {
		expect(taskQueryContext(makeTask({ prNumber: 5, prStatusCache: cache(5, "CLOSED") }), base).prState).toBe("closed");
		const ledgerOnly = makeTask({ prNumber: 6, prStatusCache: cache(5, "OPEN"), pullRequests: [{ number: 6, url: "u", state: "MERGED", firstSeenAt: "" }] });
		expect(taskQueryContext(ledgerOnly, base).prState).toBe("merged");
	});

	it("a finished task's frozen OPEN reads as unknown, so pr:open skips it", () => {
		for (const status of ["completed", "cancelled"] as const) {
			const task = makeTask({ status, prNumber: 5, prStatusCache: cache(5, "OPEN"), pullRequests: [{ number: 5, url: "u", state: "OPEN", firstSeenAt: "" }] });
			expect(taskQueryContext(task, base).prState).toBeNull();
			expect(taskQueryContext(task, { ...base, prNumberFor: () => 5, prStateFor: () => "OPEN" }).prState).toBeNull();
			expect(taskQueryContext(task, base).hasPr).toBe(true);
		}
	});

	it("a finished task keeps its final states and prefers the ledger's over a stale cache", () => {
		expect(taskQueryContext(makeTask({ status: "completed", prNumber: 5, prStatusCache: cache(5, "MERGED") }), base).prState).toBe("merged");
		const ledgerMerged = makeTask({ status: "completed", prNumber: 5, prStatusCache: cache(5, "OPEN"), pullRequests: [{ number: 5, url: "u", state: "MERGED", firstSeenAt: "" }] });
		expect(taskQueryContext(ledgerMerged, base).prState).toBe("merged");
	});

	it("a live task's OPEN is still believed", () => {
		expect(taskQueryContext(makeTask({ status: "review-by-user", prNumber: 5, prStatusCache: cache(5, "OPEN") }), base).prState).toBe("open");
	});

	it("a live PR with no known state never borrows another PR's state", () => {
		const task = makeTask({ prNumber: 5, prStatusCache: cache(5, "MERGED") });
		const c = taskQueryContext(task, { ...base, prNumberFor: () => 9 });
		expect(c.hasPr).toBe(true);
		expect(c.prState).toBeNull();
	});
});
