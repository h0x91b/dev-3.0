/**
 * An Operations (virtual) task can attach a local git repo: reads (diff, branch
 * status) go to that repo, every write RPC stays rejected. Real git repos, real
 * `git.ts`; only the board and the agent hand-off are faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// No `git maintenance run --auto` child after every commit and fetch: nothing here reads it.
vi.hoisted(() => Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false" }));

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	updateTask: vi.fn(),
	updateTaskWith: vi.fn(),
	push: vi.fn(),
	deliverAgentPrompt: vi.fn(async (_task: unknown, _prompt: string) => ({ status: "delivered", reason: null })),
}));

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../paths", async (importOriginal) => {
	const { existsSync, mkdirSync, realpathSync, symlinkSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	// OPS_DIR behind a symlink, as when ~/.dev3.0 is one: git reports repo roots resolved.
	const real = `${realpathSync(tmpdir())}/dev3-ops-dir-test`;
	const opsDir = `${realpathSync(tmpdir())}/dev3-ops-dir-test-link`;
	mkdirSync(real, { recursive: true });
	if (!existsSync(opsDir)) symlinkSync(real, opsDir);
	return { ...(await importOriginal<typeof import("../../paths")>()), DEV3_HOME: "/tmp/dev3-test", OPS_DIR: opsDir };
});
vi.mock("../../spawn", async () => {
	const { createSpawnMock } = await import("../../__tests__/git-test-helpers");
	return createSpawnMock();
});
vi.mock("../shared", () => ({
	getPushMessage: () => mocks.push,
	isActive: (status: string) => ["in-progress", "user-questions", "review-by-ai", "review-by-user", "review-by-colleague"].includes(status),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../data", () => ({
	getProject: mocks.getProject,
	getTask: mocks.getTask,
	updateTask: mocks.updateTask,
	updateTaskWith: mocks.updateTaskWith,
}));
vi.mock("../../task-aux-panes", () => ({ openAuxPane: vi.fn(), auxPaneAlive: vi.fn(async () => false), auxPaneTitle: () => "Git" }));
vi.mock("../../github", () => ({ getGitHubShellExports: vi.fn(async () => []), findOpenPullRequest: vi.fn() }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(async () => ({})) }));
vi.mock("../../agent-prompt-delivery", () => ({ deliverAgentPrompt: mocks.deliverAgentPrompt }));
vi.mock("../../scheduled-message-scheduler", () => ({
	scheduleMessage: vi.fn(),
	cancelScheduledMessage: vi.fn(),
	sendScheduledMessageNow: vi.fn(),
}));
vi.mock("../../task-branch-sync", () => ({ syncTaskBranchName: vi.fn() }));
vi.mock("../../lifecycle/service", () => ({ lifecycleActorRuntime: vi.fn(() => ({})) }));
vi.mock("../../lifecycle/activities", () => ({
	PR_DETECTION_TIMEOUT_MS: 1000,
	dismissMergeCompletionPrompt: vi.fn(),
	listPendingMergeOffers: vi.fn(),
	persistProjectPrIdentities: vi.fn(),
	persistTaskPrIdentity: vi.fn(),
	prepareMergeCompletionPrompt: vi.fn(),
	refreshTaskPrStatus: vi.fn(),
	reportTaskPrStatus: vi.fn(),
}));
vi.mock("../../lifecycle/merge-fingerprint", () => ({ getMergeCompletionFingerprint: vi.fn() }));

import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, createTestRepo, g, type TestRepo } from "../../__tests__/git-test-helpers";
import { createOpsWorktree } from "../../git";
import { gitOperationHandlers as handlers } from "../git-operations";

const VPROJECT = { id: "vp1", kind: "virtual", path: "/tmp/dev3-test/ops/operations" } as any;

function vtask(overrides: Record<string, unknown> = {}) {
	return {
		id: "abcdef12-0000-0000-0000-000000000001",
		projectId: "vp1",
		status: "in-progress",
		worktreePath: "/tmp/dev3-test/ops/operations/abcdef12/work",
		...overrides,
	} as any;
}

let repo: TestRepo;
let root: string;
const scratch: string[] = [];

beforeEach(() => {
	vi.clearAllMocks();
	repo = createTestRepo();
	root = realpathSync(repo.local);
	mocks.getProject.mockResolvedValue(VPROJECT);
	mocks.getTask.mockResolvedValue(vtask());
	mocks.updateTask.mockImplementation(async (_p: unknown, _id: string, updates: Record<string, unknown>) => vtask(updates));
	// The locked read-modify-write: runs the mutator on the stored task, then records the write like `updateTask`.
	mocks.updateTaskWith.mockImplementation(async (project: unknown, id: string, mutator: (t: unknown) => { updates: Record<string, unknown>; result: unknown }) => {
		const { updates, result } = mutator(await mocks.getTask());
		return { task: await mocks.updateTask(project, id, updates), result };
	});
});

afterEach(() => {
	cleanup(repo);
	for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("setTaskAttachedRepo", () => {
	it("saves the repo root, pushes taskUpdated and tells an active task's agent once", async () => {
		await handlers.setTaskAttachedRepo({ taskId: "t", projectId: "vp1", path: root });
		expect(mocks.updateTask).toHaveBeenCalledWith(VPROJECT, expect.any(String), { attachedRepo: root, baseBranch: "main" });
		expect(mocks.push).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ projectId: "vp1" }));
		expect(mocks.deliverAgentPrompt).toHaveBeenCalledTimes(1);
		expect(String(mocks.deliverAgentPrompt.mock.calls[0][1])).toContain(`attached to this task: ${root}`);
	});

	it("rejects a repo that lives inside an Operations task folder, which is deleted with the task", async () => {
		const { OPS_DIR } = await import("../../paths");
		const inside = `${OPS_DIR}/slug/abcdef12/work/clone`;
		mkdirSync(inside, { recursive: true });
		g("git init -q", inside);

		await expect(handlers.setTaskAttachedRepo({ taskId: "t", projectId: "vp1", path: inside }))
			.rejects.toThrow(/another Operations task's folder/);
		expect(mocks.updateTask).not.toHaveBeenCalled();
		rmSync(`${OPS_DIR}/slug`, { recursive: true, force: true });
	});

	it("rejects at write time when a close started while the repo was being resolved", async () => {
		// The early check sees a healthy task; the locked write sees the teardown that began meanwhile.
		mocks.getTask.mockResolvedValueOnce(vtask());
		mocks.getTask.mockResolvedValue(vtask({ runtimeState: { runtime: "tearing-down" } }));
		await expect(handlers.setTaskAttachedRepo({ taskId: "t", projectId: "vp1", path: root })).rejects.toThrow(/being closed/);
		expect(mocks.updateTask).not.toHaveBeenCalled();
	});
});

describe("worktree mode", () => {
	let wt: string;
	const wtTask = (overrides: Record<string, unknown> = {}) => vtask({
		attachedRepo: root, opsWorktree: true, baseBranch: "main", branchName: "dev3/task-abcdef12", worktreePath: wt, ...overrides,
	});

	// Only the tests that read the worktree pay for creating it.
	const makeWorktree = () => createOpsWorktree(root, vtask(), wt, "main");
	beforeEach(() => {
		wt = join(repo.dir, "ops", "abcdef12", "work");
	});

	it("getUnsavedWork reports uncommitted and unpushed work of the worktree", async () => {
		await makeWorktree();
		writeFileSync(join(wt, "app.ts"), "const a = 100;\n");
		writeFileSync(join(wt, "feature.ts"), "export const x = 1;\n");
		g("git add feature.ts", wt);
		g('git -c user.email=t@t -c user.name=T commit -m feature', wt);
		mocks.getTask.mockResolvedValue(wtTask());

		const unsaved = await handlers.getUnsavedWork({ taskId: "t", projectId: "vp1" });

		expect(unsaved.insertions + unsaved.deletions).toBeGreaterThan(0);
		expect(unsaved.ahead).toBe(1);
		expect(unsaved.unpushed).not.toBe(0);
	});

	it("a vanished worktree is an error, never a clean status, for status and unsaved work alike", async () => {
		mocks.getTask.mockResolvedValue(wtTask({ worktreePath: "/tmp/dev3-gone-worktree" }));
		await expect(handlers.getBranchStatus({ taskId: "t", projectId: "vp1" })).rejects.toThrow(/Task worktree not found/);
		await expect(handlers.getUnsavedWork({ taskId: "t", projectId: "vp1" })).rejects.toThrow(/Task worktree not found/);
	});
});

describe("a repo inside the task's own managed folder", () => {
	let opsDir: string;
	let folder: string;
	const ownTask = (overrides: Record<string, unknown> = {}) => vtask({ worktreePath: folder, ...overrides });

	beforeEach(async () => {
		opsDir = (await import("../../paths")).OPS_DIR;
		folder = `${opsDir}/slug/abcdef12/work`;
		mkdirSync(folder, { recursive: true });
		mocks.getTask.mockResolvedValue(ownTask());
	});
	afterEach(() => rmSync(`${opsDir}/slug`, { recursive: true, force: true }));

	it("rejects a repo in another task's folder", async () => {
		const other = `${opsDir}/slug/99999999/work/clone`;
		mkdirSync(other, { recursive: true });
		g("git init -q", other);
		await expect(handlers.setTaskAttachedRepo({ taskId: "t", projectId: "vp1", path: other }))
			.rejects.toThrow(/another Operations task's folder/);
		expect(mocks.updateTask).not.toHaveBeenCalled();
	});

	it("getUnsavedWork fails, never says clean, for a symlink standing in for the attached path", async () => {
		const outside = `${repo.dir}/outside-wt`;
		await createOpsWorktree(root, vtask(), outside, "main");
		symlinkSync(outside, `${folder}/wt`);
		mocks.getTask.mockResolvedValue(ownTask({ attachedRepo: `${folder}/wt`, baseBranch: "main" }));

		await expect(handlers.getUnsavedWork({ taskId: "t", projectId: "vp1" })).rejects.toThrow(/not safely inside the task folder/);
	});

	it("getUnsavedWork rejects, never says clean, when git cannot classify the repo (broken main config)", async () => {
		const wt = `${folder}/wt`;
		await createOpsWorktree(root, vtask(), wt, "main");
		writeFileSync(join(wt, "app.ts"), "const a = 100;\n");
		mocks.getTask.mockResolvedValue(ownTask({ attachedRepo: wt, baseBranch: "main" }));
		const config = join(root, ".git", "config");
		const original = readFileSync(config, "utf-8");
		writeFileSync(config, "[core\n\tbroken = = =\n");
		try {
			await expect(handlers.getUnsavedWork({ taskId: "t", projectId: "vp1" })).rejects.toThrow(/Cannot tell whether/);
		} finally {
			writeFileSync(config, original);
		}
	});

	it("getUnsavedWork rejects when the task is attached to another repo than the one the caller will approve (A, B, A)", async () => {
		const a = `${folder}/wt-a`;
		await createOpsWorktree(root, vtask(), a, "main");
		// Live attachment is B: the caller holding A was never shown B's state.
		mocks.getTask.mockResolvedValue(ownTask({ attachedRepo: `${folder}/wt-b`, baseBranch: "main" }));
		await expect(handlers.getUnsavedWork({ taskId: "t", projectId: "vp1", expectedAttachedRepo: a })).rejects.toThrow(/changed since this dialog opened/);
		await expect(handlers.getUnsavedWork({ taskId: "t", projectId: "vp1", expectedAttachedRepo: null })).rejects.toThrow(/changed since this dialog opened/);

		mocks.getTask.mockResolvedValue(ownTask({ attachedRepo: a, baseBranch: "main" }));
		await expect(handlers.getUnsavedWork({ taskId: "t", projectId: "vp1", expectedAttachedRepo: a })).resolves.toBeDefined();
	});
});

