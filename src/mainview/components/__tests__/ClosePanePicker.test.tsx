import { render, screen, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { TmuxLayout } from "../../../shared/types";
import ClosePanePicker from "../ClosePanePicker";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import { startClosePanePicker } from "../../close-pane-picker";

vi.mock("../../rpc", () => ({
	api: { request: { tmuxLayout: vi.fn(), taskPaneState: vi.fn(), taskPaneAction: vi.fn() } },
}));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

// Two side-by-side panes in the active window (winW = 200, winH = 50).
const TWO_PANES: TmuxLayout = {
	sessionName: "dev3-task1",
	exists: true,
	windows: [{ index: 0, name: "main", active: true, panes: 2, zoomed: false }],
	panes: [
		{ windowIndex: 0, paneId: "%1", active: true, left: 0, top: 0, width: 99, height: 50, command: "claude", title: "Agent" },
		{ windowIndex: 0, paneId: "%2", active: false, left: 100, top: 0, width: 100, height: 50, command: "zsh", title: "Shell" },
	],
};

const ONE_PANE: TmuxLayout = {
	sessionName: "dev3-task1",
	exists: true,
	windows: [{ index: 0, name: "main", active: true, panes: 1, zoomed: false }],
	panes: [
		{ windowIndex: 0, paneId: "%1", active: true, left: 0, top: 0, width: 200, height: 50, command: "claude", title: "Agent" },
	],
};

function renderPicker(taskId = "task-1") {
	render(
		<I18nProvider>
			<ClosePanePicker taskId={taskId} />
		</I18nProvider>,
	);
}

describe("ClosePanePicker", () => {
	beforeEach(() => {
		vi.mocked(api.request.tmuxLayout).mockReset();
		vi.mocked(api.request.taskPaneState).mockReset().mockResolvedValue({
			backend: "tmux",
			panes: [],
			activePaneId: null,
			zoomedPaneId: null,
			layout: null,
			layoutPreset: null,
			capabilities: [],
		} as any);
		vi.mocked(api.request.taskPaneAction).mockReset().mockResolvedValue({
			backend: "tmux",
			panes: [],
			activePaneId: null,
			zoomedPaneId: null,
			layout: null,
			layoutPreset: null,
			capabilities: [],
		});
		vi.mocked(confirm).mockReset();
		vi.mocked(toast.error).mockReset();
	});

	it("ignores a start event addressed to another task", async () => {
		vi.mocked(api.request.tmuxLayout).mockResolvedValue(TWO_PANES);
		renderPicker("task-1");

		act(() => startClosePanePicker("task-OTHER"));
		await Promise.resolve();
		expect(api.request.tmuxLayout).not.toHaveBeenCalled();
		expect(screen.queryByLabelText("Close claude")).toBeNull();
	});

	it("kills exactly the clicked pane (no force) when several panes exist", async () => {
		vi.mocked(api.request.tmuxLayout).mockResolvedValue(TWO_PANES);
		renderPicker();

		act(() => startClosePanePicker("task-1"));
		await userEvent.click(await screen.findByLabelText("Close zsh"));

		expect(api.request.taskPaneAction).toHaveBeenCalledWith({
			taskId: "task-1",
			action: { kind: "close", paneId: "%2" },
		});
		expect(confirm).not.toHaveBeenCalled();
	});

	it("confirms then force-kills when the only pane is chosen", async () => {
		vi.mocked(api.request.tmuxLayout).mockResolvedValue(ONE_PANE);
		vi.mocked(confirm).mockResolvedValue(true);
		renderPicker();

		act(() => startClosePanePicker("task-1"));
		await userEvent.click(await screen.findByLabelText("Close claude"));

		expect(confirm).toHaveBeenCalled();
		expect(api.request.taskPaneAction).toHaveBeenCalledWith({
			taskId: "task-1",
			action: { kind: "close", paneId: "%1", force: true },
		});
	});

	it("does not kill the last pane when the confirm is declined", async () => {
		vi.mocked(api.request.tmuxLayout).mockResolvedValue(ONE_PANE);
		vi.mocked(confirm).mockResolvedValue(false);
		renderPicker();

		act(() => startClosePanePicker("task-1"));
		await userEvent.click(await screen.findByLabelText("Close claude"));

		expect(confirm).toHaveBeenCalled();
		expect(api.request.taskPaneAction).not.toHaveBeenCalled();
	});
});

