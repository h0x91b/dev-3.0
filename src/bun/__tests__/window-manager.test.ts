import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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

import {
	createAppWindow,
	broadcastToAllWindows,
	sendToFocusedWindow,
	focusFocusedWindow,
	getFocusedWindow,
	getAllWindows,
	getWindowCount,
	handleDisplayConfigurationChange,
	__resetForTests,
} from "../window-manager";
import { forgetRendererClient, hasRendererClient, recordRendererHeartbeat, resetRendererWatchdog } from "../renderer-watchdog";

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

	// A dev launch starts minimized, and focus() alone leaves it iconic on Windows.
	it("focusFocusedWindow restores a minimized window before focusing it", () => {
		spawn();
		createdWindows[0].isMinimized.mockReturnValue(true);

		expect(focusFocusedWindow()).toBe(true);
		expect(createdWindows[0].unminimize).toHaveBeenCalledTimes(1);
		expect(createdWindows[0].focus).toHaveBeenCalledTimes(1);
	});

	it("focusFocusedWindow returns false when no window is open", () => {
		expect(focusFocusedWindow()).toBe(false);
	});

	it("focusFocusedWindow brings the focused window to the front", () => {
		spawn();
		spawn();

		const secondWin = createdWindows[1];
		secondWin.handlers.focus?.();

		expect(focusFocusedWindow()).toBe(true);
		expect(secondWin.focus).toHaveBeenCalledTimes(1);
		expect(createdWindows[0].focus).not.toHaveBeenCalled();
		expect(secondWin.unminimize).not.toHaveBeenCalled();
	});

	it("removes windows on close and falls back to another focused window", () => {
		spawn();
		spawn();

		const [first, second] = createdWindows;
		// Focus second, then close it — focused should roll back to first.
		second.handlers.focus?.();
		second.handlers.close?.();

		expect(getWindowCount()).toBe(1);
		expect(getFocusedWindow()).toBe(first);

		// Closing the last window leaves no focused window. Electrobun will
		// auto-quit in the real app; the registry simply goes empty here.
		first.handlers.close?.();
		expect(getWindowCount()).toBe(0);
		expect(getFocusedWindow()).toBe(null);
	});

	it("clamps cascade offset so windows stay within the work area", () => {
		// Mock workArea: 1920×1080. With RATIO=0.95:
		//   window size = 1824×1026, centered at (48, 27).
		//   max x = 1920-1824 = 96, max y = 1080-1026 = 54.
		// Second window (offset=40): unclamped y=67 would exceed maxY=54.
		spawn(); // size=0 before → offset=0
		spawn(); // size=1 before → offset=40

		const [, secondWin] = createdWindows;
		// y must not exceed wa.height - window.height (= 1080 - 1026 = 54)
		expect(secondWin.frame?.y).toBeLessThanOrEqual(54);
		// x must not exceed wa.width - window.width (= 1920 - 1824 = 96)
		expect(secondWin.frame?.x).toBeLessThanOrEqual(96);
	});

	it("titles only the window whose renderer reported the context", () => {
		spawn();
		spawn();

		const [first, second] = createdWindows;
		second.rpcRequests.setWindowTitleContext({ context: "Fix auth race" });

		expect(second.setTitle).toHaveBeenCalledWith("Fix auth race · dev-3.0");
		expect(first.setTitle).not.toHaveBeenCalled();
	});

	it("falls back to the bare base title when the route has no context", () => {
		spawn();
		const [win] = createdWindows;

		win.rpcRequests.setWindowTitleContext({ context: null });

		expect(win.setTitle).toHaveBeenCalledWith("dev-3.0");
	});

	it("ignores a title report that arrives after the window closed", () => {
		spawn();
		const [win] = createdWindows;
		win.handlers.close?.();

		expect(() => win.rpcRequests.setWindowTitleContext({ context: "Late" })).not.toThrow();
		expect(win.setTitle).not.toHaveBeenCalled();
	});

	it("survives a setTitle that throws (window torn down natively)", () => {
		spawn();
		const [win] = createdWindows;
		win.setTitle.mockImplementation(() => {
			throw new Error("window is gone");
		});

		expect(() => win.rpcRequests.setWindowTitleContext({ context: "Boom" })).not.toThrow();
	});

	it("invokes onClosed with the remaining window count", () => {
		const onClosed = vi.fn();
		createAppWindow({
			title: "dev-3.0",
			url: "views://mainview/index.html",
			handlers: {},
			onClosed,
		});
		createAppWindow({
			title: "dev-3.0",
			url: "views://mainview/index.html",
			handlers: {},
		});

		const [first] = createdWindows;
		first.handlers.close?.();

		expect(onClosed).toHaveBeenCalledTimes(1);
		expect(onClosed.mock.calls[0][1]).toBe(1);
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

	beforeEach(resetRendererWatchdog);

	it("forgets a hidden window's client when it closes without a goodbye, and keeps another open window's client", () => {
		const closing = spawnBeating("hidden-window");
		const staying = spawnBeating("other-window");
		expect(hasRendererClient()).toBe(true);

		closing.handlers.close();
		expect(hasRendererClient()).toBe(true);
		staying.handlers.close();
		expect(hasRendererClient()).toBe(false);
	});

	it("keeps a client that another open window also reports when one of them closes", () => {
		const first = spawnBeating("same-client");
		spawnBeating("same-client");

		first.handlers.close();
		expect(hasRendererClient()).toBe(true);
	});
});

