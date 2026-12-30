/**
 * TaskTerminal — native multi-pane rendering (seq 1311, PR3).
 *
 * Verifies:
 *  1. tmux task → exactly ONE TerminalView, unchanged tmux control set.
 *  2. Native task with 2 panes → two TerminalViews with stable keys.
 *  3. Native task with 6 panes → six TerminalViews with stable keys.
 *  4. TerminalViews keep their keys (no remount) when a sibling splits.
 *  5. TerminalViews keep their keys when a layout preset changes.
 *  6. Focus/zoom stay client-local (no server write-back).
 *  7. Layout button disabled at 1 pane; newWindow absent on native.
 *  8. Pane-exited state renders the "pane exited" box + close button.
 *  9. No MobileWindowCarousel for native tasks.
 * 10. MobilePaneCarousel used for native on narrow viewport.
 */

import type { ComponentProps } from "react";
import { render, screen, waitFor, fireEvent, act, within } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Task, Project } from "../../../shared/types";
import type { TaskPaneState } from "../../../shared/task-panes";
import { createSplitTree, serializeSplitTree, splitPane } from "../../../shared/split-tree";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";

// ── Mocks ────────────────────────────────────────────────────────────────────

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getPtyUrl: vi.fn(),
			getPanePtyUrl: vi.fn(),
			taskPaneState: vi.fn(),
			taskPaneAction: vi.fn(),
			tmuxNewWindow: vi.fn(),
			checkWorktreeState: vi.fn(),
		},
	},
	isElectrobun: false,
}));

// TerminalView is a complex WebSocket component; stub it to a simple <div>.
// The scroll signal and the handle are captured per pty-url (one per pane) so a
// test can raise "scrolled up" on one pane and assert on another.
const paneScrollSignals = new Map<string, (scrolledUp: boolean) => void>();
const paneScrollToBottom = new Map<string, ReturnType<typeof vi.fn>>();
const paneSessionLost = new Map<string, () => void>();

vi.mock("../../TerminalView", () => ({
	default: ({ ptyUrl, onReady, onScrolledIntoHistory, onSessionLost }: {
		ptyUrl: string;
		onReady?: (handle: unknown) => void;
		onScrolledIntoHistory?: (scrolledUp: boolean) => void;
		onSessionLost?: () => void;
	}) => {
		if (onSessionLost) paneSessionLost.set(ptyUrl, onSessionLost);
		if (onScrolledIntoHistory) paneScrollSignals.set(ptyUrl, onScrolledIntoHistory);
		if (onReady && !paneScrollToBottom.has(ptyUrl)) {
			const scrollToBottom = vi.fn();
			paneScrollToBottom.set(ptyUrl, scrollToBottom);
			setTimeout(() => onReady({
				sendInput: vi.fn(), paste: vi.fn(), submit: vi.fn(),
				focus: vi.fn(), blur: vi.fn(), claimWriter: vi.fn(), scrollToBottom,
			}), 0);
		}
		return <div data-terminal data-testid="terminal-view" data-pty-url={ptyUrl} />;
	},
}));

// Other complex sub-components
vi.mock("../TaskHeader", () => ({ default: () => <div data-testid="task-info-panel" /> }));
vi.mock("../NativeViewerBar", () => ({ default: () => null }));
vi.mock("../MobilePaneCarousel", () => ({
	default: ({ children }: { children: React.ReactNode }) => (
		<div data-testid="mobile-pane-carousel">{children}</div>
	),
}));
vi.mock("../MobileWindowCarousel", () => ({
	default: ({ children }: { children: React.ReactNode }) => (
		<div data-testid="mobile-window-carousel">{children}</div>
	),
}));
vi.mock("../PaneZoomBadge", () => ({ default: () => null }));
vi.mock("../ClosePanePicker", () => ({ default: () => null }));
vi.mock("../TaskPreparingView", () => ({ default: () => null }));
vi.mock("../TerminalComposer", () => ({ default: () => null }));

