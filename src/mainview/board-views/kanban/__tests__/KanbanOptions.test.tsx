import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Context } from "cordis";
import { getBoardColumns, type CustomColumn, type Project, type Task } from "../../../../shared/types";
import { KANBAN_VIEW_ID } from "../../../../shared/board-view-state";
import { I18nProvider } from "../../../i18n";
import { SlotComponent } from "../../../plugins/SlotHost";
import { BoardService, type BoardAllActions, type BoardModel } from "../../board-service";
import { BoardViewRegistry } from "../../registry";
import { installKanbanView } from "..";
import { KanbanOptions } from "../KanbanOptions";

const customCol: CustomColumn = { id: "col-a", name: "Alpha", color: "#ff0000", llmInstruction: "" };

const baseProject: Project = {
	id: "p1",
	name: "Alpha",
	path: "/tmp/p1",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2026-01-01T00:00:00Z",
	labels: [],
	customColumns: [customCol],
};

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		seq: 1,
		projectId: "p1",
		title: "Task 1",
		description: "",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2026-01-01T00:00:00Z",
		updatedAt: "2026-01-01T00:00:00Z",
		labelIds: [],
		...overrides,
	} as Task;
}

async function renderOptions(opts: { project?: Project; tasks?: Task[]; layout?: unknown } = {}) {
	const project = opts.project ?? baseProject;
	const tasks = opts.tasks ?? [];
	let currentLayout = opts.layout;
	const setLayout = vi.fn((_id: string, next: unknown) => {
		currentLayout = next;
	});
	const columns = getBoardColumns([project]);
	const model: BoardModel = {
		scope: { kind: "project", id: project.id, projectIds: [project.id] },
		formFactor: "wide",
		query: "",
		setQuery: vi.fn(),
		scopeTasks: tasks,
		visibility: "all",
		tasks,
		matches: () => false,
		lineageNode: () => null,
		columns,
		occupiedColumns: columns,
		labels: [],
		agents: [],
		projects: [project],
		epics: [],
		layout: () => currentLayout,
		setLayout,
		preferences: { taskSortOrder: "oldest-first", tipsDisabled: true },
		actions: { reorderColumns: vi.fn() } as unknown as BoardAllActions,
	};
	const root = new Context();
	new BoardViewRegistry(root);
	root.provide("board", new BoardService({ current: model }, () => null));
	installKanbanView(root);
	const view = await vi.waitFor(() => root.boardViews.get(KANBAN_VIEW_ID) ?? Promise.reject(new Error("not registered")));
	render(
		<I18nProvider>
			<SlotComponent ctx={view.ctx} component={KanbanOptions} />
		</I18nProvider>,
	);
	return { setLayout };
}

beforeEach(() => {
	localStorage.clear();
});

describe("KanbanOptions", () => {
	it("does not offer Reset order when a task with a hidden status sits in a custom column", async () => {
		await renderOptions({
			project: { ...baseProject, peerReviewEnabled: false },
			tasks: [makeTask({ status: "review-by-colleague", customColumnId: customCol.id })],
		});
		expect(screen.queryByTestId("board-kanban-reset-order")).toBeNull();
	});

	it("avoids writing layout on no-op Default click and clears to undefined on Reset widths", async () => {
		const { setLayout } = await renderOptions();
		await userEvent.click(screen.getByTestId("board-kanban-width-default"));
		expect(setLayout).not.toHaveBeenCalled();

		const reset = await renderOptions({ layout: { defaultWidth: 384 } });
		await userEvent.click(screen.getByTestId("board-kanban-reset-widths"));
		expect(reset.setLayout).toHaveBeenCalledWith(KANBAN_VIEW_ID, undefined);
	});
});
