import { describe, it, expect, vi, beforeEach } from "vitest";

// Shared registry populated by the mocked BrowserWindow constructor.
// Tests peek at it to trigger focus/close handlers on individual windows.
type FakeWindow = {
	webview: {
		rpc: { send: Record<string, ReturnType<typeof vi.fn>> };
		openDevTools: ReturnType<typeof vi.fn>;
		on: ReturnType<typeof vi.fn>;
		/** Every listener the code under test attached to a webview event, by name. */
		listeners: Record<string, Array<() => void>>;
	};
	getSize: ReturnType<typeof vi.fn>;
	setSize: ReturnType<typeof vi.fn>;
	getFrame: ReturnType<typeof vi.fn>;
	setFrame: ReturnType<typeof vi.fn>;
	isFullScreen: ReturnType<typeof vi.fn>;
	setFullScreen: ReturnType<typeof vi.fn>;
	setTitle: ReturnType<typeof vi.fn>;
	focus: ReturnType<typeof vi.fn>;
	isMinimized: ReturnType<typeof vi.fn>;
	unminimize: ReturnType<typeof vi.fn>;
	on: ReturnType<typeof vi.fn>;
	handlers: Record<string, () => void>;
	/** The RPC request handlers this window's own rpc instance was built with. */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	rpcRequests: Record<string, (...args: any[]) => any>;
	frame?: { x: number; y: number; width: number; height: number };
};

// vi.mock is hoisted, so the registry must live on globalThis rather than a
// local const (which wouldn't exist at hoist time).
const globalBag = globalThis as typeof globalThis & { __fakeWindows: FakeWindow[] };
globalBag.__fakeWindows = [];
const createdWindows: FakeWindow[] = globalBag.__fakeWindows;

vi.mock("electrobun/bun", () => {
	const bag = (globalThis as typeof globalThis & { __fakeWindows: FakeWindow[] });
	class FakeBrowserWindow {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		webview: any;
		getSize: ReturnType<typeof vi.fn>;
		setSize: ReturnType<typeof vi.fn>;
		getFrame: ReturnType<typeof vi.fn>;
		setFrame: ReturnType<typeof vi.fn>;
		isFullScreen: ReturnType<typeof vi.fn>;
		setFullScreen: ReturnType<typeof vi.fn>;
		setTitle: ReturnType<typeof vi.fn>;
		focus: ReturnType<typeof vi.fn>;
		isMinimized: ReturnType<typeof vi.fn>;
		unminimize: ReturnType<typeof vi.fn>;
		on: ReturnType<typeof vi.fn>;
		handlers: Record<string, () => void>;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		rpcRequests: Record<string, (...args: any[]) => any>;
		frame?: { x: number; y: number; width: number; height: number };
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		constructor(opts?: any) {
			this.frame = opts?.frame;
			this.rpcRequests = opts?.rpc?.__requests ?? {};
			const fakeSend: Record<string, ReturnType<typeof vi.fn>> = {};
			const handlers: Record<string, () => void> = {};
			const listeners: Record<string, Array<() => void>> = {};
			this.webview = {
				rpc: {
					send: new Proxy(fakeSend, {
						get(target, prop: string) {
							if (!(prop in target)) target[prop] = vi.fn();
							return target[prop];
						},
					}),
				},
				openDevTools: vi.fn(),
				on: vi.fn((name: string, fn: () => void) => {
					(listeners[name] ??= []).push(fn);
				}),
				listeners,
			};
			this.getSize = vi.fn(() => ({ width: 800, height: 600 }));
			this.setSize = vi.fn();
			this.getFrame = vi.fn(() => this.frame ?? { x: 0, y: 0, width: 800, height: 600 });
			this.setFrame = vi.fn((x: number, y: number, width: number, height: number) => {
				this.frame = { x, y, width, height };
			});
			this.isFullScreen = vi.fn(() => false);
			this.setFullScreen = vi.fn();
			this.setTitle = vi.fn();
			this.focus = vi.fn();
			this.isMinimized = vi.fn(() => false);
			this.unminimize = vi.fn();
			this.on = vi.fn((name: string, handler: () => void) => {
				handlers[name] = handler;
			});
			this.handlers = handlers;
			bag.__fakeWindows.push(this as unknown as FakeWindow);
		}
	}
	return {
		BrowserView: {
			// __requests exposes the per-window request handlers to the test; the
			// real defineRPC keeps them private inside the transport.
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			defineRPC: vi.fn((opts: any) => ({ setTransport: vi.fn(), __requests: opts?.handlers?.requests ?? {} })),
		},
		BrowserWindow: FakeBrowserWindow,
		Screen: {
			getPrimaryDisplay: () => ({
				id: 1,
				bounds: { x: 0, y: 0, width: 1920, height: 1080 },
				workArea: { x: 0, y: 0, width: 1920, height: 1080 },
			}),
			getAllDisplays: () => [
				{
					id: 1,
					bounds: { x: 0, y: 0, width: 1920, height: 1080 },
					workArea: { x: 0, y: 0, width: 1920, height: 1080 },
				},
			],
		},
	};
});

