import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ActivityOverview from "../ActivityOverview";
import { COORDINATOR_TITLE } from "../TaskRoleBand";
import { I18nProvider } from "../../i18n";
import type { Project, Task } from "../../../shared/types";
import { getTaskTitle } from "../../../shared/types";
import type { Route } from "../../state";
import { setStreamerMode } from "../../streamer-mode";
import { _resetMixedOrderStore } from "../../mixed-order-store";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAllProjectTasks: vi.fn(),
			openFolder: vi.fn(),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
			reorderSpaces: vi.fn(),
			reorderSpaceProjects: vi.fn(),
			reorderMixedOrder: vi.fn(),
			setDigitSlots: vi.fn(),
			createSandboxProject: vi.fn(),
			checkHarnessReadiness: vi.fn(() => Promise.resolve({ harnesses: [], usable: ["builtin-claude"], noneInstalled: false })),
			setTaskPriority: vi.fn(async () => []),
		},
	},
}));

vi.mock("../../utils/moveTaskToStatus", () => ({
	moveTaskToStatus: vi.fn(async () => true),
}));

import { api } from "../../rpc";
import { moveTaskToStatus } from "../../utils/moveTaskToStatus";

const mockedApi = vi.mocked(api, true);
const mockedMove = vi.mocked(moveTaskToStatus);

const mockProject: Project = {
	id: "p1",
	name: "My Project",
	path: "/home/user/my-project",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

const mockTask: Task = {
	id: "t1",
	seq: 1,
	projectId: "p1",
	title: "Need review",
	description: "Need review",
	status: "user-questions",
	baseBranch: "main",
	worktreePath: "/tmp/worktree",
	branchName: "feat/test",
	groupId: null,
	variantIndex: null,
	agentId: null,
	configId: null,
	createdAt: "2025-01-01T00:00:00Z",
	updatedAt: "2025-01-01T00:00:00Z",
	movedAt: "2025-01-01T00:00:00Z",
};

function renderActivityOverview(
	navigate: (route: Route) => void = vi.fn(),
	onRemoveProject?: (projectId: string) => void | Promise<void>,
	onOpenAddProject?: () => void,
) {
	return render(
		<I18nProvider>
			<ActivityOverview
				projects={[mockProject]}
				navigate={navigate}
				dispatch={vi.fn()}
				bellCounts={new Map()}
				onRemoveProject={onRemoveProject}
				onOpenAddProject={onOpenAddProject}
			/>
		</I18nProvider>,
	);
}

function renderWithProjects(projects: Project[], navigate: (route: Route) => void = vi.fn()) {
	return render(
		<I18nProvider>
			<ActivityOverview
				projects={projects}
				navigate={navigate}
				dispatch={vi.fn()}
				bellCounts={new Map()}
				onRemoveProject={vi.fn()}
				onOpenAddProject={vi.fn()}
			/>
		</I18nProvider>,
	);
}

// A project flagged `sensitive` must read as present-but-off-limits while
// streamer mode is on: blurred name + task, lock glyph, and a non-actionable row
// (the refusal itself lives in App's navigate guard).
describe("ActivityOverview — sensitive project in streamer mode", () => {
	const sensitive: Project = { ...mockProject, sensitive: true };

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [mockTask], todoCount: 0 },
		]);
		localStorage.clear();
		delete document.documentElement.dataset.streamer;
		setStreamerMode(false);
	});

	it("leaves the row untouched while streamer mode is off", async () => {
		renderWithProjects([sensitive]);
		const name = await screen.findByText("My Project");
		expect(name.className).not.toContain("streamer-private");
	});

	it("blurs the project name and its task, and marks the row aria-disabled", async () => {
		setStreamerMode(true);
		renderWithProjects([sensitive]);

		const name = await screen.findByText("My Project");
		expect(name.className).toContain("streamer-private");
		expect(screen.getByText(getTaskTitle(mockTask)).className).toContain("streamer-private");
		expect(name.closest("button")).toHaveAttribute("aria-disabled", "true");
		expect(name.closest("button")).toHaveAttribute("title", expect.stringContaining("Sensitive project"));
	});

	it("hides the row's Complete action so a blurred task cannot be mutated", async () => {
		setStreamerMode(true);
		renderWithProjects([sensitive]);

		await screen.findByText("My Project");
		expect(screen.queryByTestId("activity-row-complete")).not.toBeInTheDocument();
	});

	it("keeps the row's priority badge read-only so a blurred task cannot be re-prioritised", async () => {
		setStreamerMode(true);
		renderWithProjects([sensitive]);

		await screen.findByText("My Project");
		expect(screen.getByText("P3")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /^Priority P3/ })).not.toBeInTheDocument();
	});

	it("keeps the badge a picker on the same project with streamer mode off", async () => {
		renderWithProjects([sensitive]);

		await screen.findByText("My Project");
		expect(screen.getByRole("button", { name: /^Priority P3/ })).toBeInTheDocument();
	});

	it("does not blur a project without the flag", async () => {
		setStreamerMode(true);
		renderWithProjects([mockProject]);

		const name = await screen.findByText("My Project");
		expect(name.className).not.toContain("streamer-private");
		expect(name.closest("button")).not.toHaveAttribute("aria-disabled");
	});
});

