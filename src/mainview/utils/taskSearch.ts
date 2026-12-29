import type { Task } from "../../shared/types";
import { getTaskTitle } from "../../shared/types";
import { withFormerAgentNames } from "../../shared/own-agent-name";
import { earlierPullRequests } from "../../shared/task-pull-requests";
import { normalizeChildrenValue } from "./taskLineage";

/**
 * Token-DSL task search & filter engine.
 *
 * The search string is the SINGLE source of truth for both free-text search
 * and structured filtering. A query mixes recognized facet tokens
 * (`label:"Bug Fix" agent:Codex status:review type:coordinator is:attention has:port pr:open`) with
 * ordinary free text (`login`). The same parser drives the Kanban filter bar
 * and the Active Tasks sidebar so both surfaces behave identically.
 *
 * Combination semantics: AND across facets, OR within a facet, free text
 * ANDed with the facets. Facet VALUE matching is case-insensitive substring
 * against resolved per-task data (label/agent/status names). Checked/active
 * state (`isFacetTokenActive`) is a DIFFERENT comparison — an exact
 * (case-insensitive) presence check of that value's token in the string.
 *
 * The facet set is a data-driven registry so a new facet (e.g. `priority:`,
 * once the field exists) is one entry — see FACET_DEFS.
 */

/** Ordered set of recognized facet keys. Extend here to add a facet. */
export const FACET_KEYS = ["priority", "label", "agent", "status", "type", "space", "epic", "children", "is", "has", "pr"] as const;
export type FacetKey = (typeof FACET_KEYS)[number];

/**
 * Resolved per-task facet data. Built by each surface from data it already
 * holds (see `taskFacets.ts`), keeping the matcher pure and unit-testable.
 */
export interface TaskQueryContext {
	/** Names of every label assigned to the task. */
	labelNames: string[];
	/** The task's resolved agent display name, or null when unassigned. */
	agentName: string | null;
	/**
	 * Every value a `status:` token may substring-match: the internal status id
	 * and localized status label — or only the custom-column name when the task
	 * is parked in one (see `taskStatusValues`).
	 */
	statusValues: string[];
	/** The task's type id: `standard` for an untyped task, else its `TaskType`. */
	taskType: string;
	/** True when the task currently has at least one allocated port. */
	hasPort: boolean;
	/** True when the task needs the user's attention (see `is:attention`). */
	isAttention: boolean;
	/** True when the task is hidden from the Active Tasks sidebar (`is:hidden`). */
	isHidden: boolean;
	/** True while the task is hibernated or has no agent (`is:hibernated`). */
	isHibernated: boolean;
	/** True when the task is kept alive / auto-revived (`is:keepalive`). */
	isKeptAlive: boolean;
	/** True when an active task's activity clock went quiet (`is:stalled`, see `isTaskStalled`). */
	isStalled: boolean;
	/** True when the task has a current PR, live or sticky (`has:pr`). */
	hasPr: boolean;
	/** Lowercased GitHub state of that PR (`open`/`merged`/`closed`), null when unknown (`pr:`). */
	prState: string | null;
	/** The task's effective priority level (e.g. "p2"), lowercased. */
	priorityValue: string;
	/** Names of every space the task's project belongs to; [] when it is in none.
	 *  null on surfaces that cannot resolve spaces (a single project's board), so
	 *  `space:` and `is:home` correctly match nothing there. */
	spaceNames: string[] | null;
	/** Live PR number for the task's branch, when the surface tracks one. The
	 *  matcher falls back to the task's own sticky `prNumber`, so a surface with
	 *  no live PR data still finds tasks by PR number. */
	prNumber?: number | null;
	/** Every `children:` value that selects this task — its own variant group and
	 *  its parent's (see `childrenTokenRefs`). Absent where lineage is not loaded. */
	childrenRefs?: readonly string[];
	/** The task's epic; null for none or where the registry is not loaded. */
	epic?: { id: string; name: string } | null;
}

interface FacetDef {
	key: FacetKey;
	kind: "free" | "flag";
	/** For flag facets: the fixed set of accepted values (e.g. `["attention"]`). */
	flagValues?: readonly string[];
	/** Substring/predicate test of a lowercased value against the task context. */
	match: (ctx: TaskQueryContext, value: string) => boolean;
}

