import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// No `git maintenance run --auto` child after every commit and fetch: nothing here reads it.
vi.hoisted(() => Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false" }));

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: "/tmp/dev3-test" }));
vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	return createSpawnMock();
});

import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, createTestRepo, g, type TestRepo } from "./git-test-helpers";
import { createOpsWorktree, isWorktreeDirtyOrUnknown, removeLinkedWorktree, resolvePathInsideOpsTaskFolder, _resetFetchState } from "../git";

const task = { id: "abcdef12-0000-0000-0000-000000000009" } as any;

describe("Operations worktree", () => {
	let repo: TestRepo;
	let wtPath: string;

	beforeEach(() => {
		repo = createTestRepo();
		_resetFetchState();
		wtPath = join(repo.dir, "ops", "abcdef12", "work");
	});
	afterEach(() => cleanup(repo));

	it("adds a worktree on dev3/task-<shortId> from the base branch", async () => {
		const created = await createOpsWorktree(repo.local, task, wtPath, "main");

		expect(created).toEqual({ worktreePath: wtPath, branchName: "dev3/task-abcdef12" });
		expect(g("git rev-parse --abbrev-ref HEAD", wtPath).trim()).toBe("dev3/task-abcdef12");
		expect(readFileSync(join(wtPath, "app.ts"), "utf-8")).toContain("const a = 1");
		expect(g("git worktree list", repo.local)).toContain(wtPath);
	});

	it("makes a checkout that was cut off half way again, instead of taking it for a finished one", async () => {
		mkdirSync(join(wtPath, ".."), { recursive: true });
		g(`git worktree add -q --no-checkout --lock --reason initializing -b dev3/task-abcdef12 "${wtPath}" main`, repo.local);

		await createOpsWorktree(repo.local, task, wtPath, "main", { filterRulesAt: async () => ({ cone: true, patterns: ["src"] }) });

		expect(existsSync(join(wtPath, "app.ts"))).toBe(true);
		expect(g("git status --porcelain", wtPath)).toBe("");
		expect(g("git worktree list --porcelain", repo.local)).not.toContain("locked");
	});

	it("isWorktreeDirtyOrUnknown: clean is false; an edit, an untracked file (even with status.showUntrackedFiles=no) and an unreadable status are true", async () => {
		await createOpsWorktree(repo.local, task, wtPath, "main");
		g("git config status.showUntrackedFiles no", repo.local);
		expect(await isWorktreeDirtyOrUnknown(wtPath)).toBe(false);
		writeFileSync(join(wtPath, "untracked.txt"), "x");
		expect(await isWorktreeDirtyOrUnknown(wtPath)).toBe(true);
		rmSync(join(wtPath, "untracked.txt"));
		writeFileSync(join(wtPath, "app.ts"), "edited\n");
		expect(await isWorktreeDirtyOrUnknown(wtPath)).toBe(true);
		expect(await isWorktreeDirtyOrUnknown(join(repo.dir, "no-such-dir"))).toBe(true);
	});

	it("removeLinkedWorktree leaves the files alone, and never throws, when the main repo is gone and cannot vouch for them", async () => {
		await createOpsWorktree(repo.local, task, wtPath, "main");
		expect(await removeLinkedWorktree("/tmp/dev3-not-a-repo-xyz", wtPath)).toBe(false);
		expect(existsSync(join(wtPath, "app.ts"))).toBe(true);
	});

	it("removeLinkedWorktree never deletes a directory the main repo does not list as a worktree", async () => {
		// A worktree of ANOTHER repo: this repo's `git worktree remove` refuses it, and it is not in this repo's list.
		const otherRepo = createTestRepo();
		const other = otherRepo.local;
		const foreign = join(otherRepo.dir, "foreign-wt");
		g(`git worktree add -b foreign "${foreign}"`, other);
		writeFileSync(join(foreign, "dirty.ts"), "uncommitted\n");

		expect(await removeLinkedWorktree(repo.local, foreign)).toBe(false);

		expect(readFileSync(join(foreign, "dirty.ts"), "utf-8")).toBe("uncommitted\n");
		expect(g("git worktree list", other)).toContain("foreign-wt");
		cleanup(otherRepo);
	});

	describe("resolvePathInsideOpsTaskFolder", () => {
		let ops: string;
		let folder: string;
		let external: string;
		const resolve = (attached: string, allowSelf = false) => resolvePathInsideOpsTaskFolder(attached, folder, ops, "the test removal", allowSelf);
		// The resolver judges paths only (no git), so plain folders stand in for worktrees.
		const fakeWorktree = (dir: string) => {
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, ".git"), "gitdir: elsewhere\n");
		};
		beforeEach(() => {
			ops = join(repo.dir, "ops");
			folder = join(ops, "slug", "abcdef12", "work");
			mkdirSync(folder, { recursive: true });
			external = join(repo.dir, "external-wt");
			fakeWorktree(external);
			writeFileSync(join(external, "dirty.ts"), "uncommitted\n");
		});

		it("refuses a repo path replaced by a symlink to a worktree elsewhere", () => {
			const link = join(folder, "wt");
			symlinkSync(external, link);
			expect(resolve(link)).toBeNull();
			expect(readFileSync(join(external, "dirty.ts"), "utf-8")).toBe("uncommitted\n");
		});

		it("refuses the task folder itself and an ancestor of it swapped for symlinks", () => {
			const swapped = join(repo.dir, "swapped");
			mkdirSync(join(swapped, "wt"), { recursive: true });
			rmSync(folder, { recursive: true });
			symlinkSync(swapped, folder);
			expect(resolve(join(folder, "wt"))).toBeNull();
			expect(resolve(folder, true)).toBeNull();

			rmSync(join(ops, "slug"), { recursive: true });
			mkdirSync(join(swapped, "abcdef12", "work", "wt"), { recursive: true });
			symlinkSync(swapped, join(ops, "slug"));
			expect(resolve(join(folder, "wt"))).toBeNull();
		});

		it("refuses the folder itself unless allowed, a lookalike sibling, an outside path, a task folder outside the root and a missing path", () => {
			const sibling = `${folder}-x`;
			mkdirSync(sibling);
			expect(resolve(folder)).toBeNull();
			expect(resolve(sibling)).toBeNull();
			expect(resolve(external)).toBeNull();
			expect(resolve(join(folder, "gone"))).toBeNull();
			expect(resolvePathInsideOpsTaskFolder(external, external, ops, "the test removal", true)).toBeNull();
		});
	});
});