// Isolate from any real ~/.dev3.0/window-state.json so createAppWindow always
// takes the default centered-placement path (loadWindowState → null).
vi.mock("node:fs", () => ({
	existsSync: () => false,
	readFileSync: vi.fn(),
	writeFileSync: vi.fn(),
	mkdirSync: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		info: vi.fn(),
		debug: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

import { createAppWindow, broadcastToAllWindows, sendToFocusedWindow, getAllWindows, getWindowCount, __resetForTests } from "../window-manager";
import { CLIENT_GONE_GRACE_MS, forgetRendererClient, hasRendererClient, recordRendererHeartbeat, resetRendererWatchdog, startRendererWatchdog } from "../renderer-watchdog";

beforeEach(() => {
	createdWindows.length = 0;
	__resetForTests();
	vi.useFakeTimers();
});

describe("window-manager", () => {
	function spawn() {
		return createAppWindow({
			title: "dev-3.0",
			url: "views://mainview/index.html",
			handlers: {},
		});
	}

	it("registers new windows, exposes them via getAllWindows, and broadcasts push messages to every one", () => {
		spawn();
		spawn();

		expect(getWindowCount()).toBe(2);
		expect(getAllWindows()).toHaveLength(2);
		spawn();
		spawn();

		broadcastToAllWindows("portsUpdated", { taskId: "abc", ports: [] });

		for (const win of createdWindows) {
			expect(win.webview.rpc.send.portsUpdated).toHaveBeenCalledWith({ taskId: "abc", ports: [] });
		}
	});

	it("sends menu actions to the focused window only", () => {
		spawn();
		const second = createdWindows[0]; // only one in scope
		spawn();

		// Simulate focus landing on the second window
		const secondWin = createdWindows[1];
		secondWin.handlers.focus?.();

		sendToFocusedWindow("navigateToSettings");

		expect(secondWin.webview.rpc.send.navigateToSettings).toHaveBeenCalledWith({});
		expect(second.webview.rpc.send.navigateToSettings).not.toHaveBeenCalled();
	});
});

describe("heartbeat clients of a closed window", () => {
	const hiddenBeat = (clientId: string) => ({ clientId, sinceLastBeatMs: 0, visible: false, hiddenSinceLastBeat: true, terminals: 0, frameErrorPanes: 0 });

	function spawnBeating(clientId: string) {
		createAppWindow({
			title: "dev-3.0",
			url: "views://mainview/index.html",
			// The app's own heartbeat handlers, without the watchdog sweep (which skips hidden windows).
			handlers: {
				rendererHeartbeat: (beat: any) => recordRendererHeartbeat(beat),
				rendererHeartbeatStop: ({ clientId: id }: { clientId: string }) => forgetRendererClient(id),
			} as any,
		});
		const win = createdWindows[createdWindows.length - 1];
		win.rpcRequests.rendererHeartbeat(hiddenBeat(clientId));
		return win;
	}

	let now = 0;
	beforeEach(() => {
		resetRendererWatchdog();
		startRendererWatchdog({ now: () => now, setInterval: () => 0, clearInterval: () => {} });
	});

	it("forgets a hidden window's client when it closes without a goodbye, and keeps another open window's client", () => {
		const closing = spawnBeating("hidden-window");
		const staying = spawnBeating("other-window");
		expect(hasRendererClient()).toBe(true);

		closing.handlers.close();
		now += CLIENT_GONE_GRACE_MS;
		expect(hasRendererClient()).toBe(true);
		staying.handlers.close();
		now += CLIENT_GONE_GRACE_MS;
		expect(hasRendererClient()).toBe(false);
	});
});
