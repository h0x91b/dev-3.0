import userEvent from "@testing-library/user-event";
import { startAutoClock } from "../../../test-auto-clock";
import type { ComponentProps } from "react";
import { render, act, fireEvent, waitFor, cleanup } from "@testing-library/react";
import TerminalView, { type TerminalHandle, TERMINAL_SYNC_GATE_TIMEOUT_MS, _setRefitDebounceForTests, buildResizeDance, buildCursorMoveSequence, clearStaleSelectionOnWrite, normalizePastedText } from "../TerminalView";
import { I18nProvider } from "../i18n";
import { api } from "../rpc";
import { Terminal } from "ghostty-web";
import { toast } from "../toast";
import type { NativeStreamRole } from "../../shared/native-terminal-stream";
import {
	resetTerminalBidiForTests,
	syncTerminalBidiFromGlobalSettings,
} from "../terminal-bidi/flag";
import { isBidiRenderInstalled, uninstallBidiRender } from "../terminal-bidi/proxy";
import { applyTerminalFontFamily, applyTerminalFontSize, DEFAULT_TERMINAL_FONT_SIZE } from "../terminal-font";
import { setShortcutOverrides } from "../keymap-store";
import { ZOOM_CHANGED_EVENT } from "../zoom";

// ── Hoisted mocks (must be before vi.mock factories) ─────────────────────────

const {
	mockFocus,
	mockInput,
	mockPaste,
	mockTermInstance,
	mockBufferActive,
	mockOnDataDispose,
	mockOnResizeDispose,
	mockOnSelectionChangeDispose,
	mockVendorRender,
	fitAddonHolder,
} = vi.hoisted(() => {
	const mockFocus = vi.fn();
	const mockInput = vi.fn();
	const mockPaste = vi.fn();
	const mockOnDataDispose = vi.fn();
	const mockOnResizeDispose = vi.fn();
	const mockOnSelectionChangeDispose = vi.fn();
	// The renderer's own paint. Held separately because TerminalView wraps
	// `renderer.render` (cursor-visibility gate, bidi view) at mount.
	const mockVendorRender = vi.fn();
	// Holds the last-constructed FitAddon so tests can drive proposeDimensions.
	const fitAddonHolder: { current: null | { proposeDimensions: ReturnType<typeof vi.fn> } } = { current: null };
	// Plain object — avoids document.createElement at hoist time
	const mockCanvas = {
		addEventListener: vi.fn(),
		removeEventListener: vi.fn(),
		getBoundingClientRect: () => ({ left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }),
	};
	// Mutable cursor for the alt-click tests (ghostty buffer API surface).
	const mockBufferActive = { cursorX: 0, cursorY: 0 };
	const mockTermInstance = {
		loadAddon: vi.fn(),
		open: vi.fn(),
		focus: mockFocus,
		input: mockInput,
		paste: mockPaste,
		buffer: { active: mockBufferActive },
		onData: vi.fn(() => ({ dispose: mockOnDataDispose })),
		onResize: vi.fn(() => ({ dispose: mockOnResizeDispose })),
		onSelectionChange: vi.fn(() => ({ dispose: mockOnSelectionChangeDispose })),
		onRender: vi.fn(() => ({ dispose: vi.fn() })),
		onScroll: vi.fn(() => ({ dispose: vi.fn() })),
		registerLinkProvider: vi.fn(),
		attachCustomKeyEventHandler: vi.fn(),
		attachCustomWheelEventHandler: vi.fn(),
		hasMouseTracking: vi.fn(() => false),
		hasBracketedPaste: vi.fn(() => false),
		scrollToBottom: vi.fn(),
		scrollToLine: vi.fn(),
		getViewportY: vi.fn(() => 0),
		getScrollbackLength: vi.fn(() => 0),
		hasSelection: vi.fn(() => false),
		isAlternateScreen: vi.fn(() => false),
		getSelection: vi.fn(() => ""),
		renderer: {
			getCanvas: () => mockCanvas,
			charWidth: 8,
			charHeight: 16,
			remeasureFont: vi.fn(),
			render: mockVendorRender,
			ctx: { fillText: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() },
			renderCellText: vi.fn(),
			devicePixelRatio: 1,
			fontSize: 16,
			metrics: { width: 8, height: 16, baseline: 13 },
		},
		wasmTerm: {},
		viewportY: 0,
		write: vi.fn(),
		writeln: vi.fn(),
		reset: vi.fn(),
		resize: vi.fn(),
		dispose: vi.fn(),
		cols: 80,
		rows: 24,
		options: {} as Record<string, unknown>,
	};
	return {
		mockFocus,
		mockInput,
		mockPaste,
		mockCanvas,
		mockTermInstance,
		mockBufferActive,
		mockOnDataDispose,
		mockOnResizeDispose,
		mockOnSelectionChangeDispose,
		mockVendorRender,
		fitAddonHolder,
	};
});

// ── Module mocks ──────────────────────────────────────────────────────────────

vi.mock("ghostty-web", () => ({
	// Must use `function` (not arrow) so vitest allows calling with `new`
	// eslint-disable-next-line prefer-arrow-callback
	Terminal: vi.fn(function MockTerminal() { return mockTermInstance; }),
	// eslint-disable-next-line prefer-arrow-callback
	FitAddon: vi.fn(function MockFitAddon() {
		const inst = {
			fit: vi.fn(),
			observeResize: vi.fn(),
			proposeDimensions: vi.fn(() => ({ cols: 80, rows: 24 })),
			dispose: vi.fn(),
		};
		fitAddonHolder.current = inst;
		return inst;
	}),
}));

vi.mock("../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			uploadFileBase64: vi.fn(),
			pasteClipboardImage: vi.fn(),
			taskPaneAction: vi.fn(),
			tmuxNewWindow: vi.fn(),
			tmuxAltClickMoveCursor: vi.fn().mockResolvedValue({ moved: true }),
			exitCopyModeAllPanes: vi.fn().mockResolvedValue({ panesExited: 1, panesKept: 0 }),
			tmuxPanesInMode: vi.fn().mockResolvedValue({ inMode: true }),
			logRendererDiagnostic: vi.fn().mockResolvedValue(undefined),
			copyTerminalSelection: vi.fn().mockResolvedValue({ ok: true, tool: "pbcopy" }),
			quoteTerminalSelection: vi.fn().mockResolvedValue({ delivered: true, paneId: "%1" }),
			resolveTerminalPaths: vi.fn().mockResolvedValue({ resolved: {} }),
		},
	},
}));

vi.mock("../toast", () => ({
	toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

vi.mock("../zoom", () => ({
	getEffectiveZoom: () => 1,
	ZOOM_CHANGED_EVENT: "dev3-zoom-changed",
}));

vi.mock("../shift-key-sequences", () => ({
	getShiftKeySequence: () => null,
}));

// ── Infrastructure stubs ──────────────────────────────────────────────────────

// Synchronous requestAnimationFrame so the rAF callback in setup() runs inline
vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
	cb(0);
	return 1;
});

// Minimal WebSocket stub (just needs to not throw during connectPty)
let lastWebSocket: MockWebSocket | null = null;
let webSockets: MockWebSocket[] = [];
let clipboardWriteTextMock: ReturnType<typeof vi.fn>;

class MockWebSocket {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	readyState = MockWebSocket.OPEN;
	send = vi.fn();
	close = vi.fn();
	onopen: ((e: Event) => void) | null = null;
	onmessage: ((e: MessageEvent) => void) | null = null;
	onclose: ((e: CloseEvent) => void) | null = null;
	onerror: ((e: Event) => void) | null = null;

	readonly url: string;

	constructor(url = "") {
		this.url = url;
		lastWebSocket = this;
		webSockets.push(this);
	}
}
vi.stubGlobal("WebSocket", class extends MockWebSocket {});

// ResizeObserver — capture the callback so tests can fire it manually
type ROCallback = (entries: ResizeObserverEntry[], observer: ResizeObserver) => void;
let fireResize: (() => void) | null = null;
vi.stubGlobal(
	"ResizeObserver",
	class {
		constructor(cb: ROCallback) {
			fireResize = () => cb([], this as unknown as ResizeObserver);
		}
		observe = vi.fn();
		disconnect = vi.fn();
		unobserve = vi.fn();
	},
);

// Give every HTMLElement non-zero layout dimensions so the ResizeObserver
// branch (`el.clientWidth > 0 && el.clientHeight > 0`) runs.
beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get: () => 800,
	});
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get: () => 600,
	});
});

afterAll(() => _setRefitDebounceForTests());

beforeEach(() => {
	vi.clearAllMocks();
	// Tests that pace the refit set it back; the rest need not wait 100 ms for the first socket.
	_setRefitDebounceForTests(0);
	// The mock terminal instance is shared, and bidi now installs on every mount,
	// so each test starts from a renderer nobody has wrapped yet.
	uninstallBidiRender(mockTermInstance.renderer);
	resetTerminalBidiForTests();
	fireResize = null;
	lastWebSocket = null;
	webSockets = [];
	Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });

	// document.fonts.load must resolve immediately so setup() runs in tests
	Object.defineProperty(document, "fonts", {
		configurable: true,
		value: { load: vi.fn().mockReturnValue(Promise.resolve([])) },
	});
	clipboardWriteTextMock = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", {
		configurable: true,
		value: {
			writeText: clipboardWriteTextMock,
		},
	});
});

// Records the props TerminalView gives the ⌘F bar; the bar itself is tested separately.
const searchBarProps = vi.hoisted(() => ({ last: null as null | { term?: unknown } }));
vi.mock("../components/TerminalSearchBar", async () => {
	const { forwardRef, useImperativeHandle } = await import("react");
	return {
		default: forwardRef<unknown, { term?: unknown }>(function SearchBarStub(props, ref) {
			searchBarProps.last = props;
			useImperativeHandle(ref, () => ({ focusInput: () => {} }), []);
			return <div data-testid="search-bar-stub" />;
		}),
	};
});

// ── Helper ────────────────────────────────────────────────────────────────────

async function waitForInitialSocket() {
	if (vi.isFakeTimers()) {
		await act(async () => { await vi.advanceTimersByTimeAsync(150); });
		expect(lastWebSocket).not.toBeNull();
		return;
	}
	// The first socket opens a macrotask after the refit; polling waitFor would add ~50 ms.
	const deadline = performance.now() + 2_000;
	while (lastWebSocket === null && performance.now() < deadline) {
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
	}
	expect(lastWebSocket).not.toBeNull();
}

async function renderAndSetup(props: Partial<ComponentProps<typeof TerminalView>> = {}) {
	let result!: ReturnType<typeof render>;
	await act(async () => {
		result = render(<I18nProvider><TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" {...props} /></I18nProvider>);
		// Flush the microtask queue so the fonts.load() .then() runs → setup()
		await Promise.resolve();
		await Promise.resolve();
	});
	// Trigger the ResizeObserver callback → rAF runs synchronously → term.focus()
	await act(async () => {
		fireResize?.();
	});
	await waitForInitialSocket();
	return result;
}

describe("TerminalView – PTY reconnect", () => {
	it("ignores initial pageshow but reconnects after a bfcache restore", async () => {
		await renderAndSetup();
		const initialPageShow = new Event("pageshow");
		Object.defineProperty(initialPageShow, "persisted", { value: false });
		window.dispatchEvent(initialPageShow);
		expect(webSockets).toHaveLength(1);

		const restoredPageShow = new Event("pageshow");
		Object.defineProperty(restoredPageShow, "persisted", { value: true });
		window.dispatchEvent(restoredPageShow);
		expect(webSockets).toHaveLength(2);
	});

	it("replaces an apparently-open PTY socket after a mobile background cycle", async () => {
		await renderAndSetup();
		expect(webSockets).toHaveLength(1);

		Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
		document.dispatchEvent(new Event("visibilitychange"));
		Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
		document.dispatchEvent(new Event("visibilitychange"));

		expect(webSockets).toHaveLength(2);
		expect(webSockets[0].close).toHaveBeenCalledTimes(1);
	});

	it("reconnects the PTY when a dropped mobile connection returns to the foreground", async () => {
		await renderAndSetup();
		expect(webSockets).toHaveLength(1);

		await act(async () => {
			webSockets[0].readyState = WebSocket.CLOSED;
			webSockets[0].onclose?.({ code: 1006, reason: "network gone", wasClean: false } as CloseEvent);
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(webSockets).toHaveLength(2);
	});

	// The server accepts the upgrade before rejecting the session, so `onopen`
	// resets the backoff — retrying a final verdict reconnected once a second
	// forever and buried the app log in "WS connection to unknown session".
	it("stops reconnecting when the app says the session does not exist", async () => {
		await renderAndSetup();
		expect(webSockets).toHaveLength(1);

		vi.useFakeTimers();
		try {
			await act(async () => {
				webSockets[0].readyState = WebSocket.CLOSED;
				webSockets[0].onclose?.({ code: 4001, reason: "Unknown session", wasClean: false } as CloseEvent);
			});
			await act(async () => { vi.advanceTimersByTime(60_000); });
		} finally {
			vi.useRealTimers();
		}

		expect(webSockets).toHaveLength(1);
	});

	function refuseUnknownSession(socket: MockWebSocket) {
		socket.readyState = WebSocket.CLOSED;
		socket.onclose?.({ code: 4001, reason: "Unknown session", wasClean: false } as CloseEvent);
	}

	// A restarted app has an empty session map, so the first socket after the
	// restart is refused although tmux still runs the session.
	it("re-registers a session the app forgot mid-stream and reconnects", async () => {
		const onSessionUnknown = vi.fn(async () => true);
		await renderAndSetup({ onSessionUnknown });
		await act(async () => { webSockets[0].onmessage?.({ data: "prompt$ " } as MessageEvent); });

		await act(async () => { refuseUnknownSession(webSockets[0]); });

		expect(onSessionUnknown).toHaveBeenCalledTimes(1);
		expect(webSockets).toHaveLength(2);
	});

	it("re-registers only once until the session streams again", async () => {
		const onSessionUnknown = vi.fn(async () => true);
		await renderAndSetup({ onSessionUnknown });
		await act(async () => { webSockets[0].onmessage?.({ data: "prompt$ " } as MessageEvent); });
		await act(async () => { refuseUnknownSession(webSockets[0]); });

		await act(async () => { refuseUnknownSession(webSockets[1]); });

		expect(onSessionUnknown).toHaveBeenCalledTimes(1);
		expect(webSockets).toHaveLength(2);
	});

	it("treats a session refused before any output as final", async () => {
		const onSessionUnknown = vi.fn(async () => true);
		await renderAndSetup({ onSessionUnknown });

		await act(async () => { refuseUnknownSession(webSockets[0]); });

		expect(onSessionUnknown).not.toHaveBeenCalled();
		expect(webSockets).toHaveLength(1);
	});

	it("stops when the app cannot re-register the session", async () => {
		const onSessionUnknown = vi.fn(async () => false);
		await renderAndSetup({ onSessionUnknown });
		await act(async () => { webSockets[0].onmessage?.({ data: "prompt$ " } as MessageEvent); });

		await act(async () => { refuseUnknownSession(webSockets[0]); });

		expect(onSessionUnknown).toHaveBeenCalledTimes(1);
		expect(webSockets).toHaveLength(1);
	});
});

describe("TerminalView – resilient re-fit on late layout growth", () => {
	it("resizes the terminal when the container grows after the initial fit", async () => {
		await renderAndSetup();
		const fit = fitAddonHolder.current!;
		// The container settles taller AFTER the first fit — this is the browser
		// first-load race that used to leave the terminal stuck at a small size
		// (ghostty's observeResize drops the growth callback in fit()'s 50ms window).
		// TerminalView swaps in its own proposeDimensions override at setup, so we
		// reassign it here to drive the resilient re-fit deterministically.
		fit.proposeDimensions = vi.fn(() => ({ cols: 80, rows: 50 }));
		mockTermInstance.resize.mockClear();

		vi.useFakeTimers();
		try {
			await act(async () => { fireResize?.(); });
			await act(async () => { vi.advanceTimersByTime(150); });
		} finally {
			vi.useRealTimers();
		}

		// Applied via term.resize (no 50ms drop window) rather than fitAddon.fit,
		// so a late growth is never swallowed.
		expect(mockTermInstance.resize).toHaveBeenCalledWith(80, 50);
	});

	it("re-fits only once per debounce window across a burst of resize events", async () => {
		await renderAndSetup();
		const fit = fitAddonHolder.current!;
		fit.proposeDimensions = vi.fn(() => ({ cols: 80, rows: 42 }));
		mockTermInstance.resize.mockClear();

		vi.useFakeTimers();
		try {
			await act(async () => {
				fireResize?.();
				fireResize?.();
				fireResize?.();
			});
			await act(async () => { vi.advanceTimersByTime(150); });
		} finally {
			vi.useRealTimers();
		}

		expect(mockTermInstance.resize).toHaveBeenCalledTimes(1);
		expect(mockTermInstance.resize).toHaveBeenCalledWith(80, 42);
	});
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("TerminalView – contenteditable caret", () => {
	it("hides the native caret WebKit paints beside the canvas of a focused terminal", async () => {
		await renderAndSetup();
		const container = document.querySelector<HTMLElement>("[data-terminal='true']")!;
		expect(container.style.caretColor).toBe("transparent");
	});
});

describe("TerminalView – focus-on-type", () => {
	it("focuses the terminal and feeds the key when body is active and a printable key is pressed", async () => {
		await renderAndSetup();

		// Clear the focus() call that happened during setup
		mockFocus.mockClear();
		mockInput.mockClear();

		// Default state: nothing focused → document.activeElement === document.body
		expect(document.activeElement).toBe(document.body);

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		});

		expect(mockFocus).toHaveBeenCalledTimes(1);
		expect(mockInput).toHaveBeenCalledWith("a", true);
	});

	it("never forwards a key to a terminal behind a conversation tab", async () => {
		const user = userEvent.setup();
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();
		document.querySelector<HTMLElement>("[data-terminal='true']")!.parentElement!.setAttribute("inert", "");
		await user.keyboard("x");
		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("does nothing when an <input> has focus", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		const input = document.createElement("input");
		document.body.appendChild(input);
		input.focus();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		});

		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();

		input.remove();
	});

	it("does nothing when a <textarea> has focus", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		const textarea = document.createElement("textarea");
		document.body.appendChild(textarea);
		textarea.focus();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		});

		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();

		textarea.remove();
	});

	it("does nothing for non-printable keys (Escape)", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});

		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("does nothing for non-printable keys (ArrowDown)", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
		});

		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("does nothing for Ctrl+key combos", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", ctrlKey: true, bubbles: true }));
		});

		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("does nothing for Meta+key combos", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }));
		});

		expect(mockFocus).not.toHaveBeenCalled();
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("handles space as a printable key", async () => {
		await renderAndSetup();
		mockFocus.mockClear();
		mockInput.mockClear();

		await act(async () => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
		});

		expect(mockFocus).toHaveBeenCalledTimes(1);
		expect(mockInput).toHaveBeenCalledWith(" ", true);
	});

	it("feeds an Option layout character while nothing is focused", async () => {
		fakeMacPlatform();
		try {
			await renderAndSetup();
			mockFocus.mockClear();
			mockInput.mockClear();

			await act(async () => {
				// macOS typographic layout: Option+Hyphen produces an em dash (U+2014).
				document.dispatchEvent(new KeyboardEvent("keydown", { key: "—", code: "Minus", altKey: true, bubbles: true }));
			});

			expect(mockFocus).toHaveBeenCalledTimes(1);
			expect(mockInput).toHaveBeenCalledWith("—", true);
		} finally {
			Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
		}
	});
});

