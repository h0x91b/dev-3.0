import { beforeEach, describe, expect, it, vi } from "vitest";
import { isTaskBulkResumable, isTaskStoppedOnFailure, type Project, type Task } from "../../../shared/types";
import { claudeStopFailureKind, codexTurnFailureKind } from "../../../shared/agent-stop-failure";

const mockGetProject = vi.fn();
const mockLoadProjects = vi.fn();
const mockLoadVirtualProjects = vi.fn();
const mockGetTask = vi.fn();
const mockLoadTasks = vi.fn();
const mockUpdateTask = vi.fn();
const mockRoutesToHarness = vi.fn();
const mockSendMessageImmediately = vi.fn();
const mockRetryLatestHarnessTurn = vi.fn();
const mockPush = vi.fn();

vi.mock("../../data", () => ({
	getProject: (...args: unknown[]) => mockGetProject(...args),
	loadProjects: (...args: unknown[]) => mockLoadProjects(...args),
	loadVirtualProjects: (...args: unknown[]) => mockLoadVirtualProjects(...args),
	getTask: (...args: unknown[]) => mockGetTask(...args),
	loadTasks: (...args: unknown[]) => mockLoadTasks(...args),
	updateTask: (...args: unknown[]) => mockUpdateTask(...args),
}));

vi.mock("../../harness-sender", () => ({
	routesToHarness: (...args: unknown[]) => mockRoutesToHarness(...args),
}));

vi.mock("../../scheduled-message-scheduler", () => ({
	sendMessageImmediately: (...args: unknown[]) => mockSendMessageImmediately(...args),
}));

vi.mock("../harness-conversation", () => ({
	retryLatestHarnessTurn: (...args: unknown[]) => mockRetryLatestHarnessTurn(...args),
}));

vi.mock("../shared", () => ({
	getPushMessage: () => mockPush,
}));

import { RESUME_STOPPED_PROMPT, resumeStoppedHandlers } from "../resume-stopped";

const PROJECT: Project = {
	id: "proj-1",
	name: "Repo",
	path: "/tmp/repo",
	defaultBaseBranch: "main",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	createdAt: "2026-12-31T00:00:00.000Z",
};

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "task-1",
		seq: 1,
		projectId: PROJECT.id,
		title: "Fix bug",
		description: "Fix bug",
		status: "user-questions",
		baseBranch: "main",
		worktreePath: "/tmp/wt-1",
		branchName: "fix/bug",
		groupId: null,
		variantIndex: null,
		agentId: "claude-code",
		configId: null,
		createdAt: "2026-12-31T00:00:00.000Z",
		updatedAt: "2026-12-31T00:00:00.000Z",
		...overrides,
	};
}

describe("stopped task classification", () => {
	it("treats api and rate-limit failures in Has Questions as bulk-resumable, but skips auth failures and ordinary questions", () => {
		const apiStopped = makeTask({ turnFailure: { reason: "API not available", at: "2026-12-31T00:00:00.000Z", kind: "api" } });
		const rateLimited = makeTask({ turnFailure: { reason: "Limit reached", at: "2026-12-31T00:00:00.000Z", kind: "rate-limit" } });
		const authFailed = makeTask({ turnFailure: { reason: "Sign in again", at: "2026-12-31T00:00:00.000Z", kind: "auth" } });
		const realQuestion = makeTask({ turnFailure: undefined });
		const hibernated = makeTask({ hibernated: true, turnFailure: { reason: "API error", at: "2026-12-31T00:00:00.000Z", kind: "api" } });

		expect(isTaskStoppedOnFailure(apiStopped)).toBe(true);
		expect(isTaskBulkResumable(apiStopped)).toBe(true);
		expect(isTaskBulkResumable(rateLimited)).toBe(true);
		expect(isTaskStoppedOnFailure(authFailed)).toBe(true);
		expect(isTaskBulkResumable(authFailed)).toBe(false);
		expect(isTaskStoppedOnFailure(realQuestion)).toBe(false);
		expect(isTaskBulkResumable(realQuestion)).toBe(false);
		expect(isTaskBulkResumable(hibernated)).toBe(false);
	});

	it("classifies Claude and Codex errors accurately", () => {
		expect(claudeStopFailureKind("server_error")).toBe("api");
		expect(claudeStopFailureKind("rate_limit")).toBe("rate-limit");
		expect(claudeStopFailureKind("authentication_failed")).toBe("auth");
		expect(codexTurnFailureKind("API not available (503)", false)).toBe("api");
		expect(codexTurnFailureKind("You've hit your usage limit", true)).toBe("rate-limit");
		expect(codexTurnFailureKind("401 Unauthorized", false)).toBe("auth");
	});
});

