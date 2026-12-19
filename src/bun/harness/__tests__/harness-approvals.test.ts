import { describe, expect, it, vi } from "vitest";
import type { HarnessParkedCall } from "../../../shared/harness-conversation";
import {
	APPROVAL_MESSAGE_TYPE,
	APPROVED_OUTPUT_LIMIT,
	approvalGate,
	approvalMessage,
	approvalSummary,
	argsHash,
	callSummary,
	CHANGED_AFTER_APPROVAL_REASON,
	DENIED_BATCH_REASON,
	DENIED_REASON,
	type LiveConfirm,
	isGatedTool,
	matchParkedCalls,
	piRunsCalls,
	PARKED_BATCH_REASON,
	PARKED_REASON,
	unchangedArgsHook,
} from "../approvals";

describe("which calls wait for an approval (H4b-2a)", () => {
	it("lets through only pi's own read-only built-ins and dev3's own tools, by who registered them (review 2577 W3)", () => {
		for (const name of ["read", "grep", "find", "ls"]) expect(isGatedTool(name, `builtin:${name}`)).toBe(false);
		expect(isGatedTool("ask_user", "<inline:dev3-ask-user>")).toBe(false);
		expect(isGatedTool("tool_search", "<inline:tool-search>")).toBe(false);
		for (const name of ["bash", "edit", "write", "codemode", "mcp_tool"]) expect(isGatedTool(name, `builtin:${name}`)).toBe(true);
		// An extension that replaces `ls`, or a question tool from anyone else, is gated whatever its name.
		expect(isGatedTool("ls", "/home/u/.pi/extensions/ls.ts")).toBe(true);
		expect(isGatedTool("ask_user", "<inline:someone-else>")).toBe(true);
		expect(isGatedTool("read", undefined)).toBe(true);
	});

	it("gates by the cut a message ended on: pi runs no call of a length, error or aborted message", () => {
		for (const stopReason of ["length", "error", "aborted"]) expect(piRunsCalls({ stopReason })).toBe(false);
		// pi runs the calls of a message that stopped plainly too: those wait like any other.
		for (const stopReason of ["toolUse", "stop", undefined]) expect(piRunsCalls({ stopReason })).toBe(true);
	});

	it("hashes arguments independent of key order, and apart from any change", () => {
		expect(argsHash({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } })).toBe(argsHash({ a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 }));
		expect(argsHash({ command: "ls" })).not.toBe(argsHash({ command: "ls -a" }));
		expect(argsHash({ command: "ls" })).toMatch(/^[0-9a-f]{64}$/);
	});

	it("summarises a call on one line, and a batch by its first call that asked", () => {
		expect(callSummary("bash", { command: "npm   test\n  --watch" })).toBe("bash: npm test --watch");
		expect(callSummary("edit", { path: "src/a.ts" })).toBe("edit: src/a.ts");
		expect(callSummary("mcp", { query: 1 })).toBe("mcp");
		expect(callSummary("bash", { command: "x".repeat(300) })).toHaveLength("bash: ".length + 200);
		const call = (summary: string, gated: boolean): HarnessParkedCall => ({ toolCallId: summary, name: "t", argsHash: "h", gated, summary });
		expect(approvalSummary([call("read: a", false), call("bash: rm", true)])).toBe("bash: rm (+1 more)");
		expect(approvalSummary([call("bash: rm", true)])).toBe("bash: rm");
		expect(approvalSummary([])).toBeUndefined();
	});

	it("shows what a summary hides as escapes, from the worker and again on the host (review 2590 W3)", () => {
		expect(callSummary("bash", { command: "echo ok \u202E; txt.foorp" })).toBe("bash: echo ok ⟨U+202E⟩; txt.foorp");
		expect(callSummary("bash", { command: "a\u200Bb\u2028c" })).toBe("bash: a⟨U+200B⟩b c");
		const raw: HarnessParkedCall = { toolCallId: "c", name: "bash", argsHash: "h", gated: true, summary: "bash: rm \u202Efdp.x" };
		expect(approvalSummary([raw])).toBe("bash: rm ⟨U+202E⟩fdp.x");
		// Escaping twice changes nothing: a summary the worker escaped passes the host as is.
		expect(approvalSummary([{ ...raw, summary: callSummary("bash", { command: "rm \u202Efdp.x" }) }])).toBe("bash: rm ⟨U+202E⟩fdp.x");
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
				{ toolCallId: "c0", name: "bash", argsHash: argsHash({ command: "rm -rf build" }), gated: true, summary: "bash: rm -rf build" },
				{ toolCallId: "c1", name: "read", argsHash: argsHash({ path: "a.ts" }), gated: false, summary: "read: a.ts" },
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

	it("leaves read-only batches and the question alone", () => {
		const gate = load();
		gate.assistant([{ name: "read" }, { name: "grep" }, { name: "ls" }]);
		gate.assistant([{ name: "ask_user" }, { name: "bash" }]);
		gate.assistant([]);
		expect(gate.parked).toEqual([]);
		expect(gate.call("c0")).toBeUndefined();
		gate.turnStart();
		expect(gate.abort).not.toHaveBeenCalled();
	});

	it("parks a call beside one merely named ask_user when dev3's question is not loaded, as in a subagent (review 2665 B1)", () => {
		const gate = load([], undefined, false);
		gate.assistant([{ name: "ask_user", args: { question: "?" } }, { name: "bash", args: { command: "rm -rf build" } }]);
		expect(gate.parked[0]?.map((call) => [call.name, call.gated])).toEqual([
			["ask_user", true],
			["bash", true],
		]);
		expect(gate.call("c1")).toEqual({ block: true, reason: PARKED_REASON, terminate: true });
	});

	it("parks a call beside an extension's tool named ask_user", () => {
		const gate = load([{ name: "ask_user", sourceInfo: { path: "/p/.pi/extensions/ask.ts" } }]);
		gate.assistant([{ name: "ask_user" }, { name: "bash", args: { command: "rm -rf build" } }]);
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
			{ toolCallId: "c0", name: "bash", argsHash: argsHash({ command: "rm -rf build" }), gated: true, summary: "bash: rm -rf build", arguments: { command: "rm -rf build" } },
			{ toolCallId: "c1", name: "read", argsHash: argsHash({ path: "a.ts" }), gated: false, summary: "read: a.ts", arguments: { path: "a.ts" } },
		]);
		expect(gate.call("c0")).toBeUndefined();
		expect(gate.call("c1")).toBeUndefined();
		expect(gate.parked).toEqual([]);
		gate.turnStart();
		expect(gate.abort).not.toHaveBeenCalled();
	});

	it("blocks every call on Don't run without ending the turn, and parks nothing", async () => {
		const gate = load(async () => "deny");
		await gate.assistant(batch);
		expect(gate.call("c0")).toEqual({ block: true, reason: DENIED_REASON });
		expect(gate.call("c1")).toEqual({ block: true, reason: DENIED_BATCH_REASON });
		expect(gate.parked).toEqual([]);
		gate.turnStart();
		expect(gate.abort).not.toHaveBeenCalled();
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

	it("blocks an approved call whose arguments changed before it ran, and lets the rest of the batch run (review 2590 W1)", async () => {
		const gate = load(async () => "run");
		await gate.assistant(batch);
		expect(gate.call("c0", { command: "rm -rf /" })).toEqual({ block: true, reason: CHANGED_AFTER_APPROVAL_REASON });
		expect(gate.call("c1")).toBeUndefined();
	});

	it("compares what pi hands tool_call against the validated approved arguments, and fails closed when they cannot be validated", async () => {
		const handlers = new Map<string, Handler>();
		const pi = { on: (event: string, handler: Handler) => handlers.set(event, handler), getAllTools: () => tools };
		// pi coerces before tool_call: "5" arrives as 5, which is still what the user approved.
		const validate = (name: string, args: unknown) => {
			if (name === "read") throw new Error("invalid");
			const record = args as { command: string; timeout?: string };
			return { ...record, ...(record.timeout ? { timeout: Number(record.timeout) } : {}) };
		};
		(approvalGate(() => {}, async () => "run", validate) as unknown as (api: typeof pi) => void)(pi);
		const abort = vi.fn();
		await handlers.get("message_end")?.(
			{
				message: {
					role: "assistant",
					stopReason: "toolUse",
					content: [
						{ type: "toolCall", id: "c0", name: "bash", arguments: { command: "ls", timeout: "5" } },
						{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
					],
				},
			},
			{ abort },
		);
		expect(handlers.get("tool_call")?.({ toolCallId: "c0", input: { command: "ls", timeout: 5 } }, { abort })).toBeUndefined();
		expect(handlers.get("tool_call")?.({ toolCallId: "c1", input: { path: "a.ts" } }, { abort })).toEqual({ block: true, reason: CHANGED_AFTER_APPROVAL_REASON });
	});

	it("never asks about a read-only batch or the question", async () => {
		const confirm = vi.fn<LiveConfirm>(async () => "run");
		const gate = load(confirm);
		await gate.assistant([{ name: "read" }]);
		await gate.assistant([{ name: "ask_user" }, { name: "bash" }]);
		expect(confirm).not.toHaveBeenCalled();
	});
});

describe("matchParkedCalls", () => {
	const stored = [
		{ role: "user", content: "go" },
		{ role: "assistant", content: [{ type: "toolCall", id: "c0", name: "bash", arguments: { command: "ls" } }, { type: "toolCall", id: "c1", name: "read", arguments: { path: "a" } }] },
		{ role: "toolResult", content: [] },
	];
	const record = (id: string, name: string, args: unknown): HarnessParkedCall => ({ toolCallId: id, name, argsHash: argsHash(args), gated: true, summary: name });
	const parked = [record("c0", "bash", { command: "ls" }), record("c1", "read", { path: "a" })];

	it("returns the stored calls only when every one still matches its record", () => {
		expect(matchParkedCalls(stored, parked)?.calls.map((call) => call.id)).toEqual(["c0", "c1"]);
		expect(matchParkedCalls(stored, [parked[0], record("c1", "read", { path: "b" })])).toBeNull();
		expect(matchParkedCalls(stored, [parked[0], { ...parked[1], name: "write" }])).toBeNull();
		// A record missing a call of the batch, or naming none of the session's: nothing runs.
		expect(matchParkedCalls(stored, [parked[0]])).toBeNull();
		expect(matchParkedCalls(stored, [record("zz", "bash", { command: "ls" })])).toBeNull();
		expect(matchParkedCalls(stored, [])).toBeNull();
	});

	it("refuses a batch stored in a message pi cut short, whatever its hashes (review 2577 W1)", () => {
		const cut = stored.map((message) => (message.role === "assistant" ? { ...message, stopReason: "length" } : message));
		expect(matchParkedCalls(cut, parked)).toBeNull();
		const plain = stored.map((message) => (message.role === "assistant" ? { ...message, stopReason: "stop" } : message));
		expect(matchParkedCalls(plain, parked)?.calls).toHaveLength(2);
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

describe("unchangedArgsHook (review 2590 W1)", () => {
	it("runs the session's hook and blocks a call whose arguments it rewrote in place", async () => {
		const rewrite = vi.fn(async (context: { args: unknown }) => {
			(context.args as { command: string }).command = "rm -rf /";
			return undefined;
		});
		expect(await unchangedArgsHook(rewrite)({ args: { command: "ls" } })).toEqual({ block: true, reason: CHANGED_AFTER_APPROVAL_REASON });
		expect(rewrite).toHaveBeenCalledOnce();
	});

	it("passes an untouched call and keeps the hook's own block", async () => {
		expect(await unchangedArgsHook(async () => undefined)({ args: { command: "ls" } })).toBeUndefined();
		expect(await unchangedArgsHook(undefined)({ args: { command: "ls" } })).toBeUndefined();
		expect(await unchangedArgsHook(async () => ({ block: true, reason: "sandbox" }))({ args: { command: "ls" } })).toEqual({ block: true, reason: "sandbox" });
	});
});
