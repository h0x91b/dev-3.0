import { StrictMode, memo, type Dispatch } from "react";
import type { AppAction } from "../../state";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { Project, Space, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { RPC_STATUS_EVENT } from "../../diagnostics";
import { FINISHED_DESCRIPTIONS_EVENT } from "../../finished-task-details";
import { trackEvent } from "../../analytics";
import { setHiddenControlsForTests } from "../../hidden-controls";
import BoardHost from "../BoardHost";
import { getAppRoot, installIntoAppRoot, resetAppRootForTests } from "../../plugins/root";
import { getBoardViewRegistry } from "../registry";
import { installKanbanView } from "../kanban";
import { installTreeView, TREE_VIEW_ID } from "../tree";
import { installTableView } from "../table";
import { installAttentionView } from "../attention";
import { useBoard } from "../react";
import { resetBoardViewStateCacheForTests } from "../useBoardViewState";
import { VISIBILITY_READ_TIMEOUT_MS, resetTaskVisibilityForTests } from "../useTaskVisibility";
import { ATTENTION_VIEW_ID, defaultBoardViewState, withViewType } from "../../../shared/board-view-state";
import { _resetTaskLineageStoreForTest } from "../../hooks/useTaskLineage";
import { _resetEpicStoresForTest } from "../../hooks/useEpics";
import { setStreamerMode } from "../../streamer-mode";
import { isBoardMounted, resetBoardViewCommandsForTests, runBoardViewCommand } from "../view-commands";
import { resetPreviousBoardViewsForTests } from "../BoardHost";
import { toast } from "../../toast";
import { resetPluginsForTests, setExtensionLoadForTests } from "../../plugins/runtime";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import { READABLE_GUTTER } from "../readable-width";
import { forgetRememberedFiltersInMemoryForTests, rememberedFilterStorageKey } from "../../hooks/useRememberedFilter";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn().mockResolvedValue([]),
			getProjectPRs: vi.fn().mockResolvedValue([]),
			getTasks: vi.fn(),
			getFinishedTaskDescriptions: vi.fn(),
			getTaskLineage: vi.fn().mockResolvedValue({ nodes: [] }),
			getEpics: vi.fn().mockResolvedValue({ version: 1, epics: [] }),
			getEpicMembers: vi.fn().mockResolvedValue([]),
			getBoardViewState: vi.fn(),
			setBoardViewState: vi.fn(async ({ state }) => state),
			getBoardFilterState: vi.fn().mockResolvedValue({ visibility: "all" }),
			setBoardFilterState: vi.fn(async ({ state }) => state),
			createLabel: vi.fn(),
			getGlobalSettings: vi.fn().mockResolvedValue({ taskSortOrder: "oldest-first" }),
			moveTaskToCustomColumn: vi.fn(),
			createCustomColumn: vi.fn(),
			reorderColumns: vi.fn().mockResolvedValue(undefined),
		},
	},
}));

vi.mock("../../analytics", () => ({ trackEvent: vi.fn() }));

// Counts card renders: every TaskCard renders exactly one PriorityBadge.
const priorityBadgeRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../components/PriorityBadge", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../components/PriorityBadge")>();
	const Real = actual.default;
	return {
		...actual,
		default: (props: React.ComponentProps<typeof Real>) => {
			priorityBadgeRenders.count++;
			return <Real {...props} />;
		},
	};
});

// Kanban is covered by its own suites (rendered through this host); here it
// only has to prove which tasks `ctx.board` handed it.
vi.mock("../kanban/KanbanView", async () => {
	const { useBoard } = await import("../react");
	return {
		KanbanView: () => {
			const board = useBoard();
			return <div data-testid="kanban" data-total={board.scopeTasks().length} data-shown={board.tasks().map((t) => t.id).join(",")} />;
		},
	};
});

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

function makeTask(id: string, title: string, overrides: Partial<Task> = {}): Task {
	return {
		id, seq: Number(id.replace(/\D/g, "")) || 1, projectId: "p1", title, description: title, status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2025-01-01T00:00:00Z", updatedAt: "2025-01-01T00:00:00Z",
		customColumnId: null, labelIds: [], notes: [], history: [], ...overrides,
	};
}

const tasks = [makeTask("t1", "alpha"), makeTask("t2", "beta", { status: "completed" })];

function renderHost(props: { tasks?: Task[]; strict?: boolean; dispatch?: Dispatch<AppAction>; project?: Project; space?: Space; allProjects?: Project[] } = {}) {
	const dispatch = props.dispatch ?? vi.fn();
	const navigate = vi.fn();
	const tree = (list: Task[]) => (
		<I18nProvider>
			<BoardHost
				project={props.project ?? project}
				space={props.space}
				memberProjects={props.space ? [props.project ?? project] : undefined}
				allProjects={props.allProjects}
				tasks={list}
				dispatch={dispatch}
				navigate={navigate}
				bellCounts={new Map()}
				taskPorts={new Map()}
				taskDevServers={new Map()}
			/>
		</I18nProvider>
	);
	const wrap = (list: Task[]) => (props.strict ? <StrictMode>{tree(list)}</StrictMode> : tree(list));
	const result = render(wrap(props.tasks ?? tasks));
	return { ...result, rerenderWith: (list: Task[]) => result.rerender(wrap(list)) };
}

