import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/cancelled-worktree-add`);

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));
vi.mock("../backup-exclusion", () => ({ excludeFromBackups: vi.fn(async () => {}) }));
// Real git, tracked by the preparation runtime exactly as the production `spawn` wrapper tracks it.
vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	const { registerCurrentPreparationSpawn } = await import("../preparation-runtime");
	const inner = createSpawnMock();
	return {
		spawn: (cmd: string[], opts?: Record<string, unknown>) => {
			const proc = inner.spawn(cmd, opts);
			if ("pid" in proc) registerCurrentPreparationSpawn(proc.pid, cmd, proc.exited);
			return proc;
		},
	};
});

import { _resetFetchState, assertWorkspaceReclaimable, createWorktree, taskDir } from "../git";
import { markTaskPreparationCancelled, withTaskPreparation } from "../preparation-runtime";
import { killProcessTree } from "../process-reaper";
import { cleanup, createTestRepo, g, type TestRepo } from "./git-test-helpers";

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
		expect(registrations(repo)).not.toContain("locked initializing");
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
		expect(registrations(repo)).not.toContain("locked initializing");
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
		expect(registrations(repo)).not.toContain("locked initializing");
	});

	it("is reclaimed when only its locked registration is left", async () => {
		unfinishedCheckout();
		rmSync(wtPath, { recursive: true, force: true });

		await expect(createWorktree(project(repo.local), task())).resolves.toMatchObject({ branchName: OWN });
		expect(existsSync(join(wtPath, "app.ts"))).toBe(true);
	});
});

// The reported bug, end to end with real git: a slow checkout (a smudge filter that sleeps)
// is cancelled mid-way the way the lifecycle cancels it, then the task is started again.
describe.skipIf(process.platform === "win32")("cancelling a `git worktree add` mid-checkout", () => {
	function fileCount(): number {
		return existsSync(wtPath) ? readdirSync(wtPath).filter((name) => name.endsWith(".txt")).length : 0;
	}

	it("kills the checkout git spawned, and the next start reclaims what it left", async () => {
		for (let i = 0; i < FILES; i++) writeFileSync(join(repo.local, `f${i}.txt`), `${i}\n`);
		g("git add . && git commit -q -m files && git push -q origin main", repo.local);
		g('git config filter.slow.smudge "sleep 0.05; cat" && git config filter.slow.clean cat', repo.local);
		writeFileSync(join(repo.local, ".git", "info", "attributes"), "*.txt filter=slow\n");

		const preparing = withTaskPreparation(task().id, "test", () => createWorktree(project(repo.local), task()));
		await vi.waitFor(() => expect(fileCount()).toBeGreaterThanOrEqual(3), { timeout: 10_000, interval: 20 });

		// What the lifecycle's cancel does: kill each tracked process, the whole tree when it is marked as one.
		const { pids, treePids } = markTaskPreparationCancelled(task().id);
		const worktreeAdd = pids.filter((pid) => treePids.includes(pid));
		expect(worktreeAdd).toHaveLength(1);
		for (const pid of worktreeAdd) await killProcessTree(pid);
		await expect(preparing).rejects.toThrow(/Failed to create worktree/);

		// Killing `git worktree add` alone left its `git reset --hard` writing on as an orphan.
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
		expect(registrations(repo)).not.toContain("locked initializing");
	});
});
