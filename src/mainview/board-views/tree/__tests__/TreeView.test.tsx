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
	it("registers as builtin:tree with narrow support and a View options panel", async () => {
		const { view } = await renderTree();
		expect(view.def).toMatchObject({ id: "builtin:tree", label: "boardView.tree", supportsNarrow: true, Options: TreeOptions });
		expect(screen.getByTestId("board-tree-empty")).toHaveTextContent("No tasks on this board yet.");
	});

	it("tells a filtered-out board apart from an empty one", async () => {
		await renderTree({ tasks: [], scopeTasks: [task("t1", 1)] });
		expect(screen.getByTestId("board-tree-empty")).toHaveTextContent("No tasks match the filter.");
	});

	it("starts collapsed: roots only, newest first, with a count of what is inside", async () => {
		await renderTree({ tasks: family });
		expect(rowKeys()).toEqual(["p1#4", "p1#1"]);
		const root = screen.getByTestId("board-tree-row-p1#1");
		expect(root).toHaveAttribute("aria-expanded", "false");
		expect(within(root).getByText("+2 inside")).toBeInTheDocument();
	});

	it("pins a live coordinator root on top and marks it with the role chip", async () => {
		await renderTree({ tasks: [task("coord", 1, { taskType: "coordinator", status: "in-progress" }), task("new", 2)] });
		expect(rowKeys()).toEqual(["p1#1", "p1#2"]);
		expect(within(screen.getByTestId("board-tree-row-p1#1")).getByTestId("board-tree-coordinator-chip")).toBeInTheDocument();
		expect(within(screen.getByTestId("board-tree-row-p1#2")).queryByTestId("board-tree-coordinator-chip")).toBeNull();
	});

	it("names the coordinator role in the row's accessible name, and only there", async () => {
		await renderTree({ tasks: [task("coord", 1, { title: "Release plan", taskType: "coordinator", status: "in-progress" }), task("plain", 2, { title: "Fix bug" })] });
		expect(screen.getByRole("treeitem", { name: /Coordinator Release plan/ })).toBeInTheDocument();
		expect(screen.getByRole("treeitem", { name: /Fix bug/ }).getAttribute("aria-label")).not.toMatch(/Coordinator/);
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

	it("re-prioritises from the row's badge: neither the click nor the picker's keys reach the row", async () => {
		const { actions } = await renderTree({ tasks: family });
		const row = screen.getByTestId("board-tree-row-p1#4");
		const badge = within(row).getByRole("button", { name: /Priority P3/ });
		// The row is the Tab stop; a second stop per row would double the walk.
		expect(badge).toHaveAttribute("tabindex", "-1");
		fireEvent.keyDown(badge, { key: "Enter" });
		fireEvent.click(badge);
		const menu = screen.getByRole("menu");
		fireEvent.keyDown(within(menu).getAllByRole("menuitemradio")[0], { key: "ArrowDown" });
		fireEvent.click(within(menu).getByRole("menuitemradio", { name: /P1/ }));
		expect(actions.setPriority).toHaveBeenCalledWith("solo", "P1");
		expect(actions.openTask).not.toHaveBeenCalled();
	});

	it("treats a macOS Ctrl+click as a right click: menu only, task stays closed", async () => {
		const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		onTestFinished(() => platform.mockRestore());
		const { actions } = await renderTree({ tasks: family });
		const row = screen.getByTestId("board-tree-row-p1#4");
		fireEvent.contextMenu(row, { clientX: 5, clientY: 6, ctrlKey: true });
		fireEvent.click(row, { ctrlKey: true });
		expect(actions.openContextMenu).toHaveBeenCalledWith("solo", { x: 5, y: 6 });
		expect(actions.openTask).not.toHaveBeenCalled();
	});

	it("keeps the nested count beside the title so status, priority and age stay in columns", async () => {
		await renderTree({ tasks: family });
		const root = screen.getByTestId("board-tree-row-p1#1");
		const nested = within(root).getByText("+2 inside");
		expect(nested.parentElement).toContainElement(within(root).getByText("Coordinate"));
		expect(root.firstElementChild?.lastElementChild).not.toContainElement(nested);
	});

	it("draws one indent guide per ancestor level", async () => {
		const chain = [task("t0", 1), task("t1", 2, childOf("t0")), task("t2", 3, childOf("t1"))];
		await renderTree({ tasks: chain, layout: { expanded: ["p1#1", "p1#2"] } });
		const deepest = screen.getByTestId("board-tree-row-p1#3").firstElementChild as HTMLElement;
		expect(deepest.style.paddingInlineStart).toBe("3rem");
		expect(deepest.querySelectorAll(":scope > span.bg-edge")).toHaveLength(2);
	});

	it("drives expand and collapse from the keyboard like a tree", async () => {
		const { layouts, rerender } = await renderTree({ tasks: family });
		fireEvent.keyDown(screen.getByTestId("board-tree-row-p1#1"), { key: "ArrowRight" });
		expect((layouts.get(TREE_VIEW_ID) as { expanded: string[] }).expanded).toEqual(["p1#1"]);
		rerender();
		fireEvent.keyDown(screen.getByTestId("board-tree-row-p1#1"), { key: "ArrowLeft" });
		expect((layouts.get(TREE_VIEW_ID) as { expanded: string[] }).expanded).toEqual([]);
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

	it("collapses variants into one row with a dot per attempt", async () => {
		await renderTree({ tasks: [task("v1", 7, { groupId: "g", variantIndex: 1 }), task("v2", 7, { groupId: "g", variantIndex: 2 })] });
		expect(rowKeys()).toEqual(["p1#7"]);
		expect(screen.getByRole("img", { name: "2 variants" })).toBeInTheDocument();
	});

	it("opens ancestors of a query hit and dims them as context", async () => {
		await renderTree({ tasks: [family[2]], scopeTasks: family, query: "Task 3" });
		expect(rowKeys()).toEqual(["p1#1", "p1#2", "p1#3"]);
		expect(screen.getByTestId("board-tree-row-p1#1").firstElementChild).toHaveClass("opacity-60");
	});

	it("caps the narrow outline's indent at three levels and labels deeper rows", async () => {
		const chain = [task("t0", 1), ...[2, 3, 4, 5].map((seq) => task(`t${seq - 1}`, seq, childOf(`t${seq - 2}`)))];
		await renderTree({ tasks: chain, formFactor: "narrow", layout: { expanded: ["p1#1", "p1#2", "p1#3", "p1#4"] } });
		const deepest = screen.getByTestId("board-tree-row-p1#5");
		expect(deepest).toHaveAttribute("aria-level", "5");
		expect(within(deepest).getByText("L5")).toBeInTheDocument();
		expect((deepest.firstElementChild as HTMLElement).style.paddingInlineStart).toBe("3.75rem");
	});

	it("View options: lineage-only hides standalone roots; expand all and collapse all", async () => {
		const { layouts, renderOptions, rerender } = await renderTree({ tasks: family });
		renderOptions();
		fireEvent.click(screen.getByTestId("board-tree-option-lineage-only"));
		rerender();
		expect(rowKeys()).toEqual(["p1#1"]);
		fireEvent.click(screen.getByTestId("board-tree-expand-all"));
		expect((layouts.get(TREE_VIEW_ID) as { expanded: string[] }).expanded).toEqual(["p1#1", "p1#2"]);
		rerender();
		expect(rowKeys()).toEqual(["p1#1", "p1#2", "p1#3"]);
		fireEvent.click(screen.getByTestId("board-tree-collapse-all"));
		rerender();
		expect(rowKeys()).toEqual(["p1#1"]);
	});

	describe("group by epic", () => {
		const payments: Epic = { id: "e1", name: "Payments v2", color: "#22c55e", archived: false, createdAt: 1 };
		const legacy: Epic = { id: "e0", name: "Legacy", color: "#ef4444", archived: true, createdAt: 0 };
		const grouped = [
			task("root", 1, { epicId: "e1" }),
			task("kid", 2, { ...childOf("root"), epicId: "e1" }),
			task("old", 3, { epicId: "e0", status: "completed" }),
			task("solo", 4),
		];

		it("turns on from View options and puts epics on top, archived ones closed, No epic last", async () => {
			const { layouts, renderOptions, rerender } = await renderTree({ tasks: grouped, epics: [legacy, payments] });
			renderOptions();
			fireEvent.click(screen.getByTestId("board-tree-option-group-by-epic"));
			expect(layouts.get(TREE_VIEW_ID)).toMatchObject({ groupBy: "epic" });
			rerender();
			expect(rowKeys()).toEqual(["epic:e1", "p1#1", "epic:e0", "epic:none", "p1#4"]);
			const group = screen.getByTestId("board-tree-row-epic:e1");
			expect(group).toHaveAttribute("data-group");
			expect(group).toHaveAttribute("aria-expanded", "true");
			expect(group).toHaveAccessibleName("Payments v2 · 2 tasks");
			expect(screen.getByTestId("board-tree-row-epic:e0")).toHaveAccessibleName("Legacy · Archived · 1 task");
			expect(screen.getByTestId("board-tree-row-epic:none")).toHaveTextContent("No epic");
		});

		it("toggles a group on click without opening a task, and persists the choice", async () => {
			const { layouts, rerender, actions } = await renderTree({ tasks: grouped, epics: [legacy, payments], layout: { groupBy: "epic" } });
			fireEvent.click(screen.getByTestId("board-tree-row-epic:e1"));
			expect(layouts.get(TREE_VIEW_ID)).toMatchObject({ groupOpen: { "epic:e1": false } });
			rerender();
			fireEvent.click(screen.getByTestId("board-tree-row-epic:e0"));
			expect(layouts.get(TREE_VIEW_ID)).toMatchObject({ groupOpen: { "epic:e1": false, "epic:e0": true } });
			rerender();
			expect(rowKeys()).toEqual(["epic:e1", "epic:e0", "p1#3", "epic:none", "p1#4"]);
			expect(actions.openTask).not.toHaveBeenCalled();
			expect(actions.openContextMenu).not.toHaveBeenCalled();
		});

		it("collapse all closes the groups too; expand all opens everything", async () => {
			const { layouts, renderOptions, rerender } = await renderTree({ tasks: grouped, epics: [legacy, payments], layout: { groupBy: "epic" } });
			renderOptions();
			fireEvent.click(screen.getByTestId("board-tree-collapse-all"));
			rerender();
			expect(rowKeys()).toEqual(["epic:e1", "epic:e0", "epic:none"]);
			expect(screen.getByTestId("board-tree-collapse-all")).toBeDisabled();
			fireEvent.click(screen.getByTestId("board-tree-expand-all"));
			expect(layouts.get(TREE_VIEW_ID)).toMatchObject({ expanded: ["p1#1"] });
			rerender();
			expect(rowKeys()).toEqual(["epic:e1", "p1#1", "p1#2", "epic:e0", "p1#3", "epic:none", "p1#4"]);
		});

		it("counts only query hits in a group, not the ancestors shown as context", async () => {
			await renderTree({ tasks: [grouped[1]], scopeTasks: grouped, epics: [payments], query: "Task 2", layout: { groupBy: "epic" } });
			expect(rowKeys()).toEqual(["epic:e1", "p1#1", "p1#2"]);
			expect(screen.getByTestId("board-tree-row-epic:e1")).toHaveAccessibleName("Payments v2 · 1 task");
		});

		it("counts groups as a level in the narrow outline", async () => {
			await renderTree({ tasks: grouped, epics: [payments], formFactor: "narrow", layout: { groupBy: "epic", expanded: ["p1#1"] } });
			expect(screen.getByTestId("board-tree-row-epic:e1")).toHaveAttribute("aria-level", "1");
			expect(screen.getByTestId("board-tree-row-p1#2")).toHaveAttribute("aria-level", "3");
		});
	});
});
