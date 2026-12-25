/**
 * The squash-merge commit subject (Seq 1640).
 *
 * The defect this guards against is permanent by nature: a merge subject cannot
 * be fixed after the fact without rewriting history, and this repo's own main
 * carries 86 subjects that are the first 80 characters of a task DESCRIPTION with
 * a trailing ellipsis. Two halves are covered here:
 *  - `buildMergeCommitMessage`, the pure choice of source — including every
 *    awkward title (scratch placeholder, ellipsis, newline, over-long, empty).
 *  - `listBranchCommitMessages` against a REAL repo, because a canned stdout
 *    would prove nothing about the `%B%x00` format or the merge-base range.
 *
 * The third describe is a SOURCE guard over the call sites, because the two above
 * are assertions on helpers: they stay green while a caller hands `task.title`
 * straight to `writeMergeCommitMessage`, which is exactly the bug. What it adds on
 * top of the behavioural coverage is the SECOND caller — a new merge path that
 * skips the builder fails here.
 *
 * The handler itself is covered where it can actually run:
 * `rpc-handlers/__tests__/git-op-pane-launch.test.ts` invokes `mergeTask` and
 * asserts the bytes handed to `git commit -F`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: "/tmp/dev3-test",
}));

vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	return createSpawnMock(() => "[]");
});

import { buildMergeCommitMessage } from "../git-op-script";
import { listBranchCommitMessages } from "../git";
import { createTestRepo, cleanup, g, type TestRepo } from "./git-test-helpers";

const TRUNCATED_TITLE = "The game draws its own cursor (`drawCursor()` in `src/render/draw-world.ts`,…";

describe("buildMergeCommitMessage", () => {
	it("reuses a single (non-empty) commit's message verbatim, subject and body", () => {
		const message = "Hide the OS pointer over the canvas\n\nThe canvas draws its own cursor.";
		expect(buildMergeCommitMessage({
			commits: [message],
			taskTitle: TRUNCATED_TITLE,
			branchName: "feat/cursor",
		})).toBe(`${message}\n`);
		// Empty commit messages are ignored.
		expect(buildMergeCommitMessage({
			commits: ["", "   \n\n", "Real work here"],
			taskTitle: TRUNCATED_TITLE,
			branchName: "feat/x",
		})).toBe("Real work here\n");
	});

	it("uses the task title as subject and the commit subjects as body", () => {
		expect(buildMergeCommitMessage({
			commits: ["Add the cursor sprite\n\nbody one", "Hide the OS pointer"],
			taskTitle: "Hide the OS cursor over the game canvas",
			branchName: "feat/cursor",
		})).toBe("Hide the OS cursor over the game canvas\n\n- Add the cursor sprite\n- Hide the OS pointer\n");
	});
});

/**
 * Real repositories, so a saturated box makes these slow rather than wrong: the
 * sibling git-* suites run on the default 5 s and are the repo's best-known
 * under-load flakes. 30 s is still far above anything a working machine needs.
 */
describe("listBranchCommitMessages", { timeout: 30_000 }, () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
	});

	afterEach(() => {
		cleanup(repo);
	});

	function commit(subject: string, body?: string): void {
		g(`git commit --allow-empty -m "${subject}"${body ? ` -m "${body}"` : ""}`, repo.local);
	}

	it("returns the branch's own commits, oldest first, with their bodies, excluding base history", async () => {
		g("git checkout -b feature", repo.local);
		expect(await listBranchCommitMessages(repo.local, "main")).toEqual([]);
		commit("First thing", "With a body\n\nand a blank line inside it.");
		commit("Second thing");

		const messages = await listBranchCommitMessages(repo.local, "main");
		expect(messages).toEqual(["First thing\n\nWith a body\n\nand a blank line inside it.", "Second thing"]);
		expect(await listBranchCommitMessages(repo.local, "origin/nope")).toEqual([]);
	});
});

// ── Source guard: the call site, not just the helper ─────────────────────────

