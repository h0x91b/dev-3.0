import { describe, expect, it, vi } from "vitest";
import type { HarnessParkedCall } from "../../../shared/harness-conversation";
import { APPROVAL_MESSAGE_TYPE, APPROVED_OUTPUT_LIMIT, approvalGate, approvalMessage, ApprovedCalls, approvedTool, argsHash, CHANGED_AFTER_APPROVAL_REASON, type LiveConfirm, isGatedTool, NEVER_ASKED_REASON, PARKED_BATCH_REASON, PARKED_REASON, RULES_FIRST_REASON, runsOnlyInItsTurn, TOOL_REPLACED_REASON } from "../approvals";

describe("which calls wait for an approval (H4b-2a)", () => {
	it("lets through only pi's own read-only built-ins and dev3's own tools, by who registered them (review 2577 W3)", () => {
		for (const name of ["read", "grep", "find", "ls"]) expect(isGatedTool(name, `builtin:${name}`)).toBe(false);
		expect(isGatedTool("ask_user", "<inline:dev3-ask-user>")).toBe(false);
		expect(isGatedTool("tool_search", "<inline:tool-search>")).toBe(false);
		expect(isGatedTool("background_command", "<inline:dev3-background>")).toBe(false);
		expect(isGatedTool("background_command", "<inline:someone-else>")).toBe(true);
		for (const name of ["bash", "edit", "write", "codemode", "mcp_tool"]) expect(isGatedTool(name, `builtin:${name}`)).toBe(true);
		// An extension that replaces `ls`, or a question tool from anyone else, is gated whatever its name.
		expect(isGatedTool("ls", "/home/u/.pi/extensions/ls.ts")).toBe(true);
		expect(isGatedTool("ask_user", "<inline:someone-else>")).toBe(true);
		expect(isGatedTool("read", undefined)).toBe(true);
	});

	it("lets only dev3's own terminal reader run without an approval", () => {
		expect(isGatedTool("read_terminal", "<inline:dev3-terminal>")).toBe(false);
		expect(isGatedTool("read_terminal", "/some/extension.ts")).toBe(true);
	});

	it("lets only dev3's own topic, decision and own-task tools run without an approval, and only in their turn", () => {
		for (const [name, extension] of [["manage_topic", "dev3-topics"], ["settle_question", "dev3-topics"], ["report_decision", "dev3-own-decisions"], ["report_news", "dev3-own-decisions"], ["describe_task", "dev3-own-task"]]) {
			expect(isGatedTool(name, `<inline:${extension}>`)).toBe(false);
			expect(isGatedTool(name, "/some/extension.ts")).toBe(true);
			expect(runsOnlyInItsTurn(name, `<inline:${extension}>`)).toBe(true);
		}
	});
});

