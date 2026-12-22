import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import ActiveTasksSidebar from "../ActiveTasksSidebar";
import InlineRename from "../InlineRename";
import { _resetCompletionOffersForTests, showCompletionAskOnScreen } from "../../completion-offers";
import { COORDINATOR_TITLE } from "../TaskRoleBand";
import type { CodingAgent, Project, Task } from "../../../shared/types";
import { installTaskMenuBuiltins } from "../../task-menu/__tests__/install-builtins";
import { installTaskMarkerBuiltins } from "../../task-markers/__tests__/install-builtins";
import { getTaskMarkerRegistry } from "../../task-markers/registry";
import { getAppRoot } from "../../plugins/root";
import type { Context } from "cordis";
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

	it("lights up the row whose completion ask is the dialog on screen, and only while it is", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask(), makeTask({ id: "t2", seq: 495 })]} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);
		const lit = () => [...document.querySelectorAll("[data-completion-ask-on-screen]")].map((row) => row.closest("[data-task-id]")?.getAttribute("data-task-id"));
		expect(lit()).toEqual([]);
		let release!: () => void;
		act(() => { release = showCompletionAskOnScreen({ taskId: "t2", projectId: "p1" }); });
		expect(lit()).toEqual(["t2"]);
		act(() => { release(); });
		expect(lit()).toEqual([]);
		// Same task id on another board: not this row.
		act(() => { showCompletionAskOnScreen({ taskId: "t2", projectId: "other" }); });
		expect(lit()).toEqual([]);
	});

	it("a lifted row swallows presses and scrolling, so they answer neither the dialog nor the row", async () => {
		const { api } = await import("../../rpc");
		vi.mocked(api.request.setTaskHidden).mockClear();
		const navigate = vi.fn();
		// The panel is present and the rows have no layout, so the row counts as clear of it: lifted.
		const panel = document.createElement("div");
		panel.setAttribute("data-confirm-panel", "");
		document.body.appendChild(panel);
		try {
			render(
				<I18nProvider>
					<ActiveTasksSidebar project={project} tasks={[makeTask(), makeTask({ id: "t2", seq: 495, hidden: true })]} dispatch={vi.fn()}
						navigate={navigate} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
				</I18nProvider>,
			);
			await userEvent.click(screen.getByTestId("sidebar-show-hidden"));
			act(() => { showCompletionAskOnScreen({ taskId: "t2", projectId: "p1" }); });
			const row = document.querySelector("[data-completion-ask-on-screen]") as HTMLElement;
			expect(row.getAttribute("data-completion-ask-on-screen")).toBe("lifted");
			// The row itself takes the press (its children do not), and a lit hidden row is not dimmed.
			expect(row.className.split(/\s+/)).not.toContain("pointer-events-none");
			expect(row.className).toContain("[&_*]:pointer-events-none");
			expect(row.className.split(/\s+/)).not.toContain("opacity-60");

			const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
			row.dispatchEvent(press);
			expect(press.defaultPrevented).toBe(true);
			const wheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
			row.dispatchEvent(wheel);
			expect(wheel.defaultPrevented).toBe(true);
			fireEvent.click(row);
			fireEvent.contextMenu(row);
			expect(row.tabIndex).toBe(-1);
			fireEvent.keyDown(row, { key: "Enter" });
			fireEvent.click(screen.getByTestId("sidebar-task-hidden-toggle-t2"));
			expect(navigate).not.toHaveBeenCalled();
			expect(api.request.setTaskHidden).not.toHaveBeenCalled();
			expect(screen.queryByRole("menu")).toBeNull();
		} finally {
			panel.remove();
		}
	});

	it("keeps a hibernated row's grayscale on its content while it is lit", async () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask({ hibernated: true })]} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);
		await userEvent.click(screen.getByTestId("sidebar-show-hidden"));
		act(() => { showCompletionAskOnScreen({ taskId: "t1", projectId: "p1" }); });
		const row = document.querySelector("[data-completion-ask-on-screen]") as HTMLElement;
		expect(row.className).toContain("[&>*]:grayscale");
		expect(row.className).toContain("ring-accent-emphasis");
	});

	it("explains how to reveal tasks when every active task is hidden", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask({ hidden: true })]} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		expect(screen.getByText("All active tasks are hidden")).toBeInTheDocument();
		expect(screen.getByText('Use "Show hidden tasks" above to reveal them.')).toBeInTheDocument();
		expect(screen.queryByText("No active tasks")).not.toBeInTheDocument();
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
		await user.click(screen.getByRole("button", { name: "Show hidden tasks" }));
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
		expect(screen.getByRole("button", { name: "Show hidden tasks" })).toHaveAttribute("aria-pressed", "true");
	});

	it("keeps the reveal eye out of the header until something is hidden", async () => {
		const { rerender } = render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask()]} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		// Nothing hidden: the header carries the scope group and nothing else, so
		// the last slot is not spent on a control that would read "0 hidden".
		expect(screen.queryByTestId("sidebar-show-hidden")).not.toBeInTheDocument();

		rerender(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask(), makeTask({ id: "t2", hidden: true })]}
					dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		expect(await screen.findByTestId("sidebar-show-hidden")).toBeInTheDocument();
	});

	it("marks the reveal eye when a hidden task is the one asking for you", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[
					makeTask(),
					makeTask({ id: "t2", title: "Parked question", hidden: true, status: "user-questions" }),
				]} dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		// The row is absent, so the dot on the eye is the only signal left.
		expect(screen.queryByText("Parked question")).not.toBeInTheDocument();
		expect(screen.getByTestId("sidebar-hidden-attention-dot")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "1 hidden task needs you" })).toBeInTheDocument();

		await user.click(screen.getByTestId("sidebar-show-hidden"));
		expect(screen.getByText("Parked question")).toBeInTheDocument();
		expect(screen.queryByTestId("sidebar-hidden-attention-dot")).not.toBeInTheDocument();
	});

	it("reveals hidden tasks from the is:hidden token without touching the eye", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[
					makeTask({ title: "Working task" }),
					makeTask({ id: "t2", title: "Parked task", hidden: true }),
				]} dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		expect(screen.queryByText("Parked task")).not.toBeInTheDocument();
		await user.type(screen.getByPlaceholderText("Search tasks..."), "is:hidden");

		// The token selects hidden tasks, so it must reveal them rather than
		// search the pool they were filtered out of.
		expect(await screen.findByText("Parked task")).toBeInTheDocument();
		expect(screen.queryByText("Working task")).not.toBeInTheDocument();
		expect(screen.getByTestId("sidebar-show-hidden")).toHaveAttribute("aria-pressed", "false");
		expect(localStorage.getItem("dev3-sidebar-show-hidden")).toBeNull();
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

		it("says PAUSED on the rail word of a hibernated in-progress row", async () => {
			vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
			vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
				{ height: 273, width: 20, top: 0, left: 0, right: 20, bottom: 273, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
			);
			try {
				const user = userEvent.setup();
				renderTasks([
					makeTask({ id: "t1", status: "in-progress", groupId: null, variantIndex: null }),
					makeTask({ id: "t2", status: "in-progress", hibernated: true, groupId: null, variantIndex: null }),
				]);
				await user.click(screen.getByTestId("sidebar-show-hidden"));

				expect(within(screen.getByTestId("sidebar-status-rail-t1")).getByTestId("task-card-rail-word")).toHaveTextContent("WORKING");
				expect(within(screen.getByTestId("sidebar-status-rail-t2")).getByTestId("task-card-rail-word")).toHaveTextContent("PAUSED");
			} finally {
				vi.restoreAllMocks();
				vi.unstubAllGlobals();
			}
		});

		it("shows no busy sheen on a hibernated task left in a working column", async () => {
			const user = userEvent.setup();
			renderTasks([
				makeTask({ id: "t1", status: "in-progress", groupId: null, variantIndex: null }),
				makeTask({ id: "t2", status: "in-progress", hibernated: true, groupId: null, variantIndex: null }),
				makeTask({ id: "t3", status: "review-by-ai", hibernated: true, groupId: null, variantIndex: null }),
			]);
			await user.click(screen.getByTestId("sidebar-show-hidden"));

			expect(screen.getByTestId("sidebar-status-rail-t1").querySelector(".animate-rail-flow")).not.toBeNull();
			expect(screen.getByTestId("sidebar-status-rail-t2").querySelector(".animate-rail-flow")).toBeNull();
			expect(screen.getByTestId("sidebar-status-rail-t3").querySelector(".animate-rail-flow")).toBeNull();
		});

		it("leaves hibernated tasks out by default and brings them back with the eye", async () => {
			const { api } = await import("../../rpc");
			vi.mocked(api.request.setTaskHidden).mockClear();
			const user = userEvent.setup();
			renderTasks([
				makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }),
				makeTask({ id: "sleep", title: "Sleeping task", groupId: null, variantIndex: null, hibernated: true }),
			]);

			expect(screen.getByText("Live task")).toBeInTheDocument();
			expect(screen.queryByText("Sleeping task")).not.toBeInTheDocument();
			const eye = screen.getByTestId("sidebar-show-hidden");
			expect(eye).toHaveAttribute("aria-pressed", "false");

			await user.click(eye);
			expect(screen.getByText("Sleeping task")).toBeInTheDocument();
			expect(screen.getByTestId("sidebar-hibernated-badge")).toBeInTheDocument();
			// Visibility only: revealing never writes anything about the task.
			expect(api.request.setTaskHidden).not.toHaveBeenCalled();
		});

		it("shows a woken task again without the eye", () => {
			const sleeping = makeTask({ id: "sleep", title: "Sleeping task", groupId: null, variantIndex: null, hibernated: true });
			const { rerenderTasks } = renderTasks([makeTask({ title: "Live task", groupId: null, variantIndex: null }), sleeping]);
			expect(screen.queryByText("Sleeping task")).not.toBeInTheDocument();

			rerenderTasks([makeTask({ title: "Live task", groupId: null, variantIndex: null }), { ...sleeping, hibernated: false }]);
			expect(screen.getByText("Sleeping task")).toBeInTheDocument();
			expect(screen.queryByTestId("sidebar-show-hidden")).not.toBeInTheDocument();
		});

		it("keeps review-waiting, question and custom-column tasks in the list", () => {
			renderTasks([
				makeTask({ id: "review", title: "Waiting for review", groupId: null, variantIndex: null, status: "review-by-user" }),
				makeTask({ id: "questions", title: "Has questions", groupId: null, variantIndex: null, status: "user-questions" }),
				makeTask({ id: "custom", title: "On hold", groupId: null, variantIndex: null, customColumnId: "col-1" }),
			]);

			expect(screen.getByText("Waiting for review")).toBeInTheDocument();
			expect(screen.getByText("Has questions")).toBeInTheDocument();
			expect(screen.getByText("On hold")).toBeInTheDocument();
			expect(screen.queryByTestId("sidebar-show-hidden")).not.toBeInTheDocument();
		});

		it("treats a disconnected task like a hibernated one: out by default, back with the eye or is:hibernated", async () => {
			const user = userEvent.setup();
			const dead = makeTask({
				id: "dead", title: "Dead session", groupId: null, variantIndex: null,
				runtimeState: { runtime: "idle", updatedAt: 0 },
			});
			const { rerenderTasks } = renderTasks([makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }), dead]);

			expect(screen.queryByText("Dead session")).not.toBeInTheDocument();
			await user.type(screen.getByPlaceholderText("Search tasks..."), "is:hibernated");
			expect(await screen.findByText("Dead session")).toBeInTheDocument();
			expect(screen.queryByText("Live task")).not.toBeInTheDocument();
			await user.clear(screen.getByPlaceholderText("Search tasks..."));

			await user.click(screen.getByTestId("sidebar-show-hidden"));
			expect(screen.getByText("Dead session")).toBeInTheDocument();
			await user.click(screen.getByTestId("sidebar-show-hidden"));

			// Recovered: a running runtime makes it an ordinary row again.
			rerenderTasks([makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }), { ...dead, runtimeState: { runtime: "running", updatedAt: 1 } }]);
			expect(screen.getByText("Dead session")).toBeInTheDocument();
		});

		it("treats a task whose agent exited like a disconnected one: out by default, back with the eye", async () => {
			const user = userEvent.setup();
			renderTasks([
				makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }),
				makeTask({
					id: "exited", title: "Shell only", groupId: null, variantIndex: null,
					runtimeState: { runtime: "running", updatedAt: 1 }, agentExitedAt: "2026-11-13T10:00:00.000Z",
				}),
			]);

			expect(screen.queryByText("Shell only")).not.toBeInTheDocument();
			await user.click(screen.getByTestId("sidebar-show-hidden"));
			expect(screen.getByText("Shell only")).toBeInTheDocument();
			expect(screen.getByTestId("sidebar-no-agent-badge")).toHaveAttribute("title", expect.stringContaining("terminal now runs only a shell"));
		});

		it("counts hidden and hibernated tasks apart on the eye", async () => {
			renderTasks([
				makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }),
				makeTask({ id: "parked", title: "Parked task", groupId: null, variantIndex: null, hidden: true }),
				makeTask({ id: "sleep-1", title: "Sleeping one", groupId: null, variantIndex: null, hibernated: true }),
				makeTask({ id: "sleep-2", title: "Sleeping two", groupId: null, variantIndex: null, hibernated: true }),
				// Both at once counts once, as hidden.
				makeTask({ id: "both", title: "Both", groupId: null, variantIndex: null, hidden: true, hibernated: true }),
			]);

			fireEvent.mouseEnter(screen.getByTestId("sidebar-show-hidden"));
			expect(await screen.findByText("2 hidden tasks · 2 hibernated or no-agent tasks")).toBeInTheDocument();
		});

		it("flags a hibernated task that waits on the user and says when everything is out", () => {
			renderTasks([makeTask({ id: "sleep", title: "Sleeping review", status: "review-by-user", hibernated: true })]);

			expect(screen.getByTestId("sidebar-hidden-attention-dot")).toBeInTheDocument();
			expect(screen.getByText("All active tasks are hidden")).toBeInTheDocument();
		});

		it("reveals only hibernated tasks from the is:hibernated token without touching the eye", async () => {
			const user = userEvent.setup();
			renderTasks([
				makeTask({ id: "live", title: "Live task", groupId: null, variantIndex: null }),
				makeTask({ id: "parked", title: "Parked task", groupId: null, variantIndex: null, hidden: true }),
				makeTask({ id: "sleep", title: "Sleeping task", groupId: null, variantIndex: null, hibernated: true }),
			]);

			await user.type(screen.getByPlaceholderText("Search tasks..."), "is:hibernated");
			expect(await screen.findByText("Sleeping task")).toBeInTheDocument();
			expect(screen.queryByText("Parked task")).not.toBeInTheDocument();
			expect(screen.queryByText("Live task")).not.toBeInTheDocument();
			expect(screen.getByTestId("sidebar-show-hidden")).toHaveAttribute("aria-pressed", "false");
		});

		it("gives a revealed hibernated row ✕ instead of ✓, and a declined ✕ changes nothing", async () => {
			const user = userEvent.setup();
			const { confirmTaskCompletion } = await import("../../utils/confirmTaskCompletion");
			const { api } = await import("../../rpc");
			const view = renderTasks([
				makeTask({ id: "live", title: "Live task", status: "review-by-user", groupId: null, variantIndex: null }),
				makeTask({ id: "sleep", title: "Sleeping task", status: "review-by-user", worktreePath: "/tmp/wt", groupId: null, variantIndex: null, hibernated: true }),
			]);
			await user.click(screen.getByTestId("sidebar-show-hidden"));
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

		it("keeps is:hidden about tasks the user hid, not hibernated ones", async () => {
			const user = userEvent.setup();
			renderTasks([
				makeTask({ id: "parked", title: "Parked task", groupId: null, variantIndex: null, hidden: true }),
				makeTask({ id: "sleep", title: "Sleeping task", groupId: null, variantIndex: null, hibernated: true }),
			]);

			await user.type(screen.getByPlaceholderText("Search tasks..."), "is:hidden");
			expect(await screen.findByText("Parked task")).toBeInTheDocument();
			expect(screen.queryByText("Sleeping task")).not.toBeInTheDocument();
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

	it("marks a task whose session died and sinks it under the live ones once revealed", () => {
		// Disconnected rows are out of the default list; the eye brings them back.
		localStorage.setItem("dev3-sidebar-show-hidden", "true");
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({
							id: "dead",
							title: "Dead session",
							priority: "P0",
							runtimeState: { runtime: "idle", updatedAt: 1 },
						}),
						makeTask({ id: "live", title: "Live session", priority: "P4" }),
					]}
					activeTaskId={undefined}
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		expect(screen.getByTestId("sidebar-no-agent-badge")).toHaveTextContent("No agent");
		expect(screen.getByTestId("sidebar-no-agent-badge")).toHaveAttribute("title", expect.stringContaining("did not survive the last shutdown"));
		const live = screen.getByText("Live session");
		const dead = screen.getByText("Dead session");
		expect(live.compareDocumentPosition(dead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	function renderFocusedTask(returnToBoardOnActiveTaskClick?: boolean) {
		const user = userEvent.setup();
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<InlineRename taskId="t1" projectId={project.id} currentTitle="Editing title" />
				<ActiveTasksSidebar
					project={{ ...project, labels: [{ id: "l1", name: "Bug", color: "#f00" }] }}
					tasks={[makeTask({ labelIds: ["l1"] }), makeTask({ id: "t2", title: "Other task", groupId: null })]}
					activeTaskId="t1"
					returnToBoardOnActiveTaskClick={returnToBoardOnActiveTaskClick}
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		return { user, navigate };
	}

	it("keeps input focus and stays on the task when returning to the board is disabled", async () => {
		const { user, navigate } = renderFocusedTask(false);
		await user.click(screen.getByTitle("Edit title"));
		const editor = screen.getByDisplayValue("Editing title");
		await user.click(screen.getByText("Привет! как сам?"));
		expect(navigate).not.toHaveBeenCalled();
		expect(editor).toHaveFocus();
		expect(terminalPreview.close).toHaveBeenCalledTimes(1);
	});

	it("keeps rename focus on a read-only label click when returning to the board is disabled", async () => {
		const { user, navigate } = renderFocusedTask(false);
		await user.click(screen.getByTitle("Edit title"));
		const editor = screen.getByDisplayValue("Editing title");
		const row = screen.getByRole("group", { name: /Привет! как сам/ });
		await user.click(within(row).getByText("Bug"));
		expect(editor).toHaveFocus();
		expect(navigate).not.toHaveBeenCalled();
	});

	it.each(["{Enter}", "[Space]"])("returns to the board with %s on the enabled current row", async (key) => {
		const { user, navigate } = renderFocusedTask(true);
		const row = screen.getByRole("button", { name: /Привет! как сам/ });
		expect(row.tabIndex).toBe(0);
		row.focus();
		await user.keyboard(key);
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1" });
	});

	it("saves the edited title on an unrelated prevented outside press", async () => {
		const { api } = await import("../../rpc");
		vi.mocked(api.request.renameTask).mockResolvedValueOnce(makeTask({ customTitle: "New title" }));
		const { user } = renderFocusedTask(false);
		render(<button onMouseDown={(e) => e.preventDefault()}>Outside</button>);
		await user.click(screen.getByTitle("Edit title"));
		const editor = screen.getByDisplayValue("Editing title");
		await user.clear(editor);
		await user.type(editor, "New title");
		await user.click(screen.getByRole("button", { name: "Outside" }));
		expect(api.request.renameTask).toHaveBeenCalledWith({ taskId: "t1", projectId: project.id, customTitle: "New title" });
		expect(editor).not.toBeInTheDocument();
	});

	it("returns to the board via Open task even when the current row does not navigate", async () => {
		const { user, navigate } = renderFocusedTask(false);
		const row = screen.getByRole("group", { name: /Привет! как сам/ });
		await user.pointer({ target: row, keys: "[MouseRight]" });
		await user.click(await screen.findByText("Open task"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1" });
	});

	it("closes an open status menu on a non-navigating current row press", async () => {
		const { user } = renderFocusedTask(false);
		const rail = screen.getByTestId("sidebar-status-rail-t1");
		await user.click(within(rail).getByRole("button", { name: /Stage 2 of 7\. Move to/i }));
		expect(screen.getByText("Your Review")).toBeInTheDocument();
		await user.click(screen.getByText("Привет! как сам?"));
		expect(screen.queryByText("Your Review")).not.toBeInTheDocument();
	});

	it("skips the non-navigating current row in tab order but keeps its controls and context menu", async () => {
		const { user } = renderFocusedTask(false);
		const row = screen.getByRole("group", { name: /Привет! как сам/ });
		expect(row.tabIndex).toBe(-1);
		expect(within(row).getByRole("button", { name: /Stage 2 of 7\. Move to/i })).toBeEnabled();
		await user.pointer({ target: row, keys: "[MouseRight]" });
		expect(await screen.findByTestId("sidebar-task-menu-t1")).toBeInTheDocument();
	});

	it.each(["{Shift>}{F10}{/Shift}", "{ContextMenu}"])("opens the non-navigating row menu from a focused button with %s", async (shortcut) => {
		const { user } = renderFocusedTask(false);
		const toggle = screen.getByTestId("sidebar-task-hidden-toggle-t1");
		expect(toggle.tabIndex).toBe(0);
		toggle.focus();
		expect(toggle).toHaveFocus();
		await user.keyboard(shortcut);
		expect(screen.queryByTestId("sidebar-task-menu-t1")).toBeInTheDocument();
	});

	it("ignores Shift+F10 from a focused status menu item in the portal", async () => {
		const { user } = renderFocusedTask(false);
		const rail = screen.getByTestId("sidebar-status-rail-t1");
		await user.click(within(rail).getByRole("button", { name: /Stage 2 of 7\. Move to/i }));
		const item = screen.getByRole("button", { name: /Your Review/ });
		item.focus();
		expect(item).toHaveFocus();
		await user.keyboard("{Shift>}{F10}{/Shift}");
		expect(screen.queryByTestId("sidebar-task-menu-t1")).not.toBeInTheDocument();
		await user.pointer({ target: item, keys: "[MouseRight]" });
		expect(screen.queryByTestId("sidebar-task-menu-t1")).not.toBeInTheDocument();
	});

	it("lets nested buttons take focus even when returning to the board is disabled", async () => {
		const { user } = renderFocusedTask(false);
		const toggle = screen.getByTestId("sidebar-task-hidden-toggle-t1");
		await user.pointer({ target: toggle, keys: "[MouseLeft>]" });
		expect(toggle).toHaveFocus();
	});

	it("opens another task when returning to the board is disabled", async () => {
		const { user, navigate } = renderFocusedTask(false);
		await user.click(screen.getByText("Other task"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", activeTaskId: "t2" });
	});

	it("opens a task with the same id in another project when returning to the board is disabled", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		const { api } = await import("../../rpc");
		const otherProject = { ...project, id: "p2", name: "Other project" };
		const otherTask = makeTask({ projectId: "p2", title: "Other project task" });
		localStorage.setItem("dev3-sidebar-scope", "global");
		vi.mocked(api.request.getAllProjectTasks).mockResolvedValueOnce([{ projectId: "p2", tasks: [otherTask], todoCount: 0 }]);
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} allProjects={[project, otherProject]} tasks={[]}
					activeTaskId="t1" returnToBoardOnActiveTaskClick={false} dispatch={vi.fn()}
					navigate={navigate} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		await user.click(await screen.findByText("Other project task"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p2", activeTaskId: "t1" });
	});

	it.each([undefined, true])("returns to the Kanban board on a repeat click (setting: %s)", async (setting) => {
		const { user, navigate } = renderFocusedTask(setting);

		await user.click(screen.getByText("Привет! как сам?"));
		expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1" });
		expect(terminalPreview.close).toHaveBeenCalledTimes(1);
	});

	it("shows agent-first identity with compact config and variant dots", () => {
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask(),
						makeTask({
							id: "t2",
							variantIndex: 2,
							agentId: "builtin-codex",
							configId: "codex-default",
						}),
					]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent, codexAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		expect(screen.getByRole("img", { name: "Claude" })).toBeInTheDocument();
		expect(screen.getByRole("img", { name: "Codex" })).toBeInTheDocument();
		expect(screen.getByText("Claude · Opus 4.7 · Bypass")).toBeInTheDocument();
		expect(screen.getByText("Codex · GPT-5.5 Heavy Bypass")).toBeInTheDocument();
		expect(screen.getByTestId("variant-indicator-t1")).toBeInTheDocument();
		// The config line is the row's LAST line now — the title leads, and the
		// agent identity is a muted tail below the signals.
		const identity = screen.getByTestId("sidebar-identity-t1");
		expect(identity).toHaveTextContent("Claude · Opus 4.7 · Bypass");
		const title = within(screen.getByTestId("sidebar-status-rail-t1").parentElement!).getByText("Привет! как сам?");
		expect(title.compareDocumentPosition(identity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getAllByText("#494")).toHaveLength(2);
	});

	it("does not activate the task when the dots button receives keyboard input", async () => {
		const navigate = vi.fn();
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask(), makeTask({ id: "t2", variantIndex: 2 })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const dots = screen.getByTestId("variant-indicator-t1");
		dots.focus();
		await user.keyboard(" ");

		expect(navigate).not.toHaveBeenCalled();
		expect(screen.getByRole("dialog", { name: "Siblings" })).toBeInTheDocument();
	});

	it("closes the terminal preview before opening the sibling overview", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask(), makeTask({ id: "t2", variantIndex: 2 })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByTestId("variant-indicator-t1"));

		expect(terminalPreview.close).toHaveBeenCalledTimes(1);
	});

	it("mounts the Kanban lifecycle rail on every row, tinted with the task's status color", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "t1", status: "in-progress" }),
						makeTask({
							id: "t2",
							status: "review-by-user",
							variantIndex: 2,
							agentId: "builtin-codex",
							configId: "codex-default",
						}),
					]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent, codexAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// Same component as the board — one lifecycle vocabulary across surfaces.
		const activeRail = screen.getByTestId("sidebar-status-rail-t1");
		const inactiveRail = screen.getByTestId("sidebar-status-rail-t2");
		expect(within(activeRail).getByTestId("task-card-rail")).toBeInTheDocument();
		expect(within(inactiveRail).getByTestId("task-card-rail")).toBeInTheDocument();

		// Each rail is tinted with its OWN status hue, inline (the documented
		// STATUS_COLORS hex exception), and names the status uprightly.
		expect(within(activeRail).getByTestId("task-card-rail").getAttribute("style") ?? "").toContain("#afbaff");
		expect(within(inactiveRail).getByTestId("task-card-rail").getAttribute("style") ?? "").toContain("#ffe55f");
		// Ring yes, stacked word no — an upright letter would set the row height
		// instead of describing it. The name lives in the tooltip and aria-label.
		expect(within(activeRail).getByRole("img", { name: "Stage 2 of 7" })).toBeInTheDocument();
		expect(within(inactiveRail).getByRole("img", { name: "Stage 5 of 7" })).toBeInTheDocument();
		expect(within(activeRail).queryByTestId("task-card-rail-word")).toBeNull();
		expect(within(inactiveRail).queryByTestId("task-card-rail-word")).toBeNull();

		// The busy sheen rides only the working row, never the review one.
		expect(activeRail.querySelector(".animate-rail-flow")).not.toBeNull();
		expect(inactiveRail.querySelector(".animate-rail-flow")).toBeNull();
	});

	it("opens the same Move-to menu as the board when the rail's ring is clicked", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ id: "t1", status: "in-progress" })]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const rail = screen.getByTestId("sidebar-status-rail-t1");
		await user.click(within(rail).getByRole("button", { name: /Stage 2 of 7\. Move to/i }));

		expect(screen.getByText("Your Review")).toBeInTheDocument();
	});

	it("does not navigate to the task when the rail is clicked", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ id: "t1", status: "in-progress" })]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const rail = screen.getByTestId("sidebar-status-rail-t1");
		await user.click(within(rail).getByRole("button", { name: /Stage 2 of 7\. Move to/i }));

		expect(navigate).not.toHaveBeenCalled();
	});

	it("carries the attention bell inside the rail instead of over the row's text", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ id: "t1", status: "user-questions" })]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map([["t1", 3]])}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const rail = screen.getByTestId("sidebar-status-rail-t1");
		const bell = within(rail).getByTestId("task-card-rail-bell");
		expect(bell).toHaveTextContent("3");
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

	it("keeps a task removed while the global list was loading out of that list", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		const deleted = makeTask({ id: "t-race", seq: 803, title: "Racing task", description: "Racing task" });
		let resolve!: (value: { projectId: string; tasks: Task[] }[]) => void;
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockImplementation(
			() => new Promise((r) => { resolve = r; }),
		);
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

		act(() => {
			window.dispatchEvent(new CustomEvent("rpc:taskRemoved", { detail: { projectId: "p1", taskId: "t-race" } }));
		});
		await act(async () => resolve([{ projectId: "p1", tasks: [makeTask(), deleted] }]));

		await waitFor(() => expect(screen.getByText("Привет! как сам?")).toBeInTheDocument());
		expect(screen.queryByText("Racing task")).not.toBeInTheDocument();
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.resolve([]));
	});

	it("falls back to the project scope when localStorage holds the removed attention value", () => {
		localStorage.setItem("dev3-sidebar-scope", "attention");
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask()]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		expect(screen.getByTestId("sidebar-scope-project")).toHaveAttribute("aria-pressed", "true");
		expect(screen.queryByTestId("sidebar-scope-attention")).not.toBeInTheDocument();
	});

	it("shows overview inline only for the active task when overview is set", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "t1", overview: "Fixing fork-branch fetch bug." }),
						makeTask({
							id: "t2",
							variantIndex: 2,
							agentId: "builtin-codex",
							configId: "codex-default",
							overview: "Other variant overview.",
						}),
					]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent, codexAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// Active task (t1) shows its overview inline
		expect(screen.getByTestId("active-task-overview-t1")).toHaveTextContent(
			"Fixing fork-branch fetch bug.",
		);
		// Inactive task (t2) does NOT render overview inline (even though it has one)
		expect(screen.queryByTestId("active-task-overview-t2")).toBeNull();
	});

	it("does not render overview block when overview is empty or whitespace", () => {
		const { rerender } = render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ overview: null })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("active-task-overview-t1")).toBeNull();

		rerender(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ overview: "   \n  " })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		expect(screen.queryByTestId("active-task-overview-t1")).toBeNull();
	});

	it("shows user-edited overview instead of AI overview when both are set", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({
							id: "t1",
							overview: "AI-written summary the user doesn't want.",
							userOverview: "My hand-written version.",
						}),
					]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		expect(screen.getByTestId("active-task-overview-t1")).toHaveTextContent(
			"My hand-written version.",
		);
		expect(
			screen.queryByText("AI-written summary the user doesn't want."),
		).toBeNull();
	});

	it("falls back to AI overview when userOverview is null/empty", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({
							id: "t1",
							overview: "AI summary.",
							userOverview: null,
						}),
					]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		expect(screen.getByTestId("active-task-overview-t1")).toHaveTextContent(
			"AI summary.",
		);
	});

	it("does not hijack Cmd+F when disabled", async () => {
		const user = userEvent.setup();

		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask()]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
					disableGlobalFindShortcut
				/>
			</I18nProvider>,
		);

		const input = screen.getByPlaceholderText("Search tasks...");
		expect(input).not.toHaveFocus();
		await user.keyboard("{Meta>}f{/Meta}");
		expect(input).not.toHaveFocus();
	});

	it("hides the sidebar by navigating to the full-page task view", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();

		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask()]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByTestId("sidebar-hide"));
		expect(navigate).toHaveBeenCalledWith({ screen: "task", projectId: "p1", taskId: "t1" });
	});

	it("omits the hide button when no active task is set", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask()]}
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		expect(screen.queryByTestId("sidebar-hide")).not.toBeInTheDocument();
	});

	it("shows the creation and last-status-change stamps with descriptive tooltips", async () => {
		const user = userEvent.setup();
		const createdAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
		const movedAt = new Date(Date.now() - 5 * 60_000).toISOString();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ createdAt, movedAt })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		expect(screen.getByTestId("sidebar-age-t1-created")).toHaveTextContent("3d");
		const activity = screen.getByTestId("sidebar-age-t1-activity");
		expect(activity).toHaveTextContent("5m");
		expect(activity).toHaveAttribute("data-freshness", "live");
		await user.hover(activity);
		const tooltip = await screen.findByRole("tooltip");
		expect(tooltip).toHaveTextContent("Status changed");
		expect(tooltip).toHaveTextContent("5m ago");
	});

	it("ticks the seconds stamp every second without re-rendering any row", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: false, toFake: ["setInterval", "clearInterval", "Date"] });
		try {
			const day = 86_400_000;
			const tasks = Array.from({ length: 10 }, (_, i) => makeTask({
				id: `t${i + 1}`, seq: i + 1, groupId: null, variantIndex: null,
				createdAt: new Date(Date.now() - 3 * day).toISOString(),
				movedAt: new Date(Date.now() - (i === 0 ? 5_000 : 2 * day)).toISOString(),
			}));
			render(
				<I18nProvider>
					<ActiveTasksSidebar project={project} tasks={tasks} dispatch={vi.fn()}
						navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
				</I18nProvider>,
			);
			await act(async () => {});
			expect(screen.getByTestId("sidebar-age-t1-activity")).toHaveTextContent("5s");

			priorityBadgeRenders.count = 0;
			await act(async () => { vi.advanceTimersByTime(3_000); });

			expect(screen.getByTestId("sidebar-age-t1-activity")).toHaveTextContent("8s");
			// A row-level clock re-renders all 10 rows on each of the 3 ticks.
			expect(priorityBadgeRenders.count).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("re-renders only the renamed row, including next to labelled rows and variants", async () => {
		const labelled = { ...project, labels: [{ id: "l1", name: "Bug", color: "#f00" }] };
		const tasks = Array.from({ length: 10 }, (_, i) => makeTask({ id: `t${i + 1}`, seq: i + 1, title: `task ${i + 1}`, groupId: null, variantIndex: null, labelIds: i < 3 ? ["l1"] : [] }));
		Object.assign(tasks[4], { seq: 5, groupId: "g5", variantIndex: 1 });
		Object.assign(tasks[5], { seq: 5, groupId: "g5", variantIndex: 2 });
		const props = { project: labelled, dispatch: vi.fn(), navigate: vi.fn(), agents: [claudeAgent], bellCounts: new Map<string, number>(), taskPorts: new Map() };
		const { rerender } = render(<I18nProvider><ActiveTasksSidebar {...props} tasks={tasks} /></I18nProvider>);
		await act(async () => {});
		expect(screen.getAllByText("Bug")).toHaveLength(3);
		expect(screen.getByTestId("variant-indicator-t5")).toBeInTheDocument();

		priorityBadgeRenders.count = 0;
		rerender(<I18nProvider><ActiveTasksSidebar {...props} tasks={tasks.map((task) => (task.id === "t8" ? { ...task, title: "renamed" } : task))} /></I18nProvider>);
		await act(async () => {});

		expect(screen.getByText("renamed")).toBeInTheDocument();
		// Inline per-row handlers, a fresh labels array or a rebuilt variant group re-render every row.
		expect(priorityBadgeRenders.count).toBe(1);
	});

	it("re-renders a variant's sibling row when it changes, so its dot follows", async () => {
		const tasks = Array.from({ length: 6 }, (_, i) => makeTask({ id: `t${i + 1}`, seq: i + 1, title: `task ${i + 1}`, groupId: null, variantIndex: null }));
		Object.assign(tasks[4], { seq: 5, groupId: "g5", variantIndex: 1 });
		Object.assign(tasks[5], { seq: 5, groupId: "g5", variantIndex: 2 });
		const props = { project, dispatch: vi.fn(), navigate: vi.fn(), agents: [claudeAgent], bellCounts: new Map<string, number>(), taskPorts: new Map() };
		const { rerender } = render(<I18nProvider><ActiveTasksSidebar {...props} tasks={tasks} /></I18nProvider>);
		await act(async () => {});
		const siblingDot = () => screen.getByTestId("variant-indicator-t5-dot-t6").style.background;
		const before = siblingDot();

		rerender(<I18nProvider><ActiveTasksSidebar {...props} tasks={tasks.map((task) => (task.id === "t6" ? { ...task, status: "user-questions" } : task))} /></I18nProvider>);
		await act(async () => {});

		expect(siblingDot()).not.toBe(before);
	});

	it("falls back to the creation time when the task never changed status", () => {
		const createdAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ createdAt, movedAt: undefined })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const activity = screen.getByTestId("sidebar-age-t1-activity");
		expect(activity).toHaveTextContent("3d");
		expect(activity).toHaveAttribute("data-freshness", "stale");
		expect(activity).toHaveTextContent("In this column since it was created");
	});

	it("groups custom-column tasks under their own column, not their underlying status", () => {
		const projectWithCol: Project = {
			...project,
			customColumns: [
				{ id: "col-hold", name: "On hold", color: "#abcdef", llmInstruction: "" },
			],
		};
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={projectWithCol}
					tasks={[
						// Active task in a built-in status column.
						makeTask({
							id: "plain", status: "review-by-user",
							title: "Plain review task", description: "Plain review task",
							groupId: null as unknown as string, variantIndex: null,
						}),
						// Task parked in the custom "On hold" column. Its underlying
						// status is still review-by-user, but it must NOT show under
						// "Your Review" — it belongs to the custom column group.
						makeTask({
							id: "parked", status: "review-by-user", customColumnId: "col-hold",
							title: "Parked task", description: "Parked task",
							groupId: null as unknown as string, variantIndex: null,
						}),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// Both tasks are visible.
		expect(screen.getByText("Plain review task")).toBeInTheDocument();
		expect(screen.getByText("Parked task")).toBeInTheDocument();

		// A custom-column group header with the column name is rendered.
		const holdHeader = screen.getByText("On hold");
		expect(holdHeader).toBeInTheDocument();

		// The custom-column tier sits AFTER the built-in "Needs you" tier, and the
		// parked task lives below the "On hold" header — not in the NEEDS YOU tier
		// with the plain task. (Its actionable status does NOT override its column.)
		const needsYou = screen.getByText("Needs you");
		const plain = screen.getByText("Plain review task");
		const parked = screen.getByText("Parked task");
		// Order in the DOM: Needs you → Plain task → On hold → Parked task.
		expect(needsYou.compareDocumentPosition(holdHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(plain.compareDocumentPosition(holdHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(holdHeader.compareDocumentPosition(parked) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

		// The parked card's rail carries the custom column color, not the
		// review-by-user status hue.
		const parkedRail = within(screen.getByTestId("sidebar-status-rail-parked")).getByTestId("task-card-rail");
		expect((parkedRail.getAttribute("style") ?? "").toLowerCase()).toContain("#abcdef");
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

		it("hides a custom-column task when only built-in statuses are selected", async () => {
			const user = userEvent.setup();
			await user.type(renderWithStatusTasks(), "status:review-by-user status:in-progress");

			expect(screen.queryByText("Parked task")).not.toBeInTheDocument();
			expect(screen.getByText("Plain review task")).toBeInTheDocument();
			expect(screen.getByText("Working task")).toBeInTheDocument();
		});

		it("shows a custom-column task only when its column is selected", async () => {
			const user = userEvent.setup();
			await user.type(renderWithStatusTasks(), 'status:"Waiting on Others"');

			expect(screen.getByText("Parked task")).toBeInTheDocument();
			expect(screen.queryByText("Plain review task")).not.toBeInTheDocument();
		});

		it("restores every task once the status filter is cleared", async () => {
			const user = userEvent.setup();
			const input = renderWithStatusTasks();
			await user.type(input, "status:in-progress");
			expect(screen.queryByText("Parked task")).not.toBeInTheDocument();

			await user.clear(input);
			for (const title of ["Plain review task", "Working task", "Parked task"]) {
				expect(screen.getByText(title)).toBeInTheDocument();
			}
		});
	});

	it("orders tasks within a group oldest-first by movedAt (longest-waiting on top)", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						// Intentionally provided newest-first to prove the sidebar sorts,
						// not just preserves array order.
						makeTask({
							id: "fresh", status: "review-by-user",
							title: "Fresh task", description: "Fresh task",
							groupId: null as unknown as string, variantIndex: null,
							movedAt: "2026-06-22T14:00:00Z",
						}),
						makeTask({
							id: "stale", status: "review-by-user",
							title: "Stale task", description: "Stale task",
							groupId: null as unknown as string, variantIndex: null,
							movedAt: "2026-06-22T13:13:00Z",
						}),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		const stale = screen.getByText("Stale task");
		const fresh = screen.getByText("Fresh task");
		// Oldest (stale, 13:13) sits ABOVE the newer (fresh, 14:00).
		expect(stale.compareDocumentPosition(fresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("renders the token-DSL filter funnel and its operators HelpSpot", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ id: "t1", status: "in-progress" })]}
					activeTaskId="t1"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		expect(screen.getByTestId("filter-funnel-button")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "About this section" })).toBeInTheDocument();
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

	it("checking a funnel value reflects in the string and filters the list", async () => {
		const user = userEvent.setup();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "a", title: "Alpha task", description: "Alpha", status: "in-progress", agentId: "builtin-claude", configId: "claude-bypass", groupId: null as unknown as string, variantIndex: null }),
						makeTask({ id: "b", title: "Beta task", description: "Beta", status: "review-by-user", agentId: "builtin-claude", configId: "claude-bypass", groupId: null as unknown as string, variantIndex: null }),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByTestId("filter-funnel-button"));
		// STATUS group only offers active statuses the sidebar shows — "To Do"
		// (an inactive status) is never a candidate.
		expect(screen.queryByRole("checkbox", { name: "To Do" })).not.toBeInTheDocument();
		await user.click(screen.getByRole("checkbox", { name: "Your Review" }));

		// The Your Review token now filters the list to the review task only.
		expect(screen.getByText("Beta task")).toBeInTheDocument();
		expect(screen.queryByText("Alpha task")).not.toBeInTheDocument();
	});

	it("offers statuses with no tasks, and only the custom columns of projects in scope", async () => {
		const user = userEvent.setup();
		const other: Project = {
			...project,
			id: "other-project",
			name: "Other",
			customColumns: [{ id: "col-else", name: "Elsewhere", color: "#abcdef", llmInstruction: "" }],
		};
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					allProjects={[project, other]}
					tasks={[makeTask({ id: "a", title: "Alpha task", description: "Alpha", status: "in-progress", groupId: null as unknown as string, variantIndex: null })]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByTestId("filter-funnel-button"));
		expect(screen.getByRole("checkbox", { name: "Has Questions" })).toBeInTheDocument();
		expect(screen.queryByRole("checkbox", { name: "Elsewhere" })).not.toBeInTheDocument();
	});

	it("keeps an unchecked custom column's tasks out of a built-in status selection (#1804)", async () => {
		const user = userEvent.setup();
		const projectWithCol: Project = {
			...project,
			customColumns: [{ id: "col-wait", name: "Waiting on Others", color: "#abcdef", llmInstruction: "" }],
		};
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={projectWithCol}
					tasks={[
						makeTask({ id: "a", title: "Alpha task", description: "Alpha", status: "in-progress", groupId: null as unknown as string, variantIndex: null }),
						makeTask({ id: "b", title: "Beta task", description: "Beta", status: "review-by-user", groupId: null as unknown as string, variantIndex: null }),
						makeTask({ id: "w", title: "Waiting task", description: "Waiting", status: "review-by-user", customColumnId: "col-wait", groupId: null as unknown as string, variantIndex: null }),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByTestId("filter-funnel-button"));
		await user.click(screen.getByRole("checkbox", { name: "Your Review" }));
		await user.click(screen.getByRole("checkbox", { name: "Agent is Working" }));
		expect(screen.getByText("Alpha task")).toBeInTheDocument();
		expect(screen.getByText("Beta task")).toBeInTheDocument();
		expect(screen.queryByText("Waiting task")).not.toBeInTheDocument();

		await user.click(screen.getByRole("checkbox", { name: "Waiting on Others" }));
		expect(screen.getByText("Waiting task")).toBeInTheDocument();
	});

	it("keeps the filter across a remount (navigating away and back)", async () => {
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
		const { unmount } = render(
			<I18nProvider>
				<ActiveTasksSidebar {...props} />
			</I18nProvider>,
		);
		await user.type(screen.getByPlaceholderText("Search tasks..."), "agent:Codex");
		expect(screen.queryByText("Alpha task")).not.toBeInTheDocument();

		unmount();
		const { unmount: unmount2 } = render(
			<I18nProvider>
				<ActiveTasksSidebar {...props} />
			</I18nProvider>,
		);
		// Coming back restores the filter; the clear control still resets it for good.
		expect(screen.getByPlaceholderText("Search tasks...")).toHaveValue("agent:Codex");
		expect(screen.queryByText("Alpha task")).not.toBeInTheDocument();
		expect(screen.getByText("Beta task")).toBeInTheDocument();

		await user.click(screen.getByRole("button", { name: "×" }));
		unmount2();
		render(
			<I18nProvider>
				<ActiveTasksSidebar {...props} />
			</I18nProvider>,
		);
		expect(screen.getByPlaceholderText("Search tasks...")).toHaveValue("");
		expect(screen.getByText("Alpha task")).toBeInTheDocument();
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

	// A task that predates status-time tracking has no statusEnteredAt and no
	// movedAt; it falls back to createdAt rather than collapsing into one
	// indistinguishable "forever ago" block at either end of the tier.
	it("falls back to createdAt for a task with no status or move stamp", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({
							id: "no-moved", status: "review-by-user",
							title: "No timestamp", description: "No timestamp",
							groupId: null as unknown as string, variantIndex: null,
							movedAt: undefined,
							createdAt: "2024-01-01T00:00:00Z",
						}),
						makeTask({
							id: "has-moved", status: "review-by-user",
							title: "Has timestamp", description: "Has timestamp",
							groupId: null as unknown as string, variantIndex: null,
							movedAt: "2026-06-22T13:00:00Z",
						}),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// Its 2024 createdAt is older than the other card's 2026 movedAt, so
		// oldest-first puts it on top.
		const hasMoved = screen.getByText("Has timestamp");
		const noMoved = screen.getByText("No timestamp");
		expect(noMoved.compareDocumentPosition(hasMoved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	// ============================================================
	// Visible priority + readiness tiers (spec #1032)
	// ============================================================

	it("renders a priority badge on every card, including the default P3, with the heat-ramp color", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "hi", status: "review-by-user", priority: "P0" }),
						makeTask({ id: "default", status: "review-by-user", priority: undefined }),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// A P0 badge (danger heat-ramp token) and a P3 badge (default, always shown).
		const p0 = screen.getByText("P0");
		expect(p0.className).toContain("text-danger");
		const p3 = screen.getByText("P3");
		expect(p3.className).toContain("text-success");
	});

	it("names each row's status in the rail's accessible name, not as visible text", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "q", status: "user-questions" }),
						makeTask({ id: "w", status: "in-progress" }),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// On a short row the status reaches the user through the rail's
		// accessible name and tooltip, not as a stacked word.
		expect(within(screen.getByTestId("sidebar-status-rail-q")).getByRole("button", { name: /Has Questions/ })).toBeInTheDocument();
		expect(within(screen.getByTestId("sidebar-status-rail-w")).getByRole("button", { name: /Agent is Working/ })).toBeInTheDocument();
	});

	it("groups into readiness tiers with counted sticky headers", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[
						makeTask({ id: "r1", status: "review-by-user" }),
						makeTask({ id: "q1", status: "user-questions" }),
						makeTask({ id: "w1", status: "in-progress" }),
					]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		// Two built-in tiers, ordered NEEDS YOU → WAITING with correct counts.
		expect(screen.getByText("Needs you")).toBeInTheDocument();
		expect(screen.getByText("Waiting")).toBeInTheDocument();
		expect(screen.getByTestId("sidebar-tier-count-needs-you")).toHaveTextContent("2");
		expect(screen.getByTestId("sidebar-tier-count-waiting")).toHaveTextContent("1");
		const needsYou = screen.getByText("Needs you");
		const waiting = screen.getByText("Waiting");
		expect(needsYou.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("clicking the priority badge opens the picker without navigating to the task", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[makeTask({ id: "t1", status: "review-by-user", priority: "P2" })]}
					activeTaskId="none"
					dispatch={vi.fn()}
					navigate={navigate}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);

		await user.click(screen.getByText("P2"));
		// The picker (portal) lists the other levels, e.g. P0 — proving it opened.
		expect(screen.getByText("P0")).toBeInTheDocument();
		// Navigation must NOT have fired from the badge click.
		expect(navigate).not.toHaveBeenCalled();
	});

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

describe("ActiveTasksSidebar — native terminal backend mark", () => {
	function renderSidebar(task: Task) {
		return render(
			<I18nProvider>
				<ActiveTasksSidebar
					project={project}
					tasks={[task]}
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

	it("leads the identity line, before everything the agent owns", () => {
		renderSidebar(makeTask({ terminalBackend: "native", priority: "P2" }));

		const mark = screen.getByTestId("sidebar-native-backend-t1");
		const identity = screen.getByTestId("sidebar-identity-t1");
		// Position, not mere presence: the marker qualifies the task, so it opens
		// the identity line and precedes the agent badge.
		expect(identity.contains(mark)).toBe(true);
		expect(Array.from(identity.children).indexOf(mark)).toBe(0);
		const agentBadge = within(identity).getByRole("img", { name: "Claude" });
		expect(mark.compareDocumentPosition(agentBadge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	// The row is a role=button with its own aria-label, which overrides every
	// descendant — so the marker only reaches assistive tech through that name.
	it("announces the backend in the row's accessible name", () => {
		renderSidebar(makeTask({ terminalBackend: "native" }));

		expect(
			screen.getByRole("button", { name: "Привет! как сам? — Native terminal backend" }),
		).toBeInTheDocument();
	});

	it("keeps the row and its other markers when one marker's label throws", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		getAppRoot().plugin({
			name: "bad-label-marker",
			inject: ["taskMarkers"],
			apply(ctx: Context) {
				ctx.taskMarkers.register({
					id: "builtin:bad-label",
					when: () => true,
					label: () => { throw new Error("boom"); },
					component: () => <span data-testid="bad-label-glyph" />,
				});
			},
		});
		await waitFor(() => expect(getTaskMarkerRegistry().get("builtin:bad-label")).toBeTruthy());
		renderSidebar(makeTask({ terminalBackend: "native" }));
		expect(screen.getByRole("button", { name: "Привет! как сам? — Native terminal backend" })).toBeInTheDocument();
		expect(screen.getByTestId("sidebar-native-backend-t1")).toBeInTheDocument();
		expect(screen.queryByTestId("bad-label-glyph")).toBeNull();
		errors.mockRestore();
	});

	it("stays quiet for an explicit tmux task and for a legacy unmarked one", () => {
		const { unmount } = renderSidebar(makeTask({ terminalBackend: "tmux" }));
		expect(screen.queryByTestId("sidebar-native-backend-t1")).toBeNull();
		expect(screen.getByRole("button", { name: "Привет! как сам?" })).toBeInTheDocument();
		unmount();

		renderSidebar(makeTask());
		expect(screen.queryByTestId("sidebar-native-backend-t1")).toBeNull();
		expect(screen.getByRole("button", { name: "Привет! как сам?" })).toBeInTheDocument();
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

	it.each(["global", "space"])("filters and reveals hidden cross-project tasks in %s scope", async (scope) => {
		const { api } = await import("../../rpc");
		localStorage.setItem("dev3-sidebar-scope", scope);
		vi.mocked(api.request.getSpaces).mockResolvedValue(mockSpaces([["p1", "p2"]]));
		vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([
			{ projectId: "p1", todoCount: 0, tasks: [makeTask()] },
			{ projectId: "p2", todoCount: 0, tasks: [
				makeTask({ id: "hidden-sibling", projectId: "p2", title: "Hidden sibling", hidden: true }),
				makeTask({ id: "visible-sibling", projectId: "p2", title: "Visible sibling" }),
			] },
		]);
		renderSidebarWith([project, otherProject]);

		expect(await screen.findByText("Visible sibling")).toBeInTheDocument();
		expect(screen.queryByText("Hidden sibling")).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Show hidden tasks" }));
		expect(screen.getByText("Hidden sibling")).toBeInTheDocument();
	});

	it.each(["global", "space"])("leaves hibernated cross-project tasks out until revealed in %s scope", async (scope) => {
		const { api } = await import("../../rpc");
		localStorage.setItem("dev3-sidebar-scope", scope);
		vi.mocked(api.request.getSpaces).mockResolvedValue(mockSpaces([["p1", "p2"]]));
		vi.mocked(api.request.getAllProjectTasks).mockResolvedValue([
			{ projectId: "p1", todoCount: 0, tasks: [makeTask()] },
			{ projectId: "p2", todoCount: 0, tasks: [
				makeTask({ id: "sleeping-sibling", projectId: "p2", title: "Sleeping sibling", hibernated: true }),
				makeTask({ id: "awake-sibling", projectId: "p2", title: "Awake sibling" }),
			] },
		]);
		renderSidebarWith([project, otherProject]);

		expect(await screen.findByText("Awake sibling")).toBeInTheDocument();
		expect(screen.queryByText("Sleeping sibling")).not.toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Show hidden tasks" }));
		expect(screen.getByText("Sleeping sibling")).toBeInTheDocument();
	});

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

	it("does not render the space button at all when no space exists", async () => {
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue({ version: 1, spaces: [], order: [] });
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
		]);
		renderSidebarWith([project]);
		// The switcher a user who never opted in sees: exactly yesterday's two.
		await waitFor(() => expect(screen.getByTestId("sidebar-scope-project")).toBeInTheDocument());
		expect(screen.getByTestId("sidebar-scope-global")).toBeInTheDocument();
		expect(screen.queryByTestId("sidebar-scope-space")).not.toBeInTheDocument();
	});

	it("tints only the selected scope with the accent pill", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		// Explicit stored choice, so this asserts tinting and not the derived default.
		localStorage.setItem("dev3-sidebar-scope", "project");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p1", "p2"]]));
		renderSidebarWith([project, otherProject]);

		const projectBtn = await screen.findByTestId("sidebar-scope-project");
		expect(projectBtn.className).toContain("bg-accent/20");
		expect(screen.getByTestId("sidebar-scope-global").className).not.toContain("bg-accent/20");

		await user.click(screen.getByTestId("sidebar-scope-global"));
		await waitFor(() => expect(screen.getByTestId("sidebar-scope-global").className).toContain("bg-accent/20"));
		expect(screen.getByTestId("sidebar-scope-project").className).not.toContain("bg-accent/20");
	});

	// A project in two spaces: without the route's space the pool is the union of
	// both, which is never the board the user is actually looking at.
	it("scopes to the space on the route, not the union of the project's spaces", async () => {
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p1", "p2"], ["p1", "p3"]]));
		const siblingTask = makeTask({
			id: "t-sib", seq: 200, projectId: "p2",
			title: "Sibling task", description: "Sibling task",
			groupId: null as unknown as string, variantIndex: null,
		});
		const otherSpaceTask = makeTask({
			id: "t-oth", seq: 201, projectId: "p3",
			title: "Other space task", description: "Other space task",
			groupId: null as unknown as string, variantIndex: null,
		});
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
			{ projectId: "p2", tasks: [siblingTask] },
			{ projectId: "p3", tasks: [otherSpaceTask] },
		]);

		renderSidebarWith([project, otherProject, strangerProject], "sp_0");

		await waitFor(() => expect(screen.getByText("Sibling task")).toBeInTheDocument());
		expect(screen.queryByText("Other space task")).not.toBeInTheDocument();
	});

	it("opens on the space scope by default when the project is in a space", async () => {
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p1", "p2"]]));
		const siblingTask = makeTask({
			id: "t-sib", seq: 200, projectId: "p2",
			title: "Sibling task", description: "Sibling task",
			groupId: null as unknown as string, variantIndex: null,
		});
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
			{ projectId: "p2", tasks: [siblingTask] },
		]);
		renderSidebarWith([project, otherProject]);

		// Nothing was clicked, so nothing is stored — the default is derived.
		await waitFor(() => expect(screen.getByTestId("sidebar-scope-space")).toHaveAttribute("aria-pressed", "true"));
		expect(screen.getByTestId("sidebar-scope-project")).toHaveAttribute("aria-pressed", "false");
		expect(localStorage.getItem("dev3-sidebar-scope")).toBeNull();
		await waitFor(() => expect(screen.getByText("Sibling task")).toBeInTheDocument());
	});

	it("opens on the project scope by default when the project is in no space", async () => {
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p2"]]));
		renderSidebarWith([project, otherProject]);
		await waitFor(() => expect(screen.getByTestId("sidebar-scope-project")).toHaveAttribute("aria-pressed", "true"));
		expect(screen.getByTestId("sidebar-scope-space")).toHaveAttribute("aria-pressed", "false");
	});

	it("keeps an explicit project choice even when the project is in a space", async () => {
		const { api } = await import("../../rpc");
		localStorage.setItem("dev3-sidebar-scope", "project");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p1", "p2"]]));
		renderSidebarWith([project, otherProject]);
		await waitFor(() => expect(screen.getByTestId("sidebar-scope-space")).not.toHaveAttribute("aria-disabled"));
		expect(screen.getByTestId("sidebar-scope-project")).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByTestId("sidebar-scope-space")).toHaveAttribute("aria-pressed", "false");
	});

	it("disables the space button and strikes its glyph when the project is in no space", async () => {
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p2"]]));
		renderSidebarWith([project, otherProject]);
		const spaceBtn = await screen.findByTestId("sidebar-scope-space");
		await waitFor(() => expect(spaceBtn).toHaveAttribute("aria-disabled", "true"));
		expect(spaceBtn.className).toContain("cursor-not-allowed");
		// The glyph is an SVG, so the strike is a drawn rule: `line-through` has
		// nothing to decorate on an <svg>.
		expect(spaceBtn.querySelector('[data-testid="sidebar-scope-space-struck"]')).not.toBeNull();
	});

	it("falls back to the project scope when the stored scope is space but the project has no memberships", async () => {
		const { api } = await import("../../rpc");
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockSpaces([["p2"]]));
		localStorage.setItem("dev3-sidebar-scope", "space");
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
		]);
		renderSidebarWith([project, otherProject]);
		// The project's own task list (the props-driven project scope) renders.
		await waitFor(() => expect(screen.getByText("Привет! как сам?")).toBeInTheDocument());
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

	it("space scope shows no tasks while the spaces are still loading", async () => {
		const { api } = await import("../../rpc");
		localStorage.setItem("dev3-sidebar-scope", "space");
		let resolveSpaces: (value: ReturnType<typeof mockSpaces>) => void = () => {};
		(api.request.getSpaces as ReturnType<typeof vi.fn>).mockReturnValueOnce(
			new Promise((resolve) => { resolveSpaces = resolve; }),
		);
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", todoCount: 0, tasks: [makeTask({ id: "t-in-space", projectId: "p1", title: "In-space task" })] },
			{ projectId: "p3", todoCount: 0, tasks: [makeTask({ id: "t-foreign", projectId: "p3", title: "Foreign task" })] },
		]);
		renderSidebarWith([project, strangerProject], "sp_0");
		await waitFor(() => expect(api.request.getAllProjectTasks).toHaveBeenCalled());
		await act(async () => { await Promise.resolve(); });
		expect(screen.getByText("Loading tasks from all projects…")).toBeInTheDocument();
		expect(screen.queryByText("In-space task")).not.toBeInTheDocument();
		expect(screen.queryByText("Foreign task")).not.toBeInTheDocument();
		await act(async () => { resolveSpaces(mockSpaces([["p1"]])); });
		await waitFor(() => expect(screen.getByText("In-space task")).toBeInTheDocument());
		expect(screen.queryByText("Foreign task")).not.toBeInTheDocument();
	});
});

