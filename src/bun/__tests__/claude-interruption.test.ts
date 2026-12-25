import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Task } from "../../shared/types";

const fixtures = vi.hoisted(() => ({ task: {} as Task }));
vi.mock("../cli-socket/task-resolution", () => ({
	resolveTaskFromParams: async () => ({ project: { id: "project" }, task: fixtures.task }),
}));
vi.mock("../rpc-handlers", () => ({
	moveTask: vi.fn(async (params) => {
		if (fixtures.task.status === params.ifStatus) fixtures.task = { ...fixtures.task, status: params.newStatus };
		return fixtures.task;
	}),
}));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));

import { agentHandlers } from "../cli-socket/agent-commands";
import { claudeSessionWatches } from "../claude-session-watch";
import { moveTask } from "../rpc-handlers";

let directory: string;
let params: Record<string, unknown>;
let timestamp: number;
function state(status: string, extra = {}) {
	writeFileSync(join(directory, `${process.pid}.json`), JSON.stringify({
		pid: process.pid, startedAt: 1, sessionId: "session", cwd: directory,
		kind: "interactive", entrypoint: "cli", status, statusUpdatedAt: ++timestamp, ...extra,
	}));
}
async function prompt() { await agentHandlers["task.promptSubmitted"]!(params); }
async function idle() { state("idle"); await claudeSessionWatches.check("task", "%1"); }

beforeEach(() => {
	vi.clearAllMocks();
	directory = mkdtempSync(join(tmpdir(), "claude-interruption-"));
	timestamp = 10;
	fixtures.task = {
		id: "task", projectId: "project", status: "in-progress", worktreePath: directory,
		sessionState: { panes: [{ paneId: "%1", sessionId: "session", agentCmd: "claude", agentId: null, configId: null }] },
	} as Task;
	params = { taskId: "task", projectId: "project", harness: "claude", paneId: "%1", sessionId: "session", prompt: "fixture", sessionStateDirectory: directory };
	state("busy");
});
afterEach(() => { claudeSessionWatches.close(); rmSync(directory, { recursive: true, force: true }); });

describe("Claude interruption lifecycle", () => {
	it("leaves working after Escape without a Stop hook, and handles the next prompt", async () => {
		await prompt();
		await idle();
		expect(fixtures.task.status).toBe("user-questions");
		state("busy");
		await prompt();
		expect(fixtures.task.status).toBe("in-progress");
		await idle();
		expect(fixtures.task.status).toBe("user-questions");
		expect(moveTask).toHaveBeenCalledTimes(3);
		// Parking after Escape raises no questions badge.
		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "user-questions", skipQuestionsBadge: true }));
	});

	it("preserves normal Stop's review lane", async () => {
		const status = "review-by-ai";
		await prompt();
		await agentHandlers["task.claudeTurnEnded"]!(params);
		fixtures.task.status = status;
		await idle();
		expect(fixtures.task.status).toBe(status);
		expect(moveTask).not.toHaveBeenCalled();
	});

	it("observes agent-to-agent prompts without treating submission as interruption", async () => {
		params.prompt = "<dev3-ai-message>Fixture agent input</dev3-ai-message>";
		await prompt();
		expect(moveTask).not.toHaveBeenCalled();
		await agentHandlers["task.claudeTurnEnded"]!(params);
		await idle();
		expect(moveTask).not.toHaveBeenCalled();
	});
});
