/**
 * A synthetic Claude on 127.0.0.1 that follows a script: a user message carrying `STEPS:<base64url of a JSON list of tool calls>`
 * gets those calls one per reply, then "all steps done". A call whose result says it never finished is asked for again, word
 * for word, as a model does after a crash. Every request is kept, so a test can see exactly what reached the model.
 */
export interface ScriptedCall {
	name: string;
	input: Record<string, unknown>;
}

export const steps = (say: string, calls: ScriptedCall[]): string => `${say}\nSTEPS:${Buffer.from(JSON.stringify(calls)).toString("base64url")}`;

interface Block {
	type: string;
	text?: string;
	content?: unknown;
	source?: { media_type?: string; data?: string };
}

export interface ClaudeRequest {
	model: string;
	/** Tool names offered. */
	tools: string[];
	/** Each tool result in the request, oldest first. */
	results: { text: string; images: { mediaType: string; chars: number }[]; error: boolean }[];
	raw: string;
}

const blocks = (content: unknown): Block[] => (typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? (content as Block[]) : []);
const textOf = (content: unknown): string => blocks(content).map((block) => block.text ?? "").join("");
const unfinished = (text: string): boolean => /interrupted|no result|did not finish|never finished|outcome is unknown/i.test(text) && !text.includes("No image:");

function stream(events: Record<string, unknown>[]): Response {
	return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

export function startScriptedClaude() {
	const requests: ClaudeRequest[] = [];
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		idleTimeout: 60,
		async fetch(req) {
			const path = new URL(req.url).pathname;
			if (req.method === "GET" && path === "/v1/models") return Response.json({ data: ["claude-opus-5-6"].map((id) => ({ type: "model", id })), has_more: false });
			if (req.method !== "POST" || path !== "/v1/messages") return new Response("not found", { status: 404 });
			const raw = await req.text();
			const { model, tools, messages } = JSON.parse(raw) as { model: string; tools?: { name: string }[]; messages: { role: string; content: unknown }[] };
			const results = messages.flatMap((message) => blocks(message.content).filter((block) => block.type === "tool_result").map((block) => ({
				text: textOf(block.content),
				images: blocks(block.content).filter((part) => part.type === "image").map((part) => ({ mediaType: part.source?.media_type ?? "", chars: part.source?.data?.length ?? 0 })),
				error: (block as { is_error?: boolean }).is_error === true,
			})));
			requests.push({ model, tools: (tools ?? []).map((tool) => tool.name), results, raw });
			const at = messages.map((message) => message.role === "user" && textOf(message.content).includes("STEPS:")).lastIndexOf(true);
			const script = at < 0 ? [] : (JSON.parse(Buffer.from(/STEPS:([\w-]+)/.exec(textOf(messages[at].content))?.[1] ?? "W10", "base64url").toString("utf8")) as ScriptedCall[]);
			const done = messages.slice(at + 1).flatMap((message) => blocks(message.content).filter((block) => block.type === "tool_result")).filter((block) => !unfinished(textOf(block.content))).length;
			const call = script[done];
			const start = { type: "message_start", message: { id: `msg_${requests.length}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 1 } } };
			const end = (reason: string) => [{ type: "content_block_stop", index: 0 }, { type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 2 } }, { type: "message_stop" }];
			if (!call) return stream([start, { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "all steps done" } }, ...end("end_turn")]);
			return stream([
				start,
				{ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`, name: call.name, input: {} } },
				{ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } },
				...end("tool_use"),
			]);
		},
	});
	return { baseUrl: `http://127.0.0.1:${server.port}`, requests, stop: () => void server.stop(true) };
}