describe("ActiveTasksSidebar — dashboard mount (no current project)", () => {
	function renderDashboardMount() {
		return render(
			<I18nProvider>
				<ActiveTasksSidebar
					allProjects={[project]}
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
	}

	it("hides the scope switcher and shows the across-all-spaces subtitle", async () => {
		const { api } = await import("../../rpc");
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
		]);
		renderDashboardMount();
		await waitFor(() => expect(screen.getByText("Привет! как сам?")).toBeInTheDocument());
		expect(screen.queryByTestId("sidebar-scope-project")).not.toBeInTheDocument();
		expect(screen.queryByTestId("sidebar-scope-space")).not.toBeInTheDocument();
		expect(screen.queryByTestId("sidebar-scope-global")).not.toBeInTheDocument();
		expect(screen.getByText("Across all spaces")).toBeInTheDocument();
	});

	it("shows every project's tasks regardless of the stored scope", async () => {
		const { api } = await import("../../rpc");
		localStorage.setItem("dev3-sidebar-scope", "project");
		const other = makeTask({
			id: "t-other", seq: 7, projectId: "p9",
			title: "Other project task", description: "Other project task",
			groupId: null as unknown as string, variantIndex: null,
		});
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
			{ projectId: "p9", tasks: [other] },
		]);
		render(
			<I18nProvider>
				<ActiveTasksSidebar
					allProjects={[project, { ...project, id: "p9", name: "Ninth" }]}
					dispatch={vi.fn()}
					navigate={vi.fn()}
					agents={[claudeAgent]}
					bellCounts={new Map()}
					taskPorts={new Map()}
				/>
			</I18nProvider>,
		);
		await waitFor(() => expect(screen.getByText("Other project task")).toBeInTheDocument());
		expect(screen.getByTestId("sidebar-project-badge-t-other")).toHaveTextContent("Ninth");
	});

	it("the presets preserve every other filter in the query", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask(), makeTask({ id: "t-rev", seq: 8, status: "review-by-user", title: "Waiting on you", description: "Waiting on you", groupId: null as unknown as string, variantIndex: null })] },
		]);
		renderDashboardMount();
		await waitFor(() => expect(screen.getByText("Waiting on you")).toBeInTheDocument());

		// A filter the user set by hand, unrelated to the presets.
		const search = screen.getByPlaceholderText("Search tasks...");
		await user.type(search, 'priority:P2 hello');

		await user.click(screen.getByTestId("sidebar-preset-attention"));
		expect((search as HTMLInputElement).value).toBe("priority:P2 hello is:attention");

		await user.click(screen.getByTestId("sidebar-preset-all"));
		expect((search as HTMLInputElement).value).toBe("priority:P2 hello");
	});

	it("a preset already in effect is a no-op rather than a query rewrite", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask()] },
		]);
		renderDashboardMount();
		const search = await screen.findByPlaceholderText("Search tasks...");
		await user.type(search, "space:Labs");

		await user.click(screen.getByTestId("sidebar-preset-all"));   // already "All"
		expect((search as HTMLInputElement).value).toBe("space:Labs");

		await user.click(screen.getByTestId("sidebar-preset-attention"));
		await user.click(screen.getByTestId("sidebar-preset-attention")); // already on
		expect((search as HTMLInputElement).value).toBe("space:Labs is:attention");
	});

	it("the Needs-you preset drives the is:attention token", async () => {
		const user = userEvent.setup();
		const { api } = await import("../../rpc");
		(api.request.getAllProjectTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
			{ projectId: "p1", tasks: [makeTask(), makeTask({ id: "t-rev", seq: 8, status: "review-by-user", title: "Waiting on you", description: "Waiting on you", groupId: null as unknown as string, variantIndex: null })] },
		]);
		renderDashboardMount();
		await waitFor(() => expect(screen.getByText("Waiting on you")).toBeInTheDocument());

		await user.click(screen.getByTestId("sidebar-preset-attention"));
		await waitFor(() => {
			expect(screen.getByText("Waiting on you")).toBeInTheDocument();
			expect(screen.queryByText("Привет! как сам?")).not.toBeInTheDocument();
		});
		await user.click(screen.getByTestId("sidebar-preset-all"));
		await waitFor(() => expect(screen.getByText("Привет! как сам?")).toBeInTheDocument());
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

	it("shows the PR number from the task's sticky fields and opens the PR on click", async () => {
		const user = userEvent.setup();
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		renderWith([prTask()]);

		const badge = screen.getByLabelText("Open PR #1591");
		expect(badge).toHaveTextContent("#1591");
		await user.click(badge);
		expect(open).toHaveBeenCalledWith("https://github.com/h0x91b/dev-3.0/pull/1591", "_blank");
		open.mockRestore();
	});

	const reviewTask = (overrides?: Partial<Task>) => makeTask({
		taskType: "pr-review",
		foreignCode: true,
		existingBranch: "mcaldas/fix/x",
		reviewedPr: { number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067" },
		...overrides,
	});

	it("links a review task's reviewed PR without opening the row", async () => {
		const user = userEvent.setup();
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const navigate = vi.fn();
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[reviewTask()]} dispatch={vi.fn()}
					navigate={navigate} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>,
		);

		const link = screen.getByTestId("sidebar-task-reviewed-pr-t1");
		expect(link).toHaveTextContent("#2067");
		expect(link).toHaveAccessibleName("Open reviewed PR #2067");
		await user.click(link);
		expect(open).toHaveBeenCalledWith("https://github.com/h0x91b/dev-3.0/pull/2067", "_blank");
		expect(navigate).not.toHaveBeenCalled();
		open.mockRestore();
	});

	it("shows one chip when the task's own PR badge already opens the reviewed PR", () => {
		renderWith([reviewTask({ prNumber: 2067, prUrl: "https://github.com/h0x91b/dev-3.0/pull/2067" })]);

		expect(screen.getByLabelText("Open PR #2067")).toBeInTheDocument();
		expect(screen.queryByTestId("sidebar-task-reviewed-pr-t1")).not.toBeInTheDocument();
	});

	it("asks once for a legacy review task's PR and renders nothing until it is known", async () => {
		const { api } = await import("../../rpc");
		renderWith([reviewTask({ id: "legacy-1", reviewedPr: undefined })]);

		expect(screen.queryByTestId("sidebar-task-reviewed-pr-legacy-1")).not.toBeInTheDocument();
		await waitFor(() => expect(api.request.resolveReviewedPr).toHaveBeenCalledWith({ projectId: "p1", taskId: "legacy-1" }));
	});

	it("renders merge state, review verdict and unresolved comments from the persisted cache", () => {
		renderWith([prTask({
			prStatusCache: {
				number: 1591,
				url: "https://github.com/h0x91b/dev-3.0/pull/1591",
				ciStatus: "success",
				reviewState: "changes_requested",
				reviewDecision: "changes_requested",
				unresolvedCount: 3,
				mergeState: { mergeable: "CONFLICTING", status: "DIRTY" },
				checks: [],
				prTitle: "Ship the badge",
				isDraft: false,
				cachedAt: "2026-08-30T00:00:00Z",
			},
		})]);

		// On this ~200px row the merge verdict is glyph-only, so the word has to
		// survive in the accessible name and the tooltip instead of on screen.
		const merge = screen.getByLabelText("PR is not mergeable — click to open the PR — Conflicts");
		expect(merge).toHaveAttribute("title", "Conflicts");
		expect(merge).not.toHaveTextContent("Conflicts");
		expect(screen.getByLabelText("Changes requested — click to open the PR")).toBeInTheDocument();
		expect(screen.getByLabelText("3 unresolved comments")).toBeInTheDocument();
	});

	it("opens the shared status popover on hover", async () => {
		const user = userEvent.setup();
		renderWith([prTask()]);

		await user.hover(screen.getByLabelText("Open PR #1591"));
		await waitFor(() => expect(screen.getByTestId("pr-status-popover")).toBeInTheDocument());
	});

	it("keeps the merge verdict's word out of the row but reachable", () => {
		renderWith([prTask({
			prStatusCache: {
				number: 1591,
				url: "https://github.com/h0x91b/dev-3.0/pull/1591",
				ciStatus: "success",
				reviewState: "approved",
				reviewDecision: "approved",
				unresolvedCount: 0,
				mergeState: { mergeable: "MERGEABLE", status: "CLEAN" },
				checks: [],
				prTitle: "Ship the badge",
				isDraft: false,
				cachedAt: "2026-08-30T00:00:00Z",
			},
		})]);

		// The word is 77px of a 200px line; it must not be rendered as text here.
		expect(screen.queryByText("Mergeable")).not.toBeInTheDocument();
		expect(screen.getByLabelText("PR is mergeable — click to open the PR — Mergeable")).toBeInTheDocument();
	});

	it("renders no PR badge for a task nothing has ever seen a PR for", () => {
		renderWith([makeTask()]);
		expect(screen.queryByLabelText(/Open PR/)).not.toBeInTheDocument();
		expect(screen.getByText("Привет! как сам?")).toBeInTheDocument();
	});

	it("never fires the board's per-project PR discovery lookup", async () => {
		const { api } = await import("../../rpc");
		renderWith([prTask()]);
		await waitFor(() => expect(screen.getByLabelText("Open PR #1591")).toBeInTheDocument());
		expect(api.request.getProjectPRs).not.toHaveBeenCalled();
	});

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

