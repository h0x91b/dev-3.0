import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import ActiveTasksSidebar from "../ActiveTasksSidebar";
import { _resetCompletionOffersForTests, showCompletionAskOnScreen } from "../../completion-offers";
import type { CodingAgent, Project, Task } from "../../../shared/types";
import { installTaskMenuBuiltins } from "../../task-menu/__tests__/install-builtins";
import { installTaskMarkerBuiltins } from "../../task-markers/__tests__/install-builtins";
import { forgetRememberedFiltersInMemoryForTests, rememberedFilterStorageKey } from "../../hooks/useRememberedFilter";

// The menu's rows come from the taskMenu slot; every test starts on a fresh root with its built-ins,
// and the identity glyphs from the taskMarkers slot.
beforeEach(async () => {
	await installTaskMenuBuiltins();
	await installTaskMarkerBuiltins();
});

const terminalPreview = vi.hoisted(() => ({
	close: vi.fn(),
	handlers: {
		onMouseEnter: vi.fn(),
		onMouseLeave: vi.fn(),
	},
	state: {
		open: false,
		html: null,
		loading: false,
		pos: { top: 0, left: 0 },
		activeTaskId: null,
		cancelClose: vi.fn(),
		scheduleClose: vi.fn(),
	},
}));

vi.mock("../../hooks/useTerminalPreview", () => ({
	useTerminalPreview: () => terminalPreview,
}));

// Counts row renders: every ActiveTaskRow renders exactly one PriorityBadge.
const priorityBadgeRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock("../PriorityBadge", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../PriorityBadge")>();
	const Real = actual.default;
	return {
		...actual,
		default: (props: React.ComponentProps<typeof Real>) => {
			priorityBadgeRenders.count++;
			return <Real {...props} />;
		},
	};
});

vi.mock("../../utils/confirmTaskCompletion", () => ({
	confirmTaskCompletion: vi.fn(() => Promise.resolve(false)),
}));

vi.mock("../../rpc", () => ({
	api: {
		request: {
			moveTask: vi.fn(),
			renameTask: vi.fn(),
			getTerminalPreview: vi.fn(),
			getAllProjectTasks: vi.fn(() => Promise.resolve([])),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: [], order: [] })),
			setTaskPriority: vi.fn(() => Promise.resolve([])),
			setTaskHidden: vi.fn(() => Promise.resolve([])),
			getProjectPRs: vi.fn(() => Promise.resolve([])),
			resolveReviewedPr: vi.fn(() => Promise.resolve(null)),
			refreshTaskPrStatus: vi.fn(() => Promise.resolve(undefined)),
			// Feature-discovery tip rotation (useTipRotation).
			getGlobalSettings: vi.fn(() => Promise.resolve({ tipsDisabled: true })),
			getTipState: vi.fn(() => Promise.resolve({ snoozedUntil: 0, seen: {}, rotationIndex: 0 })),
			updateTipState: vi.fn((s) => Promise.resolve({ snoozedUntil: 0, seen: {}, rotationIndex: 0, ...s })),
		},
	},
}));

afterEach(() => {
	_resetCompletionOffersForTests();
});

beforeEach(() => {
	localStorage.removeItem("dev3-sidebar-scope");
	localStorage.removeItem("dev3-sidebar-show-hidden");
	localStorage.removeItem("dev3-sidebar-nested");
	localStorage.removeItem("dev3-sidebar-collapsed-parents");
	terminalPreview.close.mockClear();
});

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	isDefault: true,
	configurations: [
		{ id: "claude-bypass", name: "Bypass (Opus 4.7)" },
	],
	defaultConfigId: "claude-bypass",
};

const codexAgent: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	isDefault: true,
	configurations: [
		{ id: "codex-default", name: "Default (GPT-5.5 Heavy Bypass)", model: "gpt-5.5" },
	],
	defaultConfigId: "codex-default",
};

