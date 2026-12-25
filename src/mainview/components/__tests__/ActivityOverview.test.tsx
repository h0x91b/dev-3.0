import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ActivityOverview from "../ActivityOverview";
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
});

describe("ActivityOverview row complete action", () => {
	const user = userEvent.setup();

	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getAllProjectTasks.mockResolvedValue([
			{ projectId: "p1", tasks: [mockTask], todoCount: 0 },
		]);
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

	function mockTasks(tasks: Task[]) {
		mockedApi.request.getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks, todoCount: 0 }]);
	}

	beforeEach(() => {
		vi.clearAllMocks();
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

	it("on: puts the old order back and toasts when the write fails", async () => {
		const user = userEvent.setup();
		mockedApi.request.reorderMixedOrder.mockRejectedValue(new Error("boom"));
		renderMixed();
		await user.click(await screen.findByTestId("space-menu-sp_hands"));
		await user.click(screen.getByTestId("space-move-up-sp_hands"));
		await waitFor(() => expect(topLevel()).toEqual(["chisim", "polymarket", "space-group-sp_hands", "Nerd-Dictum", "dev-3.0"]));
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
});