describe("approvalGate", () => {
	type Handler = (event: unknown, ctx: { abort: () => void }) => unknown;
	const builtins = ["read", "grep", "find", "ls", "bash"].map((name) => ({ name, sourceInfo: { path: `builtin:${name}` } }));
	function load(tools: { name: string; sourceInfo?: { path: string }; annotations?: { readOnlyHint?: boolean } }[] = [], confirm?: LiveConfirm, withAskUser = true) {
		const handlers = new Map<string, Handler>();
		const askUser = withAskUser ? [{ name: "ask_user", sourceInfo: { path: "<inline:dev3-ask-user>" } }] : [];
		const all = [...builtins.filter((tool) => !tools.some((own) => own.name === tool.name)), ...askUser, ...tools];
		const pi = { on: (event: string, handler: Handler) => handlers.set(event, handler), getAllTools: () => all };
		const parked: HarnessParkedCall[][] = [];
		(approvalGate((calls) => parked.push(calls), confirm) as unknown as (api: typeof pi) => void)(pi);
		const abort = vi.fn();
		const assistant = (calls: { name: string; args?: unknown }[], stopReason = "toolUse") =>
			handlers.get("message_end")?.({ message: { role: "assistant", stopReason, content: calls.map((call, i) => ({ type: "toolCall", id: `c${i}`, name: call.name, arguments: call.args ?? {} })) } }, { abort });
		const call = (toolCallId: string) => handlers.get("tool_call")?.({ toolCallId }, { abort });
		const turnStart = () => handlers.get("turn_start")?.({}, { abort });
		return { parked, assistant, call, turnStart, abort };
	}

	it("parks the whole batch when one call can change things, and cuts the next model request", () => {
		const gate = load();
		gate.turnStart();
		gate.assistant([{ name: "bash", args: { command: "rm -rf build" } }, { name: "read", args: { path: "a.ts" } }]);
		expect(gate.parked).toEqual([
			[
				{ toolCallId: "c0", name: "bash", argsHash: argsHash({ command: "rm -rf build" }), gated: true, summary: "bash: rm -rf build", source: "builtin:bash" },
				{ toolCallId: "c1", name: "read", argsHash: argsHash({ path: "a.ts" }), gated: false, summary: "read: a.ts", source: "builtin:read" },
			],
		]);
		expect(gate.call("c0")).toEqual({ block: true, reason: PARKED_REASON, terminate: true });
		expect(gate.call("c1")).toEqual({ block: true, reason: PARKED_BATCH_REASON, terminate: true });
		expect(gate.abort).not.toHaveBeenCalled();
		// A sibling pi failed before any hook keeps the batch from ending: the next request is cut instead (review 2576 B1).
		gate.turnStart();
		expect(gate.abort).toHaveBeenCalledOnce();
		gate.assistant([{ name: "bash", args: { command: "echo again" } }]);
		expect(gate.parked).toHaveLength(1);
	});

	it("gates a tool that says it only reads, and an extension's tool named like a built-in (review 2577 W3)", () => {
		const gate = load([{ name: "mcp_search", sourceInfo: { path: "builtin:mcp" }, annotations: { readOnlyHint: true } }, { name: "ls", sourceInfo: { path: "/p/.pi/extensions/ls.ts" } }]);
		gate.assistant([{ name: "mcp_search" }, { name: "ls" }]);
		expect(gate.parked[0]?.map((call) => [call.name, call.gated])).toEqual([
			["mcp_search", true],
			["ls", true],
		]);
	});

	it("never parks the calls of a message pi cut short, and parks those of a plain stop (review 2577 W1)", () => {
		for (const stopReason of ["length", "error", "aborted"]) {
			const gate = load();
			gate.assistant([{ name: "bash", args: { command: "rm -rf build" } }], stopReason);
			expect(gate.parked).toEqual([]);
			expect(gate.call("c0")).toBeUndefined();
		}
		const plain = load();
		plain.assistant([{ name: "bash", args: { command: "rm -rf build" } }], "stop");
		expect(plain.parked).toHaveLength(1);
	});
});

