import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { writeFileSync } from "fs";
import { join } from "path";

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

let ghPrListResponse: string = "[]";

vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	return createSpawnMock(() => ghPrListResponse);
});

import { isBranchMergedViaGitHubPR, isContentMergedInto, runGitPipe } from "../git";
import { createTestRepo, cleanup, makeTaskCommits, g, spawnedCommands, type TestRepo } from "./git-test-helpers";

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("isContentMergedInto", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
		ghPrListResponse = "[]";
		spawnedCommands.length = 0;
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("returns false when task branch has not been merged", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git push -u origin task-branch", repo.local);

		const result = await isContentMergedInto(repo.local, "origin/main");
		expect(result).toBe(false);
	});

	it("returns true after squash merge even when main diverges further with commits to the same files (the actual bug scenario)", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git push -u origin task-branch", repo.local);

		g("git checkout main", repo.local);
		g("git merge --squash task-branch", repo.local);
		g('git commit -m "squash: task (#1)"', repo.local);

		writeFileSync(
			join(repo.local, "feature.ts"),
			"export const add = (a: number, b: number) => a + b;\n" +
				"export const sub = (a: number, b: number) => a - b;\n" +
				"export const mul = (a: number, b: number) => a * b;\n",
		);
		g("git add feature.ts", repo.local);
		g('git commit -m "feat: add mul (unrelated PR)"', repo.local);
		g("git push origin main", repo.local);

		g("git checkout task-branch", repo.local);

		const result = await isContentMergedInto(repo.local, "origin/main");
		expect(result).toBe(true);
	});

	it("returns true after rebase merge", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git push -u origin task-branch", repo.local);

		g("git checkout -b temp-rebase task-branch", repo.local);
		g("git rebase main", repo.local);
		g("git checkout main", repo.local);
		g("git merge --ff-only temp-rebase", repo.local);
		g("git push origin main", repo.local);
		g("git branch -D temp-rebase", repo.local);

		g("git checkout task-branch", repo.local);

		const result = await isContentMergedInto(repo.local, "origin/main");
		expect(result).toBe(true);
	});

	it("returns false when gh reports a merged PR for the head branch name but its head commit does not match current HEAD (reused branch name / stale PR — the PR-review false positive)", async () => {
		// Genuinely unmerged work: the branch's changes are NOT in main.
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git push -u origin task-branch", repo.local);

		// main diverges with an unrelated commit so the local patch-id strategy
		// reaches the gh fallback (Strategy 3) instead of bailing out early.
		g("git checkout main", repo.local);
		writeFileSync(join(repo.local, "unrelated.ts"), "export const x = 1;\n");
		g("git add unrelated.ts", repo.local);
		g('git commit -m "unrelated PR"', repo.local);
		g("git push origin main", repo.local);
		g("git checkout task-branch", repo.local);

		// A previously-merged PR exists for the SAME branch name, but it merged a
		// different (older) head commit — not the current HEAD. This must NOT be
		// treated as merged.
		ghPrListResponse = JSON.stringify([
			{ number: 7, headRefOid: "0000000000000000000000000000000000000000" },
		]);
		const result = await isContentMergedInto(repo.local, "origin/main");
		expect(result).toBe(false);
	});

	it("returns false when only some task commits are present in main (partial merge)", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git push -u origin task-branch", repo.local);

		const firstSha = g("git log --format=%H", repo.local).trim().split("\n")[1];
		g("git checkout main", repo.local);
		g(`git cherry-pick ${firstSha}`, repo.local);
		g("git push origin main", repo.local);

		g("git checkout task-branch", repo.local);

		const result = await isContentMergedInto(repo.local, "origin/main");
		expect(result).toBe(false);
	});

	// ── Shell-free streaming pipeline (Windows regression) ───────────────────
	//
	// A `bash -c "git … | git patch-id"` pipeline exits 128 on Windows because
	// PATH resolves bash to WSL bash, which cannot see the native worktree cwd.
});