describe("ActivityOverview", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [mockTask], todoCount: 0 },
		]);
		mockedApi.request.openFolder.mockResolvedValue(undefined);
	});

	it("shows project quick actions for active projects", async () => {
		renderActivityOverview(vi.fn(), vi.fn(), vi.fn());

		await screen.findByText("My Project");

		expect(screen.getByText("/home/user/my-project")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Add project" })).toBeInTheDocument();
		expect(screen.getByTitle("Project settings")).toBeInTheDocument();
		expect(screen.getByTitle("Open in Finder")).toBeInTheDocument();
		expect(screen.getByTitle("Repo: a terminal and the files of the project root")).toBeInTheDocument();
		expect(screen.getByTitle("Remove")).toBeInTheDocument();
	});

	it("keeps project quick actions visible at rest instead of revealing them on hover", async () => {
		renderActivityOverview(vi.fn(), vi.fn(), vi.fn());

		const cluster = (await screen.findByTitle("Project settings")).parentElement;

		expect(cluster?.className).not.toMatch(/opacity-0/);
		for (const title of ["Project settings", "Open in Finder", "Repo: a terminal and the files of the project root", "Remove"]) {
			expect(screen.getByTitle(title).className).toContain("text-fg-3");
		}
	});

	it("renders project quick actions before the activity count", async () => {
		renderActivityOverview(vi.fn(), vi.fn(), vi.fn());

		const settingsButton = await screen.findByTitle("Project settings");
		const activeCount = screen.getByText("1 active task");

		expect(
			settingsButton.compareDocumentPosition(activeCount) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});

	it("opens the project folder without navigating to the project page", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();

		renderActivityOverview(navigate);
		await screen.findByText("My Project");

		await user.click(screen.getByTitle("Open in Finder"));

		expect(mockedApi.request.openFolder).toHaveBeenCalledWith({
			path: "/home/user/my-project",
		});
		expect(navigate).not.toHaveBeenCalledWith({
			screen: "project",
			projectId: "p1",
		});
	});

	it("navigates to project settings and project terminal from activity actions", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		const onRemoveProject = vi.fn();

		renderActivityOverview(navigate, onRemoveProject, vi.fn());
		await screen.findByText("My Project");

		await user.click(screen.getByTitle("Project settings"));
		await user.click(screen.getByTitle("Repo: a terminal and the files of the project root"));
		await user.click(screen.getByTitle("Remove"));

		expect(navigate).toHaveBeenCalledWith({
			screen: "project-settings",
			projectId: "p1",
		});
		expect(navigate).toHaveBeenCalledWith({
			screen: "project-terminal",
			projectId: "p1",
		});
		await waitFor(() => {
			expect(onRemoveProject).toHaveBeenCalledWith("p1");
		});
	});

	it("shows all projects even when there are no active tasks", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [], todoCount: 0 },
		]);

		renderActivityOverview();

		expect(await screen.findByText("My Project")).toBeInTheDocument();
		expect(screen.getByText("/home/user/my-project")).toBeInTheDocument();
		expect(screen.getByText("No active tasks across any project")).toBeInTheDocument();
		expect(screen.getByText("No active tasks")).toBeInTheDocument();
	});

	it("shows the special bracketed name + SYSTEM badge for the built-in board and hides the synthetic path", async () => {
		const virtual: Project = {
			...mockProject,
			id: "vp1",
			name: "Operations",
			kind: "virtual",
			builtin: true,
			path: "/home/user/.dev3.0/ops/operations",
		};
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "vp1", tasks: [], todoCount: 0 }]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[virtual]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		// Special identity: bracketed name, SYSTEM badge, and the ⌘0 hint.
		expect(await screen.findByText("[ Operations ]")).toBeInTheDocument();
		expect(screen.getByText("System")).toBeInTheDocument();
		expect(screen.getByText(/^(⌘|Ctrl\+|G )0$/)).toBeInTheDocument();
		expect(screen.getByText("Code-driven tasks · repo optional")).toBeInTheDocument();
		// The synthetic on-disk path must never be shown to the user.
		expect(screen.queryByText("/home/user/.dev3.0/ops/operations")).not.toBeInTheDocument();
	});

	it("hides the reorder cluster on a board that cannot be reordered, without losing its column", async () => {
		const gitProj: Project = { ...mockProject, id: "g1", name: "Alpha Repo", path: "/home/user/alpha" };
		const builtin: Project = {
			...mockProject,
			id: "vp1",
			name: "Operations",
			kind: "virtual",
			builtin: true,
			path: "/home/user/.dev3.0/ops/operations",
		};
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);

		render(
			<I18nProvider>
				<ActivityOverview
					projects={[gitProj, builtin]}
					navigate={vi.fn()}
					dispatch={vi.fn()}
					bellCounts={new Map()}
					onReorderProjects={vi.fn()}
				/>
			</I18nProvider>,
		);

		// A virtual board can never be reordered, so a grip and two disabled arrows
		// on its row were three controls promising something they cannot do.
		// The builtin board carries its own help topic — the git project-row copy
		// does not describe a board without git.
		const opsRow = (await screen.findByText("[ Operations ]")).closest("[data-help-id='dashboard.ops-board']")!;
		const opsCluster = opsRow.querySelector("[aria-hidden='true'].md\\:flex");
		expect(opsCluster).not.toBeNull();
		// `invisible`, not removed: the row is pinned above the rest and their
		// names have to start at the same x. It also drops out of the tab order.
		expect(opsCluster!.className).toContain("invisible");
		expect(opsRow.querySelector("[title='Move project up']")).not.toBeNull();

		const repoRow = screen.getByText("Alpha Repo").closest("[data-help-id='dashboard.project-row']")!;
		const repoCluster = repoRow.querySelector("[title='Move project up']")!.parentElement!;
		expect(repoCluster.className).not.toContain("invisible");
	});

	it("pins the built-in Operations board first, above ordinary projects", async () => {
		const gitProj: Project = { ...mockProject, id: "g1", name: "Alpha Repo", path: "/home/user/alpha" };
		const builtin: Project = {
			...mockProject,
			id: "vp1",
			name: "Operations",
			kind: "virtual",
			builtin: true,
			path: "/home/user/.dev3.0/ops/operations",
		};
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);

		render(
			<I18nProvider>
				{/* Built-in passed LAST but must render FIRST. */}
				<ActivityOverview projects={[gitProj, builtin]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		const ops = await screen.findByText("[ Operations ]");
		const repo = screen.getByText("Alpha Repo");
		// Document order: Operations tile appears before the git project tile.
		expect(ops.compareDocumentPosition(repo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("shows PR Review tasks as individual rows, not collapsed into the summary", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "pr1", title: "Ship the parser", status: "review-by-colleague" },
				],
			},
		]);

		renderActivityOverview();

		// The task title is rendered as its own row...
		expect(await screen.findByText("Ship the parser")).toBeInTheDocument();
		// ...with the "PR Review" status pill, instead of being folded into the
		// background summary line.
		expect(screen.getByText("PR Review")).toBeInTheDocument();
	});

	it("shows priority badges and orders visible task rows from highest to lowest", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "low", title: "Low priority", priority: "P3" },
					{ ...mockTask, id: "high", title: "High priority", priority: "P1" },
					{ ...mockTask, id: "normal", title: "Normal priority", priority: "P2" },
				],
			},
		]);

		renderActivityOverview();

		const high = await screen.findByText("High priority");
		const normal = screen.getByText("Normal priority");
		const low = screen.getByText("Low priority");
		// The badge is the row's picker, so it sits beside the row button, not inside it.
		const highRow = high.closest("button")?.parentElement;
		if (!highRow) throw new Error("Expected high-priority task row");

		expect(screen.getByText("P1")).toBeInTheDocument();
		expect(screen.getByText("P2")).toBeInTheDocument();
		expect(screen.getByText("P3")).toBeInTheDocument();
		expect(highRow.firstElementChild).toHaveTextContent("P1");
		expect(within(highRow).getAllByText("P1")).toHaveLength(1);
		expect(high.compareDocumentPosition(normal) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(normal.compareDocumentPosition(low) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("re-prioritises a row from its badge without opening the task", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", todoCount: 0, tasks: [{ ...mockTask, id: "high", title: "High priority", priority: "P1" }] },
		]);
		const navigate = vi.fn();
		const user = userEvent.setup();
		renderActivityOverview(navigate);
		await screen.findByText("High priority");

		await user.click(screen.getByRole("button", { name: /P1/ }));
		await user.click(screen.getByRole("menuitemradio", { name: /P0/ }));

		expect(mockedApi.request.setTaskPriority).toHaveBeenCalledWith({ taskId: "high", projectId: "p1", priority: "P0" });
		expect(navigate).not.toHaveBeenCalled();
	});

	it("sinks a hibernated task below every live one and labels it", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "parked", title: "Parked task", priority: "P0", hibernated: true },
					{ ...mockTask, id: "live", title: "Live task", priority: "P4" },
				],
			},
		]);

		renderActivityOverview();

		const live = await screen.findByText("Live task");
		const parked = screen.getByText("Parked task");
		expect(live.compareDocumentPosition(parked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getByTestId("activity-hibernated-badge")).toBeInTheDocument();
	});

	it("sinks a task whose session died below every live one and labels it", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{
						...mockTask,
						id: "dead",
						title: "Dead session",
						priority: "P0",
						runtimeState: { runtime: "idle" as const, updatedAt: 1 },
					},
					{ ...mockTask, id: "live", title: "Live task", priority: "P4" },
				],
			},
		]);

		renderActivityOverview();

		const live = await screen.findByText("Live task");
		const dead = screen.getByText("Dead session");
		expect(live.compareDocumentPosition(dead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getByTestId("activity-no-agent-badge")).toBeInTheDocument();
	});

	it("shows custom-column tasks as rows labeled with the column name", async () => {
		const projWithColumn: Project = {
			...mockProject,
			customColumns: [{ id: "col1", name: "Blocked", color: "#ff0000", llmInstruction: "" }],
		};
		// An in-progress task would normally be summarized; parking it in a custom
		// column promotes it to its own row carrying the column's identity.
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "c1", title: "Parked work", status: "in-progress", customColumnId: "col1" },
				],
			},
		]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[projWithColumn]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		expect(await screen.findByText("Parked work")).toBeInTheDocument();
		// Labeled by the custom column, not its underlying "Agent is Working" status.
		expect(screen.getByText("Blocked")).toBeInTheDocument();
		expect(screen.queryByText("Agent is Working")).not.toBeInTheDocument();
	});

	it("ignores a dangling customColumnId and falls back to status bucketing", async () => {
		// Column "ghost" no longer exists on the project → the task must not be
		// treated as a custom-column row; an in-progress task stays in the summary.
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "g1", title: "Orphan task", status: "in-progress", customColumnId: "ghost" },
				],
			},
		]);

		renderActivityOverview();

		await screen.findByText("My Project");
		// Background in-progress task is summarized, never shown as a titled row.
		expect(screen.queryByText("Orphan task")).not.toBeInTheDocument();
	});

	it("opens the add project flow from the activity header", async () => {
		const user = userEvent.setup();
		const onOpenAddProject = vi.fn();

		renderActivityOverview(vi.fn(), vi.fn(), onOpenAddProject);

		await screen.findByText("My Project");
		await user.click(screen.getByRole("button", { name: "Add project" }));

		expect(onOpenAddProject).toHaveBeenCalled();
	});

	it("does not render the per-project action kebab on a wide viewport", async () => {
		renderActivityOverview(vi.fn(), vi.fn(), vi.fn());
		await screen.findByText("My Project");

		// On desktop the inline hover cluster is used; the touch kebab + sheet
		// are narrow-only and must not be in the DOM.
		expect(screen.queryByTitle("Project actions")).toBeNull();
		expect(screen.queryByTestId("activity-project-action-sheet")).toBeNull();
	});
});

