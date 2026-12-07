import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Task, TaskStatus } from "../../shared/types";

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
import { claudeApprovals } from "../claude-approval-state";
import { _resetExtraAgentExitForTests } from "../extra-agent-exit";

const MAIN = { paneId: "%1", sessionId: "main-session" };
const EXTRA = { paneId: "%2", sessionId: "extra-session" };
type Agent = typeof MAIN;

let directory: string;
let timestamp: number;

/** The main agent's native Claude session file, which the idle watch reads. */
function mainState(status: "busy" | "idle") {
	writeFileSync(join(directory, `${process.pid}.json`), JSON.stringify({
		pid: process.pid, startedAt: 1, sessionId: MAIN.sessionId, cwd: directory,
		kind: "interactive", entrypoint: "cli", status, statusUpdatedAt: ++timestamp,
	}));
}

const base = () => ({ taskId: "task", projectId: "project" });
async function prompt(agent: Agent, observed = agent === MAIN) {
	await agentHandlers["task.promptSubmitted"]!({
		...base(), harness: "claude", prompt: "fixture", ...agent,
		...(observed ? { sessionStateDirectory: directory } : {}),
	});
}
async function stop(agent: Agent, stopTarget: TaskStatus = "review-by-ai") {
	await agentHandlers["task.claudeTurnEnded"]!({ ...base(), ...agent, stopTarget });
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetExtraAgentExitForTests();
	claudeApprovals.forgetTask("task");
	directory = mkdtempSync(join(tmpdir(), "claude-extra-pane-stop-"));
	timestamp = 10;
	fixtures.task = {
		id: "task", projectId: "project", status: "in-progress", worktreePath: directory,
		sessionState: { panes: [
			{ ...MAIN, agentCmd: "claude", agentId: null, configId: null, main: true },
			{ ...EXTRA, agentCmd: "claude", agentId: null, configId: null, main: false },
		] },
	} as Task;
	mainState("busy");
});
afterEach(() => { claudeSessionWatches.close(); rmSync(directory, { recursive: true, force: true }); });

describe("a Stop beside the task's own agent", () => {
	it("leaves the card working while the main pane agent is mid-turn, then follows the main Stop", async () => {
		await prompt(MAIN);
		await prompt(EXTRA);
		await stop(EXTRA);
		expect(fixtures.task.status).toBe("in-progress");
		await stop(MAIN);
		expect(fixtures.task.status).toBe("review-by-ai");
	});

	it("holds a paneless background session's Stop the same way", async () => {
		await prompt(MAIN);
		await agentHandlers["task.claudeTurnEnded"]!({ ...base(), sessionId: "background", paneless: true, stopTarget: "review-by-ai" });
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("keeps an AI review in progress while its main agent still works", async () => {
		await prompt(MAIN);
		fixtures.task.status = "review-by-ai";
		await prompt(EXTRA);
		await stop(EXTRA);
		expect(fixtures.task.status).toBe("review-by-ai");
	});

	it("returns the extra agent's own approval wait to the working lane", async () => {
		await prompt(MAIN);
		await prompt(EXTRA);
		await claudeApprovals.run("task", async () => {
			claudeApprovals.apply("task", "in-progress", "PermissionRequest", { sessionId: EXTRA.sessionId });
		});
		fixtures.task.status = "user-questions";
		await stop(EXTRA);
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("moves the card once the main agent has stopped", async () => {
		await prompt(MAIN);
		await stop(MAIN, "review-by-user");
		fixtures.task.status = "in-progress";
		await prompt(EXTRA);
		await stop(EXTRA, "review-by-user");
		expect(fixtures.task.status).toBe("review-by-user");
	});

	it("moves the card when the main agent went idle without a Stop (Escape)", async () => {
		await prompt(MAIN);
		await prompt(EXTRA);
		mainState("idle");
		await stop(EXTRA, "review-by-user");
		expect(fixtures.task.status).toBe("review-by-user");
	});

	it("holds beside a main agent nothing observes until its own turn ends", async () => {
		await prompt(MAIN, false);
		await prompt(EXTRA);
		await stop(EXTRA, "review-by-user");
		expect(fixtures.task.status).toBe("in-progress");
	});

	it("stops holding once a main agent that died mid-turn has exited", async () => {
		await prompt(MAIN);
		await prompt(EXTRA);
		unlinkSync(join(directory, `${process.pid}.json`));
		await stop(EXTRA, "review-by-user");
		expect(fixtures.task.status).toBe("in-progress");
		await agentHandlers["agent.exited"]!({ ...base(), sessionId: "main-launch", paneId: MAIN.paneId, exitCode: 0 });
		await prompt(EXTRA);
		await stop(EXTRA, "review-by-user");
		expect(fixtures.task.status).toBe("review-by-user");
	});
});