const project: Project = {
	id: "p1",
	name: "Test",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
};

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "t1",
		seq: 494,
		projectId: "p1",
		title: "Привет! как сам?",
		description: "Привет! как сам?",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt",
		branchName: "feat/test",
		groupId: "g1",
		variantIndex: 1,
		agentId: "builtin-claude",
		configId: "claude-bypass",
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

	describe("ActiveTasksSidebar", () => {
	it("sends one hide request from the row and dispatches every task it returns", async () => {
		const { api } = await import("../../rpc");
		const changed = [makeTask({ hidden: true }), makeTask({ id: "t2", hidden: true })];
		vi.mocked(api.request.setTaskHidden).mockResolvedValueOnce(changed);
		const dispatch = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask()]} dispatch={dispatch}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		await userEvent.click(screen.getByTestId("sidebar-task-hidden-toggle-t1"));

		expect(api.request.setTaskHidden).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", hidden: true });
		await waitFor(() => expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: changed[0] }));
		expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: changed[1] });
	});

	it("hides tasks by default and remembers when the user reveals them", async () => {
		const user = userEvent.setup();
		const tasks = [
			makeTask({ id: "visible", title: "Visible task", groupId: null, variantIndex: null }),
			makeTask({ id: "hidden", title: "Hidden task", groupId: null, variantIndex: null, hidden: true }),
		];
		const props = {
			project,
			tasks,
			activeTaskId: undefined,
			dispatch: vi.fn(),
			navigate: vi.fn(),
			agents: [claudeAgent],
			bellCounts: new Map<string, number>(),
			taskPorts: new Map<string, never[]>(),
		};
		const { unmount } = render(
			<I18nProvider>
				<ActiveTasksSidebar {...props} />
			</I18nProvider>,
		);

		expect(screen.getByText("Visible task")).toBeInTheDocument();
		expect(screen.queryByText("Hidden task")).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "View" }));
		await user.click(screen.getByRole("checkbox", { name: "Show hidden tasks" }));
		expect(screen.getByText("Hidden task")).toBeInTheDocument();
		expect(screen.getByTestId("sidebar-task-hidden-badge-hidden")).toBeInTheDocument();
		expect(localStorage.getItem("dev3-sidebar-show-hidden")).toBe("true");

		unmount();
		render(
			<I18nProvider>
				<ActiveTasksSidebar {...props} />
			</I18nProvider>,
		);
		expect(screen.getByText("Hidden task")).toBeInTheDocument();
	});

	it("keeps a folded parent open while it holds the open task or the one being asked about", () => {
		localStorage.setItem("dev3-sidebar-nested", "true");
		localStorage.setItem("dev3-sidebar-collapsed-parents", JSON.stringify(["parent"]));
		const solo = { groupId: null, variantIndex: null };
		const tasks = [
			makeTask({ ...solo, id: "parent", title: "Parent task" }),
			makeTask({ ...solo, id: "child", title: "Child task", origin: { kind: "task", taskId: "parent", projectId: "p1" } }),
		];
		const sidebar = (activeTaskId?: string) => (
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={tasks} activeTaskId={activeTaskId} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>
		);
		const { rerender } = render(sidebar());
		expect(screen.queryByText("Child task")).not.toBeInTheDocument();

		rerender(sidebar("child"));
		expect(screen.getByText("Child task")).toBeInTheDocument();

		rerender(sidebar());
		expect(screen.queryByText("Child task")).not.toBeInTheDocument();
		let answered = () => {};
		act(() => { answered = showCompletionAskOnScreen({ taskId: "child", projectId: "p1" }); });
		expect(screen.getByText("Child task")).toBeInTheDocument();
		act(() => answered());
		expect(screen.queryByText("Child task")).not.toBeInTheDocument();
	});

	it("consumes the Escape that closes the View menu", () => {
		const appListener = vi.fn();
		window.addEventListener("keydown", appListener);
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask()]} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);
		fireEvent.click(screen.getByTestId("sidebar-view-button"));
		// fireEvent returns false when the default action was prevented.
		expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
		window.removeEventListener("keydown", appListener);
		expect(appListener).not.toHaveBeenCalled();
		expect(screen.queryByTestId("sidebar-view-menu")).not.toBeInTheDocument();
		expect(screen.getByTestId("sidebar-view-button")).toHaveFocus();
	});

	describe("hibernated tasks", () => {
		function renderTasks(tasks: Task[]) {
			const props = {
				project, dispatch: vi.fn(), navigate: vi.fn(), agents: [claudeAgent],
				bellCounts: new Map<string, number>(), taskPorts: new Map<string, never[]>(),
			};
			const view = render(
				<I18nProvider>
					<ActiveTasksSidebar {...props} tasks={tasks} />
				</I18nProvider>,
			);
			const rerenderTasks = (next: Task[]) => view.rerender(
				<I18nProvider>
					<ActiveTasksSidebar {...props} tasks={next} />
				</I18nProvider>,
			);
			return { ...view, rerenderTasks };
		}

		it("leaves hibernated tasks out by default and brings them back from the View menu", async () => {
			const { api } = await import("../../rpc");
			vi.mocked(api.request.setTaskHidden).mockClear();
			const user = userEvent.setup();
			renderTasks([
				makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }),
				makeTask({ id: "sleep", title: "Sleeping task", groupId: null, variantIndex: null, hibernated: true }),
			]);

			expect(screen.getByText("Live task")).toBeInTheDocument();
			expect(screen.queryByText("Sleeping task")).not.toBeInTheDocument();
			await user.click(screen.getByTestId("sidebar-view-button"));
			await user.click(screen.getByTestId("sidebar-view-show-hidden"));
			expect(screen.getByText("Sleeping task")).toBeInTheDocument();
			expect(screen.getByTestId("sidebar-hibernated-badge")).toBeInTheDocument();
			// Visibility only: revealing never writes anything about the task.
			expect(api.request.setTaskHidden).not.toHaveBeenCalled();
		});

		it("gives a revealed hibernated row ✕ instead of ✓, and a declined ✕ changes nothing", async () => {
			const user = userEvent.setup();
			const { confirmTaskCompletion } = await import("../../utils/confirmTaskCompletion");
			const { api } = await import("../../rpc");
			const view = renderTasks([
				makeTask({ id: "live", title: "Live task", status: "review-by-user", groupId: null, variantIndex: null }),
				makeTask({ id: "sleep", title: "Sleeping task", status: "review-by-user", worktreePath: "/tmp/wt", groupId: null, variantIndex: null, hibernated: true }),
			]);
			await user.click(screen.getByTestId("sidebar-view-button"));
			await user.click(screen.getByTestId("sidebar-view-show-hidden"));
			const rail = (id: string) => within(screen.getByTestId(`sidebar-status-rail-${id}`));

			expect(rail("live").getByTestId("task-card-quick-complete")).toBeInTheDocument();
			expect(rail("live").queryByTestId("task-card-quick-cancel")).not.toBeInTheDocument();
			expect(rail("sleep").queryByTestId("task-card-quick-complete")).not.toBeInTheDocument();

			await user.click(rail("sleep").getByRole("button", { name: "Cancel task" }));

			expect(vi.mocked(confirmTaskCompletion)).toHaveBeenCalledWith(
				expect.objectContaining({ id: "sleep" }), expect.anything(), "cancelled", expect.anything(), expect.anything(), expect.objectContaining({ alwaysConfirm: true, anchor: expect.any(HTMLElement) }),
			);
			expect(vi.mocked(api.request.moveTask)).not.toHaveBeenCalled();
			expect(view.container.querySelector('[data-task-id="sleep"]')).not.toBeNull();
		});
	});

	it("shows teardown feedback and blocks a shutting-down task", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ shuttingDown: true })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const status = screen.getByRole("status");
		expect(status).toHaveAttribute("aria-busy", "true");
		expect(screen.getByText("Shutting down…")).toBeInTheDocument();
		expect(screen.getByText("Closing session & worktree")).toBeInTheDocument();

		await user.click(screen.getByText("Привет! как сам?"));
		expect(navigate).not.toHaveBeenCalled();
	});

	it("toggles between project and global scope and fetches all-project tasks", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		const otherProject: Project = {
			id: "p2",
			name: "Other Project",
			path: "/tmp/other",
			setupScript: "",
			devScript: "",
			cleanupScript: "",
			defaultBaseBranch: "main",
			createdAt: "2025-01-01T00:00:00Z",
		};
		const otherTask = makeTask({
			id: "t99",
			seq: 777,
			projectId: "p2",
			title: "Cross-project task",
			description: "Cross-project task",
			groupId: null as unknown as string,
			variantIndex: null,
		});
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
			{ projectId: "p2", tasks: [otherTask] },
		]);

		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask()]}
					allProjects={[project, otherProject]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// Cross-project task is hidden in project scope.
		expect(screen.queryByText("Cross-project task")).not.toBeInTheDocument();

		await user.click(screen.getByTestId("sidebar-scope-global"));

		await waitFor(() => {
			expect(screen.getByText("Cross-project task")).toBeInTheDocument();
		});
		expect(screen.getByTestId("sidebar-project-badge-t99")).toHaveTextContent("Other Project");
		expect(localStorage.getItem("dev3-sidebar-scope")).toBe("global");

		// Clicking cross-project task navigates to its home project.
		await user.click(screen.getByText("Cross-project task"));
		expect(navigate).toHaveBeenCalledWith({
			screen: "project",
			projectId: "p2",
			activeTaskId: "t99",
		});
	});

	it("drops a deleted task from the global list, but keeps one moved to another project", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		const deleted = makeTask({ id: "t-del", seq: 801, title: "Doomed task", description: "Doomed task" });
		const moved = makeTask({ id: "t-mov", seq: 802, title: "Moving task", description: "Moving task" });
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask(), deleted, moved] },
		]);
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask()]}
					allProjects={[project]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		await user.click(screen.getByTestId("sidebar-scope-global"));
		await waitFor(() => expect(screen.getByText("Doomed task")).toBeInTheDocument());

		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:taskRemoved", { detail: { projectId: "p1", taskId: "t-del" } }));
			// A move re-homes the row first, then removes it from the source project.
			window.dispatchEvent(new CustomEvent("rpc:taskUpdated", { detail: { projectId: "p2", task: { ...moved, projectId: "p2" } } }));
			window.dispatchEvent(new CustomEvent("rpc:taskRemoved", { detail: { projectId: "p1", taskId: "t-mov" } }));
		});

		expect(screen.queryByText("Doomed task")).not.toBeInTheDocument();
		expect(screen.getByText("Moving task")).toBeInTheDocument();
	});

	describe("status filter with a custom column (issue #1804)", () => {
		const projectWithCol: Project = {
			...project,
			customColumns: [{ id: "col-wait", name: "Waiting on Others", color: "#abcdef", llmInstruction: "" }],
		};
		const statusTasks = [
			makeTask({ id: "plain", status: "review-by-user", title: "Plain review task", groupId: null as unknown as string, variantIndex: null }),
			makeTask({ id: "working", status: "in-progress", title: "Working task", groupId: null as unknown as string, variantIndex: null }),
			makeTask({ id: "parked", status: "review-by-user", customColumnId: "col-wait", title: "Parked task", groupId: null as unknown as string, variantIndex: null }),
		];

		function renderWithStatusTasks() {
			render(
				<I18nProvider>
					<ActiveTasksSidebar project={projectWithCol} tasks={statusTasks} activeTaskId="none" dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
				</I18nProvider>,
			);
			return screen.getByPlaceholderText("Search tasks...");
		}

		it("shows a custom-column task only when its column is selected", async () => {
			const user = userEvent.setup();
			await user.type(renderWithStatusTasks(), 'status:"Waiting on Others"');

			expect(screen.getByText("Parked task")).toBeInTheDocument();
			expect(screen.queryByText("Plain review task")).not.toBeInTheDocument();
		});
	});

	it("typing a facet token filters the task list", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "a", title: "Alpha task", description: "Alpha", status: "in-progress", agentId: "builtin-claude", configId: "claude-bypass", groupId: null as unknown as string, variantIndex: null }),
						makeTask({ id: "b", title: "Beta task", description: "Beta", status: "in-progress", agentId: "builtin-codex", configId: "codex-default", groupId: null as unknown as string, variantIndex: null }),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent, codexAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		expect(screen.getByText("Alpha task")).toBeInTheDocument();
		expect(screen.getByText("Beta task")).toBeInTheDocument();

		await user.type(screen.getByPlaceholderText("Search tasks..."), "agent:Codex");
		expect(screen.queryByText("Alpha task")).not.toBeInTheDocument();
		expect(screen.getByText("Beta task")).toBeInTheDocument();
	});

	it("brings the filter back after a reload, and opens unfiltered on a corrupted value", async () => {
		const user = userEvent.setup();
		const tasks = [
			makeTask({ id: "a", title: "Alpha task", description: "Alpha", status: "in-progress", groupId: null as unknown as string, variantIndex: null }),
			makeTask({ id: "b", title: "Beta task", description: "Beta", status: "in-progress", agentId: "builtin-codex", configId: "codex-default", groupId: null as unknown as string, variantIndex: null }),
		];
		const props = {
			project,
			tasks,
			activeTaskId: "none",
			dispatch: vi.fn(),
			navigate: vi.fn(),
			agents: [claudeAgent, codexAgent],
			bellCounts: new Map<string, number>(),
			taskPorts: new Map(),
		};
		const sidebar = () => (
			<I18nProvider>
				<ActiveTasksSidebar {...props} />
			</I18nProvider>
		);
		const first = render(sidebar());
		await user.type(screen.getByPlaceholderText("Search tasks..."), "agent:Codex");
		first.unmount();

		forgetRememberedFiltersInMemoryForTests();
		const reloaded = render(sidebar());
		expect(screen.getByPlaceholderText("Search tasks...")).toHaveValue("agent:Codex");
		expect(screen.getByTestId("filter-funnel-badge")).toHaveTextContent("1");
		expect(screen.queryByText("Alpha task")).not.toBeInTheDocument();
		expect(screen.getByText("Beta task")).toBeInTheDocument();
		reloaded.unmount();

		forgetRememberedFiltersInMemoryForTests();
		localStorage.setItem(rememberedFilterStorageKey("active-tasks"), JSON.stringify({ v: 1, q: 42 }));
		render(sidebar());
		expect(screen.getByPlaceholderText("Search tasks...")).toHaveValue("");
		expect(screen.getByText("Alpha task")).toBeInTheDocument();
		expect(screen.getByText("Beta task")).toBeInTheDocument();
	});

	// ============================================================
	// Visible priority + readiness tiers (spec #1032)
	// ============================================================

	it("changing priority from the badge calls setTaskPriority for the task's own project", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		(api.request.setTaskPriority as ReturnType<typeof vi.fn>).mockResolvedValue([]);
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ id: "t1", projectId: "p1", status: "review-by-user", priority: "P2" })]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByText("P2"));
		await user.click(screen.getByText("P0"));
		expect(api.request.setTaskPriority).toHaveBeenCalledWith(
			expect.objectContaining({ taskId: "t1", projectId: "p1", priority: "P0" }),
		);
	});
});

