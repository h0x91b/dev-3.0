import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { Project, Task } from "../../../../shared/types";
import { ATTENTION_VIEW_ID, defaultBoardViewState, withLayout, withViewType } from "../../../../shared/board-view-state";
import { I18nProvider } from "../../../i18n";
import { api } from "../../../rpc";
import BoardHost from "../../BoardHost";
import { installIntoAppRoot, resetAppRootForTests } from "../../../plugins/root";
import { getBoardViewRegistry } from "../../registry";
import { installKanbanView } from "../../kanban";
import { CordisContext } from "../../../plugins/react";
import { resetBoardViewStateCacheForTests } from "../../useBoardViewState";
import { resetTaskVisibilityForTests } from "../../useTaskVisibility";
import type { BoardService } from "../../board-service";
import { ATTENTION_TICK_MS, AttentionView, installAttentionView } from "..";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn().mockResolvedValue([]),
			getGlobalSettings: vi.fn().mockResolvedValue({ taskSortOrder: "oldest-first" }),
			getProjectPRs: vi.fn().mockResolvedValue([]),
			getTaskLineage: vi.fn().mockResolvedValue({ nodes: [] }),
			getBoardViewState: vi.fn(),
			setBoardViewState: vi.fn(async ({ state }) => state),
			getBoardFilterState: vi.fn().mockResolvedValue({ visibility: "all" }),
			setBoardFilterState: vi.fn(async ({ state }) => state),
			setTaskPriority: vi.fn(async () => []),
		},
	},
}));

// The host paints Kanban until the saved view state lands; its own suites cover it.
vi.mock("../../kanban/KanbanView", () => ({ KanbanView: () => <div data-testid="kanban" /> }));

const project: Project = {
	id: "p1", name: "Test Project", path: "/tmp/test", setupScript: "", devScript: "", cleanupScript: "",
	defaultBaseBranch: "main", createdAt: "2025-01-01T00:00:00Z",
};