let mockNarrow = false;
vi.mock("../../hooks/useNarrowViewport", () => ({
	useNarrowViewport: () => mockNarrow,
}));

// ── Fixtures ──────────────────────────────────────────────────────────────────

const TASK_ID = "aaaa-0001";
const PROJECT_ID = "proj-1";

const TMUX_TASK: Task = {
	id: TASK_ID,
	projectId: PROJECT_ID,
	title: "Tmux task",
	status: "in-progress",
	worktreePath: "/tmp/wt",
	createdAt: 0,
	// no terminalBackend → tmux
} as unknown as Task;

const NATIVE_TASK: Task = {
	...TMUX_TASK,
	terminalBackend: "native",
} as unknown as Task;

const PROJECT: Project = {
	id: PROJECT_ID,
	name: "Test project",
	path: "/tmp/proj",
} as unknown as Project;

function makeNativePaneState(paneIds: string[], alivePanes?: Set<string>): TaskPaneState {
	let tree = createSplitTree(); // starts with pane-1
	for (let i = 1; i < paneIds.length; i++) {
		tree = splitPane(tree, paneIds[i - 1], "horizontal");
	}
	return {
		backend: "native",
		panes: paneIds.map((paneId, i) => ({
			paneId,
			index: i,
			label: "",
			active: i === 0,
			zoomed: false,
			alive: alivePanes ? alivePanes.has(paneId) : true,
			rect: { x: i / paneIds.length, y: 0, width: 1 / paneIds.length, height: 1 },
		})),
		activePaneId: paneIds[0] ?? null,
		zoomedPaneId: null,
		layout: serializeSplitTree(tree),
		layoutPreset: null,
		capabilities: paneIds.length > 1
			? ["split", "zoom", "close", "focus", "focusDirection", "layoutPreset", "layoutCycle"]
			: ["split", "zoom", "close"],
	};
}

import TaskTerminal from "../TaskTerminal";

function renderTaskTerminal(task: Task, narrow = false, props: Partial<ComponentProps<typeof TaskTerminal>> = {}) {
	mockNarrow = narrow;
	return render(
		<I18nProvider>
			<TaskTerminal
				projectId={PROJECT_ID}
				taskId={TASK_ID}
				tasks={[task]}
				projects={[PROJECT]}
				navigate={vi.fn()}
				dispatch={vi.fn()}
				{...props}
			/>
		</I18nProvider>,
	);
}

// ── Setup ────────────────────────────────────────────────────────────────────