describe("restoring a saved fullscreen window", () => {
	const fullscreenSlot = {
		frame: { x: 100, y: 100, width: 1200, height: 800 },
		fullscreen: true,
		displayId: 1,
		displayBounds: { x: 0, y: 0, width: 1920, height: 1080 },
	};
	const beat = { clientId: "c1", sinceLastBeatMs: 0, visible: true, hiddenSinceLastBeat: false, terminals: 0, frameErrorPanes: 0 };

	function spawnRestored(fullscreen = true) {
		createAppWindow({
			title: "dev-3.0",
			url: "views://mainview/index.html",
			handlers: {},
			restore: { ...fullscreenSlot, fullscreen },
		});
		const win = createdWindows[createdWindows.length - 1];
		// The fake stays windowed until asked, like a real NSWindow.
		win.setFullScreen.mockImplementation((on: boolean) => win.isFullScreen.mockReturnValue(on));
		return win;
	}

	function fireDomReady(win: FakeWindow) {
		for (const fn of win.webview.listeners["dom-ready"] ?? []) fn();
	}

	// The regression: on macOS Electrobun's dom-ready (the page's load event) never
	// arrived on about a third of launches, so the window came back windowed.
	it("re-enters fullscreen on the first heartbeat when dom-ready never arrives", () => {
		const win = spawnRestored();

		win.rpcRequests.rendererHeartbeat(beat);
		vi.advanceTimersByTime(100);

		expect(win.setFullScreen).toHaveBeenCalledTimes(1);
		expect(win.setFullScreen).toHaveBeenCalledWith(true);
	});

	it("re-enters fullscreen on dom-ready, and a later heartbeat does not start a second restore", () => {
		const win = spawnRestored();

		fireDomReady(win);
		win.rpcRequests.rendererHeartbeat(beat);
		fireDomReady(win); // a reload re-fires dom-ready
		vi.advanceTimersByTime(10_000);

		expect(win.setFullScreen).toHaveBeenCalledTimes(1);
	});

	it("asks again when the first toggle is dropped", () => {
		const win = spawnRestored();
		win.setFullScreen.mockImplementationOnce(() => {});

		win.rpcRequests.rendererHeartbeat(beat);
		vi.advanceTimersByTime(100 + 1500);

		expect(win.setFullScreen).toHaveBeenCalledTimes(2);
		expect((win.isFullScreen as unknown as () => boolean)()).toBe(true);
	});

	it("stops trying once the window is closed", () => {
		const win = spawnRestored();
		win.setFullScreen.mockImplementation(() => {});

		win.rpcRequests.rendererHeartbeat(beat);
		vi.advanceTimersByTime(100);
		win.handlers.close?.();
		vi.advanceTimersByTime(60_000);

		expect(win.setFullScreen).toHaveBeenCalledTimes(1);
	});

	it("does not touch fullscreen for a windowed restore", () => {
		const win = spawnRestored(false);

		win.rpcRequests.rendererHeartbeat(beat);
		fireDomReady(win);
		vi.advanceTimersByTime(60_000);

		expect(win.setFullScreen).not.toHaveBeenCalled();
	});
});