// ── Terminal keymap shortcuts ─────────────────────────────────────────────────

const mockedTaskPaneAction = vi.mocked(api.request.taskPaneAction);
const mockedUploadFileBase64 = vi.mocked(api.request.uploadFileBase64);
const mockedCopyTerminalSelection = vi.mocked(api.request.copyTerminalSelection);
const mockedExitCopyModeAllPanes = vi.mocked(api.request.exitCopyModeAllPanes);

/** Focus a child element inside the terminal container so the keymap guard passes. */
function focusInsideTerminal(): HTMLElement {
	const container = document.querySelector("[data-terminal='true']")!;
	const target = document.createElement("div");
	target.tabIndex = 0;
	container.appendChild(target);
	target.focus();
	return target;
}

function makeFileList(files: File[]): FileList {
	return {
		length: files.length,
		item: (index: number) => files[index] ?? null,
		...Object.fromEntries(files.map((file, index) => [index, file])),
	} as unknown as FileList;
}

function dispatchDrop(target: Element, files: File[]) {
	const event = new MouseEvent("drop", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "dataTransfer", {
		value: {
			files: makeFileList(files),
		},
	});
	act(() => {
		target.dispatchEvent(event);
	});
}

const realNavigator = globalThis.navigator;

/** The pane combos are the macOS keymap (`Mod` = ⌘) — happy-dom is not a Mac. */
function fakeMacPlatform() {
	Object.defineProperty(globalThis, "navigator", {
		value: { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
		writable: true,
		configurable: true,
	});
}

describe("TerminalView – keymap shortcuts", () => {
	beforeEach(() => {
		localStorage.clear();
		fakeMacPlatform();
		mockedTaskPaneAction.mockClear();
		mockedTaskPaneAction.mockResolvedValue(undefined as any);
		mockedUploadFileBase64.mockReset();
		lastWebSocket = null;
	});

	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
	});

	it("Cmd+W closes the pane in the desktop shell", async () => {
		// `desktopOnly`: in a browser tab this combo closes the TAB and the page
		// cannot cancel it, so the binding only exists in the desktop shell.
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		try {
			await renderAndSetup();
			const target = focusInsideTerminal();

			await act(async () => {
				window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", metaKey: true, bubbles: true }));
			});

			expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "close" } });
			target.remove();
		} finally {
			Reflect.deleteProperty(window, "__electrobunWebviewId");
		}
	});

	it("Cmd+W is left to the browser in remote mode — it would close the session's tab", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", metaKey: true, bubbles: true }));
		});

		expect(mockedTaskPaneAction).not.toHaveBeenCalled();
		target.remove();
	});

	it("Cmd+D (no shift) calls splitV", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyD", metaKey: true, shiftKey: false, bubbles: true }));
		});

		expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "splitV" } });
		target.remove();
	});

	it("Shift+Cmd+D calls splitH", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyD", metaKey: true, shiftKey: true, bubbles: true }));
		});

		expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "splitH" } });
		target.remove();
	});

	it("Shift+Cmd+Enter toggles pane zoom", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", metaKey: true, shiftKey: true, bubbles: true }));
		});

		expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "zoom", mode: "toggle" } });
		target.remove();
	});

	it("Shift+Cmd+. and Shift+Cmd+, swap the pane forward and back", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "Period", metaKey: true, shiftKey: true, bubbles: true }));
		});
		expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "swapStep", step: "next" } });

		mockedTaskPaneAction.mockClear();
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "Comma", metaKey: true, shiftKey: true, bubbles: true }));
		});
		expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "swapStep", step: "prev" } });
		target.remove();
	});

	it("Cmd+Opt+arrows move tmux pane focus in that direction", async () => {
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		try {
			await renderAndSetup();
			const target = focusInsideTerminal();
			const directions = [["ArrowLeft", "left"], ["ArrowRight", "right"], ["ArrowUp", "up"], ["ArrowDown", "down"]] as const;
			for (const [code, direction] of directions) {
				mockedTaskPaneAction.mockClear();
				await act(async () => {
					window.dispatchEvent(new KeyboardEvent("keydown", { code, metaKey: true, altKey: true, bubbles: true }));
				});
				expect(mockedTaskPaneAction).toHaveBeenCalledWith({ taskId: "t1", action: { kind: "focusDirection", direction } });
			}
			target.remove();
		} finally {
			Reflect.deleteProperty(window, "__electrobunWebviewId");
		}
	});

	it("a native host moves pane focus itself instead of asking the server", async () => {
		const onFocusDirection = vi.fn();
		await act(async () => {
			render(<I18nProvider><TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" onFocusDirection={onFocusDirection} /></I18nProvider>);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "ArrowUp", metaKey: true, altKey: true, bubbles: true }));
		});

		expect(onFocusDirection).toHaveBeenCalledWith("up");
		expect(mockedTaskPaneAction).not.toHaveBeenCalled();
		target.remove();
	});

	it("in the browser a native host moves left/right on Opt+Shift+arrows, not on the browser's Cmd+Opt+arrows", async () => {
		const onFocusDirection = vi.fn();
		await act(async () => {
			render(<I18nProvider><TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" onFocusDirection={onFocusDirection} /></I18nProvider>);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		const target = focusInsideTerminal();

		const browserOwned = new KeyboardEvent("keydown", { code: "ArrowLeft", metaKey: true, altKey: true, bubbles: true, cancelable: true });
		await act(async () => { window.dispatchEvent(browserOwned); });
		expect(onFocusDirection).not.toHaveBeenCalled();
		expect(browserOwned.defaultPrevented).toBe(false);

		for (const [code, direction] of [["ArrowLeft", "left"], ["ArrowRight", "right"]] as const) {
			const event = new KeyboardEvent("keydown", { code, altKey: true, shiftKey: true, bubbles: true, cancelable: true });
			await act(async () => { window.dispatchEvent(event); });
			expect(onFocusDirection).toHaveBeenLastCalledWith(direction);
			expect(event.defaultPrevented).toBe(true);
		}
		target.remove();
	});

	it("Cmd+B types the tmux prefix into a tmux session", async () => {
		await renderAndSetup();
		act(() => { lastWebSocket?.onmessage?.({ data: "$ " } as MessageEvent); });
		const target = focusInsideTerminal();
		lastWebSocket!.send.mockClear();

		const event = new KeyboardEvent("keydown", { code: "KeyB", metaKey: true, bubbles: true, cancelable: true });
		await act(async () => { window.dispatchEvent(event); });

		expect(lastWebSocket!.send).toHaveBeenCalledWith("\x02");
		expect(event.defaultPrevented).toBe(true);
		target.remove();
	});

	it("the tmux prefix is left alone before any tmux output — a native session has no prefix", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();
		lastWebSocket!.send.mockClear();

		const event = new KeyboardEvent("keydown", { code: "KeyB", metaKey: true, bubbles: true, cancelable: true });
		await act(async () => { window.dispatchEvent(event); });

		expect(lastWebSocket!.send).not.toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(false);
		target.remove();
	});

	it("a rebound tmux prefix fires on the new combo only", async () => {
		setShortcutOverrides({ "tmux-prefix": { primary: "Mod+KeyA" } });
		try {
			await renderAndSetup();
			act(() => { lastWebSocket?.onmessage?.({ data: "$ " } as MessageEvent); });
			const target = focusInsideTerminal();
			lastWebSocket!.send.mockClear();

			await act(async () => {
				window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyB", metaKey: true, bubbles: true }));
			});
			expect(lastWebSocket!.send).not.toHaveBeenCalled();

			await act(async () => {
				window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA", metaKey: true, bubbles: true }));
			});
			expect(lastWebSocket!.send).toHaveBeenCalledWith("\x02");
			target.remove();
		} finally {
			setShortcutOverrides({});
		}
	});

	it("plain Enter and plain Cmd+, are left alone — they are the shell's and Settings'", async () => {
		await renderAndSetup();
		const target = focusInsideTerminal();

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "Enter", bubbles: true }));
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "Comma", metaKey: true, bubbles: true }));
		});

		expect(mockedTaskPaneAction).not.toHaveBeenCalled();
		target.remove();
	});

	it("does NOT fire when terminal container does not have focus", async () => {
		await renderAndSetup();
		// Do NOT focus inside the container — activeElement remains document.body

		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyW", metaKey: true, bubbles: true }));
		});

		expect(mockedTaskPaneAction).not.toHaveBeenCalled();
	});
});

describe("TerminalView – drag-and-drop", () => {
	it("uploads dropped files and pastes the returned worktree path", async () => {
		mockedUploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/notes.txt" } as any);

		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;
		const file = new File(["notes"], "notes.txt", {
			type: "text/plain",
			lastModified: 1711600000000,
		});

		dispatchDrop(terminal, [file]);

		await waitFor(() => {
			expect(mockedUploadFileBase64).toHaveBeenCalledWith({
				projectId: "p1",
				base64: "bm90ZXM=",
				filename: "notes.txt",
				mimeType: "text/plain",
			});
		});
		await waitFor(() => {
			expect(lastWebSocket?.send).toHaveBeenCalledWith("/tmp/uploads/notes.txt ");
		});
	});

	it("spaces the pasted path off text the user already typed", async () => {
		mockedUploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/shot.png" } as any);
		// Cursor sits right after "look at" on the current input line.
		mockBufferActive.cursorX = 7;
		const cells = "look at";
		(mockBufferActive as Record<string, unknown>).getLine = () => ({
			getCell: (x: number) => (cells[x] ? { getChars: () => cells[x], getWidth: () => 1 } : undefined),
		});

		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;
		dispatchDrop(terminal, [new File(["shot"], "shot.png", { type: "image/png", lastModified: 1711600000000 })]);

		await waitFor(() => {
			expect(lastWebSocket?.send).toHaveBeenCalledWith(" /tmp/uploads/shot.png ");
		});

		mockBufferActive.cursorX = 0;
		delete (mockBufferActive as Record<string, unknown>).getLine;
	});
});

describe("TerminalView – OSC 52 clipboard", () => {
	it("writes OSC 52 payloads for the active terminal to navigator.clipboard", async () => {
		await renderAndSetup();

		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("rpc:osc52Clipboard", {
					detail: { taskId: "t1", text: "copied from osc52", len: 17 },
				}),
			);
		});

		expect(clipboardWriteTextMock).toHaveBeenCalledWith("copied from osc52");
	});

	it("ignores OSC 52 payloads for other terminals", async () => {
		await renderAndSetup();

		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("rpc:osc52Clipboard", {
					detail: { taskId: "someone-else", text: "nope", len: 4 },
				}),
			);
		});

		expect(clipboardWriteTextMock).not.toHaveBeenCalled();
	});
});

describe("TerminalView – selection clipboard bridge", () => {
	beforeEach(() => {
		mockedCopyTerminalSelection.mockClear();
		mockedCopyTerminalSelection.mockResolvedValue({ ok: true, tool: "pbcopy" });
	});

	it("copies native terminal selections through the backend on mouseup", async () => {
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("line 1\nline 2\nline 3");
		mockTermInstance.hasMouseTracking.mockReturnValue(false);

		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;

		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});

		expect(mockedCopyTerminalSelection).toHaveBeenCalledWith({
			text: "line 1\nline 2\nline 3",
			taskId: "t1",
			mouseTracking: false,
		});
	});

	it("shows the select-to-copy hint toast only on the first auto-copy", async () => {
		const { toast } = await import("../toast");
		const infoToast = vi.mocked(toast.info);
		localStorage.removeItem("dev3-terminal-copy-hint-seen");
		infoToast.mockClear();
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("hello");
		mockTermInstance.hasMouseTracking.mockReturnValue(false);

		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;

		// First selection → hint fires once.
		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});
		await act(async () => { await Promise.resolve(); });
		expect(infoToast).toHaveBeenCalledTimes(1);

		// Second selection → no repeat (localStorage flag set).
		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});
		await act(async () => { await Promise.resolve(); });
		expect(infoToast).toHaveBeenCalledTimes(1);
	});

	it("does not use the backend bridge when tmux mouse tracking owns the drag", async () => {
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("tmux-owned selection");
		mockTermInstance.hasMouseTracking.mockReturnValue(true);

		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;

		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});

		expect(mockedCopyTerminalSelection).not.toHaveBeenCalled();
	});
});