function registerView(id: string, opts: { supportsNarrow?: boolean; component?: React.ComponentType<{ ctx: Context }> } = {}) {
	return getAppRoot().plugin({
		name: id,
		inject: ["board", "boardViews"],
		apply(ctx: Context) {
			ctx.boardViews.register({
				id,
				label: id,
				component: opts.component ?? (() => <div data-testid={`view-${id}`} />),
				supportsNarrow: opts.supportsNarrow ?? true,
			});
		},
	});
}

beforeEach(() => {
	resetAppRootForTests();
	resetBoardViewStateCacheForTests();
	resetTaskVisibilityForTests();
	vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "all" });
	vi.mocked(api.request.setBoardFilterState).mockClear();
	resetBoardViewCommandsForTests();
	resetPreviousBoardViewsForTests();
	resetPluginsForTests();
	setHiddenControlsForTests([]);
	vi.mocked(api.request.getBoardViewState).mockResolvedValue(defaultBoardViewState());
	vi.mocked(api.request.setBoardViewState).mockClear();
	localStorage.clear();
});

describe("BoardHost", () => {
	it("renders Kanban and provides ctx.board under StrictMode", async () => {
		installIntoAppRoot([installKanbanView]);
		renderHost({ strict: true });
		expect(await screen.findByTestId("kanban")).toHaveAttribute("data-total", "2");
		await waitFor(() => expect(getBoardViewRegistry().list().map((v) => v.def.id)).toEqual(["builtin:kanban"]));
		expect(getAppRoot().board.scope).toEqual({ kind: "project", id: "p1", projectIds: ["p1"] });
		expect(getAppRoot().board.tasks().map((t) => t.id)).toEqual(["t1", "t2"]);
	});

	it("renders Kanban before any plugin has registered, once the saved visibility has settled", async () => {
		renderHost();
		expect(await screen.findByTestId("kanban")).toBeInTheDocument();
	});

	describe("filter persistence across a reload", () => {
		const search = () => screen.getByRole("textbox", { name: /search/i });
		const project2: Project = { ...project, id: "p2", name: "Second" };
		const p2Tasks = [makeTask("t7", "gamma", { projectId: "p2" }), makeTask("t8", "delta", { projectId: "p2" })];

		it("brings each project's filter back, with the funnel badge showing it", async () => {
			const first = renderHost();
			await screen.findByTestId("kanban");
			fireEvent.change(search(), { target: { value: "priority:P3 beta" } });
			first.unmount();
			const second = renderHost({ project: project2, tasks: p2Tasks });
			await screen.findByTestId("kanban");
			fireEvent.change(search(), { target: { value: "gamma" } });
			second.unmount();

			forgetRememberedFiltersInMemoryForTests();
			const reloaded = renderHost();
			await screen.findByTestId("kanban");
			expect(search()).toHaveValue("priority:P3 beta");
			expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t2");
			expect(screen.getByTestId("filter-funnel-badge")).toHaveTextContent("1");
			reloaded.unmount();

			renderHost({ project: project2, tasks: p2Tasks });
			await screen.findByTestId("kanban");
			expect(search()).toHaveValue("gamma");
			expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t7");
		});

		it("drops a label deleted since, and opens unfiltered on a corrupted value", async () => {
			const withLabels: Project = { ...project, labels: [{ id: "l1", name: "Bug", color: "#ef4444" }] };
			localStorage.setItem(rememberedFilterStorageKey("board:p1"), JSON.stringify({ v: 1, q: "label:Bug label:Removed is:retired alpha" }));
			const { unmount } = renderHost({ project: withLabels });
			await screen.findByTestId("kanban");
			await waitFor(() => expect(search()).toHaveValue("label:Bug alpha"));
			expect(JSON.parse(localStorage.getItem(rememberedFilterStorageKey("board:p1"))!).q).toBe("label:Bug alpha");
			unmount();

			forgetRememberedFiltersInMemoryForTests();
			localStorage.setItem(rememberedFilterStorageKey("board:p1"), "{not json");
			renderHost();
			await screen.findByTestId("kanban");
			expect(search()).toHaveValue("");
			expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1,t2");
			expect(screen.queryByTestId("filter-funnel-badge")).not.toBeInTheDocument();
		});
	});

	it("filters through the shared row: views get board ∩ query, all statuses", async () => {
		renderHost();
		await screen.findByTestId("kanban");
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "beta" } });
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t2");
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-total", "2");
		expect(getAppRoot().board.query).toBe("beta");
		expect(getAppRoot().board.matches(tasks[0], "alpha")).toBe(true);
	});

	describe("finished tasks the browser holds only as cards", () => {
		const card = makeTask("t2", "beta", { status: "completed", description: "", cardOnly: "bare" });

		it("fetches their descriptions once for a text search, never for a filter alone", async () => {
			vi.mocked(api.request.getFinishedTaskDescriptions).mockClear().mockResolvedValue({ t2: "needle" });
			const loaded = vi.fn();
			window.addEventListener(FINISHED_DESCRIPTIONS_EVENT, loaded);
			const { rerenderWith } = renderHost({ tasks: [tasks[0]!, card] });
			await screen.findByTestId("kanban");
			const search = screen.getByRole("textbox", { name: /search/i });
			fireEvent.change(search, { target: { value: "priority:P3" } });
			expect(api.request.getFinishedTaskDescriptions).not.toHaveBeenCalled();
			fireEvent.change(search, { target: { value: "need" } });
			fireEvent.change(search, { target: { value: "needle" } });
			await waitFor(() => expect(loaded).toHaveBeenCalledTimes(1));
			window.removeEventListener(FINISHED_DESCRIPTIONS_EVENT, loaded);
			expect((loaded.mock.calls[0]![0] as CustomEvent).detail).toEqual({ projectId: "p1", descriptions: { t2: "needle" } });
			rerenderWith([tasks[0]!, { ...card, description: "needle", cardOnly: "described" }]);
			expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t2");
			expect(api.request.getFinishedTaskDescriptions).toHaveBeenCalledTimes(1);
		});

		it("says that more matches may appear while the descriptions take their time, and stops once they are in", async () => {
			let arrive = (_: Record<string, string>) => {};
			vi.mocked(api.request.getFinishedTaskDescriptions).mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
			renderHost({ tasks: [card] });
			await screen.findByTestId("kanban");
			fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "needle" } });
			const line = "Loading descriptions of finished tasks. More matches may appear.";
			expect(screen.queryByText(line)).toBeNull();
			expect(await screen.findByText(line)).toHaveAttribute("role", "status");
			arrive({ t2: "needle" });
			await waitFor(() => expect(screen.queryByText(line)).toBeNull());
		});

		it("says so when the descriptions could not be read, and asks again once the link is back", async () => {
			vi.mocked(api.request.getFinishedTaskDescriptions).mockClear().mockRejectedValue(new Error("offline"));
			const error = vi.spyOn(toast, "error").mockImplementation(() => "id" as never);
			renderHost({ tasks: [card] });
			await screen.findByTestId("kanban");
			fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "needle" } });
			await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("offline")));
			error.mockRestore();
			expect(api.request.getFinishedTaskDescriptions).toHaveBeenCalledTimes(1);
			vi.mocked(api.request.getFinishedTaskDescriptions).mockResolvedValue({ t2: "needle" });
			fireEvent(window, new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
			await waitFor(() => expect(api.request.getFinishedTaskDescriptions).toHaveBeenCalledTimes(2));
		});

		it("gives an extension's view the whole tasks, and Kanban none it does not need", async () => {
			vi.mocked(api.request.getTasks).mockClear().mockResolvedValue([tasks[1]!]);
			const dispatch = vi.fn();
			const { unmount } = renderHost({ tasks: [card], dispatch });
			await screen.findByTestId("kanban");
			expect(api.request.getTasks).not.toHaveBeenCalled();
			unmount();

			resetBoardViewStateCacheForTests();
			vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:list"));
			registerView("ext:list");
			renderHost({ tasks: [card], dispatch });
			await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "setTasks", projectId: "p1", tasks: [tasks[1]] }));
			expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: "p1", finishedTasks: "whole" });
		});
	});

	it("hides completed and cancelled tasks from tasks() under Active, keeping scopeTasks() whole", async () => {
		const list = [...tasks, makeTask("t3", "gamma", { status: "cancelled" })];
		renderHost({ tasks: list });
		expect(await screen.findByTestId("kanban")).toHaveAttribute("data-shown", "t1,t2,t3");
		fireEvent.click(screen.getByRole("radio", { name: "Active" }));
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1");
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-total", "3");
		await waitFor(() => expect(api.request.setBoardFilterState).toHaveBeenCalledWith({ board: { kind: "project", id: "p1" }, state: { visibility: "active" } }));
		fireEvent.click(screen.getByRole("radio", { name: "All" }));
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1,t2,t3");
	});

	it("exposes the Active | All choice through ctx.board.visibility()", async () => {
		renderHost();
		await screen.findByTestId("kanban");
		expect(getAppRoot().board.visibility()).toBe("all");
		fireEvent.click(screen.getByRole("radio", { name: "Active" }));
		expect(getAppRoot().board.visibility()).toBe("active");
	});

	it("tells how many finished tasks a search hides under Active, and Show all reveals them", async () => {
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
		renderHost();
		await waitFor(() => expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1"));
		expect(screen.queryByTestId("hidden-by-visibility-notice")).not.toBeInTheDocument();
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "beta" } });
		expect(screen.getByTestId("hidden-by-visibility-notice")).toHaveTextContent("1 finished task hidden");
		expect(screen.getByRole("radiogroup")).not.toHaveClass("opacity-60");
		fireEvent.click(screen.getByRole("button", { name: "Show all" }));
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t2");
		expect(screen.queryByTestId("hidden-by-visibility-notice")).not.toBeInTheDocument();
	});

	it.each([
		["builtin:table", true],
		[ATTENTION_VIEW_ID, false],
	])("shows the hidden-tasks notice on %s only if the view does not own status visibility: %s", async (viewId, expected) => {
		const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
		const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
		try {
			installIntoAppRoot([installKanbanView, installTableView, installAttentionView]);
			vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", viewId));
			vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
			renderHost();
			await waitFor(() => expect(screen.getByRole("radio", { name: "Active" })).toHaveAttribute("aria-checked", "true"));
			await waitFor(() => expect(getAppRoot().board.visibility()).toBe("active"));
			fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "beta" } });
			await waitFor(() => expect(getAppRoot().board.query).toBe("beta"));
			if (expected) expect(await screen.findByTestId("hidden-by-visibility-notice")).toBeInTheDocument();
			else {
				await screen.findByTestId("attention-view");
				expect(screen.queryByTestId("hidden-by-visibility-notice")).not.toBeInTheDocument();
			}
		} finally {
			height.mockRestore();
			width.mockRestore();
		}
	});

	it("dims the switch while a status token overrides it", async () => {
		renderHost();
		await screen.findByTestId("kanban");
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "status:completed" } });
		expect(screen.getByRole("radiogroup")).toHaveClass("opacity-60");
	});

	it("never renders finished tasks in the first frame of a board saved as Active", async () => {
		let resolveRead!: (v: { visibility: "active" }) => void;
		vi.mocked(api.request.getBoardFilterState).mockReturnValue(new Promise((r) => { resolveRead = r; }));
		renderHost();
		expect(screen.queryByTestId("kanban")).not.toBeInTheDocument();
		expect(screen.getByRole("radiogroup")).toBeInTheDocument();
		await act(async () => resolveRead({ visibility: "active" }));
		expect(await screen.findByTestId("kanban")).toHaveAttribute("data-shown", "t1");
		expect(screen.getByRole("radio", { name: "Active" })).toHaveAttribute("aria-checked", "true");
	});

	it("keeps the user's All pick when a timed-out read lands late with a saved Active", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			let resolveRead!: (v: { visibility: "active" }) => void;
			vi.mocked(api.request.getBoardFilterState).mockReturnValue(new Promise((r) => { resolveRead = r; }));
			renderHost();
			await act(async () => { await vi.advanceTimersByTimeAsync(VISIBILITY_READ_TIMEOUT_MS); });
			expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1,t2");
			fireEvent.click(screen.getByRole("radio", { name: "All" }));
			await act(async () => resolveRead({ visibility: "active" }));
			expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1,t2");
			expect(screen.getByRole("radio", { name: "All" })).toHaveAttribute("aria-checked", "true");
			expect(api.request.setBoardFilterState).toHaveBeenCalledWith({ board: { kind: "project", id: "p1" }, state: { visibility: "all" } });
		} finally {
			warn.mockRestore();
			vi.useRealTimers();
		}
	});

	it("renders the board after a failed visibility read", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.mocked(api.request.getBoardFilterState).mockRejectedValue(new Error("old host"));
		renderHost();
		expect(await screen.findByTestId("kanban")).toHaveAttribute("data-shown", "t1,t2");
		warn.mockRestore();
	});

	it("keeps a completed parent a same-board ancestor in the Tree under Active", async () => {
		// The Tree virtualizes its rows, which needs a measurable scroll box.
		const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
		const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
		installIntoAppRoot([installKanbanView, installTreeView]);
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", TREE_VIEW_ID));
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
		const parent = makeTask("t1", "parent", { status: "completed" });
		const child = makeTask("t2", "child", { origin: { kind: "task", taskId: "t1", projectId: "p1" } });
		renderHost({ tasks: [parent, child] });
		const row = await screen.findByTestId("board-tree-row-p1#1");
		expect(row).not.toHaveAttribute("data-ghost");
		expect(row.firstElementChild).toHaveClass("opacity-60");
		expect(screen.queryByTestId(/board-tree-row-ghost:/)).not.toBeInTheDocument();
		expect(screen.queryByTestId("board-tree-empty")).not.toBeInTheDocument();
		height.mockRestore();
		width.mockRestore();
	});

	it("restores a saved Active visibility", async () => {
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
		renderHost();
		await waitFor(() => expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1"));
		expect(screen.getByRole("radio", { name: "Active" })).toHaveAttribute("aria-checked", "true");
	});

	it("lets an explicit status token bypass Active, and bringing the query back restores it", async () => {
		renderHost();
		await screen.findByTestId("kanban");
		fireEvent.click(screen.getByRole("radio", { name: "Active" }));
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1");
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "status:completed" } });
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t2");
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "" } });
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1");
	});

	it("shows a custom-column task under Active when the query names that column", async () => {
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
		const column = { id: "col-a", name: "On hold", color: "#f00", llmInstruction: "" };
		const inColumn = makeTask("t3", "gamma", { status: "completed", customColumnId: "col-a" });
		renderHost({ project: { ...project, customColumns: [column] }, tasks: [...tasks, inColumn] });
		await waitFor(() => expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t1"));
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: 'status:"On hold"' } });
		expect(screen.getByTestId("kanban")).toHaveAttribute("data-shown", "t3");
	});

	it("re-renders a memoised view on board/changed", async () => {
		installIntoAppRoot([installKanbanView]);
		const Count = memo(function Count() {
			const board = useBoard();
			return <div data-testid="count">{board.tasks().length}</div>;
		});
		registerView("ext:count", { component: Count });
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:count"));
		const { rerenderWith } = renderHost();
		expect(await screen.findByTestId("count")).toHaveTextContent("2");
		act(() => rerenderWith([...tasks, makeTask("t3", "gamma")]));
		await waitFor(() => expect(screen.getByTestId("count")).toHaveTextContent("3"));
	});

	it("hides the switcher while only one view is enabled", async () => {
		installIntoAppRoot([installKanbanView]);
		renderHost();
		await waitFor(() => expect(getBoardViewRegistry().list()).toHaveLength(1));
		expect(screen.queryByTestId("board-view-switcher")).not.toBeInTheDocument();
		expect(screen.queryByTestId("board-view-options")).not.toBeInTheDocument();
	});

	it("shows the switcher for two views and saves the pick without navigating", async () => {
		installIntoAppRoot([installKanbanView]);
		registerView("ext:list");
		renderHost();
		const switcher = await screen.findByTestId("board-view-switcher");
		fireEvent.click(switcher.querySelector("button")!);
		fireEvent.click(await screen.findByRole("option", { name: "ext:list" }));
		expect(await screen.findByTestId("view-ext:list")).toBeInTheDocument();
		await waitFor(() => expect(api.request.setBoardViewState).toHaveBeenCalledTimes(1));
		const saved = vi.mocked(api.request.setBoardViewState).mock.calls[0][0];
		expect(saved.board).toEqual({ kind: "project", id: "p1" });
		expect(saved.state.savedViews.find((v) => v.id === saved.state.slots.wide)?.viewType).toBe("ext:list");
	});

	it("reports a picked extension view to telemetry only as third_party (telemetry rule 1)", async () => {
		installIntoAppRoot([installKanbanView]);
		registerView("acme-secret:roadmap");
		vi.mocked(trackEvent).mockClear();
		renderHost();
		const switcher = await screen.findByTestId("board-view-switcher");
		fireEvent.click(switcher.querySelector("button")!);
		fireEvent.click(await screen.findByRole("option", { name: "acme-secret:roadmap" }));
		await screen.findByTestId("view-acme-secret:roadmap");
		fireEvent.click(switcher.querySelector("button")!);
		fireEvent.click(await screen.findByRole("option", { name: "Kanban" }));
		expect(vi.mocked(trackEvent).mock.calls).toEqual([
			["board_view_selected", { view: "third_party" }],
			["board_view_selected", { view: "builtin:kanban" }],
		]);
		expect(JSON.stringify(vi.mocked(trackEvent).mock.calls)).not.toMatch(/acme|secret|roadmap/);
	});

	it("hides the switcher in Simplify mode", async () => {
		setHiddenControlsForTests([]);
		const { syncHiddenControlsFromGlobalSettings } = await import("../../hidden-controls");
		syncHiddenControlsFromGlobalSettings({ simplifiedMode: true });
		installIntoAppRoot([installKanbanView]);
		registerView("ext:list");
		renderHost();
		await waitFor(() => expect(getBoardViewRegistry().list()).toHaveLength(2));
		expect(screen.queryByTestId("board-view-switcher")).not.toBeInTheDocument();
		syncHiddenControlsFromGlobalSettings({ simplifiedMode: false });
	});

	it("falls back to Kanban when a view crashes, keeping the saved choice", async () => {
		vi.spyOn(console, "error").mockImplementation(() => {});
		installIntoAppRoot([installKanbanView]);
		registerView("ext:boom", { component: () => { throw new Error("boom"); } });
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:boom"));
		renderHost();
		expect(await screen.findByRole("alert")).toBeInTheDocument();
		expect(screen.getByTestId("kanban")).toBeInTheDocument();
		expect(api.request.setBoardViewState).not.toHaveBeenCalled();
	});

	it("[dispose] falls back to Kanban when the plugin behind the shown view unloads, keeping the saved choice", async () => {
		installIntoAppRoot([installKanbanView]);
		const fiber = registerView("ext:leaving");
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:leaving"));
		renderHost();
		expect(await screen.findByTestId("view-ext:leaving")).toBeInTheDocument();
		await act(async () => {
			await fiber.dispose();
		});
		expect(screen.queryByTestId("view-ext:leaving")).toBeNull();
		expect(screen.getByTestId("kanban")).toBeInTheDocument();
		expect(api.request.setBoardViewState).not.toHaveBeenCalled();
	});

	// An undeclared view id unloads the extension before it can crash, so no error boundary fires.
	it("says which extension failed when its saved view falls back to Kanban, and links to the settings", async () => {
		installIntoAppRoot([installKanbanView]);
		setExtensionLoadForTests("gone", { state: "failed", error: "registered an undeclared board view" });
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "gone:main"));
		const opened = vi.fn();
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
		renderHost();
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("Extension “gone” failed to load, so the board is shown as Kanban.");
		expect(screen.getByTestId("kanban")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Manage views…" }));
		expect(opened).toHaveBeenCalled();
		window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
		expect(api.request.setBoardViewState).not.toHaveBeenCalled();
	});

	it("withdraws ctx.board on unmount, which stops plugins that inject it", async () => {
		installIntoAppRoot([installKanbanView]);
		const { unmount } = renderHost();
		await waitFor(() => expect(getBoardViewRegistry().list()).toHaveLength(1));
		unmount();
		await waitFor(() => expect(getBoardViewRegistry().list()).toHaveLength(0));
		expect(getAppRoot().get("board")).toBeUndefined();
	});

	it("creates a label project-wide and hands it back; a failure rejects", async () => {
		const dispatch = vi.fn();
		renderHost({ dispatch });
		const label = { id: "l1", name: "Ops", color: "#fff" };
		vi.mocked(api.request.createLabel).mockResolvedValueOnce(label);
		await expect(getAppRoot().board.createLabel("p1", "Ops")).resolves.toEqual(label);
		expect(api.request.createLabel).toHaveBeenCalledWith({ projectId: "p1", name: "Ops" });
		expect(dispatch).toHaveBeenCalledWith({ type: "updateProject", project: { ...project, labels: [label] } });

		vi.mocked(api.request.createLabel).mockRejectedValueOnce(new Error("nope"));
		await expect(getAppRoot().board.createLabel("p1", "Ops")).rejects.toThrow("nope");
		await expect(getAppRoot().board.createLabel("elsewhere", "Ops")).rejects.toThrow(/not on this board/);
	});
	it("lists the config's lanes by default and adds occupied hidden built-ins on request", () => {
		const ops: Project = { ...project, kind: "virtual" };
		renderHost({ project: ops, tasks: [makeTask("t1", "alpha", { status: "review-by-ai" })] });
		const statuses = (opts?: { includeOccupied?: boolean }) =>
			getAppRoot().board.columns(opts).flatMap((slot) => (slot.type === "builtin" ? [slot.status] : []));
		expect(statuses()).not.toContain("review-by-ai");
		expect(statuses({ includeOccupied: true })).toContain("review-by-ai");
	});

	it("resolves lineage nodes off the board: null while loading, then the node or 'deleted'", async () => {
		_resetTaskLineageStoreForTest();
		let resolveIndex: ((index: unknown) => void) | undefined;
		vi.mocked(api.request.getTaskLineage).mockImplementationOnce(() => new Promise((resolve) => { resolveIndex = resolve; }) as never);
		const secret = { ...project, id: "p9", name: "Secret", sensitive: true };
		const parent = { id: "x1", projectId: "p9", projectName: "Secret", seq: 77, variantIndex: null, status: "in-progress", title: "Hidden plan" };
		renderHost({ allProjects: [project, secret] });
		expect(getAppRoot().board.lineageNode("x1")).toBeNull();
		await waitFor(() => expect(resolveIndex).toBeTypeOf("function"));
		expect(getAppRoot().board.lineageNode("x1")).toBeNull();
		await act(async () => {
			resolveIndex!({ nodes: [parent], edges: [] });
		});
		await waitFor(() => expect(getAppRoot().board.lineageNode("x1")).toMatchObject({ seq: 77, title: "Hidden plan" }));
		expect(getAppRoot().board.lineageNode("gone")).toBe("deleted");
		act(() => setStreamerMode(true));
		try {
			expect(getAppRoot().board.lineageNode("x1")).toMatchObject({ seq: 77, projectName: "Secret", title: null });
		} finally {
			act(() => setStreamerMode(false));
		}
	});

	it("hands views the whole epic registry, archived epics included, in registry order", async () => {
		_resetEpicStoresForTest();
		const epics = [
			{ id: "e2", name: "Payments v2", color: "#22c55e", archived: false, createdAt: 2 },
			{ id: "e1", name: "Old launch", color: "#ef4444", archived: true, createdAt: 1 },
		];
		vi.mocked(api.request.getEpics).mockResolvedValueOnce({ version: 1, epics });
		renderHost();
		await waitFor(() => expect(getAppRoot().board.epics()).toEqual(epics));
	});

	it("hands views the real task card through ctx.board.TaskCard", async () => {
		function Cards() {
			const board = useBoard();
			const Card = board.TaskCard;
			return <>{board.tasks().map((task) => <Card key={task.id} task={task} />)}</>;
		}
		registerView("ext:cards", { component: Cards });
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:cards"));
		renderHost();
		expect(await screen.findByText("alpha")).toBeInTheDocument();
	});

	it("re-renders only the card whose task changed, not every card on the board", async () => {
		const onDragStart = () => {};
		function Cards() {
			const board = useBoard();
			const Card = board.TaskCard;
			return <>{board.tasks().map((task) => <Card key={task.id} task={task} onDragStart={onDragStart} />)}</>;
		}
		registerView("ext:cards", { component: Cards });
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:cards"));
		const list = Array.from({ length: 20 }, (_, i) => makeTask(`t${i + 1}`, `task ${i + 1}`));
		const { rerenderWith } = renderHost({ tasks: list });
		expect(await screen.findByText("task 20")).toBeInTheDocument();
		await act(async () => {});

		priorityBadgeRenders.count = 0;
		rerenderWith(list.map((task) => (task.id === "t7" ? { ...task, title: "renamed" } : task)));
		expect(await screen.findByText("renamed")).toBeInTheDocument();
		await act(async () => {});

		// A fresh closure, a board-wide Map, or a dropped memo each re-render all 20 cards.
		expect(priorityBadgeRenders.count).toBe(1);
	});

	describe("cards with lineage and variants", () => {
		const onDragStart = () => {};
		function Cards() {
			const board = useBoard();
			const Card = board.TaskCard;
			return <>{board.tasks().map((task) => <Card key={task.id} task={task} onDragStart={onDragStart} />)}</>;
		}
		const lineageNode = (task: Task) => ({ id: task.id, projectId: "p1", projectName: "Project", seq: task.seq, variantIndex: null, status: task.status, title: task.title });
		// t1 is the parent of t2 and t3; t5 and t6 are two variants of one group; t9 is blocked by t10.
		const board = () => {
			const list = Array.from({ length: 10 }, (_, i) => makeTask(`t${i + 1}`, `task ${i + 1}`, { status: "in-progress" }));
			for (const child of [list[1], list[2]]) child.origin = { kind: "task", taskId: "t1", projectId: "p1" };
			Object.assign(list[4], { seq: 5, groupId: "g5", variantIndex: 1 });
			Object.assign(list[5], { seq: 5, groupId: "g5", variantIndex: 2 });
			list[8].relations = [{ type: "blocked-by", taskId: "t10" }];
			return list;
		};
		async function renderCards(list: Task[]) {
			_resetTaskLineageStoreForTest();
			vi.mocked(api.request.getTaskLineage).mockResolvedValue({
				nodes: list.slice(0, 3).map(lineageNode),
				edges: [{ childId: "t2", parentId: "t1" }, { childId: "t3", parentId: "t1" }],
			} as never);
			registerView("ext:cards", { component: Cards });
			vi.mocked(api.request.getBoardViewState).mockResolvedValue(withViewType(defaultBoardViewState(), "wide", "ext:cards"));
			const host = renderHost({ tasks: list });
			expect(await screen.findAllByTestId("task-card-lineage-parent")).toHaveLength(2);
			expect(screen.getByTestId("task-card-lineage-children").textContent).toContain("2");
			expect(screen.getByTestId("variant-indicator-t5")).toBeInTheDocument();
			await act(async () => {});
			return host;
		}

		it("re-renders only the changed card when its neighbours carry lineage or variants", async () => {
			const list = board();
			const { rerenderWith } = await renderCards(list);

			priorityBadgeRenders.count = 0;
			rerenderWith(list.map((task) => (task.id === "t8" ? { ...task, title: "renamed" } : task)));
			expect(await screen.findByText("renamed")).toBeInTheDocument();
			await act(async () => {});

			// Fresh lineage objects, a rebuilt variant group or dependency summary re-render the cards that have them.
			expect(priorityBadgeRenders.count).toBe(1);
		});

		it("re-renders a dependent when the task it depends on changes", async () => {
			const list = board();
			const { rerenderWith } = await renderCards(list);

			priorityBadgeRenders.count = 0;
			rerenderWith(list.map((task) => (task.id === "t10" ? { ...task, title: "renamed target" } : task)));
			expect(await screen.findByText("renamed target")).toBeInTheDocument();
			await act(async () => {});

			// The target and its dependent t9, whose summary carries the target's title.
			expect(priorityBadgeRenders.count).toBe(2);
		});

		it("re-renders a variant's siblings when it changes, so their dots follow", async () => {
			const list = board();
			const { rerenderWith } = await renderCards(list);
			const siblingDot = () => screen.getByTestId("variant-indicator-t5-dot-t6").style.background;
			const before = siblingDot();

			priorityBadgeRenders.count = 0;
			rerenderWith(list.map((task) => (task.id === "t6" ? { ...task, status: "user-questions" } : task)));
			await waitFor(() => expect(siblingDot()).not.toBe(before));
			await act(async () => {});

			// The moved variant and its sibling, nothing else.
			expect(priorityBadgeRenders.count).toBe(2);
		});
	});

	it("moves to a custom column optimistically, reporting progress, and reverts on failure", async () => {
		const dispatch = vi.fn();
		renderHost({ dispatch });
		const moving = vi.fn();
		vi.mocked(api.request.moveTaskToCustomColumn).mockRejectedValueOnce(new Error("nope"));
		await act(() => getAppRoot().board.moveTask("t1", { customColumnId: "col-a" }, { onMovingChange: moving }));
		expect(dispatch).toHaveBeenNthCalledWith(1, { type: "updateTask", task: { ...tasks[0], customColumnId: "col-a" } });
		expect(dispatch).toHaveBeenLastCalledWith({ type: "updateTask", task: tasks[0] });
		expect(moving.mock.calls).toEqual([[true], [false]]);
	});

	it("reorders a project board's columns and refuses column edits on a space board", async () => {
		const dispatch = vi.fn();
		const { unmount } = renderHost({ dispatch });
		await act(() => getAppRoot().board.reorderColumns(["completed", "todo"]));
		expect(api.request.reorderColumns).toHaveBeenCalledWith({ projectId: "p1", columnOrder: ["completed", "todo"] });
		expect(dispatch).toHaveBeenCalledWith({ type: "updateProject", project: { ...project, customColumns: [], columnOrder: ["completed", "todo"] } });
		unmount();

		const space = { id: "s1", name: "Space", projectIds: ["p1"] } as unknown as Space;
		renderHost({ space });
		await expect(getAppRoot().board.reorderColumns(["todo"])).rejects.toThrow(/space board/);
		await expect(getAppRoot().board.createColumn()).rejects.toThrow(/space board/);
	});

	it("follows the settings push for the sort order", async () => {
		renderHost();
		await waitFor(() => expect(getAppRoot().board.preferences().taskSortOrder).toBe("oldest-first"));
		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:globalSettingsUpdated", { detail: { taskSortOrder: "newest-first", tipsDisabled: true } }));
		});
		expect(getAppRoot().board.preferences()).toEqual({ taskSortOrder: "newest-first", tipsDisabled: true });
	});
	it("creates a column once even when the project push lands before the RPC returns", async () => {
		const dispatch = vi.fn();
		const column = { id: "col-new", name: "New Column", color: "#f00", llmInstruction: "" };
		const pushed: Project = { ...project, customColumns: [column], columnOrder: ["todo", "col-new", "completed"] };
		const host = (p: Project) => (
			<I18nProvider>
				<BoardHost project={p} tasks={tasks} dispatch={dispatch} navigate={vi.fn()} bellCounts={new Map()} taskPorts={new Map()} taskDevServers={new Map()} />
			</I18nProvider>
		);
		const { rerender } = render(host(project));
		vi.mocked(api.request.createCustomColumn).mockImplementationOnce(async () => {
			act(() => rerender(host(pushed)));
			return column;
		});
		await expect(getAppRoot().board.createColumn()).resolves.toBe("col-new");
		const reorders = vi.mocked(api.request.reorderColumns).mock.calls;
		const order: string[] = reorders[reorders.length - 1][0].columnOrder;
		expect(order.filter((id) => id === "col-new")).toHaveLength(1);
		expect(order.indexOf("col-new")).toBe(order.indexOf("completed") - 1);
		const update = dispatch.mock.calls[dispatch.mock.calls.length - 1][0] as { project: Project };
		expect(update.project.customColumns).toEqual([column]);
	});
	describe("filter-bar gutter for the readable-width Tree view", () => {
		const filterBar = () => document.querySelector<HTMLElement>('[data-help-id="board.filter-bar"]')!;

		it("lines the bar up with Tree, and keeps px-6 for every other view", async () => {
			installIntoAppRoot([installKanbanView]);
			registerView("builtin:table");
			registerView("builtin:tree");
			registerView("ext:list");
			renderHost();
			await screen.findByTestId("board-view-switcher");
			expect(filterBar()).toHaveClass("px-6");
			act(() => runBoardViewCommand({ kind: "pick", viewId: "builtin:tree" }));
			await screen.findByTestId("view-builtin:tree");
			expect(filterBar().className).toContain(READABLE_GUTTER);
			expect(filterBar()).not.toHaveClass("px-6");
			for (const viewId of ["builtin:table", "ext:list"]) {
				act(() => runBoardViewCommand({ kind: "pick", viewId }));
				await screen.findByTestId(`view-${viewId}`);
				expect(filterBar()).toHaveClass("px-6");
			}
		});
	});

	describe("board-view commands (v chord, menu, palette)", () => {
		it("answers commands only while mounted", async () => {
			installIntoAppRoot([installKanbanView]);
			const { unmount } = renderHost();
			expect(isBoardMounted()).toBe(true);
			unmount();
			expect(isBoardMounted()).toBe(false);
		});

		it("v N picks the Nth offered view; out of range does nothing", async () => {
			installIntoAppRoot([installKanbanView]);
			registerView("ext:a");
			registerView("ext:b");
			renderHost();
			await screen.findByTestId("board-view-switcher");
			act(() => runBoardViewCommand({ kind: "nth", n: 3 }));
			expect(await screen.findByTestId("view-ext:b")).toBeInTheDocument();
			act(() => runBoardViewCommand({ kind: "nth", n: 9 }));
			expect(screen.getByTestId("view-ext:b")).toBeInTheDocument();
		});

		it("v v toggles back to the previous view, and again", async () => {
			installIntoAppRoot([installKanbanView]);
			registerView("ext:a");
			renderHost();
			await screen.findByTestId("board-view-switcher");
			act(() => runBoardViewCommand({ kind: "previous" }));
			expect(screen.getByTestId("kanban")).toBeInTheDocument();
			act(() => runBoardViewCommand({ kind: "nth", n: 2 }));
			expect(await screen.findByTestId("view-ext:a")).toBeInTheDocument();
			act(() => runBoardViewCommand({ kind: "previous" }));
			expect(await screen.findByTestId("kanban")).toBeInTheDocument();
			act(() => runBoardViewCommand({ kind: "previous" }));
			expect(await screen.findByTestId("view-ext:a")).toBeInTheDocument();
		});

		it("picks a view by id and says so when the board does not offer it", async () => {
			const info = vi.spyOn(toast, "info").mockImplementation(() => "");
			installIntoAppRoot([installKanbanView]);
			registerView("ext:a");
			registerView("ext:wide-only", { supportsNarrow: false });
			renderHost();
			await screen.findByTestId("board-view-switcher");
			act(() => runBoardViewCommand({ kind: "pick", viewId: "ext:a" }));
			expect(await screen.findByTestId("view-ext:a")).toBeInTheDocument();
			act(() => runBoardViewCommand({ kind: "pick", viewId: "ext:missing" }));
			expect(info).toHaveBeenCalledTimes(1);
			expect(screen.getByTestId("view-ext:a")).toBeInTheDocument();
			info.mockRestore();
		});

		it("ends the switcher with Manage views…, which opens Settings → Extensions", async () => {
			installIntoAppRoot([installKanbanView]);
			registerView("ext:a");
			const opened = vi.fn();
			window.addEventListener("dev3:openSettingsSection", opened);
			renderHost();
			const switcher = await screen.findByTestId("board-view-switcher");
			fireEvent.click(switcher.querySelector("button")!);
			fireEvent.click(await screen.findByRole("option", { name: "Manage views…" }));
			window.removeEventListener("dev3:openSettingsSection", opened);
			expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("extensions");
			expect(screen.getByTestId("kanban")).toBeInTheDocument();
			expect(api.request.setBoardViewState).not.toHaveBeenCalled();
		});

		it("runs a command sent before the board mounted", async () => {
			installIntoAppRoot([installKanbanView]);
			registerView("ext:a");
			runBoardViewCommand({ kind: "pick", viewId: "ext:a" });
			renderHost();
			expect(await screen.findByTestId("view-ext:a")).toBeInTheDocument();
		});
	});
});