describe("ActiveTasksSidebar — revealing the selected task", () => {
	const VIEWPORT = 100;
	const ROW_HEIGHT = 60;
	const HEADER_HEIGHT = 20;

	/** happy-dom has no layout: rows stack by document order under a sticky header. */
	function stubLayout() {
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
			const rect = (top: number, bottom: number) =>
				({ top, bottom, height: bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON() {} }) as DOMRect;
			const container = document.querySelector('[data-help-id="sidebar.active-tasks"]');
			if (this === container) return rect(0, VIEWPORT);
			if (this.hasAttribute("data-sidebar-tier-header")) return rect(0, HEADER_HEIGHT);
			if (this.hasAttribute("data-task-id")) {
				const index = Array.from(document.querySelectorAll("[data-task-id]")).indexOf(this);
				const top = HEADER_HEIGHT + index * ROW_HEIGHT - (container?.scrollTop ?? 0);
				return rect(top, top + ROW_HEIGHT);
			}
			return rect(0, 0);
		});
	}

	function sidebar(tasks: Task[]) {
		return (
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={tasks} activeTaskId="t1" dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map()} />
			</I18nProvider>
		);
	}

	// Waiting tier, so a selected task that starts working sinks below them.
	const others = [
		makeTask({ id: "t2", seq: 2, status: "in-progress" }),
		makeTask({ id: "t3", seq: 3, status: "in-progress" }),
	];
	// Highest seq, so once it starts working it sorts last inside the waiting tier.
	const selectedIdle = makeTask({ id: "t1", seq: 9, status: "user-questions" });
	const selectedWorking = makeTask({ id: "t1", seq: 9, status: "in-progress" });

	beforeEach(stubLayout);
	afterEach(() => vi.restoreAllMocks());

	function list() {
		return document.querySelector('[data-help-id="sidebar.active-tasks"]') as HTMLElement;
	}

	it("scrolls the selected task back into view when its status reorders the list", () => {
		const { rerender } = render(sidebar([selectedIdle, ...others]));
		expect(list().scrollTop).toBe(0);

		rerender(sidebar([selectedWorking, ...others]));

		expect(list().scrollTop).toBeGreaterThan(0);
	});

	it("stays put when a background task updates and the selection has not moved", () => {
		const { rerender } = render(sidebar([selectedIdle, ...others]));
		list().scrollTop = 40;

		rerender(sidebar([selectedIdle, ...others.map((t) => ({ ...t, overview: "fresh" }))]));

		expect(list().scrollTop).toBe(40);
	});

	it("keeps the selected row addressable and the tier header measurable", () => {
		render(sidebar([selectedIdle, ...others]));

		expect(list().querySelector('[data-task-id="t1"]')).not.toBeNull();
		expect(list().querySelector("[data-sidebar-tier] [data-sidebar-tier-header]")).not.toBeNull();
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

	it("shows the limit next to the number without inventing a reset", () => {
		const row = renderRow(makeTask({ status: "user-questions", usageLimit: {}, seq: 41 }));
		expect(within(row.container).getByText("#41").nextElementSibling).toHaveTextContent("Limit");
		expect(within(row.container).getByText("#41").closest('[role="button"]')).toHaveAccessibleDescription("Limit");
	});

	it("hides the usage limit after the task resumes", () => {
		const row = renderRow(makeTask({ status: "in-progress", usageLimit: {} }));
		expect(within(row.container).queryByText("Limit")).toBeNull();
	});

	it("keeps the usage limit without an elapsed time", () => {
		const row = renderRow(makeTask({ status: "user-questions", usageLimit: { resetsAt: 1 } }));
		expect(within(row.container).getByText("Limit")).toBeInTheDocument();
	});

	it("shows only the local time for a usage limit resetting today", () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date(2026, 11, 16, 10));
			const reset = new Date(2026, 11, 16, 15, 40);
			const row = renderRow(makeTask({ status: "user-questions", usageLimit: { resetsAt: reset.getTime() } }));
			expect(within(row.container).getByText(/Limit until 03:40 PM/)).toBeInTheDocument();
		} finally {
			vi.useRealTimers();
		}
	});

	it("shows the local reset date and time for a later day", () => {
		const reset = new Date();
		reset.setDate(reset.getDate() + 2);
		reset.setHours(15, 40, 0, 0);
		const row = renderRow(makeTask({ status: "user-questions", usageLimit: { resetsAt: reset.getTime() }, seq: 41 }));
		const time = new Intl.DateTimeFormat("en", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(reset);
		expect(within(row.container).getByText("#41").closest('[role="button"]')).toHaveAccessibleDescription(`Limit until ${time}`.replace(/\s+/g, " "));
	});

	it("opens the task menu on right-click and closes the terminal preview", async () => {
		renderRow();
		fireEvent.contextMenu(screen.getByTestId("sidebar-identity-t1"), { clientX: 30, clientY: 40 });

		expect(await screen.findByTestId("sidebar-task-menu-t1")).toBeInTheDocument();
		expect(screen.getByTestId("task-menu-labels")).toBeInTheDocument();
		expect(terminalPreview.close).toHaveBeenCalled();
	});

	it("opens only the menu on a macOS Ctrl+click, not the task", async () => {
		const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
		onTestFinished(() => platform.mockRestore());
		const navigate = vi.fn();
		renderRow(makeTask(), navigate);
		const row = screen.getByTestId("sidebar-identity-t1");
		fireEvent.contextMenu(row, { clientX: 30, clientY: 40, ctrlKey: true });
		fireEvent.click(row, { ctrlKey: true });

		expect(await screen.findByTestId("sidebar-task-menu-t1")).toBeInTheDocument();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("opens the same menu from the keyboard (Shift+F10)", async () => {
		renderRow();
		fireEvent.keyDown(screen.getByRole("button", { name: "Привет! как сам?" }), { key: "F10", shiftKey: true });

		expect(await screen.findByTestId("sidebar-task-menu-t1")).toBeInTheDocument();
	});

	it("never opens on a task that is shutting down", () => {
		renderRow(makeTask({ shuttingDown: true }));
		fireEvent.contextMenu(screen.getByTestId("sidebar-identity-t1"), { clientX: 30, clientY: 40 });

		expect(screen.queryByTestId("sidebar-task-menu-t1")).not.toBeInTheDocument();
	});
});

describe("ActiveTasksSidebar port badges", () => {
	const ports = Array.from({ length: 60 }, (_, i) => ({ port: 51400 + i, pid: 100 + i, processName: "node" }));

	it("folds a long port list on the row and expands it without opening the task", async () => {
		const user = userEvent.setup();
		const navigate = vi.fn();
		const open = vi.spyOn(window, "open").mockImplementation(() => null);
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask()]} dispatch={vi.fn()}
					navigate={navigate} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map([["t1", ports]])} />
			</I18nProvider>,
		);

		const list = screen.getByTestId("sidebar-ports-t1");
		expect(within(list).getAllByRole("button", { name: /^Open :/ })).toHaveLength(5);
		const toggle = screen.getByTestId("sidebar-ports-t1-toggle");
		expect(toggle).toHaveTextContent("+55 more");

		await user.click(toggle);
		expect(within(list).getAllByRole("button", { name: /^Open :/ })).toHaveLength(60);
		await user.click(within(list).getByRole("button", { name: "Open :51459 in browser" }));
		expect(open).toHaveBeenCalledWith("http://localhost:51459", "_blank");

		await user.click(toggle);
		expect(within(list).getAllByRole("button", { name: /^Open :/ })).toHaveLength(5);
		expect(navigate).not.toHaveBeenCalled();
		open.mockRestore();
	});

	it("leaves a short port list as it was", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask()]} dispatch={vi.fn()}
					navigate={vi.fn()} agents={[claudeAgent]} bellCounts={new Map()} taskPorts={new Map([["t1", ports.slice(0, 3)]])} />
			</I18nProvider>,
		);
		expect(within(screen.getByTestId("sidebar-ports-t1")).getAllByRole("button")).toHaveLength(3);
		expect(screen.queryByTestId("sidebar-ports-t1-toggle")).not.toBeInTheDocument();
	});

	it("renders the coordinators group on top without a header row", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask({ id: "plain", title: "Plain task", groupId: null, variantIndex: null }), makeTask({ id: "coord", title: "Coordinate", taskType: "coordinator", groupId: null, variantIndex: null })]}
					dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]}
					bellCounts={new Map<string, number>()} taskPorts={new Map<string, never[]>()} />
			</I18nProvider>,
		);

		const tiers = document.querySelectorAll("[data-sidebar-tier]");
		expect(tiers).toHaveLength(2);
		expect(tiers[0].querySelector('[data-task-id="coord"]')).not.toBeNull();
		expect(tiers[0].querySelector("[data-sidebar-tier-header]")).toBeNull();
		expect(tiers[1].querySelector("[data-sidebar-tier-header]")).not.toBeNull();
	});

	it("marks a coordinator row with a filled role chip and names the role, leaving an ordinary row plain", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[makeTask({ id: "coord", title: "Coordinate", taskType: "coordinator", groupId: null, variantIndex: null }), makeTask({ id: "plain", title: "Plain task", groupId: null, variantIndex: null })]}
					dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]}
					bellCounts={new Map<string, number>()} taskPorts={new Map<string, never[]>()} />
			</I18nProvider>,
		);

		const chips = screen.getAllByTestId("sidebar-coordinator-badge");
		expect(chips).toHaveLength(1);
		expect(chips[0].className).toContain("bg-accent-fill");
		expect(chips[0].className).toContain("text-white");
		expect(screen.getByRole("button", { name: /^Coordinate — Coordinator/ })).toContainElement(chips[0]);
		expect(screen.getByRole("button", { name: /^Plain task/ }).getAttribute("aria-label")).not.toMatch(/Coordinator/);
	});

	it("paints only a coordinator's title in the accent ink, with no filled bar; board cleanup and ordinary rows stay neutral", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[
					makeTask({ id: "coord", title: "Coordinate", taskType: "coordinator", groupId: null, variantIndex: null }),
					makeTask({ id: "cleanup", title: "Tidy board", taskType: "board-cleanup", groupId: null, variantIndex: null }),
					makeTask({ id: "plain", title: "Plain task", groupId: null, variantIndex: null }),
				]}
					dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]}
					bellCounts={new Map<string, number>()} taskPorts={new Map<string, never[]>()} />
			</I18nProvider>,
		);

		const coordTitle = screen.getByTestId("sidebar-task-title-coord");
		expect(coordTitle.className).toContain(COORDINATOR_TITLE);
		expect(coordTitle.className).not.toContain("bg-accent-fill");
		expect(coordTitle.querySelector("[data-testid='sidebar-coordinator-badge']")).toBeNull();
		for (const id of ["cleanup", "plain"]) {
			expect(screen.getByTestId(`sidebar-task-title-${id}`).className).not.toContain(COORDINATOR_TITLE);
		}
	});

	it("drops the hide-from-sidebar eye from a coordinator row; board cleanup and ordinary rows keep it", () => {
		render(
			<I18nProvider>
				<ActiveTasksSidebar project={project} tasks={[
					makeTask({ id: "coord", title: "Coordinate", taskType: "coordinator", groupId: null, variantIndex: null }),
					makeTask({ id: "cleanup", title: "Tidy board", taskType: "board-cleanup", groupId: null, variantIndex: null }),
					makeTask({ id: "plain", title: "Plain task", groupId: null, variantIndex: null }),
				]}
					dispatch={vi.fn()} navigate={vi.fn()} agents={[claudeAgent]}
					bellCounts={new Map<string, number>()} taskPorts={new Map<string, never[]>()} />
			</I18nProvider>,
		);

		expect(screen.queryByTestId("sidebar-task-hidden-toggle-coord")).not.toBeInTheDocument();
		for (const id of ["cleanup", "plain"]) {
			expect(screen.getByTestId(`sidebar-task-hidden-toggle-${id}`)).toBeInTheDocument();
		}
	});

});
