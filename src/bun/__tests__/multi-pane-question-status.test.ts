import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Task } from "../../shared/types";

const fixtures = vi.hoisted(() => ({ task: {} as Task }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: async () => ({ project: { id: "project", autoReviewEnabled: false }, task: fixtures.task }),
}));
vi.mock("../rpc-handlers", () => ({
	moveTask: vi.fn(async (params) => {
		if (String(params.ifStatus).split(",").includes(fixtures.task.status)) fixtures.task = { ...fixtures.task, status: params.newStatus };
		return fixtures.task;
	}),
	getPushMessage: vi.fn(() => null),
}));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}), taskCodexHomes: vi.fn(async () => []) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../task-sessions", () => ({ rememberTaskSession: vi.fn() }));

import { agentHandlers } from "../cli-socket/agent-commands";
import { claudePromptHookHandlers } from "../cli-socket/claude-prompt-hook-commands";
import { hookMailboxHandlers } from "../cli-socket/hook-mailbox-commands";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { claudeApprovals } from "../claude-approval-state";
import { claudeSessionWatches } from "../claude-session-watch";
import { forgetApprovalResumeStatus } from "../approval-resume-status";
import { _resetExtraAgentExitForTests } from "../extra-agent-exit";
import { addAgyPending, removeAgyPending } from "../agy-session-state";

// The seq:320 incident: a Claude main pane and a Codex extra pane in one task.
const CLAUDE = { paneId: "%85", sessionId: "claude-session" };
const CODEX = { paneId: "%87", sessionId: "codex-session" };
const ctx = {} as Parameters<NonNullable<typeof agentHandlers["task.agentHook"]>>[1];
const base = () => ({ taskId: "task", projectId: "project" });

let directory: string;
let call = 0;

function claudeMainState(status: "busy" | "idle") {
	writeFileSync(join(directory, `${process.pid}.json`), JSON.stringify({
		pid: process.pid, startedAt: 1, sessionId: CLAUDE.sessionId, cwd: directory,
		kind: "interactive", entrypoint: "cli", status, statusUpdatedAt: Date.now() + call,
	}));
}

const claude = {
	prompt: () => agentHandlers["task.promptSubmitted"]!({ ...base(), harness: "claude", prompt: "go", ...CLAUDE, sessionStateDirectory: directory }, ctx),
	pre: (toolUseId: string, toolName = "Bash") => claudePromptHookHandlers["task.claudePreToolUse"]!({ ...base(), ...CLAUDE, toolName, toolUseId }, ctx),
	permission: (toolName = "Bash") => claudePromptHookHandlers["task.claudePermissionRequest"]!({ ...base(), ...CLAUDE, toolName }, ctx),
	post: (toolUseId: string, toolName = "Bash") => hookMailboxHandlers["task.claudePostToolUse"]!({ ...base(), ...CLAUDE, toolName, toolUseId }, ctx),
	stop: () => agentHandlers["task.claudeTurnEnded"]!({ ...base(), ...CLAUDE, stopTarget: "review-by-user" }, ctx),
};

function codexHook(event: string, extra: Record<string, unknown> = {}) {
	return agentHandlers["task.agentHook"]!({ ...base(), harness: "codex", ...CODEX, event, ...extra }, ctx);
}
const codex = {
	prompt: () => codexHook("UserPromptSubmit", { prompt: "review" }),
	pre: (toolUseId: string) => codexHook("PreToolUse", { toolName: "Bash", toolUseId }),
	permission: (toolUseId: string) => codexHook("PermissionRequest", { toolName: "Bash", toolUseId }),
	post: (toolUseId: string) => codexHook("PostToolUse", { toolName: "Bash", toolUseId }),
	stop: () => codexHook("Stop"),
	ask: (toolUseId: string) => codexHook("PostToolUse", { toolName: "request_user_input_async", toolUseId, questionIds: ["q"] }),
	exited: () => agentHandlers["agent.exited"]!({ ...base(), sessionId: "codex-launch", paneId: CODEX.paneId, exitCode: 0 }, ctx),
};

