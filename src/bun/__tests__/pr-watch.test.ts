import { describe, expect, it } from "vitest";
import type { PRCheckInfo } from "../../shared/types";
import { type PrWatch } from "../../shared/pr-watch";
import { applyPrWatchOutcome, evaluatePrWatches, upsertPrWatch, type PrWatchGit, type PrWatchSample } from "../pr-watch";

const HEAD = "2222222222222222222222222222222222222222";
const NEWER = "3333333333333333333333333333333333333333";
const REBASED = "4444444444444444444444444444444444444444";
const NOW = 1_800_000_000_000;
const seenOn = (head: string, total = 2, at = 0) => ({ head, total, at });

const check = (name: string, status: string, conclusion: string | null): PRCheckInfo => ({ name, status, conclusion, detailsUrl: null });
const green = [check("lint", "COMPLETED", "SUCCESS"), check("test", "COMPLETED", "SUCCESS")];
const red = [check("lint", "COMPLETED", "FAILURE"), check("test", "COMPLETED", "SUCCESS")];

function watch(until: PrWatch["until"], overrides: Partial<PrWatch> = {}): PrWatch {
	// Already seen finished once on HEAD, so the next finished sample confirms it.
	return { id: `w-${until}`, until, prNumber: 7, headSha: HEAD, createdAt: "2026-10-22T10:00:00.000Z", ciSeen: seenOn(HEAD), ...overrides };
}

function sample(overrides: Partial<PrWatchSample> = {}): PrWatchSample {
	return { number: 7, state: "OPEN", headRefOid: HEAD, checks: green, ...overrides };
}

/** Local repo facts: which head is an ancestor of which (any unlisted pair is not, an unknown commit included), and what the remotes have for the branch. */
function fakeGit(opts: { ancestors?: Array<[string, string]>; tips?: string[]; missing?: string[]; ambiguous?: boolean } = {}): PrWatchGit {
	const ancestors = opts.ancestors ?? [];
	return {
		tips: opts.tips ?? [],
		ambiguous: opts.ambiguous ?? false,
		hasCommit: async (sha) => !(opts.missing ?? []).includes(sha),
		isOwnCommit: async (sha) => !(opts.missing ?? []).includes(sha),
		isAncestor: async (a, d) => ancestors.some(([x, y]) => x === a && y === d),
	};
}

const notices = (out: { fired: Array<{ notice: unknown }> }) => out.fired.map(({ notice }) => notice);
const EMPTY = { fired: [], removeIds: [], patches: {} };

