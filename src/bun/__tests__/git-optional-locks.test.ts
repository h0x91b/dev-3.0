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
	return createSpawnMock();
});

import { createHash } from "crypto";
import { readFileSync, statSync, utimesSync, writeFileSync } from "fs";
import { join } from "path";
import { createTestRepo, cleanup, g, spawnedCommands, type TestRepo } from "./git-test-helpers";
import { getTaskDiff, getUncommittedChanges, isWorktreeDirty, run, _resetFetchState } from "../git";

const NOL = "--no-optional-locks";

function indexSignature(repo: string): string {
	const index = join(repo, ".git", "index");
	const { ino, mtimeMs } = statSync(index);
	return `${ino}:${mtimeMs}:${createHash("sha1").update(readFileSync(index)).digest("hex")}`;
}

/** Content unchanged, mtime moved: the index now holds stale stat data for app.ts. */
function makeStatOnlyDirty(repo: string): void {
	const past = new Date("2020-01-01T00:00:00Z");
	utimesSync(join(repo, "app.ts"), past, past);
}

describe("git status through dev3 takes no optional index lock", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
		_resetFetchState();
		spawnedCommands.length = 0;
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("isWorktreeDirty leaves the index untouched, still answers correctly, and matches plain porcelain output", async () => {
		makeStatOnlyDirty(repo.local);
		const before = indexSignature(repo.local);

		expect(await isWorktreeDirty(repo.local)).toBe(false);
		expect(indexSignature(repo.local)).toBe(before);
		expect(spawnedCommands.find((cmd) => cmd.includes("status"))).toContain(NOL);

		writeFileSync(join(repo.local, "app.ts"), "changed\n");
		expect(await isWorktreeDirty(repo.local)).toBe(true);
		writeFileSync(join(repo.local, "new.ts"), "untracked\n");
		expect(await isWorktreeDirty(repo.local)).toBe(true);

		// The porcelain output is the same with or without the flag.
		const viaDev3 = await run(["git", "status", "--porcelain", "--untracked-files=all"], repo.local);
		const plain = g("git -c core.quotepath=false status --porcelain --untracked-files=all", repo.local).trim();
		expect(viaDev3).toMatchObject({ ok: true, stdout: plain });
	});
});

describe("uncommitted-change reads skip git diff on a clean worktree", () => {
	let repo: TestRepo;
	const diffSpawns = () => spawnedCommands.filter((cmd) => cmd.includes("diff"));

	beforeEach(() => {
		repo = createTestRepo();
		_resetFetchState();
		spawnedCommands.length = 0;
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("getUncommittedChanges and getTaskDiff answer zero without running git diff or touching the index", async () => {
		makeStatOnlyDirty(repo.local);
		const before = indexSignature(repo.local);

		expect(await getUncommittedChanges(repo.local)).toEqual({ insertions: 0, deletions: 0 });
		expect(diffSpawns()).toEqual([]);
		expect(indexSignature(repo.local)).toBe(before);

		// getTaskDiff's uncommitted mode likewise returns the empty diff.
		const result = await getTaskDiff(repo.local, "uncommitted", { baseBranch: "main" });
		expect(result.summary).toEqual({ files: 0, insertions: 0, deletions: 0 });
		expect(result.files).toEqual([]);
		expect(diffSpawns()).toEqual([]);
		expect(indexSignature(repo.local)).toBe(before);
	});
});
