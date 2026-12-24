import { render, screen, waitFor, act, fireEvent, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import TaskTerminal from "../TaskTerminal";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { syncGlobalSettingsCache } from "../../global-settings-cache";
import { notifyTmuxWindowsChanged } from "../../terminal-window-nav";
import { _resetTerminalWidthForTests, lastKnownSideBySide, limitedSheetWidth, NO_CHROME, rememberCellWidth, rememberSideBySide } from "../../terminal-width";
import { runPaneAction } from "../../pane-state-bus";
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
			taskPaneAction: vi.fn(),
			tmuxWindowNavigate: vi.fn(),
			saveGlobalSettings: vi.fn(),
			getGlobalSettings: vi.fn(),
		},
	},
	isElectrobun: false,
}));

type FakeViewProps = {
	ptyUrl: string;
	onFitMetrics?: (metrics: TerminalFitMetrics) => void;
	onReady?: (handle: unknown) => void;
	maxColumns?: number;
	onSessionLost?: () => void;
};

const view = {
	mounts: 0,
	report: null as null | ((metrics: TerminalFitMetrics) => void),
	reports: new Map<string, (metrics: TerminalFitMetrics) => void>(),
	maxColumns: undefined as number | undefined,
	/** `maxColumns` of every render. */
	widths: [] as (number | undefined)[],
	sessionLost: new Map<string, () => void>(),
	dropFiles: vi.fn(),
	droppedOn: [] as string[],
};

