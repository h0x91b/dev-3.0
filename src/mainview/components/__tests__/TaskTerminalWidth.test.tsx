import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import TaskTerminal from "../TaskTerminal";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { syncGlobalSettingsCache } from "../../global-settings-cache";
import { notifyTmuxWindowsChanged } from "../../terminal-window-nav";
import { _resetTerminalWidthForTests, limitedSheetWidth } from "../../terminal-width";
import { createSplitTree, serializeSplitTree, splitPane, type SplitOrientation } from "../../../shared/split-tree";
import type { Project, Task, TmuxWindowEntry } from "../../../shared/types";
import type { TaskPaneState } from "../../../shared/task-panes";
import type { TerminalFitMetrics } from "../../TerminalView";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getPtyUrl: vi.fn(),
			getPanePtyUrl: vi.fn(),
			taskPaneState: vi.fn(),
			tmuxWindowNavigate: vi.fn(),
			saveGlobalSettings: vi.fn(),
			getGlobalSettings: vi.fn(),
		},
	},
	isElectrobun: false,
}));

const view = { mounts: 0, report: null as null | ((m: TerminalFitMetrics) => void) };

vi.mock("../../TerminalView", () => ({
	default: function FakeTerminalView({ onFitMetrics }: { onFitMetrics?: (m: TerminalFitMetrics) => void }) {
		view.report = onFitMetrics ?? null;
		useEffect(() => {
			view.mounts += 1;
			onFitMetrics?.({ cellWidth: 8, foreignGrid: false });
		}, []);
		return <div data-testid="terminal-view" />;
	},
}));
vi.mock("../TaskHeader", () => ({ default: () => null }));
vi.mock("../NativeViewerBar", () => ({ default: () => null }));
vi.mock("../PaneZoomBadge", () => ({ default: () => null }));
vi.mock("../ClosePanePicker", () => ({ default: () => null }));
vi.mock("../task-info-panel/TaskCompletionStrip", () => ({ default: () => null }));
vi.mock("../../hooks/useAgents", () => ({ useAgents: () => [] }));
vi.mock("../../hooks/useNarrowViewport", () => ({ useNarrowViewport: () => false }));

let areaWidth = 3000;
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");

beforeAll(() => {
	Object.defineProperty(HTMLElement.prototype, "clientWidth", {
		configurable: true,
		get(this: HTMLElement) {
			return this.dataset.testid === "terminal-width-area" ? areaWidth : 0;
		},
	});
});

afterAll(() => {
	if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
	else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
});

function windowEntry(sideBySide: boolean): TmuxWindowEntry {
	return { windowId: "@1", index: 0, label: "", active: true, home: true, panes: 1, sideBySide, activity: 0, bell: false };
}

function nativeState(orientation: SplitOrientation, zoomed = false): TaskPaneState {
	const tree = splitPane(createSplitTree(), "pane-1", orientation);
	return {
		backend: "native",
		panes: ["pane-1", "pane-2"].map((paneId, index) => ({ paneId, index, label: "", active: index === 0, zoomed: false, alive: true, rect: { x: 0, y: 0, width: 1, height: 1 } })),
		activePaneId: "pane-1",
		zoomedPaneId: zoomed ? "pane-1" : null,
		layout: serializeSplitTree({ ...tree, activePaneId: "pane-1", zoomedPaneId: zoomed ? "pane-1" : null }),
		layoutPreset: null,
		capabilities: [],
	};
}

let taskSerial = 0;
function renderTask(backend: "tmux" | "native" = "tmux") {
	// A fresh id per case: the pane bus keeps delivery tickets per task.
	const id = `width-${++taskSerial}`;
	const task = { id, projectId: "p1", title: "Task", status: "in-progress", worktreePath: "/tmp/wt", createdAt: 0, ...(backend === "native" ? { terminalBackend: "native" } : {}) } as unknown as Task;
	const project = { id: "p1", name: "Project", path: "/tmp/proj" } as unknown as Project;
	render(
		<I18nProvider>
			<TaskTerminal projectId="p1" taskId={id} tasks={[task]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} />
		</I18nProvider>,
	);
	return id;
}

const sheet = () => screen.getByTestId("terminal-width-sheet");
const LIMIT_PX = `${limitedSheetWidth(8)}px`;

beforeEach(() => {
	vi.clearAllMocks();
	_resetTerminalWidthForTests();
	syncGlobalSettingsCache({} as never);
	areaWidth = 3000;
	view.mounts = 0;
	vi.mocked(api.request.getPtyUrl).mockResolvedValue({ url: "ws://localhost:1?session=x" });
	vi.mocked(api.request.getPanePtyUrl).mockResolvedValue({ url: "ws://localhost:1?session=x~p" });
	vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(false)] });
});

describe("TaskTerminal line-length limit (tmux)", () => {
	it("toggles between 130 columns and full width without remounting the terminal", async () => {
		const user = userEvent.setup();
		renderTask();
		const button = await screen.findByRole("button", { name: "Full width" });
		expect(sheet().style.maxWidth).toBe(LIMIT_PX);
		expect(sheet().className).toContain("border-e border-edge");

		await user.click(button);
		expect(sheet().style.maxWidth).toBe("");
		expect(sheet().className).not.toContain("border-e");
		expect(api.request.saveGlobalSettings).toHaveBeenCalledWith({ terminalFullWidth: true });

		await user.click(screen.getByRole("button", { name: "Limit width" }));
		expect(sheet().style.maxWidth).toBe(LIMIT_PX);
		expect(view.mounts).toBe(1);
	});

	it("releases the limit and hides the button when a split lands side by side", async () => {
		const id = renderTask();
		await screen.findByRole("button", { name: "Full width" });

		vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(true)] });
		act(() => notifyTmuxWindowsChanged(id));

		await waitFor(() => expect(sheet().style.maxWidth).toBe(""));
		expect(screen.queryByRole("button", { name: "Full width" })).toBeNull();
		expect(view.mounts).toBe(1);
	});

	it("never clips another viewer's grid", async () => {
		renderTask();
		await screen.findByRole("button", { name: "Full width" });
		act(() => view.report?.({ cellWidth: 8, foreignGrid: true }));
		expect(sheet().style.maxWidth).toBe("");
		expect(screen.queryByRole("button", { name: "Full width" })).toBeNull();
		act(() => view.report?.({ cellWidth: 8, foreignGrid: false }));
		expect(sheet().style.maxWidth).toBe(LIMIT_PX);
	});

	it("leaves an area of 130 columns or fewer alone", async () => {
		areaWidth = 1040;
		renderTask();
		await screen.findByTestId("terminal-view");
		await waitFor(() => expect(api.request.tmuxWindowNavigate).toHaveBeenCalled());
		expect(sheet().style.maxWidth).toBe("");
		expect(screen.queryByRole("button", { name: /width/i })).toBeNull();
	});
});

describe("TaskTerminal line-length limit (native)", () => {
	const NATIVE_PX = `${limitedSheetWidth(8, { gap: 0.003, paneBorder: 2 })}px`;

	it("limits stacked panes", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(nativeState("vertical"));
		renderTask("native");
		await waitFor(() => expect(sheet().style.maxWidth).toBe(NATIVE_PX));
	});

	it.each([["tiled", false], ["zoomed", true]])("keeps side-by-side panes at full width when %s", async (_name, zoomed) => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(nativeState("horizontal", zoomed));
		renderTask("native");
		await screen.findAllByTestId("terminal-view");
		expect(sheet().style.maxWidth).toBe("");
	});
});
