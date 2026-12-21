import type { Task } from "../../../shared/types";
import type { TaskQueryContext } from "../taskSearch";
import {
	parseTaskQuery,
	matchesTaskQuery,
	toggleFacetToken,
	isFacetTokenActive,
	countActiveFacetTokens,
	facetToken,
	statusFilterValues,
	pruneStaleFacetTokens,
} from "../taskSearch";

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
		seq: 42,
		projectId: "proj-1",
		title: "Fix authentication bug",
		description: "The login flow breaks when session expires",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

/**
 * A task whose text/seq/id can never match a PR-shaped query, so a PR test
 * asserts the PR path and nothing else.
 */
function blankTask(overrides: Partial<Task> = {}): Task {
	return makeTask({
		title: "Quiet task",
		description: "",
		seq: 7,
		id: "ffffffff-ffff-ffff-ffff-ffffffffffff",
		...overrides,
	});
}

/** Build a facet context; every facet empty unless overridden. */
function ctx(overrides: Partial<TaskQueryContext> = {}): TaskQueryContext {
	return {
		labelNames: [],
		agentName: null,
		statusValues: [],
		priorityValue: "",
		taskType: "standard",
		spaceNames: [],
		hasPort: false,
		isHidden: false,
		isHibernated: false,
		isAttention: false,
		isKeptAlive: false,
		isStalled: false,
		hasPr: false,
		prState: null,
		prNumber: null,
		...overrides,
	};
}

