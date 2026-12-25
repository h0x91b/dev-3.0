import { describe, expect, it } from "vitest";
import { parseClaudeTranscript, parseCodexTranscript } from "../../shared/conversation-parsers";
import { conversationEvents, type ParsedConversation } from "../../shared/conversation-model";

/** The conversation layer, flattened out of the turns. */
const ev = (parsed: ParsedConversation) => conversationEvents(parsed);

/** Records are shaped after the real on-disk transcripts, trimmed to what the parser reads. */
function jsonl(...records: unknown[]): string {
	return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

const claudeUser = {
	type: "user",
	uuid: "u1",
	parentUuid: null,
	sessionId: "sess-1",
	cwd: "/w",
	gitBranch: "main",
	timestamp: "2026-08-17T10:00:00.000Z",
	message: { role: "user", content: [{ type: "text", text: "parse this" }] },
};

const claudeAssistant = {
	type: "assistant",
	uuid: "a1",
	parentUuid: "u1",
	sessionId: "sess-1",
	timestamp: "2026-08-17T10:00:05.000Z",
	message: {
		role: "assistant",
		model: "claude-opus-5",
		content: [
			{ type: "thinking", thinking: "weighing it", signature: "sig" },
			{ type: "text", text: "on it" },
			{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "/w/a.ts" } },
		],
		usage: { input_tokens: 3, output_tokens: 40, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 },
	},
};

describe("parseClaudeTranscript", () => {
	it("splits one assistant record into its per-block events", () => {
		const parsed = parseClaudeTranscript(jsonl(claudeUser, claudeAssistant), "/t.jsonl");

		expect(parsed.source).toBe("claude");
		expect(parsed.sessionId).toBe("sess-1");
		expect(parsed.cwd).toBe("/w");
		expect(parsed.gitBranch).toBe("main");
		expect(parsed.model).toBe("claude-opus-5");
		expect(ev(parsed).map((e) => e.kind)).toEqual(["message", "thinking", "message", "tool-call"]);
		expect(ev(parsed)[3].tool).toMatchObject({ callId: "toolu_1", name: "Read" });
		expect(parsed.stats.thinkingBlocks).toBe(1);
		expect(parsed.stats.toolCalls).toBe(1);
		// A thinking block is read from `thinking`, not `text`.
		expect(ev(parsed)[1].text).toBe("weighing it");
		// The parent pointer keeps the thread reconstructable.
		expect(ev(parsed)[0].parentId).toBeNull();
		expect(ev(parsed)[1].parentId).toBe("u1");
		// Token usage is summed across assistant records.
		expect(parsed.stats.usage).toEqual({ input: 3, output: 40, cacheRead: 100, cacheWrite: 7 });
	});
});

const codexUserItem = {
	type: "response_item",
	timestamp: "2026-08-17T09:00:02.000Z",
	payload: { type: "message", role: "user", id: "m1", content: [{ type: "input_text", text: "do the thing" }] },
};

const codexAssistantItem = {
	type: "response_item",
	timestamp: "2026-08-17T09:00:03.000Z",
	payload: { type: "message", role: "assistant", id: "m2", content: [{ type: "output_text", text: "done" }] },
};

const codexCall = {
	type: "response_item",
	timestamp: "2026-08-17T09:00:04.000Z",
	payload: { type: "function_call", id: "fc1", name: "exec_command", arguments: '{"cmd":"ls"}', call_id: "call_1" },
};

const codexCallOutput = {
	type: "response_item",
	timestamp: "2026-08-17T09:00:05.000Z",
	payload: { type: "function_call_output", id: "fco1", call_id: "call_1", output: "a.ts\n" },
};

describe("parseCodexTranscript", () => {
	it("maps messages and tool calls off the response_item stream", () => {
		const parsed = parseCodexTranscript(jsonl(codexUserItem, codexAssistantItem, codexCall, codexCallOutput), "/r.jsonl");
		expect(ev(parsed).map((e) => e.kind)).toEqual(["message", "message", "tool-call", "tool-result"]);
		expect(ev(parsed)[2].tool).toMatchObject({ callId: "call_1", name: "exec_command" });
		expect(ev(parsed)[3].tool?.output).toBe("a.ts\n");
	});
});

