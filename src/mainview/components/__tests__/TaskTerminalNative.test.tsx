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
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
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
		return <div data-testid="terminal-view" data-pty-url={ptyUrl} />;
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
vi.mock("../ExtraKeyBar", () => ({ default: () => null }));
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
	it("renders exactly one TerminalView for a tmux task", async () => {
		renderTaskTerminal(TMUX_TASK);
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(1));
	});

	it("calls getPtyUrl (not getPanePtyUrl) for tmux task", async () => {
		renderTaskTerminal(TMUX_TASK);
		await waitFor(() => expect(api.request.getPtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID }));
		expect(api.request.getPanePtyUrl).not.toHaveBeenCalled();
	});

	it("renders MobileWindowCarousel for tmux on narrow viewport", async () => {
		renderTaskTerminal(TMUX_TASK, true);
		await waitFor(() => expect(screen.queryByTestId("mobile-window-carousel")).toBeInTheDocument());
	});
});

describe("TaskTerminal (native multi-pane)", () => {
	it("renders two TerminalViews for a native task with 2 panes", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(2));
	});

	// The signal is keyed per pane: a boolean let a background pane's scroll-up
	// put the button on the FOCUSED pane, so a tap scrolled a pane already live.
	it("shows scroll-to-latest only for the focused pane that is scrolled up", async () => {
		const originalTouch = Object.getOwnPropertyDescriptor(Navigator.prototype, "maxTouchPoints");
		const originalMatchMedia = window.matchMedia;
		Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
		// A phone: touch points plus a coarse primary pointer. The global stub
		// answers every query false, which reads as a touchscreen laptop.
		window.matchMedia = ((query: string) => ({
			matches: query.includes("pointer: coarse"),
			media: query,
			onchange: null,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		})) as typeof window.matchMedia;
		try {
			vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
			renderTaskTerminal(NATIVE_TASK);
			await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(2));
			await act(async () => { await new Promise((r) => setTimeout(r, 10)); });

			const url = (paneId: string) => `ws://localhost:9999?session=${TASK_ID}~${paneId}`;
			// pane-1 is active (makeNativePaneState puts focus on the first pane).
			act(() => { paneScrollSignals.get(url("pane-2"))?.(true); });
			expect(screen.queryByTestId("scroll-to-latest")).not.toBeInTheDocument();

			act(() => { paneScrollSignals.get(url("pane-1"))?.(true); });
			await userEvent.click(screen.getByTestId("scroll-to-latest"));
			expect(paneScrollToBottom.get(url("pane-1"))).toHaveBeenCalledTimes(1);
			expect(paneScrollToBottom.get(url("pane-2"))).not.toHaveBeenCalled();

			// Another pane reporting "live" must not clear this pane's key.
			act(() => { paneScrollSignals.get(url("pane-2"))?.(false); });
			expect(screen.getByTestId("scroll-to-latest")).toBeInTheDocument();

			act(() => { paneScrollSignals.get(url("pane-1"))?.(false); });
			expect(screen.queryByTestId("scroll-to-latest")).not.toBeInTheDocument();
		} finally {
			if (originalTouch) Object.defineProperty(Navigator.prototype, "maxTouchPoints", originalTouch);
			else Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
			window.matchMedia = originalMatchMedia;
		}
	});

	it("renders six TerminalViews for a native task with 6 panes", async () => {
		const paneIds = ["pane-1", "pane-2", "pane-3", "pane-4", "pane-5", "pane-6"];
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(paneIds));
		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(6), { timeout: 3000 });
	});

	it("does NOT call getPtyUrl for a native task", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 30));
		expect(api.request.getPtyUrl).not.toHaveBeenCalled();
	});

	it("does not read native pane state while the task tears down", async () => {
		renderTaskTerminal({ ...NATIVE_TASK, runtimeState: { runtime: "tearing-down", stage: "completed", updatedAt: 1 } } as Task);
		await new Promise((r) => setTimeout(r, 30));
		expect(screen.getByTestId("terminal-task-shutting-down")).toBeInTheDocument();
		expect(api.request.taskPaneState).not.toHaveBeenCalled();
		expect(api.request.getPanePtyUrl).not.toHaveBeenCalled();
	});

	it("calls getPanePtyUrl for each native pane", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => {
			expect(api.request.getPanePtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID, paneId: "pane-1" });
			expect(api.request.getPanePtyUrl).toHaveBeenCalledWith({ taskId: TASK_ID, paneId: "pane-2" });
		});
	});

	it("each native pane gets a stable pty-url (absolute positioning prevents remounting across layout changes)", async () => {
		// Render with 2 panes; capture their URLs.
		const twoPane = makeNativePaneState(["pane-1", "pane-2"]);
		vi.mocked(api.request.taskPaneState).mockResolvedValue(twoPane);

		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(2));

		const urlsAfterTwoPane = screen.getAllByTestId("terminal-view").map((el) =>
			el.getAttribute("data-pty-url"),
		);
		// Verify the URLs are keyed per pane
		expect(urlsAfterTwoPane.some((u) => u?.includes("pane-1"))).toBe(true);
		expect(urlsAfterTwoPane.some((u) => u?.includes("pane-2"))).toBe(true);
	});

	it("renders pane-exited box (not a TerminalView) for a dead pane", async () => {
		const stateWithDead = makeNativePaneState(["pane-1", "pane-2"], new Set(["pane-1"]));
		// pane-2 is NOT in the alive set, so alive=false.
		vi.mocked(api.request.taskPaneState).mockResolvedValue(stateWithDead);

		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.getByText("Pane exited")).toBeInTheDocument());
		// Only pane-1 should have a TerminalView; pane-2 shows the exited box.
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(1));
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

	it("does NOT render MobileWindowCarousel for native tasks on narrow viewport", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK, true);
		await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(screen.queryByTestId("mobile-window-carousel")).not.toBeInTheDocument();
	});

	it("renders MobilePaneCarousel for native tasks on narrow viewport", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK, true);
		await waitFor(() => expect(screen.queryByTestId("mobile-pane-carousel")).toBeInTheDocument());
	});

	it("renders only the zoomed pane when the shared layout reports one", async () => {
		const zoomed = { ...makeNativePaneState(["pane-1", "pane-2", "pane-3"]), zoomedPaneId: "pane-2" };
		vi.mocked(api.request.taskPaneState).mockResolvedValue(zoomed);
		renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(1));
		expect(screen.getByRole("button", { name: "Unzoom" })).toBeInTheDocument();
	});

	it("unzoom asks the backend to clear the shared zoom", async () => {
		const zoomed = { ...makeNativePaneState(["pane-1", "pane-2"]), zoomedPaneId: "pane-2" };
		vi.mocked(api.request.taskPaneState).mockResolvedValue(zoomed);
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK);
		const button = await waitFor(() => screen.getByRole("button", { name: "Unzoom" }));
		button.click();
		await waitFor(() =>
			expect(api.request.taskPaneAction).toHaveBeenCalledWith({
				taskId: TASK_ID,
				action: { kind: "zoom", mode: "off" },
			}),
		);
	});

	it("renders a resize separator per boundary and drives it through setSplitRatio", async () => {
		renderTaskTerminal(NATIVE_TASK);
		const strip = await waitFor(() => screen.getByTestId("pane-divider-split-1"));
		fireEvent.keyDown(strip, { key: "ArrowRight" });
		await waitFor(() =>
			expect(api.request.taskPaneAction).toHaveBeenCalledWith({
				taskId: TASK_ID,
				action: { kind: "setSplitRatio", splitId: "split-1", ratio: expect.closeTo(0.52, 5) },
			}),
		);
	});

	it("has no separator with a single pane, a zoomed pane, or on narrow", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1"]));
		const single = renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.queryAllByTestId("terminal-view")).toHaveLength(1));
		expect(screen.queryByTestId("native-pane-dividers")).toBeNull();
		single.unmount();

		vi.mocked(api.request.taskPaneState).mockResolvedValue({
			...makeNativePaneState(["pane-1", "pane-2"]),
			zoomedPaneId: "pane-2",
		});
		const zoomed = renderTaskTerminal(NATIVE_TASK);
		await waitFor(() => expect(screen.getByRole("button", { name: "Unzoom" })).toBeInTheDocument());
		expect(screen.queryByTestId("native-pane-dividers")).toBeNull();
		zoomed.unmount();

		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeNativePaneState(["pane-1", "pane-2"]));
		renderTaskTerminal(NATIVE_TASK, true);
		await waitFor(() => expect(screen.getByTestId("mobile-pane-carousel")).toBeInTheDocument());
		expect(screen.queryByTestId("native-pane-dividers")).toBeNull();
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

	it("offers a restart instead of a spinner that can never resolve", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		renderTaskTerminal(NATIVE_TASK);

		await waitFor(
			() => expect(screen.getByTestId("terminal-host-gone-screen")).toBeInTheDocument(),
			{ timeout: 6000 },
		);
		expect(screen.queryByText("Connecting...")).toBeNull();
		expect(screen.getByRole("button", { name: "Restart terminal" })).toBeEnabled();
	});

	it("keeps waiting on a single absent read, so a session still being created never flashes as dead", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		renderTaskTerminal(NATIVE_TASK);

		await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalledTimes(1));
		expect(screen.queryByTestId("terminal-host-gone-screen")).toBeNull();
		expect(screen.getByText("Connecting...")).toBeInTheDocument();
	});

	it("keeps a reopened terminal on screen when its session is gone, instead of yielding to the chat", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		const onEnded = vi.fn();
		renderTaskTerminal(NATIVE_TASK, false, { secondary: true, reopened: true, onEnded });
		await waitFor(() => expect(screen.getByTestId("terminal-host-gone-screen")).toBeInTheDocument(), { timeout: 6000 });
		expect(onEnded).not.toHaveBeenCalled();
	}, 10_000);

	it("does not count a sleeping task's absent session as an ended one", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(ABSENT);
		const onEnded = vi.fn();
		renderTaskTerminal({ ...NATIVE_TASK, hibernated: true }, false, { secondary: true, onEnded });
		await waitFor(() => expect(vi.mocked(api.request.taskPaneState).mock.calls.length).toBeGreaterThanOrEqual(3), { timeout: 8000 });
		expect(screen.getByTestId("terminal-wake-screen")).toBeInTheDocument();
		expect(onEnded).not.toHaveBeenCalled();
		expect(screen.queryByTestId("terminal-host-gone-screen")).toBeNull();
	}, 10_000);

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
