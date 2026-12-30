import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CliResponse, Project, Task } from "../../shared/types";

/**
 * When an agent may ask to complete its own task, through the real socket handlers:
 * an answer the user has not reacted to is refused, and new work withdraws an open ask.
 * See `decisions/2026/12/24/completion-waits-for-the-users-reaction.md`.
 */

// ---- Mocks (same boundary set as cli-socket-handlers.test.ts) ----

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(async () => []),
	getProject: vi.fn(),
	loadTasks: vi.fn(),
	getTask: vi.fn(),
	addTask: vi.fn(),
	updateTask: vi.fn(),
	updateProject: vi.fn(),
}));

vi.mock("../git", () => ({
	createWorktree: vi.fn(),
	removeWorktree: vi.fn(),
}));

vi.mock("../pty-server", () => ({
	destroySession: vi.fn(),
}));

vi.mock("../rpc-handlers/tmux-pty", () => ({
	runDevServer: vi.fn(),
	stopDevServer: vi.fn(),
	restartDevServer: vi.fn(),
	getDevServerStatus: vi.fn(),
}));

vi.mock("../rpc-handlers/shared", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

vi.mock("../rpc-handlers", () => {
	const ACTIVE = ["in-progress", "user-questions", "review-by-user", "review-by-ai"];
	const moveTask = vi.fn();
	return {
		isActive: vi.fn((status: string) => ACTIVE.includes(status)),
		activateTask: vi.fn(),
		moveTask,
		moveTaskIf: vi.fn(async (move: { taskId: string }, guard: (task: Task) => boolean) => {
			const { loadTasks } = await import("../data");
			const current = (await loadTasks({} as Project)).find((task) => task.id === move.taskId)!;
			return guard(current) ? moveTask(move) : current;
		}),
		runCleanupScript: vi.fn(),
		emitTaskSound: vi.fn(),
		pushAgentClosedTask: vi.fn(),
		pushAgentMessage: vi.fn(),
		pushCliToast: vi.fn(),
		pushCliAttention: vi.fn(),
		getPushMessage: vi.fn(() => null),
		triggerColumnAgentIfNeeded: vi.fn(),
		notifyWatchedTaskStatusChange: vi.fn(),
	};
});

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: "/tmp/test-dev3",
}));

vi.mock("../socket-backpressure", () => ({
	flushAndEnd: vi.fn(),
	drainSocket: vi.fn(),
	pendingWrites: new Map(),
}));

vi.mock("../settings", () => ({
	loadSettings: vi.fn(() => ({ updateChannel: "stable", taskSortOrder: "oldest-first" })),
	saveSettings: vi.fn(),
	recordFavoriteUsages: vi.fn(),
}));

vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => false),
	readdirSync: vi.fn(() => []),
	unlinkSync: vi.fn(),
	mkdirSync: vi.fn(),
	renameSync: vi.fn(),
	rmSync: vi.fn(),
	// Consumed by the tmux module (config writes + shim sanitation) pulled in
	// through rpc-handlers/tmux-pty.
	writeFileSync: vi.fn(),
	lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
	statSync: vi.fn(() => ({ isFile: () => true, size: 1 })),
	readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
	realpathSync: vi.fn((p: string) => p),
	symlinkSync: vi.fn(),
	accessSync: vi.fn(),
}));

// The decline is judged against the task's merge; the judgement itself is tested in rpc-handlers.test.ts.
vi.mock("../lifecycle/activities", () => ({
	settleDeclinedCompletionMerge: vi.fn(async () => "not-merged"),
}));

vi.mock("../agent-prompt-delivery", async (original) => ({
	...(await original<typeof import("../agent-prompt-delivery")>()),
	deliverAgentPrompt: vi.fn(async () => ({ status: "delivered", paneId: "%1" })),
}));

vi.mock("../github-pr-status", () => ({ readPullRequestStates: vi.fn(async () => null), readTaskPullRequest: vi.fn(async () => null) }));

import * as data from "../data";
import { _resetAgentRequestsForTests, getAgentRequestState, listPendingApprovalSummaries, resolveAgentRequest } from "../agent-requests";
import { noteDev3TypedPrompt } from "../agent-typed-prompt-claims";
import { readPullRequestStates, readTaskPullRequest } from "../github-pr-status";
import { getPushMessage, moveTask } from "../rpc-handlers";
import { setPushMessage } from "../rpc-handlers/shared-pure";
import { forgetLastWord } from "../task-last-word";

const { handleRequest } = await import("../cli-socket-server");

const PROJECT: Project = { id: "proj-1", name: "Test Project", path: "/tmp/test-project", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "2026-12-24T08:00:00.000Z" };
const TASK_ID = "11111111-1111-4111-8111-111111111111";
const COORDINATOR_ID = "22222222-2222-4222-8222-222222222222";
const PEER_ID = "33333333-3333-4333-8333-333333333333";
const PR = { number: 7, url: "https://github.com/acme/app/pull/7", firstSeenAt: "2026-12-24T09:00:00.000Z" };

