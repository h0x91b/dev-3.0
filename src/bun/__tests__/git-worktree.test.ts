import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => `${process.env.DEV3_TEST_ROOT}/git-worktree`);

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: TEST_HOME,
}));

vi.mock("../backup-exclusion", () => ({
	excludeFromBackups: vi.fn(async () => {}),
}));

vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	return createSpawnMock();
});

import { exceptFoldersRules } from "../../shared/left-out-folders";
import { removeWorktree, createWorktree, leftOutFolders, _resetFetchState, _setWorktreeAddRetryPolicy, getDefaultBranch, recoverStaleInitializingWorktrees, taskDir, lockTaskWorktree, TASK_WORKTREE_LOCK_REASON } from "../git";
import { createTestRepo, cleanup, makeTaskCommits, g, spawnedCommands, setSpawnOverride, type TestRepo } from "./git-test-helpers";

// ─── Shared factories ────────────────────────────────────────────────────────

function makeProject(path: string, defaultBaseBranch = "main"): Project {
	return {
		id: "proj-1",
		name: "Test",
		path,
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch,
		createdAt: new Date().toISOString(),
	};
}

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
		seq: 1,
		projectId: "proj-1",
		title: "Test task",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	};
}

// ─── removeWorktree ──────────────────────────────────────────────────────────