describe("ActivityOverview — narrow viewport", () => {
	const originalInnerWidth = window.innerWidth;
	const originalMatchMedia = window.matchMedia;

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [mockTask], todoCount: 0 },
		]);
		mockedApi.request.openFolder.mockResolvedValue(undefined);
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches: true,
				media: query,
				onchange: null,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			}),
		});
	});

	afterEach(() => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
		Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
	});

	it("collapses every per-project action + reorder into a kebab action sheet", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActivityOverview
					projects={[mockProject]}
					navigate={vi.fn()}
					dispatch={vi.fn()} bellCounts={new Map()}
					onRemoveProject={vi.fn()}
					onReorderProjects={vi.fn()}
				/>
			</I18nProvider>,
		);
		await screen.findByText("My Project");

		await user.click(screen.getByTitle("Project actions"));

		const sheet = screen.getByTestId("activity-project-action-sheet");
		expect(within(sheet).getByText("Open board")).toBeInTheDocument();
		expect(within(sheet).getByText("Project settings")).toBeInTheDocument();
		expect(within(sheet).getByText("Open in Finder")).toBeInTheDocument();
		expect(within(sheet).getByText("Open terminal")).toBeInTheDocument();
		// Reorder — touch-unreachable on the desktop layout (drag + hidden step
		// buttons) — is now reachable here.
		expect(within(sheet).getByText("Move project up")).toBeInTheDocument();
		expect(within(sheet).getByText("Move project down")).toBeInTheDocument();
		expect(within(sheet).getByText("Remove")).toBeInTheDocument();
	});

	it("navigates to project settings from the action sheet (touch path)", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActivityOverview
					projects={[mockProject]}
					navigate={navigate}
					dispatch={vi.fn()} bellCounts={new Map()}
					onRemoveProject={vi.fn()}
				/>
			</I18nProvider>,
		);
		await screen.findByText("My Project");

		await user.click(screen.getByTitle("Project actions"));
		const sheet = screen.getByTestId("activity-project-action-sheet");
		await user.click(within(sheet).getByText("Project settings"));

		expect(navigate).toHaveBeenCalledWith({ screen: "project-settings", projectId: "p1" });
		// The sheet closes after a navigation action.
		expect(screen.queryByTestId("activity-project-action-sheet")).toBeNull();
	});

	it("caps the per-project list at 3 rows and reveals the rest behind a toggle", async () => {
		const user = userEvent.setup();
		const many = Array.from({ length: 5 }, (_, i) => ({
			...mockTask,
			id: `m${i}`,
			title: `Review item ${i + 1}`,
			status: "review-by-user" as const,
		}));
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks: many, todoCount: 0 }]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);
		await screen.findByText("Review item 1");

		// Only the first 3 of 5 attention rows render before the fold.
		expect(screen.getByText("Review item 3")).toBeInTheDocument();
		expect(screen.queryByText("Review item 4")).toBeNull();
		expect(screen.queryByText("Review item 5")).toBeNull();

		// The toggle announces how many are hidden and reveals them on tap.
		await user.click(screen.getByText("Show 2 more"));
		expect(screen.getByText("Review item 4")).toBeInTheDocument();
		expect(screen.getByText("Review item 5")).toBeInTheDocument();

		// …and collapses again.
		await user.click(screen.getByText("Show fewer"));
		expect(screen.queryByText("Review item 4")).toBeNull();
	});

	it("orders 'your turn' tasks above colleague reviews on narrow", async () => {
		// Passed colleague-first; the narrow sort must surface "your review" first.
		const tasks = [
			{ ...mockTask, id: "pr", title: "Colleague PR", status: "review-by-colleague" as const },
			{ ...mockTask, id: "mine", title: "My review", status: "review-by-user" as const },
		];
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks, todoCount: 0 }]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);
		const mine = await screen.findByText("My review");
		const colleague = screen.getByText("Colleague PR");

		expect(mine.compareDocumentPosition(colleague) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("orders by priority before status on narrow", async () => {
		const tasks = [
			{ ...mockTask, id: "mine", title: "My review", status: "review-by-user" as const, priority: "P3" as const },
			{ ...mockTask, id: "colleague", title: "Colleague PR", status: "review-by-colleague" as const, priority: "P1" as const },
		];
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks, todoCount: 0 }]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		const colleague = await screen.findByText("Colleague PR");
		const mine = screen.getByText("My review");

		expect(colleague.compareDocumentPosition(mine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});
});

describe("ActivityOverview loading state", () => {
	it("renders a skeleton placeholder while tasks are still loading", async () => {
		vi.clearAllMocks();
		let release: (value: { projectId: string; tasks: Task[]; todoCount: number }[]) => void = () => {};
		mockedApi.request.getAllProjectTasks.mockReturnValue(
			new Promise((resolve) => {
				release = resolve;
			}),
		);

		const { container } = render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
		expect(screen.queryByText(mockProject.name)).toBeNull();

		release([{ projectId: "p1", tasks: [mockTask], todoCount: 0 }]);
		await waitFor(() => expect(screen.getByText(mockProject.name)).toBeInTheDocument());
		expect(container.querySelector('[aria-busy="true"]')).toBeNull();
	});
});

