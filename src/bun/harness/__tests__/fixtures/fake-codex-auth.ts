/**
 * ChatGPT's Codex backend, the OpenAI API and OpenAI's token endpoint on 127.0.0.1, for one question only: who may send
 * what with which token. Codex answers over a WebSocket and over SSE, as the real one does; every refresh token works once.
 */
import { zstdDecompressSync } from "node:zlib";

export interface AuthCall {
	kind: "websocket" | "sse" | "models" | "token";
	/** The bearer it came with, or the refresh token of a `token` call. */
	token: string;
	status: number;
}

export interface Denial {
	status: number;
	body: unknown;
	headers?: Record<string, string>;
}

export interface FakeCodexAuth {
	origin: string;
	calls: AuthCall[];
	/** The access tokens it takes. */
	accepted: Set<string>;
	/** Refresh token → the access and refresh token it is exchanged for, once. */
	exchanges: Map<string, { access: string; refresh: string }>;
	/** Set: the token endpoint answers with it, whatever the refresh token. */
	tokenDown: number | null;
	/** The model list answers any token, so a case meets the rejection on the turn itself. */
	openLists: boolean;
	/** Set: a request with an accepted token is still refused with it. */
	deny: Denial | null;
	/** Runs while a model request with an unknown token waits for its 401. */
	beforeReject: (() => void) | null;
	/** This many turn requests must be rejected before any of them hears of it, so all hold the same dead token. */
	rejectTogether: number;
	stop(): void;
}

const EXPIRED = { error: { message: "Your authentication token has expired. Please try refreshing it.", code: "token_expired" } };

export function chatgptToken(name: string, accountId = "acc-1", user = "user-1", endsAt?: number): string {
	const claims = { sub: user, name, ...(endsAt ? { exp: Math.floor(endsAt / 1000) } : {}), "https://api.openai.com/auth": { chatgpt_account_id: accountId } };
	return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
}

/** The effect a `tool` prompt has, once per time the model's call runs. */
export const EFFECT_COMMAND = "echo ran >> effects.txt";

type Item = { type?: string; role?: string; content?: unknown };
const textOf = (item: Item) => (typeof item.content === "string" ? item.content : Array.isArray(item.content) ? item.content.map((part: { text?: string }) => part.text ?? "").join("") : "");

let answers = 0;
/** `tool` runs one command first, `tool-late-401` loses its token after it, `partial-401` fails mid-reply. */
function reply(body: { model: string; input: Item[] }, fake: FakeCodexAuth): Record<string, unknown>[] {
	const id = ++answers;
	const users = body.input.filter((item) => item.role === "user").map(textOf).filter((text) => !text.startsWith("[dev3"));
	const prompt = users[users.length - 1] ?? "";
	const ranTool = body.input.some((item) => item.type === "function_call_output");
	const tool = prompt.startsWith("tool") && !ranTool;
	const item = tool
		? { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: "bash", arguments: JSON.stringify({ command: EFFECT_COMMAND }), status: "completed" }
		: { type: "message", id: `msg_${id}`, role: "assistant", status: "completed", content: [{ type: "output_text", text: "answered", annotations: [] }] };
	const response = { id: `resp_${id}`, object: "response", model: body.model, status: "completed", output: [item], usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 25 } };
	const events: Record<string, unknown>[] = [
		{ type: "response.created", response: { ...response, status: "in_progress", output: [] } },
		{ type: "response.output_item.added", output_index: 0, item: tool ? { ...item, arguments: "" } : { ...item, content: [] } },
	];
	if (!tool) {
		events.push(
			{ type: "response.content_part.added", output_index: 0, item_id: item.id, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
			{ type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: "answered" },
		);
	}
	if (prompt === "partial-401") return [...events, { type: "error", status: 401, ...EXPIRED }];
	if (prompt === "tool-late-401" && tool) fake.accepted.clear();
	return [...events, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response }];
}

export function startFakeCodexAuth(): FakeCodexAuth {
	const fake: Omit<FakeCodexAuth, "origin" | "stop"> = { calls: [], accepted: new Set(), exchanges: new Map(), tokenDown: null, openLists: true, deny: null, beforeReject: null, rejectTogether: 1 };
	const full = fake as FakeCodexAuth;
	const refusal = (kind: AuthCall["kind"], token: string): Response | null => {
		const accepted = fake.accepted.has(token);
		const denial = accepted ? fake.deny : { status: 401, body: EXPIRED };
		fake.calls.push({ kind, token, status: denial?.status ?? 200 });
		if (!accepted && kind !== "models") fake.beforeReject?.();
		return denial && Response.json(denial.body, { status: denial.status, headers: denial.headers });
	};
	let waiting: (() => void)[] = [];
	const together = () => new Promise<void>((resolve) => {
		waiting.push(resolve);
		if (waiting.length < fake.rejectTogether) return;
		for (const release of waiting) release();
		waiting = [];
	});
	const server = Bun.serve<{ token: string }>({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(req, self) {
			const path = new URL(req.url).pathname;
			const token = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
			if (path.endsWith("/oauth/token")) {
				const refresh = new URLSearchParams(await req.text()).get("refresh_token") ?? "";
				// Long enough for a second caller to reach the lock while this one still holds it.
				await Bun.sleep(60);
				const next = fake.exchanges.get(refresh);
				const status = fake.tokenDown ?? (next ? 200 : 400);
				fake.calls.push({ kind: "token", token: refresh, status });
				if (status !== 200 || !next) return Response.json({ error: "invalid_grant", secret_echo: refresh }, { status });
				fake.exchanges.delete(refresh);
				fake.accepted.clear();
				fake.accepted.add(next.access);
				return Response.json({ access_token: next.access, refresh_token: next.refresh, id_token: `h.${Buffer.from(JSON.stringify({ sub: "user-1", email: "synthetic@example.com" })).toString("base64url")}.s`, scope: "openid chatgpt.tokens.use.direct", expires_in: 864_000 });
			}
			if (path.endsWith("/models")) {
				return (fake.openLists ? null : refusal("models", token)) ?? Response.json({ models: ["gpt-6.3-astra", "gpt-6.2-sol"].map((slug) => ({ slug, display_name: slug, visibility: "list", context_window: 272_000, input_modalities: ["text"] })) });
			}
			if (!path.endsWith("/responses")) return new Response("not found", { status: 404 });
			if (req.headers.get("upgrade")) {
				const refused = refusal("websocket", token);
				if (refused) return refused;
				return self.upgrade(req, { data: { token } }) ? undefined : new Response("no upgrade", { status: 500 });
			}
			const refused = refusal("sse", token);
			if (refused) {
				await together();
				return refused;
			}
			const raw = Buffer.from(await req.arrayBuffer());
			const body = JSON.parse((req.headers.get("content-encoding") === "zstd" ? zstdDecompressSync(raw) : raw).toString("utf8"));
			return new Response(reply(body, full).map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
		},
		websocket: {
			message(socket, message) {
				// A socket opened with a token that has died since: the backend says so in the stream.
				if (!fake.accepted.has(socket.data.token)) {
					fake.calls.push({ kind: "websocket", token: socket.data.token, status: 401 });
					socket.send(JSON.stringify({ type: "error", status: 401, ...EXPIRED }));
					return;
				}
				for (const event of reply(JSON.parse(String(message)), full)) socket.send(JSON.stringify(event));
			},
		},
	});
	return Object.assign(full, { origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) });
}