beforeEach(() => {
	mockNarrow = false;
	// Per-pane stubs are module-level: a stale entry makes the mock skip onReady
	// for a pty-url an earlier test already used, so the handle never arrives.
	paneScrollSignals.clear();
	paneScrollToBottom.clear();
	paneSessionLost.clear();
	vi.mocked(api.request.getPtyUrl).mockReset();
	vi.mocked(api.request.getPanePtyUrl).mockReset();
	vi.mocked(api.request.taskPaneState).mockReset();
	vi.mocked(api.request.taskPaneAction).mockReset();
	vi.mocked(api.request.tmuxNewWindow).mockReset();
	vi.mocked(api.request.checkWorktreeState).mockReset();

	// Default PTY URL for tmux tasks
	vi.mocked(api.request.getPtyUrl).mockResolvedValue({ url: `ws://localhost:9999?session=${TASK_ID}` });
	// Default pane PTY URLs for native tasks
	vi.mocked(api.request.getPanePtyUrl).mockImplementation(({ paneId }) =>
		Promise.resolve({ url: `ws://localhost:9999?session=${TASK_ID}~${paneId}` }),
	);
	vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
	vi.mocked(api.request.taskPaneAction).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("TaskTerminal (tmux path)", () => {
	it("calls getPtyUrl (not getPanePtyUrl) for tmux task", async () => {
		renderTaskTerminal(TMUX_TASK);
		await waitFor(() => expect(api.request.getPtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID }));
		expect(api.request.getPanePtyUrl).not.toHaveBeenCalled();
	});
});

describe("TaskTerminal clipboard fallback", () => {
	let writeText: ReturnType<typeof vi.fn>;
	let originalClipboard: PropertyDescriptor | undefined;
	let pageFocus: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		pageFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
		writeText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
		originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
		Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
	});

	afterEach(() => {
		pageFocus.mockRestore();
		if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
		else Reflect.deleteProperty(navigator, "clipboard");
	});

	async function receiveCopy(text: string) {
		await act(async () => {
			window.dispatchEvent(new CustomEvent("rpc:osc52Clipboard", { detail: { taskId: TASK_ID, text } }));
		});
	}

	it("offers one copy for a split task and copies the text shown to the user", async () => {
		renderTaskTerminal(NATIVE_TASK);
		const [firstPane] = await screen.findAllByTestId("terminal-view");
		await waitFor(() => expect(screen.getAllByTestId("terminal-view")).toHaveLength(2));
		fireEvent.keyDown(firstPane, { key: "Enter" });

		const original = "😀" + "\n".repeat(300) + "second line";
		await receiveCopy(original);
		const [sheet] = screen.getAllByRole("dialog");
		expect(screen.getAllByRole("dialog")).toHaveLength(1);
		expect(writeText).toHaveBeenCalledTimes(1);
		expect(within(sheet).getByText("Characters 312 · Lines 301")).toBeVisible();
		expect(within(sheet).getByText("Preview shortened. Copy includes the full text.")).toBeVisible();
		expect(within(sheet).queryByText("second line")).not.toBeInTheDocument();
		await receiveCopy("a later payload");

		writeText.mockResolvedValueOnce(undefined);
		await act(async () => {
			fireEvent.click(within(sheet).getByRole("button", { name: "Copy" }));
		});
		expect(writeText).toHaveBeenLastCalledWith(original);
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("leaves desktop clipboard writes to the app host", async () => {
		Object.defineProperty(window, "__electrobunWebviewId", { configurable: true, value: 1 });
		try {
			renderTaskTerminal(TMUX_TASK);
			fireEvent.keyDown(await screen.findByTestId("terminal-view"), { key: "Enter" });
			await receiveCopy("desktop clipboard");
			expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		} finally {
			Reflect.deleteProperty(window, "__electrobunWebviewId");
		}
	});

	it("keeps hidden task terminals and unattended browsers free of clipboard offers", async () => {
		const hidden = renderTaskTerminal(TMUX_TASK, false, { background: true });
		fireEvent.keyDown(await screen.findByTestId("terminal-view"), { key: "Enter" });
		await receiveCopy("hidden terminal");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		hidden.unmount();

		renderTaskTerminal(TMUX_TASK);
		const terminal = await screen.findByTestId("terminal-view");
		await receiveCopy("copy in another browser");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

		fireEvent.keyDown(terminal, { key: "Enter" });
		pageFocus.mockReturnValue(false);
		await receiveCopy("unfocused browser");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
	});

	it("keeps a dismissed payload closed while still offering a different copy", async () => {
		renderTaskTerminal(TMUX_TASK);
		fireEvent.keyDown(await screen.findByTestId("terminal-view"), { key: "Enter" });
		await receiveCopy("dismissed text");
		expect(screen.getByRole("dialog")).toBeVisible();
		fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		await receiveCopy("dismissed text");
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

		await receiveCopy("fresh text");
		expect(within(screen.getByRole("dialog")).getByText("fresh text")).toBeVisible();
	});

	it("offers a dismissed text again once the user acts, a tap on the phone's key bar included", async () => {
		const touch = vi.spyOn(navigator, "maxTouchPoints", "get").mockReturnValue(5);
		const pointer = vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query === "(pointer: coarse)", media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as unknown as MediaQueryList);
		renderTaskTerminal(TMUX_TASK);
		fireEvent.pointerDown(await screen.findByRole("button", { name: "Enter" }));
		await receiveCopy("copied twice");
		fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));

		fireEvent.pointerDown(screen.getByRole("button", { name: "Enter" }));
		await receiveCopy("copied twice");
		expect(within(screen.getByRole("dialog")).getByText("copied twice")).toBeVisible();
		touch.mockRestore();
		pointer.mockRestore();
	});
});