describe("removeWorktree", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("never removes the project folder itself, nor the branch it has checked out", async () => {
		g("git checkout -b dev3/task-aaaaaaaa", repo.local);
		const project = makeProject(repo.local);
		const task = makeTask({ worktreePath: repo.local, branchName: "dev3/task-aaaaaaaa" });

		const outcome = await removeWorktree(project, task);

		expect(outcome).toEqual({ deleted: [], kept: [] });
		expect(existsSync(repo.local)).toBe(true);
		expect(g("git branch --show-current", repo.local).trim()).toBe("dev3/task-aaaaaaaa");
	});

	it("removes worktree and deletes branch with original name", async () => {
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "dev3/task-aaaaaaaa",
		});

		await removeWorktree(project, task);

		expect(existsSync(wtPath)).toBe(false);
		const branches = g("git branch", repo.local);
		expect(branches).not.toContain("dev3/task-aaaaaaaa");
	});

	it("rejects when Git cannot remove a present worktree", async () => {
		const wtPath = join(repo.dir, "locked-worktree");
		g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);
		g(`git worktree lock "${wtPath}"`, repo.local);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "dev3/task-aaaaaaaa",
		});

		await expect(removeWorktree(project, task)).rejects.toThrow("Failed to remove worktree");
		expect(existsSync(wtPath)).toBe(true);
	});

	describe("git stops half way through deleting the checkout (h0x91b/dev-3.0#2269)", () => {
		// What `git worktree remove --force` leaves when a file appears while it
		// walks a large untracked tree: the `.git` link already deleted, the rest
		// still on disk, and "Directory not empty" on stderr.
		function interruptWorktreeRemove(wtPath: string): void {
			setSpawnOverride((cmd) => {
				const at = cmd.indexOf("worktree");
				if (cmd[0] !== "git" || at < 0 || cmd[at + 1] !== "remove") return undefined;
				rmSync(join(wtPath, ".git"), { force: true });
				return { exitCode: 255, stderr: `error: failed to delete '${wtPath}': Directory not empty\n` };
			});
		}

		function halfRemovableTask(id: string): { project: Project; task: Task; wtPath: string } {
			const project = makeProject(repo.local);
			const branchName = `dev3/task-${id.slice(0, 8)}`;
			const base = makeTask({ id, branchName });
			const wtPath = join(taskDir(project, base), "worktree");
			mkdirSync(taskDir(project, base), { recursive: true });
			g(`git worktree add -b ${branchName} "${wtPath}" main`, repo.local);
			mkdirSync(join(wtPath, ".venv", "lib"), { recursive: true });
			writeFileSync(join(wtPath, ".venv", "lib", "site.py"), "x");
			return { project, task: { ...base, worktreePath: wtPath }, wtPath };
		}

		afterEach(() => setSpawnOverride(null));

		it("finishes deleting the leftover tree and the branch", async () => {
			const { project, task, wtPath } = halfRemovableTask("12121212-3434-5656-7878-909090909090");
			interruptWorktreeRemove(wtPath);

			await removeWorktree(project, task);

			expect(existsSync(wtPath)).toBe(false);
			expect(g("git worktree list", repo.local)).not.toContain(wtPath);
			expect(g("git branch", repo.local)).not.toContain("dev3/task-12121212");
		});

		it("never deletes a half-removed folder outside dev3's task folders", async () => {
			const wtPath = join(repo.dir, "outside-worktree");
			g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);
			interruptWorktreeRemove(wtPath);

			const failure = await removeWorktree(makeProject(repo.local), makeTask({ worktreePath: wtPath, branchName: "dev3/task-aaaaaaaa" }))
				.catch((err: unknown) => err);

			expect((failure as Error).name).toBe("WorktreeHalfRemovedError");
			expect(existsSync(wtPath)).toBe(true);
		});
	});

	it("still rejects a locked worktree whose checkout is intact", async () => {
		// The `.git`-missing classification must not widen into "every validation
		// failure is a successful teardown".
		const wtPath = join(repo.dir, "locked-intact");
		g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);
		g(`git worktree lock "${wtPath}"`, repo.local);

		const project = makeProject(repo.local);
		const task = makeTask({ worktreePath: wtPath, branchName: "dev3/task-aaaaaaaa" });

		await expect(removeWorktree(project, task)).rejects.toThrow("Failed to remove worktree");
		expect(existsSync(wtPath)).toBe(true);
		expect(g("git branch", repo.local)).toContain("dev3/task-aaaaaaaa");
	});

	it("removes worktree and deletes RENAMED branch correctly", async () => {
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);
		g("git branch -m dev3/task-aaaaaaaa dev3/fix-critical-bug", wtPath);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "dev3/task-aaaaaaaa",
		});

		await removeWorktree(project, task);

		expect(existsSync(wtPath)).toBe(false);
		const branches = g("git branch", repo.local);
		expect(branches).not.toContain("dev3/fix-critical-bug");
		expect(branches).not.toContain("dev3/task-aaaaaaaa");
	});

	it("deletes a synced renamed branch under unique-kept when it holds no unique commits (#2278)", async () => {
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);
		g("git branch -m dev3/task-aaaaaaaa fix/dev3-unique-kept", wtPath);

		const project = makeProject(repo.local);
		const task = makeTask({ worktreePath: wtPath, branchName: "fix/dev3-unique-kept" });

		await removeWorktree(project, task, { branchPolicy: "unique-kept" });

		expect(g("git branch", repo.local)).not.toContain("fix/dev3-unique-kept");
	});

	it("preserves a branch renamed from ANOTHER task's dev3 branch", async () => {
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b dev3/task-bbbbbbbb "${wtPath}" main`, repo.local);
		g("git branch -m dev3/task-bbbbbbbb fix/dev3-not-mine", wtPath);

		const project = makeProject(repo.local);
		const task = makeTask({ worktreePath: wtPath, branchName: "fix/dev3-not-mine" });

		await removeWorktree(project, task);

		expect(g("git branch", repo.local)).toContain("fix/dev3-not-mine");
	});

	it("preserves a user branch the task was started on, even after an agent renamed it", async () => {
		g("git branch feature/brought-in", repo.local);
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add "${wtPath}" feature/brought-in`, repo.local);
		g("git branch -m feature/brought-in topic/user-renamed", wtPath);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "topic/user-renamed",
			existingBranch: "feature/brought-in",
		});

		await removeWorktree(project, task);

		expect(g("git branch", repo.local)).toContain("topic/user-renamed");
	});

	it("preserves user-owned branch (non-dev3) on removal", async () => {
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b feature/login "${wtPath}" main`, repo.local);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "feature/login",
			existingBranch: "feature/login",
		});

		await removeWorktree(project, task);

		expect(existsSync(wtPath)).toBe(false);
		const branches = g("git branch", repo.local);
		expect(branches).toContain("feature/login");
	});

	it("deletes variant branch (feature/login-v1) on removal", async () => {
		g("git branch feature/login", repo.local);

		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b feature/login-v1 "${wtPath}" feature/login`, repo.local);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "feature/login-v1",
			existingBranch: "feature/login",
		});

		await removeWorktree(project, task);

		expect(existsSync(wtPath)).toBe(false);
		const branches = g("git branch", repo.local);
		expect(branches).not.toContain("feature/login-v1");
		expect(branches).toContain("feature/login");
	});

	it("preserves a user branch an agent renamed to a name starting with it", async () => {
		g("git branch feature/x", repo.local);
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add "${wtPath}" feature/x`, repo.local);
		g("git branch -m feature/x feature/x-renamed", wtPath);

		const project = makeProject(repo.local);
		const task = makeTask({ worktreePath: wtPath, branchName: "feature/x-renamed", existingBranch: "feature/x", variantIndex: 1 });

		await removeWorktree(project, task);

		expect(g("git branch", repo.local)).toContain("feature/x-renamed");
	});

	it("preserves another variant's branch name", async () => {
		g("git branch feature/login", repo.local);
		const wtPath = join(repo.dir, "worktree");
		g(`git worktree add -b feature/login-v3 "${wtPath}" feature/login`, repo.local);

		const project = makeProject(repo.local);
		const task = makeTask({ worktreePath: wtPath, branchName: "feature/login-v3", existingBranch: "feature/login", variantIndex: 1 });

		await removeWorktree(project, task);

		expect(g("git branch", repo.local)).toContain("feature/login-v3");
	});

	it("still deletes the branch when worktree directory was already removed externally", async () => {
		// Regression: `git rev-parse --abbrev-ref HEAD` was being spawned with
		// cwd=task.worktreePath. When the directory was gone, Bun.spawn threw
		// ENOENT and the function aborted before deleting the branch. Result:
		// stale branch on disk, and the next attempt to revive the task from
		// completed/cancelled failed with "branch already exists".
		const wtPath = join(repo.dir, "worktree-removed-externally");
		g(`git worktree add -b dev3/task-aaaaaaaa "${wtPath}" main`, repo.local);

		// Simulate the directory being deleted out from under git (e.g. cleanup
		// script `rm -rf`, manual cleanup, or filesystem inconsistency).
		rmSync(wtPath, { recursive: true, force: true });
		expect(existsSync(wtPath)).toBe(false);

		const project = makeProject(repo.local);
		const task = makeTask({
			worktreePath: wtPath,
			branchName: "dev3/task-aaaaaaaa",
		});

		await removeWorktree(project, task);

		const branches = g("git branch", repo.local);
		expect(branches).not.toContain("dev3/task-aaaaaaaa");
	});
});

// ─── startup recovery ──────────────────────────────────────────────────────

describe("recoverStaleInitializingWorktrees", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("removes stale initializing entries without touching active managed worktrees", async () => {
		const project = makeProject(repo.local);
		const staleTask = makeTask({ id: "bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee" });
		const activeTask = makeTask({ id: "cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee" });
		const stalePath = join(taskDir(project, staleTask), "worktree");
		const activePath = join(taskDir(project, activeTask), "worktree");
		mkdirSync(join(stalePath, ".."), { recursive: true });
		mkdirSync(join(activePath, ".."), { recursive: true });
		g(`git worktree add --lock --reason initializing -b dev3/task-bbbbbbbb "${stalePath}" main`, repo.local);
		g(`git worktree add --lock --reason initializing -b dev3/task-cccccccc "${activePath}" main`, repo.local);
		const registeredStalePath = realpathSync(stalePath);
		const registeredActivePath = realpathSync(activePath);
		rmSync(stalePath, { recursive: true, force: true });

		const recovered = await recoverStaleInitializingWorktrees(project, new Set([activePath]));

		expect(recovered).toEqual([registeredStalePath]);
		expect(existsSync(stalePath)).toBe(false);
		expect(existsSync(activePath)).toBe(true);
		const registrations = g("git worktree list --porcelain", repo.local);
		expect(registrations).not.toContain(`worktree ${registeredStalePath}`);
		expect(registrations).toContain(`worktree ${registeredActivePath}`);
	});
});

describe("in-project task dirs", () => {
	let repo: TestRepo;

	beforeEach(() => {
		repo = createTestRepo();
	});

	afterEach(() => {
		cleanup(repo);
	});

	it("puts a stamped task's dir under <project>/.dev3/worktrees and keeps it out of git", async () => {
		const project = { ...makeProject(repo.local), storageRoot: "project" as const };
		const task = makeTask({ taskDirLocation: "project" });

		const { worktreePath } = await createWorktree(project, task);

		expect(worktreePath).toBe(`${repo.local}/.dev3/worktrees/aaaaaaaa/worktree`);
		expect(existsSync(worktreePath)).toBe(true);
		expect(readFileSync(`${repo.local}/.dev3/worktrees/.gitignore`, "utf-8")).toBe("*\n");
		expect(readFileSync(`${repo.local}/.dev3/data/.gitignore`, "utf-8")).toBe("*\n");
		expect(g("git status --porcelain", repo.local)).toBe("");
	});
});

// ─── createWorktree ──────────────────────────────────────────────────────────

describe("createWorktree", () => {
	let repo: TestRepo;

	beforeEach(() => {
		_resetFetchState();
		repo = createTestRepo();
	});

	afterEach(() => cleanup(repo));

	it("creates worktree from existing branch that is not checked out", async () => {
		g("git checkout -b feature/available", repo.local);
		makeTaskCommits(repo.local);
		g("git checkout main", repo.local);

		const project = makeProject(repo.local);
		const task = makeTask();

		const result = await createWorktree(project, task, "feature/available");

		expect(existsSync(result.worktreePath)).toBe(true);
		expect(result.branchName).toBe("feature/available");

		g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
	});

	it("falls back to task branch when existing branch is already checked out", async () => {
		const project = makeProject(repo.local);
		const task = makeTask();

		const result = await createWorktree(project, task, "main");

		expect(existsSync(result.worktreePath)).toBe(true);
		expect(result.branchName).toBe("dev3/task-aaaaaaaa");

		const mainContent = readFileSync(join(repo.local, "app.ts"), "utf-8");
		const wtContent = readFileSync(join(result.worktreePath, "app.ts"), "utf-8");
		expect(wtContent).toBe(mainContent);

		g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
		g("git branch -D dev3/task-aaaaaaaa", repo.local);
	});

	it("creates worktree from remote branch", async () => {
		g("git checkout -b feature/remote-only", repo.local);
		makeTaskCommits(repo.local);
		g("git push origin feature/remote-only", repo.local);
		g("git checkout main", repo.local);
		g("git branch -D feature/remote-only", repo.local);

		const project = makeProject(repo.local);
		const task = makeTask();

		const result = await createWorktree(project, task, "origin/feature/remote-only");

		expect(existsSync(result.worktreePath)).toBe(true);
		expect(result.branchName).toBe("feature/remote-only");

		g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
	});

	it("creates default task branch when no existing branch specified", async () => {
		const project = makeProject(repo.local);
		const task = makeTask();

		const result = await createWorktree(project, task);

		expect(existsSync(result.worktreePath)).toBe(true);
		expect(result.branchName).toBe("dev3/task-aaaaaaaa");

		g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
		g("git branch -D dev3/task-aaaaaaaa", repo.local);
	});

	it("creates worktree from latest origin/main even when local main is stale", async () => {
		const project = makeProject(repo.local);

		const otherClone = join(repo.dir, "other");
		g(`git clone "${join(repo.dir, "origin.git")}" "${otherClone}"`, repo.dir);
		g("git config user.email test@test.com", otherClone);
		g("git config user.name Test", otherClone);
		g("git checkout main", otherClone);
		writeFileSync(join(otherClone, "new-file.ts"), "export const x = 42;\n");
		g("git add new-file.ts", otherClone);
		g('git commit -m "new commit on main"', otherClone);
		g("git push origin main", otherClone);

		const localMainHas = g("git log --oneline main", repo.local);
		expect(localMainHas).not.toContain("new commit on main");

		const task = makeTask({ id: "bbbbbbbb-cccc-dddd-eeee-ffffffffffff" });
		const result = await createWorktree(project, task);

		expect(existsSync(result.worktreePath)).toBe(true);
		expect(existsSync(join(result.worktreePath, "new-file.ts"))).toBe(true);

		g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
		g("git branch -D dev3/task-bbbbbbbb", repo.local);
		rmSync(otherClone, { recursive: true, force: true });
	});

	// Launches starting together race for .git/config.lock while writing the new
	// branch's upstream config; the loser exits after the branch already exists.
	describe("transient git contention", () => {
		const addsSince = (before: number) => spawnedCommands
			.slice(before)
			.filter((cmd) => cmd.join(" ").includes("worktree add"));
		const branchDeletesSince = (before: number, branch: string) => spawnedCommands
			.slice(before)
			.filter((cmd) => cmd.join(" ").includes(`branch -D ${branch}`));

		// git >= 2.56 itself waits up to core.configLockTimeout (1s) on a held config.lock,
		// so every attempt cost seconds and the cap test outran the test timeout on those
		// runners. Pinned to 0, these tests exercise dev3's retry loop on every git version.
		beforeEach(() => {
			_setWorktreeAddRetryPolicy({ baseDelayMs: 40, maxDelayMs: 80 });
			vi.stubEnv("GIT_CONFIG_COUNT", "1");
			vi.stubEnv("GIT_CONFIG_KEY_0", "core.configLockTimeout");
			vi.stubEnv("GIT_CONFIG_VALUE_0", "0");
		});
		afterEach(() => {
			_setWorktreeAddRetryPolicy();
			vi.unstubAllEnvs();
		});

		it("retries through .git/config lock contention held by another git process", async () => {
			const project = makeProject(repo.local);
			const task = makeTask({ id: "abababab-cdcd-efef-0101-232323232323" });
			const lockPath = join(repo.local, ".git", "config.lock");
			writeFileSync(lockPath, "");
			const before = spawnedCommands.length;
			// Released only once the first attempt has provably failed — the retry's
			// `branch -D` of the leftover branch is what proves it. A timer here would
			// let the lock expire before git ever reached the config write.
			// Once only: a second rmSync would delete git's own config.lock mid-write.
			const release = setInterval(() => {
				if (branchDeletesSince(before, "dev3/task-abababab").length > 0) {
					clearInterval(release);
					rmSync(lockPath, { force: true });
				}
			}, 5);

			try {
				const result = await createWorktree(project, task);
				expect(existsSync(result.worktreePath)).toBe(true);
				expect(result.branchName).toBe("dev3/task-abababab");
				expect(addsSince(before).length).toBeGreaterThanOrEqual(2);
				expect(g("git config branch.dev3/task-abababab.merge", repo.local).trim()).toBe("refs/heads/main");
				g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
				g("git branch -D dev3/task-abababab", repo.local);
			} finally {
				clearInterval(release);
				rmSync(lockPath, { force: true });
			}
		});

		// Every worktree-listing git command dies on a sibling whose metadata dir
		// exists but whose commondir is still empty — a sibling `worktree add` mid-way.
		it("retries past a sibling worktree that is still initializing, without touching it", async () => {
			const project = makeProject(repo.local);
			const task = makeTask({ id: "dededede-cdcd-efef-0101-232323232323" });
			const sibling = join(repo.local, ".git", "worktrees", "sibling-in-flight");
			mkdirSync(sibling, { recursive: true });
			writeFileSync(join(sibling, "locked"), "initializing");
			writeFileSync(join(sibling, "gitdir"), `${join(repo.dir, "sibling-in-flight")}/.git\n`);
			writeFileSync(join(sibling, "commondir"), "");
			const before = spawnedCommands.length;
			const finishSibling = setInterval(() => {
				if (addsSince(before).length > 0 && branchDeletesSince(before, "dev3/task-dededede").length > 0) {
					clearInterval(finishSibling);
					writeFileSync(join(sibling, "commondir"), "../..\n");
				}
			}, 5);

			try {
				const result = await createWorktree(project, task);
				expect(existsSync(result.worktreePath)).toBe(true);
				expect(addsSince(before).length).toBeGreaterThanOrEqual(2);
				expect(readFileSync(join(sibling, "locked"), "utf-8")).toBe("initializing");
				g(`git worktree remove --force --force "${result.worktreePath}"`, repo.local);
				g("git branch -D dev3/task-dededede", repo.local);
			} finally {
				clearInterval(finishSibling);
				rmSync(sibling, { recursive: true, force: true });
			}
		});
	});
});

// ─── createWorktree edge cases (no remote, wrong baseBranch) ────────────────

interface LocalOnlyRepo {
	dir: string;
	local: string;
}

function createLocalOnlyRepo(branchName = "main"): LocalOnlyRepo {
	const dir = mkdtempSync(join(tmpdir(), "dev3-local-only-"));
	const local = join(dir, "repo");
	g(`git init "${local}"`, dir);
	g("git config user.email test@test.com", local);
	g("git config user.name Test", local);
	writeFileSync(join(local, "file.txt"), "hello\n");
	g("git add file.txt", local);
	g('git commit -m "initial"', local);
	if (branchName !== "master") {
		g(`git branch -M ${branchName}`, local);
	}
	return { dir, local };
}

function createEmptyRepo(): LocalOnlyRepo {
	const dir = mkdtempSync(join(tmpdir(), "dev3-empty-"));
	const local = join(dir, "repo");
	g(`git init "${local}"`, dir);
	g("git config user.email test@test.com", local);
	g("git config user.name Test", local);
	return { dir, local };
}

function cleanupLocal(r: LocalOnlyRepo): void {
	rmSync(r.dir, { recursive: true, force: true });
}

describe("createWorktree edge cases", () => {
	beforeEach(() => {
		_resetFetchState();
	});

	it("throws descriptive error when base branch does not exist (the #213 bug)", async () => {
		const r = createLocalOnlyRepo("develop");
		try {
			const project = makeProject(r.local, "master");
			const task = makeTask({
				id: "11111111-2222-3333-4444-555555555555",
				baseBranch: "master",
			});

			await expect(createWorktree(project, task)).rejects.toThrow(
				'Branch "master" does not exist',
			);
		} finally {
			cleanupLocal(r);
		}
	});

	it("throws a clear empty-repo error when repo has no commits at all", async () => {
		const r = createEmptyRepo();
		try {
			const project = makeProject(r.local);
			const task = makeTask({
				id: "33333333-4444-5555-6666-777777777777",
			});

			// Empty repos get an empty-repo-specific message (create an initial
			// commit), not the generic "branch does not exist" guidance which
			// misleads the user into changing their base-branch setting.
			await expect(createWorktree(project, task)).rejects.toThrow(
				/no commits yet/i,
			);
		} finally {
			cleanupLocal(r);
		}
	});

	it("self-heals a stale dev3/task-* branch left behind from a failed cleanup", async () => {
		// Regression: when a previous move-to-completed failed to delete the
		// branch (e.g. because the worktree dir was gone, so removeWorktree
		// aborted), the next revive of the same task from completed/cancelled
		// was failing with "a branch named '...' already exists".
		const r = createLocalOnlyRepo("main");
		try {
			const project = makeProject(r.local);
			const task = makeTask({ id: "44444444-5555-6666-7777-888888888888" });

			// Pre-create the stale branch as if a prior cleanup had left it behind.
			g("git branch dev3/task-44444444 main", r.local);

			const result = await createWorktree(project, task);
			expect(existsSync(result.worktreePath)).toBe(true);
			expect(result.branchName).toBe("dev3/task-44444444");
		} finally {
			cleanupLocal(r);
		}
	});

	it("self-heals a stale worktree directory left behind from a failed cleanup", async () => {
		const r = createLocalOnlyRepo("main");
		try {
			const project = makeProject(r.local);
			const task = makeTask({ id: "55555555-6666-7777-8888-999999999999" });

			// Pre-create the worktree at the path createWorktree will pick, then
			// detach it so the path is "stale" (directory present, branch removed).
			const stalePath = join(TEST_HOME, "worktrees", "tmp-repo", "55555555", "worktree");
			mkdirSync(stalePath, { recursive: true });
			writeFileSync(join(stalePath, "leftover.txt"), "leftover\n");

			const result = await createWorktree(project, task);
			expect(existsSync(result.worktreePath)).toBe(true);
			expect(result.branchName).toBe("dev3/task-55555555");
			// The leftover file should be gone — the directory was reclaimed.
			expect(existsSync(join(result.worktreePath, "leftover.txt"))).toBe(false);
		} finally {
			cleanupLocal(r);
		}
	});
});

// ─── isGitRepo ──────────────────────────────────────────────────────────────

// ─── getDefaultBranch ───────────────────────────────────────────────────────

describe("getDefaultBranch", () => {
	it("detects 'main' from origin/HEAD in a cloned repo", async () => {
		const repo = createTestRepo();
		try {
			const branch = await getDefaultBranch(repo.local);
			expect(branch).toBe("main");
		} finally {
			cleanup(repo);
		}
	});

	it("falls back to local 'main' when no remote exists", async () => {
		const r = createLocalOnlyRepo("main");
		try {
			const branch = await getDefaultBranch(r.local);
			expect(branch).toBe("main");
		} finally {
			cleanupLocal(r);
		}
	});
});

// ─── Worktree File Filter ────────────────────────────────────────────────────

describe("a worktree made with the file filter", () => {
	let repo: TestRepo;
	const options = { filterRulesAt: async () => ({ cone: true, patterns: [".dev3", "apps/web"] }) };

	beforeEach(() => {
		_resetFetchState();
		repo = createTestRepo();
		for (const file of ["apps/web/a.ts", "apps/api/b.ts", "big/data.txt"]) {
			mkdirSync(join(repo.local, file, ".."), { recursive: true });
			writeFileSync(join(repo.local, file), "1\n");
		}
		g("git add . && git commit -q -m folders && git push -q origin main && git branch feature && git push -q origin feature:remote-only", repo.local);
	});
	afterEach(() => cleanup(repo));

	it.each([
		["a new branch", undefined, undefined],
		["an existing branch", "feature", undefined],
		["a branch only the remote has", "origin/remote-only", undefined],
		["a branch checked out elsewhere", "main", undefined],
		["a variant", "feature", "feature-v1"],
	])("never writes the other folders and never commits them away: %s", async (_, existing, variant) => {
		// Every file git writes goes through this filter, so its log is what reached the disk.
		const log = join(repo.dir, "written.log");
		g(`git config filter.log.smudge "echo %f >> '${log.replaceAll("\\", "/")}'; cat"`, repo.local);
		writeFileSync(join(repo.local, ".git", "info", "attributes"), "* filter=log\n");
		g("git fetch -q", repo.local);

		const { worktreePath: wt } = await createWorktree(makeProject(repo.local), makeTask(), existing, variant, options);

		expect(readFileSync(log, "utf-8").trim().split("\n").sort()).toEqual(["app.ts", "apps/web/a.ts"]);
		expect(g("git status --porcelain", wt)).toBe("");
		expect(g("git worktree list --porcelain", repo.local)).toContain(`locked ${TASK_WORKTREE_LOCK_REASON}`);
		expect(await leftOutFolders(wt)).toContain("not deleted: big, apps/api.");

		// The agent works while main changes the folder this worktree does not have.
		writeFileSync(join(wt, "apps/web/a.ts"), "2\n");
		g("git add -A && git commit -q -m work", wt);
		expect(g("git show --name-status --format= HEAD", wt).trim()).toBe("M\tapps/web/a.ts");
		writeFileSync(join(repo.local, "big/data.txt"), "2\n");
		g("git commit -q -am data", repo.local);
		g("git rebase -q main", wt);
		expect(g("git diff --name-status main HEAD", wt).trim()).toBe("M\tapps/web/a.ts");
		expect(g("git status --porcelain", wt)).toBe("");
		expect(existsSync(join(wt, "big"))).toBe(false);
	});

	it("leaves out only the excluded folders, takes a folder added later, and says what is missing until it is brought back", async () => {
		const except = { filterRulesAt: async () => exceptFoldersRules(["big", "apps/a[p]i", "gone"], [".dev3"]) };
		mkdirSync(join(repo.local, "apps/a[p]i"));
		writeFileSync(join(repo.local, "apps/a[p]i/c.ts"), "1\n");
		g("git add . && git commit -q -m bracket && git push -q origin main", repo.local);

		const { worktreePath: wt } = await createWorktree(makeProject(repo.local), makeTask(), undefined, undefined, except);

		const onDisk = (path: string) => existsSync(join(wt, path));
		expect(["app.ts", "apps/web/a.ts", "apps/api/b.ts", "apps/a[p]i", "big"].map(onDisk)).toEqual([true, true, true, false, false]);
		expect(await leftOutFolders(wt)).toContain("not deleted: apps/a[p]i, big.");
		writeFileSync(join(wt, "app.ts"), "2\n");
		g("git add -A && git commit -q -m work", wt);
		expect(g("git show --name-status --format= HEAD", wt).trim()).toBe("M\tapp.ts");

		mkdirSync(join(repo.local, "fresh"));
		writeFileSync(join(repo.local, "fresh/d.ts"), "1\n");
		g("git add . && git commit -q -m fresh", repo.local);
		g("git rebase -q main", wt);
		expect([onDisk("fresh/d.ts"), onDisk("big")]).toEqual([true, false]);

		g("git sparse-checkout add big", wt);
		expect(onDisk("big/data.txt")).toBe(true);
		expect(await leftOutFolders(wt)).toContain("not deleted: apps/a[p]i.");
	});
});

// ─── open task worktree lock (h0x91b/dev-3.0#2552) ──────────────────────────

describe("an open task's worktree is locked against stray removal (h0x91b/dev-3.0#2552)", () => {
	let repo: TestRepo;

	beforeEach(() => {
		_resetFetchState();
		repo = createTestRepo();
	});

	afterEach(() => cleanup(repo));

	function tryGit(cmd: string, cwd: string): { ok: boolean; output: string } {
		try {
			return { ok: true, output: g(cmd, cwd) };
		} catch (err) {
			return { ok: false, output: String((err as { stderr?: string }).stderr ?? err) };
		}
	}

	it("survives the cleanup an agent in another task runs after `gh pr merge --delete-branch`", async () => {
		const project = makeProject(repo.local);
		const { worktreePath, branchName } = await createWorktree(project, makeTask());

		// gh's own local delete fails here, and names this worktree in its error.
		expect(tryGit(`git branch -D ${branchName}`, repo.local).ok).toBe(false);
		// What used to empty the open task's folder.
		const removal = tryGit(`git worktree remove --force "${worktreePath}"`, repo.local);
		expect(removal.ok).toBe(false);
		expect(removal.output).toContain(TASK_WORKTREE_LOCK_REASON);
		rmSync(join(worktreePath, ".git"), { force: true });
		g("git worktree prune", repo.local);

		expect(g("git worktree list --porcelain", repo.local)).toContain(`locked ${TASK_WORKTREE_LOCK_REASON}`);
		expect(existsSync(join(worktreePath, "app.ts"))).toBe(true);
		expect(g("git branch", repo.local)).toContain(branchName);
	});

	it("still lets the sanctioned teardown remove the locked worktree and its branch", async () => {
		const project = makeProject(repo.local);
		const task = makeTask();
		const created = await createWorktree(project, task);

		await removeWorktree(project, { ...task, ...created });

		expect(existsSync(created.worktreePath)).toBe(false);
		expect(g("git worktree list --porcelain", repo.local)).not.toContain(created.worktreePath);
		expect(g("git branch", repo.local)).not.toContain(created.branchName);
	});

	it("never locks the project folder, and leaves someone else's lock alone", async () => {
		const project = makeProject(repo.local);
		expect(await lockTaskWorktree(project, repo.local)).toBe(false);
		expect(g("git worktree list --porcelain", repo.local)).not.toContain("locked");

		const created = await createWorktree(project, makeTask());
		g(`git worktree unlock "${created.worktreePath}"`, repo.local);
		g(`git worktree lock --reason "on a removable disk" "${created.worktreePath}"`, repo.local);

		expect(await lockTaskWorktree(project, created.worktreePath)).toBe(false);
		expect(g("git worktree list --porcelain", repo.local)).toContain("locked on a removable disk");
		g(`git worktree remove --force --force "${created.worktreePath}"`, repo.local);
	});
});