function task(overrides: Partial<Task> = {}): Task {
	return {
		id: TASK_ID, seq: 1, projectId: PROJECT.id, title: "Analyse churn", description: "Analyse churn", status: "in-progress", baseBranch: "main",
		worktreePath: "/tmp/wt", branchName: "feat/x", groupId: null, variantIndex: null, agentId: null, configId: null,
		createdAt: "2026-12-24T08:00:00.000Z", updatedAt: "2026-12-24T08:00:00.000Z",
		// A terminal agent whose messages dev3 types; Claude's own inbox needs a live process.
		sessionState: { panes: [{ paneId: "%1", agentCmd: "codex" }] }, ...overrides,
	} as Task;
}

const COORDINATOR = task({ id: COORDINATOR_ID, seq: 2, title: "Coordinate", taskType: "coordinator" });
const PEER = task({ id: PEER_ID, seq: 3, title: "Peer" });
const CHILD_ORIGIN = { kind: "task" as const, taskId: COORDINATOR_ID, projectId: PROJECT.id };
const push = vi.fn();
let submissions = 0;

function board(target: Task): void {
	vi.mocked(data.getProject).mockResolvedValue(PROJECT);
	vi.mocked(data.loadProjects).mockResolvedValue([PROJECT]);
	vi.mocked(data.loadTasks).mockResolvedValue([target, COORDINATOR, PEER]);
	vi.mocked(data.getTask).mockResolvedValue(target);
}

/** What the harness's prompt-submit hook reports for one submission. */
async function submitted(prompt: string): Promise<void> {
	submissions += 1;
	const resp = await handleRequest({ id: "p", method: "task.promptSubmitted", params: { taskId: TASK_ID, projectId: PROJECT.id, harness: "claude", sessionId: "s", submissionId: `p-${submissions}`, prompt } });
	expect(resp.error).toBeUndefined();
}

async function message(from: string, text: string): Promise<void> {
	const resp = await handleRequest({ id: "m", method: "message.send", params: { taskId: TASK_ID, projectId: PROJECT.id, sourceTaskId: from, sourceProjectId: PROJECT.id, subject: "a subject", text, remindNever: true } });
	expect(resp.error).toBeUndefined();
}

function ask(params: Record<string, unknown> = {}): Promise<CliResponse> {
	return handleRequest({ id: "r", method: "task.requestCompletion", params: { taskId: TASK_ID, projectId: PROJECT.id, sourceTaskId: TASK_ID, ...params } });
}

async function expectRefused(response: Promise<CliResponse>): Promise<void> {
	const resp = await Promise.race([response, new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500))]);
	expect(resp, "the request opened a dialog instead of being refused").not.toBeNull();
	expect(resp).toMatchObject({ ok: false, reason: "completion-too-early" });
	expect(getAgentRequestState("complete", TASK_ID).state).not.toBe("pending");
	expect(push).not.toHaveBeenCalledWith("agentCompletionRequested", expect.anything());
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetAgentRequestsForTests();
	forgetLastWord(TASK_ID);
	vi.mocked(getPushMessage).mockReturnValue(push);
	setPushMessage(push);
	vi.mocked(moveTask).mockImplementation(async (p) => task({ status: p.newStatus as Task["status"] }));
	vi.mocked(readPullRequestStates).mockResolvedValue(null);
	vi.mocked(readTaskPullRequest).mockResolvedValue(null);
});

describe("an answer the user has not reacted to", () => {
	it("is refused on the launch prompt of a task the user opened, and the refusal says what to do next", async () => {
		board(task());
		noteDev3TypedPrompt(TASK_ID, "Analyse churn");
		await submitted("Analyse churn");
		const response = ask();
		await expectRefused(response);
		const { error } = await response;
		expect(error).toContain("end your turn");
		expect(error).toContain("refused again");
		expect(error).toContain("--user-asked");
	});
});

describe("work that keeps closing in one step", () => {
	it("but not a question asked after the merge, nor an open pull request", async () => {
		board(task({ prNumber: PR.number, prUrl: PR.url, pullRequests: [{ ...PR, state: "MERGED" }] }));
		vi.mocked(readPullRequestStates).mockResolvedValue(new Map([[7, { number: 7, url: PR.url, title: null, state: "MERGED", mergedAt: "2026-12-24T09:30:00.000Z" }]]));
		await submitted("What did you change in the cache?");
		await expectRefused(ask());
		vi.mocked(readPullRequestStates).mockResolvedValue(new Map([[7, { number: 7, url: PR.url, title: null, state: "OPEN" }]]));
		await expectRefused(ask());
	});
});

describe("new work withdraws an open request", () => {
	it("a later click on it completes nothing, and it leaves the approvals list", async () => {
		board(task({ origin: CHILD_ORIGIN }));
		const response = ask();
		await vi.waitFor(() => expect(listPendingApprovalSummaries()).toHaveLength(1));
		const [{ requestId }] = listPendingApprovalSummaries();
		await message(COORDINATOR_ID, "More work before closing: board copies on read.");

		expect(listPendingApprovalSummaries()).toEqual([]);
		expect(push).toHaveBeenCalledWith("agentRequestResolved", expect.objectContaining({ requestId, kind: "complete", taskId: TASK_ID }));
		expect((await response).data).toMatchObject({ approved: false, stale: true, newWork: true });
		expect(resolveAgentRequest(requestId, { approved: true }, "complete")).toBe(false);
		expect(moveTask).not.toHaveBeenCalledWith(expect.objectContaining({ newStatus: "completed" }));
	});
});
