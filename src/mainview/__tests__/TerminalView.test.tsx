import userEvent from "@testing-library/user-event";
import { startAutoClock } from "../../../test-auto-clock";
import type { ComponentProps } from "react";
import { render, act, waitFor, screen, fireEvent, within } from "@testing-library/react";
import TerminalView, { type TerminalHandle, TERMINAL_SYNC_GATE_TIMEOUT_MS, _setRefitDebounceForTests, buildCursorMoveSequence, normalizePastedText } from "../TerminalView";
import { I18nProvider } from "../i18n";
import { api } from "../rpc";
import { Terminal } from "ghostty-web";
import { toast } from "../toast";
import type { NativeStreamRole } from "../../shared/native-terminal-stream";
import { resetTerminalBidiForTests } from "../terminal-bidi/flag";
import { uninstallBidiRender } from "../terminal-bidi/proxy";

// ── Hoisted mocks (must be before vi.mock factories) ─────────────────────────

const {
	mockFocus,
	mockInput,
	mockPaste,
	mockTermInstance,
	mockBufferActive,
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
	overlayScaleUp: () => 1,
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
});

// ── Tests ─────────────────────────────────────────────────────────────────────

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

	it("offers a tap-to-copy sheet when the write is refused", async () => {
		clipboardWriteTextMock.mockRejectedValueOnce(new Error("NotAllowedError"));
		await renderAndSetup();

		await act(async () => {
			window.dispatchEvent(
				new CustomEvent("rpc:osc52Clipboard", {
					detail: { taskId: "t1", text: "refused payload", len: 15 },
				}),
			);
		});
		const sheet = screen.getByTestId("terminal-copy-sheet");
		expect(sheet).toHaveTextContent("refused payload");

		await act(async () => {
			fireEvent.click(within(sheet).getByRole("button", { name: "Copy" }));
		});

		expect(clipboardWriteTextMock).toHaveBeenLastCalledWith("refused payload");
		expect(screen.queryByTestId("terminal-copy-sheet")).toBeNull();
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

	afterEach(() => {
		mockTermInstance.hasMouseTracking.mockReturnValue(false);
		vi.useRealTimers();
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
});

// ── Terminal disposal safety ──────────────────────────────────────────────────

describe("TerminalView – disposal safety (no 'Terminal has been disposed' errors)", () => {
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
});

describe("normalizePastedText", () => {
	it("handles mixed and trailing newlines", () => {
		expect(normalizePastedText("a\r\nb\nc\r")).toBe("a\rb\rc\r");
	});
});

// ── buildResizeDance — pins the nudge axis (decision 041) ────────────────────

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
});

// ── buildCursorMoveSequence — Alt/Option-click cursor move (horizontal only) ──

describe("buildCursorMoveSequence", () => {
	it("is a no-op for any cross-row click (vertical = shell history, not motion)", () => {
		// Same column, different row — must NOT emit history-walking up/down arrows.
		expect(buildCursorMoveSequence(8, 5, 8, 9)).toBe("");
		// Different column AND row — still skipped (ambiguous pane / wrap).
		expect(buildCursorMoveSequence(8, 5, 30, 6)).toBe("");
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
});

// One tmux PTY, several viewers: it follows the viewer used last
// (h0x91b/dev-3.0#2000). Every other viewer renders at that grid and takes it
// back with a click, a keystroke, focus or becoming visible.
describe("TerminalView – shared tmux size", () => {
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

	it("never reports the shared grid it follows as its own size", async () => {
		await renderShared();
		notice(22, 40, false);
		lastWebSocket!.send.mockClear();

		const onResize = (mockTermInstance.onResize.mock.calls[0] as unknown[])[0] as (size: { cols: number; rows: number }) => void;
		onResize({ cols: 22, rows: 40 });

		expect(sent()).toEqual([]);
	});
});