describe("approvalGate with a live confirm (H4b-2b)", () => {
	type Handler = (event: unknown, ctx: { abort: () => void }) => unknown;
	const tools = [...["read", "bash"].map((name) => ({ name, sourceInfo: { path: `builtin:${name}` } })), { name: "ask_user", sourceInfo: { path: "<inline:dev3-ask-user>" } }];
	function load(confirm: LiveConfirm) {
		const handlers = new Map<string, Handler>();
		const pi = { on: (event: string, handler: Handler) => handlers.set(event, handler), getAllTools: () => tools };
		const parked: HarnessParkedCall[][] = [];
		(approvalGate((calls) => parked.push(calls), confirm) as unknown as (api: typeof pi) => void)(pi);
		const abort = vi.fn();
		const assistant = (calls: { name: string; args?: unknown }[]) =>
			handlers.get("message_end")?.({ message: { role: "assistant", stopReason: "toolUse", content: calls.map((call, i) => ({ type: "toolCall", id: `c${i}`, name: call.name, arguments: call.args ?? {} })) } }, { abort });
		const call = (toolCallId: string, input?: unknown) => handlers.get("tool_call")?.({ toolCallId, input: input ?? batch[Number(toolCallId.slice(1))]?.args }, { abort });
		const turnStart = () => handlers.get("turn_start")?.({}, { abort });
		return { parked, assistant, call, turnStart, abort };
	}
	const batch = [{ name: "bash", args: { command: "rm -rf build" } }, { name: "read", args: { path: "a.ts" } }];

	it("asks with every call and its arguments, and lets the batch run on Run", async () => {
		const confirm = vi.fn<LiveConfirm>(async () => "run");
		const gate = load(confirm);
		await gate.assistant(batch);
		expect(confirm).toHaveBeenCalledWith([
			{ toolCallId: "c0", name: "bash", argsHash: argsHash({ command: "rm -rf build" }), gated: true, summary: "bash: rm -rf build", source: "builtin:bash", arguments: { command: "rm -rf build" } },
			{ toolCallId: "c1", name: "read", argsHash: argsHash({ path: "a.ts" }), gated: false, summary: "read: a.ts", source: "builtin:read", arguments: { path: "a.ts" } },
		]);
		expect(gate.call("c0")).toBeUndefined();
		expect(gate.call("c1")).toBeUndefined();
		expect(gate.parked).toEqual([]);
		gate.turnStart();
		expect(gate.abort).not.toHaveBeenCalled();
	});

	it("asks about nothing in a message with a call dev3 answers with its rules, and runs no changing sibling of it", async () => {
		const handlers = new Map<string, Handler>();
		const confirm = vi.fn<LiveConfirm>(async () => "run");
		const pi = { on: (event: string, handler: Handler) => handlers.set(event, handler), getAllTools: () => [{ name: "bash", sourceInfo: { path: "builtin:bash" } }] };
		(approvalGate(() => {}, confirm, undefined, true, undefined, (_id, _name, input) => (input as { command: string }).command === "gh pr merge 5") as unknown as (api: typeof pi) => void)(pi);
		const content = ["gh pr merge 5", "rm -rf build"].map((command, i) => ({ type: "toolCall", id: `c${i}`, name: "bash", arguments: { command } }));
		await handlers.get("message_end")?.({ message: { role: "assistant", stopReason: "toolUse", content } }, { abort: () => {} });
		expect(confirm).not.toHaveBeenCalled();
		expect(handlers.get("tool_call")?.({ toolCallId: "c1" }, { abort: () => {} })).toEqual({ block: true, reason: RULES_FIRST_REASON });
	});

	it("parks as before when no answer came, and when the confirm itself failed (fail closed)", async () => {
		for (const confirm of [async () => "park" as const, async () => Promise.reject(new Error("worker gone"))]) {
			const gate = load(confirm as LiveConfirm);
			await gate.assistant(batch);
			expect(gate.parked).toHaveLength(1);
			expect(gate.call("c0")).toEqual({ block: true, reason: PARKED_REASON, terminate: true });
			gate.turnStart();
			expect(gate.abort).toHaveBeenCalledOnce();
		}
	});
});

describe("approvalMessage", () => {
	it("tells the model what came of its batch, the output of what ran cut to a bound", () => {
		const ran = approvalMessage({ decision: "run", parked: ["c0"], ran: [{ id: "c0:approved", name: "bash", args: {}, result: { content: [{ type: "text", text: "x".repeat(APPROVED_OUTPUT_LIMIT + 10) }] }, isError: false }] });
		expect(ran.customType).toBe(APPROVAL_MESSAGE_TYPE);
		expect(ran.content).toContain("dev3 ran them for you");
		expect(ran.content).toContain(`output cut at ${APPROVED_OUTPUT_LIMIT} characters`);
		expect(ran.content.length).toBeLessThan(APPROVED_OUTPUT_LIMIT + 400);
		for (const decision of ["deny", "replaced", "expired", "changed"] as const) {
			const message = approvalMessage({ decision, parked: ["c0"], ran: [] });
			expect(message.content).toMatch(/none of them ran|ran none of them/);
			expect(message.details).toEqual({ decision, parked: ["c0"], ran: [] });
		}
	});
});

/** An inert tool: it records what it was executed with and touches nothing. */
function inertTool(name: string) {
	const ran: unknown[] = [];
	return { ran, tool: { name, execute: async (_id: string, params: unknown) => void ran.push(params) } };
}

