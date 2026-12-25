import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { RPC_STATUS_EVENT } from "../../diagnostics";
import { type Route } from "../../state";
import { RouteHost } from "../../test-utils/route-host";
import ProjectView, { TASKS_FETCH_TIMEOUT_MS } from "../ProjectView";
import { api } from "../../rpc";
import { defaultBoardViewState } from "../../../shared/board-view-state";
import { resetBoardViewStateCacheForTests } from "../../board-views/useBoardViewState";
import { resetTaskVisibilityForTests } from "../../board-views/useTaskVisibility";

// Mutable so a test can flip to remote/browser mode; a getter proves the layout
// no longer branches on it (regression guard for #992 over-hiding the sidebar).
const rpcMock = vi.hoisted(() => ({ isElectrobun: true }));
vi.mock("../../rpc", () => ({
	api: {
		request: {
			getTasks: vi.fn().mockResolvedValue([]),
			getAgents: vi.fn().mockResolvedValue([]),
			getSpaces: vi.fn().mockResolvedValue({ version: 1, spaces: [], order: [] }),
			getBoardViewState: vi.fn(),
			getBoardFilterState: vi.fn(),
		},
	},
	get isElectrobun() {
		return rpcMock.isElectrobun;
	},
	getRpcConnectionState: () => "connected",
	reconnectRpc: vi.fn(),
}));

// Heavy children — stub so the test focuses on ProjectView's own layout logic.
vi.mock("../../board-views/BoardHost", () => ({
	default: ({ onOpenUnresolvedComments, detailTaskId, tasks }: { onOpenUnresolvedComments?: (task: Task) => void; detailTaskId?: string; tasks?: Task[] }) => (
		<div data-testid="kanban" data-detail-task-id={detailTaskId ?? ""} data-task-ids={(tasks ?? []).map((t) => t.id).join(",")}>
			<button type="button" data-testid="open-unresolved-from-board" onClick={() => onOpenUnresolvedComments?.({ id: "t1" } as Task)} />
		</div>
	),
}));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock("../TaskHeader", () => ({ default: ({ task }: { task: Task }) => <div data-testid="info-panel" data-task-id={task.id} /> }));
vi.mock("../ActiveTasksSidebar", () => ({ default: ({ tasks }: { tasks: Task[] }) => <div data-testid="sidebar" data-task-ids={tasks.map((t) => t.id).join(",")} /> }));
vi.mock("../TaskWorkspacePane", () => ({
	default: ({ inlineDiffRequest, tasks }: { inlineDiffRequest?: { focusFirstUnresolvedThread?: boolean }; tasks?: Task[] }) => (
		<div data-testid="workspace" data-task-ids={(tasks ?? []).map((t) => t.id).join(",")}>
			{inlineDiffRequest?.focusFirstUnresolvedThread && <span data-testid="workspace-unresolved-diff" />}
		</div>
	),
}));
vi.mock("../SplitLayout", () => ({
	default: (props: { kanbanContent: React.ReactNode; terminalContent: React.ReactNode }) => (
		<div>
			<div data-testid="left">{props.kanbanContent}</div>
			<div data-testid="right">{props.terminalContent}</div>
		</div>
	),
}));

const project: Project = {
	id: "p1",
	name: "Alpha",
	path: "/a",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "",
};

function renderView(props: Partial<React.ComponentProps<typeof ProjectView>>) {
	return render(viewElement(props));
}

function viewElement(props: Partial<React.ComponentProps<typeof ProjectView>>) {
	const tasks: Task[] = props.tasks ?? [];
	// The inline diff lives on the route, so drive the view with the real reducer.
	const route: Route = props.route ?? {
		screen: "project",
		projectId: "p1",
		activeTaskId: props.activeTaskId,
		taskView: props.taskView,
	};
	return (
		<I18nProvider>
			<RouteHost
				route={route}
				element={
					<ProjectView
						projectId="p1"
						projects={[project]}
						tasks={tasks}
						taskSnapshots={{}}
						dispatch={vi.fn()}
						route={route}
						navigate={vi.fn()}
						bellCounts={new Map()}
						taskPorts={new Map()}
						taskDevServers={new Map()}
						{...props}
					/>
				}
			/>
		</I18nProvider>
	);
}

describe("ProjectView task-view layout", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		rpcMock.isElectrobun = true;
		localStorage.removeItem("dev3-task-open-mode");
	});

	it("does not replace a pushed scheduled task with an older initial task snapshot", async () => {
		let resolveTasks: (tasks: Task[]) => void;
		const pendingTasks = new Promise<Task[]>((resolve) => {
			resolveTasks = resolve;
		});
		const { api } = await import("../../rpc");
		vi.mocked(api.request.getTasks).mockReturnValueOnce(pendingTasks);
		const dispatch = vi.fn();

		renderView({ dispatch });
		await waitFor(() => expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: "p1" }));

		window.dispatchEvent(new CustomEvent("rpc:taskUpdated", {
			detail: { task: { id: "scheduled-task", projectId: "p1" } },
		}));
		resolveTasks!([]);

		await Promise.resolve();
		expect(dispatch).not.toHaveBeenCalledWith({ type: "setTasks", projectId: "p1", tasks: [] });
		await waitFor(() =>
			expect(dispatch).toHaveBeenCalledWith({
				type: "setTasks",
				projectId: "p1",
				tasks: [{ id: "scheduled-task", projectId: "p1" }],
			}),
		);
	});

	// A push landing mid-fetch used to discard the entire snapshot, leaving the
	// board with only the pushed card until the view remounted (dashboard round trip).
	it("keeps the full snapshot when a task update lands mid-fetch", async () => {
		let resolveTasks: (tasks: Task[]) => void;
		const pendingTasks = new Promise<Task[]>((resolve) => {
			resolveTasks = resolve;
		});
		const { api } = await import("../../rpc");
		vi.mocked(api.request.getTasks).mockReturnValueOnce(pendingTasks);
		const dispatch = vi.fn();

		renderView({ dispatch });
		await waitFor(() => expect(api.request.getTasks).toHaveBeenCalledWith({ projectId: "p1" }));

		window.dispatchEvent(new CustomEvent("rpc:taskUpdated", {
			detail: { task: { id: "b", projectId: "p1", status: "in-progress" } },
		}));
		resolveTasks!([
			{ id: "a", projectId: "p1" } as Task,
			{ id: "b", projectId: "p1", status: "todo" } as Task,
			{ id: "c", projectId: "p1" } as Task,
		]);

		await waitFor(() =>
			expect(dispatch).toHaveBeenCalledWith({
				type: "setTasks",
				projectId: "p1",
				tasks: [
					{ id: "a", projectId: "p1" },
					{ id: "b", projectId: "p1", status: "in-progress" },
					{ id: "c", projectId: "p1" },
				],
			}),
		);
	});
});

