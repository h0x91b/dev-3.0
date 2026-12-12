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
	isGatedTool,
	matchParkedCalls,
	PARKED_BATCH_REASON,
	PARKED_REASON,
} from "../approvals";

describe("which calls wait for an approval (H4b-2a)", () => {
	it("lets read-only built-ins, the question and read-only-annotated tools through, and gates everything else", () => {
		for (const name of ["read", "grep", "find", "ls", "ask_user"]) expect(isGatedTool(name, undefined)).toBe(false);
		for (const name of ["bash", "edit", "write", "codemode", "mcp_tool"]) expect(isGatedTool(name, undefined)).toBe(true);
		expect(isGatedTool("mcp_search", { readOnlyHint: true })).toBe(false);
		expect(isGatedTool("mcp_search", { readOnlyHint: false })).toBe(true);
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
});

describe("approvalGate", () => {
	type Handler = (event: unknown, ctx: { abort: () => void }) => unknown;
	function load(tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] = []) {
		const handlers = new Map<string, Handler>();
		const pi = { on: (event: string, handler: Handler) => handlers.set(event, handler), getAllTools: () => tools };
		const parked: HarnessParkedCall[][] = [];
		(approvalGate((calls) => parked.push(calls)) as unknown as (api: typeof pi) => void)(pi);
		const abort = vi.fn();
		const assistant = (calls: { name: string; args?: unknown }[]) =>
			handlers.get("message_end")?.({ message: { role: "assistant", content: calls.map((call, i) => ({ type: "toolCall", id: `c${i}`, name: call.name, arguments: call.args ?? {} })) } }, { abort });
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

	it("leaves read-only batches, read-only-annotated tools and the question alone", () => {
		const gate = load([{ name: "mcp_search", annotations: { readOnlyHint: true } }]);
		gate.assistant([{ name: "read" }, { name: "grep" }, { name: "mcp_search" }]);
		gate.assistant([{ name: "ask_user" }, { name: "bash" }]);
		gate.assistant([]);
		expect(gate.parked).toEqual([]);
		expect(gate.call("c0")).toBeUndefined();
		gate.turnStart();
		expect(gate.abort).not.toHaveBeenCalled();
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