vi.mock("../../TerminalView", () => ({
	default: function FakeTerminalView({ ptyUrl, onFitMetrics, onReady, maxColumns, onSessionLost }: FakeViewProps) {
		view.report = onFitMetrics ?? null;
		view.maxColumns = maxColumns;
		view.widths.push(maxColumns);
		if (onFitMetrics) view.reports.set(ptyUrl, onFitMetrics);
		if (onSessionLost) view.sessionLost.set(ptyUrl, onSessionLost);
		useEffect(() => {
			view.mounts += 1;
			onFitMetrics?.({ cellWidth: 8, foreignGrid: false });
			onReady?.({
				dropFiles: (files: File[]) => {
					view.droppedOn.push(ptyUrl);
					view.dropFiles(files);
				},
				focus: vi.fn(),
			});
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
let narrow = false;
vi.mock("../../hooks/useNarrowViewport", () => ({ useNarrowViewport: () => narrow }));
vi.mock("../MobileWindowCarousel", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("../MobilePaneCarousel", () => ({ default: ({ children }: { children: ReactNode }) => children }));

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

function windowEntry(sideBySide: boolean, extra: Partial<TmuxWindowEntry> = {}): TmuxWindowEntry {
	return { windowId: "@1", index: 0, label: "", active: true, home: true, paneIds: [], panes: 1, sideBySide, activity: 0, bell: false, ...extra };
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
function renderTask(backend: "tmux" | "native" = "tmux", props: Partial<ComponentProps<typeof TaskTerminal>> = {}) {
	// A fresh id per case: the pane bus keeps delivery tickets per task.
	const id = `width-${++taskSerial}`;
	const task = { id, projectId: "p1", title: "Task", status: "in-progress", worktreePath: "/tmp/wt", createdAt: 0, ...(backend === "native" ? { terminalBackend: "native" } : {}) } as unknown as Task;
	const project = { id: "p1", name: "Project", path: "/tmp/proj" } as unknown as Project;
	render(
		<I18nProvider>
			<TaskTerminal projectId="p1" taskId={id} tasks={[task]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} {...props} />
		</I18nProvider>,
	);
	return id;
}

const sheet = () => screen.getByTestId("terminal-width-sheet");
const LIMIT_PX = `${limitedSheetWidth(8, NO_CHROME)}px`;

beforeEach(() => {
	vi.clearAllMocks();
	_resetTerminalWidthForTests();
	syncGlobalSettingsCache({} as never);
	areaWidth = 3000;
	narrow = false;
	view.mounts = 0;
	view.reports.clear();
	view.sessionLost.clear();
	view.droppedOn = [];
	vi.mocked(api.request.getPtyUrl).mockResolvedValue({ url: "ws://localhost:1?session=x" });
	vi.mocked(api.request.getPanePtyUrl).mockImplementation(({ paneId }) => Promise.resolve({ url: paneId }));
	vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(false)] });
});

describe("TaskTerminal line-length limit (tmux)", () => {
	it("toggles between 130 columns and full width without remounting the terminal", async () => {
		const user = userEvent.setup();
		renderTask();
		const button = await screen.findByRole("button", { name: "Full width" });
		expect(sheet().style.maxWidth).toBe(LIMIT_PX);
		expect(sheet().className).toContain("border-e border-edge");
		expect(button).toHaveAttribute("aria-pressed", "false");

		await user.click(button);
		// One label for both states: the button never changes its size.
		expect(screen.getByRole("button", { name: "Full width", pressed: true })).toBe(button);
		expect(sheet().style.maxWidth).toBe("");
		expect(sheet().className).not.toContain("border-e");
		expect(api.request.saveGlobalSettings).toHaveBeenCalledWith({ terminalFullWidth: true });

		await user.click(button);
		expect(button).toHaveAttribute("aria-pressed", "false");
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

	it("puts the button into the workspace row's slot and hears about side-by-side panes from it", async () => {
		const slot = document.body.appendChild(document.createElement("div"));
		const id = renderTask("tmux", { workspaceTabs: true, toolbarSlot: slot });
		await within(slot).findByRole("button", { name: "Full width" });
		expect(sheet().style.maxWidth).toBe(LIMIT_PX);

		act(() => rememberSideBySide(id, true));
		expect(sheet().style.maxWidth).toBe("");
		expect(slot).toBeEmptyDOMElement();
		expect(view.mounts).toBe(1);
		slot.remove();
	});

	it("offers no button in the row's slot before the terminal has a session", async () => {
		rememberCellWidth(8);
		vi.mocked(api.request.getPtyUrl).mockReturnValue(new Promise(() => {}));
		const slot = document.body.appendChild(document.createElement("div"));
		renderTask("tmux", { workspaceTabs: true, toolbarSlot: slot });
		await screen.findByTestId("terminal-width-area");
		// The limit already applies, so only the missing session holds the button back.
		await waitFor(() => expect(sheet().style.maxWidth).toBe(LIMIT_PX));
		expect(slot).toBeEmptyDOMElement();
		slot.remove();
	});

	it("keeps one width across switches between a single-pane tab and a side-by-side tab", async () => {
		const user = userEvent.setup();
		const tabs = (active: "@1" | "@2") => ({
			windows: [
				windowEntry(false, { active: active === "@1", label: "agent" }),
				windowEntry(true, { windowId: "@2", index: 1, home: false, panes: 2, active: active === "@2", label: "split" }),
			],
		});
		let active: "@1" | "@2" = "@1";
		vi.mocked(api.request.tmuxWindowNavigate).mockImplementation(async ({ windowId }) => {
			if (windowId) active = windowId as typeof active;
			return tabs(active);
		});
		renderTask();
		const [agentTab, splitTab] = [await screen.findByRole("tab", { name: /agent/ }), screen.getByRole("tab", { name: /split/ })];
		await waitFor(() => expect(view.maxColumns).toBeUndefined());

		view.widths = [];
		for (const tab of [splitTab, agentTab, splitTab]) {
			await user.click(tab);
			await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
			expect(sheet().style.maxWidth).toBe("");
		}
		expect(view.widths.every((columns) => columns === undefined)).toBe(true);
		expect(screen.queryByRole("button", { name: "Full width" })).toBeNull();
	});

	it("limits again once the last side-by-side tab is gone", async () => {
		vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(false), windowEntry(true, { windowId: "@2", index: 1, active: false, home: false })] });
		const id = renderTask();
		await waitFor(() => expect(view.maxColumns).toBeUndefined());

		vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(false)] });
		act(() => notifyTmuxWindowsChanged(id));
		await waitFor(() => expect(sheet().style.maxWidth).toBe(LIMIT_PX));
	});

	it("caps the view at 130 columns while limited, also under a foreign grid", async () => {
		const user = userEvent.setup();
		const id = renderTask();
		await screen.findByRole("button", { name: "Full width" });
		expect(view.maxColumns).toBe(130);
		act(() => view.report?.({ cellWidth: 8, foreignGrid: true }));
		expect(view.maxColumns).toBe(130);
		act(() => view.report?.({ cellWidth: 8, foreignGrid: false }));

		await user.click(screen.getByRole("button", { name: "Full width" }));
		expect(view.maxColumns).toBeUndefined();
		await user.click(screen.getByRole("button", { name: "Full width" }));

		vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(true)] });
		act(() => notifyTmuxWindowsChanged(id));
		await waitFor(() => expect(view.maxColumns).toBeUndefined());
	});

	it("hands a drop beside the sheet to the terminal", async () => {
		renderTask();
		await screen.findByRole("button", { name: "Full width" });
		const area = screen.getByTestId("terminal-width-area");
		const file = new File(["a"], "a.txt");

		// false = the browser default was prevented.
		expect(fireEvent.dragOver(area)).toBe(false);
		expect(fireEvent.drop(area, { dataTransfer: { files: [file] } })).toBe(false);
		expect(view.dropFiles).toHaveBeenCalledWith([file]);

		view.dropFiles.mockClear();
		fireEvent.drop(screen.getByTestId("terminal-view"), { dataTransfer: { files: [file] } });
		expect(view.dropFiles).not.toHaveBeenCalled();
	});

	it("swallows a drop beside the sheet while no terminal is ready", async () => {
		vi.mocked(api.request.getPtyUrl).mockReturnValue(new Promise(() => {}));
		renderTask();
		const area = await screen.findByTestId("terminal-width-area");
		expect(fireEvent.drop(area, { dataTransfer: { files: [new File(["a"], "a.txt")] } })).toBe(false);
		expect(view.dropFiles).not.toHaveBeenCalled();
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
		expect(screen.queryByRole("button", { name: "Full width" })).toBeNull();
	});

	it("leaves the narrow layout alone", async () => {
		narrow = true;
		renderTask();
		await screen.findByTestId("terminal-view");
		expect(view.maxColumns).toBeUndefined();
		expect(screen.queryByTestId("terminal-width-sheet")).toBeNull();
	});

	it("remembers a side-by-side task until its next first reading", async () => {
		vi.mocked(api.request.tmuxWindowNavigate).mockResolvedValue({ windows: [windowEntry(true)] });
		const id = renderTask();
		await waitFor(() => expect(lastKnownSideBySide(id)).toBe(true));
	});
});