const NOW = Date.parse("2026-11-01T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

function makeTask(seq: number, overrides: Partial<Task> = {}): Task {
	return {
		id: `t${seq}`, seq, projectId: "p1", title: `task ${seq}`, description: "", status: "todo",
		baseBranch: "main", worktreePath: null, branchName: null, groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: hoursAgo(100), updatedAt: hoursAgo(100), statusEnteredAt: hoursAgo(1),
		customColumnId: null, labelIds: [], notes: [], history: [], ...overrides,
	};
}

const openPr = {
	prNumber: 7,
	prStatusCache: {
		number: 7, url: "https://example.invalid/pr/7", ciStatus: null, reviewState: null, unresolvedCount: null,
		mergeState: { mergeable: null, status: null, state: "OPEN" }, checks: [], prTitle: null, isDraft: null, cachedAt: hoursAgo(1),
	},
} satisfies Partial<Task>;

const tasks: Task[] = [
	makeTask(1, { status: "user-questions" }),
	makeTask(2, { status: "todo", priority: "P1" }),
	makeTask(3, { status: "in-progress", statusEnteredAt: hoursAgo(5) }),
	makeTask(4, { status: "in-progress", statusEnteredAt: hoursAgo(3.99) }),
	makeTask(5, { status: "review-by-ai", ...openPr }),
	// A finished task's cached PR state is frozen, so it stays out of Waiting on PR.
	makeTask(8, { status: "completed", ...openPr }),
	// Needs you AND an open PR: the first bucket wins.
	makeTask(6, { status: "review-by-user", ...openPr }),
	makeTask(7, { status: "cancelled" }),
];

function bucketSeqs(id: string): number[] {
	const section = screen.getAllByTestId("attention-bucket").find((el) => el.dataset.bucketId === id)!;
	return within(section).queryAllByTestId("attention-row").map((row) => Number(row.dataset.taskId!.slice(1)));
}

function renderAttentionBoard(navigate = vi.fn(), state = withViewType(defaultBoardViewState(), "wide", ATTENTION_VIEW_ID)) {
	vi.mocked(api.request.getBoardViewState).mockResolvedValue(state);
	installIntoAppRoot([installKanbanView, installAttentionView]);
	render(
		<I18nProvider>
			<BoardHost project={project} tasks={tasks} dispatch={vi.fn()} navigate={navigate}
				bellCounts={new Map()} taskPorts={new Map()} taskDevServers={new Map()} />
		</I18nProvider>,
	);
	return navigate;
}

beforeEach(() => {
	resetAppRootForTests();
	resetBoardViewStateCacheForTests();
	resetTaskVisibilityForTests();
	vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "all" });
	vi.mocked(api.request.setBoardViewState).mockClear();
	localStorage.clear();
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("Attention board view", () => {
	it("registers as its own built-in plugin next to Kanban", async () => {
		renderAttentionBoard();
		await waitFor(() => expect(getBoardViewRegistry().list().map((v) => v.def.id)).toEqual(["builtin:kanban", ATTENTION_VIEW_ID]));
	});

	it("sorts the board into the default buckets with the real search tokens", async () => {
		renderAttentionBoard();
		await screen.findByTestId("attention-view");
		expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Needs you", "Ready to start", "Stalled", "Waiting on PR"]);
		expect(bucketSeqs("needs-you")).toEqual([1, 6]);
		expect(bucketSeqs("ready")).toEqual([2]);
		expect(bucketSeqs("stalled")).toEqual([3]);
		expect(bucketSeqs("waiting-pr")).toEqual([5]);
	});

	it("moves a quiet task into Stalled on the tick, with no board change", async () => {
		// Faking setInterval also stops RTL's `waitFor` polling, and its observer can miss
		// a late commit under load. `vi.waitFor` polls with vitest's own unfaked timers.
		vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
		vi.setSystemTime(NOW);
		renderAttentionBoard();
		await vi.waitFor(() => screen.getByTestId("attention-view"));
		expect(bucketSeqs("stalled")).toEqual([3]);
		act(() => {
			vi.setSystemTime(NOW + 2 * 60_000);
			vi.advanceTimersByTime(ATTENTION_TICK_MS);
		});
		expect(bucketSeqs("stalled")).toEqual([3, 4]);
	});

	it("buckets only what the shared board query lets through", async () => {
		renderAttentionBoard();
		await screen.findByTestId("attention-view");
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "priority:P1" } });
		expect(bucketSeqs("needs-you")).toEqual([]);
		expect(bucketSeqs("ready")).toEqual([2]);
	});

	it("opens the task on click", async () => {
		const navigate = renderAttentionBoard();
		await screen.findByTestId("attention-view");
		fireEvent.click(screen.getAllByTestId("attention-row").find((row) => row.dataset.taskId === "t2")!);
		expect(navigate).toHaveBeenCalledTimes(1);
		expect(Object.values(navigate.mock.calls[0][0])).toContain("t2");
	});

	it("re-prioritises from the row's badge without opening the task", async () => {
		const navigate = renderAttentionBoard();
		await screen.findByTestId("attention-view");
		const button = screen.getAllByTestId("attention-row").find((r) => r.dataset.taskId === "t2")!;
		// The seq sits outside the stretched button for layout; its name still carries it.
		expect(button).toHaveAccessibleName(expect.stringContaining("#2"));
		const row = button.closest("li")!;
		fireEvent.click(within(row).getByRole("button", { name: /Priority P1/ }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: /P0/ }));
		await waitFor(() => expect(api.request.setTaskPriority).toHaveBeenCalledWith({ taskId: "t2", projectId: "p1", priority: "P0" }));
		expect(navigate).not.toHaveBeenCalled();
	});

	it("does not open the task on a macOS Ctrl+click, which is a right click", async () => {
		const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		onTestFinished(() => platform.mockRestore());
		const navigate = renderAttentionBoard();
		await screen.findByTestId("attention-view");
		fireEvent.click(screen.getAllByTestId("attention-row").find((row) => row.dataset.taskId === "t2")!, { ctrlKey: true });
		expect(navigate).not.toHaveBeenCalled();
	});

	it("uses the saved buckets and their names", async () => {
		const state = withLayout(withViewType(defaultBoardViewState(), "wide", ATTENTION_VIEW_ID), "wide", ATTENTION_VIEW_ID, {
			buckets: [{ id: "x", name: "Done pile", query: "status:completed status:cancelled", sort: "recent" }],
		});
		renderAttentionBoard(vi.fn(), state);
		expect(await screen.findByRole("heading", { name: "Done pile" })).toBeInTheDocument();
		expect(bucketSeqs("x").sort()).toEqual([7, 8]);
		// The query lives in View options and a tooltip, not as visible header text.
		expect(screen.queryByText("status:completed status:cancelled")).not.toBeInTheDocument();
	});

	it("under Active, hides finished tasks from buckets but keeps them in a bucket that names a status", async () => {
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
		const state = withLayout(withViewType(defaultBoardViewState(), "wide", ATTENTION_VIEW_ID), "wide", ATTENTION_VIEW_ID, {
			buckets: [
				{ id: "any", name: "Everything", query: "priority:P1", sort: "recent" },
				{ id: "x", name: "Done pile", query: "status:completed status:cancelled", sort: "recent" },
			],
		});
		renderAttentionBoard(vi.fn(), state);
		expect(await screen.findByRole("heading", { name: "Done pile" })).toBeInTheDocument();
		await waitFor(() => expect(bucketSeqs("x").sort()).toEqual([7, 8]));
		expect(bucketSeqs("any")).toEqual([2]);
	});

	it("still applies the board query to a status bucket under Active", async () => {
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "active" });
		const state = withLayout(withViewType(defaultBoardViewState(), "wide", ATTENTION_VIEW_ID), "wide", ATTENTION_VIEW_ID, {
			buckets: [{ id: "x", name: "Done pile", query: "status:completed status:cancelled", sort: "recent" }],
		});
		renderAttentionBoard(vi.fn(), state);
		await waitFor(() => expect(bucketSeqs("x").sort()).toEqual([7, 8]));
		fireEvent.change(screen.getByRole("textbox", { name: /search/i }), { target: { value: "task 8" } });
		expect(bucketSeqs("x")).toEqual([8]);
	});

	it("says how to add a bucket when the layout has none", async () => {
		const state = withLayout(withViewType(defaultBoardViewState(), "wide", ATTENTION_VIEW_ID), "wide", ATTENTION_VIEW_ID, { buckets: [] });
		renderAttentionBoard(vi.fn(), state);
		expect(await screen.findByText("No buckets yet. Add one in View options.")).toBeInTheDocument();
	});

	it("edits buckets from View options and saves them in the view's layout", async () => {
		renderAttentionBoard();
		await screen.findByTestId("attention-view");
		fireEvent.click(screen.getByTestId("board-view-options"));
		const editor = await screen.findByTestId("attention-options");
		const rows = within(editor).getAllByTestId("attention-options-bucket");
		expect(rows).toHaveLength(4);

		const query = within(rows[1]).getByRole("textbox", { name: "Bucket query" });
		fireEvent.change(query, { target: { value: "status:todo priority:P0" } });
		expect(api.request.setBoardViewState).not.toHaveBeenCalled();
		fireEvent.focusOut(query);
		await waitFor(() => expect(api.request.setBoardViewState).toHaveBeenCalledTimes(1));
		const saved = vi.mocked(api.request.setBoardViewState).mock.calls[0][0].state;
		const view = saved.savedViews.find((v) => v.id === saved.slots.wide)!;
		expect((view.layouts[ATTENTION_VIEW_ID] as { buckets: { query: string }[] }).buckets[1].query).toBe("status:todo priority:P0");
		expect(bucketSeqs("ready")).toEqual([]);

		fireEvent.click(within(rows[0]).getByRole("button", { name: "Remove bucket" }));
		expect(within(editor).getAllByTestId("attention-options-bucket")).toHaveLength(3);
		expect(screen.queryByRole("heading", { name: "Needs you" })).not.toBeInTheDocument();

		fireEvent.click(within(editor).getByRole("button", { name: "Reset to defaults" }));
		expect(within(editor).getAllByTestId("attention-options-bucket")).toHaveLength(4);
		expect(bucketSeqs("ready")).toEqual([2]);
	});
});

describe("AttentionView on narrow", () => {
	it("stacks the buckets in one column", () => {
		const board = {
			formFactor: "narrow",
			scope: { kind: "project", id: "p1", projectIds: ["p1"] },
			tasks: () => [],
			scopeTasks: () => [],
			query: "",
			matches: () => false,
			layout: () => undefined,
			setLayout: vi.fn(),
			columns: () => [],
			projects: () => [project],
		} as unknown as BoardService;
		const ctx = { board, on: () => () => {} } as unknown as Context;
		render(
			<I18nProvider>
				<CordisContext.Provider value={ctx}><AttentionView ctx={ctx} /></CordisContext.Provider>
			</I18nProvider>,
		);
		expect(screen.getByTestId("attention-view").className).toContain("flex-col");
		expect(screen.getAllByText("Nothing here")).toHaveLength(4);
	});
});
