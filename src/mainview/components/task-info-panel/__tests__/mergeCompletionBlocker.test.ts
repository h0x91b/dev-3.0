import { describe, expect, it } from "vitest";
import { mergeCompletionBlocker } from "../mergeCompletionBlocker";
import type { BranchStatus } from "../../../../shared/types";

function makeStatus(overrides?: Partial<BranchStatus>): BranchStatus {
	return {
		ahead: 0,
		behind: 0,
		baseUnreachable: false,
		canRebase: false,
		insertions: 0,
		deletions: 0,
		unpushed: 0,
		preservedOutsideBranch: false,
		mergedByContent: true,
		diffFiles: 0,
		diffInsertions: 0,
		diffDeletions: 0,
		diffFileStats: [],
		prNumber: null,
		prUrl: null,
		prState: null,
		mergeCompletionFingerprint: null,
		hasRemote: true,
		remoteIsGitHub: true,
		remoteAhead: 0,
		...overrides,
	};
}

const CTX = { compareRef: null, baseBranch: "main", taskStatus: "review-by-user" as const };

describe("mergeCompletionBlocker", () => {
	it("returns null for a merged branch, clean worktree, base compare and eligible status", () => {
		expect(mergeCompletionBlocker(makeStatus(), CTX)).toBeNull();
	});

	it("names uncommitted changes rather than claiming the branch is unmerged", () => {
		expect(mergeCompletionBlocker(makeStatus({ insertions: 4 }), CTX)?.key).toBe("infoPanel.mergeCheckUncommitted");
		expect(mergeCompletionBlocker(makeStatus({ deletions: 2 }), CTX)?.key).toBe("infoPanel.mergeCheckUncommitted");
	});

	it("reports not-merged only when the branch really is not merged", () => {
		expect(mergeCompletionBlocker(makeStatus({ mergedByContent: false }), CTX)).toEqual({
			key: "infoPanel.mergeCheckNotMerged",
			params: { branch: "main" },
		});
	});
});
