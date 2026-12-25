import { setOwnHarnessEnabled } from "../harness-visibility";
import { harnessSenderEnv } from "../harness-sender";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import { PR_WATCH_NO_ACCESS_PREFIX, PR_WATCH_NO_PR_PREFIX, PR_WATCH_PR_FINISHED_PREFIX, type PrWatch } from "../../shared/pr-watch";

const runtime = vi.hoisted(() => ({ prNextDue: 123 as number | undefined }));
vi.mock("../data", () => ({ getProject: vi.fn(), loadTasks: vi.fn(), loadProjects: vi.fn(async () => []), loadVirtualProjects: vi.fn(async () => []) }));
vi.mock("../git", () => ({ getCurrentBranch: vi.fn(), getHeadSha: vi.fn(), getRemoteBranchTips: vi.fn() }));
vi.mock("../github", () => ({ runGitHub: vi.fn(), findOpenPullRequest: vi.fn(), readTaskPullRequest: vi.fn() }));
vi.mock("../lifecycle/activities", () => ({ persistTaskPrIdentity: vi.fn() }));
vi.mock("../lifecycle/service", () => ({ lifecycleActorRuntime: () => runtime }));
vi.mock("../scheduled-message-author", () => ({ captureSenderAgent: vi.fn() }));
vi.mock("../pr-watch-runner", () => ({ addPrWatch: vi.fn(), clearPrWatches: vi.fn(async () => 2) }));

import * as data from "../data";
import * as git from "../git";
import * as github from "../github";
import { GitHubTimeoutError, PullRequestMissingError, RepositoryAccessError } from "../github-read-errors";
import { persistTaskPrIdentity } from "../lifecycle/activities";
import { addPrWatch, clearPrWatches } from "../pr-watch-runner";
import { captureSenderAgent } from "../scheduled-message-author";
import { PR_WATCH_GH_TIMEOUT_MS, prWatchHandlers } from "../cli-socket/pr-watch-commands";

const project = { id: "p1" } as Project;
const HEAD = "a".repeat(40);
let task: Task;

const FORK_HEAD = "f".repeat(40);

/** What `readTaskPullRequest` answers for PR `number` read by number. */
function prByNumber(number: number, overrides: Record<string, unknown> = {}) {
	return {
		isGitHub: true, checkedAt: 1,
		pr: { number, url: `https://github.com/a/b/pull/${number}`, state: "OPEN", headRefName: "contrib/fix", headRefOid: FORK_HEAD, ...overrides },
	} as unknown as Awaited<ReturnType<typeof github.readTaskPullRequest>>;
}

const add = (extra: Record<string, unknown> = {}) =>
	prWatchHandlers["pr.watch.add"]({ taskId: "t1", projectId: "p1", until: "ci", ...extra });

beforeEach(() => {
	vi.resetAllMocks();
	runtime.prNextDue = 123;
	task = { id: "t1", seq: 1, status: "in-progress", worktreePath: "/wt", branchName: "feat/x", prNumber: null, prUrl: null } as unknown as Task;
	vi.mocked(data.getProject).mockResolvedValue(project);
	vi.mocked(data.loadTasks).mockImplementation(async () => [task]);
	vi.mocked(git.getCurrentBranch).mockResolvedValue("feat/x");
	vi.mocked(git.getHeadSha).mockResolvedValue(HEAD);
	vi.mocked(git.getRemoteBranchTips).mockResolvedValue({ tips: [], ambiguous: false });
	vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 7, url: "https://github.com/a/b/pull/7", title: null, author: null }, isGitHub: true });
});