describe("ActiveTasksSidebar — space scope", () => {
	const otherProject: Project = {
		id: "p2",
		name: "Sibling Project",
		path: "/tmp/sibling",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2025-01-01T00:00:00Z",
	};
	const strangerProject: Project = { ...otherProject, id: "p3", name: "Stranger Project", path: "/tmp/stranger" };
	afterEach(async () => {
		const { api } = await import("../../rpc");
		vi.mocked(api.request.getSpaces).mockResolvedValue({ version: 1, spaces: [], order: [] });
	});

	function mockSpaces(projectIds: string[][]) {
		return {
			version: 1 as const,
			spaces: projectIds.map((ids, i) => ({
				id: `sp_${i}`,
				name: `Space ${i}`,
				parentId: null,
				projectIds: ids,
				createdAt: 1,
			})),
			order: projectIds.map((_, i) => `sp_${i}`),
		};
	}

	function renderSidebarWith(allProjects: Project[], spaceId?: string, tasks: Task[] = [makeTask()]) {
		return render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					spaceId={spaceId}
					tasks={tasks}
					allProjects={allProjects}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
	}

	it("shows tasks only from projects sharing a space with the current one", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p1", "p2"]]));
		const siblingTask = makeTask({
			id: "t-sib", seq: 200, projectId: "p2",
			title: "Sibling task", description: "Sibling task",
			groupId: null as unknown as string, variantIndex: null,
		});
		const strangerTask = makeTask({
			id: "t-str", seq: 201, projectId: "p3",
			title: "Stranger task", description: "Stranger task",
			groupId: null as unknown as string, variantIndex: null,
		});
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
			{ projectId: "p2", tasks: [siblingTask] },
			{ projectId: "p3", tasks: [strangerTask] },
		]);

		renderSidebarWith([project, otherProject, strangerProject]);

		const spaceBtn = await screen.findByTestId("sidebar-scope-space");
		await waitFor(() => expect(spaceBtn).not.toHaveAttribute("aria-disabled"));
		await user.click(spaceBtn);

		await waitFor(() => expect(screen.getByText("Sibling task")).toBeInTheDocument());
		expect(screen.queryByText("Stranger task")).not.toBeInTheDocument();
		// Foreign rows carry the project badge.
		expect(screen.getByTestId("sidebar-project-badge-t-sib")).toHaveTextContent("Sibling Project");
		expect(localStorage.getItem("dev3-sidebar-scope")).toBe("space");
	});

	it("project scope lists only the current project's tasks from a mixed space-board store", async () => {
		const { api } = await import("../../rpc");
		localStorage.setItem("dev3-sidebar-scope", "project");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValueOnce(mockSpaces([["p1", "p2"]]));
		// Models the mixed space-board store, including tasks appended by taskUpdated pushes.
		renderSidebarWith([project, otherProject], "sp_0", [
			makeTask(),
			makeTask({ id: "t-sibling", projectId: "p2", title: "Sibling task", groupId: "g2" }),
			makeTask({ id: "t-foreign", projectId: "p3", title: "Foreign task", groupId: "g3" }),
		]);
		await waitFor(() => expect(screen.getByTestId("sidebar-scope-space")).not.toHaveAttribute("aria-disabled"));
		expect(screen.getByText("Привет! как сам?")).toBeInTheDocument();
		expect(screen.queryByText("Sibling task")).not.toBeInTheDocument();
		expect(screen.queryByText("Foreign task")).not.toBeInTheDocument();
	});
});

