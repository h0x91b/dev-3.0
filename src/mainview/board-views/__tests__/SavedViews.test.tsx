import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { setHiddenControlsForTests } from "../../hidden-controls";
import BoardHost, { resetPreviousBoardViewsForTests } from "../BoardHost";
import { getAppRoot, installIntoAppRoot, resetAppRootForTests } from "../../plugins/root";
import { installKanbanView } from "../kanban";
import { useBoard } from "../react";
import { resetBoardViewStateCacheForTests } from "../useBoardViewState";
import { resetTaskVisibilityForTests } from "../useTaskVisibility";
import {
	applyNamedViewChange,
	defaultBoardViewState,
	KANBAN_VIEW_ID,
	type BoardViewState,
} from "../../../shared/board-view-state";
import { hostNamedChange, hostSave } from "./saved-views-host";
import { resetBoardViewCommandsForTests } from "../view-commands";
import { resetPluginsForTests } from "../../plugins/runtime";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn().mockResolvedValue([]),
			getProjectPRs: vi.fn().mockResolvedValue([]),
			getTaskLineage: vi.fn().mockResolvedValue({ nodes: [] }),
			getEpics: vi.fn().mockResolvedValue({ version: 1, epics: [] }),
			getEpicMembers: vi.fn().mockResolvedValue([]),
			getBoardViewState: vi.fn(),
			setBoardViewState: vi.fn(),
			changeNamedBoardView: vi.fn(),
			getBoardFilterState: vi.fn().mockResolvedValue({ visibility: "all" }),
			setBoardFilterState: vi.fn(async ({ state }) => state),
			getGlobalSettings: vi.fn().mockResolvedValue({ taskSortOrder: "oldest-first" }),
		},
	},
}));

