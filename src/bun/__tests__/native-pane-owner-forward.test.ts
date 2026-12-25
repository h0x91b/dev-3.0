/**
 * The wire half of cross-instance owner routing (seq 1381, follow-up to #1218).
 *
 * `resolvePaneOwner` decides WHERE a pane's writes have to go; `forwardToOwner`
 * is what actually takes them there, and until now nothing exercised it. The
 * contract it has to keep is exactly-once: the owning process must perform the
 * whole delivery one time, and every failure must come back as a rejection so
 * the caller reports unproven delivery instead of quietly writing locally too.
 *
 * These run against REAL sockets — a `node:net` server on a unix path and on
 * loopback TCP — with `Bun.connect` bridged onto `node:net` for the duration,
 * because this vitest project runs in Node (see `src/bun/test-setup.ts`). The
 * NDJSON framing, the chunk boundaries, and the connection lifecycle are
 * genuine; only the dialer's name is borrowed. The same path is proven end to
 * end between two real Bun processes in `owner-routing.bun-e2e.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from "vitest";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { forwardToOwner, isForwardToOwnerError } from "../native-pane-owner";
import { CLI_LOOPBACK_HOST } from "../../shared/cli-endpoint";
import { testSocketPath } from "../../../test-scoped-path";

const OWNER_PID = 4711;

/** One request the peer received, already split off the NDJSON stream. */
interface WireRequest {
	id: string;
	method: string;
	params: Record<string, unknown>;
	token?: string;
}

/**
 * A stand-in for the app process that holds the lease. It speaks the same
 * NDJSON request/response the CLI socket server does, and records every line it
 * was handed so a test can prove a delivery arrived exactly one time.
 */
class PeerProcess {
	readonly requests: WireRequest[] = [];
	/** Raw lines, so a malformed or duplicated delivery is still visible. */
	readonly lines: string[] = [];
	connections = 0;
	/** What to do with each request; default is a plain successful reply. */
	respond: (request: WireRequest, socket: net.Socket) => void = (request, socket) => {
		socket.write(`${JSON.stringify({ id: request.id, ok: true, data: { delivered: true } })}\n`);
	};

	private server: net.Server | null = null;
	private readonly sockets = new Set<net.Socket>();

	async listenOnUnixPath(path: string): Promise<string> {
		await this.listen((server) => server.listen(path));
		return path;
	}

	/** The ephemeral loopback port, for the `.endpoint.json` transport. */
	async listenOnLoopback(): Promise<number> {
		await this.listen((server) => server.listen(0, CLI_LOOPBACK_HOST));
		const address = this.server?.address();
		if (!address || typeof address === "string") throw new Error("no loopback port");
		return address.port;
	}

	close(): void {
		for (const socket of this.sockets) socket.destroy();
		this.sockets.clear();
		this.server?.close();
		this.server = null;
	}

	private listen(bind: (server: net.Server) => void): Promise<void> {
		const server = net.createServer((socket) => {
			this.connections++;
			this.sockets.add(socket);
			let buffer = "";
			socket.on("data", (chunk) => {
				buffer += chunk.toString("utf-8");
				for (;;) {
					const newline = buffer.indexOf("\n");
					if (newline === -1) break;
					const line = buffer.slice(0, newline);
					buffer = buffer.slice(newline + 1);
					if (!line) continue;
					this.lines.push(line);
					const request = JSON.parse(line) as WireRequest;
					this.requests.push(request);
					this.respond(request, socket);
				}
			});
			socket.on("error", () => { /* a test closing mid-flight is not a failure */ });
			socket.on("close", () => this.sockets.delete(socket));
		});
		this.server = server;
		return new Promise((resolve, reject) => {
			server.once("error", reject);
			server.once("listening", () => resolve());
			bind(server);
		});
	}
}

/**
 * `Bun.connect` over `node:net`, matching the shape `forwardToOwner` relies on:
 * a promise that rejects when the dial fails, and an `open`/`data`/`close`/
 * `error` handler set driven by the real socket.
 */
interface BunConnectOptions {
	unix?: string;
	hostname?: string;
	port?: number;
	socket: {
		open(socket: { write(data: string): unknown }): void;
		data(socket: unknown, chunk: Uint8Array): void;
		close(): void;
		error(socket: unknown, error: unknown): void;
	};
}

let restoreConnect: (() => void) | null = null;

beforeAll(() => {
	const bun = (globalThis as unknown as { Bun: Record<string, unknown> }).Bun;
	const previous = bun.connect;
	bun.connect = (options: BunConnectOptions) =>
		new Promise((resolve, reject) => {
			const socket = options.unix
				? net.connect(options.unix)
				: net.connect(options.port as number, options.hostname);
			const handle = { write: (data: string) => socket.write(data) };
			socket.on("connect", () => {
				options.socket.open(handle);
				resolve(handle);
			});
			// A node Buffer IS a Uint8Array at runtime; the cast only bridges the
			// ArrayBufferLike generic that TS distinguishes and Bun's handler does not.
			socket.on("data", (chunk) => options.socket.data(handle, chunk as unknown as Uint8Array));
			socket.on("close", () => options.socket.close());
			socket.on("error", (error) => {
				options.socket.error(handle, error);
				reject(error);
			});
		});
	restoreConnect = () => {
		bun.connect = previous;
	};
});