describe("TaskTerminal (native multi-pane)", () => {
	it("calls getPanePtyUrl for each native pane", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => {
			expect(api.request.getPanePtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID, paneId: "pane-1" });
			expect(api.request.getPanePtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID, paneId: "pane-2" });
		});
	});

	it("reconnects a restarted native pane even when the old socket marked the reused pane id gone", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1"]));
		renderTaskTerminal(NATIVE_TASK);
		const oldTerminal = await screen.findByTestId("terminal-view");
		const url = oldTerminal.getAttribute("data-pty-url")!;
		act(() => paneSessionLost.get(url)!());
		expect(screen.getByText("Pane exited")).toBeInTheDocument();

		act(() => window.dispatchEvent(new CustomEvent("rpc:taskTerminalResumed", { detail: { taskId: TASK_ID } })));

		const newTerminal = await screen.findByTestId("terminal-view");
		expect(newTerminal).not.toBe(oldTerminal);
		expect(newTerminal).toHaveAttribute("data-pty-url", url);
		expect(screen.queryByText("Pane exited")).not.toBeInTheDocument();
		expect(api.request.getPanePtyUrl).toHaveBeenCalledTimes(2);
	});
});

// A native session that is GONE (host killed, crashed, or never started) answers
// with zero panes. Before seq 1465 the canvas read that as "not loaded yet" and
// span on "Connecting..." with no timeout — see decision
// native-empty-pane-set-is-not-loading.
describe("TaskTerminal (native session gone)", () => {
	const ABSENT: TaskPaneState = {
		backend: "native",
		panes: [],
		activePaneId: null,
		zoomedPaneId: null,
		layout: null,
		layoutPreset: null,
		capabilities: ["split"],
		sessionAbsent: true,
	};

	it("keeps waiting on a single absent read, so a session still being created never flashes as dead", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		renderTaskTerminal(NATIVE_TASK);

		await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalledTimes(1));
		expect(screen.queryByTestId("terminal-host-gone-screen")).toBeNull();
		expect(screen.getByText("Connecting...")).toBeInTheDocument();
	});

	it("restart relaunches the session and repaints the panes", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		vi.mocked(api.request.getPtyUrl).mockResolvedValue({ url: `ws://localhost:9999?session=${TASK_ID}` });
		renderTaskTerminal(NATIVE_TASK);

		await waitFor(
			() => expect(screen.getByTestId("terminal-host-gone-screen")).toBeInTheDocument(),
			{ timeout: 6000 },
		);

		// The relaunched session is what the next pane read finds.
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1"]));
		fireEvent.click(screen.getByRole("button", { name: "Restart terminal" }));

		await waitFor(() => expect(api.request.getPtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID, resume: true }));
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(1));
		expect(screen.queryByTestId("terminal-host-gone-screen")).toBeNull();
	});

	it("hands over to the recovery screen when the server offers a stored session", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		vi.mocked(api.request.getPtyUrl).mockResolvedValue({
			recoverable: true,
			sessionState: { panes: [{ sessionId: "s1" }] },
		} as unknown as { url: string });
		renderTaskTerminal(NATIVE_TASK);

		await waitFor(
			() => expect(screen.getByTestId("terminal-host-gone-screen")).toBeInTheDocument(),
			{ timeout: 6000 },
		);
		fireEvent.click(screen.getByRole("button", { name: "Restart terminal" }));

		await waitFor(() => expect(screen.getByTestId("terminal-recovery-screen")).toBeInTheDocument());
	});
});