describe("evaluatePrWatches", () => {
	it("fires an `until ci` watch green or red once every check finished, and removes it", async () => {
		const out = await evaluatePrWatches([watch("ci")], sample(), fakeGit());
		expect(notices(out)).toEqual([{ kind: "ci-passed", sha: HEAD, totalChecks: 2 }]);
		expect(out.removeIds).toEqual(["w-ci"]);
		const failed = await evaluatePrWatches([watch("ci")], sample({ checks: red }), fakeGit());
		expect(notices(failed)).toEqual([{ kind: "ci-failed", sha: HEAD, failedCount: 1, totalChecks: 2 }]);
		expect(failed.removeIds).toEqual(["w-ci"]);
	});

	it("keeps waiting while any check is pending, even when another already failed, and forgets the earlier finished look", async () => {
		const checks = [check("lint", "COMPLETED", "FAILURE"), check("test", "IN_PROGRESS", null)];
		const out = await evaluatePrWatches([watch("ci")], sample({ checks }), fakeGit());
		expect(out).toEqual({ fired: [], removeIds: [], patches: { "w-ci": { ciSeen: undefined } } });
		const empty = await evaluatePrWatches([watch("ci")], sample({ checks: [] }), fakeGit());
		expect(notices(empty)).toEqual([]);
	});

	it("fires `until merged` on merge and on a confirmed close, and removes the watch", async () => {
		const merged = await evaluatePrWatches([watch("merged")], sample({ state: "MERGED" }), fakeGit());
		const closed = await evaluatePrWatches([watch("merged", { closedSeenAt: 0 })], sample({ state: "CLOSED" }), fakeGit(), NOW);
		expect(notices(merged)).toEqual([{ kind: "merged" }]);
		expect(notices(closed)).toEqual([{ kind: "closed" }]);
		expect(merged.removeIds).toEqual(["w-merged"]);
		expect(closed.removeIds).toEqual(["w-merged"]);
	});

	// h0x91b/dev-3.0#2168: a squash merge read CLOSED on one poll and MERGED on the next.
	it("reports a merge that GitHub showed as CLOSED first as merged, never as closed", async () => {
		const first = await evaluatePrWatches([watch("merged")], sample({ state: "CLOSED" }), fakeGit(), NOW);
		expect(first).toEqual({ fired: [], removeIds: [], patches: { "w-merged": { closedSeenAt: NOW } } });
		const held = applyPrWatchOutcome([watch("merged")], first);
		const second = await evaluatePrWatches(held, sample({ state: "MERGED" }), fakeGit(), NOW + 60_000);
		expect(notices(second)).toEqual([{ kind: "merged" }]);
		expect(second.removeIds).toEqual(["w-merged"]);
	});

	it("reports a red CI to an `until merged` watch once per head", async () => {
		const seen = watch("merged", { failedNotifiedHead: HEAD });
		const again = await evaluatePrWatches([seen], sample({ checks: red }), fakeGit());
		expect(notices(again)).toEqual([]);
		const pushed = await evaluatePrWatches(
			[{ ...seen, headSha: HEAD, ciSeen: seenOn(NEWER) }],
			sample({ headRefOid: NEWER, checks: red }),
			fakeGit({ ancestors: [] }),
		);
		expect(notices(pushed)).toHaveLength(1);
		expect(pushed.patches["w-merged"]).toEqual({ headSha: NEWER, failedNotifiedHead: NEWER });
	});

	it("ignores a sample whose head is an older ancestor of the watch's head, or the pre-force-push head", async () => {
		const out = await evaluatePrWatches(
			[watch("ci", { headSha: NEWER })],
			sample({ headRefOid: HEAD, checks: red }),
			fakeGit({ ancestors: [[HEAD, NEWER]] }),
		);
		expect(out).toEqual(EMPTY);
		// ...and the old head after a force-push, leaving the watch on the rebased head.
		expect(await evaluatePrWatches([watch("ci", { headSha: REBASED })], sample({ headRefOid: HEAD }), fakeGit({ tips: [REBASED] }))).toEqual(EMPTY);
	});
});

describe("a finished run is confirmed by a second sample", () => {
	const first = (until: PrWatch["until"] = "ci") => watch(until, { ciSeen: undefined });

	it("notes the first finished look and fires nothing, holding an `until merged` red CI back until confirmed too", async () => {
		const out = await evaluatePrWatches([first()], sample(), fakeGit(), NOW);
		expect(out).toEqual({ fired: [], removeIds: [], patches: { "w-ci": { ciSeen: seenOn(HEAD, 2, NOW) } } });

		const unconfirmed = await evaluatePrWatches([first("merged")], sample({ checks: red }), fakeGit(), NOW);
		expect(unconfirmed.fired).toEqual([]);
		expect(unconfirmed.patches["w-merged"]).toEqual({ ciSeen: seenOn(HEAD, 2, NOW) });

		const confirmed = await evaluatePrWatches([watch("merged", { ciSeen: seenOn(HEAD) })], sample({ checks: red }), fakeGit());
		expect(notices(confirmed)).toHaveLength(1);
	});
});

describe("what happens to the watch's head as the agent pushes", () => {
	const B = "b".repeat(40);
	const R = "c".repeat(40);
	const pushed = (head: string, tips: string[], at = 0) => watch("ci", { headSha: head, tipsAtSubscribe: tips, ciSeen: seenOn(head, 2, at) });

	it("follows a force-push made after subscribing, and ignores the old head that still shows late", async () => {
		const git = fakeGit({ tips: [R] });
		const first = await evaluatePrWatches([watch("ci", { headSha: B, tipsAtSubscribe: [B], ciSeen: undefined })], sample({ headRefOid: R }), git, NOW);
		expect(first.patches["w-ci"]).toEqual({ headSha: R, ciSeen: seenOn(R, 2, NOW) });

		const second = await evaluatePrWatches([pushed(R, [B], NOW)], sample({ headRefOid: R }), git, NOW + 60_000);
		expect(notices(second)).toEqual([{ kind: "ci-passed", sha: R, totalChecks: 2 }]);

		const late = await evaluatePrWatches([pushed(R, [B])], sample({ headRefOid: B }), git);
		expect(late).toEqual(EMPTY);
	});
});

