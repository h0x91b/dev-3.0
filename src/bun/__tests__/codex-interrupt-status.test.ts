import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
	pushCliAttention: vi.fn(),
}));
vi.mock("../cli-socket/pane-sessions", () => ({ capturePaneSession: vi.fn(async () => {}), taskCodexHomes: vi.fn(async () => []) }));
vi.mock("../agent-terminal-prompt-log", () => ({ recordTerminalPromptSubmission: vi.fn(() => "suppressed") }));
vi.mock("../task-sessions", () => ({ rememberTaskSession: vi.fn() }));
vi.mock("../codex-resume-home", () => ({ isInteractiveCodexConversation: vi.fn(async () => true) }));

import { agentHandlers } from "../cli-socket/agent-commands";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { agentApprovals } from "../agent-approval-state";
import { isInteractiveCodexConversation } from "../codex-resume-home";
import { codexTurnWatches } from "../codex-turn-watch";
import { _resetExtraAgentExitForTests } from "../extra-agent-exit";
import { moveTask } from "../rpc-handlers";

const MAIN = { sessionId: "main-session", paneId: "%1" };
const EXTRA = { sessionId: "extra-session", paneId: "%2" };
const ctx = {} as Parameters<NonNullable<typeof agentHandlers["task.agentHook"]>>[1];
let directory: string;

const rollout = (id: string) => join(directory, `rollout-${id}.jsonl`);
const record = (payload: object) => `${JSON.stringify({ type: "event_msg", payload })}\n`;
const hook = (event: string, extra: Record<string, unknown> = {}, pane = MAIN) =>
	agentHandlers["task.agentHook"]!({ taskId: "task", projectId: "project", harness: "codex", ...pane, event, transcriptPath: rollout(pane.sessionId), ...extra }, ctx);
const status = () => fixtures.task.status;

beforeEach(() => {
	vi.clearAllMocks();
	_resetExtraAgentExitForTests();
	agentPromptLedger.reset();
	agentApprovals.forgetTask("task");
	directory = mkdtempSync(join(tmpdir(), "codex-interrupt-status-"));
	for (const id of [MAIN.sessionId, EXTRA.sessionId, "child"]) writeFileSync(rollout(id), "");
	fixtures.task = {
		id: "task", projectId: "project", status: "in-progress", worktreePath: directory,
		sessionState: { panes: [
			{ ...MAIN, agentCmd: "codex", agentId: null, configId: null, main: true },
			{ ...EXTRA, agentCmd: "codex", agentId: null, configId: null, main: false },
		] },
	} as Task;
});
afterEach(() => { codexTurnWatches.close(); rmSync(directory, { recursive: true, force: true }); });

describe("Esc in a Codex session", () => {
	it("moves the card to Has Questions with no badge, as for Claude, and the next prompt takes it back", async () => {
		await hook("UserPromptSubmit");
		await hook("Interrupt");
		expect(status()).toBe("user-questions");
		expect(moveTask).toHaveBeenLastCalledWith(expect.objectContaining({ newStatus: "user-questions", skipQuestionsBadge: true }));
		await hook("UserPromptSubmit");
		expect(status()).toBe("in-progress");
	});

	it("does the same from the rollout when the hook was lost", async () => {
		await hook("UserPromptSubmit");
		appendFileSync(rollout(MAIN.sessionId), record({ type: "turn_aborted", reason: "interrupted" }));
		await codexTurnWatches.check("task", MAIN.sessionId);
		expect(status()).toBe("user-questions");
	});

	it("leaves the card working when a newer turn has already begun", async () => {
		await hook("UserPromptSubmit");
		appendFileSync(rollout(MAIN.sessionId), record({ type: "turn_aborted", reason: "interrupted" }));
		// The rollout is read, and the next prompt is handled before what it said.
		await Promise.all([hook("UserPromptSubmit"), codexTurnWatches.check("task", MAIN.sessionId)]);
		expect(status()).toBe("in-progress");

		appendFileSync(rollout(MAIN.sessionId), record({ type: "turn_aborted", reason: "replaced" }));
		await codexTurnWatches.check("task", MAIN.sessionId);
		expect(status()).toBe("in-progress");
	});

	it("leaves a finished turn in review", async () => {
		await hook("UserPromptSubmit");
		await hook("Stop");
		await hook("Interrupt");
		expect(status()).toBe("review-by-user");
	});

	it("stays while another pane works, and no longer counts as busy beside it", async () => {
		await hook("UserPromptSubmit");
		await hook("UserPromptSubmit", {}, EXTRA);
		await hook("Interrupt");
		expect(status()).toBe("in-progress");
		await hook("Stop", {}, EXTRA);
		expect(status()).toBe("review-by-user");
	});

	it("ignores an interrupted codex exec run by the agent itself", async () => {
		await hook("UserPromptSubmit");
		vi.mocked(isInteractiveCodexConversation).mockResolvedValueOnce(false);
		await hook("Interrupt", {}, { ...MAIN, sessionId: "exec-session" });
		expect(status()).toBe("in-progress");
	});

	it("keeps waiting for the user while a subagent of the interrupted turn works on and ends", async () => {
		const child = { agentId: "child", transcriptPath: rollout("child") };
		await hook("UserPromptSubmit");
		await hook("SubagentStart", child);
		await hook("Interrupt");
		await hook("PostToolUse", { ...child, toolName: "Bash", toolUseId: "c1" });
		await hook("SubagentStop", child);
		expect(status()).toBe("user-questions");
	});
});