describe("TerminalView – Shift+select quotes into the agent prompt", () => {
	const mockedQuote = vi.mocked(api.request.quoteTerminalSelection);

	function canvasHandlers() {
		const calls = mockTermInstance.renderer.getCanvas().addEventListener.mock.calls;
		const find = (type: string) => calls.find((call: unknown[]) => call[0] === type)?.[1] as (event: MouseEvent) => void;
		return { mouseDown: find("mousedown"), mouseMove: find("mousemove") };
	}

	function mouse(x: number, y: number, shiftKey: boolean): MouseEvent {
		return { button: 0, clientX: x, clientY: y, shiftKey, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent;
	}

	async function tmuxDrag(shiftKey: boolean) {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const { mouseDown, mouseMove } = canvasHandlers();
		act(() => {
			mouseDown(mouse(20, 20, shiftKey));
			mouseMove(mouse(80, 40, shiftKey));
			document.dispatchEvent(new MouseEvent("mouseup", { clientX: 80, clientY: 40 }));
		});
	}

	async function tmuxCopies(text: string) {
		await act(async () => {
			window.dispatchEvent(new CustomEvent("rpc:osc52Clipboard", { detail: { taskId: "t1", text, len: text.length } }));
			await Promise.resolve();
			await Promise.resolve();
		});
	}

	afterEach(() => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		mockTermInstance.hasBracketedPaste.mockReturnValue(false);
		mockTermInstance.hasSelection.mockReturnValue(false);
		vi.restoreAllMocks();
	});

	it("quotes the copy of a Shift drag on tmux and still puts it on the clipboard", async () => {
		await tmuxDrag(true);
		await tmuxCopies("first line\nsecond line");
		expect(clipboardWriteTextMock).toHaveBeenCalledWith("first line\nsecond line");
		expect(mockedQuote).toHaveBeenCalledWith({ taskId: "t1", text: "first line\nsecond line" });
		expect(mockedQuote).toHaveBeenCalledTimes(1);
	});

	it("leaves a plain drag as a copy only", async () => {
		await tmuxDrag(false);
		await tmuxCopies("just copy me");
		expect(clipboardWriteTextMock).toHaveBeenCalledWith("just copy me");
		expect(mockedQuote).not.toHaveBeenCalled();
	});

	it("quotes only the copy that belongs to the gesture, once", async () => {
		await tmuxDrag(true);
		await tmuxCopies("the selection");
		await tmuxCopies("a later copy by the app");
		expect(mockedQuote).toHaveBeenCalledTimes(1);
	});

	it("does not claim a copy that arrives after the window closed", async () => {
		let now = 1_000;
		vi.spyOn(performance, "now").mockImplementation(() => now);
		await tmuxDrag(true);
		now += 5_000;
		await tmuxCopies("too late");
		expect(mockedQuote).not.toHaveBeenCalled();
	});

	it("tells the user when no agent prompt took the quote", async () => {
		const { toast } = await import("../toast");
		mockedQuote.mockResolvedValueOnce({ delivered: false, reason: "no-agent-pane" });
		await tmuxDrag(true);
		await tmuxCopies("orphan");
		expect(vi.mocked(toast.info)).toHaveBeenCalledWith(expect.stringContaining("clipboard"), { taskId: "t1" });
	});

	it("says no agent is running when the target pane's agent exited", async () => {
		const { toast } = await import("../toast");
		mockedQuote.mockResolvedValueOnce({ delivered: false, reason: "not-an-agent" });
		await tmuxDrag(true);
		await tmuxCopies("for an exited agent");
		expect(vi.mocked(toast.info)).toHaveBeenCalledWith(expect.stringContaining("No running agent here"), { taskId: "t1" });
	});

	it("says only part of the quote landed when a later batch was refused", async () => {
		const { toast } = await import("../toast");
		mockedQuote.mockResolvedValueOnce({ delivered: false, reason: "partial" });
		await tmuxDrag(true);
		await tmuxCopies("long selection");
		expect(vi.mocked(toast.info)).toHaveBeenCalledWith(expect.stringContaining("Only part"), { taskId: "t1" });
	});

	describe("a Shift gesture whose app copied nothing", () => {
		let now = 1_000;

		async function renderTmux() {
			vi.spyOn(performance, "now").mockImplementation(() => now);
			mockTermInstance.hasMouseTracking.mockReturnValue(true);
			await renderAndSetup();
			act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
			vi.useFakeTimers({ toFake: ["setTimeout"] });
		}

		function waitOutWindow() {
			now += 5_000;
			act(() => { vi.advanceTimersByTime(5_000); });
		}

		afterEach(() => vi.useRealTimers());

		it("tells the user when a Shift drag produced no copy to quote", async () => {
			const { toast } = await import("../toast");
			await renderTmux();
			const { mouseDown, mouseMove } = canvasHandlers();
			act(() => {
				mouseDown(mouse(20, 20, true));
				mouseMove(mouse(80, 40, true));
				document.dispatchEvent(new MouseEvent("mouseup", { clientX: 80, clientY: 40 }));
			});
			waitOutWindow();
			expect(vi.mocked(toast.info)).toHaveBeenCalledWith(expect.stringContaining("Nothing was copied"), { taskId: "t1" });
		});

		it("stays quiet for a Shift click without a drag", async () => {
			const { toast } = await import("../toast");
			await renderTmux();
			const { mouseDown } = canvasHandlers();
			act(() => {
				mouseDown(mouse(20, 20, true));
				document.dispatchEvent(new MouseEvent("mouseup", { clientX: 20, clientY: 20 }));
			});
			waitOutWindow();
			expect(vi.mocked(toast.info)).not.toHaveBeenCalledWith(expect.stringContaining("Nothing was copied"), expect.anything());
		});

		// The claim window is over, so nothing is quoted, but the clipboard did get the text.
		it("stays quiet when the copy is merely late", async () => {
			const { toast } = await import("../toast");
			await renderTmux();
			const { mouseDown, mouseMove } = canvasHandlers();
			act(() => {
				mouseDown(mouse(20, 20, true));
				mouseMove(mouse(80, 40, true));
				document.dispatchEvent(new MouseEvent("mouseup", { clientX: 80, clientY: 40 }));
			});
			now += 2_500;
			act(() => { vi.advanceTimersByTime(2_500); });
			await tmuxCopies("late copy");
			waitOutWindow();
			expect(mockedQuote).not.toHaveBeenCalled();
			expect(vi.mocked(toast.info)).not.toHaveBeenCalledWith(expect.stringContaining("Nothing was copied"), expect.anything());
		});

		it("stays quiet once the copy was claimed", async () => {
			const { toast } = await import("../toast");
			await renderTmux();
			const { mouseDown, mouseMove } = canvasHandlers();
			act(() => {
				mouseDown(mouse(20, 20, true));
				mouseMove(mouse(80, 40, true));
				document.dispatchEvent(new MouseEvent("mouseup", { clientX: 80, clientY: 40 }));
			});
			await tmuxCopies("claimed");
			waitOutWindow();
			expect(mockedQuote).toHaveBeenCalledTimes(1);
			expect(vi.mocked(toast.info)).not.toHaveBeenCalledWith(expect.stringContaining("Nothing was copied"), expect.anything());
		});
	});

	it("pastes the quote line by line into a native pane that brackets pastes", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		mockTermInstance.hasBracketedPaste.mockReturnValue(true);
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("  alpha\n\n  beta");
		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;
		mockPaste.mockClear();

		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, shiftKey: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			await Promise.resolve();
		});

		expect(mockedCopyTerminalSelection).toHaveBeenCalled();
		expect(mockPaste.mock.calls.map((call) => call[0])).toEqual(["> alpha\n", ">\n", "> beta\n"]);
		expect(mockedQuote).not.toHaveBeenCalled();
	});

	it("on native, a Shift drag bypasses an app's mouse reporting and quotes ghostty's selection", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		mockTermInstance.hasBracketedPaste.mockReturnValue(true);
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("codex said this");
		await renderAndSetup();
		const { mouseDown } = canvasHandlers();
		const terminal = document.querySelector("[data-terminal='true']")!;
		mockInput.mockClear();
		mockPaste.mockClear();

		const down = mouse(20, 20, true);
		await act(async () => {
			mouseDown(down);
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, shiftKey: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			await Promise.resolve();
		});

		// No SGR report and no preventDefault: ghostty's own selection handler gets the drag.
		expect(mockInput).not.toHaveBeenCalled();
		expect(down.preventDefault).not.toHaveBeenCalled();
		expect(mockedCopyTerminalSelection).toHaveBeenCalledWith(expect.objectContaining({ text: "codex said this" }));
		expect(mockPaste.mock.calls.map((call) => call[0])).toEqual(["> codex said this\n"]);
	});

	it("on tmux, a Shift drag still goes to tmux as a plain mouse report", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const { mouseDown } = canvasHandlers();
		mockInput.mockClear();
		act(() => { mouseDown(mouse(20, 20, true)); });
		expect(mockInput).toHaveBeenCalledWith(expect.stringMatching(/^\x1b\[<0;/), true);
	});

	it("refuses to type a quote into a native pane without bracketed paste", async () => {
		const { toast } = await import("../toast");
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		mockTermInstance.hasBracketedPaste.mockReturnValue(false);
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("> README.md would be truncated");
		await renderAndSetup();
		const terminal = document.querySelector("[data-terminal='true']")!;
		mockPaste.mockClear();

		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, shiftKey: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
			await Promise.resolve();
		});

		expect(mockPaste).not.toHaveBeenCalled();
		expect(vi.mocked(toast.info)).toHaveBeenCalledWith(expect.stringContaining("clipboard"), { taskId: "t1" });
	});
});

describe("TerminalView – scrolled-into-history signal (touch scroll-to-latest)", () => {
	const mockedTmuxPanesInMode = vi.mocked(api.request.tmuxPanesInMode);

	afterEach(() => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		mockTermInstance.viewportY = 0;
		mockedTmuxPanesInMode.mockResolvedValue({ inMode: true });
		vi.useRealTimers();
	});

	async function renderWithSignal() {
		const onScrolledIntoHistory = vi.fn();
		let handle: TerminalHandle | null = null;
		await act(async () => {
			render(
				<I18nProvider>
					<TerminalView
						ptyUrl="ws://localhost:1234"
						taskId="t1"
						projectId="p1"
						onReady={(h) => { handle = h; }}
						onScrolledIntoHistory={onScrolledIntoHistory}
					/>
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		const wheelCalls = mockTermInstance.attachCustomWheelEventHandler.mock.calls;
		const wheelHandler = wheelCalls[wheelCalls.length - 1]?.[0] as (event: WheelEvent) => boolean;
		return { onScrolledIntoHistory, handle: handle!, wheelHandler };
	}

	it("a wheel-up through tmux raises the signal once; scrollToBottom leaves copy-mode and lowers it", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { onScrolledIntoHistory, handle, wheelHandler } = await renderWithSignal();
		mockedExitCopyModeAllPanes.mockClear();

		act(() => {
			wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent);
			wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent);
		});
		expect(onScrolledIntoHistory).toHaveBeenCalledTimes(1);
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(true);

		await act(async () => { handle.scrollToBottom(); });
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1" });
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(false);
		expect(mockTermInstance.scrollToBottom).toHaveBeenCalled();
	});

	it("lowers the signal by itself once tmux reports no pane in copy-mode (swipe reached the bottom)", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { onScrolledIntoHistory, wheelHandler } = await renderWithSignal();
		// Fake timers only from here: the poll interval is armed by the wheel-up.
		vi.useFakeTimers();
		act(() => { wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(true);

		mockedTmuxPanesInMode.mockResolvedValue({ inMode: false });
		await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
		expect(mockedTmuxPanesInMode).toHaveBeenCalledWith({ taskId: "t1" });
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(false);
	});

	it("a paste while copy-mode may be active leaves copy-mode before the text goes out", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { handle, wheelHandler } = await renderWithSignal();
		act(() => { wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		mockedExitCopyModeAllPanes.mockClear();
		mockPaste.mockClear();

		await act(async () => { handle.paste("ls"); });
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1" });
		expect(mockPaste).toHaveBeenCalledWith("ls");
		// The order matters: copy-mode is cancelled before the keys reach the pane.
		expect(mockedExitCopyModeAllPanes.mock.invocationCallOrder[0]).toBeLessThan(mockPaste.mock.invocationCallOrder[0]);
	});

	it.each(["extra-key", "clipboard", "ime"] as const)("%s input resumes after copy-mode exits", async (source) => {
		mockTermInstance.open.mockImplementationOnce((el: HTMLElement) => el.appendChild(document.createElement("textarea")));
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { handle, wheelHandler } = await renderWithSignal();
		act(() => { wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		let release!: () => void;
		mockedExitCopyModeAllPanes.mockClear();
		mockedExitCopyModeAllPanes.mockReturnValueOnce(new Promise((resolve) => {
			release = () => resolve({ panesExited: 1, panesKept: 0 });
		}));
		lastWebSocket!.send.mockClear();
		mockPaste.mockClear();
		act(() => {
			if (source === "extra-key") handle.sendInput("x");
			else if (source === "clipboard") dispatchPaste(document.querySelector('[data-terminal="true"]')!, "x");
			else document.querySelector('[data-terminal="true"] textarea')!.dispatchEvent(
				new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, cancelable: true }),
			);
		});
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
		expect(lastWebSocket!.send).not.toHaveBeenCalled();
		expect(mockPaste).not.toHaveBeenCalled();
		await act(async () => { release(); });
		if (source === "clipboard") expect(mockPaste).toHaveBeenCalledWith("x");
		else expect(lastWebSocket!.send).toHaveBeenCalledWith("x");
	});

	it.each(["\x1b", "\x03", "\x1b[A", "q"])("keeps extra-key %j with tmux instead of cancelling first", async (sequence) => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { handle, wheelHandler } = await renderWithSignal();
		act(() => { wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		mockedExitCopyModeAllPanes.mockClear();
		lastWebSocket!.send.mockClear();
		act(() => { handle.sendInput(sequence); });
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();
		expect(lastWebSocket!.send.mock.calls).toEqual([[sequence]]);
	});

	it("without a pending scroll-up, paste stays synchronous and never calls tmux", async () => {
		const { handle } = await renderWithSignal();
		mockedExitCopyModeAllPanes.mockClear();
		mockPaste.mockClear();
		handle.paste("ls");
		expect(mockPaste).toHaveBeenCalledWith("ls");
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();
	});

	// A second send arriving inside the cancel's round trip used to read the
	// already-cleared flag, take the synchronous path, and land in copy-mode.
	it("a second send inside the cancel round trip waits for the same request", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { handle, wheelHandler } = await renderWithSignal();
		act(() => { wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });

		let release!: () => void;
		mockedExitCopyModeAllPanes.mockClear();
		mockedExitCopyModeAllPanes.mockReturnValue(
			new Promise<{ panesExited: number; panesKept: number }>((resolve) => { release = () => resolve({ panesExited: 1, panesKept: 0 }); }),
		);
		mockPaste.mockClear();

		handle.paste("first");
		handle.paste("second");
		expect(mockPaste).not.toHaveBeenCalled();
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);

		await act(async () => { release(); await Promise.resolve(); await Promise.resolve(); });
		expect(mockPaste.mock.calls.map((call) => call[0])).toEqual(["first", "second"]);
		mockedExitCopyModeAllPanes.mockResolvedValue({ panesExited: 1, panesKept: 0 });
	});

	// The poll is the only tmux traffic this feature adds, and a pointer host
	// never renders the button — so it must not arm there at all.
	it("arms no poll when the host passes no signal (pointer input), but still exits on click", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		let container!: HTMLElement;
		await act(async () => {
			const rendered = render(
				<I18nProvider>
					<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" />
				</I18nProvider>,
			);
			container = rendered.container;
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		const wheelCalls = mockTermInstance.attachCustomWheelEventHandler.mock.calls;
		const wheelHandler = wheelCalls[wheelCalls.length - 1]?.[0] as (event: WheelEvent) => boolean;

		// Fake timers only once the terminal is mounted: arming them earlier stalls setup.
		vi.useFakeTimers();
		act(() => { wheelHandler({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
		expect(vi.mocked(api.request.tmuxPanesInMode)).not.toHaveBeenCalled();

		// The flag still armed the desktop path: a plain click leaves copy-mode.
		mockedExitCopyModeAllPanes.mockClear();
		fireEvent.click(container.querySelector('[data-terminal="true"]') as HTMLElement);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1" });
	});

	it("ghostty's own scrollback raises the signal on viewportY > 0 and lowers it at 0", async () => {
		const { onScrolledIntoHistory } = await renderWithSignal();
		const scrollCalls = mockTermInstance.onScroll.mock.calls as unknown as [() => void][];
		const onScroll = scrollCalls[scrollCalls.length - 1][0];
		mockTermInstance.viewportY = 12;
		act(() => { onScroll(); });
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(true);
		mockTermInstance.viewportY = 0;
		act(() => { onScroll(); });
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(false);
	});
});

describe("TerminalView – hidden textarea keeps focus only when nothing else takes it", () => {
	async function renderWithTextarea() {
		mockTermInstance.open.mockImplementationOnce((el: HTMLElement) => {
			el.appendChild(document.createElement("textarea"));
		});
		const result = await renderAndSetup();
		const textarea = result.container.querySelector('[data-terminal="true"] textarea') as HTMLTextAreaElement;
		expect(textarea).toBeTruthy();
		textarea.focus();
		return { ...result, textarea };
	}
	const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 80)));

	it("leaves focus on the element that took it, so a context menu stays open", async () => {
		const { textarea } = await renderWithTextarea();
		const menuItem = document.createElement("button");
		document.body.appendChild(menuItem);

		try {
			menuItem.focus();
			await settle();

			expect(document.activeElement).toBe(menuItem);
			expect(document.activeElement).not.toBe(textarea);
		} finally {
			menuItem.remove();
		}
	});

	it("takes focus back when it falls to the page body", async () => {
		const { textarea } = await renderWithTextarea();

		textarea.blur();
		await settle();

		expect(document.activeElement).toBe(textarea);
	});

	it("takes focus back from its own container, whose inputmode=none would hide the keyboard", async () => {
		const { textarea } = await renderWithTextarea();
		const terminalContainer = textarea.parentElement as HTMLElement;
		expect(terminalContainer.getAttribute("inputmode")).toBe("none");
		terminalContainer.tabIndex = 0;

		terminalContainer.focus();
		await settle();

		expect(document.activeElement).toBe(textarea);
	});

	it("leaves focus inside a modal that took it (the terminal link sheet)", async () => {
		const { textarea } = await renderWithTextarea();
		const dialog = document.createElement("div");
		dialog.setAttribute("role", "dialog");
		dialog.setAttribute("aria-modal", "true");
		const button = document.createElement("button");
		dialog.appendChild(button);
		document.body.appendChild(dialog);
		// What Chromium reports during the blur of a focus move into a dialog.
		textarea.blur();
		button.focus();
		await settle();

		expect(document.activeElement).toBe(button);
		dialog.remove();
	});
});

describe("TerminalView – tmux copy-mode focus recovery", () => {
	it("waits for copy-mode exit before forwarding the first keys, in order", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
		act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		let release!: () => void;
		mockedExitCopyModeAllPanes.mockClear();
		mockedExitCopyModeAllPanes.mockReturnValueOnce(new Promise((resolve) => {
			release = () => resolve({ panesExited: 1, panesKept: 0 });
		}));
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];
		lastWebSocket!.send.mockClear();
		act(() => {
			key(new KeyboardEvent("keydown", { key: "a", code: "KeyA" }));
			data("a");
			key(new KeyboardEvent("keydown", { key: "b", code: "KeyB" }));
			data("b");
		});
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
		expect(lastWebSocket!.send).not.toHaveBeenCalled();
		await act(async () => { release(); });
		expect(lastWebSocket!.send.mock.calls.map(([s]) => s)).toEqual(["a", "b"]);
	});

	it("treats an Option layout character as typed text: leaves copy-mode before the character is sent", async () => {
		fakeMacPlatform();
		try {
			mockTermInstance.hasMouseTracking.mockReturnValue(true);
			await renderAndSetup();
			act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
			const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
			act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
			let release!: () => void;
			mockedExitCopyModeAllPanes.mockClear();
			mockedExitCopyModeAllPanes.mockReturnValueOnce(new Promise((resolve) => {
				release = () => resolve({ panesExited: 1, panesKept: 0 });
			}));
			const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
			const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];
			mockInput.mockClear();
			lastWebSocket!.send.mockClear();
			act(() => {
				// macOS typographic layout: Option+Hyphen produces an em dash (U+2014).
				expect(key(new KeyboardEvent("keydown", { key: "—", code: "Minus", altKey: true }))).toBe(true);
				data("—");
			});
			expect(mockInput).toHaveBeenCalledWith("—", true);
			expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1", typedKey: true });
			expect(lastWebSocket!.send).not.toHaveBeenCalled();
			await act(async () => { release(); });
			expect(lastWebSocket!.send.mock.calls.map(([s]) => s)).toEqual(["—"]);
		} finally {
			Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
		}
	});

	it.each([
		[{ key: "Escape", code: "Escape" }, "\x1b"],
		[{ key: "c", code: "KeyC", ctrlKey: true }, "\x03"],
		[{ key: "q", code: "KeyQ" }, "q"],
		[{ key: "ArrowUp", code: "ArrowUp" }, "\x1b[A"],
		[{ key: "PageUp", code: "PageUp" }, "\x1b[5~"],
		[{ key: "/", code: "Slash" }, "/"],
	] as const)("leaves history commands %j to tmux without cancelling first", async (event, sequence) => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
		act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];
		mockedExitCopyModeAllPanes.mockClear();
		lastWebSocket!.send.mockClear();
		act(() => {
			expect(key(new KeyboardEvent("keydown", event))).toBe(false);
			data(sequence);
		});
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();
		expect(lastWebSocket!.send.mock.calls.map(([s]) => s)).toEqual([sequence]);
	});

	it("keeps subsequent search text and Enter with tmux after a history command", async () => {
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "history" } as MessageEvent); });
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];
		mockedExitCopyModeAllPanes.mockClear();
		lastWebSocket!.send.mockClear();
		act(() => {
			key(new KeyboardEvent("keydown", { key: "r", code: "KeyR", ctrlKey: true }));
			data("\x12");
			for (const char of "needle") {
				key(new KeyboardEvent("keydown", { key: char }));
				data(char);
			}
			key(new KeyboardEvent("keydown", { key: "Enter", code: "Enter" }));
			data("\r");
		});
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();
		expect(lastWebSocket!.send.mock.calls.map(([s]) => s).join("")).toBe("\x12needle\r");
	});

	it("resumes inherited copy mode on the first key after a terminal remount", async () => {
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "retained tmux viewport" } as MessageEvent); });
		mockedExitCopyModeAllPanes.mockClear();
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		act(() => { key(new KeyboardEvent("keydown", { key: "a", code: "KeyA" })); });
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1", typedKey: true });
	});

	it("stays in copy-mode-vi history when tmux keeps the typed key as a command", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { container } = await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
		act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		let release!: () => void;
		mockedExitCopyModeAllPanes.mockClear();
		mockedExitCopyModeAllPanes.mockReturnValueOnce(new Promise((resolve) => {
			release = () => resolve({ panesExited: 0, panesKept: 1 });
		}));
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];
		lastWebSocket!.send.mockClear();
		act(() => {
			key(new KeyboardEvent("keydown", { key: "k", code: "KeyK" }));
			data("k");
		});
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1", typedKey: true });
		await act(async () => { release(); });
		act(() => {
			key(new KeyboardEvent("keydown", { key: "j", code: "KeyJ" }));
			data("j");
		});
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
		expect(lastWebSocket!.send.mock.calls.map(([s]) => s)).toEqual(["k", "j"]);
		// Still in history, so a plain click must leave it.
		await act(async () => { fireEvent.click(container.querySelector('[data-terminal="true"]') as HTMLElement); });
		expect(mockedExitCopyModeAllPanes).toHaveBeenLastCalledWith({ taskId: "t1" });
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(2);
	});

	it("a click that leaves history lets the next inherited copy-mode resume on typing", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { container } = await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
		act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		act(() => { key(new KeyboardEvent("keydown", { key: "ArrowUp", code: "ArrowUp" })); });
		await act(async () => { fireEvent.click(container.querySelector('[data-terminal="true"]') as HTMLElement); });
		act(() => { window.dispatchEvent(new Event("focus")); });
		mockedExitCopyModeAllPanes.mockClear();
		act(() => { key(new KeyboardEvent("keydown", { key: "a", code: "KeyA" })); });
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1", typedKey: true });
	});

	it("keeps history for mouse reports, terminal replies and copy modifier keys", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
		act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
		const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];
		mockedExitCopyModeAllPanes.mockClear();
		lastWebSocket!.send.mockClear();
		act(() => {
			for (const modifier of ["Shift", "Meta", "Control", "Alt"]) key(new KeyboardEvent("keydown", { key: modifier }));
			key(new KeyboardEvent("keydown", { key: "c", code: "KeyC", metaKey: true }));
			key(new KeyboardEvent("keydown", { key: "C", code: "KeyC", ctrlKey: true, shiftKey: true }));
			data("\x1b[<32;4;2M");
			data("\x1b[1;1R");
		});
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();
		expect(lastWebSocket!.send.mock.calls.map(([s]) => s)).toEqual(["\x1b[<32;4;2M", "\x1b[1;1R"]);
	});

	afterEach(() => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		vi.useRealTimers();
	});

	/** Mounted, scrolled into tmux history, with the clock faked from here on. */
	async function scrolledIntoHistory() {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]') as HTMLElement;
		act(() => { lastWebSocket!.onmessage!({ data: "$ " } as MessageEvent); });
		const wheel = mockTermInstance.attachCustomWheelEventHandler.mock.lastCall![0] as (e: WheelEvent) => boolean;
		vi.useFakeTimers();
		act(() => { wheel({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent); });
		mockedExitCopyModeAllPanes.mockClear();
		const press = () => { fireEvent.mouseDown(terminal); fireEvent.click(terminal); };
		const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
		return { press, wait };
	}

	it("lets a plain click leave history only once tmux can no longer make it a double-click", async () => {
		const { press, wait } = await scrolledIntoHistory();

		press();
		await wait(349);
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();

		await wait(1);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1" });
	});

	// The first click of a double-click used to leave history, so tmux selected the word
	// under the pointer on the LIVE screen and copied that instead (h0x91b/dev-3.0#978).
	it("keeps history through a double- and a triple-click, and leaves it on the next plain click", async () => {
		const { press, wait } = await scrolledIntoHistory();

		press();
		await wait(120);
		press();
		await wait(2000);
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();

		press();
		await wait(120);
		press();
		await wait(120);
		press();
		await wait(2000);
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();

		press();
		await wait(350);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
	});

	it("typing inside the click's wait leaves history at once, and the wait then adds nothing", async () => {
		const { press, wait } = await scrolledIntoHistory();
		const key = mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;

		press();
		act(() => { key(new KeyboardEvent("keydown", { key: "a", code: "KeyA" })); });
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1", typedKey: true });

		await wait(2000);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
	});

	it("exits retained copy mode when the user next clicks the terminal", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]') as HTMLElement;
		const wheelHandler = mockTermInstance.attachCustomWheelEventHandler.mock.calls[0]?.[0] as
			| ((event: WheelEvent) => boolean)
			| undefined;

		// Scrolling upward through a tmux-owned terminal enters copy mode.
		act(() => {
			wheelHandler?.({ deltaY: -100, clientX: 20, clientY: 20 } as WheelEvent);
		});
		mockedExitCopyModeAllPanes.mockClear();

		fireEvent.click(terminal);

		expect(mockFocus).toHaveBeenCalled();
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1" });
	});

	it("keeps copy mode after a drag and exits it on the following plain click", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]') as HTMLElement;
		const canvasListeners = mockTermInstance.renderer.getCanvas().addEventListener.mock.calls;
		const mouseDown = canvasListeners.find((call: unknown[]) => call[0] === "mousedown")?.[1] as (event: MouseEvent) => void;
		const mouseMove = canvasListeners.find((call: unknown[]) => call[0] === "mousemove")?.[1] as (event: MouseEvent) => void;
		const event = (x: number, y: number) => ({
			button: 0,
			clientX: x,
			clientY: y,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn(),
		}) as unknown as MouseEvent;

		mockedExitCopyModeAllPanes.mockClear();
		act(() => {
			mouseDown(event(20, 20));
			mouseMove(event(80, 40));
			document.dispatchEvent(new MouseEvent("mouseup", { clientX: 80, clientY: 40 }));
		});
		// Browsers may emit click after a drag. That synthetic click must not
		// cancel the copy mode that intentionally preserves the viewport.
		fireEvent.click(terminal);
		expect(mockedExitCopyModeAllPanes).not.toHaveBeenCalled();

		act(() => {
			mouseDown(event(40, 40));
			document.dispatchEvent(new MouseEvent("mouseup", { clientX: 40, clientY: 40 }));
		});
		fireEvent.click(terminal);

		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledTimes(1);
		expect(mockedExitCopyModeAllPanes).toHaveBeenCalledWith({ taskId: "t1" });
	});
});

