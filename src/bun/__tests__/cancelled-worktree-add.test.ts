import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { spawn as cpSpawn } from "child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/cancelled-worktree-add`);

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));
vi.mock("../backup-exclusion", () => ({ excludeFromBackups: vi.fn(async () => {}) }));
vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	return createSpawnMock();
});

import { _resetFetchState, assertWorkspaceReclaimable, createWorktree, taskDir } from "../git";
import { killProcessTree } from "../process-tree-kill";
import { cleanup, createTestRepo, g, GIT_ENV, type TestRepo } from "./git-test-helpers";

const OWN = "dev3/task-d4d4d4d4";
const FILES = 40;

function project(path: string): Project {
	return { id: "p", name: "T", path, setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" };
}
function task(): Task {
	return {
		id: "d4d4d4d4-0000-0000-0000-000000000000", seq: 1, projectId: "p", title: "t", description: "",
		status: "in-progress", baseBranch: "main", worktreePath: null, branchName: null, groupId: null,
		variantIndex: null, agentId: null, configId: null, createdAt: "", updatedAt: "",
	};
}
function registrations(repo: TestRepo): string {
	return g("git worktree list --porcelain", repo.local);
}

let repo: TestRepo;
let wtPath: string;
beforeEach(() => {
	_resetFetchState();
	repo = createTestRepo();
	wtPath = join(taskDir(project(repo.local), task()), "worktree");
	mkdirSync(join(wtPath, ".."), { recursive: true });
});
afterEach(() => cleanup(repo));

// The leftover of a `git worktree add` killed mid-checkout: git's lock still on it, no index yet.
function unfinishedCheckout(): void {
	g(`git worktree add -q --no-checkout --lock --reason initializing -b ${OWN} "${wtPath}" main`, repo.local);
	expect(registrations(repo)).toContain("locked initializing");
}

describe("a worktree whose `git worktree add` never finished", () => {
	it("is reclaimed with files missing or cut short, and the next start succeeds unlocked", async () => {
		unfinishedCheckout();
		writeFileSync(join(wtPath, "app.ts"), "const a");
		await expect(assertWorkspaceReclaimable(wtPath)).resolves.toBeUndefined();

		const created = await createWorktree(project(repo.local), task());

		expect(created.branchName).toBe(OWN);
		expect(g("git status --porcelain", wtPath)).toBe("");
		expect(registrations(repo)).not.toContain("locked");
	});

	it("keeps a file at a path HEAD does not have: no checkout wrote it", async () => {
		unfinishedCheckout();
		writeFileSync(join(wtPath, "notes.md"), "mine\n");

		await expect(createWorktree(project(repo.local), task())).rejects.toMatchObject({ kind: "dirty-dir" });
		expect(existsSync(join(wtPath, "notes.md"))).toBe(true);
	});

	it("is reclaimed when killed before git wrote its HEAD, unless something beside .git is there", async () => {
		unfinishedCheckout();
		const adminDir = readFileSync(join(wtPath, ".git"), "utf8").replace(/^gitdir:\s*/, "").trim();
		renameSync(join(adminDir, "HEAD"), join(adminDir, "HEAD.lock"));
		writeFileSync(join(wtPath, "notes.md"), "mine\n");
		await expect(assertWorkspaceReclaimable(wtPath)).rejects.toMatchObject({ kind: "dirty-dir" });
		rmSync(join(wtPath, "notes.md"));
		await expect(assertWorkspaceReclaimable(wtPath)).resolves.toBeUndefined();

		await expect(createWorktree(project(repo.local), task())).resolves.toMatchObject({ branchName: OWN });
		expect(registrations(repo)).not.toContain("locked");
	});

	it("keeps anything inside a submodule path: the checkout never fills one", async () => {
		const sha = g("git rev-parse HEAD", repo.local).trim();
		g(`git update-index --add --cacheinfo 160000,${sha},vendor/lib && git commit -q -m submodule`, repo.local);
		g(`git worktree add -q --no-checkout --lock --reason initializing -b ${OWN} "${wtPath}" HEAD`, repo.local);
		mkdirSync(join(wtPath, "vendor", "lib"), { recursive: true });
		await expect(assertWorkspaceReclaimable(wtPath)).resolves.toBeUndefined();

		writeFileSync(join(wtPath, "vendor", "lib", "mine.txt"), "mine\n");
		await expect(assertWorkspaceReclaimable(wtPath)).rejects.toMatchObject({ kind: "dirty-dir" });
	});

	it("is reclaimed once its checkout finished but the lock stayed behind", async () => {
		g(`git worktree add -q --lock --reason initializing -b ${OWN} "${wtPath}" main`, repo.local);

		await expect(createWorktree(project(repo.local), task())).resolves.toMatchObject({ branchName: OWN });
		expect(registrations(repo)).not.toContain("locked");
	});

	it("is reclaimed when only its locked registration is left", async () => {
		unfinishedCheckout();
		rmSync(wtPath, { recursive: true, force: true });

		await expect(createWorktree(project(repo.local), task())).resolves.toMatchObject({ branchName: OWN });
		expect(existsSync(join(wtPath, "app.ts"))).toBe(true);
	});
});

// The reported bug, end to end with real git: a slow checkout (a smudge filter that sleeps)
// is cancelled mid-way, then the task is started again.
describe.skipIf(process.platform === "win32")("cancelling a `git worktree add` mid-checkout", () => {
	function fileCount(): number {
		return existsSync(wtPath) ? readdirSync(wtPath).filter((name) => name.endsWith(".txt")).length : 0;
	}

	// Detached is how dev3's own `run` starts git (a group leader); attached exercises the `ps` walk.
	it.each([
		{ detached: true, how: "its process group" },
		{ detached: false, how: "the process tree" },
	])("kills the checkout through $how, and the next start reclaims what it left", async ({ detached }) => {
		for (let i = 0; i < FILES; i++) writeFileSync(join(repo.local, `f${i}.txt`), `${i}\n`);
		g("git add . && git commit -q -m files && git push -q origin main", repo.local);
		g('git config filter.slow.smudge "sleep 0.05; cat" && git config filter.slow.clean cat', repo.local);
		writeFileSync(join(repo.local, ".git", "info", "attributes"), "*.txt filter=slow\n");

		const add = cpSpawn("git", ["worktree", "add", "-q", "-b", OWN, wtPath, "main"], { cwd: repo.local, env: GIT_ENV, stdio: "ignore", detached });
		await vi.waitFor(() => expect(fileCount()).toBeGreaterThanOrEqual(3), { timeout: 10_000, interval: 20 });

		const killed = await killProcessTree(add.pid!);

		// Killing `git worktree add` alone left its `git reset --hard` writing on as an orphan.
		if (detached) expect(killed).toEqual([-add.pid!]);
		else expect(killed.length).toBeGreaterThan(1);
		const stoppedAt = fileCount();
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(fileCount()).toBe(stoppedAt);
		expect(stoppedAt).toBeLessThan(FILES);
		expect(registrations(repo)).toContain("locked initializing");
		await expect(assertWorkspaceReclaimable(wtPath)).resolves.toBeUndefined();

		rmSync(join(repo.local, ".git", "info", "attributes"));
		const created = await createWorktree(project(repo.local), task());

		expect(created.branchName).toBe(OWN);
		expect(fileCount()).toBe(FILES);
		expect(g("git status --porcelain", wtPath)).toBe("");
		expect(registrations(repo)).not.toContain("locked");
	});
});
