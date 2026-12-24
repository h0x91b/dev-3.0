import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskWorkspacePane from "../TaskWorkspacePane";
import { isArtifactViewerShowing, showArtifactViewer } from "../../task-panels/artifact-panel";
import TaskPanelInstances from "../../task-panels/TaskPanelInstances";
import { installTaskPanelBuiltins } from "../../task-panels/__tests__/install-builtins";
import { getTaskDock } from "../../task-panels/dock-store";
import { SESSION_PANEL_ID } from "../../task-panels/session-panel";
import { _resetFileExplorerPrefs, setFileExplorerMode, setFileExplorerWidth } from "../../file-explorer-prefs";
import { CONTEXT_PANEL_ID } from "../../task-panels/context-panel";

vi.mock("../../rpc", () => ({
	api: { request: {
		exitCopyModeAllPanes: vi.fn(() => Promise.resolve()),
		readArtifactContent: vi.fn(() => Promise.resolve({ html: "<p>hi</p>", assets: [], downloadKind: "html" })),
		getTaskReview: vi.fn(() => Promise.resolve(null)),
		wakeDev3Task: vi.fn(() => Promise.resolve({ id: "t1", hibernated: false })),
		getAgentRateLimits: async () => null,
		getHarnessConversation: vi.fn(() => new Promise(() => {})),
		getBranchStatus: vi.fn(() => new Promise(() => {})),
		getAgents: vi.fn(() => Promise.resolve([])),
		tmuxWindowNavigate: vi.fn(() => Promise.resolve({ windows: [] })),
	} },
	isElectrobun: false,
}));

vi.mock("../TaskTerminal", () => ({
	default: ({ taskId }: { taskId: string }) => <div data-testid="terminal-view">terminal:{taskId}</div>,
}));

vi.mock("../HarnessConversationView", () => ({
	default: ({ taskId, hibernated, onWake }: { taskId: string; hibernated?: boolean; onWake?: () => Promise<void> }) => (
		<div data-testid="harness-conversation-view">
			harness:{taskId}
			{hibernated && <button type="button" onClick={() => void onWake?.()}>wake</button>}
		</div>
	),
}));

vi.mock("../FileExplorer", () => ({
	default: ({ taskId, onOpenYazi }: { taskId?: string | null; onOpenYazi?: () => void }) => <div data-testid="file-explorer-tree" data-yazi={String(!!onOpenYazi)}>tree:{taskId}</div>,
	ExplorerRailGlyph: () => null,
}));

vi.mock("../TaskPreparingView", () => ({
	default: ({ task }: { task: Task }) => <div data-testid="preparing-view">preparing:{task.id}</div>,
}));

vi.mock("../TaskDiffViewer", () => ({
	default: () => <div data-testid="diff-viewer" />,
}));

const project: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const task: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Task",
	description: "",
	status: "in-progress",
	baseBranch: "main",
	worktreePath: "/tmp/wt/t1",
	branchName: "dev3/task-t1",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2025-06-15T10:30:00Z",
	updatedAt: "2025-06-15T12:00:00Z",
};

function renderPane(props: Partial<React.ComponentProps<typeof TaskWorkspacePane>> = {}) {
	return render(
		<I18nProvider>
			<TaskPanelInstances tasks={[task]} />
			<TaskWorkspacePane
				projectId="p1"
				taskId="t1"
				tasks={[task]}
				projects={[project]}
				navigate={vi.fn()}
				dispatch={vi.fn()}
				inlineDiffRequest={null}
				onCloseInlineDiff={vi.fn()}
				{...props}
			/>
		</I18nProvider>,
	);
}

/** Make `useNarrowViewport` report a phone-width viewport. */
function forceNarrow(narrow: boolean) {
	Object.defineProperty(window, "matchMedia", {
		configurable: true,
		writable: true,
		value: (query: string) => ({
			matches: query.includes("max-width") ? narrow : query.includes("prefers-reduced-motion"),
			media: query,
			onchange: null,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		}),
	});
}

beforeEach(installTaskPanelBuiltins);
afterEach(() => forceNarrow(false));

function openArtifact() {
	act(() => showArtifactViewer({
		taskId: "t1",
		projectId: "p1",
		index: 0,
		artifacts: [{ id: "a1", kind: "html", title: "Report", name: "a1.html", storedPath: "/wt/a1.html", originalPath: "/tmp/a1.html", bytes: 1, createdAt: 1, assets: [] }],
	}));
}

