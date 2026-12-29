import type { Task } from "../../../shared/types";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";
import type { TaskQueryContext } from "../taskSearch";
import { parseTaskQuery, matchesTaskQuery, facetToken, pruneStaleFacetTokens } from "../taskSearch";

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
	it("ANDs whitespace-separated words across title + description (any order)", () => {
		const t = makeTask({ title: "Fix login", description: "session expires early" });
		expect(matchesTaskQuery(t, "login session", ctx())).toBe(true);
		expect(matchesTaskQuery(t, "login absent", ctx())).toBe(false);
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

	it("a PR link from another repo does not match a same-numbered PR", () => {
		const task = blankTask({ prNumber: 1488, prUrl: "https://github.com/h0x91b/dev-3.0/pull/1488" });
		expect(matchesTaskQuery(task, "https://github.com/other/repo/pull/1488", ctx())).toBe(false);
	});
});

describe("parseTaskQuery", () => {
	it("separates recognized facets from free text", () => {
		const parsed = parseTaskQuery('login label:"Bug Fix" agent:Codex');
		expect(parsed.facets.label).toEqual(["bug fix"]);
		expect(parsed.facets.agent).toEqual(["codex"]);
		expect(parsed.freeText).toBe("login");
	});
});

describe("matchesTaskQuery — facets", () => {
	it("is:hibernated matches only a hibernated task, never a hidden one", () => {
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isHibernated: true }))).toBe(true);
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isHibernated: false }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), "is:hibernated", ctx({ isHidden: true }))).toBe(false);
		expect(matchesTaskQuery(makeTask(), "is:hidden", ctx({ isHibernated: true }))).toBe(false);
	});

	it("still finds dev3's own agent by a filter written with its former name", () => {
		const matches = (query: string, agentName: string) => matchesTaskQuery(makeTask(), query, ctx({ agentName }));
		expect(matches('agent:"dev3 Agent"', OWN_AGENT_NAME)).toBe(true);
		expect(matches('agent:"dev3 Agent"', "Codex")).toBe(false);
	});

	it("ANDs across facets", () => {
		const c = ctx({ agentName: "Codex", labelNames: ["Bug"] });
		expect(matchesTaskQuery(makeTask(), "agent:Codex label:Bug", c)).toBe(true);
		expect(matchesTaskQuery(makeTask(), "agent:Codex label:Feature", c)).toBe(false);
	});
});

describe("values containing double quotes / backslashes (DSL escaping)", () => {
	// Labels, agent names and custom-column names are free-form user strings and
	// may legally contain the DSL's own delimiter. facetToken must escape it and
	// the parser must round-trip it — otherwise the matching task disappears.
	const QUOTED = 'He said "ship it"';

	it("facetToken output round-trips through the parser (embedded quotes)", () => {
		const token = facetToken("label", QUOTED);
		expect(parseTaskQuery(token).facets.label).toEqual([QUOTED.toLowerCase()]);
	});
});

describe("is:home flag", () => {
	it("cannot be confused with a real space actually named Home", () => {
		const inHomeNamedSpace = ctx({ spaceNames: ["Home"] });
		expect(matchesTaskQuery(makeTask(), "is:home", inHomeNamedSpace)).toBe(false);
		expect(matchesTaskQuery(makeTask(), "space:Home", inHomeNamedSpace)).toBe(true);
	});
});

describe("pruneStaleFacetTokens", () => {
	it("drops a known facet whose value it rejects, keeps free text and unknown keys", () => {
		expect(pruneStaleFacetTokens("is:retired has:port fix:typo login pr:draft")).toBe("has:port fix:typo login");
	});
});