describe("TaskTerminal line-length limit (native)", () => {
	const NATIVE_PX = `${limitedSheetWidth(8, { gap: 0.003, paneBorder: 2 })}px`;

	it("limits stacked panes", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(nativeState("vertical"));
		renderTask("native");
		await waitFor(() => expect(sheet().style.maxWidth).toBe(NATIVE_PX));
		expect(view.maxColumns).toBe(130);
	});

	it("ignores an unmounted observer beside a zoomed pane", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(nativeState("vertical"));
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(nativeState("vertical", true));
		const id = renderTask("native");
		await waitFor(() => expect(view.reports.has("pane-2")).toBe(true));
		act(() => view.reports.get("pane-2")?.({ cellWidth: 8, foreignGrid: true }));
		expect(sheet().style.maxWidth).toBe("");

		await act(() => runPaneAction(id, { kind: "zoom", mode: "on" }));
		expect(sheet().style.maxWidth).toBe(`${limitedSheetWidth(8, { gap: 0, paneBorder: 2 })}px`);
	});

	it("hands a drop beside the sheet to the zoomed pane, not to the one focused before", async () => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(nativeState("vertical"));
		vi.mocked(api.request.taskPaneAction).mockResolvedValue(nativeState("vertical", true));
		const id = renderTask("native");
		await waitFor(() => expect(view.reports.has("pane-2")).toBe(true));
		fireEvent.click(screen.getAllByTestId("terminal-view")[1]);
		await act(() => runPaneAction(id, { kind: "zoom", mode: "on" }));

		fireEvent.drop(screen.getByTestId("terminal-width-area"), { dataTransfer: { files: [new File(["a"], "a.txt")] } });
		expect(view.droppedOn).toEqual(["pane-1"]);
	});

	it.each([["exited", false], ["lost", true]])("ignores the last report of a pane that is %s", async (_how, lost) => {
		const state = nativeState("vertical");
		vi.mocked(api.request.taskPaneState).mockResolvedValue(state);
		vi.mocked(api.request.taskPaneAction).mockResolvedValue({ ...state, panes: state.panes.map((pane) => ({ ...pane, alive: pane.paneId !== "pane-2" })) });
		const id = renderTask("native");
		await waitFor(() => expect(view.reports.has("pane-2")).toBe(true));
		act(() => view.reports.get("pane-2")?.({ cellWidth: 8, foreignGrid: true }));
		expect(sheet().style.maxWidth).toBe("");

		if (lost) act(() => view.sessionLost.get("pane-2")?.());
		else await act(() => runPaneAction(id, { kind: "focus", paneId: "pane-1" }));
		expect(sheet().style.maxWidth).toBe(NATIVE_PX);
	});

	it.each([["tiled", false], ["zoomed", true]])("keeps side-by-side panes at full width when %s", async (_name, zoomed) => {
		vi.mocked(api.request.taskPaneState).mockResolvedValue(nativeState("horizontal", zoomed));
		renderTask("native");
		await screen.findAllByTestId("terminal-view");
		expect(sheet().style.maxWidth).toBe("");
	});
});