// ── Mouse-report flood control (decision 175) ─────────────────────────────────

describe("TerminalView – mouse report pacing", () => {
	afterEach(() => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
	});

	const countReports = () =>
		mockInput.mock.calls.reduce(
			(sum, [data]) => sum + (String(data).match(/\x1b\[</g)?.length ?? 0),
			0,
		);

	it("caps a single violent flick and keeps every write far below 1 KB", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		const wheelHandler = mockTermInstance.attachCustomWheelEventHandler.mock.calls[0]?.[0] as
			| ((event: WheelEvent) => boolean)
			| undefined;

		mockInput.mockClear();
		act(() => {
			wheelHandler?.({ deltaY: 100_000, clientX: 20, clientY: 20 } as WheelEvent);
		});

		expect(countReports()).toBeLessThanOrEqual(16);
		for (const [data] of mockInput.mock.calls) {
			expect(String(data).length).toBeLessThan(1022);
		}
	});

	it("holds sustained excess back instead of blasting it in one tick", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		const wheelHandler = mockTermInstance.attachCustomWheelEventHandler.mock.calls[0]?.[0] as
			| ((event: WheelEvent) => boolean)
			| undefined;

		mockInput.mockClear();
		act(() => {
			for (let i = 0; i < 50; i++) {
				wheelHandler?.({ deltaY: 5_000, clientX: 20, clientY: 20 } as WheelEvent);
			}
		});

		// 50 events × 5000px would be thousands of reports unpaced; the bucket
		// only refills with elapsed time, and these all land in the same tick. The
		// excess is queued, and the drain timer below is what lets it out.
		expect(countReports()).toBeLessThanOrEqual(20);
	});

	it("keeps draining the backlog after the finger stops", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		const wheelHandler = mockTermInstance.attachCustomWheelEventHandler.mock.calls[0]?.[0] as
			| ((event: WheelEvent) => boolean)
			| undefined;

		mockInput.mockClear();
		act(() => {
			wheelHandler?.({ deltaY: 100_000, clientX: 20, clientY: 20 } as WheelEvent);
		});
		const atRest = countReports();

		// One event, no further wheel input: a hard flick has to keep arriving.
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 120)); });

		expect(countReports()).toBeGreaterThan(atRest);
		for (const [data] of mockInput.mock.calls) {
			expect(String(data).length).toBeLessThan(1022);
		}
	});

	/**
	 * A timer has no caller to hand a throw to, and `term.input` throws the moment
	 * ghostty is gone — the wheel handler that used to own this call caught exactly
	 * that, so the drain has to as well.
	 *
	 * The failure mode is an escaped throw, which no `expect` inside the test can
	 * see: it lands in the timer, not in this stack. Vitest reports it as an
	 * unhandled error and exits non-zero even with every test green, so THAT is the
	 * signal — verified by deleting the try/catch and watching this file exit 1.
	 * The assertions below only pin the state the guard leaves behind.
	 */
	it("stops the drain instead of throwing when the terminal dies mid-flick", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		const wheelHandler = mockTermInstance.attachCustomWheelEventHandler.mock.calls[0]?.[0] as
			| ((event: WheelEvent) => boolean)
			| undefined;

		act(() => {
			wheelHandler?.({ deltaY: 100_000, clientX: 20, clientY: 20 } as WheelEvent);
		});
		mockInput.mockImplementation(() => { throw new Error("terminal disposed"); });
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });

		const attemptsAfterDeath = mockInput.mock.calls.length;
		mockInput.mockReset();
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });

		// The backlog was forgotten, so nothing retries against a dead terminal.
		expect(attemptsAfterDeath).toBeGreaterThan(0);
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("reports a drag once per cell, not once per pixel", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		await renderAndSetup();
		const canvasListeners = mockTermInstance.renderer.getCanvas().addEventListener.mock.calls;
		const mouseDown = canvasListeners.find((call: unknown[]) => call[0] === "mousedown")?.[1] as (event: MouseEvent) => void;
		const mouseMove = canvasListeners.find((call: unknown[]) => call[0] === "mousemove")?.[1] as (event: MouseEvent) => void;
		const event = (x: number, y: number) => ({
			button: 0,
			clientX: x,
			clientY: y,
			preventDefault: vi.fn(),
			stopPropagation: vi.fn(),
		}) as unknown as MouseEvent;

		act(() => {
			mouseDown(event(20, 20));
		});
		mockInput.mockClear();
		act(() => {
			// charWidth is 8, so x 16–23 is one cell: only the jump to 33 counts.
			for (const x of [17, 18, 19, 20, 21, 22, 23, 33]) mouseMove(event(x, 20));
		});

		expect(countReports()).toBe(1);
	});
});

// ── Terminal disposal safety ──────────────────────────────────────────────────

describe("TerminalView – disposal safety (no 'Terminal has been disposed' errors)", () => {
	it("disposes onData and onResize subscriptions on unmount", async () => {
		const { unmount } = await renderAndSetup();

		expect(mockTermInstance.onData).toHaveBeenCalledTimes(1);
		expect(mockTermInstance.onResize).toHaveBeenCalledTimes(1);

		await act(async () => {
			unmount();
		});

		expect(mockOnDataDispose).toHaveBeenCalledTimes(1);
		expect(mockOnResizeDispose).toHaveBeenCalledTimes(1);
		expect(mockOnSelectionChangeDispose).toHaveBeenCalledTimes(1);
	});

	it("does not throw when mouse events fire after unmount", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { unmount } = await renderAndSetup();

		// Capture the mouse event handlers registered on the canvas
		const canvasAddEventListener = mockTermInstance.renderer.getCanvas().addEventListener;
		const mousedownHandler = canvasAddEventListener.mock.calls.find(
			(c: unknown[]) => c[0] === "mousedown",
		)?.[1] as ((e: MouseEvent) => void) | undefined;
		const mousemoveHandler = canvasAddEventListener.mock.calls.find(
			(c: unknown[]) => c[0] === "mousemove",
		)?.[1] as ((e: MouseEvent) => void) | undefined;

		// Unmount to trigger disposal
		await act(async () => {
			unmount();
		});

		// Simulate terminal methods throwing after disposal
		mockTermInstance.hasMouseTracking.mockImplementation(() => {
			throw new Error("Terminal has been disposed");
		});
		mockInput.mockImplementation(() => {
			throw new Error("Terminal has been disposed");
		});

		// These should NOT throw — the disposed guard should prevent it
		expect(() => mousedownHandler?.({ button: 0, clientX: 50, clientY: 50, preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as MouseEvent)).not.toThrow();
		expect(() => mousemoveHandler?.({ button: 0, clientX: 60, clientY: 60, stopPropagation: vi.fn() } as unknown as MouseEvent)).not.toThrow();

		// Restore normal behavior
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		mockInput.mockReset();
	});

	it("does not throw when wheel handler fires after unmount", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { unmount } = await renderAndSetup();

		// Capture the wheel handler
		const wheelHandler = mockTermInstance.attachCustomWheelEventHandler.mock.calls[0]?.[0] as
			| ((e: WheelEvent) => boolean)
			| undefined;

		await act(async () => {
			unmount();
		});

		// Simulate terminal methods throwing after disposal
		mockTermInstance.hasMouseTracking.mockImplementation(() => {
			throw new Error("Terminal has been disposed");
		});

		// Should return false (not throw) after disposal
		expect(wheelHandler?.({ deltaY: 100, clientX: 50, clientY: 50 } as WheelEvent)).toBe(false);

		mockTermInstance.hasMouseTracking.mockReturnValue(false);
	});

	it("does not throw when onData callback fires after unmount", async () => {
		const { unmount } = await renderAndSetup();

		// Capture the onData callback
		const onDataCallback = (mockTermInstance.onData.mock.calls as unknown[][])[0]?.[0] as
			| ((data: string) => void)
			| undefined;

		await act(async () => {
			unmount();
		});

		// Should silently return — disposed guard prevents WS send
		expect(() => onDataCallback?.("hello")).not.toThrow();
	});

	it("does not throw when onResize callback fires after unmount", async () => {
		const { unmount } = await renderAndSetup();

		// Capture the onResize callback
		const onResizeCallback = (mockTermInstance.onResize.mock.calls as unknown[][])[0]?.[0] as
			| ((dims: { cols: number; rows: number }) => void)
			| undefined;

		await act(async () => {
			unmount();
		});

		// Should silently return — disposed guard prevents WS send
		expect(() => onResizeCallback?.({ cols: 100, rows: 30 })).not.toThrow();
	});

	it("does not throw when focus-on-type keydown fires after unmount", async () => {
		const { unmount } = await renderAndSetup();

		// Make focus throw to simulate disposed terminal
		mockFocus.mockImplementation(() => {
			throw new Error("Terminal has been disposed");
		});

		await act(async () => {
			unmount();
		});

		// keydown on body should not propagate the error
		expect(() => {
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
		}).not.toThrow();

		mockFocus.mockReset();
	});
});

// ── Paste routing — always bracketed, never raw CRLF (remote/Windows) ────────

const mockedPasteClipboardImage = vi.mocked(api.request.pasteClipboardImage);

function dispatchPaste(
	target: Element,
	text: string,
	items: Array<{ type: string }> = [],
	files: File[] = [],
	opts: { trusted?: boolean } = {},
) {
	const event = new Event("paste", { bubbles: true, cancelable: true });
	if (opts.trusted) Object.defineProperty(event, "isTrusted", { value: true });
	Object.defineProperty(event, "clipboardData", {
		value: {
			getData: (type: string) => (type === "text/plain" ? text : ""),
			items,
			files,
		},
	});
	const preventDefault = vi.spyOn(event, "preventDefault");
	const stopImmediate = vi.spyOn(event, "stopImmediatePropagation");
	act(() => {
		target.dispatchEvent(event);
	});
	return { event, preventDefault, stopImmediate };
}

