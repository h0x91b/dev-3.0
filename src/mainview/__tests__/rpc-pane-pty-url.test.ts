/**
 * Native pane PTY URLs over the remote (browser) RPC transport: the host answers
 * with its own loopback URL, which the transport must rebuild for this origin.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class MockWebSocket {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSED = 3;

	readyState = MockWebSocket.CONNECTING;
	readonly sent: string[] = [];
	readonly close = vi.fn();
	private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

	constructor() {
		sockets.push(this);
	}

	send(packet: string) {
		this.sent.push(packet);
	}

	addEventListener(type: string, listener: (event: unknown) => void) {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
	}

	dispatch(type: string, event: unknown = {}) {
		for (const listener of this.listeners.get(type) ?? []) listener(event);
	}
}

let sockets: MockWebSocket[] = [];

beforeEach(() => {
	vi.resetModules();
	sockets = [];
	delete (window as unknown as { __electrobunWebviewId?: string }).__electrobunWebviewId;
	vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));
	vi.stubGlobal("WebSocket", MockWebSocket);
});

afterEach(() => {
	vi.unstubAllGlobals();
	document.documentElement.classList.remove("browser-mode");
});

/** Ask for a pane URL and answer the request the way the host would. */
async function paneUrl(paneId: string, hostAnswer: unknown) {
	const { api } = await import("../rpc");
	await Promise.resolve();
	await Promise.resolve();
	const socket = sockets[0]!;
	socket.readyState = MockWebSocket.OPEN;
	socket.dispatch("open");
	const result = api.request.getPanePtyUrl({ taskId: "task-1", paneId });
	await Promise.resolve();
	const request = socket.sent
		.map((raw) => JSON.parse(raw) as { id: number; method: string })
		.find((packet) => packet.method === "getPanePtyUrl")!;
	socket.dispatch("message", {
		data: JSON.stringify({ type: "response", id: request.id, success: true, payload: hostAnswer }),
	});
	return result;
}

describe("getPanePtyUrl over the remote transport", () => {
	const origin = () => `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;

	it.each([
		["the first pane", "pane-1", "task-1"],
		["an extra pane", "pane-2", "task-1~pane-2"],
	])("rebuilds the URL of %s on this origin, without the host's token", async (_name, paneId, session) => {
		const result = await paneUrl(paneId, { url: `ws://127.0.0.1:50123?session=${session}&token=host-secret` });

		expect(result).toEqual({ url: `${origin()}/pty?session=${session}` });
	});

	it("passes a gone pane through", async () => {
		expect(await paneUrl("pane-2", { gone: true })).toEqual({ gone: true });
	});
});