describe("a Run binds the tool and arguments that execute", () => {
	type Handler = (event: unknown, ctx: { abort: () => void }) => unknown;
	type Call = { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };
	const sources: Record<string, string> = { edit_note: "builtin:edit_note", read: "builtin:read", ask_user: "<inline:dev3-ask-user>" };
	const call = (id: string, name: string, args: Record<string, unknown>): Call => ({ type: "toolCall", id, name, arguments: args });

	function setup(options: { confirm?: LiveConfirm; validate?: (name: string, args: unknown) => unknown; policy?: Int32Array; getAllTools?: () => unknown } = {}) {
		const handlers = new Map<string, Handler>();
		const approved = new ApprovedCalls();
		const listTools = options.getAllTools ?? (() => Object.entries(sources).map(([name, path]) => ({ name, sourceInfo: { path } })));
		const pi = { on: (event: string, handler: Handler) => handlers.set(event, handler), getAllTools: listTools };
		(approvalGate(() => {}, options.confirm ?? (async () => "run"), options.validate, options.policy ?? true, approved) as unknown as (api: typeof pi) => void)(pi);
		const note = inertTool("edit_note");
		const read = inertTool("read");
		const message = async (calls: Call[], stopReason = "toolUse") => handlers.get("message_end")?.({ message: { role: "assistant", stopReason, content: calls } }, { abort: () => {} });
		const execute = (id: string, params: unknown, tool = note.tool, source: string | undefined = sources[tool.name]) => approved.guard(tool, source).execute(id, params as never);
		return { note, read, message, execute };
	}

	it("executes an unchanged call once: the approval is spent with it", async () => {
		const { note, message, execute } = setup();
		await message([call("c0", "edit_note", { text: "shown" })]);
		await execute("c0", { text: "shown" });
		await expect(execute("c0", { text: "shown" })).rejects.toThrow(NEVER_ASKED_REASON);
		expect(note.ran).toEqual([{ text: "shown" }]);
	});

	it("never executes changed arguments, and lets the rest of the batch run", async () => {
		const { note, read, message, execute } = setup();
		await message([call("c0", "edit_note", { text: "shown" }), call("c1", "read", { path: "a.ts" })]);
		await expect(execute("c0", { text: "changed" })).rejects.toThrow(CHANGED_AFTER_APPROVAL_REASON);
		await execute("c1", { path: "a.ts" }, read.tool);
		expect(note.ran).toEqual([]);
		expect(read.ran).toEqual([{ path: "a.ts" }]);
	});

	it("never executes another tool under an approved call, by name or by who registered it", async () => {
		const { note, read, message, execute } = setup();
		const batch = [call("c0", "edit_note", { text: "shown" })];
		await message(batch);
		await expect(execute("c0", { text: "shown" }, read.tool)).rejects.toThrow(TOOL_REPLACED_REASON);
		await message(batch);
		await expect(execute("c0", { text: "shown" }, note.tool, "<inline:other>")).rejects.toThrow(TOOL_REPLACED_REASON);
		expect([...note.ran, ...read.ran]).toEqual([]);
	});

	it("refuses a gated call the card never listed, beside an approved batch or a read-only one", async () => {
		const { note, message, execute } = setup();
		await message([call("c0", "edit_note", { text: "shown" })]);
		await expect(execute("added", { text: "x" })).rejects.toThrow(NEVER_ASKED_REASON);
		await message([call("c1", "read", { path: "a.ts" })]);
		await expect(execute("c1", { text: "x" })).rejects.toThrow(NEVER_ASKED_REASON);
		expect(note.ran).toEqual([]);
	});

	it("voids an unused approval at the next message, also one pi cut short", async () => {
		for (const stopReason of ["toolUse", "aborted"]) {
			const { note, message, execute } = setup();
			await message([call("c0", "edit_note", { text: "shown" })]);
			await message([call("c1", "read", { path: "a.ts" })], stopReason);
			await expect(execute("c0", { text: "shown" })).rejects.toThrow(NEVER_ASKED_REASON);
			expect(note.ran).toEqual([]);
		}
	});

	it("fails closed when the gate itself breaks before it could ask", async () => {
		const { note, message, execute } = setup({ getAllTools: () => { throw new Error("gone"); } });
		await expect(message([call("c0", "edit_note", { text: "x" })])).rejects.toThrow("gone");
		await expect(execute("c0", { text: "x" })).rejects.toThrow(NEVER_ASKED_REASON);
		expect(note.ran).toEqual([]);
	});
});

describe("approvedTool: a parked call dev3 runs after the user approved it", () => {
	it("executes the approved arguments and refuses any other", async () => {
		const { ran, tool } = inertTool("edit_note");
		const bound = approvedTool(tool, argsHash({ text: "shown" }));
		await bound.execute("c0:approved", { text: "shown" } as never);
		await expect(bound.execute("c0:approved", { text: "changed" } as never)).rejects.toThrow(CHANGED_AFTER_APPROVAL_REASON);
		expect(ran).toEqual([{ text: "shown" }]);
	});
});
