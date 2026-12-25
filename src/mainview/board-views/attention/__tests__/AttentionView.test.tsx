import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Project, Task } from "../../../../shared/types";
import { ATTENTION_VIEW_ID, defaultBoardViewState, withLayout, withViewType } from "../../../../shared/board-view-state";
import { I18nProvider } from "../../../i18n";
import { api } from "../../../rpc";
import BoardHost from "../../BoardHost";
import { installIntoAppRoot, resetAppRootForTests } from "../../../plugins/root";
import { installKanbanView } from "../../kanban";
import { resetBoardViewStateCacheForTests } from "../../useBoardViewState";
import { resetTaskVisibilityForTests } from "../../useTaskVisibility";
import { installAttentionView } from "..";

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
	it("sorts the board into the default buckets with the real search tokens", async () => {
		renderAttentionBoard();
		await screen.findByTestId("attention-view");
		expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Needs you", "Ready to start", "Stalled", "Waiting on PR"]);
		expect(bucketSeqs("needs-you")).toEqual([1, 6]);
		expect(bucketSeqs("ready")).toEqual([2]);
		expect(bucketSeqs("stalled")).toEqual([3]);
		expect(bucketSeqs("waiting-pr")).toEqual([5]);
	});

	it("opens the task on click", async () => {
		const navigate = renderAttentionBoard();
		await screen.findByTestId("attention-view");
		fireEvent.click(screen.getAllByTestId("attention-row").find((row) => row.dataset.taskId === "t2")!);
		expect(navigate).toHaveBeenCalledTimes(1);
		expect(Object.values(navigate.mock.calls[0][0])).toContain("t2");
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
});