describe("TerminalView – paste routing", () => {
	beforeEach(() => {
		mockPaste.mockClear();
		mockedPasteClipboardImage.mockReset();
		mockedUploadFileBase64.mockReset();
	});

	it("routes a multi-line CRLF paste through bracketed term.paste with CR line endings", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		const { preventDefault, stopImmediate } = dispatchPaste(terminal, "line1\r\nline2\r\nline3");

		// Fix: single bracketed path, newlines collapsed to CR — never the raw
		// container path that would submit after "line1".
		expect(mockPaste).toHaveBeenCalledWith("line1\rline2\rline3");
		expect(preventDefault).toHaveBeenCalled();
		// Must pre-empt BOTH ghostty paste handlers on the same/child node.
		expect(stopImmediate).toHaveBeenCalled();
	});

	it("normalizes lone LF newlines to CR too", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "a\nb\nc");

		expect(mockPaste).toHaveBeenCalledWith("a\rb\rc");
	});

	it("routes ordinary single-line text through term.paste", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "hello world");

		expect(mockPaste).toHaveBeenCalledWith("hello world");
	});

	it("ignores an empty text paste (no image, no text) without swallowing it", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		const { preventDefault } = dispatchPaste(terminal, "");

		expect(mockPaste).not.toHaveBeenCalled();
		expect(preventDefault).not.toHaveBeenCalled();
	});

	it("does not swallow a paste while the terminal is still initializing (no term yet)", async () => {
		// Never resolve fonts.load() → setup() never runs → termRef stays null,
		// but the capture-phase paste listener is already attached on mount. This
		// mirrors the brief PTY-recreation gap; the event must NOT be swallowed.
		Object.defineProperty(document, "fonts", {
			configurable: true,
			value: { load: vi.fn().mockReturnValue(new Promise(() => {})) },
		});

		let result!: ReturnType<typeof render>;
		await act(async () => {
			result = render(
				<I18nProvider>
					<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" />
				</I18nProvider>,
			);
		});
		const terminal = result.container.querySelector('[data-terminal="true"]')!;

		const { preventDefault } = dispatchPaste(terminal, "hello");

		expect(mockPaste).not.toHaveBeenCalled();
		expect(preventDefault).not.toHaveBeenCalled();
	});

	it("tells the user when the host clipboard yields no usable image, instead of failing silently", async () => {
		// This is the Windows symptom: electrobun's clipboardReadImage returns nothing
		// usable, the handler returned null, and absolutely nothing appeared on screen.
		const { toast } = await import("../toast");
		const errorToast = vi.mocked(toast.error);
		errorToast.mockClear();
		mockedPasteClipboardImage.mockResolvedValue(null);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "", [{ type: "image/png" }]);

		await waitFor(() => {
			expect(
				errorToast,
				"cause: a failed image paste produced no user-visible feedback. fix: toast.error(t(\"imagePaste.failed\")) when pasteClipboardImage resolves null or rejects",
			).toHaveBeenCalled();
		});
	});

	it("still diverts image pastes to the attachment uploader (not term.paste)", async () => {
		mockedPasteClipboardImage.mockResolvedValue({ path: "/tmp/uploads/pic.png" } as any);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "", [{ type: "image/png" }]);

		await waitFor(() => {
			expect(mockedPasteClipboardImage).toHaveBeenCalledWith({ projectId: "p1" });
		});
		expect(mockPaste).not.toHaveBeenCalled();
	});

	it("uploads an image carried by the paste event itself, without reading the host clipboard", async () => {
		// The webview already decoded the clipboard bitmap into real PNG bytes. Going
		// through the host clipboard instead is what breaks on Windows, where
		// electrobun returns raw CF_DIB bytes (or nothing at all).
		mockedUploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/image.png" } as any);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;
		const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "image.png", { type: "image/png" });

		dispatchPaste(terminal, "", [{ type: "image/png" }], [file]);

		await waitFor(() => {
			expect(mockedUploadFileBase64).toHaveBeenCalled();
		});
		expect(
			mockedPasteClipboardImage,
			"cause: the paste went through the host-clipboard RPC even though the event carried the image. fix: check imageFilesFromClipboard before the pasteClipboardImage fallback",
		).not.toHaveBeenCalled();
		expect(
			mockPaste,
			"cause: an image paste was also typed into the terminal as text. fix: preventDefault and return after the upload branch",
		).not.toHaveBeenCalled();
	});

	it("leaves ordinary text pastes on the bracketed path when a non-image file is attached", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;
		const file = new File(["hello"], "notes.txt", { type: "text/plain" });

		dispatchPaste(terminal, "hello world", [], [file]);

		expect(
			mockPaste,
			'cause: a text paste was diverted to the uploader because a non-image file was attached. fix: filter clipboard files on type.startsWith("image/")',
		).toHaveBeenCalledWith("hello world");
		expect(mockedUploadFileBase64).not.toHaveBeenCalled();
	});

	it("uploads a non-image file copied in Finder and types its path, like a drop", async () => {
		// WKWebView hands a Finder file copy over as a File and hides the filename text.
		mockedUploadFileBase64.mockImplementation(async ({ filename }) => ({ path: `/tmp/uploads/${filename}` }) as any);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;
		const pdf = new File(["%PDF-1.4"], "my report.pdf", { type: "application/pdf" });
		const png = new File([new Uint8Array([0x89, 0x50])], "photo.png", { type: "image/png" });

		const { preventDefault } = dispatchPaste(terminal, "", [{ type: "application/pdf" }, { type: "image/png" }], [pdf, png]);

		await waitFor(() => {
			expect(
				lastWebSocket?.send,
				"cause: non-image files in a Finder paste were dropped or paths escaped twice. fix: upload all clipboard files when there is no text; escape each path once",
			).toHaveBeenCalledWith("/tmp/uploads/my\\ report.pdf /tmp/uploads/photo.png");
		});
		expect(preventDefault).toHaveBeenCalled();
		expect(mockedPasteClipboardImage).not.toHaveBeenCalled();
		expect(mockPaste).not.toHaveBeenCalled();
	});

	it("a copied folder fails with a toast while the file copied with it still lands", async () => {
		mockedUploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/data.zip" } as any);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;
		// WKWebView gives a copied folder as an empty, untyped File whose bytes cannot be read.
		const folder = new File([], "photos");
		Object.defineProperty(folder, "arrayBuffer", { value: () => Promise.reject(new Error("NotReadableError")) });
		const zip = new File(["PK"], "data.zip", { type: "application/zip" });

		dispatchPaste(terminal, "", [], [folder, zip]);

		await waitFor(() => {
			expect(
				lastWebSocket?.send,
				"cause: one unreadable file dropped the whole paste. fix: catch upload errors per file",
			).toHaveBeenCalledWith("/tmp/uploads/data.zip");
		});
		expect(toast.error).toHaveBeenCalledTimes(1);
	});

	it("still diverts large text pastes to the .txt uploader (not term.paste)", async () => {
		mockedUploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/pasted-text.txt" } as any);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		const huge = "x".repeat(9000); // > LARGE_TEXT_PASTE_THRESHOLD (8192)
		dispatchPaste(terminal, huge);

		await waitFor(() => {
			expect(mockedUploadFileBase64).toHaveBeenCalled();
		});
		expect(mockPaste).not.toHaveBeenCalled();
	});
});

// h0x91b/dev-3.0#2041: WebKitGTK delivers a clipboard-image paste as a trusted event with
// no types, items, files or text, so the Linux desktop shell asks the host clipboard.
describe("TerminalView – Linux desktop paste with an empty payload", () => {
	function linuxDesktop() {
		Object.defineProperty(globalThis, "navigator", {
			value: { platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15" },
			writable: true,
			configurable: true,
		});
		(window as unknown as Record<string, unknown>).__electrobunWebviewId = 1;
	}

	beforeEach(async () => {
		mockPaste.mockClear();
		mockedPasteClipboardImage.mockReset();
		mockedUploadFileBase64.mockReset();
		const { toast } = await import("../toast");
		vi.mocked(toast.error).mockClear();
		linuxDesktop();
	});

	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
		delete (window as unknown as Record<string, unknown>).__electrobunWebviewId;
	});

	it("reads the host clipboard image and types its escaped path, once", async () => {
		mockedPasteClipboardImage.mockResolvedValue({ path: "/tmp/up loads/upload-1-abcd.png" } as any);
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		const { preventDefault, stopImmediate } = dispatchPaste(terminal, "", [], [], { trusted: true });

		expect(
			mockedPasteClipboardImage,
			"cause: an empty WebKitGTK paste never reached the host clipboard. fix: call pasteClipboardImage when shouldReadHostClipboardImage(e)",
		).toHaveBeenCalledTimes(1);
		expect(preventDefault).toHaveBeenCalled();
		expect(stopImmediate, "cause: ghostty's own handler still ran and warned 'No text in clipboard'. fix: stopImmediatePropagation on the host-clipboard branch").toHaveBeenCalled();
		await waitFor(() => {
			expect(lastWebSocket?.send).toHaveBeenCalledWith("/tmp/up\\ loads/upload-1-abcd.png");
		});
		expect(lastWebSocket?.send, "cause: the image path was typed twice. fix: one host read per paste").toHaveBeenCalledTimes(1);
		expect(mockPaste).not.toHaveBeenCalled();
	});

	it("stays quiet when the host clipboard holds no image either", async () => {
		mockedPasteClipboardImage.mockResolvedValue(null);
		const { toast } = await import("../toast");
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "", [], [], { trusted: true });

		await waitFor(() => expect(mockedPasteClipboardImage).toHaveBeenCalled());
		await act(async () => { await Promise.resolve(); });
		expect(toast.error, "cause: an ordinary empty Ctrl+V raised an error toast. fix: treat a null reply as 'nothing to paste'").not.toHaveBeenCalled();
	});

	it("shows the image-paste error when the host clipboard image cannot be read", async () => {
		mockedPasteClipboardImage.mockRejectedValue(new Error("The clipboard reports an image but it could not be read"));
		const { toast } = await import("../toast");
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "", [], [], { trusted: true });

		await waitFor(() => {
			expect(toast.error, "cause: a failed host clipboard read was dropped silently. fix: toast imagePaste.failed for failed/timeout results").toHaveBeenCalled();
		});
	});

	it("leaves ordinary text on the bracketed path without touching the host clipboard", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "hello", [], [], { trusted: true });

		expect(mockPaste).toHaveBeenCalledWith("hello");
		expect(mockedPasteClipboardImage).not.toHaveBeenCalled();
	});

	it("ignores a script-dispatched empty paste, so only a real user paste reads the clipboard", async () => {
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		const { preventDefault } = dispatchPaste(terminal, "");

		expect(mockedPasteClipboardImage, "cause: an untrusted paste event read the host clipboard. fix: require event.isTrusted").not.toHaveBeenCalled();
		expect(preventDefault).not.toHaveBeenCalled();
	});

	it("never reads the host clipboard from a browser tab, whose host is another machine", async () => {
		delete (window as unknown as Record<string, unknown>).__electrobunWebviewId;
		const { container } = await renderAndSetup();
		const terminal = container.querySelector('[data-terminal="true"]')!;

		dispatchPaste(terminal, "", [], [], { trusted: true });

		expect(mockedPasteClipboardImage, "cause: remote mode read the dev3 host's clipboard. fix: gate on !isRemote()").not.toHaveBeenCalled();
	});
});