describe("TaskWorkspacePane artifact dock", () => {
	it("shows no dock when no artifact is open", () => {
		renderPane();
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(screen.queryByRole("separator")).toBeNull();
		expect(screen.queryByTestId("artifact-viewer")).toBeNull();
	});

	it("docks the open artifact beside the terminal, behind its resize handle", async () => {
		renderPane();
		openArtifact();
		const viewer = await screen.findByTestId("artifact-viewer");
		expect(viewer).toHaveAttribute("data-presentation", "docked");
		expect(screen.getByTestId("task-dock")).toContainElement(viewer);
		const handle = screen.getByRole("separator");
		expect(handle).toHaveAttribute("aria-orientation", "vertical");
		expect(handle).toHaveAttribute("tabindex", "0");
		// The terminal keeps its half of the split.
		expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
	});

	it("waits offscreen, still mounted, when the pane goes away", async () => {
		const { rerender } = renderPane();
		openArtifact();
		await screen.findByTestId("artifact-viewer");
		rerender(<I18nProvider><TaskPanelInstances tasks={[task]} /></I18nProvider>);
		expect(screen.getByTestId("artifact-viewer")).toHaveAttribute("data-presentation", "offscreen");
	});

	it("refuses to dock on a narrow viewport — the popup is the compact presentation", async () => {
		forceNarrow(true);
		renderPane();
		openArtifact();
		const viewer = await screen.findByTestId("artifact-viewer");
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(viewer).toHaveAttribute("data-presentation", "popup");
	});

	it("waits offscreen in immersive fullscreen instead of covering the terminal", async () => {
		renderPane({ immersive: true });
		openArtifact();
		const viewer = await screen.findByTestId("artifact-viewer");
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(viewer).toHaveAttribute("data-presentation", "offscreen");
		expect(isArtifactViewerShowing("t1")).toBe(false);
	});

	it("waits offscreen while the inline diff owns the surface", async () => {
		renderPane({ inlineDiffRequest: { mode: "branch", compareLabel: "origin/main" } });
		openArtifact();
		const viewer = await screen.findByTestId("artifact-viewer");
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(viewer).toHaveAttribute("data-presentation", "offscreen");
	});
});

