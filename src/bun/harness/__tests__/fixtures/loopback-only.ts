/**
 * Refuses the connections that take no proxy, a WebSocket and a bare socket, to any other machine, and reports them to
 * `loopback-gate.ts`. Loaded into every bun process of a gated test, and into its workers by `loopback-worker.ts`.
 */
import { Socket } from "node:net";

const LOCAL = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0", ""]);

function refuse(host: string, port: string | number): never {
	// The gate is the proxy: it sees the address.
	void fetch(`http://${host}:${port}/`).catch(() => {});
	throw new Error(`blocked by the test: ${host}:${port} is not this machine`);
}

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
	const [first, second] = Array.isArray(args[0]) ? args[0] : args;
	const to = typeof first === "object" && first !== null ? (first as { host?: string; port?: number | string; path?: string }) : { port: first as number | string, host: typeof second === "string" ? second : "" };
	// Without a host it is this machine; with a path, a local socket file.
	if (!to.path && to.host && !LOCAL.has(to.host)) refuse(to.host, to.port ?? 0);
	return Reflect.apply(connect, this, args);
} as typeof connect;

const dial = Bun.connect;
Bun.connect = ((options: { hostname?: string; port?: number }) => {
	if (options.hostname && !LOCAL.has(options.hostname)) refuse(options.hostname, options.port ?? 0);
	return dial(options as never);
}) as typeof Bun.connect;

const RealWebSocket = globalThis.WebSocket;
globalThis.WebSocket = class extends RealWebSocket {
	constructor(url: string | URL, options?: never) {
		const { hostname, port, protocol } = new URL(url);
		if (!LOCAL.has(hostname)) refuse(hostname, port || (protocol === "wss:" ? 443 : 80));
		super(url, options);
	}
} as typeof WebSocket;
