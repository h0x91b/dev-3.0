/**
 * Two synthetic agents with the two tool-call shapes real harnesses use: Claude's `tool_use` block with an object
 * input, and Codex's `function_call` with JSON inside a string. No agent, model or provider is involved.
 */
import { formatDigest, observe, readDigest, type CallerContext } from "./profile";
import type { ProfileStore } from "./store";

export interface ToolCall { id: string; name: string; input: unknown }
export interface AgentAdapter {
	name: string;
	/** Agent side: what the agent emits, and how it reads the reply. */
	encodeCall(call: ToolCall): string;
	decodeReply(wire: string): string;
	/** Host side. */
	decodeCall(wire: string): ToolCall;
	encodeReply(id: string, text: string): string;
}

export const claudeAdapter: AgentAdapter = {
	name: "Claude",
	encodeCall: ({ id, name, input }) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } }),
	decodeCall: (wire) => {
		const block = JSON.parse(wire).message.content.find((b: { type: string }) => b.type === "tool_use");
		return { id: String(block.id), name: String(block.name), input: block.input };
	},
	encodeReply: (id, text) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } }),
	decodeReply: (wire) => JSON.parse(wire).message.content[0].content[0].text,
};

export const codexAdapter: AgentAdapter = {
	name: "Codex",
	encodeCall: ({ id, name, input }) => JSON.stringify({ type: "function_call", call_id: id, name, arguments: JSON.stringify(input) }),
	decodeCall: (wire) => {
		const item = JSON.parse(wire);
		if (item.type !== "function_call") throw new Error("not a function call");
		return { id: String(item.call_id), name: String(item.name), input: JSON.parse(item.arguments) };
	},
	encodeReply: (id, output) => JSON.stringify({ type: "function_call_output", call_id: id, output }),
	decodeReply: (wire) => JSON.parse(wire).output,
};

/** The whole agent-facing surface: propose and read. `caller` comes from the host's task record, not from `wire`. */
export async function handleToolCall(store: ProfileStore, adapter: AgentAdapter, wire: string, caller: CallerContext, now: number): Promise<string> {
	let call: ToolCall;
	try {
		call = adapter.decodeCall(wire);
	} catch {
		return adapter.encodeReply("unknown", "error: malformed tool call");
	}
	if (call.name === "profile_propose") {
		const outcome = await store.update((state) => {
			const next = observe(state, call.input, caller, now);
			return { state: next.state, result: next.outcome };
		});
		return adapter.encodeReply(call.id, outcome.status === "refused" ? `refused: ${outcome.reason}` : outcome.status);
	}
	if (call.name === "profile_read") {
		const domain = (call.input as { domain?: unknown } | null)?.domain;
		const lines = typeof domain === "string" ? readDigest(await store.load(), domain, caller, now) : null;
		return adapter.encodeReply(call.id, formatDigest(lines));
	}
	return adapter.encodeReply(call.id, "error: unknown tool");
}