describe("subscribers of one PR", () => {
	const author = (paneId: string): PrWatch["author"] => ({ paneId, sessionId: null, paneToken: "tok", agentProcess: "1@x" });

	it("keeps the watches of two agents side by side, and replaces only the same agent's", () => {
		const owner = watch("merged", { id: "owner", author: author("%1") });
		const reviewer = watch("merged", { id: "reviewer", author: author("%2") });
		expect(upsertPrWatch([owner], reviewer).map((w) => w.id)).toEqual(["owner", "reviewer"]);
		const again = watch("merged", { id: "owner-2", author: author("%1") });
		expect(upsertPrWatch([owner, reviewer], again).map((w) => w.id)).toEqual(["reviewer", "owner-2"]);
	});
});

describe("what an open PR says besides its CI", () => {
	const look = (held: PrWatch, over: Partial<PrWatchSample>, git = fakeGit()) => evaluatePrWatches([held], sample({ checks: [], ...over }), git, NOW);

	it("tells a merge conflict once, not again while GitHub recomputes, and tells the next one", async () => {
		let held = watch("merged");
		const told: unknown[] = [];
		for (const mergeable of ["MERGEABLE", "CONFLICTING", "UNKNOWN", "CONFLICTING", "MERGEABLE", "CONFLICTING"]) {
			const out = await look(held, { mergeable });
			told.push(...notices(out));
			[held] = applyPrWatchOutcome([held], out);
		}
		expect(told).toEqual([{ kind: "conflict" }, { kind: "conflict" }]);
	});

	it("tells when a draft becomes ready, and somebody else's push but not the agent's own", async () => {
		const [draft] = applyPrWatchOutcome([watch("merged")], await look(watch("merged"), { isDraft: true }));
		expect(notices(await look(draft, { isDraft: false }))).toEqual([{ kind: "ready" }]);
		expect(notices(await look(watch("merged"), { headRefOid: NEWER }, fakeGit({ missing: [NEWER] })))).toEqual([{ kind: "new-commits", sha: NEWER }]);
		expect(notices(await look(watch("merged"), { headRefOid: NEWER }))).toEqual([]);
	});

	it("keeps the first PR's watch when the task opens a second one, whichever way dev3 learns of it", async () => {
		const first = watch("merged", { tipsAtSubscribe: [HEAD] });
		const [kept, added] = upsertPrWatch([first], watch("merged", { id: "second", prNumber: 8 }));
		expect(kept).toMatchObject({ id: "w-merged", prNumber: 7, pinned: true });
		expect(added).toMatchObject({ prNumber: 8 });
		const seen = applyPrWatchOutcome([first], await evaluatePrWatches([first], sample({ number: 8 }), fakeGit()));
		expect(seen).toEqual([expect.objectContaining({ prNumber: 7, pinned: true })]);
	});
});

describe("a combined ci,merged watch", () => {
	const both = (overrides: Partial<PrWatch> = {}) => watch("ci", { alsoMerged: true, ...overrides });

	it("fires once on green, on red, on merge and on a confirmed close, and is removed each time", async () => {
		const passed = await evaluatePrWatches([both()], sample(), fakeGit());
		expect(notices(passed)).toEqual([{ kind: "ci-passed", sha: HEAD, totalChecks: 2 }]);
		expect(passed.removeIds).toEqual(["w-ci"]);
		const failed = await evaluatePrWatches([both()], sample({ checks: red }), fakeGit());
		expect(notices(failed)).toEqual([{ kind: "ci-failed", sha: HEAD, failedCount: 1, totalChecks: 2 }]);
		expect(failed.removeIds).toEqual(["w-ci"]);
		const merged = await evaluatePrWatches([both()], sample({ state: "MERGED", checks: [] }), fakeGit());
		expect(notices(merged)).toEqual([{ kind: "merged" }]);
		expect(merged.removeIds).toEqual(["w-ci"]);
		const closed = await evaluatePrWatches([both({ closedSeenAt: 0 })], sample({ state: "CLOSED" }), fakeGit(), NOW);
		expect(notices(closed)).toEqual([{ kind: "closed" }]);
		expect(closed.removeIds).toEqual(["w-ci"]);
		// No merge watch is left behind.
		for (const out of [passed, failed, merged, closed]) expect(applyPrWatchOutcome([both()], out)).toEqual([]);
	});
});

