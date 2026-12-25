import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import TaskPaneControls from "../task-info-panel/TaskPaneControls";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { CLOSE_PANE_PICKER_EVENT } from "../../close-pane-picker";
import { _resetPaneStateBus } from "../../pane-state-bus";
import type { TaskPaneState } from "../../../shared/task-panes";

function makeState(
	count: number,
	opts: { backend?: "tmux" | "native"; capabilities?: string[] } = {},
): TaskPaneState {
	const backend = opts.backend ?? "tmux";
	const defaultCaps: TaskPaneState["capabilities"] = count > 1
		? ["split", "zoom", "close", "focus", "focusDirection", "layoutPreset", "layoutCycle", ...(backend === "tmux" ? ["newWindow" as const] : [])]
		: ["split", "zoom", "close", ...(backend === "tmux" ? ["newWindow" as const] : [])];
	return {
		backend,
		panes: Array.from({ length: count }, (_, i) => ({
			paneId: `%${i + 1}`,
			index: i,
			label: "",
			active: i === 0,
			zoomed: false,
			rect: { x: 0, y: 0, width: 1, height: 1 },
		})),
		activePaneId: count > 0 ? "%1" : null,
		zoomedPaneId: null,
		layout: null,
		layoutPreset: null,
		capabilities: (opts.capabilities as TaskPaneState["capabilities"]) ?? defaultCaps,
	};
}

const TMUX_ONE_PANE = makeState(1, { backend: "tmux" });
const TMUX_TWO_PANE = makeState(2, { backend: "tmux" });
const NATIVE_TWO_PANE = makeState(2, { backend: "native" });

vi.mock("../../rpc", () => ({
	api: {
		request: {
			taskPaneAction: vi.fn(),
			taskPaneState: vi.fn(),
			tmuxNewWindow: vi.fn(),
			tmuxCloseWindow: vi.fn(),
			setMainAgentPane: vi.fn(),
		},
	},
}));

