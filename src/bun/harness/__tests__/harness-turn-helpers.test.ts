import { describe, expect, it, vi } from "vitest";
import { ASK_USER_BATCH_REASON, ASK_USER_SHOWN, CANCELLED_TOOL_REASON, WITHDRAW_QUESTION_DONE, askUserExtension, askUserWaitingReason, cancelGuard, projectSessionEvent, projectTrustFor, thinkingLevelFor } from "../turn";
import { withoutTerminalSkills } from "../skills";

describe("projectTrustFor", () => {
	it("is false by default: nobody is there to answer a trust prompt", () => {
		expect(projectTrustFor({ foreignCode: false })).toBe(false);
	});

	it("follows the account's saved decision for the user's own code", () => {
		expect(projectTrustFor({ foreignCode: false, projectTrusted: true })).toBe(true);
	});

	it("never trusts foreign code, whatever was saved", () => {
		expect(projectTrustFor({ foreignCode: true, projectTrusted: true })).toBe(false);
	});
});

describe("projectSessionEvent", () => {
	it("sends only the delta of a message_update, not the whole partial message", () => {
		const projected = projectSessionEvent({
			type: "message_update",
			message: { content: "x".repeat(10_000) },
			assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0, partial: { content: "big" } },
		});
		expect(projected).toEqual({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "hi", contentIndex: 0 },
		});
	});

	it("passes other events through as plain data", () => {
		expect(projectSessionEvent({ type: "agent_settled", aborted: false })).toEqual({ type: "agent_settled", aborted: false });
	});

	it("keeps the type of an event that cannot be serialised", () => {
		const cyclic: Record<string, unknown> = { type: "tool_execution_end" };
		cyclic.self = cyclic;
		expect(projectSessionEvent(cyclic as { type: string })).toEqual({ type: "tool_execution_end", unserializable: true });
	});
});

describe("cancelGuard", () => {
	function load(signal: AbortSignal) {
		const handlers = new Map<string, (event: unknown, ctx: { abort: () => void }) => unknown>();
		const pi = { on: (event: string, handler: (event: unknown, ctx: { abort: () => void }) => unknown) => handlers.set(event, handler) };
		(cancelGuard(signal) as unknown as (api: typeof pi) => void)(pi);
		return handlers;
	}

	it("lets tools and runs through until the turn is cancelled", () => {
		const handlers = load(new AbortController().signal);
		const abort = vi.fn();
		expect(handlers.get("tool_call")?.({}, { abort })).toBeUndefined();
		handlers.get("agent_start")?.({}, { abort });
		expect(abort).not.toHaveBeenCalled();
	});

	it("blocks every tool call and stops the run at agent_start once cancelled", () => {
		const cancel = new AbortController();
		const handlers = load(cancel.signal);
		cancel.abort();
		const abort = vi.fn();
		expect(handlers.get("tool_call")?.({}, { abort })).toEqual({ block: true, reason: CANCELLED_TOOL_REASON, terminate: true });
		handlers.get("agent_start")?.({}, { abort });
		expect(abort).toHaveBeenCalledOnce();
	});
});

