/** The listening end of a tunnel: WebSockets with the encrypted bytes of the mesh, and nothing else. No page, no RPC, no file. */
import { randomBytes } from "node:crypto";

export const MAX_PAYLOAD_BYTES = 256 * 1024;
export const MAX_QUEUED_BYTES = 1024 * 1024;
/** Cloudflare closes a connection that is silent for 100 s; the mesh pings far more often. */
const IDLE_SECONDS = 120;

export interface TunnelSocket {
	send(bytes: Uint8Array): void;
	/** Bytes given to `send` that have not left yet. */
	queued(): number;
	close(): void;
}

export interface SocketEvents {
	data(bytes: Buffer): void;
	closed(): void;
}

export interface TunnelListener {
	port: number;
	/** The secret part of the address: without it a caller gets a 404. */
	path: string;
	stop(): void;
}

/** `accept` returns null when there is no room for one more. */
export type Listen = (accept: (socket: TunnelSocket) => SocketEvents | null) => TunnelListener;
export type Dial = (url: string, opened: (socket: TunnelSocket) => SocketEvents | null, failed: () => void) => void;

export const listen: Listen = (accept) => {
	const path = `/${randomBytes(32).toString("hex")}`;
	const server = Bun.serve<{ events: SocketEvents | null }>({
		hostname: "127.0.0.1",
		port: 0,
		fetch(request, server) {
			if (new URL(request.url).pathname === path && server.upgrade(request, { data: { events: null } })) return undefined;
			return new Response(null, { status: 404 });
		},
		websocket: {
			maxPayloadLength: MAX_PAYLOAD_BYTES,
			backpressureLimit: MAX_QUEUED_BYTES,
			closeOnBackpressureLimit: true,
			idleTimeout: IDLE_SECONDS,
			open(ws) {
				ws.data.events = accept({ send: (bytes) => void ws.sendBinary(bytes), queued: () => ws.getBufferedAmount(), close: () => ws.close() });
				if (!ws.data.events) ws.close();
			},
			message(ws, message) {
				if (typeof message === "string") ws.close();
				else ws.data.events?.data(message);
			},
			close: (ws) => ws.data.events?.closed(),
		},
	});
	return { port: server.port as number, path, stop: () => void server.stop(true) };
};