describe("matchesTaskQuery — free text (substring/identifier)", () => {
	it("returns true for empty query", () => {
		expect(matchesTaskQuery(makeTask(), "", ctx())).toBe(true);
	});

	it("returns true for whitespace-only query", () => {
		expect(matchesTaskQuery(makeTask(), "   ", ctx())).toBe(true);
	});

	it("matches by title substring (case-insensitive)", () => {
		expect(matchesTaskQuery(makeTask({ title: "Fix auth bug" }), "auth", ctx())).toBe(true);
	});

	it("does NOT match a non-contiguous subsequence (fuzzy is off for the filter)", () => {
		// "fxbug" is a subsequence of "Fix authentication bug" but not a substring.
		expect(matchesTaskQuery(makeTask({ title: "Fix authentication bug" }), "fxbug", ctx())).toBe(false);
	});

	it("ANDs whitespace-separated words across title + description (any order)", () => {
		const t = makeTask({ title: "Fix login", description: "session expires early" });
		expect(matchesTaskQuery(t, "login session", ctx())).toBe(true);
		expect(matchesTaskQuery(t, "login absent", ctx())).toBe(false);
	});

	it("does not match unrelated title/description", () => {
		expect(
			matchesTaskQuery(makeTask({ title: "Refactor database", description: "" }), "xyzq", ctx()),
		).toBe(false);
	});

	it("matches by description substring", () => {
		expect(
			matchesTaskQuery(
				makeTask({ description: "The login flow breaks when session expires" }),
				"session",
				ctx(),
			),
		).toBe(true);
	});

	it("regression: a numeric query does not match scattered digits in a long description", () => {
		// Bug: fuzzy subsequence matching found "1","1","7","2" scattered across a
		// long description, so "1172" matched nearly every task. Substring filtering
		// must reject this and only match a literal occurrence (or the seq prefix).
		const scattered = makeTask({
			seq: 42,
			title: "Unrelated task",
			description: "Started at 10:15, revised 7 times, closes issue #2 by day 1.",
		});
		expect(matchesTaskQuery(scattered, "1172", ctx())).toBe(false);

		const literal = makeTask({ seq: 42, title: "Port work", description: "Depends on task #1172 landing first." });
		expect(matchesTaskQuery(literal, "1172", ctx())).toBe(true);
	});

	it("matches by seq prefix and with # prefix", () => {
		expect(matchesTaskQuery(makeTask({ seq: 190 }), "19", ctx())).toBe(true);
		expect(matchesTaskQuery(makeTask({ seq: 190 }), "#190", ctx())).toBe(true);
	});

	it("matches by UUID prefix (case-insensitive)", () => {
		expect(
			matchesTaskQuery(makeTask({ id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890" }), "A1B2C3D4", ctx()),
		).toBe(true);
	});

	it("matches PR number from context (with and without pr prefix)", () => {
		expect(matchesTaskQuery(makeTask(), "456", ctx({ prNumber: 456 }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "pr789", ctx({ prNumber: 789 }))).toBe(true);
	});

	it("does not match PR number when neither context nor task carries one", () => {
		expect(
			matchesTaskQuery(
				makeTask({ title: "No match", description: "No match", seq: 1, id: "00000000-0000-0000-0000-000000000000" }),
				"pr123",
				ctx({ prNumber: null }),
			),
		).toBe(false);
	});

	it("falls back to the task's sticky prNumber when the surface has no live PR data", () => {
		// The Active Tasks sidebar tracks no live PR map — the persisted field is
		// the only PR identity it has.
		const task = blankTask({ prNumber: 1488 });
		expect(matchesTaskQuery(task, "1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "#1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "pr1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "pr #1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "pull/1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "999", ctx())).toBe(false);
	});

	it("live context prNumber wins over the stale sticky field", () => {
		const task = blankTask({ prNumber: 100 });
		expect(matchesTaskQuery(task, "200", ctx({ prNumber: 200 }))).toBe(true);
	});

	it("matches a pasted GitHub PR link", () => {
		const task = blankTask({ prNumber: 1488, prUrl: "https://github.com/h0x91b/dev-3.0/pull/1488" });
		expect(matchesTaskQuery(task, "https://github.com/h0x91b/dev-3.0/pull/1488", ctx())).toBe(true);
		// Deep links into the PR (files tab, a comment anchor) carry the same identity.
		expect(matchesTaskQuery(task, "https://github.com/h0x91b/dev-3.0/pull/1488/files", ctx())).toBe(true);
	});

	it("a PR link from another repo does not match a same-numbered PR", () => {
		const task = blankTask({ prNumber: 1488, prUrl: "https://github.com/h0x91b/dev-3.0/pull/1488" });
		expect(matchesTaskQuery(task, "https://github.com/other/repo/pull/1488", ctx())).toBe(false);
	});

	it("a PR link falls back to its number when the task's PR URL is unknown", () => {
		const task = blankTask({ prNumber: 1488 });
		expect(matchesTaskQuery(task, "https://github.com/h0x91b/dev-3.0/pull/1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "https://github.com/h0x91b/dev-3.0/pull/1489", ctx())).toBe(false);
	});

	it("still finds a task by a finished PR its follow-up replaced", () => {
		const task = blankTask({
			prNumber: 1500,
			prUrl: "https://github.com/h0x91b/dev-3.0/pull/1500",
			pullRequests: [
				{ number: 1488, url: "https://github.com/h0x91b/dev-3.0/pull/1488", state: "MERGED", firstSeenAt: "2026-09-28T00:00:00Z" },
				{ number: 1500, url: "https://github.com/h0x91b/dev-3.0/pull/1500", state: "OPEN", firstSeenAt: "2026-09-29T00:00:00Z" },
			],
		});
		expect(matchesTaskQuery(task, "#1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "https://github.com/h0x91b/dev-3.0/pull/1488", ctx())).toBe(true);
		expect(matchesTaskQuery(task, "https://github.com/other/repo/pull/1488", ctx())).toBe(false);
		expect(matchesTaskQuery(task, "#1500", ctx())).toBe(true);
	});
});

describe("parseTaskQuery", () => {
	it("parses a bare facet value", () => {
		expect(parseTaskQuery("label:Feature").facets.label).toEqual(["feature"]);
	});

	it("parses a quoted multi-word value", () => {
		expect(parseTaskQuery('label:"Bug Fix"').facets.label).toEqual(["bug fix"]);
	});

	it("separates recognized facets from free text", () => {
		const parsed = parseTaskQuery('login label:"Bug Fix" agent:Codex');
		expect(parsed.facets.label).toEqual(["bug fix"]);
		expect(parsed.facets.agent).toEqual(["codex"]);
		expect(parsed.freeText).toBe("login");
	});

	it("treats an unrecognized key:value as free text", () => {
		const parsed = parseTaskQuery("foo:bar login");
		expect(parsed.facets.label).toEqual([]);
		expect(parsed.freeText).toBe("foo:bar login");
	});

	it("recognizes only enumerated flag values; unknown flag value falls to free text", () => {
		expect(parseTaskQuery("is:attention").facets.is).toEqual(["attention"]);
		expect(parseTaskQuery("has:port").facets.has).toEqual(["port"]);
		const bogus = parseTaskQuery("is:banana");
		expect(bogus.facets.is).toEqual([]);
		expect(bogus.freeText).toBe("is:banana");
	});

	it("collects multiple values of the same facet", () => {
		expect(parseTaskQuery("label:Bug label:Feature").facets.label).toEqual(["bug", "feature"]);
	});

	it("is case-insensitive on the facet key", () => {
		expect(parseTaskQuery("STATUS:review").facets.status).toEqual(["review"]);
	});
});

describe("matchesTaskQuery — facets", () => {
	it("matches a label by case-insensitive substring", () => {
		expect(matchesTaskQuery(makeTask(), "label:bug", ctx({ labelNames: ["Bug Fix"] }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), 'label:"bug fix"', ctx({ labelNames: ["Bug Fix"] }))).toBe(true);
	});

	it("matches an agent by substring", () => {
		expect(matchesTaskQuery(makeTask(), "agent:cod", ctx({ agentName: "Codex" }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "agent:codex", ctx({ agentName: "Claude" }))).toBe(false);
	});

	it("matches status by id, localized label, or custom-column name (substring)", () => {
		const statusCtx = ctx({ statusValues: ["review-by-user", "Your Review"] });
		expect(matchesTaskQuery(makeTask(), "status:review", statusCtx)).toBe(true);
		expect(matchesTaskQuery(makeTask(), 'status:"your review"', statusCtx)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "status:done", statusCtx)).toBe(false);
		const parkedCtx = ctx({ statusValues: ["On Hold", "review-by-user", "Your Review"] });
		expect(matchesTaskQuery(makeTask(), 'status:"on hold"', parkedCtx)).toBe(true);
	});

	it("is:hibernated matches only a hibernated task, never a hidden one", () => {
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isHibernated: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isHibernated: false }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isHidden: true }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), "is:hidden", ctx({ isHibernated: true }))).toBe(false);
	});

	it("is:keepalive matches only a kept-alive task", () => {
		expect(matchesTaskQuery(makeTask(), "is:keepalive", ctx({ isKeptAlive: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:keepalive", ctx({ isKeptAlive: false }))).toBe(false);
		// Its own axis: never implied by another flag.
		expect(matchesTaskQuery(makeTask(), "is:keepalive", ctx({ isHibernated: true }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isKeptAlive: true }))).toBe(false);
	});

	it("is:hidden matches only a task hidden from the sidebar", () => {
		expect(matchesTaskQuery(makeTask(), "is:hidden", ctx({ isHidden: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:hidden", ctx({ isHidden: false }))).toBe(false);
		// The flag is its own axis: hidden does not imply attention or vice versa.
		expect(matchesTaskQuery(makeTask(), "is:hidden", ctx({ isAttention: true }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), "is:attention", ctx({ isHidden: true }))).toBe(false);
	});

	it("is:attention matches only when the context flag is set", () => {
		expect(matchesTaskQuery(makeTask(), "is:attention", ctx({ isAttention: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:attention", ctx({ isAttention: false }))).toBe(false);
	});

	it("has:port matches only when the context flag is set", () => {
		expect(matchesTaskQuery(makeTask(), "has:port", ctx({ hasPort: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "has:port", ctx({ hasPort: false }))).toBe(false);
	});

	it("has:pr matches only a task with a current PR", () => {
		expect(parseTaskQuery("has:pr").facets.has).toEqual(["pr"]);
		expect(matchesTaskQuery(makeTask(), "has:pr", ctx({ hasPr: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "has:pr", ctx({ hasPr: false, hasPort: true }))).toBe(false);
	});

	it("is:stalled matches only a stalled task", () => {
		expect(parseTaskQuery("is:stalled").facets.is).toEqual(["stalled"]);
		expect(matchesTaskQuery(makeTask(), "is:stalled", ctx({ isStalled: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:stalled", ctx({ isStalled: false, isHibernated: true }))).toBe(false);
	});

	it.each(["open", "merged", "closed"])("pr:%s matches exactly that PR state", (state) => {
		expect(parseTaskQuery(`pr:${state.toUpperCase()}`).facets.pr).toEqual([state]);
		expect(matchesTaskQuery(makeTask(), `pr:${state}`, ctx({ hasPr: true, prState: state }))).toBe(true);
		const other = state === "open" ? "merged" : "open";
		expect(matchesTaskQuery(makeTask(), `pr:${state}`, ctx({ hasPr: true, prState: other }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), `pr:${state}`, ctx({ hasPr: true, prState: null }))).toBe(false);
	});

	it("ORs pr: states and leaves an unknown state as free text", () => {
		expect(matchesTaskQuery(makeTask(), "pr:open pr:merged", ctx({ prState: "merged" }))).toBe(true);
		const parsed = parseTaskQuery("pr:draft");
		expect(parsed.facets.pr).toEqual([]);
		expect(parsed.freeText).toBe("pr:draft");
	});

	it("priority matches the task's effective level (case-insensitive)", () => {
		expect(matchesTaskQuery(makeTask(), "priority:P0", ctx({ priorityValue: "p0" }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "priority:p0", ctx({ priorityValue: "p0" }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "priority:P0", ctx({ priorityValue: "p2" }))).toBe(false);
	});

	it("ORs within the priority facet (multi-select)", () => {
		expect(matchesTaskQuery(makeTask(), "priority:P0 priority:P1", ctx({ priorityValue: "p1" }))).toBe(true);
	});

	it("ANDs across facets", () => {
		const c = ctx({ agentName: "Codex", labelNames: ["Bug"] });
		expect(matchesTaskQuery(makeTask(), "agent:Codex label:Bug", c)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "agent:Codex label:Feature", c)).toBe(false);
	});

	it("ORs within a facet", () => {
		const c = ctx({ labelNames: ["Feature"] });
		expect(matchesTaskQuery(makeTask(), "label:Bug label:Feature", c)).toBe(true);
	});

	it("combines free text with facets (AND)", () => {
		const c = ctx({ labelNames: ["Bug"] });
		expect(matchesTaskQuery(makeTask({ title: "Fix login" }), "login label:Bug", c)).toBe(true);
		expect(matchesTaskQuery(makeTask({ title: "Fix logout", description: "" }), "signup label:Bug", c)).toBe(false);
	});

	it("a recognized facet value that matches nothing yields no result", () => {
		expect(matchesTaskQuery(makeTask(), "label:nonexistent", ctx({ labelNames: ["Bug"] }))).toBe(false);
	});
});

describe("isFacetTokenActive — exact (checked-state) vs substring (filter)", () => {
	it("is true on exact token presence", () => {
		expect(isFacetTokenActive("agent:Codex", "agent", "Codex")).toBe(true);
	});

	it("is case-insensitive on the value", () => {
		expect(isFacetTokenActive("agent:codex", "agent", "Codex")).toBe(true);
	});

	it("matches quoted and bare forms of the same value", () => {
		expect(isFacetTokenActive('label:"Bug"', "label", "Bug")).toBe(true);
		expect(isFacetTokenActive("label:Bug", "label", "Bug")).toBe(true);
	});

	it("is NOT a substring match (checked ≠ filter)", () => {
		// `label:bug` filters "Bug Fix" but the "Bug Fix" checkbox is not checked.
		expect(isFacetTokenActive("label:bug", "label", "Bug Fix")).toBe(false);
	});

	it("does not match a value that is a prefix of a longer token", () => {
		expect(isFacetTokenActive("agent:Codex", "agent", "Cod")).toBe(false);
	});
});

describe("toggleFacetToken", () => {
	it("appends a bare token to an empty query", () => {
		expect(toggleFacetToken("", "agent", "Codex")).toBe("agent:Codex");
	});

	it("auto-quotes a value containing a space", () => {
		expect(toggleFacetToken("", "label", "Bug Fix")).toBe('label:"Bug Fix"');
	});

	it("appends to an existing query preserving prior text", () => {
		expect(toggleFacetToken("login", "label", "Bug")).toBe("login label:Bug");
	});

	it("removes the token when already present (bare)", () => {
		expect(toggleFacetToken("login agent:Codex", "agent", "Codex")).toBe("login");
	});

	it("removes the token when already present (quoted)", () => {
		expect(toggleFacetToken('login label:"Bug Fix"', "label", "Bug Fix")).toBe("login");
	});

	it("round-trips: add then remove returns to the original", () => {
		const added = toggleFacetToken("login", "status", "review");
		expect(added).toBe("login status:review");
		expect(toggleFacetToken(added, "status", "review")).toBe("login");
	});
});

describe("values containing double quotes / backslashes (DSL escaping)", () => {
	// Labels, agent names and custom-column names are free-form user strings and
	// may legally contain the DSL's own delimiter. facetToken must escape it and
	// the parser must round-trip it — otherwise the matching task disappears.
	const QUOTED = 'He said "ship it"';
	const BACKSLASH = "path\\to\\thing";

	it("facetToken output round-trips through the parser (embedded quotes)", () => {
		const token = facetToken("label", QUOTED);
		expect(parseTaskQuery(token).facets.label).toEqual([QUOTED.toLowerCase()]);
	});

	it("facetToken output round-trips through the parser (backslashes)", () => {
		const token = facetToken("label", BACKSLASH);
		expect(parseTaskQuery(token).facets.label).toEqual([BACKSLASH.toLowerCase()]);
	});

	it("a task whose label contains a quote still matches its own token", () => {
		const token = facetToken("label", QUOTED);
		expect(matchesTaskQuery(makeTask(), token, ctx({ labelNames: [QUOTED] }))).toBe(true);
	});

	it("isFacetTokenActive recognizes the serialized quoted token", () => {
		const token = facetToken("label", QUOTED);
		expect(isFacetTokenActive(token, "label", QUOTED)).toBe(true);
	});

	it("toggleFacetToken round-trips a quote-bearing value (add then remove)", () => {
		const added = toggleFacetToken("login", "label", QUOTED);
		expect(matchesTaskQuery(makeTask({ title: "login" }), added, ctx({ labelNames: [QUOTED] }))).toBe(true);
		expect(toggleFacetToken(added, "label", QUOTED)).toBe("login");
	});

	it("counts a quote-bearing facet token exactly once", () => {
		expect(countActiveFacetTokens(facetToken("label", QUOTED))).toBe(1);
	});
});

describe("countActiveFacetTokens", () => {
	it("counts every recognized facet token", () => {
		expect(countActiveFacetTokens('label:"Bug Fix" agent:Codex is:attention login')).toBe(3);
	});

	it("counts duplicate-facet tokens separately", () => {
		expect(countActiveFacetTokens("label:Bug label:Feature")).toBe(2);
	});

	it("ignores free text and unrecognized tokens", () => {
		expect(countActiveFacetTokens("login foo:bar")).toBe(0);
	});
});

describe("space: facet", () => {
	it("matches a space name case-insensitively by substring", () => {
		const task = makeTask();
		const context = ctx({ spaceNames: ["Client X", "Labs"] });
		expect(matchesTaskQuery(task, 'space:"client x"', context)).toBe(true);
		expect(matchesTaskQuery(task, "space:labs", context)).toBe(true);
		expect(matchesTaskQuery(task, "space:lab", context)).toBe(true);
		expect(matchesTaskQuery(task, "space:infra", context)).toBe(false);
	});

	it("never matches a task whose project is in no space", () => {
		expect(matchesTaskQuery(makeTask(), "space:anything", ctx({ spaceNames: [] }))).toBe(false);
	});

	it("matches nothing on a surface that cannot resolve spaces", () => {
		expect(matchesTaskQuery(makeTask(), "space:labs", ctx({ spaceNames: null }))).toBe(false);
	});

	it("ANDs with other facets", () => {
		const context = ctx({ spaceNames: ["Client X"], priorityValue: "p1" });
		expect(matchesTaskQuery(makeTask(), 'space:"Client X" priority:p1', context)).toBe(true);
		expect(matchesTaskQuery(makeTask(), 'space:"Client X" priority:p3', context)).toBe(false);
	});
});

describe("is:home flag", () => {
	it("matches only tasks whose project belongs to no space", () => {
		expect(matchesTaskQuery(makeTask(), "is:home", ctx({ spaceNames: [] }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:home", ctx({ spaceNames: ["Labs"] }))).toBe(false);
	});

	it("never matches where spaces are unresolvable, so a project board stays unaffected", () => {
		expect(matchesTaskQuery(makeTask(), "is:home", ctx({ spaceNames: null }))).toBe(false);
	});

	it("cannot be confused with a real space actually named Home", () => {
		const inHomeNamedSpace = ctx({ spaceNames: ["Home"] });
		expect(matchesTaskQuery(makeTask(), "is:home", inHomeNamedSpace)).toBe(false);
		expect(matchesTaskQuery(makeTask(), "space:Home", inHomeNamedSpace)).toBe(true);
	});

	it("ANDs with the space facet to mean an impossible set", () => {
		expect(matchesTaskQuery(makeTask(), "is:home space:Labs", ctx({ spaceNames: [] }))).toBe(false);
	});
});

describe("matchesTaskQuery — type facet", () => {
	it("matches the task's type, substring, case-insensitive", () => {
		const coordinator = ctx({ taskType: "coordinator" });
		expect(matchesTaskQuery(makeTask(), "type:coordinator", coordinator)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "type:Coord", coordinator)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "type:pr-review", coordinator)).toBe(false);
		expect(matchesTaskQuery(makeTask(), "type:review", ctx({ taskType: "pr-review" }))).toBe(true);
	});

	it("ORs repeated type tokens and ANDs with other facets", () => {
		const review = ctx({ taskType: "pr-review", priorityValue: "p1" });
		expect(matchesTaskQuery(makeTask(), "type:standard type:pr-review", review)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "type:pr-review priority:P0", review)).toBe(false);
	});

	it("counts as a facet token, not free text", () => {
		expect(parseTaskQuery("type:coordinator login").facets.type).toEqual(["coordinator"]);
		expect(countActiveFacetTokens("type:coordinator login")).toBe(1);
	});
});

describe("matchesTaskQuery — epic:", () => {
	const payments = ctx({ epic: { id: "epic1234-0000-1111", name: "Оплата v2" }, labelNames: ["Bug"], priorityValue: "p0" });

	it("matches the whole epic name in any case, quoted or bare", () => {
		expect(matchesTaskQuery(makeTask(), 'epic:"оплата V2"', payments)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "epic:Оплата", payments)).toBe(false);
		expect(matchesTaskQuery(makeTask(), 'epic:"Оплата v2"', ctx())).toBe(false);
	});

	it("matches an id prefix of four or more characters", () => {
		expect(matchesTaskQuery(makeTask(), "epic:epic12", payments)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "epic:epi", payments)).toBe(false);
	});

	it("matches nothing for a value that names no epic", () => {
		expect(matchesTaskQuery(makeTask(), "epic:Paymnts", payments)).toBe(false);
	});

	it("ANDs with the other facets", () => {
		expect(matchesTaskQuery(makeTask(), 'epic:"Оплата v2" label:bug priority:P0', payments)).toBe(true);
		expect(matchesTaskQuery(makeTask(), 'epic:"Оплата v2" label:docs', payments)).toBe(false);
	});

	it("serialises a multi-word epic name as one quoted token", () => {
		expect(facetToken("epic", "Payments v2")).toBe('epic:"Payments v2"');
		expect(parseTaskQuery('epic:"Payments v2" fix').facets.epic).toEqual(["payments v2"]);
	});
});

describe("statusFilterValues", () => {
	it("returns raw status values with case preserved", () => {
		expect(statusFilterValues("fix STATUS:Todo status:In-Progress P1")).toEqual(["Todo", "In-Progress"]);
	});

	it("unescapes a quoted value with a space and round-trips through facetToken", () => {
		const token = facetToken("status", 'On "hold" now');
		expect(statusFilterValues(`bug ${token}`)).toEqual(['On "hold" now']);
	});

	it("returns an empty list when the query has no status tokens", () => {
		expect(statusFilterValues("priority:P1 label:bug free text")).toEqual([]);
	});
});

describe("pruneStaleFacetTokens", () => {
	it("drops a known facet whose value it rejects, keeps free text and unknown keys", () => {
		expect(pruneStaleFacetTokens("is:retired has:port fix:typo login pr:draft")).toBe("has:port fix:typo login");
	});

	it("drops label and space tokens that name nothing known, by substring like the matcher", () => {
		const known = { labels: ["Bug Fix", "Docs"], spaces: ["Work"] };
		expect(pruneStaleFacetTokens('label:"bug" label:"Gone Label" space:work space:Old priority:P0', known))
			.toBe('label:"bug" space:work priority:P0');
	});

	it("checks only the lists it is given", () => {
		expect(pruneStaleFacetTokens("label:Anything space:Anywhere", { spaces: [] })).toBe("label:Anything");
	});

	it("keeps quoted values with escapes intact", () => {
		expect(pruneStaleFacetTokens('label:"He said \\"hi\\""', { labels: ['He said "hi"'] })).toBe('label:"He said \\"hi\\""');
	});
});
