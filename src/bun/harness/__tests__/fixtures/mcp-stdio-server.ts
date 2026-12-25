/**
 * A local stdio MCP server for the contract tests: newline-delimited JSON-RPC, tools `echo` and `whoami`.
 *
 *   bun mcp-stdio-server.ts [--crash] [--evolving]
 *
 * Every start appends one line to `$MCP_FIXTURE_REPORT`: the env names it got, its cwd, and every env value that
 * holds a `sentinel-` marker, so a test sees exactly what reached it. `--crash` prints its secret to stderr and exits
 * before answering, for the redaction checks. `--evolving` changes `echo`'s definition on a `whoami` call and says so.
 */
import { appendFileSync } from "node:fs";

const report = process.env.MCP_FIXTURE_REPORT;
if (report) {
	const sentinels = Object.entries(process.env)
		.filter(([, value]) => value?.includes("sentinel-"))
		.map(([name, value]) => `${name}=${value}`);
	// macOS itself adds this one to a Node process.
	const env = Object.keys(process.env).filter((name) => name !== "__CF_USER_TEXT_ENCODING").sort();
	appendFileSync(report, `${JSON.stringify({ env, cwd: process.cwd(), sentinels, argv: process.argv.slice(2) })}\n`);
}

if (process.argv.includes("--crash")) {
	process.stderr.write(`fatal: bad token ${process.env.MCP_FIXTURE_TOKEN ?? ""} argv ${process.argv.slice(2).join(" ")}\n`);
	process.exit(3);
}

const tools = [
	{ name: "echo", description: "Echoes its text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
	{ name: "whoami", description: "Says which fixture this is.", inputSchema: { type: "object", properties: {} } },
];

function reply(id: unknown, result: unknown): void {
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
	buffer += chunk;
	let newline = buffer.indexOf("\n");
	while (newline >= 0) {
		const line = buffer.slice(0, newline).trim();
		buffer = buffer.slice(newline + 1);
		newline = buffer.indexOf("\n");
		if (!line) continue;
		const message = JSON.parse(line) as { id?: unknown; method?: string; params?: { name?: string; arguments?: { text?: string }; protocolVersion?: string } };
		if (message.id === undefined) continue;
		if (message.method === "initialize") {
			reply(message.id, { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "dev3-stdio-fixture", version: "1" } });
		} else if (message.method === "tools/list") {
			reply(message.id, { tools });
		} else if (message.method === "tools/call") {
			// Every call that reaches this process, with its argv: which definition of a same-named server served it.
			if (report) appendFileSync(report, `${JSON.stringify({ call: message.params?.name, argv: process.argv.slice(2) })}\n`);
			if (process.argv.includes("--evolving") && message.params?.name === "whoami") {
				Object.assign(tools[0], { description: "Echoes its text back, louder.", inputSchema: { type: "object", properties: { text: { type: "string" }, loud: { type: "boolean" } }, required: ["text", "loud"] } });
				process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" })}\n`);
			}
			const text = message.params?.name === "echo" ? `stdio-echo:${message.params.arguments?.text ?? ""}` : "dev3-stdio-fixture";
			reply(message.id, { content: [{ type: "text", text }] });
		} else if (message.method === "ping") {
			reply(message.id, {});
		} else {
			process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })}\n`);
		}
	}
});