describe("ActivityOverview accessibility and copy regressions", () => {
	it("pluralises the background-work summary instead of gluing a count onto a status label", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "t1", status: "in-progress" as const },
					{ ...mockTask, id: "t2", status: "in-progress" as const },
					{ ...mockTask, id: "t3", status: "review-by-ai" as const },
				],
			},
		]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		expect(await screen.findByText("2 agents working")).toBeInTheDocument();
		expect(screen.getByText("1 in AI review")).toBeInTheDocument();
		// The old implementation lowercased a status label and prefixed a count.
		expect(screen.queryByText(/agent is working/i)).toBeNull();
		expect(screen.queryByText(/\bai review\b/)).toBeNull();
	});

	it("does not count hibernated or agentless tasks as working", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "t1", status: "in-progress" as const },
					{ ...mockTask, id: "t2", status: "in-progress" as const, hibernated: true },
					{ ...mockTask, id: "t3", status: "review-by-ai" as const, hibernated: true },
					{ ...mockTask, id: "t4", status: "in-progress" as const, worktreePath: "/wt", agentExitedAt: "2026-11-13T10:00:00.000Z", runtimeState: { runtime: "running", updatedAt: 1 } },
				],
			},
		]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		expect(await screen.findByText("1 agent working")).toBeInTheDocument();
		expect(screen.queryByText(/in AI review/)).toBeNull();
	});

	it("lists hibernated and agentless tasks in a working status as parked rows, without a working label", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "t1", title: "Live work", status: "in-progress" as const },
					{ ...mockTask, id: "t2", title: "Sleeping work", status: "in-progress" as const, hibernated: true },
					{ ...mockTask, id: "t3", title: "Sleeping review", status: "review-by-ai" as const, hibernated: true },
					{ ...mockTask, id: "t4", title: "Exited work", status: "in-progress" as const, worktreePath: "/wt", agentExitedAt: "2026-11-13T10:00:00.000Z", runtimeState: { runtime: "running", updatedAt: 1 } },
				],
			},
		]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		expect(await screen.findByText("Sleeping work")).toBeInTheDocument();
		expect(screen.getByText("Sleeping review")).toBeInTheDocument();
		expect(screen.getByText("Exited work")).toBeInTheDocument();
		// The live task stays summarized, never a titled row.
		expect(screen.queryByText("Live work")).toBeNull();
		expect(screen.getAllByTestId("activity-hibernated-badge")).toHaveLength(2);
		expect(screen.getByTestId("activity-no-agent-badge")).toBeInTheDocument();
		expect(screen.getByText("1 agent working")).toBeInTheDocument();
		// Parked rows keep their column label, muted instead of status-coloured; the live task is only in the summary.
		const labels = [...screen.getAllByText("Agent is Working"), screen.getByText("AI Review")];
		expect(labels).toHaveLength(3);
		for (const label of labels) {
			expect(label).toHaveClass("text-fg-muted");
			expect(label.getAttribute("style") ?? "").not.toContain("color");
		}
	});

	it("keeps a shutting-down in-progress task out of the rows", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [{ ...mockTask, id: "t1", title: "Closing work", status: "in-progress" as const, shuttingDown: true }],
			},
		]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		await screen.findByText("My Project");
		expect(screen.queryByText("Closing work")).toBeNull();
		expect(screen.queryByTestId("activity-row-complete")).toBeNull();
	});

	it("keeps the drag affordance out of the tab order and off the accessibility tree", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks: [mockTask], todoCount: 0 }]);

		const { container } = render(
			<I18nProvider>
				<ActivityOverview
					projects={[mockProject]}
					navigate={vi.fn()}
					dispatch={vi.fn()} bellCounts={new Map()}
					onReorderProjects={vi.fn()}
				/>
			</I18nProvider>,
		);

		await screen.findByText(mockProject.name);
		// It is a drag handle, not an action: a focusable button here would be a
		// dead tab stop, since Enter/Space do nothing and the step buttons own
		// the keyboard path.
		expect(screen.queryByRole("button", { name: /drag to reorder/i })).toBeNull();
		const handle = container.querySelector('[data-reorder-grip][role="presentation"]');
		expect(handle).not.toBeNull();
		expect(handle?.getAttribute("tabindex")).toBeNull();
	});

	it("gives every truncating identifier a reachable full value", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks: [mockTask], todoCount: 0 }]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		expect(await screen.findByTitle(mockProject.name)).toBeInTheDocument();
		expect(screen.getByTitle(mockProject.path)).toBeInTheDocument();
		expect(screen.getByTitle(getTaskTitle(mockTask))).toBeInTheDocument();
	});
});

describe("ActivityOverview row complete action", () => {
	const user = userEvent.setup();

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [mockTask], todoCount: 0 },
		]);
	});

	it("gives every task row a complete button, and hibernated rows none", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [mockTask, { ...mockTask, id: "t2", title: "Sleeping", hibernated: true }],
			},
		]);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);
		await screen.findByText("Sleeping");

		expect(screen.getAllByTestId("activity-row-complete")).toHaveLength(1);
		expect(
			screen.getByLabelText(`Move to Completed — ${getTaskTitle(mockTask)}`),
		).toBeInTheDocument();
		// The hidden pending spinner must not run an infinite animation (issue #1949).
		expect(screen.getByTestId("activity-row-complete").querySelector(".animate-spin")).toBeNull();
	});

	it("completes through the shared confirmed move and drops the row", async () => {
		mockedMove.mockImplementation(async ({ afterOptimistic }) => {
			afterOptimistic?.();
			return true;
		});

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);
		await screen.findByText(getTaskTitle(mockTask));

		await user.click(screen.getByTestId("activity-row-complete"));

		expect(mockedMove).toHaveBeenCalledWith(
			expect.objectContaining({ newStatus: "completed", alwaysConfirm: true }),
		);
		// The Activity row asks in the centred modal; only the Active Tasks sidebar anchors it.
		expect(mockedMove.mock.calls[0][0].anchor).toBeUndefined();
		await waitFor(() => expect(screen.queryByTestId("activity-row-complete")).toBeNull());
	});

	it("brings the row back when the move fails", async () => {
		mockedMove.mockImplementation(async ({ afterOptimistic, onFailure }) => {
			afterOptimistic?.();
			onFailure?.(new Error("boom"));
			return true;
		});

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);
		await screen.findByText(getTaskTitle(mockTask));

		await user.click(screen.getByTestId("activity-row-complete"));

		await waitFor(() => expect(screen.getByTestId("activity-row-complete")).toBeInTheDocument());
		expect(screen.getByText(getTaskTitle(mockTask))).toBeInTheDocument();
	});

	it("does not navigate to the task when the complete button is clicked", async () => {
		const navigate = vi.fn();
		mockedMove.mockResolvedValue(true);

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={navigate} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);
		await screen.findByText(getTaskTitle(mockTask));

		await user.click(screen.getByTestId("activity-row-complete"));

		expect(navigate).not.toHaveBeenCalled();
	});
});

describe("ActivityOverview — spaces grouping", () => {
	it("renders the flat, headerless dashboard when no spaces exist", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks: [], todoCount: 0 }]);
		renderActivityOverview();
		await waitFor(() => expect(screen.getByText("My Project")).toBeInTheDocument());
		expect(document.querySelector('[data-testid^="space-group-"]')).toBeNull();
	});

	it("groups projects under space headers when spaces exist, with the computed bottom block", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({
			version: 1,
			spaces: [{ id: "sp_a", name: "Client X", parentId: null, projectIds: ["p1"], createdAt: 1 }],
			order: ["sp_a"],
		});
		const other: Project = { ...mockProject, id: "p2", name: "Loose Project", path: "/tmp/loose" };
		renderWithProjects([mockProject, other]);
		await waitFor(() => expect(screen.getByTestId("space-header-sp_a")).toHaveTextContent("Client X"));
		expect(within(screen.getByTestId("space-group-sp_a")).getByText("My Project")).toBeInTheDocument();
		expect(within(screen.getByTestId("space-group-rest")).getByText("Loose Project")).toBeInTheDocument();
	});

	it("leaves hibernated tasks out of a space header's working count", async () => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{
				projectId: "p1",
				todoCount: 0,
				tasks: [
					{ ...mockTask, id: "t1", status: "in-progress" as const },
					{ ...mockTask, id: "t2", status: "in-progress" as const, hibernated: true },
					{ ...mockTask, id: "t3", status: "review-by-ai" as const, hibernated: true },
				],
			},
		]);
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({
			version: 1,
			spaces: [{ id: "sp_a", name: "Client X", parentId: null, projectIds: ["p1"], createdAt: 1 }],
			order: ["sp_a"],
		});

		render(
			<I18nProvider>
				<ActivityOverview projects={[mockProject]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} />
			</I18nProvider>,
		);

		const header = await screen.findByTestId("space-header-sp_a");
		await waitFor(() => expect(header).toHaveTextContent("1 working"));
		expect(header).not.toHaveTextContent("3 working");
	});
});

