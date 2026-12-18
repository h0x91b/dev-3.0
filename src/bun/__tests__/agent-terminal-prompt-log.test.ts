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
import { AGENT_MESSAGE_BURST_SEPARATOR, wrapAgentMessage } from "../../shared/agent-message-envelope";
import { TERMINAL_PROMPT_PREVIEW_MAX_CHARS } from "../../shared/agent-terminal-prompt";
import { messageLogDir, readAgentMessageLog, resetAgentMessageLogPruneState } from "../agent-message-log";
import { noteDev3TypedPrompt, resetTypedPromptClaims } from "../agent-typed-prompt-claims";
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

describe("submissions dev3 caused", () => {
	it("does not record a peer message, which arrives wrapped", () => {
		const wrapped = wrapAgentMessage("do the thing", { taskId: "t-9", seq: 9 }, project.id, "the thing");
		expect(submit(wrapped)).toBe("envelope");
		expect(rows()).toHaveLength(0);
	});

	it("does not record the harness's subagent-completion prompt, slash-command scaffolding or a reminder, but records a tag further in", () => {
		// Observed on claude 2.1.267: finishing a Task subagent raises a SECOND
		// UserPromptSubmit in the same session, with its own prompt id and nothing
		// marking it as generated. dev3 typed none of it, so no receipt exists and
		// only the shape of the text can save it.
		const notification = "<task-notification>\n<task-id>a7a60b2f2e83f827c</task-id>\n<result>PONG</result>\n</task-notification>";
		expect(submit(notification), "subagent completion").toBe("machine-tagged");
		expect(submit("<command-name>/review</command-name>\nrun it"), "slash command").toBe("machine-tagged");
		expect(submit("<system-reminder>the plan is stale</system-reminder>"), "reminder").toBe("machine-tagged");
		expect(rows()).toHaveLength(0);

		expect(submit("why does <task-notification> keep showing up?"), "human prompt with a tag inside").toBe("recorded");
		expect(rows()).toHaveLength(1);
	});

	it("does not record a UI send, the launch-argument task brief, or a held burst: dev3 typed each of them", () => {
		// sendAgentMessageNow / scheduleMessage both go through deliverAgentPrompt,
		// which leaves this receipt, and both write their own row with origin "user".
		noteDev3TypedPrompt(task.id, "Please look at this diff hunk");
		expect(submit("Please look at this diff hunk"), "UI send").toBe("dev3-typed");

		noteDev3TypedPrompt(task.id, "Record terminal user messages reliably, without duplicates.");
		const asSubmitted = "Record terminal user messages reliably, without duplicates.\n\n# dev3 — Task Lifecycle Protocol\n…";
		expect(submit(asSubmitted), "task brief").toBe("dev3-typed");

		// A burst is several deliveries plus a trailer.
		noteDev3TypedPrompt(task.id, "first peer body, long enough to match");
		noteDev3TypedPrompt(task.id, "second peer body, long enough to match");
		const composed = [
			"first peer body, long enough to match",
			"second peer body, long enough to match",
			"<dev3-board>snapshot</dev3-board>",
		].join(AGENT_MESSAGE_BURST_SEPARATOR);
		expect(submit(composed), "held burst").toBe("dev3-typed");
		expect(rows()).toHaveLength(0);
	});

	it("records the human's next prompt after a receipt was spent", () => {
		noteDev3TypedPrompt(task.id, "a peer message with enough length");
		expect(submit("a peer message with enough length")).toBe("dev3-typed");
		expect(submit("now do what it said")).toBe("recorded");
		expect(rows()).toHaveLength(1);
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

	it("refuses an unidentified submission and ignores an empty one", () => {
		expect(submit("who sent this", { sessionId: null, submissionId: null })).toBe("unidentified");
		expect(submit("   ")).toBe("empty");
		expect(rows()).toHaveLength(0);
	});
});

// The hook is the only release a stranded turn has: dev3's text is in the box with no
// Enter after it. Synthetic payloads through the real seam — not a live harness run.
describe("a prompt-submit hook and a stranded held message", () => {
	const PEER = "<dev3-ai-message>peer report that landed without its Enter</dev3-ai-message>";

	async function strandedTurn() {
		const { agentMessageHoldKey, holdAgentMessage } = await import("../agent-message-hold");
		const { AGENT_MESSAGE_HOLD_IDLE_MS } = await import("../../shared/agent-message-hold-timing");
		const later = vi.fn(() => "landed" as const);
		holdAgentMessage(agentMessageHoldKey("tmux", task.id, "%1"), {
			text: PEER,
			bytes: 10,
			deliver: () => "landed",
			submit: () => "deferred",
		}, {});
		await vi.advanceTimersByTimeAsync(AGENT_MESSAGE_HOLD_IDLE_MS);
		holdAgentMessage(agentMessageHoldKey("tmux", task.id, "%1"), {
			text: "<dev3-ai-message>the message waiting behind it</dev3-ai-message>",
			bytes: 10,
			deliver: later,
			submit: () => "landed",
		}, {});
		return { later, idle: AGENT_MESSAGE_HOLD_IDLE_MS };
	}

	beforeEach(async () => {
		vi.useFakeTimers();
		(await import("../agent-message-hold")).resetAgentMessageHolds();
	});

	it("releases it when the submitted text contains the stranded message, and still suppresses the row", async () => {
		const { later, idle } = await strandedTurn();
		expect(submit(`${PEER}\nand the user's own line`)).toBe("envelope");
		await vi.advanceTimersByTimeAsync(idle + 1);
		expect(later).toHaveBeenCalledTimes(1);
		expect(rows()).toHaveLength(0);
		vi.useRealTimers();
	});

	it("keeps it for a submission that does not contain it: unmatched, collapsed paste, empty", async () => {
		const { later, idle } = await strandedTurn();
		expect(submit("an unrelated prompt from the user")).toBe("recorded");
		submit("[Pasted text #1 +2 lines]");
		submit("");
		await vi.advanceTimersByTimeAsync(idle * 4);
		expect(later).not.toHaveBeenCalled();
		const { pendingAgentMessageHoldCount } = await import("../agent-message-hold");
		expect(pendingAgentMessageHoldCount()).toBe(1);
		vi.useRealTimers();
	});
});

describe("a prompt-submit hook and the merge-completion offer hold", () => {
	it("hands every submission to the hold, even one that is only an envelope", () => {
		const text = "<dev3-pr-status>\nPR #7 merged. Wrap up now.\n</dev3-pr-status>";
		const burst = `<dev3-ai-message>peer</dev3-ai-message>\n\n${text}`;

		expect(submit(burst)).toBe("envelope");
		expect(submit(text)).toBe("machine-tagged");
		expect(submit("a plain user prompt")).toBe("recorded");

		expect(vi.mocked(releaseMergeOfferHoldOnSubmission).mock.calls).toEqual([
			[project, task.id, burst], [project, task.id, text], [project, task.id, "a plain user prompt"],
		]);
	});
});
