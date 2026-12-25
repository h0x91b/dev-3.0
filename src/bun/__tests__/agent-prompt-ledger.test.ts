import { describe, expect, it } from "vitest";
import type { AgentStatusHookEvent } from "../../shared/agent-hooks";
import type { TaskStatus } from "../../shared/types";
import { AgentPromptLedger } from "../agent-prompt-ledger";

/** The status-hook path in the positional shape the Codex cases were written in. */
class CodexQuestions extends AgentPromptLedger {
	apply(taskId: string, sessionId: string, event: AgentStatusHookEvent, status: TaskStatus, toolName?: string, toolUseId?: string, questionIds?: string[], answeredQuestionId?: string) {
		return this.applyStatusHook({ taskId, sessionId, event, status, harness: "codex", toolName, toolUseId, questionIds, answeredQuestionId });
	}
}

describe("AgentPromptLedger — Codex question status", () => {
	it("serializes overlapping hooks and recovers after a failed move", async () => {
		const state = new CodexQuestions();
		let release!: () => void;
		const gate = new Promise<void>(resolve => { release = resolve; });
		const order: string[] = [];
		const first = state.run("task", async () => { await gate; order.push("question"); });
		const second = state.run("task", async () => { order.push("stop"); });
		await state.run("other", async () => { order.push("other"); });
		expect(order).toEqual(["other"]);
		release();
		await Promise.all([first, second]);
		expect(order).toEqual(["other", "question", "stop"]);
		const failed = state.run("task", async () => { throw new Error("offline"); });
		const retry = state.run("task", async () => "retried");
		await expect(failed).rejects.toThrow("offline");
		await expect(retry).resolves.toBe("retried");
	});

	it("keeps one pane from clearing another pane's pending questions", () => {
		const state = new CodexQuestions();
		state.apply("task", "one", "PostToolUse", "in-progress", "request_user_input_async");
		expect(state.apply("task", "two", "UserPromptSubmit", "user-questions").pending).toBe(true);
		expect(state.apply("task", "two", "Stop", "user-questions").pending).toBe(true);
		expect(state.apply("task", "one", "UserPromptSubmit", "user-questions"))
			.toEqual({ pending: false, resumeStatus: "in-progress" });
	});
});

describe("AgentPromptLedger — Claude prompts gate their pane", () => {
	const tool = (toolName: string, toolUseId?: string, extra: { agentId?: string; sessionId?: string; paneId?: string } = {}) => ({
		taskId: "task",
		sessionId: extra.sessionId ?? "s1",
		paneId: extra.paneId ?? "%1",
		toolName,
		...(toolUseId ? { toolUseId } : {}),
		...(extra.agentId ? { agentId: extra.agentId } : {}),
	});

	it("opens on PermissionRequest and closes on the PostToolUse of the call before it", () => {
		const ledger = new AgentPromptLedger();
		const closed: string[] = [];
		ledger.onPromptClosed((taskId, paneId) => closed.push(`${taskId}/${paneId}`));
		ledger.claudePreToolUse(tool("Bash", "toolu_1"));
		expect(ledger.isPromptOpen("task", "%1")).toBe(false);
		ledger.claudePermissionRequest(tool("Bash"));
		expect(ledger.isPromptOpen("task", "%1")).toBe(true);
		expect(ledger.isPromptOpen("task", "%2")).toBe(false);
		ledger.claudePostToolUse(tool("Bash", "toolu_2"));
		expect(ledger.isPromptOpen("task", "%1")).toBe(true);
		ledger.claudePostToolUse(tool("Bash", "toolu_1"));
		expect(ledger.isPromptOpen("task", "%1")).toBe(false);
		expect(closed).toEqual(["task/%1"]);
	});

	it("closes on the session returning (next prompt, Stop, SessionEnd), the user's send-now, or the pane exiting", () => {
		const closers: Array<[string, (l: AgentPromptLedger) => void]> = [
			["session returned", (l) => l.claudeSessionReturned("task", "s1")],
			["pane closed", (l) => { l.closePane("task", "%1"); }],
		];
		for (const [name, close] of closers) {
			const ledger = new AgentPromptLedger();
			ledger.claudePreToolUse(tool("Bash", "toolu_1"));
			ledger.claudePermissionRequest(tool("Bash"));
			close(ledger);
			expect(ledger.isPromptOpen("task", "%1"), name).toBe(false);
		}
	});
});

describe("AgentPromptLedger — status-hook harnesses gate their pane", () => {
	type Harness = "codex" | "copilot" | "omp" | "pi" | "agy";
	type Extra = { toolName?: string; toolUseId?: string; promptEnd?: boolean; heartbeat?: boolean; sessionId?: string; paneId?: string };
	const hook = (ledger: AgentPromptLedger, harness: Harness, event: AgentStatusHookEvent, extra: Extra = {}) =>
		ledger.applyStatusHookGate({ taskId: "task", sessionId: extra.sessionId ?? "s1", event, harness, paneId: extra.paneId ?? "%1", ...extra });

	it("holds a Codex approval until its own call ends, through a parallel call of the same tool", () => {
		const ledger = new AgentPromptLedger();
		hook(ledger, "codex", "PreToolUse", { toolName: "Bash", toolUseId: "a" });
		hook(ledger, "codex", "PreToolUse", { toolName: "Bash", toolUseId: "b" });
		hook(ledger, "codex", "PermissionRequest", { toolName: "Bash", toolUseId: "a" });
		expect(ledger.isPromptOpen("task", "%1")).toBe(true);
		hook(ledger, "codex", "PostToolUse", { toolName: "Bash", toolUseId: "b" });
		expect(ledger.isPromptOpen("task", "%1")).toBe(true);
		hook(ledger, "codex", "PostToolUse", { toolName: "Bash", toolUseId: "a" });
		expect(ledger.isPromptOpen("task", "%1")).toBe(false);
	});
});

describe("AgentPromptLedger — waits beside the reporting conversation", () => {
	it("sees another session's open prompt or queued question, never the caller's own", () => {
		const ledger = new AgentPromptLedger();
		expect(ledger.waitingBeside("task", ["claude"])).toBe(false);
		ledger.claudePreToolUse({ taskId: "task", sessionId: "claude", toolName: "Bash", toolUseId: "c1", paneId: "%1" });
		ledger.claudePermissionRequest({ taskId: "task", sessionId: "claude", toolName: "Bash", paneId: "%1" });
		expect(ledger.waitingBeside("task", ["claude"])).toBe(false);
		expect(ledger.waitingBeside("task", ["codex", "pane:%2"])).toBe(true);
		expect(ledger.waitingBeside("other-task", ["codex"])).toBe(false);

		ledger.claudePostToolUse({ taskId: "task", sessionId: "claude", toolName: "Bash", toolUseId: "c1", paneId: "%1" });
		expect(ledger.waitingBeside("task", ["codex"])).toBe(false);

		ledger.applyStatusHook({ taskId: "task", sessionId: "codex", event: "PostToolUse", status: "in-progress", harness: "codex", toolName: "request_user_input_async", toolUseId: "q1", questionIds: ["q"] });
		expect(ledger.waitingBeside("task", ["codex"])).toBe(false);
		expect(ledger.waitingBeside("task", ["claude"])).toBe(true);
	});
});
