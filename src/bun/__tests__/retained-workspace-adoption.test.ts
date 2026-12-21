import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "fs";
import { join } from "path";
import type { Project, Task } from "../../shared/types";

const TEST_HOME = vi.hoisted(() => {
	Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false" });
	return `${process.env.DEV3_TEST_ROOT}/retained-workspace-adoption`;
});

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));
vi.mock("../backup-exclusion", () => ({ excludeFromBackups: vi.fn(async () => {}) }));
vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	return createSpawnMock();
});

import { _resetFetchState, createWorktree, WorkspaceReclaimRefusedError, TASK_WORKTREE_LOCK_REASON } from "../git";
import { cleanup, createTestRepo, g, type TestRepo } from "./git-test-helpers";

const TASK_ID = "e5e5e5e5-0000-0000-0000-000000000000";
const OWN = "dev3/task-e5e5e5e5";
const RENAMED = "fix/dev3-kept-work";

function project(path: string): Project {
	return { id: "p", name: "T", path, setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" };
}
function task(over: Partial<Task> = {}): Task {
	return {
		id: TASK_ID, seq: 1, projectId: "p", title: "t", description: "",
		status: "in-progress", baseBranch: "main", worktreePath: null, branchName: null, groupId: null,
		variantIndex: null, agentId: null, configId: null, createdAt: "", updatedAt: "", ...over,
	};
}

type KeptRun = { wt: string; tracked: string; status: string; head: string };

/** The agent's run the Cancel kept: branch renamed, tracked edits, one untracked file — then the card went back to To Do. */
async function keptRun(repo: TestRepo, over: Partial<Task> = {}, rename: string | null = RENAMED): Promise<KeptRun> {
	const first = await createWorktree(project(repo.local), task(over), over.existingBranch ?? undefined);
	const wt = first.worktreePath;
	if (rename) g(`git branch -m ${first.branchName} ${rename}`, wt);
	const tracked = g("git ls-files", wt).split("\n").find(Boolean)!;
	writeFileSync(join(wt, tracked), "edited by the agent\n");
	writeFileSync(join(wt, "untracked-notes.txt"), "agent notes\n");
	return { wt, tracked, status: g("git status --porcelain --untracked-files=all", wt), head: g("git rev-parse HEAD", wt).trim() };
}

function expectUntouched(kept: KeptRun): void {
	expect(readFileSync(join(kept.wt, kept.tracked), "utf8")).toBe("edited by the agent\n");
	expect(readFileSync(join(kept.wt, "untracked-notes.txt"), "utf8")).toBe("agent notes\n");
	expect(g("git status --porcelain --untracked-files=all", kept.wt)).toBe(kept.status);
	expect(g("git rev-parse HEAD", kept.wt).trim()).toBe(kept.head);
}

async function refusal(work: Promise<unknown>): Promise<WorkspaceReclaimRefusedError> {
	const error = await work.then(() => null, (err: unknown) => err);
	expect(error).toBeInstanceOf(WorkspaceReclaimRefusedError);
	return error as WorkspaceReclaimRefusedError;
}

let repo: TestRepo;
beforeEach(() => { _resetFetchState(); repo = createTestRepo(); });
afterEach(() => cleanup(repo));

describe("a To Do retry takes back the task's own folder a Cancel kept", () => {
	it("adopts it with its renamed branch, every edit and untracked file intact", async () => {
		const kept = await keptRun(repo);

		const retry = await createWorktree(project(repo.local), task());

		expect(retry).toEqual({ worktreePath: kept.wt, branchName: RENAMED, adopted: true });
		expectUntouched(kept);
		expect(g("git worktree list --porcelain", repo.local)).toContain(`locked ${TASK_WORKTREE_LOCK_REASON}`);
	});

	it("adopts it under the branch name the task created, when nobody renamed it", async () => {
		const kept = await keptRun(repo, {}, null);
		expect(await createWorktree(project(repo.local), task())).toEqual({ worktreePath: kept.wt, branchName: OWN, adopted: true });
		expectUntouched(kept);
	});

	it("follows a branch renamed twice back to the task's own name", async () => {
		const kept = await keptRun(repo);
		g(`git branch -m ${RENAMED} fix/dev3-second-name`, kept.wt);
		expect((await createWorktree(project(repo.local), task())).branchName).toBe("fix/dev3-second-name");
	});

	it("adopts on the Start-from-branch path: the fallback task branch built on that branch", async () => {
		// `main` is checked out in the project folder, so the first run fell back to dev3/task-* built on it.
		const kept = await keptRun(repo, { existingBranch: "main" });
		expect(await createWorktree(project(repo.local), task({ existingBranch: "main" }), "main"))
			.toEqual({ worktreePath: kept.wt, branchName: RENAMED, adopted: true });
		expectUntouched(kept);
	});

	it("leaves a kept folder with no work to the ordinary reclaim", async () => {
		const first = await createWorktree(project(repo.local), task());
		const retry = await createWorktree(project(repo.local), task());
		expect(retry).toEqual({ worktreePath: first.worktreePath, branchName: OWN });
	});
});

describe("fails closed, touching nothing, when the folder cannot be proven the task's own", () => {
	it("another branch checked out in it", async () => {
		const kept = await keptRun(repo);
		g("git checkout -q -b someone-elses-branch", kept.wt);
		const error = await refusal(createWorktree(project(repo.local), task()));
		expect(error.kind).toBe("dirty-dir");
		expect(error.message).toContain("dev3 did not take it back as this task's own checkout: its branch someone-elses-branch was neither created by this task nor renamed from dev3/task-e5e5e5e5");
		expect(error.message).toContain("Nothing was started or deleted");
		expect(readFileSync(join(kept.wt, "untracked-notes.txt"), "utf8")).toBe("agent notes\n");
	});

	it("a detached HEAD", async () => {
		const kept = await keptRun(repo);
		g("git checkout -q --detach", kept.wt);
		expect((await refusal(createWorktree(project(repo.local), task()))).message).toContain("detached HEAD");
		expect(readFileSync(join(kept.wt, "untracked-notes.txt"), "utf8")).toBe("agent notes\n");
	});

	it("a branch created from a base this task does not use", async () => {
		const kept = await keptRun(repo);
		const error = await refusal(createWorktree(project(repo.local), task({ baseBranch: "release" })));
		expect(error.message).toContain("was not created from this task's base (origin/release or release)");
		expectUntouched(kept);
	});

	it("a renamed branch whose history no longer shows where it came from", async () => {
		const kept = await keptRun(repo);
		g("git reflog expire --expire=now --all", repo.local);
		expect((await refusal(createWorktree(project(repo.local), task()))).message).toContain("neither created by this task nor renamed");
		expectUntouched(kept);
	});

	it("its branch also checked out somewhere else", async () => {
		const kept = await keptRun(repo);
		const other = join(repo.dir, "other-checkout");
		g(`git worktree add -q -f ${other} ${RENAMED}`, repo.local);
		expect((await refusal(createWorktree(project(repo.local), task()))).message).toContain(`its branch ${RENAMED} is also checked out at`);
		expectUntouched(kept);
	});

	it("a symbolic link where the folder should be", async () => {
		const kept = await keptRun(repo);
		const real = join(repo.dir, "moved-away");
		renameSync(kept.wt, real);
		symlinkSync(real, kept.wt);
		expect((await refusal(createWorktree(project(repo.local), task()))).message).toContain("it is a symbolic link");
		expect(readFileSync(join(real, "untracked-notes.txt"), "utf8")).toBe("agent notes\n");
	});

	it("a worktree of a different repository at the task's path", async () => {
		const first = await createWorktree(project(repo.local), task());
		g(`git worktree remove --force --force ${first.worktreePath} && git branch -D ${OWN}`, repo.local);
		const stranger = createTestRepo();
		try {
			g(`git worktree add -q -b ${OWN} ${first.worktreePath}`, stranger.local);
			writeFileSync(join(first.worktreePath, "untracked-notes.txt"), "agent notes\n");
			const error = await refusal(createWorktree(project(repo.local), task()));
			expect(error.message).toContain("not registered as a worktree of this project's repository");
			expect(existsSync(join(first.worktreePath, "untracked-notes.txt"))).toBe(true);
		} finally {
			cleanup(stranger);
		}
	});

	it("a task that runs someone else's code", async () => {
		const kept = await keptRun(repo, { foreignCode: true });
		expect((await refusal(createWorktree(project(repo.local), task({ foreignCode: true })))).message).toContain("someone else's code");
		expectUntouched(kept);
	});

	it("this task's terminal still running, or a probe that cannot tell", async () => {
		const kept = await keptRun(repo);
		for (const terminalAlive of [async () => true, async () => { throw new Error("probe failed"); }]) {
			const error = await refusal(createWorktree(project(repo.local), task(), undefined, undefined, { terminalAlive }));
			expect(error.kind).toBe("live-session");
			expect(error.message).toContain("did not start a second agent");
		}
		expectUntouched(kept);
		expect(await createWorktree(project(repo.local), task(), undefined, undefined, { terminalAlive: async () => false }))
			.toMatchObject({ branchName: RENAMED, adopted: true });
	});
});