describe("askUserExtension (H4b-1)", () => {
	type Tool = { name: string; exposure: string; execute: (id: string, params: { question: string; options?: string[] }) => Promise<{ content: unknown[]; details: unknown; terminate?: boolean }> };
	function load(waiting?: string) {
		const handlers = new Map<string, (event: unknown, ctx?: { abort: () => void }) => unknown>();
		const tools: Tool[] = [];
		const asked: unknown[] = [];
		const withdrawn: unknown[] = [];
		const pi = {
			on: (event: string, handler: (event: unknown, ctx?: { abort: () => void }) => unknown) => handlers.set(event, handler),
			registerTool: (tool: Tool) => tools.push(tool),
		};
		const carried = waiting === undefined ? undefined : { toolCallId: "q-waiting", question: waiting };
		(askUserExtension((question) => asked.push(question), carried, (closed) => withdrawn.push(closed)) as unknown as (api: typeof pi) => void)(pi);
		const assistant = (...calls: string[]) =>
			handlers.get("message_end")?.({ message: { role: "assistant", content: calls.map((name, i) => ({ type: "toolCall", id: `${name}-${i}`, name })) } });
		return { handlers, tool: tools[0], tools, asked, withdrawn, assistant, call: (toolCallId: string) => handlers.get("tool_call")?.({ toolCallId }) };
	}

	it("offers withdraw_question only beside a waiting question, closing that one question once, with its reason", async () => {
		expect(load().tools.map((tool) => tool.name)).toEqual(["ask_user"]);
		const { tools, withdrawn } = load("Which database?");
		const withdraw = tools.find((tool) => tool.name === "withdraw_question") as unknown as { exposure: string; execute: (id: string, params: { reason: string }) => Promise<{ content: { text: string }[]; details: unknown }> };
		expect(withdraw.exposure).toBe("model-only");
		await expect(withdraw.execute("w-0", { reason: "  \n " })).rejects.toThrow(/needs a short reason/);
		expect(withdrawn).toEqual([]);
		const done = await withdraw.execute("w-1", { reason: "  Resolved:\n the user   picked SQLite above " + "x".repeat(400) });
		expect(done.content[0].text).toBe(WITHDRAW_QUESTION_DONE);
		expect(withdrawn).toEqual([{ toolCallId: "q-waiting", reason: `Resolved: the user picked SQLite above ${"x".repeat(400)}`.slice(0, 200) }]);
		expect((await withdraw.execute("w-2", { reason: "again" })).content[0].text).toMatch(/Already withdrawn/);
		expect(withdrawn).toHaveLength(1);
	});

	it("lets the agent ask anew once it withdrew the question it was sent beside", async () => {
		const { tools, asked } = load("Which database?");
		const [ask, withdraw] = tools as unknown as { execute: (id: string, params: Record<string, unknown>) => Promise<unknown> }[];
		await expect(ask.execute("a-0", { question: "Which port?" })).rejects.toThrow(/still waits/);
		await withdraw.execute("w-0", { reason: "Obsolete" });
		await ask.execute("a-1", { question: "Which port?" });
		expect(asked).toEqual([expect.objectContaining({ toolCallId: "a-1", question: "Which port?" })]);
	});

	it("registers ask_user for the model only, ending the turn on a trimmed, bounded question", async () => {
		const { tool, asked } = load();
		expect(tool).toMatchObject({ name: "ask_user", exposure: "model-only" });
		const result = await tool.execute("call-1", { question: "  Which one?  ", options: [" A ", "", "  ", ...Array.from({ length: 8 }, (_, i) => `o${i}`), "x".repeat(500)] });
		const question = { toolCallId: "call-1", question: "Which one?", options: ["A", "o0", "o1", "o2", "o3", "o4"] };
		expect(result).toEqual({ content: [{ type: "text", text: ASK_USER_SHOWN }], details: question, terminate: true });
		expect(asked).toEqual([question]);
		expect((await tool.execute("call-2", { question: "x".repeat(5_000), options: ["y".repeat(500)] })).details).toEqual({
			toolCallId: "call-2",
			question: "x".repeat(2_000),
			options: ["y".repeat(200)],
		});
	});

	it("refuses a question while an earlier one waits, holds nothing back, and lets the run go on", async () => {
		const { tool, asked, assistant, call, handlers } = load("Which database?");
		assistant("ask_user", "bash");
		expect(call("bash-1")).toBeUndefined();
		await expect(tool.execute("ask_user-0", { question: "Which port?" })).rejects.toThrow(askUserWaitingReason("Which database?"));
		expect(asked).toEqual([]);
		const abort = vi.fn();
		handlers.get("turn_start")?.({}, { abort });
		expect(abort).not.toHaveBeenCalled();
		expect(askUserWaitingReason("q".repeat(1_000))).toContain(`"${"q".repeat(299)}…"`);
	});

	it("blocks, and terminates, every other call of the message that asks, and only of that message", () => {
		const { assistant, call } = load();
		assistant("bash", "read");
		expect(call("bash-0")).toBeUndefined();
		assistant("ask_user", "bash");
		expect(call("ask_user-0")).toBeUndefined();
		expect(call("bash-1")).toEqual({ block: true, reason: ASK_USER_BATCH_REASON, terminate: true });
		assistant("bash");
		expect(call("bash-0")).toBeUndefined();
	});

	it("keeps an asked question and cuts the next model turn at its start, whatever its batch did (review 2576 B1)", async () => {
		const { tool, asked, assistant, handlers } = load();
		const abort = vi.fn();
		handlers.get("turn_start")?.({}, { abort });
		expect(abort).not.toHaveBeenCalled();
		assistant("ask_user", "bash");
		await tool.execute("ask_user-0", { question: "Which?" });
		assistant();
		expect(asked).toEqual([expect.objectContaining({ question: "Which?" })]);
		handlers.get("turn_start")?.({}, { abort });
		expect(abort).toHaveBeenCalledTimes(1);
	});

	it("refuses a blank question, so the model retries instead of the task waiting on nothing (review 2576 W3)", async () => {
		const { tool, asked } = load();
		await expect(tool.execute("call-1", { question: "  \n " })).rejects.toThrow(/needs a question/);
		expect(asked).toEqual([]);
	});
});

describe("withoutTerminalSkills (H4c)", () => {
	it("drops the terminal agent's dev3 skills and keeps every other skill and diagnostic", () => {
		const base = { skills: [{ name: "dev3" }, { name: "dev3-tmux" }, { name: "dev3-artifact" }, { name: "review" }], diagnostics: [{ message: "x" }] };
		expect(withoutTerminalSkills(base)).toEqual({ skills: [{ name: "dev3-artifact" }, { name: "review" }], diagnostics: [{ message: "x" }] });
	});
});

describe("thinkingLevelFor (H8 item 4)", () => {
	const settings = (perModel?: string, global?: string) => ({ getModelThinkingLevel: () => perModel, getDefaultThinkingLevel: () => global });
	const model = { provider: "p", id: "m" };
	it("takes the task's pick, else the account's per-model then global default, else pi's, never the session's last one", () => {
		expect(thinkingLevelFor("high", settings("low", "minimal"), model, "medium")).toBe("high");
		expect(thinkingLevelFor(undefined, settings("low", "minimal"), model, "medium")).toBe("low");
		expect(thinkingLevelFor(undefined, settings(undefined, "minimal"), model, "medium")).toBe("minimal");
		expect(thinkingLevelFor(undefined, settings(), model, "medium")).toBe("medium");
		expect(thinkingLevelFor(undefined, settings("low"), undefined, "medium")).toBe("medium");
	});
});