describe("pr.watch.add", () => {
	it("records the subscribing chat independently of the primary pane without persisting proof", async ({ onTestFinished }) => {
		setOwnHarnessEnabled(true);
		onTestFinished(() => setOwnHarnessEnabled(false));
		const id = crypto.randomUUID();
		task.harnessChats = [{ id, configId: "c", accountId: "a", accountLabel: "A" }];
		const sourceChatProof = harnessSenderEnv(task.id, id).DEV3_CHAT_PROOF;
		await add({ sourceTaskId: task.id, sourceChatId: id, sourceChatProof });
		expect(captureSenderAgent).not.toHaveBeenCalled();
		const watch = vi.mocked(addPrWatch).mock.calls[0][2];
		expect(watch.chatId).toEqual(id);
		expect(JSON.stringify(watch)).not.toContain(sourceChatProof);
	});

	it("looks up the open PR of the branch, records its identity and stores the watch at the local HEAD and remote tip", async () => {
		vi.mocked(git.getRemoteBranchTips).mockResolvedValue({ tips: ["9".repeat(40)], ambiguous: false });
		const res = await add();

		expect(persistTaskPrIdentity).toHaveBeenCalledWith(project, task, 7, "https://github.com/a/b/pull/7");
		expect(git.getRemoteBranchTips).toHaveBeenCalledWith("/wt", "feat/x");
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ until: "ci", prNumber: 7, headSha: HEAD, tipsAtSubscribe: ["9".repeat(40)] });
		expect(res).toMatchObject({ prNumber: 7, until: "ci" });
		// The poll schedule is reset so the next tick checks the PR.
		expect(runtime.prNextDue).toBeUndefined();
	});

	it("stores `ci,merged` as a ci watch flagged alsoMerged and answers with the request label", async () => {
		const res = await add({ until: "ci,merged" });

		const stored = vi.mocked(addPrWatch).mock.calls[0][2];
		expect(stored).toMatchObject({ until: "ci", alsoMerged: true, prNumber: 7 });
		expect(res).toMatchObject({ until: "ci,merged" });
	});

	it("stores plain ci and merged without the flag", async () => {
		await add({ until: "ci" });
		await add({ until: "merged" });
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).not.toHaveProperty("alsoMerged");
		expect(vi.mocked(addPrWatch).mock.calls[1][2]).toMatchObject({ until: "merged" });
		expect(vi.mocked(addPrWatch).mock.calls[1][2]).not.toHaveProperty("alsoMerged");
	});

	it("rejects an unknown until before any other work", async () => {
		for (const until of ["review", "merged,ci", undefined]) {
			await expect(add({ until }), String(until)).rejects.toThrow("--until takes ci, merged or ci,merged.");
		}
		expect(data.getProject).not.toHaveBeenCalled();
		expect(github.findOpenPullRequest).not.toHaveBeenCalled();
		expect(github.readTaskPullRequest).not.toHaveBeenCalled();
		expect(addPrWatch).not.toHaveBeenCalled();
	});

	it("rejects every Operations task, worktree mode included, instead of storing a watch that never fires", async () => {
		vi.mocked(data.getProject).mockResolvedValue({ id: "p1", kind: "virtual" } as Project);
		task = { ...task, attachedRepo: "/repo", opsWorktree: true } as Task;

		await expect(add()).rejects.toThrow("PR watch is not available for Operations tasks yet — check the PR with gh.");
		expect(addPrWatch).not.toHaveBeenCalled();
	});

	it("prefers the open PR of the branch over a stale one recorded on the task", async () => {
		task = { ...task, prNumber: 5, prUrl: "https://github.com/a/b/pull/5" } as Task;
		await add();
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ prNumber: 7 });
		expect(persistTaskPrIdentity).toHaveBeenCalledWith(project, task, 7, "https://github.com/a/b/pull/7");
	});

	it("treats --pr of the branch's own open PR exactly like no --pr", async () => {
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(7, { headRefName: "feat/x", headRefOid: "9".repeat(40) }));
		vi.mocked(git.getRemoteBranchTips).mockResolvedValue({ tips: ["9".repeat(40)], ambiguous: false });

		await add({ prNumber: 7 });

		const stored = vi.mocked(addPrWatch).mock.calls[0][2];
		expect(stored).toMatchObject({ prNumber: 7, headSha: HEAD, tipsAtSubscribe: ["9".repeat(40)] });
		expect(stored).not.toHaveProperty("pinned");
		expect(persistTaskPrIdentity).toHaveBeenCalledWith(project, task, 7, "https://github.com/a/b/pull/7");
	});

	it("pins --pr of another PR of the repository to its number, at GitHub's head, without adopting it, bound to the calling agent", async () => {
		const author = { paneId: "%3", sessionId: null, paneToken: "t", agentProcess: "9@x" };
		vi.mocked(captureSenderAgent).mockResolvedValue({ ok: true, author });
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(2111));

		const res = await add({ prNumber: 2111, until: "merged", sourceTaskId: "t1", sourcePaneId: "%3", sourcePid: 99 });

		expect(vi.mocked(github.readTaskPullRequest).mock.calls[0].slice(1)).toEqual(["/wt", "", 2111, { timeoutMs: PR_WATCH_GH_TIMEOUT_MS, force: true, throwOnFailure: true }]);
		const stored = vi.mocked(addPrWatch).mock.calls[0][2];
		expect(stored).toMatchObject({ until: "merged", prNumber: 2111, headSha: FORK_HEAD, pinned: true, author });
		expect(stored).not.toHaveProperty("tipsAtSubscribe");
		expect(persistTaskPrIdentity).not.toHaveBeenCalled();
		expect(git.getHeadSha).not.toHaveBeenCalled();
		expect(res).toMatchObject({ prNumber: 2111, pinned: true });
	});

	it("pins a fork PR even when its head branch has this task's branch name", async () => {
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(2111, { headRefName: "feat/x" }));
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: { number: 7, url: "https://github.com/a/b/pull/7", title: null, author: null }, isGitHub: true });

		await add({ prNumber: 2111 });

		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ prNumber: 2111, headSha: FORK_HEAD, pinned: true });
		expect(persistTaskPrIdentity).not.toHaveBeenCalled();
	});

	it("pins the PR under review for a review task, whose branch carries the PR's own head", async () => {
		task = { ...task, foreignCode: true } as Task;
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(2111, { headRefName: "feat/x" }));

		await add({ prNumber: 2111 });

		expect(github.findOpenPullRequest).not.toHaveBeenCalled();
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ prNumber: 2111, pinned: true });
	});

	it("refuses --pr of a PR that is already merged or closed, and stores nothing", async () => {
		for (const [state, word] of [["MERGED", "merged"], ["CLOSED", "closed"]]) {
			vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(2111, { state }));
			await expect(add({ prNumber: 2111 }), state).rejects.toThrow(`${PR_WATCH_PR_FINISHED_PREFIX}Pull request <pr:2111> is already ${word}`);
		}
		expect(addPrWatch).not.toHaveBeenCalled();
		expect(persistTaskPrIdentity).not.toHaveBeenCalled();
	});

	it("gives no access, a missing PR, a timeout and any other failure their own message, with and without --pr", async () => {
		const access = new RepositoryAccessError({ repository: "a/b", refused: ["work"], unchecked: [], pinned: false, repeated: false });
		const cases: [Error, string][] = [
			[access, `${PR_WATCH_NO_ACCESS_PREFIX}This GitHub account cannot see a/b: work.`],
			[new PullRequestMissingError(9, "a/b", "work"), `${PR_WATCH_NO_PR_PREFIX}GitHub has no pull request 9 in a/b (read as work).`],
			[new GitHubTimeoutError("slow"), `${PR_WATCH_NO_PR_PREFIX}GitHub did not answer in time`],
			[new Error("HTTP 502"), "Could not read the pull request from GitHub: HTTP 502"],
		];
		for (const [error, message] of cases) {
			vi.mocked(github.readTaskPullRequest).mockRejectedValue(error);
			vi.mocked(github.findOpenPullRequest).mockRejectedValue(error);
			await expect(add({ prNumber: 9 })).rejects.toThrow(message);
			await expect(add()).rejects.toThrow(message);
		}
		expect(addPrWatch).not.toHaveBeenCalled();
	});

	it("reads as the caller's login, and drops anything that is not a plain login", async () => {
		await add({ githubLogin: "home" });
		await add({ githubLogin: "ghp_x y\n" });
		const options = vi.mocked(github.findOpenPullRequest).mock.calls.map((call) => call[3]);
		expect(options[0]).toMatchObject({ githubLogin: "home" });
		expect(options[1]).not.toHaveProperty("githubLogin");
	});

	it("refuses --pr of a PR the repository does not have with the no-PR prefix", async () => {
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(null);
		await expect(add({ prNumber: 99999 })).rejects.toThrow(`${PR_WATCH_NO_PR_PREFIX}No pull request <pr:99999>`);
		expect(addPrWatch).not.toHaveBeenCalled();
	});

	it("caps how many other PRs one task follows, but lets a followed one be re-subscribed", async () => {
		const followed = Array.from({ length: 10 }, (_, i): PrWatch => ({
			id: `w${i}`, until: "ci", prNumber: 100 + i, headSha: HEAD, createdAt: "2026-10-31T10:00:00.000Z", pinned: true,
		}));
		task = { ...task, prWatches: followed } as Task;
		vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(2111));
		await expect(add({ prNumber: 2111 })).rejects.toThrow("the limit");

		vi.mocked(github.readTaskPullRequest).mockResolvedValue(prByNumber(105));
		await add({ prNumber: 105, until: "merged" });
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ prNumber: 105, pinned: true });
	});

	it("never falls back to a recorded PR that is not open, e.g. when gh failed or timed out", async () => {
		task = { ...task, prNumber: 1, prUrl: "https://github.com/a/b/pull/1" } as Task;
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });

		await expect(add()).rejects.toThrow(PR_WATCH_NO_PR_PREFIX);

		expect(persistTaskPrIdentity).not.toHaveBeenCalled();
		expect(addPrWatch).not.toHaveBeenCalled();
	});

	it("caps its gh call and forces a fresh lookup (a PR opened seconds ago is not hidden by a cached \"no PR\"), and points at --pr when the branch has none", async () => {
		await add();
		expect(vi.mocked(github.findOpenPullRequest).mock.calls[0][3]).toEqual({ timeoutMs: PR_WATCH_GH_TIMEOUT_MS, force: true, throwOnFailure: true });
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });
		await expect(add()).rejects.toThrow("--pr <N>");
	});

	it("binds the watch to the calling agent only for the caller's own task, naming an unidentified subscriber otherwise", async () => {
		const author = { paneId: "%3", sessionId: null, paneToken: "t", agentProcess: "9@x" };
		vi.mocked(captureSenderAgent).mockResolvedValue({ ok: true, author });

		const own = await add({ sourceTaskId: "t1", sourcePaneId: "%3", sourcePid: 99 });
		expect(captureSenderAgent).toHaveBeenCalledWith(task, "%3", 99, { generation: true, tmuxEnv: null, envTaskId: null });
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ author });
		expect(own).not.toHaveProperty("unidentifiedSubscriber");

		// A command from outside the task is not checked, and says so.
		const outside = await add({ sourceTaskId: "someone-else", sourcePaneId: "%3", sourcePid: 99 });
		expect(captureSenderAgent).toHaveBeenCalledTimes(1);
		expect(vi.mocked(addPrWatch).mock.calls[1][2]).not.toHaveProperty("author");
		expect(outside).toHaveProperty("unidentifiedSubscriber");
	});

	it("says plainly when no subscriber was identified, with the reason, except where identity is unsupported", async () => {
		vi.mocked(captureSenderAgent).mockResolvedValue({ ok: false, reason: "no-agent", detail: "no agent process runs dev3 here" });

		const res = await add({ sourceTaskId: "t1", sourcePaneId: "%3", sourcePid: 99 });

		expect(res).toMatchObject({ unidentifiedSubscriber: "no agent process runs dev3 here" });
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).not.toHaveProperty("author");

		// ...but stays silent where identity is unsupported (Windows).
		vi.mocked(captureSenderAgent).mockResolvedValue({ ok: false, reason: "unsupported", detail: "agent identity cannot be verified on Windows yet" });
		expect(await add({ sourceTaskId: "t1", sourcePaneId: "%3", sourcePid: 99 })).not.toHaveProperty("unidentifiedSubscriber");
	});

	it("hands the CLI's own $TMUX and DEV3_TASK_ID to the identity check", async () => {
		await add({ sourceTaskId: "t1", sourcePaneId: "%3", sourcePid: 99, sourceTmux: "/tmp/tmux-1/dev3,42,0", sourceEnvTaskId: "t1" });

		expect(captureSenderAgent).toHaveBeenCalledWith(task, "%3", 99, { generation: true, tmuxEnv: "/tmp/tmux-1/dev3,42,0", envTaskId: "t1" });
	});

	it("rejects an unknown kind and a task with no worktree", async () => {
		await expect(add({ until: "review" })).rejects.toThrow("--until takes ci, merged or ci,merged");
		task = { ...task, worktreePath: null } as Task;
		await expect(add()).rejects.toThrow("live worktree");
	});
});

