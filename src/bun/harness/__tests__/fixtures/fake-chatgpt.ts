/**
 * The OpenAI API as a ChatGPT sign-in sees it, on 127.0.0.1: the account's model list (`GET /models`, Codex-shaped) and
 * `POST /responses` with a server-side input limit the test sets per model. Input is counted as pi estimates it
 * (characters / 3.5) plus every `overcount:<n>` marker, so a short prompt can stand for a large measured context.
 * `jump:<n>` makes n parallel bash calls that each exceed the output limit. A summary request does
 * not count the markers in the text it summarizes.
 */

export interface ChatgptRequest {
	/** The bearer token it came with: which account sent it. */
	credential: string;
	model: string;
	input: number;
	summary: boolean;
	refused: boolean;
	/** The user's own messages in it, dev3's notes left out, each as its first 40 characters. */
	users: string[];
	/** The newest `[dev3 meter]` line. */
	meter: string | null;
	previousSummary: boolean;
	/** One hash per part the provider caches by, in order: the instructions with the tools, then each input item. */
	cache: string[];
	/** Every system text in it, in order: the instructions, then each `system` or `developer` item. */
	system: string[];
}

export interface FakeChatgpt {
	baseUrl: string;
	requests: ChatgptRequest[];
	/** The most input each model takes; past it a request is refused. */
	limits: Record<string, number>;
	/** Whether a refusal names the limit, as the Chat Completions API does, or not, as the Responses API does. */
	named: boolean;
	/** The list `GET /models` answers; null fails it. */
	models: { slug: string; context_window: number; max_context_window?: number }[] | null;
	/** By token, an account whose list differs from `models`. */
	lists: Record<string, string[]>;
	/** Answers wait for this. */
	hold?: Promise<void>;
	stop(): void;
}

export const JUMP_FILE = "jumps.txt";
const JUMP_COMMAND = `echo ran >> ${JUMP_FILE}; for i in $(seq 1 450); do printf '%0100d\\n' 0; done`;

type Item = { type?: string; role?: string; content?: unknown; name?: string; arguments?: string; output?: unknown };

const partsText = (content: unknown): string =>
	typeof content === "string" ? content : Array.isArray(content) ? content.map((part: { text?: string }) => part.text ?? "").join("") : "";
const itemText = (item: Item) => (item.type === "function_call" ? `${item.name ?? ""}${item.arguments ?? ""}` : item.type === "function_call_output" ? partsText(item.output) : partsText(item.content));

export function startFakeChatgpt(): FakeChatgpt {
	const requests: ChatgptRequest[] = [];
	let answers = 0;
	const fake: Omit<FakeChatgpt, "baseUrl" | "stop"> = { requests, limits: {}, named: true, models: [], lists: {} };
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		maxRequestBodySize: 64 * 1024 * 1024,
		async fetch(req) {
			const path = new URL(req.url).pathname;
			const credential = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
			if (req.method === "GET" && path.endsWith("/models")) {
				const own = fake.lists[credential];
				if (own) return Response.json({ models: own.map((slug) => ({ slug, context_window: 272_000, display_name: slug, visibility: "list", input_modalities: ["text"] })) });
				if (!fake.models) return new Response("no", { status: 503 });
				return Response.json({ models: fake.models.map((model) => ({ ...model, display_name: model.slug, visibility: "list", input_modalities: ["text", "image"] })) });
			}
			if (req.method !== "POST" || !path.endsWith("/responses")) return new Response("not found", { status: 404 });
			const raw = new Uint8Array(await req.arrayBuffer());
			// The Codex route compresses its requests.
			const body = JSON.parse(new TextDecoder().decode(req.headers.get("content-encoding") === "zstd" ? Bun.zstdDecompressSync(raw) : raw)) as { model: string; input: Item[]; instructions?: string; tools?: unknown };
			const texts = [body.instructions ?? "", ...body.input.map(itemText)];
			const overcount = texts.reduce((sum, text) => sum + [...text.matchAll(/\bovercount:(\d+)/g)].reduce((each, match) => each + Number(match[1]), 0), 0);
			const summary = texts.some((text) => text.startsWith("You are a context summarization assistant"));
			const input = Math.ceil(texts.reduce((sum, text) => sum + text.length, 0) / 3.5) + (summary ? 0 : overcount);
			const users = body.input.filter((item) => item.role === "user").map(itemText);
			const own = users.filter((text) => !text.startsWith("[dev3"));
			const entry: ChatgptRequest = {
				credential,
				model: body.model,
				input,
				summary,
				refused: false,
				users: own.map((text) => text.slice(0, 40)),
				meter: users.filter((text) => text.startsWith("[dev3 meter]")).pop() ?? null,
				previousSummary: users.some((text) => text.includes("<previous-summary>")),
				system: [body.instructions ?? "", ...body.input.filter((item) => item.role === "system" || item.role === "developer").map(itemText)].filter(Boolean),
				cache: [{ instructions: body.instructions, tools: body.tools }, ...body.input].map((part) => Bun.hash(JSON.stringify(part)).toString(36)),
			};
			requests.push(entry);
			await fake.hold;
			const limit = fake.limits[body.model] ?? Number.POSITIVE_INFINITY;
			if (input > limit) {
				entry.refused = true;
				const message = fake.named ? `This model's maximum context length is ${limit} tokens. However, your messages resulted in ${input} tokens.` : "Your input exceeds the context window of this model. Please adjust your input and try again.";
				return Response.json({ error: { message, type: "invalid_request_error", param: "input", code: "context_length_exceeded" } }, { status: 400 });
			}
			const id = ++answers;
			const lastUser = body.input.map((item) => item.role === "user" && !itemText(item).startsWith("[dev3")).lastIndexOf(true);
			const ranTools = body.input.slice(lastUser + 1).some((item) => item.type === "function_call_output");
			const jumps = entry.summary || ranTools ? 0 : Number(/\bjump:(\d+)/.exec(own[own.length - 1] ?? "")?.[1] ?? 0);
			const text = entry.summary ? "Summary: the padded history." : "answered";
			const output =
				jumps > 0
					? Array.from({ length: jumps }, (_, n) => ({ type: "function_call", id: `fc_${id}_${n}`, call_id: `call_${id}_${n}`, name: "bash", arguments: JSON.stringify({ command: JUMP_COMMAND }), status: "completed" }))
					: [{ type: "message", id: `msg_${id}`, role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }];
			const response = { id: `resp_${id}`, object: "response", model: body.model, status: "completed", output, usage: { input_tokens: input, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + 5 } };
			const events = [
				{ type: "response.created", response: { ...response, status: "in_progress", output: [] } },
				...output.flatMap((item, index) => [
					{ type: "response.output_item.added", output_index: index, item: item.type === "message" ? { ...item, content: [] } : { ...item, arguments: "" } },
					...(item.type === "message" ? [{ type: "response.content_part.added", output_index: index, item_id: item.id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } }, { type: "response.output_text.delta", output_index: index, item_id: item.id, content_index: 0, delta: text }] : []),
					{ type: "response.output_item.done", output_index: index, item },
				]),
				{ type: "response.completed", response },
			];
			return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
		},
	});
	return Object.assign(fake, { baseUrl: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) });
}