// The nudge exists to fix the FIRST PAINT, and the first heartbeat is sent before
// React paints — so these wait for dom-ready, and use the heartbeat only as a late fallback.
describe("first-paint steps of a windowed launch", () => {
	const beat = { clientId: "c1", sinceLastBeatMs: 0, visible: true, hiddenSinceLastBeat: false, terminals: 0, frameErrorPanes: 0 };

	function spawn() {
		createAppWindow({ title: "dev-3.0", url: "views://mainview/index.html", handlers: {} });
		return createdWindows[createdWindows.length - 1];
	}

	function fireDomReady(win: FakeWindow) {
		for (const fn of win.webview.listeners["dom-ready"] ?? []) fn();
	}

	it("nudges after dom-ready, not on the earlier first heartbeat", () => {
		const win = spawn();

		win.rpcRequests.rendererHeartbeat(beat);
		vi.advanceTimersByTime(1000);
		expect(win.setSize).not.toHaveBeenCalled();

		fireDomReady(win);
		vi.advanceTimersByTime(1000);
		expect(win.setSize).toHaveBeenCalledTimes(2);
	});

	it("still nudges when dom-ready never arrives, once the heartbeat fallback runs out", () => {
		const win = spawn();

		win.rpcRequests.rendererHeartbeat(beat);
		vi.advanceTimersByTime(7999);
		expect(win.setSize).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1 + 1000);
		expect(win.setSize).toHaveBeenCalledTimes(2);
	});

	it("re-applies a second window's frame on the heartbeat fallback when its dom-ready is lost", () => {
		spawn();
		const second = spawn();
		const asked = { ...second.frame! };
		second.setFrame.mockClear();

		second.rpcRequests.rendererHeartbeat(beat);
		vi.advanceTimersByTime(7999);
		expect(second.setFrame).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(second.setFrame).toHaveBeenCalledWith(asked.x, asked.y, asked.width, asked.height);
	});

	it("never nudges a window whose renderer never came up", () => {
		const win = spawn();
		vi.advanceTimersByTime(60_000);
		expect(win.setSize).not.toHaveBeenCalled();
		expect(win.setFrame).not.toHaveBeenCalled();
	});
});

describe("handleDisplayConfigurationChange", () => {
	const shrunkDisplay = [{ id: 1, bounds: { x: 0, y: 0, width: 1280, height: 720 } }];

	function spawnWithFrame(frame: { x: number; y: number; width: number; height: number }) {
		createAppWindow({ title: "dev-3.0", url: "views://mainview/index.html", handlers: {} });
		const win = createdWindows[createdWindows.length - 1]!;
		win.frame = frame;
		return win;
	}

	it("pulls a window back when the new layout left it off every screen", () => {
		const win = spawnWithFrame({ x: 0, y: 0, width: 1900, height: 1000 });

		handleDisplayConfigurationChange("displays", shrunkDisplay);

		expect(win.setFrame).toHaveBeenCalledWith(0, 0, 1280, 720);
	});

	it("leaves a window that still fits alone", () => {
		const win = spawnWithFrame({ x: 10, y: 10, width: 800, height: 600 });

		handleDisplayConfigurationChange("displays", shrunkDisplay);

		expect(win.setFrame).not.toHaveBeenCalled();
	});

	it("never touches the frame of a fullscreen window — macOS owns it", () => {
		const win = spawnWithFrame({ x: 0, y: 0, width: 1900, height: 1000 });
		win.isFullScreen.mockReturnValue(true);

		handleDisplayConfigurationChange("displays", shrunkDisplay);

		expect(win.setFrame).not.toHaveBeenCalled();
	});

	it("keeps going after one window throws", () => {
		const broken = spawnWithFrame({ x: 0, y: 0, width: 1900, height: 1000 });
		broken.getFrame.mockImplementation(() => {
			throw new Error("window is gone");
		});
		const healthy = spawnWithFrame({ x: 0, y: 0, width: 1900, height: 1000 });

		expect(() => handleDisplayConfigurationChange("displays", shrunkDisplay)).not.toThrow();
		expect(healthy.setFrame).toHaveBeenCalledWith(0, 0, 1280, 720);
	});

	describe("on macOS, with a screen taller than the primary (#1872)", () => {
		// Electrobun's getFrame/setFrame flip y against the window's own screen,
		// the Screen API against the primary: on this portrait screen they differ by 1120.
		const primary = { id: 1, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, isPrimary: true };
		const portrait = { id: 2, bounds: { x: 2560, y: -560, width: 1440, height: 2560 } };
		const realPlatform = process.platform;
		beforeEach(() => Object.defineProperty(process, "platform", { value: "darwin" }));
		afterEach(() => Object.defineProperty(process, "platform", { value: realPlatform }));

		it("leaves a window on the lower half of the portrait screen where the user put it", () => {
			const win = spawnWithFrame({ x: 2560, y: 720 + 1120, width: 1440, height: 1280 });

			handleDisplayConfigurationChange("wake", [primary, portrait]);

			expect(win.setFrame).not.toHaveBeenCalled();
		});

		it("still pulls back a window hanging off the bottom of the portrait screen, in native coordinates", () => {
			const win = spawnWithFrame({ x: 2560, y: 1600 + 1120, width: 1440, height: 1280 });

			handleDisplayConfigurationChange("displays", [primary, portrait]);

			expect(win.setFrame).toHaveBeenCalledWith(2560, 720 + 1120, 1440, 1280);
		});
	});

	it("handles a wake the same way, so a layout that flipped and flipped back is still checked", () => {
		const win = spawnWithFrame({ x: 0, y: 0, width: 1900, height: 1000 });

		handleDisplayConfigurationChange("wake", shrunkDisplay);

		expect(win.setFrame).toHaveBeenCalledWith(0, 0, 1280, 720);
	});
});