// A task branch that has written nothing is the same graph as one whose work was
// merged: HEAD sits inside the base either way. These pin which side of that line
// each real-world shape falls on — the false "Branch merged" prompt came from
// reading the first shape as the second.
describe("isContentMergedInto with a branch that has no commits of its own", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
		ghPrListResponse = "[]";
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("returns false for a fresh branch in a repo with no remote at all", async () => {
		g("git remote remove origin", repo.local);
		g("git checkout -b task-branch", repo.local);

		expect(await isContentMergedInto(repo.local, "main")).toBe(false);
	});

	it("returns false when the branch's own commits were discarded, never merged", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git reset --hard main", repo.local);

		expect(await isContentMergedInto(repo.local, "main")).toBe(false);
	});

	it("returns true after a plain merge commit lands the branch in the base", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);
		g("git checkout main", repo.local);
		writeFileSync(join(repo.local, "other.ts"), "export const x = 1;\n");
		g("git add other.ts", repo.local);
		g('git commit -m "base moved on"', repo.local);
		g("git merge --no-ff -m 'merge task-branch' task-branch", repo.local);
		g("git push origin main", repo.local);
		g("git checkout task-branch", repo.local);

		expect(await isContentMergedInto(repo.local, "origin/main")).toBe(true);
	});

	// Squash + rebase erases every local trace: the branch tip IS the base tip, byte
	// for byte the same state an untouched branch that rebased onto the base is in.
	// Only this task's own merged PR separates them, and that proof lives in the
	// callers (getBranchStatus / the merge poller), not here.
	it("returns false after a squash merge followed by a rebase onto the base", async () => {
		g("git checkout -b task-branch", repo.local);
		writeFileSync(join(repo.local, "feature.ts"), "export const add = (a: number, b: number) => a + b;\n");
		g("git add feature.ts", repo.local);
		g('git commit -m "feat: add function"', repo.local);
		g("git checkout main", repo.local);
		g("git merge --squash task-branch", repo.local);
		g('git commit -m "squash: task (#1)"', repo.local);
		g("git push origin main", repo.local);
		g("git checkout task-branch", repo.local);
		g("git rebase origin/main", repo.local); // the branch's own commit is dropped as already applied

		expect(await isContentMergedInto(repo.local, "origin/main")).toBe(false);
	});

	it.each([
		["git merge --ff-only origin/main"],
	])("returns false for an untouched branch that fast-forwarded to the base via `%s`", async (update) => {
		g("git checkout -b task-branch", repo.local);
		g("git checkout main", repo.local);
		writeFileSync(join(repo.local, "other.ts"), "export const x = 1;\n");
		g("git add other.ts", repo.local);
		g('git commit -m "base moved on"', repo.local);
		g("git push origin main", repo.local);
		g("git reset --hard HEAD~1", repo.local);
		g("git checkout task-branch", repo.local);
		g(update, repo.local);

		expect(await isContentMergedInto(repo.local, "origin/main")).toBe(false);
	});
});

describe("runGitPipe", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
		spawnedCommands.length = 0;
	});

	afterEach(() => {
		cleanup(repo);
	});

	const PATCH_ID = ["git", "patch-id", "--stable"];

	it("streams patches larger than the OS pipe buffer without deadlocking", async () => {
		g("git checkout -b task-branch", repo.local);
		writeFileSync(join(repo.local, "big.txt"), "x".repeat(64) + "\n".repeat(1) + Array.from({ length: 40_000 }, (_, i) => `line ${i}`).join("\n"));
		g("git add big.txt", repo.local);
		g('git commit -m "task: big file"', repo.local);

		const piped = await runGitPipe(["git", "log", "-p", "main..HEAD"], PATCH_ID, repo.local);
		expect(piped.ok).toBe(true);
		expect(piped.stdout).toMatch(/^[0-9a-f]{40} /);
	});
});

describe("isBranchMergedViaGitHubPR", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
		ghPrListResponse = "[]";
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("returns true when a merged PR's head commit matches the current local HEAD", async () => {
		// Simulates delete_branch_on_merge: the PR merged and origin/<branch>
		// was pruned, so content strategies are unavailable — gh is the source
		// of truth.
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);

		const headSha = g("git rev-parse HEAD", repo.local).trim();
		ghPrListResponse = JSON.stringify([{ number: 42, headRefOid: headSha }]);

		const result = await isBranchMergedViaGitHubPR(repo.local);
		expect(result).toBe(true);
	});

	it("returns false when the merged PR's head commit does not match current HEAD (reused branch name)", async () => {
		g("git checkout -b task-branch", repo.local);
		makeTaskCommits(repo.local);

		ghPrListResponse = JSON.stringify([
			{ number: 7, headRefOid: "0000000000000000000000000000000000000000" },
		]);

		const result = await isBranchMergedViaGitHubPR(repo.local);
		expect(result).toBe(false);
	});
});