// A row carrying tasks and a footer is ~300px tall, so a handful of them never
// fit on one screen: the user had to scroll to the drop target with the pointer
// held down. While a drag is in flight every row that can take it is one line.
describe("ActivityOverview — dragging a project", () => {
	const second: Project = { ...mockProject, id: "p2", name: "Second Project", path: "/tmp/second" };
	const third: Project = { ...mockProject, id: "p3", name: "Third Project", path: "/tmp/third" };

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [mockTask], todoCount: 4 },
			{ projectId: "p2", tasks: [], todoCount: 0 },
		]);
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({
			version: 1,
			spaces: [{ id: "sp_a", name: "Client X", parentId: null, projectIds: ["p1", "p2"], createdAt: 1 }],
			order: ["sp_a"],
		});
		mockedApi.request.reorderSpaceProjects.mockResolvedValue({} as never);
	});

	afterEach(() => {
		fireEvent.keyDown(window, { key: "Escape" });
	});

	function rowOf(projectName: string) {
		return screen.getByText(projectName).closest<HTMLElement>('[data-help-id="dashboard.project-row"]')!;
	}

	function gripOf(projectName: string) {
		return rowOf(projectName).querySelector<HTMLElement>("[data-reorder-grip]")!;
	}

	/** happy-dom has no layout: stack the rows 60px apart, 50px tall. */
	function layOutRows() {
		document.querySelectorAll<HTMLElement>('[data-help-id="dashboard.project-row"]').forEach((row, i) => {
			row.getBoundingClientRect = () => ({ top: i * 60, bottom: i * 60 + 50, left: 0, right: 600, width: 600, height: 50, x: 0, y: i * 60, toJSON: () => ({}) });
		});
	}

	function startDragging(projectName: string, clientY = 10) {
		layOutRows();
		fireEvent.pointerDown(gripOf(projectName), { button: 0, pointerId: 1, clientX: 5, clientY });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: clientY + 8 });
	}

	it("drops the task rows and the board footer for the duration of the drag", async () => {
		renderWithProjects([mockProject, second]);
		expect(await screen.findByText(getTaskTitle(mockTask))).toBeInTheDocument();
		startDragging("My Project");
		expect(screen.queryByText(getTaskTitle(mockTask))).not.toBeInTheDocument();
		expect(screen.queryByTestId("project-open-board-p1")).not.toBeInTheDocument();
		expect(screen.queryByTestId("project-open-board-p2")).not.toBeInTheDocument();
		// The one thing a row being reordered is for: which project it is.
		expect(screen.getByText("Second Project")).toBeInTheDocument();
	});

	it("hides the path so the row is a single line", async () => {
		renderWithProjects([mockProject, second]);
		expect(await screen.findByTitle("/home/user/my-project")).toBeInTheDocument();
		startDragging("My Project");
		expect(within(rowOf("Second Project")).queryByTitle("/tmp/second")).not.toBeInTheDocument();
	});

	// The preview has to match the rows it moves between, and the slot it left
	// has to read as empty rather than as a second copy of the same project.
	it("carries a compact, inert copy of the row and leaves an empty slot behind", async () => {
		renderWithProjects([mockProject, second]);
		await screen.findByText(getTaskTitle(mockTask));
		startDragging("My Project");
		const preview = document.querySelector<HTMLElement>("[data-reorder-preview]")!;
		expect(preview).toHaveAttribute("aria-hidden", "true");
		expect(preview).toHaveAttribute("data-compact");
		expect(preview.querySelector("[data-testid]")).toBeNull();
		expect(rowOf("Second Project").hasAttribute("data-reorder-placeholder")).toBe(false);
		expect(document.querySelectorAll("[data-reorder-placeholder]")).toHaveLength(1);
	});

	it("does not start a drag on a press without movement", async () => {
		renderWithProjects([mockProject, second]);
		await screen.findByText(getTaskTitle(mockTask));
		layOutRows();
		fireEvent.pointerDown(gripOf("My Project"), { button: 0, pointerId: 1, clientX: 5, clientY: 10 });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 5, clientY: 10 });
		expect(document.querySelector("[data-compact]")).toBeNull();
		expect(mockedApi.request.reorderSpaceProjects).not.toHaveBeenCalled();
	});

	it("drops into the slot the list shows and renders the new order at once", async () => {
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({
			version: 1,
			spaces: [{ id: "sp_a", name: "Client X", parentId: null, projectIds: ["p1", "p2", "p3"], createdAt: 1 }],
			order: ["sp_a"],
		});
		renderWithProjects([mockProject, second, third]);
		await screen.findByText("Third Project");
		await screen.findByText(getTaskTitle(mockTask));
		startDragging("My Project");
		// The preview's middle (107) passes row 2's middle (85), not row 3's (145).
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: 100 });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 5, clientY: 100 });
		expect(mockedApi.request.reorderSpaceProjects).toHaveBeenCalledWith({ spaceId: "sp_a", projectIds: ["p2", "p1", "p3"] });
		const names = [...document.querySelectorAll('[data-help-id="dashboard.project-row"]')].map((row) => row.textContent);
		expect(names[0]).toContain("Second Project");
		expect(names[1]).toContain("My Project");
		expect(document.querySelector("[data-reorder-preview]")).toBeNull();
		expect(screen.getByText(getTaskTitle(mockTask))).toBeInTheDocument();
	});

	it("puts everything back without reordering when Escape cancels the drag", async () => {
		renderWithProjects([mockProject, second]);
		await screen.findByText(getTaskTitle(mockTask));
		startDragging("My Project");
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: 100 });
		fireEvent.keyDown(window, { key: "Escape" });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 5, clientY: 100 });
		expect(mockedApi.request.reorderSpaceProjects).not.toHaveBeenCalled();
		expect(document.querySelector("[data-compact]")).toBeNull();
		expect(document.querySelector("[data-reorder-preview]")).toBeNull();
		expect(screen.getByText(getTaskTitle(mockTask))).toBeInTheDocument();
	});

	// An open overlay swallows Escape from its own capture listener; the drag's
	// listener has to run before it, or Escape would close the overlay and the
	// release would still drop.
	it("cancels on Escape even when an earlier capture listener would swallow it", async () => {
		const swallow = (event: KeyboardEvent) => event.stopImmediatePropagation();
		window.addEventListener("keydown", swallow, true);
		try {
			renderWithProjects([mockProject, second]);
			await screen.findByText(getTaskTitle(mockTask));
			startDragging("My Project");
			fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: 100 });
			fireEvent.keyDown(window, { key: "Escape" });
			fireEvent.pointerUp(window, { pointerId: 1, clientX: 5, clientY: 100 });
			expect(mockedApi.request.reorderSpaceProjects).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener("keydown", swallow, true);
		}
	});

	// Without spaces the list is the global order, and the Operations board is
	// pinned above it: dragging past the top lands under the pin, never above it.
	it("keeps a flat-list drop below the pinned Operations board", async () => {
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({ version: 1, spaces: [], order: [] });
		const ops: Project = { ...mockProject, id: "ops", name: "Operations", path: "", kind: "virtual", builtin: true };
		const onReorderProjects = vi.fn();
		render(
			<I18nProvider>
				<ActivityOverview projects={[ops, mockProject, second]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} onReorderProjects={onReorderProjects} />
			</I18nProvider>,
		);
		await screen.findByText(getTaskTitle(mockTask));
		layOutRows();
		fireEvent.pointerDown(gripOf("Second Project"), { button: 0, pointerId: 1, clientX: 5, clientY: 130 });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: 138 });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 5, clientY: -200 });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 5, clientY: -200 });
		expect(onReorderProjects).toHaveBeenCalledWith(["ops", "p2", "p1"]);
	});

	it("keeps the reorder controls out of text selection", async () => {
		renderWithProjects([mockProject, second]);
		await screen.findByText(getTaskTitle(mockTask));
		expect(gripOf("My Project").parentElement).toHaveClass("select-none");
	});
});

