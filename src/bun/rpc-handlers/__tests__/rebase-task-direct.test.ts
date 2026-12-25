/**
 * Rebase runs git itself, in the task's worktree — no pane, no tmux, no script.
 *
 * A native coordinator owns no tmux session, so the old pane launch died with
 * "can't find pane: dev3-<task>" before git ever ran. These tests drive the real
 * handler against real throwaway repos (a `git init` plus a linked worktree, both
 * under a temp dir) and read the resulting git state, not a script.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.hoisted(() => Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false" }));

const mocks = vi.hoisted(() => ({
	getProject: vi.fn(),
	getTask: vi.fn(),
	openAuxPane: vi.fn(async () => {
		throw new Error("can't find pane: dev3-abcdef12");
	}),
}));

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../spawn", async () => {
	const { createSpawnMock } = await import("../../__tests__/git-test-helpers");
	return createSpawnMock();
});
vi.mock("../shared", () => ({
	getPushMessage: () => null,
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../data", () => ({ getProject: mocks.getProject, getTask: mocks.getTask, updateTask: vi.fn() }));
vi.mock("../../task-aux-panes", () => ({
	openAuxPane: mocks.openAuxPane,
	auxPaneAlive: vi.fn(async () => false),
	auxPaneTitle: () => "Git",
}));
vi.mock("../../github", () => ({ getGitHubShellExports: vi.fn(async () => []) }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(async () => ({})) }));
vi.mock("../../agent-prompt-delivery", () => ({ deliverAgentPrompt: vi.fn() }));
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

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { g, spawnedCommands } from "../../__tests__/git-test-helpers";
import { gitOperationHandlers } from "../git-operations";
import type { TaskRebaseOutcome } from "../../../shared/types";

let root: string;
let repo: string;
let wt: string;

const PROJECT_ID = "proj-1";
const TASK_ID = "abcdef12-0000-0000-0000-000000000042";

function commit(cwd: string, file: string, content: string, message: string): void {
	writeFileSync(join(cwd, file), content);
	g(`git add ${file}`, cwd);
	g(`git commit -q -m "${message}"`, cwd);
}

const head = (cwd: string) => g("git rev-parse HEAD", cwd).trim();
const rebase = () => gitOperationHandlers.rebaseTask({ taskId: TASK_ID, projectId: PROJECT_ID }) as Promise<TaskRebaseOutcome>;
const resolve = (action: "continue" | "abort", pausedRebase: string) =>
	gitOperationHandlers.resolveTaskRebase({ taskId: TASK_ID, projectId: PROJECT_ID, action, pausedRebase });

beforeEach(() => {
	vi.clearAllMocks();
	spawnedCommands.length = 0;
	root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-rebase-direct-")));
	repo = join(root, "repo");
	wt = join(root, "wt");
	g(`git init -q -b main "${repo}"`, root);
	g("git config user.email test@test.com", repo);
	g("git config user.name Test", repo);
	commit(repo, "shared.txt", "one\n", "initial");
	g(`git worktree add -q -b feat "${wt}"`, repo);
	commit(wt, "feature.txt", "feature\n", "feature work");
	mocks.getProject.mockResolvedValue({ id: PROJECT_ID, name: "p", path: repo, defaultBaseBranch: "main" });
	mocks.getTask.mockResolvedValue({ id: TASK_ID, title: "t", branchName: "feat", worktreePath: wt, terminalBackend: "native" });
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("a rebase that stops on a conflict", () => {
	beforeEach(() => {
		commit(wt, "shared.txt", "mine\n", "edit shared on feat");
		commit(repo, "shared.txt", "theirs\n", "edit shared on main");
	});

	it("abort puts the branch back exactly where it was", async () => {
		const original = head(wt);
		const paused = await rebase();
		if (paused.kind !== "paused") throw new Error("expected paused");

		const outcome = await resolve("abort", paused.pausedRebase);

		expect(outcome).toEqual({ kind: "aborted" });
		expect(head(wt)).toBe(original);
		expect(g("git status", wt)).not.toMatch(/rebase in progress/);
	});

	it("continue after the user resolved and staged finishes without opening an editor", async () => {
		// An editor that would hang forever if git ever reached for it.
		g("git config core.editor 'sleep 600'", repo);
		const paused = await rebase();
		if (paused.kind !== "paused") throw new Error("expected paused");
		writeFileSync(join(wt, "shared.txt"), "merged\n");
		g("git add shared.txt", wt);

		const outcome = await resolve("continue", paused.pausedRebase);

		expect(outcome).toEqual({ kind: "rebased" });
		expect(readFileSync(join(wt, "shared.txt"), "utf-8")).toBe("merged\n");
		expect(g("git rev-parse --abbrev-ref HEAD", wt).trim()).toBe("feat");
	}, 20_000);

	it("a stale popup cannot continue or abort a different paused rebase", async () => {
		const paused = await rebase();
		if (paused.kind !== "paused") throw new Error("expected paused");
		// The user aborts in a terminal and starts another rebase of their own.
		g("git rebase --abort", wt);
		const original = head(wt);
		commit(wt, "other.txt", "x\n", "more work");
		const afterWork = head(wt);
		expect(afterWork).not.toBe(original);
		try { g("git rebase main", wt); } catch { /* stops on the conflict */ }

		const outcome = await resolve("abort", paused.pausedRebase);

		expect(outcome).toEqual({ kind: "changed" });
		expect(g("git status", wt)).toMatch(/rebase in progress/);
	});
});

describe("a rebase git refuses to start", () => {
	it("leaves uncommitted work intact and no rebase in progress", async () => {
		commit(repo, "base.txt", "base\n", "base moved");
		writeFileSync(join(wt, "feature.txt"), "uncommitted edit\n");
		const original = head(wt);

		const outcome = await rebase();

		expect(outcome.kind).toBe("refused");
		if (outcome.kind === "refused") expect(outcome.output).toMatch(/unstaged changes|uncommitted|commit or stash/i);
		expect(readFileSync(join(wt, "feature.txt"), "utf-8")).toBe("uncommitted edit\n");
		expect(head(wt)).toBe(original);
		expect(g("git status", wt)).not.toMatch(/rebase in progress/);
		expect(g("git stash list", wt).trim()).toBe("");
	});
});

describe("double clicks", () => {
	it("runs one rebase, and the second request is refused instead of racing it", async () => {
		commit(repo, "base.txt", "base\n", "base moved");

		const results = await Promise.allSettled([rebase(), rebase()]);

		expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
		const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
		expect(String(rejected.reason)).toMatch(/already running/);
		const rebaseRuns = spawnedCommands.filter((cmd) => cmd.includes("rebase") && cmd[cmd.length - 1] === "main");
		expect(rebaseRuns).toHaveLength(1);
	});
});