beforeEach(() => {
	vi.clearAllMocks();
	_resetExtraAgentExitForTests();
	agentPromptLedger.reset();
	claudeApprovals.forgetTask("task");
	forgetApprovalResumeStatus(`task:${CODEX.sessionId}`);
	directory = mkdtempSync(join(tmpdir(), "multi-pane-question-status-"));
	fixtures.task = {
		id: "task", projectId: "project", status: "in-progress", worktreePath: directory,
		sessionState: { panes: [
			{ ...CLAUDE, agentCmd: "claude", agentId: null, configId: null, main: true },
			{ ...CODEX, agentCmd: "codex", agentId: null, configId: null, main: false },
		] },
	} as Task;
	claudeMainState("busy");
});
afterEach(() => { claudeSessionWatches.close(); rmSync(directory, { recursive: true, force: true }); });

describe("a question in one pane while another pane works", () => {
	it("keeps the card in Has Questions while the Claude pane waits and the Codex pane keeps working, then stops", async () => {
		await claude.prompt();
		await codex.prompt();
		await claude.pre("c-1");
		await claude.permission();
		expect(fixtures.task.status).toBe("user-questions");

		await codex.pre("x-1");
		await codex.post("x-1");
		expect(fixtures.task.status).toBe("user-questions");
		await codex.stop();
		expect(fixtures.task.status).toBe("user-questions");

		await claude.post("c-1");
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("keeps the card in Has Questions while the Codex pane waits and the Claude pane keeps working, then stops", async () => {
		await claude.prompt();
		await codex.prompt();
		await codex.pre("x-1");
		await codex.permission("x-1");
		expect(fixtures.task.status).toBe("user-questions");

		await claude.pre("c-1");
		await claude.post("c-1");
		expect(fixtures.task.status).toBe("user-questions");
		claudeMainState("idle");
		await claude.stop();
		expect(fixtures.task.status).toBe("user-questions");

		await codex.post("x-1");
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("holds for a Claude AskUserQuestion picker the same way", async () => {
		await claude.prompt();
		await codex.prompt();
		await claude.pre("ask-1", "AskUserQuestion");
		await claude.permission("AskUserQuestion");
		expect(fixtures.task.status).toBe("user-questions");
		await codex.pre("x-1");
		await codex.post("x-1");
		expect(fixtures.task.status).toBe("user-questions");
	});

	it("still lets a pane's own answered prompt move the card back when no other pane waits", async () => {
		await claude.prompt();
		await claude.pre("c-1");
		await claude.permission();
		expect(fixtures.task.status).toBe("user-questions");
		await claude.post("c-1");
		expect(fixtures.task.status).toBe("in-progress");

		await codex.pre("x-1");
		await codex.permission("x-1");
		expect(fixtures.task.status).toBe("user-questions");
		await codex.post("x-1");
		expect(fixtures.task.status).toBe("in-progress");
	});
});

describe("a Codex extra pane's Stop", () => {
	it("leaves the card working while the Claude main pane is mid-turn", async () => {
		await claude.prompt();
		await codex.prompt();
		await codex.stop();
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("moves the card once the main pane is back at its input", async () => {
		await claude.prompt();
		await codex.prompt();
		claudeMainState("idle");
		await codex.stop();
		expect(fixtures.task.status).toBe("review-by-user");
	});
});

describe("waits that outlive or sit outside the ledger", () => {
	it("lets the other panes move the card once a Codex pane with an unanswered async question exits", async () => {
		await claude.prompt();
		await codex.prompt();
		await codex.ask("q-1");
		await codex.stop();
		expect(fixtures.task.status).toBe("user-questions");

		await claude.pre("c-1");
		expect(fixtures.task.status).toBe("user-questions");
		await codex.exited();
		await claude.post("c-1");
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("holds the card for an agy pane's wait and lets it go once that wait ends", async () => {
		fixtures.task = { ...fixtures.task, status: "user-questions" };
		addAgyPending("task", "%90", Date.now(), "%90");
		try {
			await claude.prompt();
			await codex.pre("x-1");
			expect(fixtures.task.status).toBe("user-questions");
		} finally {
			removeAgyPending("task", "%90");
		}
		await codex.post("x-1");
		expect(fixtures.task.status).toBe("in-progress");
	});
});