describe("ProjectView board load states", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		rpcMock.isElectrobun = false;
	});

	it("turns a fetch that never settles into the retry panel, and recovers on retry", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			const { api } = await import("../../rpc");
			vi.mocked(api.request.getTasks)
				.mockReturnValueOnce(new Promise<Task[]>(() => {}))
				.mockResolvedValueOnce([]);
			const pushed = { id: "t1", projectId: "p1", title: "T", status: "todo" } as unknown as Task;
			// One dispatch for both renders: a new one refetches by itself, and Retry would prove nothing.
			const dispatch = vi.fn();
			const { rerender } = renderView({ dispatch });
			rerender(viewElement({ dispatch, tasks: [pushed] }));

			act(() => {
				vi.advanceTimersByTime(TASKS_FETCH_TIMEOUT_MS);
			});
			expect(screen.getByTestId("board-load-failed")).toBeInTheDocument();
			expect(screen.queryByTestId("kanban")).not.toBeInTheDocument();

			expect(api.request.getTasks).toHaveBeenCalledTimes(1);
			await userEvent.click(screen.getByText("Retry"));
			await waitFor(() => expect(api.request.getTasks).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(screen.getByTestId("kanban")).toBeInTheDocument());
		} finally {
			vi.useRealTimers();
		}
	});

	it("refetches tasks by itself once the transport reconnects", async () => {
		const { api } = await import("../../rpc");
		renderView({});
		await waitFor(() => expect(api.request.getTasks).toHaveBeenCalledTimes(1));

		act(() => {
			window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "reconnecting" } }));
		});
		act(() => {
			window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
		});

		await waitFor(() => expect(api.request.getTasks).toHaveBeenCalledTimes(2));
	});
});

// ---- A board whose subject is a space ----

// Switching boards must not blank the area while the new board's tasks are fetched.
describe("ProjectView board switch from stored snapshots", () => {
	const other: Project = { ...project, id: "p2", name: "Other", path: "/o" };
	const taskA = { id: "a", projectId: "p1", status: "todo" } as Task;
	const taskB = { id: "b", projectId: "p2", status: "todo" } as Task;

	function view(projectId: string, tasks: Task[], taskSnapshots: Record<string, Task[]>) {
		const route: Route = { screen: "project", projectId };
		return (
			<I18nProvider>
				<RouteHost
					route={route}
					element={
						<ProjectView
							projectId={projectId}
							projects={[project, other]}
							tasks={tasks}
							taskSnapshots={taskSnapshots}
							dispatch={vi.fn()}
							route={route}
							navigate={vi.fn()}
							bellCounts={new Map()}
							taskPorts={new Map()}
							taskDevServers={new Map()}
						/>
					}
				/>
			</I18nProvider>
		);
	}

	const pendingFetch = () => vi.mocked(api.request.getTasks).mockImplementation(() => new Promise(() => {}));
	const kanbanIds = () => screen.getByTestId("kanban").getAttribute("data-task-ids");

	beforeEach(() => {
		vi.clearAllMocks();
		resetBoardViewStateCacheForTests();
		resetTaskVisibilityForTests();
		vi.mocked(api.request.getBoardViewState).mockResolvedValue(defaultBoardViewState());
		vi.mocked(api.request.getBoardFilterState).mockResolvedValue({ visibility: "all" });
		vi.mocked(api.request.getTasks).mockResolvedValue([]);
	});

	it("renders a board seen before from its snapshot on the first render after the switch", async () => {
		vi.mocked(api.request.getTasks).mockImplementation(async ({ projectId }) => (projectId === "p1" ? [taskA] : [taskB]));
		const { rerender } = render(view("p1", [taskA], {}));
		await waitFor(() => expect(screen.getByTestId("kanban")).toBeInTheDocument());

		// The store empties on a switch; B has no snapshot yet and its fetch hangs.
		pendingFetch();
		rerender(view("p2", [], { p1: [taskA] }));
		await act(async () => {});
		expect(screen.queryByTestId("kanban")).not.toBeInTheDocument();

		// Back to A: both preferences are cached, so the snapshot shows with no gap.
		rerender(view("p1", [], { p1: [taskA] }));
		expect(kanbanIds()).toBe("a");
		expect(screen.queryByTestId("board-load-failed")).not.toBeInTheDocument();
	});
});