// h0x91b/dev-3.0#1924: a remounted or reset ghostty has DEC 2004 off while tmux's
// attach — which turned it on once — lives on. The protocol half is proven against
// real tmux in paste-after-remount-e2e.test.ts; this pins which stream gets it.
describe("TerminalView – paste keeps brackets on a tmux stream after remount", () => {
	const BRACKETED = "\x1b[200~a\rb\x1b[201~";

	async function renderWithHandle() {
		let handle: TerminalHandle | null = null;
		let result!: ReturnType<typeof render>;
		await act(async () => {
			result = render(
				<I18nProvider>
					<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" onReady={(h) => { handle = h; }} />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		const terminal = result.container.querySelector('[data-terminal="true"]')!;
		return { handle: handle!, terminal };
	}

	function deliver(data: string) {
		act(() => { lastWebSocket?.onmessage?.({ data } as MessageEvent); });
	}

	beforeEach(() => {
		mockPaste.mockClear();
		mockInput.mockClear();
		mockTermInstance.hasBracketedPaste.mockReturnValue(false);
	});

	afterEach(() => {
		mockTermInstance.hasBracketedPaste.mockReturnValue(false);
		vi.useRealTimers();
	});

	it("a clipboard paste on a tmux stream goes out bracketed although ghostty lost 2004", async () => {
		const { terminal } = await renderWithHandle();
		deliver("tmux redraw");
		await act(async () => { dispatchPaste(terminal, "a\nb"); });
		expect(mockInput).toHaveBeenCalledWith(BRACKETED, true);
		expect(mockPaste).not.toHaveBeenCalled();
	});

	it("the imperative paste and submit take the same bracketed path, with one immediate Enter", async () => {
		const { handle } = await renderWithHandle();
		deliver("tmux redraw");
		await act(async () => { handle.paste("a\rb"); });
		vi.useFakeTimers();
		expect(mockInput).toHaveBeenLastCalledWith(BRACKETED, true);
		const ws = lastWebSocket!;
		ws.send.mockClear();
		handle.submit("a\rb");
		expect(mockInput).toHaveBeenLastCalledWith(BRACKETED, true);
		expect(ws.send.mock.calls).toEqual([["\r"]]);
		vi.advanceTimersByTime(1_000);
		expect(ws.send.mock.calls).toEqual([["\r"]]);
		expect(mockPaste).not.toHaveBeenCalled();
	});

	it("leaves the wrapping to ghostty while its own 2004 is still on", async () => {
		const { terminal } = await renderWithHandle();
		deliver("tmux redraw");
		mockTermInstance.hasBracketedPaste.mockReturnValue(true);
		await act(async () => { dispatchPaste(terminal, "a\nb"); });
		expect(mockPaste).toHaveBeenCalledWith("a\rb");
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("a native stream is not treated as tmux: ghostty decides, no forced brackets", async () => {
		const { terminal } = await renderWithHandle();
		deliver(`\x1b_dev3nt;${JSON.stringify({ v: 1, t: "o", seq: 1 })}\x1b\\native output`);
		dispatchPaste(terminal, "a\nb");
		expect(mockPaste).toHaveBeenCalledWith("a\rb");
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("before the socket delivered anything, ghostty still decides", async () => {
		const { terminal } = await renderWithHandle();
		dispatchPaste(terminal, "a\nb");
		expect(mockPaste).toHaveBeenCalledWith("a\rb");
		expect(mockInput).not.toHaveBeenCalled();
	});
});

describe("normalizePastedText", () => {
	it("collapses CRLF to a single CR", () => {
		expect(normalizePastedText("a\r\nb")).toBe("a\rb");
	});
	it("converts lone LF to CR", () => {
		expect(normalizePastedText("a\nb\nc")).toBe("a\rb\rc");
	});
	it("leaves lone CR untouched", () => {
		expect(normalizePastedText("a\rb")).toBe("a\rb");
	});
	it("handles mixed and trailing newlines", () => {
		expect(normalizePastedText("a\r\nb\nc\r")).toBe("a\rb\rc\r");
	});
	it("returns plain text unchanged", () => {
		expect(normalizePastedText("no newlines here")).toBe("no newlines here");
	});
});

describe("TerminalView – redraw without synthetic geometry", () => {
	const sizeReports = () =>
		lastWebSocket!.send.mock.calls.map(([data]) => data as string).filter((data) => data.startsWith("\x1b]resize;"));

	it("waits for initial layout to settle before reporting its size", async () => {
		_setRefitDebounceForTests();
		vi.useFakeTimers();
		try {
			await act(async () => {
				render(<I18nProvider><TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" /></I18nProvider>);
			});
			await act(async () => { fireResize?.(); });
			await act(async () => { vi.advanceTimersByTime(80); });
			fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 80, rows: 37 }));
			await act(async () => { fireResize?.(); });
			await act(async () => { vi.advanceTimersByTime(99); });
			expect(lastWebSocket).toBeNull();
			await act(async () => { vi.advanceTimersByTime(1); });
			await act(async () => { lastWebSocket!.onopen?.(new Event("open")); });
			expect(sizeReports()).toEqual(["\x1b]resize;80;37\x07"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("reports the actual size once on socket open", async () => {
		await renderAndSetup();
		fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
		lastWebSocket!.send.mockClear();
		await act(async () => { lastWebSocket!.onopen?.(new Event("open")); });
		expect(sizeReports()).toEqual(["\x1b]resize;80;24\x07"]);
	});

});

// ── buildResizeDance — pins the nudge axis (decision 041) ────────────────────

describe("buildResizeDance", () => {
	it("nudges rows, not columns, so text wrapping is stable between paints", () => {
		const [nudge, correct] = buildResizeDance(120, 30);
		// If a future refactor swaps this back to a column nudge, the
		// "refresh / realign" task-switch flicker from issue cb75af7b
		// will return. Keep the nudge on rows.
		expect(nudge).toBe("\x1b]resize;120;31\x07");
		expect(correct).toBe("\x1b]resize;120;30\x07");
	});

	it("uses the same column count for both messages", () => {
		const [nudge, correct] = buildResizeDance(200, 60);
		const nudgeCols = nudge.match(/resize;(\d+);/)![1];
		const correctCols = correct.match(/resize;(\d+);/)![1];
		expect(nudgeCols).toBe(correctCols);
		expect(nudgeCols).toBe("200");
	});

	it("differs by exactly one row between nudge and correct", () => {
		const [nudge, correct] = buildResizeDance(80, 24);
		const nudgeRows = Number(nudge.match(/resize;\d+;(\d+)/)![1]);
		const correctRows = Number(correct.match(/resize;\d+;(\d+)/)![1]);
		expect(nudgeRows - correctRows).toBe(1);
	});
});

// ── Alt/Option-click gesture wiring ──────────────────────────────────────────

describe("TerminalView – alt-click cursor move", () => {
	afterEach(() => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		mockBufferActive.cursorX = 0;
		mockBufferActive.cursorY = 0;
	});

	function altClick(container: HTMLElement, clientX: number, clientY: number): boolean {
		// canvas rect is mocked at (0,0), charWidth 8, charHeight 16
		// → col = floor(x/8)+1, row = floor(y/16)+1
		return container.dispatchEvent(
			new MouseEvent("mousedown", {
				altKey: true,
				button: 0,
				clientX,
				clientY,
				bubbles: true,
				cancelable: true,
			}),
		);
	}

	it("delegates to the backend when mouse tracking is on (tmux) and does NOT swallow the click", async () => {
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		const { container } = await renderAndSetup();
		const termEl = container.querySelector('[data-terminal="true"]') as HTMLElement;

		// clientX 20 → col 3, clientY 10 → row 1
		const notPrevented = altClick(termEl, 20, 10);

		expect(api.request.tmuxAltClickMoveCursor).toHaveBeenCalledWith({ taskId: "t1", col: 3, row: 1 });
		// Not swallowed — the SGR mouse path must still deliver the alt-click
		// to mouse-owning apps (Claude Code's built-in alt-click).
		expect(notPrevented).toBe(true);
		// No local arrows over the WS in this mode.
		expect(lastWebSocket!.send).not.toHaveBeenCalled();
	});

	it("moves locally via CSI arrows and swallows the click when tracking is off (bare PTY)", async () => {
		mockBufferActive.cursorX = 0; // cursor col 1
		mockBufferActive.cursorY = 0; // cursor row 1
		const { container } = await renderAndSetup();
		const termEl = container.querySelector('[data-terminal="true"]') as HTMLElement;

		const notPrevented = altClick(termEl, 20, 10); // col 3, row 1 → 2 × Right

		expect(lastWebSocket!.send).toHaveBeenCalledWith("\x1b[C\x1b[C");
		expect(notPrevented).toBe(false); // swallowed
		expect(api.request.tmuxAltClickMoveCursor).not.toHaveBeenCalled();
	});

	it("is a no-op for a cross-row click when tracking is off, but still swallows it", async () => {
		mockBufferActive.cursorX = 0;
		mockBufferActive.cursorY = 0; // cursor row 1
		const { container } = await renderAndSetup();
		const termEl = container.querySelector('[data-terminal="true"]') as HTMLElement;

		const notPrevented = altClick(termEl, 20, 30); // row 2 ≠ cursor row 1

		expect(lastWebSocket!.send).not.toHaveBeenCalled();
		expect(notPrevented).toBe(false); // still swallowed — no stray selection
	});

	it("ignores non-alt clicks entirely", async () => {
		const { container } = await renderAndSetup();
		const termEl = container.querySelector('[data-terminal="true"]') as HTMLElement;

		const notPrevented = termEl.dispatchEvent(
			new MouseEvent("mousedown", { button: 0, clientX: 20, clientY: 10, bubbles: true, cancelable: true }),
		);

		expect(notPrevented).toBe(true);
		expect(lastWebSocket!.send).not.toHaveBeenCalled();
		expect(api.request.tmuxAltClickMoveCursor).not.toHaveBeenCalled();
	});
});

// ── buildCursorMoveSequence — Alt/Option-click cursor move (horizontal only) ──

describe("buildCursorMoveSequence", () => {
	const RIGHT = "\x1b[C";
	const LEFT = "\x1b[D";

	it("emits right-arrows when the target is to the right on the same row", () => {
		// cursor at col 3, click col 7 → 4 × right
		expect(buildCursorMoveSequence(3, 10, 7, 10)).toBe(RIGHT.repeat(4));
	});

	it("emits left-arrows when the target is to the left on the same row", () => {
		// cursor at col 20, click col 5 → 15 × left
		expect(buildCursorMoveSequence(20, 10, 5, 10)).toBe(LEFT.repeat(15));
	});

	it("emits nothing when the click lands on the cursor cell", () => {
		expect(buildCursorMoveSequence(12, 4, 12, 4)).toBe("");
	});

	it("is a no-op for any cross-row click (vertical = shell history, not motion)", () => {
		// Same column, different row — must NOT emit history-walking up/down arrows.
		expect(buildCursorMoveSequence(8, 5, 8, 9)).toBe("");
		// Different column AND row — still skipped (ambiguous pane / wrap).
		expect(buildCursorMoveSequence(8, 5, 30, 6)).toBe("");
	});

	it("emits plain CSI only — never word-motion or the pane-switch combo", () => {
		const seq = buildCursorMoveSequence(1, 1, 4, 1);
		// Plain CSI C/D: not \x1b\x1b[, not \x1b[1;3 (Alt = word motion in the
		// shell), not \x1b[1;4 (Alt+Shift = tmux's prefix-free pane switch).
		expect(seq).toBe(RIGHT.repeat(3));
		expect(seq).not.toContain("\x1b\x1b");
		expect(seq).not.toContain(";3");
		expect(seq).not.toContain(";4");
	});

	it("scales the move by the exact column delta (one arrow per column)", () => {
		expect(buildCursorMoveSequence(1, 7, 101, 7)).toBe(RIGHT.repeat(100));
		expect(buildCursorMoveSequence(1, 7, 101, 7).length).toBe(100 * RIGHT.length);
	});
});

describe("clearStaleSelectionOnWrite", () => {
	function makeTerm(over: {
		alt: boolean;
		hasSelection: boolean;
		mouseTracking?: boolean;
	}) {
		const clearSelection = vi.fn();
		return {
			term: {
				isAlternateScreen: vi.fn(() => over.alt),
				hasMouseTracking: vi.fn(() => over.mouseTracking ?? false),
				hasSelection: vi.fn(() => over.hasSelection),
				clearSelection,
			},
			clearSelection,
		};
	}

	// Repro: the floating-selection bug. On the alternate screen a TUI repaints
	// the same cells, so a selection made over them must be dropped on write.
	it("clears the selection on alt-screen when one exists", () => {
		const { term, clearSelection } = makeTerm({ alt: true, hasSelection: true });
		clearStaleSelectionOnWrite(term);
		expect(clearSelection).toHaveBeenCalledTimes(1);
	});

	// Repro: the decision-077 regression. Claude Code renders inline on the
	// PRIMARY screen (alt:false) with mouse tracking on and repaints the same
	// rows in place, so a selection over it goes stale and must be dropped too.
	it("clears the selection on the primary screen when mouse tracking is on", () => {
		const { term, clearSelection } = makeTerm({
			alt: false,
			hasSelection: true,
			mouseTracking: true,
		});
		clearStaleSelectionOnWrite(term);
		expect(clearSelection).toHaveBeenCalledTimes(1);
	});

	it("does NOT clear selection on the primary screen without mouse tracking (scrollback stays anchored)", () => {
		const { term, clearSelection } = makeTerm({ alt: false, hasSelection: true });
		clearStaleSelectionOnWrite(term);
		expect(clearSelection).not.toHaveBeenCalled();
	});

	it("does nothing on alt-screen when there is no selection", () => {
		const { term, clearSelection } = makeTerm({ alt: true, hasSelection: false });
		clearStaleSelectionOnWrite(term);
		expect(clearSelection).not.toHaveBeenCalled();
	});

	it("does nothing with mouse tracking on but no selection", () => {
		const { term, clearSelection } = makeTerm({
			alt: false,
			hasSelection: false,
			mouseTracking: true,
		});
		clearStaleSelectionOnWrite(term);
		expect(clearSelection).not.toHaveBeenCalled();
	});

	it("never throws if the terminal is disposed / lacks the APIs", () => {
		expect(() => clearStaleSelectionOnWrite({})).not.toThrow();
		const throwing = {
			isAlternateScreen: () => {
				throw new Error("disposed");
			},
		};
		expect(() => clearStaleSelectionOnWrite(throwing)).not.toThrow();
	});
});

/**
 * Native backend: the PTY socket carries framed messages with a watermark, so a
 * reconnect resumes instead of rebuilding, and the writer/observer role reaches
 * the UI. A tmux session must be completely unaffected by all of it.
 */
describe("TerminalView – native stream framing", () => {
	const PTY_URL = "ws://localhost:1234/pty?session=t1";

	async function renderNative(
		onNativeStatus?: (status: { role: NativeStreamRole; refused: boolean }) => void,
		onFitMetrics?: ComponentProps<typeof TerminalView>["onFitMetrics"],
	) {
		await act(async () => {
			render(
				<I18nProvider>
					<TerminalView ptyUrl={PTY_URL} taskId="t1" projectId="p1" onNativeStatus={onNativeStatus} onFitMetrics={onFitMetrics} />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => {
			fireResize?.();
		});
		await waitForInitialSocket();
	}

	function deliver(text: string) {
		act(() => {
			lastWebSocket?.onmessage?.({ data: text } as MessageEvent);
		});
	}

	function frame(header: Record<string, unknown>, payload = ""): string {
		return `\x1b_dev3nt;${JSON.stringify({ v: 1, ...header })}\x1b\\${payload}`;
	}

	afterEach(() => {
		mockTermInstance.getViewportY.mockReset();
		mockTermInstance.getScrollbackLength.mockReset();
		mockTermInstance.viewportY = 0;
	});

	async function renderNativeWithSignal() {
		const onScrolledIntoHistory = vi.fn();
		await act(async () => {
			render(
				<I18nProvider>
					<TerminalView ptyUrl={PTY_URL} taskId="t1" projectId="p1" onScrolledIntoHistory={onScrolledIntoHistory} />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		const onScroll = (mockTermInstance.onScroll.mock.lastCall as unknown as [() => void])[0];
		return { onScrolledIntoHistory, onScroll };
	}

	it("connects without a watermark and resumes from one after a drop", async () => {
		const onNativeStatus = vi.fn();
		await renderNative(onNativeStatus);
		expect(webSockets[0].url).toBe(PTY_URL);

		deliver(frame({
			t: "attach",
			seq: 4,
			role: "writer",
			sessionId: "dev3-task-t1",
			paneId: "dev3-task-t1:0",
			hostPid: 1,
			shellPid: 2,
			resumed: false,
			reset: "fresh",
		}, "screen"));
		deliver(frame({ t: "o", seq: 9 }, "live"));

		await act(async () => {
			webSockets[0].readyState = WebSocket.CLOSED;
			webSockets[0].onclose?.({ code: 1006, reason: "network gone", wasClean: false } as CloseEvent);
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(webSockets).toHaveLength(2);
		expect(webSockets[1].url).toBe(`${PTY_URL}&since=9`);
	});

	it("reattaches an open native socket on foreground and applies its journal delta", async () => {
		await renderNative();
		deliver(frame({ t: "o", seq: 9 }, "screen before background"));
		mockTermInstance.write.mockClear();
		await act(async () => {
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(webSockets[0].close).toHaveBeenCalledOnce();
		expect(webSockets[1].url).toBe(`${PTY_URL}&since=9`);
		deliver(frame({ t: "attach", seq: 10, role: "writer", sessionId: "s", paneId: "s:0", hostPid: 1, shellPid: 2, resumed: true }, "output while hidden"));
		expect(mockTermInstance.write).toHaveBeenCalledWith("output while hidden");
		expect(mockTermInstance.write.mock.calls.some(([text]) => text.includes("\x1bc"))).toBe(false);
	});

	it("replaces the screen in one write when the server rebuilt it", async () => {
		await renderNative();
		mockTermInstance.write.mockClear();
		mockTermInstance.getViewportY.mockReturnValue(30);
		mockTermInstance.getScrollbackLength.mockReturnValue(100);

		deliver(frame({
			t: "attach",
			seq: 2,
			role: "writer",
			sessionId: "s",
			paneId: "s:0",
			hostPid: 1,
			shellPid: 2,
			resumed: false,
			reset: "pressure",
		}, "rebuilt"));

		expect(mockTermInstance.write).toHaveBeenCalledWith("\x1bcrebuilt");
		expect(mockTermInstance.scrollToLine).not.toHaveBeenCalled();

		deliver(frame({ t: "o", seq: 3 }, "more\r\n"));
		expect(mockTermInstance.scrollToLine).toHaveBeenCalledWith(30);
	});

	it("appends a resumed delta without resetting the screen", async () => {
		await renderNative();
		mockTermInstance.write.mockClear();

		deliver(frame({
			t: "attach",
			seq: 3,
			role: "writer",
			sessionId: "s",
			paneId: "s:0",
			hostPid: 1,
			shellPid: 2,
			resumed: true,
		}, "delta"));

		expect(mockTermInstance.write).toHaveBeenCalledWith("delta");
	});

	it("keeps a reader in history on the same rows while output arrives", async () => {
		await renderNative();
		mockTermInstance.getViewportY.mockReturnValueOnce(30);
		mockTermInstance.getScrollbackLength.mockReturnValueOnce(100).mockReturnValueOnce(103);

		deliver(frame({ t: "o", seq: 5 }, "a\r\nb\r\nc\r\n"));

		expect(mockTermInstance.write).toHaveBeenCalledWith("a\r\nb\r\nc\r\n");
		expect(mockTermInstance.scrollToLine).toHaveBeenCalledWith(33);
	});

	it("reports only the final history state of a held write", async () => {
		const { onScrolledIntoHistory, onScroll } = await renderNativeWithSignal();
		const term = mockTermInstance;
		term.viewportY = 30;
		onScroll();
		onScrolledIntoHistory.mockClear();
		mockTermInstance.getViewportY.mockReturnValueOnce(30);
		mockTermInstance.getScrollbackLength.mockReturnValueOnce(100).mockReturnValueOnce(101);
		mockTermInstance.write.mockImplementationOnce(() => { term.viewportY = 0; onScroll(); });
		mockTermInstance.scrollToLine.mockImplementationOnce(() => { term.viewportY = 31; onScroll(); });

		deliver(frame({ t: "o", seq: 5 }, "x\r\n"));

		expect(onScrolledIntoHistory).not.toHaveBeenCalled();
	});

	it("raises the history state when a held write ends in history and lowers it at the bottom", async () => {
		const { onScrolledIntoHistory, onScroll } = await renderNativeWithSignal();
		const term = mockTermInstance;
		term.viewportY = 30;
		mockTermInstance.getViewportY.mockReturnValueOnce(30);
		mockTermInstance.getScrollbackLength.mockReturnValueOnce(100).mockReturnValueOnce(101);
		mockTermInstance.write.mockImplementationOnce(() => { term.viewportY = 0; onScroll(); });
		mockTermInstance.scrollToLine.mockImplementationOnce(() => { term.viewportY = 31; onScroll(); });

		deliver(frame({ t: "o", seq: 5 }, "x\r\n"));
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(true);

		term.viewportY = 0;
		deliver(frame({ t: "o", seq: 6 }, "y\r\n"));
		expect(onScrolledIntoHistory).toHaveBeenLastCalledWith(false);
	});

	it("leaves a tmux stream to plain writes and keeps typing from scrolling", async () => {
		await renderNative();
		mockTermInstance.write.mockClear();
		mockTermInstance.getViewportY.mockReturnValue(30);
		mockTermInstance.getScrollbackLength.mockReturnValue(100);

		deliver("$ ls\r\n");
		(mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0]("x");

		expect(mockTermInstance.write).toHaveBeenCalledWith("$ ls\r\n");
		expect(mockTermInstance.scrollToLine).not.toHaveBeenCalled();
		expect(mockTermInstance.scrollToBottom).not.toHaveBeenCalled();
	});

	it("returns to live output on the extra-key bar and on a file drop", async () => {
		mockedUploadFileBase64.mockResolvedValue({ path: "/tmp/uploads/a.txt" } as any);
		let handle: TerminalHandle | null = null;
		await act(async () => {
			render(
				<I18nProvider>
					<TerminalView ptyUrl={PTY_URL} taskId="t1" projectId="p1" onReady={(h) => { handle = h; }} />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();

		handle!.sendInput("\r");
		expect(mockTermInstance.scrollToBottom).toHaveBeenCalledTimes(1);

		dispatchDrop(document.querySelector("[data-terminal='true']")!, [new File(["a"], "a.txt", { type: "text/plain" })]);
		await waitFor(() => expect(lastWebSocket?.send).toHaveBeenCalledWith("/tmp/uploads/a.txt "));
		expect(mockTermInstance.scrollToBottom).toHaveBeenCalledTimes(2);

		// The same upload, for files dropped beside the terminal.
		lastWebSocket!.send.mockClear();
		handle!.dropFiles([new File(["a"], "a.txt", { type: "text/plain" })]);
		await waitFor(() => expect(lastWebSocket?.send).toHaveBeenCalledWith("/tmp/uploads/a.txt "));
	});

	it("returns to live output on typing, not on a mouse report", async () => {
		await renderNative();
		const data = (mockTermInstance.onData.mock.lastCall as unknown as [(s: string) => void])[0];

		data("\x1b[<0;3;4M");
		expect(mockTermInstance.scrollToBottom).not.toHaveBeenCalled();
		data("x");
		expect(mockTermInstance.scrollToBottom).toHaveBeenCalled();
	});

	it("reports the role, and a refusal, to the surrounding UI", async () => {
		const onNativeStatus = vi.fn();
		await renderNative(onNativeStatus);

		deliver(frame({
			t: "attach",
			seq: 0,
			role: "observer",
			sessionId: "s",
			paneId: "s:0",
			hostPid: 1,
			shellPid: 2,
			resumed: true,
		}));
		expect(onNativeStatus).toHaveBeenCalledWith({ role: "observer", refused: false });

		deliver(frame({ t: "role", role: "observer", refused: true }));
		expect(onNativeStatus).toHaveBeenLastCalledWith({ role: "observer", refused: true });

		deliver(frame({ t: "role", role: "writer" }));
		expect(onNativeStatus).toHaveBeenLastCalledWith({ role: "writer", refused: false });
	});

	// An observer does not own the PTY. Reflowing the writer's bytes to its own
	// container width wraps every long line in the wrong place — the garbled
	// bottom rows a second window actually showed.
	it("renders an observer at the PTY's geometry, not its own container's", async () => {
		await renderNative();
		mockTermInstance.resize.mockClear();

		deliver(frame({
			t: "attach", seq: 1, role: "observer", sessionId: "s", paneId: "s:0",
			hostPid: 1, shellPid: 2, resumed: true, cols: 200, rows: 50,
		}));

		expect(mockTermInstance.resize).toHaveBeenCalledWith(200, 50);
	});

	it("reports the cell width, and a foreign grid while it observes", async () => {
		const renderer = mockTermInstance.renderer as { getMetrics?: () => { width: number; height: number } };
		renderer.getMetrics = () => ({ width: 8.5, height: 16 });
		const onFitMetrics = vi.fn();
		await renderNative(undefined, onFitMetrics);
		expect(onFitMetrics.mock.calls).toEqual([[{ cellWidth: 8.5, foreignGrid: false }]]);

		deliver(frame({
			t: "attach", seq: 1, role: "observer", sessionId: "s", paneId: "s:0",
			hostPid: 1, shellPid: 2, resumed: true, cols: 200, rows: 50,
		}));
		expect(onFitMetrics).toHaveBeenLastCalledWith({ cellWidth: 8.5, foreignGrid: true });

		deliver(frame({ t: "role", role: "writer" }));
		expect(onFitMetrics).toHaveBeenLastCalledWith({ cellWidth: 8.5, foreignGrid: false });
		delete renderer.getMetrics;
	});

	it("follows the writer when it reshapes the PTY mid-session", async () => {
		await renderNative();
		deliver(frame({
			t: "attach", seq: 1, role: "observer", sessionId: "s", paneId: "s:0",
			hostPid: 1, shellPid: 2, resumed: true, cols: 200, rows: 50,
		}));
		mockTermInstance.resize.mockClear();

		deliver(frame({ t: "role", role: "observer", cols: 120, rows: 30 }));

		expect(mockTermInstance.resize).toHaveBeenCalledWith(120, 30);
	});

	it("goes back to fitting its own container once it becomes the writer", async () => {
		await renderNative();
		deliver(frame({
			t: "attach", seq: 1, role: "observer", sessionId: "s", paneId: "s:0",
			hostPid: 1, shellPid: 2, resumed: true, cols: 200, rows: 50,
		}));
		fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
		mockTermInstance.resize.mockClear();

		deliver(frame({ t: "role", role: "writer", cols: 200, rows: 50 }));

		expect(mockTermInstance.resize).toHaveBeenCalledWith(80, 24);
	});

	it("keeps a writer on its own container even when told the PTY geometry", async () => {
		await renderNative();
		fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 80, rows: 24 }));
		mockTermInstance.resize.mockClear();

		deliver(frame({
			t: "attach", seq: 1, role: "writer", sessionId: "s", paneId: "s:0",
			hostPid: 1, shellPid: 2, resumed: true, cols: 200, rows: 50,
		}));

		expect(mockTermInstance.resize).not.toHaveBeenCalledWith(200, 50);
	});

	it("sends a claim through the handle so a viewer can take over", async () => {
		let handle: TerminalHandle | null = null;
		await act(async () => {
			render(
				<I18nProvider>
					<TerminalView ptyUrl={PTY_URL} taskId="t1" projectId="p1" onReady={(h) => { handle = h; }} />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => {
			fireResize?.();
		});
		await waitForInitialSocket();

		handle!.claimWriter();

		expect(lastWebSocket?.send).toHaveBeenCalledWith(`\x1b_dev3nt;${JSON.stringify({ t: "claim", v: 1 })}\x1b\\`);
	});

	it("leaves a tmux session's plain text and reconnect URL untouched", async () => {
		const onNativeStatus = vi.fn();
		await renderNative(onNativeStatus);
		mockTermInstance.write.mockClear();

		deliver("$ ls -la\r\n");

		expect(mockTermInstance.write).toHaveBeenCalledWith("$ ls -la\r\n");
		expect(onNativeStatus).not.toHaveBeenCalled();

		await act(async () => {
			webSockets[0].readyState = WebSocket.CLOSED;
			webSockets[0].onclose?.({ code: 1006, reason: "gone", wasClean: false } as CloseEvent);
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(webSockets[1].url).toBe(PTY_URL);
	});
});

describe("TerminalView – right-to-left reordering (beta flag)", () => {
	afterEach(() => {
		uninstallBidiRender(mockTermInstance.renderer);
		resetTerminalBidiForTests();
	});

	it("leaves the vendor renderer alone when the flag is off", async () => {
		syncTerminalBidiFromGlobalSettings({ experimentalTerminalBidi: false });
		await renderAndSetup();
		expect(isBidiRenderInstalled(mockTermInstance.renderer)).toBe(false);
	});

	it("installs the visual-order view when the flag is already on at mount", async () => {
		// On by default: nothing to switch on before mounting.
		await renderAndSetup();
		expect(isBidiRenderInstalled(mockTermInstance.renderer)).toBe(true);
	});

	it("installs and removes it live, repainting every row each time", async () => {
		syncTerminalBidiFromGlobalSettings({ experimentalTerminalBidi: false });
		await renderAndSetup();
		// Installing replaces the property, so use the vendor's own spy.
		const vendorRender = mockVendorRender;
		vendorRender.mockClear();

		await act(async () => {
			syncTerminalBidiFromGlobalSettings({ experimentalTerminalBidi: true });
		});
		expect(isBidiRenderInstalled(mockTermInstance.renderer)).toBe(true);
		// forceAll = true so already-printed output flips without reopening the task;
		// opacity 0 keeps the scrollbar from flashing on a forced frame.
		expect(vendorRender).toHaveBeenCalledTimes(1);
		expect(vendorRender.mock.calls[0].slice(1)).toEqual([true, 0, expect.anything(), 0]);
		// What it received is the visual-order view: `beginFrame` is the bidi view's
		// own marker. Plain identity against wasmTerm no longer separates the two —
		// the cursor-visibility gate also hands the vendor a pass-through view while
		// the terminal is unfocused, which it is in a test with no real focus.
		expect(vendorRender.mock.calls[0][0]).toHaveProperty("beginFrame");

		await act(async () => {
			syncTerminalBidiFromGlobalSettings({ experimentalTerminalBidi: false });
		});
		expect(isBidiRenderInstalled(mockTermInstance.renderer)).toBe(false);
		expect(vendorRender).toHaveBeenCalledTimes(2);
		expect(vendorRender.mock.calls[1][0]).not.toHaveProperty("beginFrame");
	});
});

describe("TerminalView – cleanup markers are durable", () => {
	it("emits both cleanup markers at a level the production logger keeps", async () => {
		vi.mocked(api.request.logRendererDiagnostic).mockClear();
		const view = render(
			<I18nProvider>
				<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
		await waitFor(() => expect(mockTermInstance.open).toHaveBeenCalled());
		view.unmount();

		const disposeLines = vi
			.mocked(api.request.logRendererDiagnostic)
			.mock.calls.map(([p]) => p)
			.filter((p) => p.tag === "terminal-dispose");
		const started = disposeLines.find((p) => p.message === "cleanup started");
		const finished = disposeLines.find((p) => p.message === "cleanup finished");
		expect(started).toBeDefined();
		expect(finished).toBeDefined();
		// debug is dropped below the prod/staging/canary minimum of info, so a marker
		// at debug would not be durable at all.
		expect(started!.level).toBe("info");
		expect(finished!.level).toBe("info");
		expect(finished!.extra).toHaveProperty("disposeMs");
	});
});

describe("TerminalView – diagnostics must never break cleanup", () => {
	it("runs every disposer even when the diagnostic sink throws synchronously", async () => {
		// The cleanup emits its "started" marker FIRST, so a synchronous throw there
		// used to abort the terminal, socket and listener teardown behind it (seq 1407).
		// Scoped to the cleanup marker: throwing for every tag would also break setup,
		// and the seam under test is the one cleanup reaches first.
		vi.mocked(api.request.logRendererDiagnostic).mockImplementation((params: { tag: string }) => {
			if (params.tag === "terminal-dispose") throw new Error("sink exploded");
			return Promise.resolve();
		});
		mockTermInstance.dispose.mockClear();

		const view = render(
			<I18nProvider>
				<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" />
			</I18nProvider>,
		);
		await waitFor(() => expect(mockTermInstance.open).toHaveBeenCalled());

		expect(() => view.unmount()).not.toThrow();

		// term.dispose() is the LAST statement in the cleanup, so reaching it proves
		// every disposer between the throwing marker and the end still ran.
		expect(mockTermInstance.dispose).toHaveBeenCalled();
	});
});

// The gate that hides a not-yet-repainted canvas in remote mode. Tests run with
// no `__electrobunWebviewId`, so `isRemote()` is true unless a test sets one.
describe("TerminalView – remote sync gate", () => {
	afterEach(() => {
		delete (window as unknown as Record<string, unknown>).__electrobunWebviewId;
	});

	it("clears the screen the previous terminal instance left behind", async () => {
		await renderAndSetup();
		// ghostty-web hands a new Terminal the old one's screen, so the reset has to
		// land at open — before any socket output can be written on top of it.
		// RIS is the first thing written, before any PTY byte can land on top of it.
		expect(mockTermInstance.write.mock.calls[0][0]).toBe("\x1bc");
	});

	it("covers the canvas until the socket delivers output", async () => {
		const view = await renderAndSetup();
		expect(view.queryByTestId("terminal-sync-gate")).not.toBeNull();

		await act(async () => {
			lastWebSocket?.onmessage?.({ data: "fresh output" } as MessageEvent);
		});

		expect(view.queryByTestId("terminal-sync-gate")).toBeNull();
	});

	it("never arms on the desktop shell, where the redraw is one frame away", async () => {
		(window as unknown as Record<string, unknown>).__electrobunWebviewId = 1;
		const view = await renderAndSetup();
		expect(view.queryByTestId("terminal-sync-gate")).toBeNull();
	});

	it("lifts itself when nothing ever repaints", async () => {
		// Fake timers before the render: the gate's deadline is scheduled during
		// mount, so a timer installed afterwards would never own it.
		vi.useFakeTimers();
		try {
			const view = await renderAndSetup();
			expect(view.queryByTestId("terminal-sync-gate")).not.toBeNull();

			// The PTY connect itself is deferred by a timer, and that socket re-arms the
			// gate — so the deadline only starts once this advance has run the connect.
			await act(async () => { await vi.advanceTimersByTimeAsync(TERMINAL_SYNC_GATE_TIMEOUT_MS); });
			await act(async () => { await vi.advanceTimersByTimeAsync(TERMINAL_SYNC_GATE_TIMEOUT_MS); });

			expect(view.queryByTestId("terminal-sync-gate")).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it("re-arms for the socket that replaces a backgrounded one", async () => {
		const view = await renderAndSetup();
		await act(async () => {
			lastWebSocket?.onmessage?.({ data: "fresh output" } as MessageEvent);
		});
		expect(view.queryByTestId("terminal-sync-gate")).toBeNull();

		// Returning to a suspended mobile tab reattaches to the screen it left, so
		// the stale-screen window opens again.
		await act(async () => {
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
			document.dispatchEvent(new Event("visibilitychange"));
		});

		expect(view.queryByTestId("terminal-sync-gate")).not.toBeNull();
	});

	it("resets the screen once per terminal, not on every reconnect", async () => {
		// The regression this guards: RIS on every socket meant a full ghostty reset
		// on each resume from background, which corrupted the shared WASM buffer and
		// killed panes from 2026-08-15 on. Leftover pixels belong to constructing a
		// Terminal — a reconnect reuses the same one and must not reset it.
		await renderAndSetup();
		const resetsAfterFirstConnect = mockTermInstance.write.mock.calls.filter((call) => call[0] === "\x1bc").length;
		expect(resetsAfterFirstConnect).toBe(1);

		await act(async () => {
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
			Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });

		expect(mockTermInstance.write.mock.calls.filter((call) => call[0] === "\x1bc").length).toBe(1);
	});

	it("lifts when the app refuses the session instead of blurring a dead canvas", async () => {
		const view = await renderAndSetup();
		await act(async () => {
			webSockets[0].readyState = WebSocket.CLOSED;
			webSockets[0].onclose?.({ code: 4001, reason: "Unknown session", wasClean: false } as CloseEvent);
		});
		expect(view.queryByTestId("terminal-sync-gate")).toBeNull();
	});
});

describe("TerminalView – PTY bytes are written without waiting for a frame", () => {
	/**
	 * The suite's global rAF stub runs callbacks inline, so a batched write and a
	 * synchronous one look identical to every other test here — which is exactly
	 * why the lost frame survived unnoticed. These tests hold rAF callbacks back so
	 * the difference is visible: with batching restored, `write` would not have been
	 * called by the time the assertion runs.
	 */
	let heldFrames: FrameRequestCallback[];

	beforeEach(() => {
		heldFrames = [];
	});

	function holdFrames() {
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			heldFrames.push(cb);
			return heldFrames.length;
		});
	}

	function releaseFrames() {
		const pending = heldFrames.splice(0);
		for (const cb of pending) cb(0);
	}

	afterEach(() => {
		vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
			cb(0);
			return 1;
		});
	});

	it("writes socket output before any animation frame has run", async () => {
		await renderAndSetup();
		mockTermInstance.write.mockClear();
		holdFrames();

		await act(async () => {
			lastWebSocket?.onmessage?.({ data: "echo me" } as MessageEvent);
		});

		expect(mockTermInstance.write).toHaveBeenCalledWith("echo me");
		releaseFrames();
	});

	it("writes each socket message on arrival instead of coalescing them into one frame", async () => {
		await renderAndSetup();
		mockTermInstance.write.mockClear();
		holdFrames();

		await act(async () => {
			lastWebSocket?.onmessage?.({ data: "one" } as MessageEvent);
			lastWebSocket?.onmessage?.({ data: "two" } as MessageEvent);
		});

		expect(mockTermInstance.write.mock.calls.map((call) => call[0])).toEqual(["one", "two"]);
		releaseFrames();
	});
});

describe("TerminalView – renderer crash recovery", () => {
	/**
	 * ghostty-web's render loop reschedules only after a successful render and is
	 * private, so one throw out of `term.resize` blanks the pane for good. These
	 * cover the only cure available from outside: rebuild the terminal.
	 */
	const REFIT_DEBOUNCE_MS = 150;

	/**
	 * TerminalView replaces the addon's `proposeDimensions` with the real
	 * scrollbar-free measurement, which needs live layout metrics and returns
	 * undefined in happy-dom — so a refit would never reach `term.resize`. Put a
	 * fixed geometry back on the very object TerminalView calls.
	 */
	function makeRefitsMeasurable() {
		const addon = fitAddonHolder.current as unknown as { proposeDimensions: () => { cols: number; rows: number } };
		addon.proposeDimensions = () => ({ cols: 80, rows: 24 });
	}

	async function settleObserver() {
		makeRefitsMeasurable();
		await act(async () => {
			fireResize?.();
			await new Promise((resolve) => setTimeout(resolve, REFIT_DEBOUNCE_MS));
		});
	}

	async function crashOnNextRefit(error: Error) {
		// A rebuilt terminal spends its first observer callback on the initial fit
		// (fitAddon.fit(), which never reaches term.resize), so spend that one first.
		await settleObserver();
		mockTermInstance.resize.mockImplementationOnce(() => {
			throw error;
		});
		await settleObserver();
	}

	it("rebuilds the terminal when a resize throws a WASM trap", async () => {
		startAutoClock();
		await renderAndSetup();
		const builtBefore = vi.mocked(Terminal).mock.calls.length;

		await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));

		expect(vi.mocked(Terminal).mock.calls.length).toBeGreaterThan(builtBefore);
	});

	it("rebuilds it for the out-of-range codepoint crash too", async () => {
		startAutoClock();
		await renderAndSetup();
		const builtBefore = vi.mocked(Terminal).mock.calls.length;

		await crashOnNextRefit(new RangeError("Arguments contain a value that is out of range of code points"));

		expect(vi.mocked(Terminal).mock.calls.length).toBeGreaterThan(builtBefore);
	});

	it("reports the crash to the backend log with the geometry it died on", async () => {
		startAutoClock();
		await renderAndSetup();
		vi.mocked(api.request.logRendererDiagnostic).mockClear();

		await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));

		const tags = vi.mocked(api.request.logRendererDiagnostic).mock.calls.map((c) => (c[0] as { tag: string }).tag);
		expect(tags).toContain("refit");
		expect(tags).toContain("terminal-recover");
	});

	it("carries the run-up to the crash, so the trigger can be read off one log line", async () => {
		startAutoClock();
		await renderAndSetup();
		vi.mocked(api.request.logRendererDiagnostic).mockClear();

		await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));

		const refit = vi
			.mocked(api.request.logRendererDiagnostic)
			.mock.calls.map((c) => c[0] as { tag: string; extra?: Record<string, unknown> })
			.find((call) => call.tag === "refit");
		// The successful resizes before the fatal one are the whole point: without them
		// "did a resize trigger it?" cannot be answered from a log file.
		expect(String(refit?.extra?.trail)).toMatch(/resize 80x24/);
		expect(refit?.extra?.cols).toBe(80);
	});

	it("reports how many panes exist and how many died, which tells one pane from the shared module", async () => {
		startAutoClock();
		await renderAndSetup();
		vi.mocked(api.request.logRendererDiagnostic).mockClear();

		await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));

		const recover = vi
			.mocked(api.request.logRendererDiagnostic)
			.mock.calls.map((c) => c[0] as { tag: string; extra?: Record<string, unknown> })
			.find((call) => call.tag === "terminal-recover");
		expect(recover?.extra?.liveTerminals).toBeGreaterThan(0);
		expect(recover?.extra?.sessionCrashes).toBeGreaterThan(0);
	});

	it("leaves a healthy terminal alone", async () => {
		startAutoClock();
		await renderAndSetup();
		const builtBefore = vi.mocked(Terminal).mock.calls.length;
		makeRefitsMeasurable();

		await act(async () => {
			fireResize?.();
			await new Promise((resolve) => setTimeout(resolve, REFIT_DEBOUNCE_MS));
		});

		expect(mockTermInstance.resize).toHaveBeenCalled();
		expect(vi.mocked(Terminal).mock.calls.length).toBe(builtBefore);
		expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
	});

	it("stops rebuilding after the budget and offers a window reload instead", async () => {
		startAutoClock();
		await renderAndSetup();

		for (let i = 0; i < 4; i++) {
			await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));
		}
		const builtAfterBudget = vi.mocked(Terminal).mock.calls.length;
		await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));

		expect(vi.mocked(toast.error)).toHaveBeenCalled();
		expect(vi.mocked(Terminal).mock.calls.length).toBe(builtAfterBudget);
	});

	it("earns the budget back after a stretch of health", async () => {
		startAutoClock();
		await renderAndSetup();
		for (let i = 0; i < 4; i++) {
			await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));
		}
		expect(vi.mocked(toast.error)).toHaveBeenCalledTimes(1);

		const realNow = Date.now;
		Date.now = () => realNow() + 10 * 60_000;
		try {
			const builtBefore = vi.mocked(Terminal).mock.calls.length;
			await crashOnNextRefit(new Error("RuntimeError: Out of bounds memory access"));
			expect(vi.mocked(Terminal).mock.calls.length).toBeGreaterThan(builtBefore);
		} finally {
			Date.now = realNow;
		}
	});
});

describe("TerminalView – the terminal is never rendered wider than the reference font", () => {
	it("hands ghostty the narrowed size, not the nominal one", async () => {
		// The rule only counts where it reaches the renderer. Asserting the helper
		// would pass even if the constructor kept reading the raw preference.
		applyTerminalFontFamily("0xProto Nerd Font Mono");
		applyTerminalFontSize(20);
		await renderAndSetup();

		const options = vi.mocked(Terminal).mock.calls[0][0] as { fontSize: number; fontFamily: string };
		expect(options.fontSize).toBeCloseTo(20 * 0.9677, 5);
		expect(options.fontFamily.startsWith("'0xProto Nerd Font Mono'")).toBe(true);
	});

	// The pairs an integer round would hand straight back. ghostty's cell is
	// `ceil(measureText("M").width)`, so a size rounded back up renders one pixel per
	// column wider than the reference — the exact harm the scale exists to prevent.
	// Any of these expressed as `Math.round` fails: 19.5 -> 20, 14.949 -> 15, 13.548 -> 14.
	it.each([
		["FiraCode Nerd Font Mono", 20, 0.975],
		["Hack Nerd Font Mono", 15, 0.9966],
		["0xProto Nerd Font Mono", 14, 0.9677],
	])("keeps the trim on %s at %ipx instead of rounding it away", async (family, size, scale) => {
		applyTerminalFontFamily(family);
		applyTerminalFontSize(size);
		await renderAndSetup();

		const options = vi.mocked(Terminal).mock.calls[0][0] as { fontSize: number };
		expect(options.fontSize).toBeCloseTo(size * scale, 5);
		expect(options.fontSize).toBeLessThan(size);
	});

	it("leaves a font that already fits at its nominal size", async () => {
		applyTerminalFontFamily("Iosevka Nerd Font Mono");
		applyTerminalFontSize(20);
		await renderAndSetup();

		const options = vi.mocked(Terminal).mock.calls[0][0] as { fontSize: number };
		expect(options.fontSize).toBe(20);
	});
});

// The selection gesture used to pop a six-second "Comment" chip over the text.
// It is gone: selecting copies, nothing else appears on top of the output.
describe("TerminalView – a selection copies and offers nothing else", () => {
	it("copies a ghostty selection without drawing anything over the terminal", async () => {
		mockedCopyTerminalSelection.mockClear();
		mockTermInstance.hasSelection.mockReturnValue(true);
		mockTermInstance.getSelection.mockReturnValue("error: ENOENT\nat open()");
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		const { container } = await renderAndSetup();
		const buttonsBefore = container.querySelectorAll("button").length;
		const terminal = document.querySelector("[data-terminal='true']")!;
		await act(async () => {
			terminal.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
			document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 200, clientY: 120 }));
		});
		await act(async () => { await Promise.resolve(); });

		expect(mockedCopyTerminalSelection).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", text: "error: ENOENT\nat open()" }));
		expect(container.querySelector("[data-testid='terminal-comment-selection']")).toBeNull();
		expect(container.querySelectorAll("button").length).toBe(buttonsBefore);
	});

	it("copies a tmux (OSC 52) selection without drawing anything over the terminal", async () => {
		const { container } = await renderAndSetup();
		const buttonsBefore = container.querySelectorAll("button").length;
		const wrapper = container.firstElementChild as HTMLElement;
		await act(async () => {
			fireEvent.mouseUp(wrapper, { clientX: 320, clientY: 240 });
			window.dispatchEvent(new CustomEvent("rpc:osc52Clipboard", { detail: { taskId: "t1", text: "selected in tmux" } }));
		});
		await act(async () => { await Promise.resolve(); });

		expect(clipboardWriteTextMock).toHaveBeenCalledWith("selected in tmux");
		expect(container.querySelector("[data-testid='terminal-comment-selection']")).toBeNull();
		expect(container.querySelectorAll("button").length).toBe(buttonsBefore);
	});
});

describe("TerminalView – Ctrl+Backspace word delete", () => {
	const ctrlKey = (key: string, ctrl = true) =>
		({ type: "keydown", key, code: key, ctrlKey: ctrl, shiftKey: false, altKey: false, metaKey: false }) as unknown as KeyboardEvent;
	const keyHandler = () => mockTermInstance.attachCustomKeyEventHandler.mock.lastCall![0] as (e: KeyboardEvent) => boolean;
	const deliver = (data: string) => act(() => { lastWebSocket?.onmessage?.({ data } as MessageEvent); });

	beforeEach(() => { mockInput.mockClear(); });

	it("sends ^W through onData on a tmux stream and leaves Ctrl+Delete to ghostty", async () => {
		await renderAndSetup();
		deliver("$ ");
		expect(keyHandler()(ctrlKey("Backspace"))).toBe(true);
		expect(keyHandler()(ctrlKey("Delete"))).toBe(false);
		expect(keyHandler()(ctrlKey("Backspace", false))).toBe(false);
		expect(mockInput.mock.calls).toEqual([["\x17", true]]);
	});

	it("leaves Ctrl+Backspace to ghostty on a native stream, where ConPTY reads ^H", async () => {
		await renderAndSetup();
		deliver(`\x1b_dev3nt;${JSON.stringify({ v: 1, t: "o", seq: 1 })}\x1b\\native output`);
		expect(keyHandler()(ctrlKey("Backspace"))).toBe(false);
		expect(mockInput).not.toHaveBeenCalled();
	});

	it("leaves Ctrl+Backspace to ghostty before the socket delivered anything", async () => {
		await renderAndSetup();
		expect(keyHandler()(ctrlKey("Backspace"))).toBe(false);
		expect(mockInput).not.toHaveBeenCalled();
	});
});

// One tmux PTY, several viewers: it follows the viewer used last
// (h0x91b/dev-3.0#2000). Every other viewer renders at that grid and takes it
// back with a click, a keystroke, focus or becoming visible.
describe("TerminalView – shared tmux size", () => {
	const ACTIVE = "\x1b]dev3viewer;active\x07";
	const HIDDEN = "\x1b]dev3viewer;hidden\x07";

	async function renderShared() {
		let result!: ReturnType<typeof render>;
		await act(async () => {
			result = render(
				<I18nProvider>
					<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => {
			fireResize?.();
		});
		await waitForInitialSocket();
		return { container: result.container.querySelector("[data-terminal]") as HTMLElement, pill: () => result.queryByText("Sized for another viewer") };
	}

	function notice(cols: number, rows: number, sizing: boolean) {
		act(() => {
			lastWebSocket?.onmessage?.({ data: `\x1b]dev3sizing;${cols};${rows};${sizing ? 1 : 0}\x07` } as MessageEvent);
		});
	}

	function sent(): string[] {
		return lastWebSocket!.send.mock.calls.map((call) => call[0] as string);
	}

	it("reports a foreign grid while it follows", async () => {
		const renderer = mockTermInstance.renderer as { getMetrics?: () => { width: number; height: number } };
		renderer.getMetrics = () => ({ width: 8, height: 16 });
		const onFitMetrics = vi.fn();
		await renderAndSetup({ onFitMetrics });

		notice(22, 40, false);
		expect(onFitMetrics).toHaveBeenLastCalledWith({ cellWidth: 8, foreignGrid: true });
		notice(100, 30, true);
		expect(onFitMetrics).toHaveBeenLastCalledWith({ cellWidth: 8, foreignGrid: false });
		delete renderer.getMetrics;
	});

	it("never asks for more columns than its cap, whichever path reports the size", async () => {
		// 800 px of 4 px cells: 200 columns uncapped.
		const terminal = mockTermInstance as typeof mockTermInstance & { element?: HTMLElement };
		const renderer = mockTermInstance.renderer as { getMetrics?: () => { width: number; height: number } };
		terminal.element = document.createElement("div");
		renderer.getMetrics = () => ({ width: 4, height: 16 });
		const view = (maxColumns?: number) => (
			<I18nProvider><TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" maxColumns={maxColumns} /></I18nProvider>
		);
		const result = await renderAndSetup({ maxColumns: 130 });
		// The stubbed addon is never activated; the real measuring reads the terminal off it.
		Object.assign(fitAddonHolder.current!, { _terminal: terminal });
		const reported = () => sent().filter((data) => data.startsWith("\x1b]resize;")).map((data) => Number(data.split(";")[1]));

		act(() => { lastWebSocket!.onopen?.(new Event("open")); });
		notice(250, 40, false);
		Object.defineProperty(document, "hidden", { configurable: true, value: false });
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		act(() => { window.dispatchEvent(new CustomEvent("rpc:terminalHardReset")); });

		expect(reported().length).toBeGreaterThanOrEqual(4);
		expect(Math.max(...reported())).toBe(130);

		// A follower's box does not change with the cap, so the change itself re-reports.
		lastWebSocket!.send.mockClear();
		act(() => result.rerender(view(undefined)));
		expect(reported()).toEqual([200]);
		delete terminal.element;
		delete renderer.getMetrics;
	});

	it.each([
		["zoom", () => window.dispatchEvent(new CustomEvent(ZOOM_CHANGED_EVENT, { detail: 1.5 }))],
		["font", () => applyTerminalFontSize(18)],
	])("on a %s change reports the new cell before it measures the box", async (_what, change) => {
		const renderer = mockTermInstance.renderer as { getMetrics?: () => { width: number; height: number } };
		let cell = 8;
		renderer.getMetrics = () => ({ width: cell, height: 16 });
		const onFitMetrics = vi.fn();
		await renderAndSetup({ onFitMetrics });
		const frames: FrameRequestCallback[] = [];
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
		try {
			onFitMetrics.mockClear();
			mockTermInstance.resize.mockClear();
			fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 100, rows: 30 }));
			cell = 12;
			await act(async () => { change(); });

			expect(onFitMetrics).toHaveBeenCalledWith({ cellWidth: 12, foreignGrid: false });
			expect(mockTermInstance.resize).not.toHaveBeenCalled();
			act(() => { while (frames.length) frames.shift()!(0); });
			expect(mockTermInstance.resize).toHaveBeenCalled();
		} finally {
			vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
				callback(0);
				return 1;
			});
			delete renderer.getMetrics;
			applyTerminalFontSize(DEFAULT_TERMINAL_FONT_SIZE);
		}
	});

	it("renders at the shared grid while sized elsewhere, and keeps reporting its own viewport", async () => {
		const { pill } = await renderShared();
		fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 100, rows: 30 }));
		mockTermInstance.resize.mockClear();
		lastWebSocket!.send.mockClear();

		notice(22, 40, false);

		expect(pill()).toBeInTheDocument();
		expect(mockTermInstance.resize).toHaveBeenCalledWith(22, 40);
		expect(sent()).toContain("\x1b]resize;100;30\x07");
		expect(sent()).not.toContain("\x1b]resize;22;40\x07");
	});

	// tmux's redraw at the new size follows the notice on the same socket; a fit
	// deferred to a later frame let that redraw land on the old grid (browser QA).
	it("re-fits at once on a notice, before any later frame", async () => {
		const { pill } = await renderShared();
		vi.stubGlobal("requestAnimationFrame", () => 1);
		try {
			mockTermInstance.resize.mockClear();
			notice(22, 40, false);
			expect(mockTermInstance.resize).toHaveBeenLastCalledWith(22, 40);

			fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 100, rows: 30 }));
			notice(100, 30, true);
			expect(mockTermInstance.resize).toHaveBeenLastCalledWith(100, 30);
			expect(pill()).not.toBeInTheDocument();
		} finally {
			vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
				cb(0);
				return 1;
			});
		}
	});

	it("never reports the shared grid it follows as its own size", async () => {
		await renderShared();
		notice(22, 40, false);
		lastWebSocket!.send.mockClear();

		const onResize = (mockTermInstance.onResize.mock.calls[0] as unknown[])[0] as (size: { cols: number; rows: number }) => void;
		onResize({ cols: 22, rows: 40 });

		expect(sent()).toEqual([]);
	});

	it("goes back to fitting its own container once it is the one sized for", async () => {
		const { pill } = await renderShared();
		notice(22, 40, false);
		fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 100, rows: 30 }));
		mockTermInstance.resize.mockClear();

		notice(100, 30, true);

		expect(pill()).not.toBeInTheDocument();
		expect(mockTermInstance.resize).toHaveBeenCalledWith(100, 30);
	});

	it("takes the size back on a click or keystroke only while another viewer has it", async () => {
		const { container } = await renderShared();
		notice(100, 30, true);
		lastWebSocket!.send.mockClear();
		fireEvent.pointerDown(container);
		fireEvent.keyDown(container, { key: "a" });
		expect(sent()).not.toContain(ACTIVE);

		notice(22, 40, false);
		fireEvent.pointerDown(container);
		expect(sent()).toContain(ACTIVE);
	});

	// The whole pill is the button: a phone tap on its label must take the size too.
	it("takes the size from anywhere on the pill, and from composer input", async () => {
		let handle: TerminalHandle | null = null;
		let result!: ReturnType<typeof render>;
		await act(async () => {
			result = render(
				<I18nProvider>
					<TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" onReady={(h) => { handle = h; }} />
				</I18nProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => {
			fireResize?.();
		});
		await waitForInitialSocket();
		notice(22, 40, false);
		lastWebSocket!.send.mockClear();
		fireEvent.click(result.getByText("Sized for another viewer"));
		expect(sent()).toEqual([ACTIVE]);

		lastWebSocket!.send.mockClear();
		fireEvent.click(result.getByRole("button", { name: /Fit here/ }));
		expect(sent()).toEqual([ACTIVE]);

		lastWebSocket!.send.mockClear();
		handle!.sendInput("x");
		expect(sent()).toEqual([ACTIVE, "x"]);
	});

	it("reports going hidden and coming back", async () => {
		await renderShared();
		lastWebSocket!.send.mockClear();

		Object.defineProperty(document, "hidden", { configurable: true, value: true });
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(sent()).toContain(HIDDEN);

		Object.defineProperty(document, "hidden", { configurable: true, value: false });
		act(() => { document.dispatchEvent(new Event("visibilitychange")); });
		expect(sent()).toContain(ACTIVE);
	});

	// A zoom (or terminal-font) change resizes the canvas without touching the
	// container, so nothing else reports the new viewport: a follower must still
	// render at the shared grid AND tell the server its own size, or taking over
	// afterwards applies the pre-zoom geometry.
	it("still reports its own viewport when zoom changes while sized elsewhere", async () => {
		await renderShared();
		notice(22, 40, false);
		fitAddonHolder.current!.proposeDimensions = vi.fn(() => ({ cols: 90, rows: 28 }));
		mockTermInstance.resize.mockClear();
		lastWebSocket!.send.mockClear();

		act(() => { window.dispatchEvent(new CustomEvent("dev3-zoom-changed", { detail: 1.25 })); });

		expect(sent()).toContain("\x1b]resize;90;28\x07");
		expect(mockTermInstance.resize).toHaveBeenCalledWith(22, 40);
	});

	it("claims the size on connect only when the user is looking at it", async () => {
		const hasFocus = vi.spyOn(document, "hasFocus");
		try {
			hasFocus.mockReturnValue(false);
			await renderShared();
			act(() => { lastWebSocket!.onopen?.(new Event("open")); });
			expect(sent()).not.toContain(ACTIVE);

			hasFocus.mockReturnValue(true);
			act(() => { lastWebSocket!.onopen?.(new Event("open")); });
			expect(sent()).toContain(ACTIVE);
		} finally {
			hasFocus.mockRestore();
		}
	});
});

