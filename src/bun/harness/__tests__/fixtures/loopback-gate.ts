/**
 * Keeps a test's own processes on this machine. Every HTTP client they use (Bun's and Node's, in a worker too, and curl)
 * takes the proxy from the environment, and the proxy is this one: it notes the address and refuses. What takes no proxy,
 * a WebSocket or a bare socket, is refused in the process by `loopback-only.ts`, which reports here the same way.
 */
import { createServer, type Socket } from "node:net";
import { join } from "node:path";

export interface LoopbackGate {
	/** What the process and everything it starts must run with. */
	env: Record<string, string>;
	/** Every other machine something asked for, as `host:port`. */
	tried: Set<string>;
	close(): void;
}

const LOCAL = "127.0.0.1,localhost,::1";

export async function openLoopbackGate(): Promise<LoopbackGate> {
	const tried = new Set<string>();
	const open = new Set<Socket>();
	const server = createServer((socket) => {
		open.add(socket);
		socket.on("close", () => open.delete(socket)).on("error", () => {});
		socket.once("data", (head) => {
			// `CONNECT host:443 HTTP/1.1` for https, `GET http://host/path HTTP/1.1` for http.
			const target = String(head).split(" ", 2)[1] ?? "";
			tried.add(target.includes("://") ? new URL(target).host : target);
			socket.end("HTTP/1.1 403 Blocked by the test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
		});
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const proxy = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	const env: Record<string, string> = { BUN_OPTIONS: `--preload=${join(__dirname, "loopback-only.ts")}` };
	for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) env[name] = env[name.toLowerCase()] = proxy;
	env.NO_PROXY = env.no_proxy = LOCAL;
	return {
		env, tried,
		close: () => {
			for (const socket of open) socket.destroy();
			server.close();
		},
	};
}