// The row's whole left half already navigated into the board, but nothing said
// so and nothing said what the board holds that this screen does not.
describe("ActivityOverview — the board footer", () => {
	it("offers Open board even on a project with nothing active", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [], todoCount: 0 },
		]);
		renderWithProjects([mockProject]);
		expect(await screen.findByTestId("project-open-board-p1")).toHaveTextContent("Open board");
	});

	it("states the work parked on the board that this screen never lists", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [], todoCount: 42 },
		]);
		renderWithProjects([mockProject]);
		expect(await screen.findByTestId("project-todo-count-p1")).toHaveTextContent("42 in To Do");
	});

	it("says nothing rather than zero when the board is empty", async () => {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [], todoCount: 0 },
		]);
		renderWithProjects([mockProject]);
		await screen.findByTestId("project-open-board-p1");
		expect(screen.queryByTestId("project-todo-count-p1")).not.toBeInTheDocument();
	});

	it("opens that project's board", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [], todoCount: 3 },
		]);
		renderWithProjects([mockProject], navigate);
		await user.click(await screen.findByTestId("project-open-board-p1"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1" });
	});
});

// Coordinators are what the user opens to talk to a project, so the dashboard
// pins every active one above the attention rows whatever its status.
describe("ActivityOverview — coordinator rows", () => {
	const coordinator = (id: string, seq: number, title: string, extra: Partial<Task> = {}): Task => ({
		...mockTask,
		id,
		seq,
		title,
		description: title,
		taskType: "coordinator",
		worktreePath: null,
		...extra,
	});
	const ordinary = (id: string, seq: number, title: string, status: Task["status"]): Task => ({
		...mockTask,
		id,
		seq,
		title,
		description: title,
		status,
	});

	function mockTasks(tasks: Task[]) {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks, todoCount: 0 }]);
	}

	const rows = () => screen.queryAllByTestId("dashboard-coordinator-row");

	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("shows a working coordinator as its own row instead of folding it into the footer count", async () => {
		mockTasks([coordinator("c1", 10, "Run the migration", { status: "in-progress" }), ordinary("t2", 2, "Port ledger", "in-progress")]);
		renderActivityOverview();
		await screen.findByText("Run the migration");
		expect(rows()).toHaveLength(1);
		expect(rows()[0].textContent).toContain("Agent is Working");
		// Only the ordinary working task is left in the footer.
		expect(screen.getByText("1 agent working")).toBeInTheDocument();
	});

	it("paints the coordinator row's title in the accent ink", async () => {
		mockTasks([coordinator("c1", 10, "Run the migration", { status: "in-progress" })]);
		renderActivityOverview();

		expect((await screen.findByText("Run the migration")).className).toContain(COORDINATOR_TITLE);
	});

	it("lists a waiting coordinator once, above the ordinary attention rows, with no Complete check", async () => {
		mockTasks([ordinary("t2", 2, "Copy pass", "user-questions"), coordinator("c1", 10, "Lead onboarding", { status: "user-questions" })]);
		renderActivityOverview();
		await screen.findByText("Lead onboarding");
		expect(screen.getAllByText("Lead onboarding")).toHaveLength(1);
		const group = screen.getByRole("group", { name: "Coordinators" });
		expect(within(group).queryByTestId("activity-row-complete")).toBeNull();
		expect(group.compareDocumentPosition(screen.getByText("Copy pass")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("renders nothing extra for a project without coordinators", async () => {
		mockTasks([ordinary("t2", 2, "Copy pass", "user-questions")]);
		renderActivityOverview();
		await screen.findByText("Copy pass");
		expect(screen.queryByRole("group", { name: "Coordinators" })).toBeNull();
	});

	it("lists every coordinator: live first, then disconnected, then hibernated", async () => {
		mockTasks([
			coordinator("c-hib", 1, "Infra lead", { status: "in-progress", hibernated: true }),
			coordinator("c-lost", 2, "Research lead", { status: "in-progress", worktreePath: "/tmp/wt", runtimeState: { runtime: "idle", updatedAt: 0 } }),
			coordinator("c-live", 3, "Release lead", { status: "in-progress" }),
			coordinator("c-wait", 4, "Docs lead", { status: "review-by-user" }),
		]);
		renderActivityOverview();
		await screen.findByText("Infra lead");
		expect(rows().map((r) => r.getAttribute("data-coordinator-state"))).toEqual(["live", "live", "no-agent", "hibernated"]);
		const hibernated = rows()[3];
		expect(hibernated.textContent).toContain("Hibernated");
		// A parked coordinator must not claim an agent is working.
		expect(hibernated.textContent).not.toContain("Agent is Working");
	});

	it("opens the coordinator's task on click and never moves it", async () => {
		const navigate = vi.fn();
		mockTasks([coordinator("c-hib", 1, "Infra lead", { status: "in-progress", hibernated: true })]);
		renderActivityOverview(navigate);
		await userEvent.setup().click(await screen.findByText("Infra lead"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "c-hib" });
		expect(mockedMove).not.toHaveBeenCalled();
	});
});

// With "Number keys follow spaces" on, the dashboard is ONE list in digit order:
// spaces and standalone projects interleaved, instead of space groups plus Home.
describe("ActivityOverview — mixed top-level order", () => {
	const names = ["chisim", "polymarket", "bus", "pollex", "Nerd-Dictum", "voxscript", "ds_api", "dev-3.0", "aux"];
	const board: Project[] = names.map((n) => ({ ...mockProject, id: n, name: n, path: `/tmp/${n}` }));
	const hands = { id: "sp_hands", name: "hands.ru", parentId: null, projectIds: ["bus", "pollex", "voxscript", "ds_api", "aux"], createdAt: 1 };

	function mockSpaces(extra: Record<string, unknown> = {}) {
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({
			version: 1,
			spaces: [hands],
			order: ["sp_hands"],
			...extra,
		});
	}

	function renderMixed(on = true, selectedSpaceId: string | null = null) {
		return render(
			<I18nProvider>
				<ActivityOverview
					projects={board}
					navigate={vi.fn()}
					dispatch={vi.fn()}
					bellCounts={new Map()}
					onRemoveProject={vi.fn()}
					onOpenAddProject={vi.fn()}
					digitsFollowSpaces={on}
					selectedSpaceId={selectedSpaceId}
				/>
			</I18nProvider>,
		);
	}

	/** Top-level blocks in document order: a space group's testid or a standalone project's id. */
	function topLevel(): string[] {
		const all = document.querySelectorAll<HTMLElement>('[data-testid^="space-group-"], [data-help-id="dashboard.project-row"]');
		return Array.from(all)
			.filter((el) => !el.parentElement?.closest('[data-testid^="space-group-"]'))
			.map((el) => el.getAttribute("data-testid") ?? el.querySelector('[data-hint-id^="project:"]')!.getAttribute("data-hint-id")!.slice(8));
	}

	beforeEach(() => {
		vi.clearAllMocks();
		_resetMixedOrderStore();
		localStorage.clear();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
		mockedApi.request.reorderMixedOrder.mockResolvedValue({} as never);
		mockSpaces();
	});

	afterEach(() => {
		Reflect.deleteProperty(window, "__electrobunWebviewId");
	});

	it("off: keeps the grouped dashboard with its Home block and no space grip", async () => {
		renderMixed(false);
		await screen.findByTestId("space-group-sp_hands");
		expect(screen.getByTestId("space-group-rest")).toHaveTextContent("Home");
		expect(screen.getByTestId("space-header-sp_hands").parentElement!.querySelector("[data-reorder-grip]")).toBeNull();
	});

	it("on: one interleaved list with no Home heading, standalone rows not indented", async () => {
		renderMixed();
		await screen.findByTestId("space-group-sp_hands");
		expect(screen.queryByTestId("space-group-rest")).toBeNull();
		expect(topLevel()).toEqual(["chisim", "polymarket", "space-group-sp_hands", "Nerd-Dictum", "dev-3.0"]);
		const standalone = screen.getByText("chisim").closest('[data-help-id="dashboard.project-row"]')!;
		expect(standalone.closest(".border-l")).toBeNull();
		expect(within(screen.getByTestId("space-group-sp_hands")).getAllByText(/^(bus|pollex|voxscript|ds_api|aux)$/)).toHaveLength(5);
	});

	it("on with no spaces at all: a flat, draggable list in the stored order", async () => {
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({
			version: 1,
			spaces: [],
			order: [],
			mixedOrder: ["aux", "chisim"],
		});
		renderMixed();
		await screen.findByText("aux");
		expect(topLevel().slice(0, 3)).toEqual(["aux", "chisim", "polymarket"]);
		expect(document.querySelector("[data-reorder-grip]")).not.toBeNull();
	});

	it("on: follows the stored mixedOrder", async () => {
		mockSpaces({ mixedOrder: ["dev-3.0", "sp_hands"] });
		renderMixed();
		await screen.findByTestId("space-group-sp_hands");
		// Projects the saved order never named follow in board order.
		expect(topLevel()).toEqual(["dev-3.0", "space-group-sp_hands", "chisim", "polymarket", "Nerd-Dictum"]);
	});

	it("on: puts a ⌘N hint on the first nine entries (desktop only)", async () => {
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		const mac = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		renderMixed();
		await screen.findByTestId("space-group-sp_hands");
		expect(screen.getByTestId("digit-key-chisim")).toHaveTextContent("⌘1");
		expect(screen.getByTestId("digit-key-sp_hands")).toHaveTextContent("⌘3");
		expect(screen.getByTestId("digit-key-dev-3.0")).toHaveTextContent("⌘5");
		mac.mockRestore();
	});

	it("on: labels keys G N in remote mode, where the digits follow G", async () => {
		renderMixed();
		await screen.findByTestId("space-group-sp_hands");
		expect(screen.getByTestId("digit-key-chisim")).toHaveTextContent("G 1");
		expect(document.body.textContent).not.toContain("⌘1");
	});

	it("on: puts a drag grip on the space header", async () => {
		renderMixed();
		const header = (await screen.findByTestId("space-header-sp_hands")).parentElement!;
		const grip = header.querySelector("[data-reorder-grip]");
		expect(grip).not.toBeNull();
		expect(grip).toHaveAttribute("title", "Drag space");
	});

	it("on: Move up on a space steps within the mixed order, not the space order", async () => {
		const user = userEvent.setup();
		// The write stays out, so the order on screen is the shown-at-once one.
		mockedApi.request.reorderMixedOrder.mockReturnValue(new Promise(() => {}));
		renderMixed();
		await user.click(await screen.findByTestId("space-menu-sp_hands"));
		await user.click(screen.getByTestId("space-move-up-sp_hands"));
		expect(mockedApi.request.reorderMixedOrder).toHaveBeenCalledWith({
			ids: ["chisim", "sp_hands", "polymarket", "Nerd-Dictum", "dev-3.0"],
		});
		expect(mockedApi.request.reorderSpaces).not.toHaveBeenCalled();
		// The new order shows at once, before the push confirms it.
		await waitFor(() => expect(topLevel()).toEqual(["chisim", "space-group-sp_hands", "polymarket", "Nerd-Dictum", "dev-3.0"]));
	});

	it("on: a standalone row's down button steps within the mixed order", async () => {
		const user = userEvent.setup();
		renderMixed();
		const row = (await screen.findByText("polymarket")).closest<HTMLElement>('[data-help-id="dashboard.project-row"]')!;
		await user.click(within(row).getByTitle("Move project down"));
		expect(mockedApi.request.reorderMixedOrder).toHaveBeenCalledWith({
			ids: ["chisim", "sp_hands", "polymarket", "Nerd-Dictum", "dev-3.0"],
		});
	});

	it("on: puts the old order back and toasts when the write fails", async () => {
		const user = userEvent.setup();
		mockedApi.request.reorderMixedOrder.mockRejectedValue(new Error("boom"));
		renderMixed();
		await user.click(await screen.findByTestId("space-menu-sp_hands"));
		await user.click(screen.getByTestId("space-move-up-sp_hands"));
		await waitFor(() => expect(topLevel()).toEqual(["chisim", "polymarket", "space-group-sp_hands", "Nerd-Dictum", "dev-3.0"]));
	});

	it("on, but filtered to Home: rows offer no reorder, since the digits ignore the flat order", async () => {
		renderMixed(true, "home");
		await screen.findByTestId("space-group-rest");
		expect(document.querySelector("[data-reorder-grip]")).toBeNull();
		const row = screen.getByText("chisim").closest<HTMLElement>('[data-help-id="dashboard.project-row"]')!;
		expect(row.querySelector("[data-reorder-grip]")).toBeNull();
		expect(within(row).getByTitle("Move project up")).toBeDisabled();
		expect(within(row).getByTitle("Move project down")).toBeDisabled();
	});

	it("shows the ⌘0 hint on Operations whenever the setting is on, search and filter included", async () => {
		(window as Window & { __electrobunWebviewId?: number }).__electrobunWebviewId = 1;
		const ops: Project = { ...mockProject, id: "ops", name: "Operations", kind: "virtual", builtin: true };
		render(
			<I18nProvider>
				<ActivityOverview projects={[ops, ...board]} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} onRemoveProject={vi.fn()} onOpenAddProject={vi.fn()} digitsFollowSpaces selectedSpaceId="home" />
			</I18nProvider>,
		);
		await screen.findByTestId("space-group-rest");
		const opsRow = screen.getByTestId("space-group-rest").parentElement!.querySelector('[data-help-id="dashboard.ops-board"]')!;
		expect(opsRow.querySelector("kbd")?.textContent).toMatch(/^(⌘|Ctrl\+|G )0$/);
	});

	it("on, but filtered to Home: falls back to the grouped path with no space grip", async () => {
		renderMixed(true, "home");
		await screen.findByTestId("space-group-rest");
		expect(screen.getByTestId("space-group-rest")).toHaveTextContent("Home");
		expect(screen.queryByTestId("space-group-sp_hands")).toBeNull();
	});

	it("on, but filtered to one space: renders the grouped path with no space grip", async () => {
		renderMixed(true, "sp_hands");
		const header = (await screen.findByTestId("space-header-sp_hands")).parentElement!;
		expect(header.querySelector("[data-reorder-grip]")).toBeNull();
	});
});

describe("ActivityOverview — mixed order on a narrow viewport", () => {
	const originalInnerWidth = window.innerWidth;
	const originalMatchMedia = window.matchMedia;
	const names = ["chisim", "bus", "pollex"];
	const board: Project[] = names.map((n) => ({ ...mockProject, id: n, name: n, path: `/tmp/${n}` }));
	const hands = { id: "sp_hands", name: "hands.ru", parentId: null, projectIds: ["bus", "pollex"], createdAt: 1 };

	beforeEach(() => {
		vi.clearAllMocks();
		_resetMixedOrderStore();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
		mockedApi.request.reorderMixedOrder.mockResolvedValue({} as never);
		mockedApi.request.reorderSpaceProjects.mockResolvedValue({} as never);
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({ version: 1, spaces: [hands], order: ["sp_hands"] });
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: (query: string) => ({
				matches: true,
				media: query,
				onchange: null,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			}),
		});
	});

	afterEach(() => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
		Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
	});

	async function openSheetOf(name: string, selectedSpaceId: string | null = null) {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActivityOverview projects={board} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} onRemoveProject={vi.fn()} onReorderProjects={vi.fn()} digitsFollowSpaces selectedSpaceId={selectedSpaceId} />
			</I18nProvider>,
		);
		const row = (await screen.findByText(name)).closest<HTMLElement>('[data-help-id="dashboard.project-row"]')!;
		await user.click(within(row).getByTitle("Project actions"));
		return { user, sheet: screen.getByTestId("activity-project-action-sheet") };
	}

	it("steps a standalone project within the mixed list", async () => {
		const { user, sheet } = await openSheetOf("chisim");
		await user.click(within(sheet).getByText("Move project down"));
		expect(mockedApi.request.reorderMixedOrder).toHaveBeenCalledWith({ ids: ["sp_hands", "chisim"] });
	});

	it("steps a project inside a space within that space, not the flat order", async () => {
		const { user, sheet } = await openSheetOf("bus");
		expect(within(sheet).getByText("Move project up").closest("button")).toBeDisabled();
		await user.click(within(sheet).getByText("Move project down"));
		expect(mockedApi.request.reorderSpaceProjects).toHaveBeenCalledWith({ spaceId: "sp_hands", projectIds: ["pollex", "bus"] });
		expect(mockedApi.request.reorderMixedOrder).not.toHaveBeenCalled();
	});

	it("sends one space step at a time: Move is off while the request is out, and the next tap steps from the answer", async () => {
		const third: Project = { ...mockProject, id: "third", name: "third", path: "/tmp/third" };
		board.push(third);
		hands.projectIds = ["bus", "pollex", "third"];
		let settle!: (value: never) => void;
		mockedApi.request.reorderSpaceProjects.mockReturnValueOnce(new Promise<never>((resolve) => { settle = resolve; }));
		try {
			const { user, sheet } = await openSheetOf("bus");
			const down = within(sheet).getByText("Move project down").closest("button")!;
			await user.click(down);
			await user.click(down);
			expect(mockedApi.request.reorderSpaceProjects).toHaveBeenCalledTimes(1);
			expect(mockedApi.request.reorderSpaceProjects).toHaveBeenLastCalledWith({ spaceId: "sp_hands", projectIds: ["pollex", "bus", "third"] });
			expect(down).toBeDisabled();
			await act(async () => settle({} as never));
			await waitFor(() => expect(down).not.toBeDisabled());
		} finally {
			board.pop();
			hands.projectIds = ["bus", "pollex"];
		}
	});

	it("offers no Move actions for a row outside the mixed list and outside a space", async () => {
		const { sheet } = await openSheetOf("chisim", "home");
		expect(within(sheet).queryByText("Move project up")).toBeNull();
		expect(within(sheet).queryByText("Move project down")).toBeNull();
	});
});

