import { render, screen, waitFor, act, fireEvent } from "@testing-library/react";
import { useEffect, type ComponentProps, type ReactNode } from "react";
import TaskTerminal from "../TaskTerminal";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { syncGlobalSettingsCache } from "../../global-settings-cache";
import { _resetTerminalWidthForTests } from "../../terminal-width";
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
vi.mock("../task-info-panel/TaskCompletionStrip", async (importOriginal) => ({
	...await importOriginal<typeof import("../task-info-panel/TaskCompletionStrip")>(),
	default: () => null,
}));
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
});

describe("TaskTerminal line-length limit (native)", () => {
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
});
