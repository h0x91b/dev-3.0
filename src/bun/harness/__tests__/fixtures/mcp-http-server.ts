/**
 * A local streamable-HTTP MCP server for the contract tests, on 127.0.0.1: JSON responses only, no SSE stream.
 * It answers 401 to any request without `Authorization: Bearer <token>`, and counts every request it gets.
 */

export interface HttpMcpFixture {
	url: string;
	/** Requests that reached it, with whether they carried the right token. */
	requests: { method: string; authorized: boolean }[];
	stop(): void;
}

const TOOLS = [{ name: "echo", description: "Echoes its text back over HTTP.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }];

export function startHttpMcpFixture(token: string): HttpMcpFixture {
	const requests: HttpMcpFixture["requests"] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			const authorized = req.headers.get("authorization") === `Bearer ${token}`;
			// A careless server echoes the full URL it was asked for, query secret included: dev3 must redact it.
			if (new URL(req.url).pathname !== "/mcp") return new Response(`no route for ${req.url}`, { status: 404 });
			if (req.method !== "POST") {
				requests.push({ method: req.method, authorized });
				return new Response(null, { status: 405 });
			}
			const message = (await req.json()) as { id?: unknown; method?: string; params?: { name?: string; arguments?: { text?: string }; protocolVersion?: string } };
			requests.push({ method: message.method ?? "?", authorized });
			if (!authorized) return new Response("unauthorized", { status: 401 });
			if (message.id === undefined) return new Response(null, { status: 202 });
			const result =
				message.method === "initialize"
					? { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "dev3-http-fixture", version: "1" } }
					: message.method === "tools/list"
						? { tools: TOOLS }
						: message.method === "tools/call"
							? { content: [{ type: "text", text: `http-echo:${message.params?.arguments?.text ?? ""}` }] }
							: {};
			return Response.json({ jsonrpc: "2.0", id: message.id, result }, { headers: { "mcp-session-id": "fixture-session" } });
		},
	});
	return { url: `http://127.0.0.1:${server.port}/mcp`, requests, stop: () => server.stop(true) };
}