const FACET_DEFS: Record<FacetKey, FacetDef> = {
	priority: {
		key: "priority",
		kind: "free",
		match: (ctx, v) => ctx.priorityValue.includes(v),
	},
	label: {
		key: "label",
		kind: "free",
		match: (ctx, v) => ctx.labelNames.some((n) => n.toLowerCase().includes(v)),
	},
	agent: {
		key: "agent",
		kind: "free",
		match: (ctx, v) => ctx.agentName != null && withFormerAgentNames(ctx.agentName).toLowerCase().includes(v),
	},
	status: {
		key: "status",
		kind: "free",
		match: (ctx, v) => ctx.statusValues.some((s) => s.toLowerCase().includes(v)),
	},
	type: {
		key: "type",
		kind: "free",
		match: (ctx, v) => ctx.taskType.includes(v),
	},
	space: {
		key: "space",
		kind: "free",
		match: (ctx, v) => (ctx.spaceNames ?? []).some((n) => n.toLowerCase().includes(v)),
	},
	epic: {
		key: "epic",
		kind: "free",
		// The whole name (any case), or an id prefix of ≥ 4 — never a substring,
		// so `epic:pay` does not quietly widen to every epic with "pay" in it.
		match: (ctx, v) => !!ctx.epic && (ctx.epic.name.toLowerCase() === v || (v.length >= 4 && ctx.epic.id.toLowerCase().startsWith(v))),
	},
	children: {
		key: "children",
		kind: "free",
		// Exact, not substring: `children:18` must never select #1801's batch.
		match: (ctx, v) => (ctx.childrenRefs ?? []).includes(normalizeChildrenValue(v)),
	},
	is: {
		key: "is",
		kind: "flag",
		flagValues: ["attention", "home", "hidden", "hibernated", "keepalive", "stalled"],
		match: (ctx, v) => {
			if (v === "attention") return ctx.isAttention;
			// `home` is the computed no-space group, not a space called "Home" —
			// a flag value, so it can never collide with a real space name.
			if (v === "home") return ctx.spaceNames !== null && ctx.spaceNames.length === 0;
			if (v === "hidden") return ctx.isHidden;
			if (v === "hibernated") return ctx.isHibernated;
			if (v === "keepalive") return ctx.isKeptAlive;
			if (v === "stalled") return ctx.isStalled;
			return false;
		},
	},
	has: {
		key: "has",
		kind: "flag",
		flagValues: ["port", "pr"],
		match: (ctx, v) => {
			if (v === "port") return ctx.hasPort;
			if (v === "pr") return ctx.hasPr;
			return false;
		},
	},
	pr: {
		key: "pr",
		kind: "flag",
		flagValues: ["open", "merged", "closed"],
		match: (ctx, v) => ctx.prState === v,
	},
};

export interface ParsedQuery {
	/** Lowercased facet values, keyed by facet, in encounter order. */
	facets: Record<FacetKey, string[]>;
	/** Everything that was not a recognized facet token, space-joined. */
	freeText: string;
}

/**
 * Tokenizer: matches a quoted facet token, a bare facet token, or a bare word.
 * Ordered alternation so `key:"…"`/`key:…` win over the catch-all bare word.
 * The quoted body accepts backslash escapes (`\"`, `\\`) so a value may contain
 * the delimiter itself — `label:"He said \"hi\""`.
 */
const TOKEN_RE = /(\w+):"((?:\\.|[^"\\])*)"(\/\S*)?|(\w+):(\S+)|(\S+)/g;

