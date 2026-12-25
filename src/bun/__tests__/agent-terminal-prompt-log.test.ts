/**
 * Recording a terminal submission as the user's — read back off a real log file,
 * never asserted against the writer.
 *
 * Every suppression case here is a way dev3 itself causes a `UserPromptSubmit`:
 * a peer message, the Send-to-agent and Send-later paths (which write their own
 * row already), a held burst, and the task brief handed over as a launch
 * argument. If any of them starts producing a row, the traffic graph gains a
 * human who never typed, or counts one message twice.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";

const home = vi.hoisted(() => require("node:fs").mkdtempSync(`${require("node:os").tmpdir()}/dev3-termprompt-`) as string);
vi.mock("../paths", () => ({ DEV3_HOME: home, OPS_DIR: `${home}/ops`, SANDBOX_DIR: `${home}/sandbox` }));
vi.mock("../git", () => ({
	projectSlug: (p: string) => p.replace(/^\//, "").replaceAll("/", "-"),
}));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: vi.fn(() => vi.fn()) }));
vi.mock("../agent-message-log-watch", () => ({ noteLocalMessageLogAppend: vi.fn() }));
vi.mock("../pr-watch-runner", () => ({ releaseMergeOfferHoldOnSubmission: vi.fn() }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import type { Project, Task } from "../../shared/types";
import { isUserOrigin } from "../../shared/agent-message-log";
import { TERMINAL_PROMPT_PREVIEW_MAX_CHARS } from "../../shared/agent-terminal-prompt";
import { messageLogDir, readAgentMessageLog, resetAgentMessageLogPruneState } from "../agent-message-log";
import { resetTypedPromptClaims } from "../agent-typed-prompt-claims";
import { recordTerminalPromptSubmission, resetPromptSubmissionMemory } from "../agent-terminal-prompt-log";
import { releaseMergeOfferHoldOnSubmission } from "../pr-watch-runner";

const project = { id: "proj-1", name: "Proj", path: "/Users/x/repo" } as unknown as Project;
const task = { id: "task-12345678", projectId: "proj-1", seq: 1848, title: "Worker" } as unknown as Task;

function submit(prompt: string, overrides: Record<string, unknown> = {}) {
	return recordTerminalPromptSubmission({
		project,
		task,
		harness: "claude",
		prompt,
		sessionId: "session-1",
		submissionId: `prompt-${Math.random()}`,
		...overrides,
	});
}

function rows() {
	return readAgentMessageLog(project).rows;
}

beforeEach(() => {
	vi.mocked(releaseMergeOfferHoldOnSubmission).mockClear();
	rmSync(messageLogDir(project), { recursive: true, force: true });
	resetAgentMessageLogPruneState();
	resetTypedPromptClaims();
	resetPromptSubmissionMemory();
});

describe("a prompt dev3 did not cause", () => {
	it("is written as the user's, addressed to the task whose pane it was typed in", () => {
		expect(submit("please rebase this branch")).toBe("recorded");

		const [row] = rows();
		expect(row).toBeDefined();
		expect(isUserOrigin(row!)).toBe(true);
		expect(row!.fromTaskId).toBeNull();
		expect(row!.toTaskId).toBe(task.id);
		expect(row!.toSeq).toBe(1848);
		expect(row!.body).toBe("please rebase this branch");
	});

	it("stores a preview, never the prompt", () => {
		submit(`${"x".repeat(500)} SECRET-TAIL`);

		const [row] = rows();
		expect(row!.body.length).toBeLessThanOrEqual(TERMINAL_PROMPT_PREVIEW_MAX_CHARS);
		expect(row!.body).not.toContain("SECRET-TAIL");
	});
});

describe("exactly once", () => {
	it("writes one row per submission id: a repeated report is a duplicate, the same text twice is two rows", () => {
		expect(submit("ship it", { submissionId: "prompt-7" })).toBe("recorded");
		expect(submit("ship it", { submissionId: "prompt-7" })).toBe("duplicate");
		expect(rows()).toHaveLength(1);

		submit("again", { submissionId: "prompt-1" });
		submit("again", { submissionId: "prompt-2" });
		expect(rows()).toHaveLength(3);
	});
});