vi.mock("../../analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));

vi.mock("../kanban/KanbanView", async () => {
	const { useBoard } = await import("../react");
	return {
		KanbanView: () => {
			const board = useBoard();
			return <div data-testid="kanban" data-shown={board.tasks().map((t) => t.id).join(",")} />;
		},
	};
});

const project: Project = {
	id: "p1", name: "Test Project", path: "/tmp/test", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2025-01-01T00:00:00Z",
};

function makeTask(id: string, title: string): Task {
	return {
		id, seq: Number(id.replace(/\D/g, "")) || 1, projectId: "p1", title, description: title, status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: "2025-01-01T00:00:00Z", updatedAt: "2025-01-01T00:00:00Z",
		customColumnId: null, labelIds: [], notes: [], history: [],
	};
}

const tasks = [makeTask("t1", "alpha"), makeTask("t2", "beta")];

function renderHost() {
	return render(
		<I18nProvider>
			<BoardHost
				project={project}
				tasks={tasks}
				dispatch={vi.fn()}
				navigate={vi.fn()}
				bellCounts={new Map()}
				taskPorts={new Map()}
				taskDevServers={new Map()}
			/>
		</I18nProvider>,
	);
}

/** A view that shows the query it gets and lets a test change its own layout. */
function registerListView() {
	getAppRoot().plugin({
		name: "ext:list",
		inject: ["board", "boardViews"],
		apply(ctx: Context) {
			ctx.boardViews.register({
				id: "ext:list",
				label: "List",
				component: () => {
					const board = useBoard();
					const layout = board.layout<{ sort?: string }>("ext:list");
					return (
						<div data-testid="view-list" data-shown={board.tasks().map((t) => t.id).join(",")} data-sort={layout?.sort ?? ""}>
							<button type="button" onClick={() => board.setLayout("ext:list", { sort: "seq" })}>sort-by-seq</button>
						</div>
					);
				},
				supportsNarrow: true,
			});
		},
	});
}

function stateWithNamed(named: Array<{ id: string; name: string; viewType?: string; query?: string; layouts?: Record<string, unknown> }>): BoardViewState {
	const base = defaultBoardViewState();
	return {
		...base,
		savedViews: [
			...base.savedViews,
			...named.map((view) => ({ viewType: "ext:list", query: "", layouts: {}, ...view })),
		],
	};
}

const switcherButton = async () => (await screen.findByTestId("board-view-switcher")).querySelector("button")!;
const search = () => screen.getByRole("textbox", { name: /search/i }) as HTMLInputElement;

async function pick(name: string | RegExp) {
	fireEvent.click(await switcherButton());
	fireEvent.click(await screen.findByRole("option", { name }));
}

// The host's file, as board-view-state-data.ts keeps it: plain saves keep its named views.
let disk: BoardViewState = defaultBoardViewState();
function lastSaved(): BoardViewState {
	return disk;
}
function serveFrom(initial: BoardViewState) {
	disk = initial;
	vi.mocked(api.request.getBoardViewState).mockImplementation(async () => disk);
}

const namedIn = (state: BoardViewState) => state.savedViews.filter((view) => view.name !== null);

beforeEach(() => {
	resetAppRootForTests();
	resetBoardViewStateCacheForTests();
	resetTaskVisibilityForTests();
	resetBoardViewCommandsForTests();
	resetPreviousBoardViewsForTests();
	resetPluginsForTests();
	setHiddenControlsForTests([]);
	serveFrom(defaultBoardViewState());
	vi.mocked(api.request.setBoardViewState).mockReset().mockImplementation(async ({ state }) => (disk = hostSave(disk, state)));
	vi.mocked(api.request.changeNamedBoardView).mockReset().mockImplementation(async ({ change }) => {
		const result = hostNamedChange(disk, change);
		disk = result.state;
		return result;
	});
	vi.mocked(confirm).mockReset();
	localStorage.clear();
});

describe("named saved views", () => {
	it("saves the view type, its layout and the query under a name, and shows that name", async () => {
		installIntoAppRoot([installKanbanView]);
		registerListView();
		renderHost();
		await pick("List");
		fireEvent.click(await screen.findByRole("button", { name: "sort-by-seq" }));
		fireEvent.change(search(), { target: { value: "beta" } });
		await pick("Save current view…");
		const dialog = await screen.findByTestId("saved-view-name-dialog");
		fireEvent.change(within(dialog).getByTestId("saved-view-name-input"), { target: { value: "  Betas " } });
		fireEvent.click(within(dialog).getByTestId("saved-view-name-submit"));
		await waitFor(() => expect(namedIn(lastSaved())).toEqual([
			{ id: expect.any(String), name: "Betas", viewType: "ext:list", query: "beta", layouts: { "ext:list": { sort: "seq" } } },
		]));
		expect(screen.queryByTestId("saved-view-name-dialog")).not.toBeInTheDocument();
		expect((await switcherButton()).textContent).toContain("Betas");
		// The working view never stores the query: a fresh launch must not open filtered.
		expect(lastSaved().savedViews.filter((view) => view.name === null).every((view) => view.query === "")).toBe(true);
	});

	it("applies a saved view: view type, layout and query", async () => {
		serveFrom(stateWithNamed([{ id: "sv-named-1", name: "Betas", query: "beta", layouts: { "ext:list": { sort: "seq" } } }]));
		installIntoAppRoot([installKanbanView]);
		registerListView();
		renderHost();
		await screen.findByTestId("kanban");
		await pick("Betas");
		const view = await screen.findByTestId("view-list");
		expect(view).toHaveAttribute("data-shown", "t2");
		expect(view).toHaveAttribute("data-sort", "seq");
		expect(search().value).toBe("beta");
		expect((await switcherButton()).textContent).toBe("Betas");
	});

	it("marks the applied view modified on a query or layout change, and Update writes it back", async () => {
		serveFrom(stateWithNamed([{ id: "sv-named-1", name: "Betas", query: "beta" }]));
		installIntoAppRoot([installKanbanView]);
		registerListView();
		renderHost();
		await screen.findByTestId("kanban");
		await pick("Betas");
		fireEvent.change(search(), { target: { value: "alpha" } });
		expect((await switcherButton()).textContent).toBe("Betas • edited");
		await pick('Update “Betas”');
		await waitFor(() => expect(namedIn(lastSaved())[0]).toMatchObject({ query: "alpha", viewType: "ext:list" }));
		expect((await switcherButton()).textContent).toBe("Betas");

		fireEvent.click(screen.getByRole("button", { name: "sort-by-seq" }));
		expect((await switcherButton()).textContent).toBe("Betas • edited");
	});

	it("deletes only after the confirm dialog says yes", async () => {
		serveFrom(stateWithNamed([{ id: "sv-named-1", name: "Betas", query: "beta" }]));
		installIntoAppRoot([installKanbanView]);
		registerListView();
		renderHost();
		await screen.findByTestId("kanban");
		await pick("Betas");

		vi.mocked(confirm).mockResolvedValueOnce(false);
		await pick('Delete “Betas”');
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(vi.mocked(confirm).mock.calls[0][0]).toMatchObject({ danger: true, message: expect.stringContaining("Betas") });
		expect((await switcherButton()).textContent).toBe("Betas");

		vi.mocked(confirm).mockResolvedValueOnce(true);
		await pick('Delete “Betas”');
		await waitFor(() => expect(namedIn(lastSaved())).toEqual([]));
		// The board keeps showing what it showed; only the preset is gone.
		expect(screen.getByTestId("view-list")).toBeInTheDocument();
		expect((await switcherButton()).textContent).toBe("List");
	});

	it("picks up a saved view another window added when the switcher opens, and keeps this window's view", async () => {
		installIntoAppRoot([installKanbanView]);
		registerListView();
		renderHost();
		await pick("List");
		await screen.findByTestId("view-list");
		await waitFor(() => expect(api.request.setBoardViewState).toHaveBeenCalledTimes(1));
		// Another window switches its own view back to Kanban and saves a named view.
		disk = applyNamedViewChange(defaultBoardViewState(), { kind: "add", view: { id: "sv-named-other", name: "From elsewhere", viewType: KANBAN_VIEW_ID, query: "", layouts: {} } });
		fireEvent.click(await switcherButton());
		expect(await screen.findByRole("option", { name: "From elsewhere" })).toBeInTheDocument();
		expect(screen.getByTestId("view-list")).toBeInTheDocument();
	});
});