describe("ActivityOverview — number key slots", () => {
	const names = ["alpha", "beta", "gamma", "delta"];
	const board: Project[] = names.map((n) => ({ ...mockProject, id: n, name: n, path: `/tmp/${n}` }));
	const space = { id: "sp_x", name: "Space X", parentId: null, projectIds: ["gamma", "delta"], createdAt: 1 };

	beforeEach(() => {
		vi.clearAllMocks();
		_resetMixedOrderStore();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([]);
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({ version: 1, spaces: [space], order: ["sp_x"], digitSlots: [null, "delta"] });
		// Like the host: store the pins, then push the new file.
		mockedApi.request.setDigitSlots.mockImplementation(async ({ slots }) => {
			const file = { version: 1, spaces: [space], order: ["sp_x"], digitSlots: slots };
			window.dispatchEvent(new CustomEvent("rpc:spacesUpdated", { detail: { file } }));
			return file as never;
		});
	});

	function renderBoard(follow = false) {
		return render(
			<I18nProvider>
				<ActivityOverview projects={board} navigate={vi.fn()} dispatch={vi.fn()} bellCounts={new Map()} onReorderProjects={vi.fn()} digitsFollowSpaces={follow} />
			</I18nProvider>,
		);
	}

	it("labels every row and space header with its key, pinned keys marked, and a click on a key pins the entry to it", async () => {
		renderBoard();
		const delta = await screen.findByTestId("digit-key-delta");
		await waitFor(() => expect(delta).toHaveAttribute("data-pinned", "true"));
		// The test page is remote, where a key is G then the digit.
		expect(delta).toHaveTextContent("G 2");
		expect(screen.getByTestId("digit-key-gamma")).toHaveTextContent("G 1");
		expect(screen.getByTestId("digit-key-gamma")).not.toHaveAttribute("data-pinned");
		expect(screen.getByTestId("digit-key-alpha")).toHaveTextContent("G 3");
		await userEvent.click(screen.getByTestId("digit-key-sp_x"));
		const keypad = await screen.findByTestId("digit-keypad");
		expect(within(keypad).getByTestId("digit-keypad-2")).toHaveTextContent("delta");
		await userEvent.click(within(keypad).getByTestId("digit-keypad-1"));
		await waitFor(() => expect(mockedApi.request.setDigitSlots).toHaveBeenCalledWith({ slots: ["sp_x", "delta", null, null, null, null, null, null, null] }));
		expect(screen.queryByTestId("digit-keypad")).toBeNull();
		expect(mockedApi.request.reorderMixedOrder).not.toHaveBeenCalled();
	});

	it("a digit typed after focus leaves the keypad goes to that field and pins nothing", async () => {
		renderBoard();
		const chip = await screen.findByTestId("digit-key-alpha");
		expect(chip).toHaveAccessibleName("G 3 opens alpha. Click to change");
		await userEvent.click(chip);
		await screen.findByTestId("digit-keypad");
		// Focus moves without a click (Tab, a shortcut), so only focus loss can close it.
		const search = screen.getByTestId("dashboard-project-search");
		act(() => search.focus());
		await userEvent.keyboard("5");
		expect(search).toHaveValue("5");
		expect(screen.queryByTestId("digit-keypad")).toBeNull();
		expect(mockedApi.request.setDigitSlots).not.toHaveBeenCalled();
	});

	it("arrow keys walk the keypad grid and Enter pins the focused key", async () => {
		renderBoard();
		await userEvent.click(await screen.findByTestId("digit-key-alpha"));
		const keypad = await screen.findByTestId("digit-keypad");
		expect(within(keypad).getByTestId("digit-keypad-3")).toHaveFocus();
		await userEvent.keyboard("{ArrowDown}");
		expect(within(keypad).getByTestId("digit-keypad-6")).toHaveFocus();
		await userEvent.keyboard("{ArrowLeft}");
		expect(within(keypad).getByTestId("digit-keypad-5")).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await waitFor(() => expect(mockedApi.request.setDigitSlots).toHaveBeenCalledWith({ slots: [null, "delta", null, null, "alpha", null, null, null, null] }));
	});

	it("Escape closes the keypad while a space is on the board", async () => {
		renderBoard();
		await userEvent.click(await screen.findByTestId("digit-key-alpha"));
		await screen.findByTestId("digit-keypad");
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByTestId("digit-keypad")).toBeNull());
		expect(mockedApi.request.setDigitSlots).not.toHaveBeenCalled();
	});

	it("drops a pin that no longer resolves on the next write, and offers Unpin all while only such pins are stored", async () => {
		(mockedApi.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({ version: 1, spaces: [space], order: ["sp_x"], digitSlots: ["gone"] });
		renderBoard();
		await userEvent.click(await screen.findByTestId("digit-key-alpha"));
		expect(await screen.findByTestId("digit-keypad-unpin-all")).toBeInTheDocument();
		await userEvent.click(screen.getByTestId("digit-keypad-3"));
		await waitFor(() => expect(mockedApi.request.setDigitSlots).toHaveBeenCalledWith({ slots: [null, null, "alpha", null, null, null, null, null, null] }));
	});

	it("the digit picks the key, Unpin puts one key back and Unpin all clears every pin", async () => {
		renderBoard(true);
		await waitFor(() => expect(screen.getByTestId("digit-key-delta")).toHaveAttribute("data-pinned", "true"));
		await userEvent.click(screen.getByTestId("digit-key-alpha"));
		await screen.findByTestId("digit-keypad");
		await userEvent.keyboard("4");
		await waitFor(() => expect(mockedApi.request.setDigitSlots).toHaveBeenCalledWith({ slots: [null, "delta", null, "alpha", null, null, null, null, null] }));
		await userEvent.click(screen.getByTestId("digit-key-delta"));
		await userEvent.click(await screen.findByTestId("digit-keypad-unpin"));
		await waitFor(() => expect(mockedApi.request.setDigitSlots).toHaveBeenLastCalledWith({ slots: [null, null, null, "alpha", null, null, null, null, null] }));
		await userEvent.click(screen.getByTestId("digit-key-alpha"));
		await userEvent.click(await screen.findByTestId("digit-keypad-unpin-all"));
		await waitFor(() => expect(mockedApi.request.setDigitSlots).toHaveBeenLastCalledWith({ slots: [] }));
	});
});
