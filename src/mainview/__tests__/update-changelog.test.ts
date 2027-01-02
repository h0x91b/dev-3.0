import { describe, it, expect } from "vitest";
import type { ChangelogEntry } from "../../shared/types";
import { buildUpdateChangelog, buildReleaseNotesSections, pullRequestsFromLog, resolvePrevTag, selectReleaseWindow, MAX_POPOVER_FEATURES } from "../../shared/update-changelog";

function entry(partial: Partial<ChangelogEntry> & { type: string }): ChangelogEntry {
	return { date: "2026-07-21", slug: "s", title: "t", ...partial };
}

describe("buildUpdateChangelog", () => {
	it("puts features first, caps the shown list, and counts the whole window", () => {
		const featureTotal = MAX_POPOVER_FEATURES + 2;
		const window: ChangelogEntry[] = [
			...Array.from({ length: featureTotal }, (_, i) => entry({ type: "feature", slug: `f${i}`, short: `Feature ${i}` })),
			...Array.from({ length: 3 }, (_, i) => entry({ type: "fix", slug: `x${i}`, short: `Fix ${i}` })),
			entry({ type: "chore", slug: "c", short: "Chore" }),
		];
		const result = buildUpdateChangelog(window);
		expect(result.features).toHaveLength(MAX_POPOVER_FEATURES);
		expect(result.features[0]).toBe("Feature 0");
		expect(result.featureCount).toBe(featureTotal);
		expect(result.fixCount).toBe(3);
	});
});

describe("selectReleaseWindow", () => {
	const entries: ChangelogEntry[] = [
		entry({ date: "2026-07-21", type: "feature", slug: "new" }),
		entry({ date: "2026-07-21", type: "fix", slug: "old-touched" }),
		entry({ date: "2026-07-01", type: "feature", slug: "shipped" }),
	];

	it("returns only entries whose key is in the changed set", () => {
		const changed = new Set(["2026-07-21|feature|new", "2026-07-21|fix|old-touched"]);
		const window = selectReleaseWindow(entries, changed);
		expect(window.map((e) => e.slug)).toEqual(["new", "old-touched"]);
	});

	it("falls back to the newest-day batch when the changed set is empty", () => {
		const window = selectReleaseWindow(entries, new Set());
		expect(window.map((e) => e.slug)).toEqual(["new", "old-touched"]);
	});
});

describe("resolvePrevTag", () => {
	it("skips tags that point at HEAD (the release being cut)", () => {
		expect(resolvePrevTag("v2.0.0\nv1.9.0", "v2.0.0")).toBe("v1.9.0");
	});
});

describe("pullRequestsFromLog", () => {
	it("gives each entry the PR of its newest add, and no number when that add had no PR", () => {
		const log = [
			"@Restore dark mode, reverted in (#7) (#9)",
			"",
			"change-logs/2026/07/21/feature-dark-mode.md",
			"@Pushed by hand",
			"",
			"change-logs/2026/07/21/fix-by-hand.md",
			"@Add dark mode (#5)",
			"",
			"change-logs/2026/07/21/feature-dark-mode.md",
			"change-logs/2026/07/21/fix-by-hand.md",
		].join("\n");
		expect([...pullRequestsFromLog(log)]).toEqual([["2026-07-21|feature|dark-mode", "9"]]);
	});
});

describe("buildReleaseNotesSections", () => {
	it("orders sections Features → Fixes → Refactors with priority-sorted features and full titles", () => {
		const window: ChangelogEntry[] = [
			entry({ type: "fix", slug: "x1", title: "Fixed a crash" }),
			entry({ type: "refactor", slug: "r1", title: "Refactored the reducer" }),
			entry({ type: "feature", slug: "05-late", title: "Late feature" }),
			entry({ type: "feature", slug: "00-early", title: "Early feature" }),
			entry({ type: "chore", slug: "c1", title: "Bumped a dep" }),
		];
		expect(buildReleaseNotesSections(window)).toEqual([
			{ heading: "Features", titles: ["Early feature", "Late feature"] },
			{ heading: "Fixes", titles: ["Fixed a crash"] },
			{ heading: "Refactors", titles: ["Refactored the reducer"] },
		]);
	});
});