vi.mock("../../toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

vi.mock("../../confirm", () => ({
	confirm: vi.fn(),
	ConfirmHost: () => null,
}));

let mockNarrow = false;
vi.mock("../../hooks/useNarrowViewport", () => ({
	useNarrowViewport: () => mockNarrow,
}));

function renderControls(taskId = "task-1") {
	return render(
		<I18nProvider>
			<TaskPaneControls taskId={taskId} />
		</I18nProvider>,
	);
}

describe("TaskPaneControls", () => {
	beforeEach(() => {
		localStorage.clear();
		_resetPaneStateBus();
		mockNarrow = false;
		vi.mocked(api.request.taskPaneAction).mockReset();
		vi.mocked(api.request.taskPaneState).mockReset().mockResolvedValue(TMUX_TWO_PANE);
		vi.mocked(api.request.tmuxNewWindow).mockReset();
		vi.mocked(api.request.tmuxCloseWindow).mockReset().mockResolvedValue({ closed: true });
		vi.mocked(confirm).mockReset();
	});

	// ── tmux task: standard controls ─────────────────────────────────────────

	// ── Single pane: layout / zoom / close are not rendered at all ────────────

	// ── Close pane: desktop picker vs narrow direct kill ─────────────────────

	it("opens the two-step pane picker instead of killing directly (desktop split)", async () => {
		const user = userEvent.setup();
		const onPicker = vi.fn();
		window.addEventListener(CLOSE_PANE_PICKER_EVENT, onPicker);

		renderControls();

		await user.click(await screen.findByLabelText("Close pane"));

		expect(onPicker).toHaveBeenCalledTimes(1);
		expect((onPicker.mock.calls[0][0] as CustomEvent).detail).toEqual({ taskId: "task-1" });
		expect(api.request.taskPaneAction).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();

		window.removeEventListener(CLOSE_PANE_PICKER_EVENT, onPicker);
	});

	describe("narrow viewport (direct kill fallback)", () => {
		beforeEach(() => {
			mockNarrow = true;
		});

		it("kills the pane without confirmation when more than one pane exists", async () => {
			const user = userEvent.setup();
			vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(3));
			vi.mocked(api.request.taskPaneAction).mockResolvedValue(makeState(2));

			renderControls();

			await user.click(await screen.findByLabelText("Close pane"));

			await waitFor(() => expect(api.request.taskPaneAction).toHaveBeenCalledWith({
				taskId: "task-1",
				action: { kind: "close" },
			}));
			expect(confirm).not.toHaveBeenCalled();
		});

		it("offers no close control for a single-pane task, so the last pane cannot be killed here", async () => {
			vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(1));

			renderControls();
			await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalled());
			await new Promise((r) => setTimeout(r, 20));

			expect(screen.queryByLabelText("Close pane")).not.toBeInTheDocument();
			expect(confirm).not.toHaveBeenCalled();
		});
	});

	// ── Action handlers ───────────────────────────────────────────────────────

	it("targets the viewer-focused pane on native, not the server-active one", async () => {
		const user = userEvent.setup();
		const { publishNativePaneFocus, _resetNativePaneFocus } = await import("../../native-pane-focus");
		_resetNativePaneFocus();
		publishNativePaneFocus("task-1", "pane-2");
		vi.mocked(api.request.taskPaneState).mockResolvedValue(NATIVE_TWO_PANE);
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(NATIVE_TWO_PANE);

		renderControls();
		await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalled());
		await user.click(screen.getByLabelText("Zoom pane (toggle)"));

		await waitFor(() => expect(api.request.taskPaneAction).toHaveBeenCalledWith({
			taskId: "task-1",
			action: { kind: "zoom", mode: "toggle", paneId: "pane-2" },
		}));
		_resetNativePaneFocus();
	});

	it("sends splitH action without prompting", async () => {
		const user = userEvent.setup();
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(TMUX_TWO_PANE);

		renderControls();

		await user.click(screen.getByLabelText("Split horizontally"));

		expect(confirm).not.toHaveBeenCalled();
		await waitFor(() => expect(api.request.taskPaneAction).toHaveBeenCalledWith({
			taskId: "task-1",
			action: { kind: "splitH" },
		}));
	});

	// ── Immediate feedback + duplicate suppression (seq 1382) ─────────────────

	it("issues exactly one action for a double click on split", async () => {
		const user = userEvent.setup();
		let releaseAction!: (state: TaskPaneState) => void;
		vi.mocked(api.request.taskPaneAction).mockReturnValue(
			new Promise<TaskPaneState>((resolve) => { releaseAction = resolve; }),
		);
		vi.mocked(api.request.taskPaneState).mockResolvedValue(TMUX_TWO_PANE);
		renderControls();
		await waitFor(() => expect(screen.getByLabelText("Cycle layouts")).not.toBeDisabled());

		await user.dblClick(screen.getByLabelText("Split horizontally"));

		expect(api.request.taskPaneAction).toHaveBeenCalledTimes(1);
		releaseAction(TMUX_TWO_PANE);
	});

	// ── Task switch: the previous task's panes must not leak into the next ───

	it("drops the previous task's pane state the moment the task switches", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(TMUX_TWO_PANE);
		const view = renderControls("task-a");
		await waitFor(() => expect(screen.getByLabelText("Close pane")).toBeInTheDocument());

		// Task B's first read never resolves, so anything on screen is left over from A.
		vi.mocked(api.request.taskPaneState).mockReturnValue(new Promise(() => {}));
		view.rerender(
			<I18nProvider>
				<TaskPaneControls taskId="task-b" />
			</I18nProvider>,
		);
		expect(screen.queryByLabelText("Close pane")).not.toBeInTheDocument();
		expect(screen.queryByLabelText("Zoom pane (toggle)")).not.toBeInTheDocument();
	});

	// ── Close window: only with a window to spare; the agent's needs a yes ────

	const TWO_WINDOWS = { ...TMUX_ONE_PANE, capabilities: [...TMUX_ONE_PANE.capabilities, "closeWindow" as const] };

	it("asks before closing the agent's window and retries that same window", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(TWO_WINDOWS);
		vi.mocked(api.request.tmuxCloseWindow)
			.mockResolvedValueOnce({ closed: false, reason: "agentWindow", windowId: "@1" })
			.mockResolvedValueOnce({ closed: true });
		vi.mocked(confirm).mockResolvedValue(true);
		renderControls();
		await userEvent.click(await screen.findByLabelText("Close window"));
		await waitFor(() => expect(api.request.tmuxCloseWindow).toHaveBeenCalledTimes(2));
		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
		expect(api.request.tmuxCloseWindow).toHaveBeenLastCalledWith({ taskId: "task-1", windowId: "@1", force: true });
	});

	it("keeps the agent's window when the user declines", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(TWO_WINDOWS);
		vi.mocked(api.request.tmuxCloseWindow).mockResolvedValueOnce({ closed: false, reason: "agentWindow", windowId: "@1" });
		vi.mocked(confirm).mockResolvedValue(false);
		renderControls();
		await userEvent.click(await screen.findByLabelText("Close window"));
		await waitFor(() => expect(confirm).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 20));
		expect(api.request.tmuxCloseWindow).toHaveBeenCalledTimes(1);
	});

	// ── Main agent ────────────────────────────────────────────────────────────
});