describe("resumeStoppedHandlers", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockGetProject.mockResolvedValue(PROJECT);
		mockLoadProjects.mockResolvedValue([PROJECT]);
		mockLoadVirtualProjects.mockResolvedValue([]);
		mockRoutesToHarness.mockReturnValue(false);
		mockSendMessageImmediately.mockResolvedValue({ status: "delivered" });
		mockRetryLatestHarnessTurn.mockResolvedValue(false);
		mockUpdateTask.mockImplementation(async (_project: Project, _taskId: string, updates: Partial<Task>) => ({
			...makeTask(),
			...updates,
		}));
	});

	it("sends 'resume' to a stopped terminal task and clears turnFailure", async () => {
		const task = makeTask({ turnFailure: { reason: "API not available", at: "2026-12-31T00:00:00.000Z", kind: "api" } });
		mockGetTask.mockResolvedValue(task);

		const res = await resumeStoppedHandlers.resumeStoppedTask({ projectId: PROJECT.id, taskId: task.id });

		expect(res.resumed).toBe(true);
		expect(mockSendMessageImmediately).toHaveBeenCalledWith(task, RESUME_STOPPED_PROMPT, null, null, {
			hold: false,
			origin: "user",
		});
		expect(mockUpdateTask).toHaveBeenCalledWith(PROJECT, task.id, { turnFailure: undefined });
		expect(mockPush).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ task: expect.any(Object) }));
	});

	it("retries a failed Bobr task cleanly without sending a 'resume' message when retry succeeds", async () => {
		const task = makeTask({ turnFailure: { reason: "The harness turn failed", at: "2026-12-31T00:00:00.000Z", kind: "api" } });
		mockGetTask.mockResolvedValue(task);
		mockRoutesToHarness.mockReturnValue(true);
		mockRetryLatestHarnessTurn.mockResolvedValue(true);

		const res = await resumeStoppedHandlers.resumeStoppedTask({ projectId: PROJECT.id, taskId: task.id });

		expect(res.resumed).toBe(true);
		expect(mockRetryLatestHarnessTurn).toHaveBeenCalledWith(PROJECT, task);
		expect(mockSendMessageImmediately).not.toHaveBeenCalled();
	});

	it("bulk-resumes only retryable stopped tasks and reports partial failures", async () => {
		const okTask = makeTask({ id: "t-ok", seq: 10, turnFailure: { reason: "API down", at: "2026-12-31T00:00:00.000Z", kind: "api" } });
		const failTask = makeTask({ id: "t-fail", seq: 11, turnFailure: { reason: "503", at: "2026-12-31T00:00:00.000Z", kind: "api" } });
		const authTask = makeTask({ id: "t-auth", seq: 12, turnFailure: { reason: "Sign in", at: "2026-12-31T00:00:00.000Z", kind: "auth" } });
		const questionTask = makeTask({ id: "t-q", seq: 13 });
		mockLoadTasks.mockResolvedValue([okTask, failTask, authTask, questionTask]);
		mockSendMessageImmediately.mockImplementation(async (t: Task) =>
			t.id === "t-fail" ? { status: "not-delivered", reason: "pane-absent", detail: "No live pane" } : { status: "delivered" },
		);

		const res = await resumeStoppedHandlers.resumeStoppedTasks({ projectIds: [PROJECT.id] });

		expect(res.resumed).toBe(1);
		expect(res.failed).toEqual([{ taskId: "t-fail", projectId: PROJECT.id, seq: 11, reason: "No live pane" }]);
		expect(mockSendMessageImmediately).toHaveBeenCalledTimes(2);
	});
});
