import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Task } from "../../shared/types";

const fixtures = vi.hoisted(() => ({ task: {} as Task, autoReview: false }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: async () => ({ project: { id: "project", autoReviewEnabled: fixtures.autoReview }, task: fixtures.task }),
}));
vi.mock("../rpc-handlers", () => ({
	moveTask: vi.fn(async (params) => {
		if (String(params.ifStatus).split(",").includes(fixtures.task.status)) fixtures.task = { ...fixtures.task, status: params.newStatus };
		return fixtures.task;
	}),
	getPushMessage: vi.fn(() => null),
	pushCliAttention: vi.fn(),
}));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}), taskCodexHomes: vi.fn(async () => []) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../task-sessions", () => ({ rememberTaskSession: vi.fn() }));

import { recordTerminalPromptSubmission } from "../agent-terminal-prompt-log";
import { agentHandlers } from "../cli-socket/agent-commands";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { CODEX_BACKGROUND_STALE_MS, agentApprovals } from "../agent-approval-state";
import { codexTurnWatches } from "../codex-turn-watch";
import { forgetApprovalResumeStatus } from "../approval-resume-status";
import { _resetExtraAgentExitForTests, paneTurnOpen } from "../extra-agent-exit";

// Event order and fields as Codex 0.177.1 sends them: a subagent reports under its parent's session.
const PARENT = "parent-session";
const PANE = "%1";
const ctx = {} as Parameters<NonNullable<typeof agentHandlers["task.agentHook"]>>[1];
let directory: string;

const rollout = (id: string) => join(directory, `rollout-${id}.jsonl`);
const record = (payload: object) => `${JSON.stringify({ type: "event_msg", payload })}\n`;
const hook = (event: string, extra: Record<string, unknown> = {}) =>
	agentHandlers["task.agentHook"]!({ taskId: "task", projectId: "project", harness: "codex", sessionId: PARENT, paneId: PANE, event, transcriptPath: rollout(PARENT), ...extra }, ctx);
const child = (event: string, extra: Record<string, unknown> = {}, id = "child") => hook(event, { agentId: id, transcriptPath: rollout(id), ...extra });
const childStop = (id = "child") => child("SubagentStop", { parentTranscriptPath: rollout(PARENT) }, id);
const status = () => fixtures.task.status;

/** The parent starts a subagent and ends its own turn while the subagent works. */
async function outlive(): Promise<void> {
	await hook("UserPromptSubmit", { prompt: "go" });
	await child("SubagentStart");
	await child("UserPromptSubmit", { prompt: "part of it" });
	await hook("Stop");
	await child("PreToolUse", { toolName: "Bash", toolUseId: "c1" });
	await child("PostToolUse", { toolName: "Bash", toolUseId: "c1" });
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetExtraAgentExitForTests();
	agentPromptLedger.reset();
	agentApprovals.forgetTask("task");
	forgetApprovalResumeStatus(`task:${PARENT}`);
	fixtures.autoReview = false;
	directory = mkdtempSync(join(tmpdir(), "codex-subagent-status-"));
	for (const id of [PARENT, "child", "other"]) writeFileSync(rollout(id), record({ type: "task_started" }));
	fixtures.task = {
		id: "task", projectId: "project", status: "in-progress", worktreePath: directory,
		sessionState: { panes: [{ paneId: PANE, sessionId: PARENT, agentCmd: "codex", agentId: null, configId: null, main: true }] },
	} as Task;
});
afterEach(() => {
	vi.useRealTimers();
	codexTurnWatches.close();
	agentApprovals.forgetTask("task");
	rmSync(directory, { recursive: true, force: true });
});

describe("a Codex subagent that outlives its parent's turn", () => {
	it("keeps the card working, then sends it where the parent's finished turn goes", async () => {
		await outlive();
		expect(status()).toBe("in-progress");
		await childStop();
		expect(status()).toBe("review-by-user");
	});

	it("honours automatic review as the parent's target", async () => {
		fixtures.autoReview = true;
		await outlive();
		expect(status()).toBe("in-progress");
		await childStop();
		expect(status()).toBe("review-by-ai");
	});

	it("waits for the last of several subagents", async () => {
		await outlive();
		await child("SubagentStart", {}, "other");
		await childStop();
		expect(status()).toBe("in-progress");
		await childStop("other");
		expect(status()).toBe("review-by-user");
	});

	it("still finishes when the parent stopped before the subagent's first event", async () => {
		await hook("UserPromptSubmit");
		await hook("Stop");
		expect(status()).toBe("review-by-user");
		await child("UserPromptSubmit");
		expect(status()).toBe("in-progress");
		await childStop();
		expect(status()).toBe("review-by-user");
	});

	it("leaves the card working when the subagent ends first, or the user has given the parent new work", async () => {
		await hook("UserPromptSubmit");
		await child("SubagentStart");
		await childStop();
		expect(status()).toBe("in-progress");
		await child("SubagentStart");
		await hook("Stop");
		await hook("UserPromptSubmit");
		await childStop();
		expect(status()).toBe("in-progress");
		await hook("Stop");
		expect(status()).toBe("review-by-user");
	});

	it("does not take the subagent's prompt for the user's, nor for a new turn of the pane", async () => {
		await outlive();
		expect(recordTerminalPromptSubmission).toHaveBeenCalledTimes(1);
		expect(paneTurnOpen("task", PANE)).toBe(false);
	});
});