/** Escape a value for embedding between double quotes in the DSL. */
function escapeDslValue(value: string): string {
	return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** Reverse `escapeDslValue`: turn `\x` back into `x` (so `\"`→`"`, `\\`→`\`). */
function unescapeDslValue(inner: string): string {
	return inner.replace(/\\(.)/g, "$1");
}

function emptyFacets(): Record<FacetKey, string[]> {
	return { priority: [], label: [], agent: [], status: [], type: [], space: [], epic: [], children: [], is: [], has: [], pr: [] };
}

/**
 * Classify a `key:value` pair. Returns the facet + normalized value when the
 * token is recognized, or null when it should fall through to free text
 * (unknown key, or an unknown value for a flag facet).
 */
function classifyToken(rawKey: string, rawValue: string): { facet: FacetKey; value: string } | null {
	const key = rawKey.toLowerCase();
	if (!(FACET_KEYS as readonly string[]).includes(key)) return null;
	const def = FACET_DEFS[key as FacetKey];
	const value = rawValue.trim().toLowerCase();
	if (value === "") return null;
	if (def.kind === "flag") {
		return def.flagValues?.includes(value) ? { facet: def.key, value } : null;
	}
	return { facet: def.key, value };
}

// Single-entry parse cache: the filter loop parses the same query once per
// task, so memoizing the last (query → ParsedQuery) avoids re-tokenizing N
// times per render for a list of N tasks.
let cacheKey: string | null = null;
let cacheValue: ParsedQuery | null = null;

export function parseTaskQuery(query: string): ParsedQuery {
	if (cacheKey === query && cacheValue) return cacheValue;

	const facets = emptyFacets();
	const freeTextParts: string[] = [];
	TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = TOKEN_RE.exec(query)) !== null) {
		if (m[1] !== undefined) {
			// key:"quoted value" — m[2] is the escaped body, m[3] an optional
			// `/suffix` glued to the quote (`children:"QA Fixture"/5`).
			const classified = classifyToken(m[1], unescapeDslValue(m[2]) + (m[3] ?? ""));
			if (classified) facets[classified.facet].push(classified.value);
			else freeTextParts.push(m[0]);
		} else if (m[4] !== undefined) {
			// key:bareword
			const classified = classifyToken(m[4], m[5]);
			if (classified) facets[classified.facet].push(classified.value);
			else freeTextParts.push(m[0]);
		} else {
			// bare word
			freeTextParts.push(m[6]);
		}
	}

	const parsed: ParsedQuery = { facets, freeText: freeTextParts.join(" ") };
	cacheKey = query;
	cacheValue = parsed;
	return parsed;
}

/**
 * `owner/repo/pull/N` extracted from a GitHub pull-request URL, lowercased —
 * the comparable identity of a pasted PR link. Returns null for anything that
 * is not such a URL.
 */
function prUrlIdentity(text: string): string | null {
	const m = /github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i.exec(text);
	return m ? `${m[1]}/${m[2]}/pull/${m[3]}`.toLowerCase() : null;
}

/**
 * Free-text matcher (title/description substring + seq/UUID/PR identifier), the
 * internal free-text step of `matchesTaskQuery`. All comparisons are
 * case-insensitive.
 *
 * Text matching is a plain substring AND across whitespace-separated words over
 * `title + description`: every word must literally occur somewhere in the task.
 * Fuzzy subsequence matching is deliberately NOT used here — as a filter over
 * long descriptions it matched almost any short/numeric query (a query like
 * "1172" found its scattered digits in nearly every task). Fuzzy ranking still
 * lives where it belongs, in the quick-switch palette (`fuzzyMatch.ts`).
 *
 * PR queries accept a number (`1488`, `#1488`, `pr1488`, `pr #1488`) or a full
 * GitHub PR link. A link is matched on `owner/repo/pull/N` when the task's own
 * PR URL is known, so PR 42 of one repo never matches PR 42 of another.
 */
function matchesFreeText(task: Task, freeText: string, prNumber?: number | null): boolean {
	const q = freeText.trim().toLowerCase();
	if (q === "") return true;

	const qNormalized = q.startsWith("#") ? q.slice(1) : q;

	const haystack = `${getTaskTitle(task)}\n${task.description ?? ""}`.toLowerCase();
	const words = q.split(/\s+/).filter(Boolean);
	if (words.length > 0 && words.every((w) => haystack.includes(w))) return true;

	const seqStr = String(task.seq);
	if (seqStr.startsWith(qNormalized)) return true;

	if (task.id.toLowerCase().startsWith(q)) return true;

	// Live PR data when the surface has it, else the task's sticky PR fields; the
	// finished PRs a follow-up replaced stay findable too.
	const currentPrNumber = prNumber ?? task.prNumber ?? null;
	const prs: Array<{ number: number; url: string | null }> = [
		...(currentPrNumber != null ? [{ number: currentPrNumber, url: task.prUrl ?? null }] : []),
		...earlierPullRequests(task),
	];

	const queryPrUrl = prUrlIdentity(q);
	if (queryPrUrl) {
		return prs.some((pr) => {
			const taskPrUrl = pr.url ? prUrlIdentity(pr.url) : null;
			if (taskPrUrl) return taskPrUrl === queryPrUrl;
			// Repo unknown for this PR: fall back to the number the link carries.
			return String(pr.number) === queryPrUrl.split("/").pop();
		});
	}

	const bare = qNormalized.replace(/^(?:pull|pr)[\s#/-]*/, "");
	return prs.some((pr) => {
		const prStr = String(pr.number);
		return prStr.startsWith(qNormalized) || (bare !== "" && prStr.startsWith(bare));
	});
}

/**
 * Does a task match a token-DSL query? Applies facet AND (with within-facet
 * OR), then delegates the remaining free text to the fuzzy/identifier matcher.
 * A recognized facet whose value matches nothing correctly yields no results.
 */
export function matchesTaskQuery(task: Task, query: string, context: TaskQueryContext): boolean {
	const parsed = parseTaskQuery(query);

	for (const facet of FACET_KEYS) {
		const values = parsed.facets[facet];
		if (values.length === 0) continue;
		const def = FACET_DEFS[facet];
		if (!values.some((v) => def.match(context, v))) return false;
	}

	return matchesFreeText(task, parsed.freeText, context.prNumber);
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Canonical token string for a facet value: bare, or double-quoted when the
 * value contains whitespace or a DSL metacharacter (`"`/`\`). Embedded quotes
 * and backslashes are escaped so the token always round-trips through the
 * parser (the funnel quotes/escapes for the user automatically).
 */
export function facetToken(facet: FacetKey, value: string): string {
	const quoted = /[\s"\\]/.test(value);
	return `${facet}:${quoted ? `"${escapeDslValue(value)}"` : value}`;
}

/** The raw `status:` values of a query, case preserved (`parseTaskQuery` lowercases them). */
export function statusFilterValues(query: string): string[] {
	const values: string[] = [];
	TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = TOKEN_RE.exec(query)) !== null) {
		const quoted = m[1] !== undefined;
		const key = quoted ? m[1] : m[4];
		if (key?.toLowerCase() !== "status") continue;
		const value = (quoted ? unescapeDslValue(m[2]) + (m[3] ?? "") : m[5]).trim();
		if (value) values.push(value);
	}
	return values;
}

/**
 * Matches a specific facet token in the query in either bare or quoted form,
 * case-insensitively. Used for both the checked-state check and removal.
 */
function tokenMatcher(facet: FacetKey, value: string, global: boolean): RegExp {
	// Bare alternative matches a user-typed unquoted token; the quoted
	// alternative matches the canonical (DSL-escaped) serialization.
	const bare = escapeRegExp(value);
	const quoted = escapeRegExp(escapeDslValue(value));
	return new RegExp(`(^|\\s)${facet}:(?:"${quoted}"|${bare})(?=\\s|$)`, global ? "gi" : "i");
}

/**
 * Exact (case-insensitive) presence of a value's token in the query — the
 * checkbox/chip "checked" comparison. Deliberately NOT the substring filter
 * comparison: `label:"Bug Fix"` is checked, `label:bug` is not, even though
 * both would filter.
 */
export function isFacetTokenActive(query: string, facet: FacetKey, value: string): boolean {
	return tokenMatcher(facet, value, false).test(query);
}

/** Number of recognized facet tokens present — drives the funnel count badge. */
export function countActiveFacetTokens(query: string): number {
	const parsed = parseTaskQuery(query);
	return FACET_KEYS.reduce((sum, facet) => sum + parsed.facets[facet].length, 0);
}

/**
 * Toggle a facet token in the query string: append (auto-quoted) when absent,
 * remove every occurrence when present. Returns the new query string.
 */
export function toggleFacetToken(query: string, facet: FacetKey, value: string): string {
	if (isFacetTokenActive(query, facet, value)) {
		return query
			.replace(tokenMatcher(facet, value, true), " ")
			.replace(/\s+/g, " ")
			.trim();
	}
	const trimmed = query.trim();
	const token = facetToken(facet, value);
	return trimmed ? `${trimmed} ${token}` : token;
}

/** Names a restored query is checked against; an omitted list is not checked. */
export interface KnownFacetNames {
	labels?: readonly string[];
	spaces?: readonly string[];
}

/**
 * Drops the facet tokens no task can match any more: a known facet key with a value
 * it rejects (`is:gone`, `label:""`), or a `label:`/`space:` naming none of `known`.
 * Free text and unknown keys stay, since `fix:` may be words the user typed.
 */
export function pruneStaleFacetTokens(query: string, known: KnownFacetNames = {}): string {
	const kept: string[] = [];
	const lowered = {
		label: known.labels?.map((n) => n.toLowerCase()),
		space: known.spaces?.map((n) => n.toLowerCase()),
	};
	TOKEN_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = TOKEN_RE.exec(query)) !== null) {
		const key = m[1] ?? m[4];
		if (key !== undefined && (FACET_KEYS as readonly string[]).includes(key.toLowerCase())) {
			const value = m[1] !== undefined ? unescapeDslValue(m[2]) + (m[3] ?? "") : m[5];
			const classified = classifyToken(key, value);
			if (!classified) continue;
			const names = classified.facet === "label" || classified.facet === "space" ? lowered[classified.facet] : undefined;
			if (names && !names.some((n) => n.includes(classified.value))) continue;
		}
		kept.push(m[0]);
	}
	return kept.join(" ");
}