describe("pull-request badges", () => {
	const prTask = (overrides?: Partial<Task>) => makeTask({
		prNumber: 1591,
		prUrl: "https://github.com/h0x91b/dev-3.0/pull/1591",
		...overrides,
	});

	function renderWith(tasks: Task[]) {
		return render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={tasks}
					activeTaskId={undefined}
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
	}

	it("follows the taskPrStatus push, which carries PR state instead of taskUpdated", async () => {
		renderWith([prTask()]);
		expect(screen.queryByLabelText("PR approved — click to open the PR")).not.toBeInTheDocument();

		window.dispatchEvent(new CustomEvent("rpc:taskPrStatus", {
			detail: {
				projectId: "p1",
				taskId: "t1",
				prNumber: 1591,
				prUrl: "https://github.com/h0x91b/dev-3.0/pull/1591",
				ciStatus: "success",
				reviewState: "approved",
				unresolvedCount: 0,
				mergeState: { mergeable: "MERGEABLE", status: "CLEAN" },
				checks: [],
				prTitle: "Ship the badge",
				isDraft: false,
			},
		}));

		await waitFor(() => expect(screen.getByLabelText("PR approved — click to open the PR")).toBeInTheDocument());
		expect(screen.getByLabelText("PR is mergeable — click to open the PR — Mergeable")).toHaveAttribute("title", "Mergeable");
	});
});

describe("ActiveTasksSidebar — row signals and context menu", () => {
	function renderRow(task: Task = makeTask(), navigate = vi.fn()) {
		return render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[task]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
	}

	it("opens the task menu on right-click and closes the terminal preview", async () => {
		renderRow();
		fireEvent.contextMenu(screen.getByTestId("sidebar-identity-t1"), { clientX: 30, clientY: 40 });

		expect(await screen.findByTestId("sidebar-task-menu-t1")).toBeInTheDocument();
		expect(screen.getByTestId("task-menu-labels")).toBeInTheDocument();
		expect(terminalPreview.close).toHaveBeenCalled();
	});

	it("never opens on a task that is shutting down", () => {
		renderRow(makeTask({ shuttingDown: true }));
		fireEvent.contextMenu(screen.getByTestId("sidebar-identity-t1"), { clientX: 30, clientY: 40 });

		expect(screen.queryByTestId("sidebar-task-menu-t1")).not.toBeInTheDocument();
	});
});

