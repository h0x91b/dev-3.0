import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import MobilePaneCarousel from "../MobilePaneCarousel";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import type { TaskPaneState } from "../../../shared/task-panes";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			taskPaneState: vi.fn(),
			taskPaneAction: vi.fn(),
			tmuxNewWindow: vi.fn(),
			tmuxLayout: vi.fn(),
		},
	},
}));

vi.mock("../../confirm", () => ({
	confirm: vi.fn(),
}));

function makeState(count: number, activeIndex = 0, zoomed = false, labels?: string[]): TaskPaneState {
	const paneLabels = labels ?? Array.from({ length: count }, (_, i) => ["claude", "bash", "zsh"][i] ?? `pane-${i + 1}`);
	return {
		backend: "tmux",
		panes: Array.from({ length: count }, (_, i) => ({
			paneId: `%${i + 1}`,
			index: i,
			label: paneLabels[i] ?? "",
			active: i === activeIndex,
			zoomed: zoomed && i === activeIndex,
			rect: { x: 0, y: 0, width: 1, height: 1 },
		})),
		activePaneId: count > 0 ? `%${activeIndex + 1}` : null,
		zoomedPaneId: zoomed && count > 0 ? `%${activeIndex + 1}` : null,
		layout: null,
		layoutPreset: null,
		capabilities: ["split"],
	};
}

function renderCarousel(taskId = "task-1") {
	return render(
		<I18nProvider>
			<MobilePaneCarousel taskId={taskId}>
				<div data-testid="terminal-body">term</div>
			</MobilePaneCarousel>
		</I18nProvider>,
	);
}

/** Dispatch a synthetic touch event carrying a single touch point. */
function touch(el: Element, type: string, x: number, y: number) {
	const ev = new Event(type, { bubbles: true, cancelable: true });
	const point = { clientX: x, clientY: y };
	Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : [point] });
	Object.defineProperty(ev, "changedTouches", { value: [point] });
	el.dispatchEvent(ev);
}

describe("MobilePaneCarousel", () => {
	beforeEach(() => {
		vi.mocked(api.request.taskPaneState).mockReset();
		vi.mocked(api.request.taskPaneAction).mockReset();
		vi.mocked(api.request.tmuxNewWindow).mockReset();
		vi.mocked(api.request.tmuxLayout).mockReset();
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(makeState(2, 0, true));
		vi.mocked(api.request.tmuxNewWindow).mockResolvedValue(undefined);
		vi.mocked(confirm).mockReset();
		vi.mocked(confirm).mockResolvedValue(true);
	});

	it("a left swipe over the terminal advances to the next pane", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(3, 0, true));
		renderCarousel();
		await waitFor(() => expect(screen.getByLabelText("Switch pane")).toBeInTheDocument());
		const surface = screen.getByTestId("pane-carousel-surface");
		vi.mocked(api.request.taskPaneAction).mockClear();

		touch(surface, "touchstart", 240, 200);
		touch(surface, "touchmove", 150, 205);
		touch(surface, "touchmove", 120, 205);
		touch(surface, "touchend", 120, 205);

		await waitFor(() =>
			expect(api.request.taskPaneAction).toHaveBeenCalledWith(expect.objectContaining({
				taskId: "task-1",
				action: { kind: "focusStep", step: "next" },
			})),
		);
	});

	it("the sheet splits the pane and immediately refreshes the layout", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(1));
		renderCarousel();
		await waitFor(() => expect(screen.getByLabelText("Panes & windows")).toBeInTheDocument());

		await userEvent.click(screen.getByLabelText("Panes & windows"));
		await userEvent.click(screen.getByRole("button", { name: "Split vertically" }));

		await waitFor(() => expect(api.request.taskPaneAction).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "task-1",
			action: { kind: "splitV" },
		})));
	});

	it("closing the only pane confirms first, then force-closes", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(1));
		vi.mocked(confirm).mockResolvedValue(true);
		renderCarousel();
		await waitFor(() => expect(screen.getByLabelText("Panes & windows")).toBeInTheDocument());

		await userEvent.click(screen.getByLabelText("Panes & windows"));
		await userEvent.click(screen.getByRole("button", { name: "Close pane" }));

		await waitFor(() => expect(confirm).toHaveBeenCalled());
		await waitFor(() => expect(api.request.taskPaneAction).toHaveBeenCalledWith(expect.objectContaining({
			taskId: "task-1",
			action: { kind: "close", force: true },
		})));
	});

	it("declining the last-pane confirm does not close the pane", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(1));
		vi.mocked(confirm).mockResolvedValue(false);
		renderCarousel();
		await waitFor(() => expect(screen.getByLabelText("Panes & windows")).toBeInTheDocument());

		await userEvent.click(screen.getByLabelText("Panes & windows"));
		await userEvent.click(screen.getByRole("button", { name: "Close pane" }));

		await waitFor(() => expect(confirm).toHaveBeenCalled());
		const closeCalls = vi.mocked(api.request.taskPaneAction).mock.calls.filter(
			(c) => c[0].action.kind === "close",
		);
		expect(closeCalls).toHaveLength(0);
	});

	// The poll effect depends on `navigate`; a state-derived identity for it made
	// every read schedule another one (seq 1382).
	it("reads pane state once per poll interval, not in a loop", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(makeState(3, 0, true));
		renderCarousel();
		await waitFor(() => expect(api.request.taskPaneState).toHaveBeenCalled());
		const afterMount = vi.mocked(api.request.taskPaneState).mock.calls.length;

		// Give React many frames with no timer advance: a stable `navigate` means the
		// poll effect does not re-run, so the read count cannot climb.
		for (let frame = 0; frame < 20; frame++) await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 60));

		expect(vi.mocked(api.request.taskPaneState).mock.calls.length).toBeLessThanOrEqual(afterMount + 1);
	});
});
