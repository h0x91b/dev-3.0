import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createSocketHandlers, startCliListener, type BoundListener, type CliListenFn } from "../cli-listener";
import { pendingWrites } from "../socket-backpressure";
import { CLI_ENDPOINT_TOKEN_MISMATCH, cliEndpointFileName, parseCliEndpointRecord } from "../../shared/cli-endpoint";
import type { CliRequest, CliResponse } from "../../shared/types";

/**
 * The real bind is `Bun.listen`, which does not exist under vitest's Node
 * runtime — inject a fake that records what was requested and hands back the
 * socket handlers so framing can be driven directly. The real round-trip over a
 * real loopback socket is proved by `cli-loopback-transport.bun-e2e.ts`.
 */
function fakeListen(port = 51515) {
	const calls: Array<{ unix?: string; hostname?: string; port?: number; socket: unknown }> = [];
	let stopped = 0;
	const listen: CliListenFn = (opts) => {
		calls.push(opts);
		const bound: BoundListener = { port: opts.unix ? undefined : port, stop: () => { stopped++; } };
		return bound;
	};
	return {
		listen,
		calls,
		stopped: () => stopped,
		handlers: () => calls[calls.length - 1].socket as ReturnType<typeof createSocketHandlers>,
	};
}

function tempSocketsDir(): string {
	return mkdtempSync(join(process.env.DEV3_TEST_ROOT as string, "cli-listener-"));
}

const echoHandler = async (req: CliRequest): Promise<CliResponse> => ({ id: req.id, ok: true, data: { echoed: req.method } });

/** Mock socket that captures everything the handlers write. */
function mockSocket() {
	const written: Buffer[] = [];
	return {
		written,
		text: () => Buffer.concat(written).toString("utf-8"),
		write(data: Buffer): number {
			written.push(Buffer.from(data));
			return data.length;
		},
		end(): void { /* nothing to assert */ },
	};
}

function responses(socket: ReturnType<typeof mockSocket>): CliResponse[] {
	return socket.text().split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as CliResponse);
}

function requestLine(method: string, token?: string): string {
	const req: CliRequest = { id: `req-${method}`, method, params: {}, ...(token ? { token } : {}) };
	return JSON.stringify(req) + "\n";
}

function readRecord(endpoint: string) {
	const record = parseCliEndpointRecord(readFileSync(endpoint, "utf-8"));
	if (!record) throw new Error(`Endpoint record did not parse: ${endpoint}`);
	return record;
}

beforeEach(() => {
	pendingWrites.clear();
});

describe("startCliListener (unix transport)", () => {
	it("binds the historical socket path, writes the guest sidecar and never requires a token", async () => {
		const dir = tempSocketsDir();
		const fake = fakeListen();

		const listener = startCliListener({
			socketsDir: dir,
			pid: 4242,
			hostTaskId: "aabbccdd-1111-2222-3333-444444444444",
			transport: "unix",
			handle: echoHandler,
			listen: fake.listen,
		});

		expect(listener.endpoint).toBe(join(dir, "4242.sock"));
		expect(listener.transport).toBe("unix");
		expect(listener.port).toBeUndefined();
		expect(fake.calls[0].unix).toBe(join(dir, "4242.sock"));
		expect(fake.calls[0].hostname).toBeUndefined();

		// No endpoint record on POSIX — older builds must keep seeing only `.sock`.
		expect(existsSync(join(dir, cliEndpointFileName(4242)))).toBe(false);
		const meta = JSON.parse(readFileSync(join(dir, "4242.meta.json"), "utf-8"));
		expect(meta).toMatchObject({ pid: 4242, hostTaskId: "aabbccdd-1111-2222-3333-444444444444" });

		// The Unix carrier never requires a token.
		const socket = mockSocket();
		await fake.handlers().data(socket, requestLine("task.show"));

		expect(responses(socket)[0]).toMatchObject({ ok: true, data: { echoed: "task.show" } });
	});
});

describe("startCliListener (loopback TCP transport)", () => {
	it("binds 127.0.0.1 on an ephemeral port and publishes the record", () => {
		const dir = tempSocketsDir();
		const fake = fakeListen(60123);

		const listener = startCliListener({
			socketsDir: dir,
			pid: 7001,
			hostTaskId: null,
			transport: "tcp",
			handle: echoHandler,
			listen: fake.listen,
		});

		expect(fake.calls[0].hostname).toBe("127.0.0.1");
		expect(fake.calls[0].port).toBe(0);
		expect(fake.calls[0].unix).toBeUndefined();

		expect(listener.endpoint).toBe(join(dir, cliEndpointFileName(7001)));
		expect(listener.transport).toBe("tcp");
		expect(listener.port).toBe(60123);

		const record = readRecord(listener.endpoint);
		expect(record).toMatchObject({ v: 1, pid: 7001, host: "127.0.0.1", port: 60123, hostTaskId: null });
		expect(record.token).toHaveLength(64);

		// The loopback record carries its own guest info — no separate sidecar.
		expect(existsSync(join(dir, "7001.meta.json"))).toBe(false);
	});
});

describe("loopback request handling", () => {
	function startTcp(): { handlers: ReturnType<typeof createSocketHandlers>; token: string } {
		const dir = tempSocketsDir();
		const fake = fakeListen();
		const listener = startCliListener({
			socketsDir: dir, pid: 9001, hostTaskId: null, transport: "tcp", handle: echoHandler, listen: fake.listen,
		});
		return { handlers: fake.handlers(), token: readRecord(listener.endpoint).token };
	}

	it("rejects a mismatched token and a request carrying no token", async () => {
		const { handlers } = startTcp();
		for (const token of ["not-the-token", undefined]) {
			const socket = mockSocket();
			await handlers.data(socket, requestLine("task.update", token));
			expect(responses(socket)[0], String(token)).toMatchObject({ ok: false, error: CLI_ENDPOINT_TOKEN_MISMATCH });
		}
	});
});