describe("pr.watch.off and pr.watch.list", () => {
	it("reports how many watches were removed, and removes only one PR's watches with --pr", async () => {
		expect(await prWatchHandlers["pr.watch.off"]({ taskId: "t1", projectId: "p1" })).toMatchObject({ removed: 2 });
		expect(vi.mocked(clearPrWatches).mock.calls[0][2]).toBeUndefined();
		await prWatchHandlers["pr.watch.off"]({ taskId: "t1", projectId: "p1", prNumber: 2111 });
		expect(vi.mocked(clearPrWatches).mock.calls[1][2]).toBe(2111);
	});

	it("lists watches with a short head, marking a pinned one", async () => {
		task = { ...task, prWatches: [
			{ id: "w", until: "merged", prNumber: 7, headSha: HEAD, createdAt: "2026-10-22T10:00:00.000Z" },
			{ id: "w2", until: "ci", prNumber: 2111, headSha: HEAD, createdAt: "2026-10-31T10:00:00.000Z", pinned: true },
			{ id: "w3", until: "ci", alsoMerged: true, prNumber: 7, headSha: HEAD, createdAt: "2026-11-01T10:00:00.000Z" },
		] } as Task;
		const res = (await prWatchHandlers["pr.watch.list"]({ taskId: "t1", projectId: "p1" })) as { watches: unknown[] };
		expect(res.watches).toEqual([
			{ until: "merged", prNumber: 7, headSha: "aaaaaaa", createdAt: "2026-10-22T10:00:00.000Z" },
			{ until: "ci", prNumber: 2111, headSha: "aaaaaaa", createdAt: "2026-10-31T10:00:00.000Z", pinned: true },
			{ until: "ci,merged", prNumber: 7, headSha: "aaaaaaa", createdAt: "2026-11-01T10:00:00.000Z" },
		]);
	});
});