afterAll(() => {
	restoreConnect?.();
});

let root: string;
let peer: PeerProcess;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-owner-forward-"));
	peer = new PeerProcess();
});

afterEach(() => {
	peer.close();
	rmSync(root, { recursive: true, force: true });
});

/**
 * A unix socket path that actually fits the kernel's 104-byte `sun_path` limit —
 * `root` above does not, it hangs off the isolated (and deep) TMPDIR.
 */
function socketPath(): string {
	return testSocketPath("o.sock");
}

/**
 * The dispatch phase a failure carries is load-bearing: a caller may only treat
 * `before-dispatch` as "nothing happened". Everything else means the owner may
 * have performed the whole delivery, so the caller must report an indeterminate
 * outcome instead of resending.
 */
async function phaseOf(promise: Promise<unknown>): Promise<{ phase: string; message: string }> {
	try {
		await promise;
		throw new Error("expected the forward to reject");
	} catch (err) {
		if (!isForwardToOwnerError(err)) throw new Error(`not a ForwardToOwnerError: ${String(err)}`);
		return { phase: err.phase, message: err.message };
	}
}

describe("forwardToOwner over a unix socket", () => {
	// The whole point of forwarding a request rather than the bytes: the owner
	// performs it once. A second line on the wire is a second delivery.
	it("writes the delivery exactly once, even when the reply comes back in pieces", async () => {
		const endpoint = await peer.listenOnUnixPath(socketPath());
		peer.respond = (request, socket) => {
			const line = `${JSON.stringify({ id: request.id, ok: true, data: { delivered: true } })}\n`;
			socket.write(line.slice(0, 7));
			setTimeout(() => socket.write(line.slice(7)), 5);
		};

		await forwardToOwner({ pid: OWNER_PID, endpoint }, "message.send", { text: "once" });

		expect(peer.lines).toHaveLength(1);
		expect(peer.connections).toBe(1);
	});

	it("surfaces the owner's refusal as possibly-dispatched instead of pretending the write landed", async () => {
		const endpoint = await peer.listenOnUnixPath(socketPath());
		peer.respond = (request, socket) => {
			socket.write(`${JSON.stringify({ id: request.id, ok: false, error: "pane-1 is gone" })}\n`);
		};

		const failure = await phaseOf(forwardToOwner({ pid: OWNER_PID, endpoint }, "message.send", { text: "x" }));
		expect(failure.message).toContain("pane-1 is gone");
		expect(failure.phase).toBe("possibly-dispatched");
	});

	it("rejects as before-dispatch when the owner's socket is not there at all", async () => {
		const failure = await phaseOf(
			forwardToOwner({ pid: OWNER_PID, endpoint: testSocketPath("missing.sock") }, "message.send", { text: "x" }),
		);
		expect(failure.phase).toBe("before-dispatch");
	});
});

describe("a forward failure says which side of dispatch it happened on", () => {
	it("keeps a complete write on the dispatched side, so a later timeout is not resendable", async () => {
		const endpoint = await peer.listenOnUnixPath(socketPath());
		// Take the request and answer nothing; the caller's own timeout ends it.
		peer.respond = () => undefined;

		const forward = forwardToOwner({ pid: OWNER_PID, endpoint }, "m", { text: "x" });
		// The request is on the wire; prove the phase flipped without waiting 10s.
		await vi.waitFor(() => expect(peer.requests).toHaveLength(1));
		peer.close();
		const failure = await phaseOf(forward);
		expect(failure.phase).toBe("possibly-dispatched");
	});

	/**
	 * A short write is the one case where the phase must stay `before-dispatch`
	 * even though the socket was open — and it can only be judged in BYTES.
	 * `socket.write` counts bytes; a multibyte payload's string length is smaller,
	 * so comparing against `payload.length` would call a real short write complete.
	 */
	it("treats a multibyte short write as before-dispatch, counting bytes not code units", async () => {
		const bun = (globalThis as unknown as { Bun: Record<string, unknown> }).Bun;
		const previous = bun.connect;
		let stringLength = 0;
		let byteLength = 0;
		bun.connect = (options: BunConnectOptions) =>
			new Promise((resolve) => {
				const handle = {
					write: (data: string) => {
						stringLength = data.length;
						byteLength = Buffer.byteLength(data, "utf8");
						// Accept every byte the string LOOKS like, one short of the truth.
						return byteLength - 1;
					},
				};
				options.socket.open(handle);
				resolve(handle);
			});
		try {
			const text = "日本語のプロンプト".repeat(4);
			const failure = await phaseOf(
				forwardToOwner({ pid: OWNER_PID, endpoint: socketPath() }, "m", { text }),
			);
			expect(byteLength).toBeGreaterThan(stringLength);
			expect(failure.phase).toBe("before-dispatch");
			expect(failure.message).toContain(`${byteLength - 1}/${byteLength} bytes`);
		} finally {
			bun.connect = previous;
		}
	});
});
