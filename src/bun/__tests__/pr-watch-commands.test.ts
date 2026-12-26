import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";
import { PR_WATCH_NO_PR_PREFIX } from "../../shared/pr-watch";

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
import { persistTaskPrIdentity } from "../lifecycle/activities";
import { addPrWatch } from "../pr-watch-runner";
import { dev3AgentProofEnv } from "../harness-sender";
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

	it("reads as the caller's login, and drops anything that is not a plain login", async () => {
		await add({ githubLogin: "home" });
		await add({ githubLogin: "ghp_x y\n" });
		const options = vi.mocked(github.findOpenPullRequest).mock.calls.map((call) => call[3]);
		expect(options[0]).toMatchObject({ githubLogin: "home" });
		expect(options[1]).not.toHaveProperty("githubLogin");
	});

	it("never falls back to a recorded PR that is not open, e.g. when gh failed or timed out", async () => {
		task = { ...task, prNumber: 1, prUrl: "https://github.com/a/b/pull/1" } as Task;
		vi.mocked(github.findOpenPullRequest).mockResolvedValue({ pr: null, isGitHub: true });

		await expect(add()).rejects.toThrow(PR_WATCH_NO_PR_PREFIX);

		expect(persistTaskPrIdentity).not.toHaveBeenCalled();
		expect(addPrWatch).not.toHaveBeenCalled();
	});

	it("binds the watch to the calling agent only for the caller's own task, naming an unidentified subscriber otherwise", async () => {
		const author = { paneId: "%3", sessionId: null, paneToken: "t", agentProcess: "9@x" };
		vi.mocked(captureSenderAgent).mockResolvedValue({ ok: true, author });

		const own = await add({ sourceTaskId: "t1", sourcePaneId: "%3", sourcePid: 99 });
		expect(captureSenderAgent).toHaveBeenCalledWith(task, "%3", 99, { generation: true, tmuxEnv: null, envTaskId: null });
		expect(vi.mocked(addPrWatch).mock.calls[0][2]).toMatchObject({ author });
		expect(own).not.toHaveProperty("unidentifiedSubscriber");

		// A dev3 Agent chat has no pane: its proof is enough, and the task's inbox is the address.
		vi.mocked(captureSenderAgent).mockClear();
		const plain = task;
		task = { ...task, agentId: "builtin-dev3" } as Task;
		expect(await add({ sourceTaskId: "t1", sourceDev3Proof: dev3AgentProofEnv("t1").DEV3_AGENT_PROOF })).not.toHaveProperty("unidentifiedSubscriber");
		expect(captureSenderAgent).not.toHaveBeenCalled();
		task = plain;

		// A command from outside the task is not checked, and says so.
		const outside = await add({ sourceTaskId: "someone-else", sourcePaneId: "%3", sourcePid: 99 });
		expect(captureSenderAgent).not.toHaveBeenCalled();
		expect(vi.mocked(addPrWatch).mock.calls[2][2]).not.toHaveProperty("author");
		expect(outside).toHaveProperty("unidentifiedSubscriber");
	});
});