describe("TaskWorkspacePane — harness task", () => {
	it("shows the conversation view instead of a terminal and leaves tmux alone", async () => {
		const { api } = await import("../../rpc");
		vi.mocked(api.request.exitCopyModeAllPanes).mockClear();
		const harnessTask = { ...task, agentId: "builtin-dev3" };
		renderPane({ tasks: [harnessTask] });
		expect(screen.getByTestId("harness-conversation-view")).toBeInTheDocument();
		expect(screen.getByTestId("harness-conversation-view")).toHaveTextContent("harness:t1");
		expect(screen.queryByTestId("terminal-view")).toBeNull();
		expect(api.request.exitCopyModeAllPanes).not.toHaveBeenCalled();
	});

	it("keeps a file dropped on a dev3 task's dock from leaving the app, and leaves a terminal task's drops alone (review 2693 N8)", () => {
		const files = { types: ["Files"], files: [] };
		const { unmount } = renderPane({ tasks: [{ ...task, agentId: "builtin-dev3" }] });
		const tab = screen.getByRole("tab", { name: "Session" });
		expect(fireEvent.dragOver(tab, { dataTransfer: files })).toBe(false);
		expect(fireEvent.drop(tab, { dataTransfer: files })).toBe(false);
		expect(fireEvent.drop(tab, { dataTransfer: { types: ["text/plain"], files: [] } })).toBe(true);
		unmount();
		renderPane();
		// A terminal task's own drop goes on to the terminal's worktree upload.
		const row = document.querySelector("[data-task-workspace] > div") as HTMLElement;
		expect(fireEvent.drop(row, { dataTransfer: files })).toBe(true);
	});

	it("shows the no-drop cursor over a dev3 task's dock, and leaves the conversation's own drop alone (review 2693 n6)", () => {
		renderPane({ tasks: [{ ...task, agentId: "builtin-dev3" }] });
		const dragOver = (target: HTMLElement) => {
			const event = createEvent.dragOver(target, { dataTransfer: { types: ["Files"], files: [], dropEffect: "copy" } });
			fireEvent(target, event);
			return (event as DragEvent).dataTransfer?.dropEffect;
		};
		expect(dragOver(screen.getByRole("tab", { name: "Session" }))).toBe("none");
		// The conversation takes the drop and prevents first, as its own handler does.
		const conversation = screen.getByTestId("harness-conversation-view");
		conversation.addEventListener("dragover", (event) => event.preventDefault());
		expect(dragOver(conversation)).toBe("copy");
	});

	it("opens the Session and Context tabs behind the conversation on a dev3 task, and never on a terminal task", () => {
		const { unmount } = renderPane();
		expect(getTaskDock("t1").open).not.toContain(SESSION_PANEL_ID);
		expect(getTaskDock("t1").open).not.toContain(CONTEXT_PANEL_ID);
		unmount();
		renderPane({ tasks: [{ ...task, agentId: "builtin-dev3" }] });
		expect(getTaskDock("t1").open).toEqual(expect.arrayContaining([SESSION_PANEL_ID, CONTEXT_PANEL_ID]));
		expect(getTaskDock("t1").active).toBe(SESSION_PANEL_ID);
		expect(screen.getByRole("tab", { name: "Session" })).toBeInTheDocument();
		expect(screen.getByRole("tab", { name: "Context" })).toBeInTheDocument();
	});

	it("hands the pane's measured width to the dock: under 1180 px a dev3 task's panels wait in a closed drawer", () => {
		const original = HTMLElement.prototype.getBoundingClientRect;
		let paneWidth = 1000;
		vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
		const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
			return this.hasAttribute("data-task-workspace") ? ({ width: paneWidth, height: 800, top: 0, left: 0, right: paneWidth, bottom: 800, x: 0, y: 0, toJSON() {} } as DOMRect) : original.call(this);
		});
		try {
			const dev3Task = { ...task, agentId: "builtin-dev3" };
			const { unmount } = renderPane({ tasks: [dev3Task] });
			expect(screen.queryByTestId("task-dock")).toBeNull();
			expect(screen.getByTestId("task-dock-show")).toBeInTheDocument();
			unmount();

			paneWidth = 1400;
			renderPane({ tasks: [dev3Task] });
			expect(screen.getByTestId("task-dock")).not.toHaveAttribute("data-drawer");
		} finally {
			spy.mockRestore();
			vi.unstubAllGlobals();
		}
	});

	it("takes a pinned Explorer's width from the dock only while the Explorer is on screen", () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1400, 800));
		localStorage.setItem("dev3-conversation-dock-width", "800");
		act(() => { setFileExplorerMode("pinned"); setFileExplorerWidth(400); });
		const dockWidth = () => screen.getByTestId("task-dock").style.width;
		try {
			const dev3Task = { ...task, agentId: "builtin-dev3" };
			const { unmount } = renderPane({ tasks: [dev3Task] });
			expect(dockWidth()).toBe("440px");
			unmount();
			renderPane({ tasks: [{ ...dev3Task, preparing: true }], projects: [project] });
			expect(screen.getByTestId("preparing-view")).toBeInTheDocument();
			expect(dockWidth()).toBe("800px");
			cleanup();
			// A joined terminal on screen hides the conversation with its Explorer.
			const pane = { paneId: "%5", main: false, agentCmd: "claude", sessionId: null, agentId: "builtin-claude", configId: null };
			renderPane({ tasks: [{ ...dev3Task, sessionState: { panes: [pane] } }] });
			expect(dockWidth()).toBe("440px");
			fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
			expect(dockWidth()).toBe("800px");
		} finally {
			vi.restoreAllMocks();
			localStorage.clear();
			act(() => _resetFileExplorerPrefs());
		}
	});

	it("tells a hibernated dev3 task's conversation so, and its Wake wakes the task and updates the board", async () => {
		const { api } = await import("../../rpc");
		const dispatch = vi.fn();
		renderPane({ tasks: [{ ...task, agentId: "builtin-dev3", hibernated: true }], dispatch });
		fireEvent.click(screen.getByRole("button", { name: "wake" }));
		await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: { id: "t1", hibernated: false } }));
		expect(api.request.wakeDev3Task).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1" });
	});

	it("lays the task's file explorer beside the conversation, without yazi, which needs a terminal", () => {
		try {
			act(() => setFileExplorerMode("pinned"));
			renderPane({ tasks: [{ ...task, agentId: "builtin-dev3" }] });
			const pinned = screen.getByTestId("file-explorer-pinned");
			expect(pinned).toHaveTextContent("tree:t1");
			expect(screen.getByTestId("file-explorer-tree").dataset.yazi).toBe("false");
			expect(pinned.parentElement).toContainElement(screen.getByTestId("harness-conversation-view"));
		} finally {
			act(() => setFileExplorerMode("hidden"));
		}
	});

	it("gives a dev3 task without a worktree no explorer", () => {
		try {
			act(() => setFileExplorerMode("pinned"));
			renderPane({ tasks: [{ ...task, agentId: "builtin-dev3", worktreePath: null }] });
			expect(screen.queryByTestId("file-explorer-pinned")).toBeNull();
			expect(screen.getByTestId("harness-conversation-view")).toBeInTheDocument();
		} finally {
			act(() => setFileExplorerMode("hidden"));
		}
	});

	it("shows the preparing view, not an empty conversation, while the task is being prepared", () => {
		renderPane({ tasks: [{ ...task, agentId: "builtin-dev3", preparing: true }] });
		expect(screen.getByTestId("preparing-view")).toHaveTextContent("preparing:t1");
		expect(screen.queryByTestId("harness-conversation-view")).toBeNull();
	});
});
