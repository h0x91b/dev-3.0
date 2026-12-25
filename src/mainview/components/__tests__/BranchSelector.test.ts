import { describe, it, expect, vi } from "vitest";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listBranches: vi.fn(),
			fetchBranches: vi.fn(),
			resolvePrUrl: vi.fn(),
		},
	},
}));

vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
}));

import { parseForkRef, parsePrUrl, matchesBranchQuery, sortBranchesForDisplay } from "../BranchSelector";

// ─── parsePrUrl ──────────────────────────────────────────────────────────────

describe("parsePrUrl", () => {
	it("parses a plain github.com PR URL", () => {
		expect(parsePrUrl("https://github.com/h0x91b/dev-3.0/pull/42")).toEqual({
			url: "https://github.com/h0x91b/dev-3.0/pull/42",
			number: 42,
		});
	});

	it("supports GitHub Enterprise hosts", () => {
		expect(parsePrUrl("https://ghe.corp.example/team/app/pull/5")).toEqual({
			url: "https://ghe.corp.example/team/app/pull/5",
			number: 5,
		});
	});

	it("returns null for a non-PR github URL", () => {
		expect(parsePrUrl("https://github.com/owner/repo/issues/42")).toBeNull();
	});
});

// ─── parseForkRef ────────────────────────────────────────────────────────────

describe("parseForkRef", () => {
	it("parses valid fork reference", () => {
		const result = parseForkRef("yanive:feat/cross-project-activity-tab");
		expect(result).toEqual({
			forkOwner: "yanive",
			branchName: "feat/cross-project-activity-tab",
		});
	});

	it("returns null for plain branch name", () => {
		expect(parseForkRef("feat/some-feature")).toBeNull();
	});
});

// ─── splitBranchWords ────────────────────────────────────────────────────────

// ─── matchesBranchQuery ─────────────────────────────────────────────────────

describe("matchesBranchQuery", () => {
	it("matches word prefix", () => {
		expect(matchesBranchQuery("feat/login-page", "log")).toBe(true);
	});

	it("matches fork ref with colon by normalizing to slash", () => {
		expect(matchesBranchQuery("roiros/feat/collapsible-kanban-columns", "roiros:feat/collapsible-kanban-columns")).toBe(true);
	});

	it("matches a multi-word dashed query against a dashed branch", () => {
		expect(matchesBranchQuery("sworgkh/fix/dev3-tmux-switch-glitch", "dev3-tmux")).toBe(true);
	});
});

describe("sortBranchesForDisplay", () => {
	it("prioritizes fetched fork branches and remote refs in review-heavy flows", () => {
		const result = sortBranchesForDisplay([
			{ name: "feature/local-work", isRemote: false },
			{ name: "origin/main", isRemote: true },
			{ name: "sworgkh/fix/dev3-tmux-switch-glitch", isRemote: true },
			{ name: "yanive/feat/cross-project-activity-tab", isRemote: true },
		], {
			preferRemote: true,
			prioritizedBranchNames: ["sworgkh/fix/dev3-tmux-switch-glitch"],
		});

		expect(result.map((branch) => branch.name)).toEqual([
			"sworgkh/fix/dev3-tmux-switch-glitch",
			"yanive/feat/cross-project-activity-tab",
			"origin/main",
			"feature/local-work",
		]);
	});
});