describe("a subagent that ends without SubagentStop", () => {
	it.each([
		["an API error", { type: "task_complete", error: { message: "403 Forbidden" } }],
		["being closed", { type: "turn_aborted", reason: "interrupted" }],
	])("finishes the card on %s, from the subagent's rollout", async (_, end) => {
		await outlive();
		appendFileSync(rollout("child"), record(end));
		await codexTurnWatches.check("task", "child");
		expect(status()).toBe("review-by-user");
	});

	it("finishes the card once it is silent for too long, and counts a growing rollout as life", async () => {
		vi.useFakeTimers();
		await outlive();
		await vi.advanceTimersByTimeAsync(CODEX_BACKGROUND_STALE_MS - 1_000);
		appendFileSync(rollout("child"), record({ type: "token_count" }));
		await codexTurnWatches.check("task", "child");
		await vi.advanceTimersByTimeAsync(CODEX_BACKGROUND_STALE_MS - 1_000);
		expect(status()).toBe("in-progress");
		await vi.advanceTimersByTimeAsync(2_000);
		expect(status()).toBe("review-by-user");
	});

	it("finishes the card when Codex quits, with its SessionEnd or without", async () => {
		await outlive();
		await hook("SessionEnd");
		expect(status()).toBe("review-by-user");

		fixtures.task = { ...fixtures.task, status: "in-progress" };
		await outlive();
		await agentHandlers["agent.exited"]!({ taskId: "task", projectId: "project", sessionId: PARENT, paneId: PANE, exitCode: 0 }, ctx);
		expect(status()).toBe("review-by-user");
	});

	it("reads the parent's end from its rollout when dev3 restarted since the Stop", async () => {
		await outlive();
		agentApprovals.forgetTask("task");
		await childStop();
		expect(status(), "the parent's last turn is still open").toBe("in-progress");
		appendFileSync(rollout(PARENT), record({ type: "task_complete" }));
		await childStop();
		expect(status()).toBe("review-by-user");
	});
});

describe("a waiting question or permission wins", () => {
	it("holds the parent's permission menu against its subagent's work and end", async () => {
		await hook("UserPromptSubmit");
		await child("SubagentStart");
		await hook("PermissionRequest", { toolName: "Bash", toolUseId: "p1" });
		await child("PostToolUse", { toolName: "Bash", toolUseId: "c1" });
		expect(status()).toBe("user-questions");
		await childStop();
		expect(status()).toBe("user-questions");
		await hook("PostToolUse", { toolName: "Bash", toolUseId: "p1" });
		expect(status()).toBe("in-progress");
	});

	it("holds the parent's unanswered question after both have ended", async () => {
		await hook("UserPromptSubmit");
		await child("SubagentStart");
		await hook("PostToolUse", { toolName: "request_user_input_async", toolUseId: "q1", questionIds: ["q"] });
		await hook("Stop");
		await child("UserPromptSubmit");
		await child("PostToolUse", { toolName: "Bash", toolUseId: "c1" });
		await childStop();
		expect(status()).toBe("user-questions");
	});

	it.each(["PermissionRequest", "PreToolUse"])("holds the subagent's own wait (%s) against the parent and its siblings", async (event) => {
		await outlive();
		await child(event, { toolName: event === "PreToolUse" ? "request_user_input" : "Bash", toolUseId: "c2" });
		expect(status()).toBe("user-questions");
		await child("PostToolUse", { toolName: "Bash", toolUseId: "o1" }, "other");
		await childStop("other");
		await hook("UserPromptSubmit");
		await hook("Stop");
		expect(status()).toBe("user-questions");
		await child("PostToolUse", { toolName: event === "PreToolUse" ? "request_user_input" : "Bash", toolUseId: "c2" });
		expect(status()).toBe("in-progress");
		await childStop();
		expect(status()).toBe("review-by-user");
	});

	it("finishes the card when the user refuses in the terminal and the subagent's turn is aborted", async () => {
		await outlive();
		await child("PermissionRequest", { toolName: "Bash", toolUseId: "c2" });
		appendFileSync(rollout("child"), record({ type: "turn_aborted", reason: "interrupted" }));
		await codexTurnWatches.check("task", "child");
		expect(status()).toBe("review-by-user");
		expect(agentPromptLedger.isPromptOpen("task", PANE)).toBe(false);
	});

	it("never reopens a finished task", async () => {
		await outlive();
		fixtures.task = { ...fixtures.task, status: "completed" };
		await child("PostToolUse", { toolName: "Bash", toolUseId: "c3" });
		await childStop();
		expect(status()).toBe("completed");
	});
});
