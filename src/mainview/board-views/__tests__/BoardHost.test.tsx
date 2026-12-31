import { StrictMode, type Dispatch } from "react";
import type { AppAction } from "../../state";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { Project, Space, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { FINISHED_DESCRIPTIONS_EVENT } from "../../finished-task-details";
import { trackEvent } from "../../analytics";
import { setHiddenControlsForTests } from "../../hidden-controls";
import BoardHost from "../BoardHost";
import { getAppRoot, installIntoAppRoot, resetAppRootForTests } from "../../plugins/root";
import { installKanbanView } from "../kanban";
import { resetBoardViewStateCacheForTests } from "../useBoardViewState";
import { VISIBILITY_READ_TIMEOUT_MS, resetTaskVisibilityForTests } from "../useTaskVisibility";
import { defaultBoardViewState, withViewType } from "../../../shared/board-view-state";
import { resetBoardViewCommandsForTests } from "../view-commands";
import { resetPreviousBoardViewsForTests } from "../BoardHost";
import { resetPluginsForTests, setExtensionLoadForTests } from "../../plugins/runtime";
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

		it("shows the board to an extension only once it holds their texts", async () => {
			setExtensionLoadForTests("theirs", { state: "loaded" });
			const whole = { ...card, description: "all of it", cardOnly: undefined };
			vi.mocked(api.request.getTasks).mockClear().mockResolvedValue([whole]);
			const dispatch = vi.fn();
			const { rerenderWith } = renderHost({ tasks: [tasks[0]!, card], dispatch });
			expect(screen.queryByTestId("kanban")).toBeNull();
			await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "setTasks", projectId: "p1", tasks: [tasks[0], whole] }));
			expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: "p1", finishedTasks: "whole", taskIds: ["t2"] });
			rerenderWith([tasks[0]!, whole]);
			await screen.findByTestId("kanban");
			// A card that comes later does not take the board away again.
			rerenderWith([tasks[0]!, whole, { ...card, id: "t3" }]);
			expect(screen.getByTestId("kanban")).toBeInTheDocument();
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

	it("reorders a project board's columns without rewriting customColumns, and refuses column edits on a space board", async () => {
		const dispatch = vi.fn();
		const design = { id: "col-design", name: "Design", color: "#f00", llmInstruction: "" };
		const research = { id: "col-research", name: "Research", color: "#0f0", llmInstruction: "" };
		const withCustom: Project = { ...project, customColumns: [design, research] };
		const { unmount } = renderHost({ dispatch, project: withCustom });
		await act(() => getAppRoot().board.reorderColumns(["todo", "col-research", "col-design", "completed"]));
		expect(api.request.reorderColumns).toHaveBeenCalledWith({
			projectId: "p1",
			columnOrder: ["todo", "col-research", "col-design", "completed"],
		});
		expect(dispatch).toHaveBeenCalledWith({
			type: "updateProject",
			project: { ...withCustom, customColumns: [design, research], columnOrder: ["todo", "col-research", "col-design", "completed"] },
		});
		unmount();

		const space = { id: "s1", name: "Space", projectIds: ["p1"] } as unknown as Space;
		renderHost({ space });
		await expect(getAppRoot().board.reorderColumns(["todo"])).rejects.toThrow(/space board/);
		await expect(getAppRoot().board.createColumn()).rejects.toThrow(/space board/);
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
});