describe("TerminalView – ⌘F search target", () => {
	async function renderTerminal(native: boolean) {
		await act(async () => {
			render(<I18nProvider><TerminalView ptyUrl="ws://localhost:1234" taskId="t1" projectId="p1" native={native} /></I18nProvider>);
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
	}

	async function pressSearchShortcut() {
		const target = focusInsideTerminal();
		await act(async () => {
			window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyF", metaKey: true, bubbles: true }));
		});
		target.remove();
	}

	beforeEach(() => {
		localStorage.clear();
		fakeMacPlatform();
		lastWebSocket = null;
		searchBarProps.last = null;
	});

	afterEach(() => {
		Object.defineProperty(globalThis, "navigator", { value: realNavigator, writable: true, configurable: true });
	});

	it("hands the ghostty terminal to the bar on a native task, before any stream frame", async () => {
		await renderTerminal(true);
		await pressSearchShortcut();
		expect(searchBarProps.last?.term).toBe(mockTermInstance);
	});

	it("leaves the bar on tmux copy-mode for a tmux task", async () => {
		await renderTerminal(false);
		await pressSearchShortcut();
		expect(searchBarProps.last).not.toBeNull();
		expect(searchBarProps.last?.term).toBeUndefined();
	});

	it("gives a native terminal a long scrollback and leaves tmux on the default", async () => {
		const { Terminal } = await import("ghostty-web");
		vi.mocked(Terminal).mockClear();
		await renderTerminal(true);
		expect(vi.mocked(Terminal).mock.calls[0][0]).toMatchObject({ scrollback: 50_000_000 });
		cleanup();
		lastWebSocket = null;
		vi.mocked(Terminal).mockClear();
		await renderTerminal(false);
		expect(vi.mocked(Terminal).mock.calls[0][0]).not.toHaveProperty("scrollback");
	});

	it("keeps the search highlight across agent writes on a mouse-tracking screen, and clears stale selections otherwise", async () => {
		const clearSelection = vi.fn();
		Object.assign(mockTermInstance, { clearSelection });
		mockTermInstance.hasMouseTracking.mockReturnValue(true);
		mockTermInstance.hasSelection.mockReturnValue(true);
		try {
			await renderTerminal(true);
			await pressSearchShortcut();
			const write = () => act(() => { lastWebSocket?.onmessage?.({ data: "spinner" } as MessageEvent); });
			(searchBarProps.last as unknown as { onHighlightChange: (on: boolean) => void }).onHighlightChange(true);
			clearSelection.mockClear();
			write();
			expect(clearSelection).not.toHaveBeenCalled();
			(searchBarProps.last as unknown as { onHighlightChange: (on: boolean) => void }).onHighlightChange(false);
			write();
			expect(clearSelection).toHaveBeenCalled();
		} finally {
			Reflect.deleteProperty(mockTermInstance, "clearSelection");
			mockTermInstance.hasMouseTracking.mockReturnValue(false);
			mockTermInstance.hasSelection.mockReturnValue(false);
		}
	});

	it("follows a recreated terminal while the bar stays open", async () => {
		const { Terminal } = await import("ghostty-web");
		const tree = (ptyUrl: string) => (
			<I18nProvider><TerminalView ptyUrl={ptyUrl} taskId="t1" projectId="p1" native /></I18nProvider>
		);
		let view!: ReturnType<typeof render>;
		await act(async () => {
			view = render(tree("ws://localhost:1234"));
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitForInitialSocket();
		await pressSearchShortcut();
		expect(searchBarProps.last?.term).toBe(mockTermInstance);

		const replacement = { ...mockTermInstance };
		vi.mocked(Terminal).mockImplementationOnce(function MockReplacement() { return replacement as never; });
		await act(async () => {
			view.rerender(tree("ws://localhost:5678"));
			await Promise.resolve();
			await Promise.resolve();
		});
		await act(async () => { fireResize?.(); });
		await waitFor(() => expect(searchBarProps.last?.term).toBe(replacement));
	});
});
