import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Context } from "cordis";
import type { Epic, Project, Task } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";
import { BoardService, type BoardActions, type BoardAllActions, type BoardLineageNode, type BoardModel } from "../../board-service";
import { SlotComponent } from "../../../plugins/SlotHost";
import { BoardViewRegistry } from "../../registry";
import { installTreeView, TREE_VIEW_ID } from "..";
import { TreeOptions } from "../TreeOptions";

vi.mock("../../../rpc", () => ({ api: { request: {} } }));

const alpha = {
	id: "p1", name: "Alpha", path: "/tmp/p1", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2026-01-01T00:00:00Z", labels: [], customColumns: [],
} as Project;

function task(id: string, seq: number, overrides: Partial<Task> = {}): Task {
	return {
		id, seq, projectId: "p1", title: `Task ${seq}`, description: "", status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z",
		labelIds: [], ...overrides,
	} as Task;
}

const childOf = (parentId: string, projectId = "p1") => ({ origin: { kind: "task" as const, taskId: parentId, projectId } });

function actions(): { [K in keyof BoardActions]: ReturnType<typeof vi.fn> } {
	return {
		openTask: vi.fn(), openContextMenu: vi.fn(), moveTask: vi.fn(), setPriority: vi.fn(), setLabels: vi.fn(),
		createLabel: vi.fn(), createTask: vi.fn(), launch: vi.fn(), remove: vi.fn(),
	};
}

interface Setup {
	tasks?: Task[];
	scopeTasks?: Task[];
	query?: string;
	formFactor?: "wide" | "narrow";
	layout?: unknown;
	lineage?: Record<string, BoardLineageNode>;
	epics?: Epic[];
}

async function renderTree(setup: Setup = {}) {
	const layouts = new Map<string, unknown>(setup.layout ? [[TREE_VIEW_ID, setup.layout]] : []);
	const act$ = actions();
	const tasks = setup.tasks ?? [];
	const model: BoardModel = {
		scope: { kind: "project", id: "p1", projectIds: ["p1"] },
		formFactor: setup.formFactor ?? "wide",
		query: setup.query ?? "",
		setQuery: vi.fn(),
		scopeTasks: setup.scopeTasks ?? tasks,
		visibility: "all",
		tasks,
		matches: () => false,
		lineageNode: (id) => setup.lineage?.[id] ?? "deleted",
		columns: [],
		occupiedColumns: [],
		labels: [],
		agents: [],
		projects: [alpha],
		epics: setup.epics ?? [],
		layout: (id) => layouts.get(id),
		setLayout: vi.fn((id: string, layout: unknown) => layouts.set(id, layout)),
		preferences: { taskSortOrder: "newest-first", tipsDisabled: true },
		actions: act$ as unknown as BoardAllActions,
	};
	const root = new Context();
	new BoardViewRegistry(root);
	root.provide("board", new BoardService({ current: model }, () => null));
	installTreeView(root);
	const view = await vi.waitFor(() => root.boardViews.get(TREE_VIEW_ID) ?? Promise.reject(new Error("not registered")));
	const ui$ = render(
		<I18nProvider>
			<SlotComponent ctx={view.ctx} component={view.def.component} />
		</I18nProvider>,
	);
	const rerender = () => act(() => {
		root.emit("board/changed");
	});
	const renderOptions = () => render(
		<I18nProvider>
			<SlotComponent ctx={view.ctx} component={TreeOptions} />
		</I18nProvider>,
	);
	return { ...ui$, view, model, actions: act$, layouts, rerender, renderOptions };
}

beforeAll(() => {
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1200);
});
afterAll(() => {
	vi.restoreAllMocks();
});

const rowKeys = () => screen.queryAllByRole("treeitem").map((el) => el.dataset.testid!.replace("board-tree-row-", ""));

const family = [
	task("root", 1, { title: "Coordinate" }),
	task("kid", 2, childOf("root")),
	task("grandkid", 3, childOf("kid")),
	task("solo", 4),
];

describe("Tree board view", () => {
	it("starts collapsed: roots only, newest first, with a count of what is inside", async () => {
		await renderTree({ tasks: family });
		expect(rowKeys()).toEqual(["p1#4", "p1#1"]);
		const root = screen.getByTestId("board-tree-row-p1#1");
		expect(root).toHaveAttribute("aria-expanded", "false");
		expect(within(root).getByText("+2 inside")).toBeInTheDocument();
	});

	it("expands from the chevron and persists the open node in the view layout", async () => {
		const { layouts, rerender, actions } = await renderTree({ tasks: family });
		fireEvent.click(screen.getByTestId("board-tree-toggle-p1#1"));
		expect(layouts.get(TREE_VIEW_ID)).toEqual({ groupBy: "none", expanded: ["p1#1"], lineageOnly: false, groupOpen: {} });
		rerender();
		expect(rowKeys()).toEqual(["p1#4", "p1#1", "p1#2"]);
		expect(actions.openTask).not.toHaveBeenCalled();
	});

	it("opens a task on click and its context menu on right-click", async () => {
		const { actions } = await renderTree({ tasks: family });
		fireEvent.click(screen.getByTestId("board-tree-row-p1#1"));
		expect(actions.openTask).toHaveBeenCalledWith("root");
		fireEvent.contextMenu(screen.getByTestId("board-tree-row-p1#4"), { clientX: 5, clientY: 6 });
		expect(actions.openContextMenu).toHaveBeenCalledWith("solo", { x: 5, y: 6 });
	});

	it("shows a parent from another project as a ghost that never opens", async () => {
		const far: BoardLineageNode = { id: "far", projectId: "p9", projectName: "Elsewhere", seq: 900, variantIndex: null, status: "todo", title: "Far plan" };
		const { actions } = await renderTree({ tasks: [task("a", 1, childOf("far", "p9"))], lineage: { far } });
		const ghost = screen.getByTestId("board-tree-row-ghost:p9#900");
		expect(ghost).toHaveAttribute("data-ghost");
		expect(within(ghost).getByText("Far plan")).toBeInTheDocument();
		expect(within(ghost).getByText("Elsewhere")).toBeInTheDocument();
		fireEvent.click(ghost);
		expect(actions.openTask).not.toHaveBeenCalled();
	});

	it("opens ancestors of a query hit and dims them as context", async () => {
		await renderTree({ tasks: [family[2]], scopeTasks: family, query: "Task 3" });
		expect(rowKeys()).toEqual(["p1#1", "p1#2", "p1#3"]);
		expect(screen.getByTestId("board-tree-row-p1#1").firstElementChild).toHaveClass("opacity-60");
	});
});
