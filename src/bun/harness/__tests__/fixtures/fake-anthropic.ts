/**
 * The Anthropic API on 127.0.0.1: `GET /v1/models` answers what the test set for the caller's credential, and
 * `POST /v1/messages` streams one short reply, or refuses a model the test denied. Every request is recorded with the
 * credential it came with, so a test can tell which account sent which model. The newest `measured:<n>` marker of a
 * conversation is what its reply says the context holds, the 2 answer tokens included.
 */

/** What `GET /v1/models` answers for one credential. */
export type FakeModelList = string[] | { status: number } | "hang" | "malformed";

export type FakeReply = string | { name: string; input: object }[];

export interface FakeAnthropic {
	baseUrl: string;
	/** By credential (an API key or a bearer token). */
	lists: Record<string, FakeModelList>;
	/** Models a generation is refused for, with the HTTP status. */
	denied: Record<string, number>;
	/** By credential: the headers its generations answer with, and a status that refuses them. */
	answers: Record<string, { status?: number; headers: Record<string, string> }>;
	/** `summary`: pi's compaction request; `meter`: the newest dev3 meter line it carried. */
	messages: { credential: string; bearer: boolean; model: string; summary: boolean; meter: string | null }[];
	/** What a generation answers instead of "answered": tool calls or a text, by the conversation it carries. */
	script?: (messages: { role: string; text: string }[]) => Promise<FakeReply | undefined>;
	/** Per generation, every system text it carried, in order: the `system` field, then each `system` message. */
	system: string[][];
	listed: { credential: string; bearer: boolean }[];
	stop(): void;
}

const SSE = (model: string, reply: FakeReply = "answered", input = 5) =>
	[
		{ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: input, output_tokens: 1 } } },
		...(typeof reply === "string"
			? [
					{ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
					{ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply } },
					{ type: "content_block_stop", index: 0 },
				]
			: reply.flatMap(({ name, input }, index) => [
					{ type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${crypto.randomUUID().slice(0, 8)}`, name, input: {} } },
					{ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
					{ type: "content_block_stop", index },
				])),
		{ type: "message_delta", delta: { stop_reason: typeof reply === "string" ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 2 } },
		{ type: "message_stop" },
	]
		.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
		.join("");

const textOf = (content: unknown): string => (typeof content === "string" ? content : Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("") : "");

export function startFakeAnthropic(): FakeAnthropic {
	const fake: Omit<FakeAnthropic, "baseUrl" | "stop"> = { lists: {}, denied: {}, answers: {}, messages: [], system: [], listed: [] };
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		idleTimeout: 60,
		async fetch(req, self) {
			const path = new URL(req.url).pathname;
			const bearer = req.headers.get("authorization")?.replace(/^Bearer /, "");
			const from = { credential: bearer ?? req.headers.get("x-api-key") ?? "", bearer: bearer !== undefined };
			if (req.method === "GET" && path === "/v1/models") {
				fake.listed.push(from);
				const list = fake.lists[from.credential] ?? { status: 401 };
				if (list === "hang") {
					// In memory the caller's time limit passes at once.
					(self as { hang?(): void }).hang?.();
					await new Promise((resolve) => setTimeout(resolve, 20_000));
				}
				if (list === "malformed") return Response.json({ models: "none" });
				if (!Array.isArray(list)) return Response.json({ type: "error" }, { status: typeof list === "object" ? list.status : 504 });
				return Response.json({ data: list.map((id) => ({ type: "model", id })), has_more: false });
			}
			if (req.method !== "POST" || path !== "/v1/messages") return new Response("not found", { status: 404 });
			const { model, system, messages } = (await req.json()) as { model: string; system?: unknown; messages?: { role: string; content?: unknown }[] };
			const texts = (messages ?? []).map(({ content }) => textOf(content));
			const summary = textOf(system).includes("You are a context summarization assistant");
			const measured = summary ? undefined : [...texts.join("\n").matchAll(/\bmeasured:(\d+)/g)].pop()?.[1];
			fake.messages.push({ ...from, model, summary, meter: texts.join("\n").match(/\[dev3 meter\][^\n]*/g)?.pop() ?? null });
			fake.system.push([textOf(system), ...(messages ?? []).filter(({ role }) => role === "system").map(({ content }) => textOf(content))].filter(Boolean));
			const own = fake.answers[from.credential];
			if (own?.status) return Response.json({ type: "error", error: { type: "rate_limit_error", message: "This request would exceed your account's rate limit." } }, { status: own.status, headers: own.headers });
			const status = fake.denied[model];
			if (status) return Response.json({ type: "error", error: { type: status === 404 ? "not_found_error" : "permission_error", message: `model: ${model}` } }, { status });
			const reply = await fake.script?.((messages ?? []).map(({ role, content }) => ({ role, text: textOf(content) })));
			return new Response(SSE(model, reply, measured ? Number(measured) - 2 : undefined), { headers: { ...own?.headers, "content-type": "text/event-stream" } });
		},
	});
	return Object.assign(fake, { baseUrl: `http://127.0.0.1:${server.port}`, stop: () => void server.stop(true) });
}
