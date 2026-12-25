import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { defineRPCMock, adjustZoomMock, applyZoomMock, pingMock, initSocketToBunMock, bunBridgeMock, electroviewInstances, socketFactory } = vi.hoisted(() => ({
	bunBridgeMock: vi.fn(),
	electroviewInstances: [] as any[],
	socketFactory: { make: (): any => ({ close: vi.fn() }) },
	defineRPCMock: vi.fn(),
	adjustZoomMock: vi.fn(),
	applyZoomMock: vi.fn(),
	pingMock: vi.fn(),
	initSocketToBunMock: vi.fn(),
}));

vi.mock("electrobun/view", () => {
	class ElectroviewMock {
		static defineRPC = defineRPCMock;
		rpc = { request: { ping: pingMock } };
		bunSocket = socketFactory.make();
		initSocketToBun = initSocketToBunMock;
		bunBridge = bunBridgeMock;

		constructor(_options: unknown) {
			electroviewInstances.push(this);
		}
	}

	return { Electroview: ElectroviewMock };
});

vi.mock("../zoom", () => ({
	adjustZoom: adjustZoomMock,
	applyZoom: applyZoomMock,
	ZOOM_STEP: 0.1,
	DEFAULT_ZOOM: 1,
}));

describe("Browser RPC transport", () => {
	beforeEach(() => {
		vi.resetModules();
		vi.clearAllMocks();
		vi.unstubAllGlobals();
		localStorage.clear();
		delete (window as any).__electrobunWebviewId;
		document.documentElement.classList.remove("browser-mode");
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		document.documentElement.classList.remove("browser-mode");
	});

	it("rejects in-flight requests immediately when the browser websocket closes", async () => {
		const sockets: MockWebSocket[] = [];
		// Boot with a valid session cookie: the refresh probe succeeds and the
		// machine opens the RPC socket.
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));

		class MockWebSocket {
			static CONNECTING = 0;
			static OPEN = 1;
			static CLOSING = 2;
			static CLOSED = 3;

			readyState = MockWebSocket.CONNECTING;
			readonly send = vi.fn();
			private readonly listeners = new Map<string, Array<(event: any) => void>>();

			constructor(public readonly url: string) {
				sockets.push(this);
			}

			addEventListener(type: string, listener: (event: any) => void) {
				const current = this.listeners.get(type) ?? [];
				current.push(listener);
				this.listeners.set(type, current);
			}

			dispatch(type: string, event: any = {}) {
				for (const listener of this.listeners.get(type) ?? []) {
					listener(event);
				}
			}
		}

		vi.stubGlobal("WebSocket", MockWebSocket);
		vi.stubGlobal("DecompressionStream", class {});

		const { api } = await import("../rpc");
		await Promise.resolve();
		await Promise.resolve();
		const socket = sockets[0];
		expect(socket).toBeDefined();
		expect(document.documentElement.classList.contains("browser-mode")).toBe(true);
		expect(socket.url).toMatch(/\/rpc\?gzip=1$/);

		socket.dispatch("open");
		socket.readyState = MockWebSocket.OPEN;

		let rejection: unknown = null;
		void (api.request as any).getAvailableApps().catch((err: unknown) => {
			rejection = err;
		});

		await Promise.resolve();
		expect(socket.send).toHaveBeenCalledTimes(1);

		socket.readyState = MockWebSocket.CLOSED;
		socket.dispatch("close", { code: 1006, reason: "network gone" });

		await Promise.resolve();
		expect(rejection).toBeInstanceOf(Error);
		expect((rejection as Error).message).toContain("RPC connection closed");
	});

	it("delivers requests started while reconnecting after the replacement socket opens", async () => {
		vi.useFakeTimers();
		const sockets: MockWebSocket[] = [];
		// Valid session cookie throughout: boot probe and post-close probe succeed.
		vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200 }));

		class MockWebSocket {
			static CONNECTING = 0;
			static OPEN = 1;
			static CLOSING = 2;
			static CLOSED = 3;

			readyState = MockWebSocket.CONNECTING;
			readonly send = vi.fn();
			readonly close = vi.fn();
			private readonly listeners = new Map<string, Array<(event: any) => void>>();

			constructor(public readonly url: string) {
				sockets.push(this);
			}

			addEventListener(type: string, listener: (event: any) => void) {
				const current = this.listeners.get(type) ?? [];
				current.push(listener);
				this.listeners.set(type, current);
			}

			dispatch(type: string, event: any = {}) {
				for (const listener of this.listeners.get(type) ?? []) listener(event);
			}
		}

		vi.stubGlobal("WebSocket", MockWebSocket);

		const { api } = await import("../rpc");
		await Promise.resolve();
		await Promise.resolve();
		const first = sockets[0];
		first.readyState = MockWebSocket.OPEN;
		first.dispatch("open");
		first.readyState = MockWebSocket.CLOSED;
		first.dispatch("close", { code: 1006, reason: "network gone" });

		void api.request.getTasks({ projectId: "p1" });
		await vi.advanceTimersByTimeAsync(2_000);
		const replacement = sockets[1];
		expect(replacement).toBeDefined();
		replacement.readyState = MockWebSocket.OPEN;
		replacement.dispatch("open");
		await Promise.resolve();

		expect(replacement.send).toHaveBeenCalledTimes(1);
		// Over a network link a board never asks for its whole history by default.
		expect(JSON.parse(replacement.send.mock.calls[0]![0]).params).toEqual({ projectId: "p1", finishedTasks: "card" });
		await vi.advanceTimersByTimeAsync(2_000);
		expect(sockets).toHaveLength(2);
	});
	// The startup loss on desktop: a request sent before the bridge socket opened
	// went through the native postMessage bridge, which frees its copy after 1 s.
	it("holds bridge messages until the Electrobun socket opens", async () => {
		bunBridgeMock.mockReset();
		electroviewInstances.length = 0;
		const listeners: Record<string, () => void> = {};
		const socket = {
			readyState: WebSocket.CONNECTING as number,
			close: vi.fn(),
			addEventListener: (type: string, cb: () => void) => { listeners[type] = cb; },
		};
		const defaultFactory = socketFactory.make;
		socketFactory.make = () => socket;
		defineRPCMock.mockReturnValue({});
		vi.resetModules();
		(window as any).__electrobunWebviewId = "test-webview";

		await import("../rpc");
		const view = electroviewInstances[0];
		view.bunBridge('{"type":"request","method":"getGlobalSettings"}');
		expect(bunBridgeMock).not.toHaveBeenCalled();

		socket.readyState = WebSocket.OPEN;
		listeners.open?.();
		expect(bunBridgeMock).toHaveBeenCalledWith('{"type":"request","method":"getGlobalSettings"}');
		socketFactory.make = defaultFactory;
		delete (window as any).__electrobunWebviewId;
	});
});
