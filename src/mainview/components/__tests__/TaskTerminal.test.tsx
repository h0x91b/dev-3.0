import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskTerminal from "../TaskTerminal";
import { subscribeTmuxWindowsChanged } from "../../terminal-window-nav";
import { runPaneAction } from "../../pane-state-bus";
import { I18nProvider } from "../../i18n";
import { TASK_CLOSED_EVENT } from "../../utils/moveTaskToStatus";
import type { Task, Project } from "../../../shared/types";
import type { AppAction, Route } from "../../state";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getPtyUrl: vi.fn(),
			resumeTask: vi.fn(),
			restartTask: vi.fn(),
			wakeTaskShell: vi.fn(),
			rerunSetupScript: vi.fn(),
			dismissSetupFailure: vi.fn(),
			dismissCloneFailures: vi.fn(),
			moveTask: vi.fn(),
			cancelTaskPreparation: vi.fn(),
			checkWorktreeState: vi.fn(),
			getResolvedProject: vi.fn().mockResolvedValue({}),
			getBranchStatus: vi.fn().mockResolvedValue({}),
			getPortAllocations: vi.fn().mockResolvedValue([]),
			taskPaneState: vi.fn(),
			taskPaneAction: vi.fn(),
			tmuxWindowNavigate: vi.fn(),
			getGlobalSettings: vi.fn().mockResolvedValue({}),
		},
	},
	isElectrobun: false,
}));

vi.mock("../../utils/confirmTaskCompletion", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../utils/confirmTaskCompletion")>()),
	confirmTaskCompletion: vi.fn(async () => true),
}));

vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
	agentNameFromId: vi.fn(() => "unknown"),
}));

const terminalViewMockHandle = { sendInput: vi.fn(), paste: vi.fn(), submit: vi.fn(), focus: vi.fn(), blur: vi.fn(), claimWriter: vi.fn(), scrollToBottom: vi.fn() };
let terminalViewOnScrolledIntoHistory: ((scrolledUp: boolean) => void) | undefined;
let terminalViewOnSessionUnknown: (() => Promise<boolean>) | undefined;

vi.mock("../../TerminalView", () => ({
	default: ({ ptyUrl, onReady, onScrolledIntoHistory, onSessionUnknown }: { ptyUrl: string; onReady?: (h: unknown) => void; onScrolledIntoHistory?: (v: boolean) => void; onSessionUnknown?: () => Promise<boolean> }) => {
		terminalViewOnScrolledIntoHistory = onScrolledIntoHistory;
		terminalViewOnSessionUnknown = onSessionUnknown;
		if (onReady) {
			setTimeout(() => onReady(terminalViewMockHandle), 0);
		}
		return <div data-testid="terminal-view">{ptyUrl}</div>;
	},
}));

vi.mock("../TaskHeader", () => ({
	default: () => <div data-testid="task-info-panel" />,
}));

vi.mock("../ExtraKeyBar", () => ({
	default: () => <div data-testid="extra-key-bar" />,
}));

vi.mock("../../hooks/useAgents", () => ({
	useAgents: () => [{ id: "builtin-claude", baseCommand: "claude", configurations: [] }],
}));

// The account pill has its own suite; this stub shows the value and offers one pick.
vi.mock("../AgentAccountIndicator", () => ({
	default: ({ value, onSelect }: { value?: string | null; onSelect?: (id: string | null) => void }) => (
		<button type="button" data-testid="account-pill" onClick={() => onSelect?.("acct-2")}>
			{value === undefined ? "default" : value === null ? "system" : value}
		</button>
	),
}));

// Mock navigator.maxTouchPoints for ExtraKeyBar visibility tests
const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(Navigator.prototype, "maxTouchPoints");
const originalMatchMedia = window.matchMedia;

/** A phone: touch points AND a coarse primary pointer. */
function setTouchDevice(isTouch: boolean) {
	Object.defineProperty(navigator, "maxTouchPoints", { value: isTouch ? 5 : 0, configurable: true });
	setCoarsePointer(isTouch);
}

// Set independently of the touch points to model a touchscreen laptop, whose
// primary pointer is the mouse. The global test-setup stub answers every query
// false, which would read as "fine" and hide the bar on a real phone too.
function setCoarsePointer(coarse: boolean) {
	window.matchMedia = ((query: string) => ({
		matches: query.includes("pointer: coarse") ? coarse : query.includes("prefers-reduced-motion"),
		media: query,
		onchange: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false,
	})) as typeof window.matchMedia;
}

import { api } from "../../rpc";
import { trackEvent } from "../../analytics";
import { toast } from "../../toast";
import { confirmTaskCompletion } from "../../utils/confirmTaskCompletion";

const mockedApi = vi.mocked(api, true);
const mockedTrackEvent = vi.mocked(trackEvent);

// ---- Fixtures ----

const project: Project = {
	id: "p1",
	name: "Test Project",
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
		seq: 1,
		projectId: "p1",
		title: "Test task",
		description: "",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt/t1",
		branchName: "dev3/task-t1",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-06-15T10:30:00Z",
		updatedAt: "2025-06-15T12:00:00Z",
		...overrides,
	};
}

function renderTerminal(
	opts?: {
		tasks?: Task[];
		projects?: Project[];
		dispatch?: React.Dispatch<AppAction>;
		navigate?: (route: Route) => void;
		secondary?: { reopened: boolean; onEnded: () => void };
	},
) {
	const tasks = opts?.tasks ?? [makeTask()];
	const dispatch = opts?.dispatch ?? vi.fn();
	const navigate = opts?.navigate ?? vi.fn();
	return render(
		<I18nProvider>
			<TaskTerminal
				projectId="p1"
				taskId="t1"
				tasks={tasks}
				projects={opts?.projects ?? [project]}
				navigate={navigate}
				dispatch={dispatch}
				{...(opts?.secondary ? { secondary: true, ...opts.secondary } : {})}
			/>
		</I18nProvider>,
	);
}

/** Counts "the user closed this task"; App turns it into the navigation. */
const closed = vi.fn();
beforeEach(() => {
	closed.mockClear();
	window.addEventListener(TASK_CLOSED_EVENT, closed);
});
afterEach(() => window.removeEventListener(TASK_CLOSED_EVENT, closed));

describe("TaskTerminal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Suppress expected console noise from the component's error handling
		// (tests intentionally trigger getPtyUrl failures to test error UI)
		vi.spyOn(console, "log").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		// Restore navigator.maxTouchPoints
		if (originalMaxTouchPoints) {
			Object.defineProperty(Navigator.prototype, "maxTouchPoints", originalMaxTouchPoints);
		} else {
			Object.defineProperty(navigator, "maxTouchPoints", { value: 0, configurable: true });
		}
		window.matchMedia = originalMatchMedia;
	});

	describe("Closed task", () => {
		it("offers the way out instead of a recovery card once the task is completed", async () => {
			const navigate = vi.fn();
			const user = userEvent.setup();
			// The optimistic completion drops the worktree, which is what used to
			// classify the pane as a broken environment.
			const closed = makeTask({ status: "completed", worktreePath: null, branchName: null });

			await act(async () => {
				renderTerminal({ tasks: [closed], navigate });
			});

			expect(screen.getByTestId("terminal-task-closed-screen")).toBeInTheDocument();
			expect(screen.getByText("This task is completed")).toBeInTheDocument();
			expect(screen.queryByText("Task environment error")).not.toBeInTheDocument();
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();

			await user.click(screen.getByText("Back to Kanban"));
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1" });
		});

		it("names the cancellation when the task was cancelled", async () => {
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ status: "cancelled", worktreePath: null })] });
			});

			expect(screen.getByText("This task is cancelled")).toBeInTheDocument();
		});

		it.each(["completed", "cancelled"] as const)("reopens a %s task to Agent is Working from the closed screen", async (status) => {
			const dispatch = vi.fn();
			const navigate = vi.fn();
			const user = userEvent.setup();
			mockedApi.request.moveTask.mockResolvedValue(makeTask({ status: "in-progress" }));

			await act(async () => {
				renderTerminal({ tasks: [makeTask({ status, worktreePath: null, branchName: null })], dispatch, navigate });
			});
			await user.click(screen.getByTestId("terminal-task-reopen"));

			await waitFor(() => expect(mockedApi.request.moveTask).toHaveBeenCalledWith(
				expect.objectContaining({ taskId: "t1", projectId: "p1", newStatus: "in-progress" }),
			));
			expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
				type: "updateTask",
				task: expect.objectContaining({ id: "t1", status: "in-progress" }),
			}));
			// The view stays on the task so the resumed session attaches here.
			expect(navigate).not.toHaveBeenCalled();
		});

		// The optimistic in-progress snapshot has no workspace yet: a session read
		// then would fail and offer Complete/Cancel on the task just reopened.
		it("holds the closed screen until the reopen is prepared, then attaches", async () => {
			const user = userEvent.setup();
			let resolveMove: (task: Task) => void = () => {};
			mockedApi.request.moveTask.mockImplementation(() => new Promise((resolve) => { resolveMove = resolve; }));
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no session yet"));
			const closed = makeTask({ status: "completed", worktreePath: null, branchName: null });
			const renderWith = (task: Task) => (
				<I18nProvider>
					<TaskTerminal projectId="p1" taskId="t1" tasks={[task]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} />
				</I18nProvider>
			);
			let view!: ReturnType<typeof render>;
			await act(async () => {
				view = render(renderWith(closed));
			});

			await user.click(screen.getByTestId("terminal-task-reopen"));
			await act(async () => {
				view.rerender(renderWith(makeTask({ status: "in-progress", worktreePath: null, branchName: null })));
			});

			expect(screen.getByTestId("terminal-task-closed-screen")).toBeInTheDocument();
			expect(screen.getByText("This task is completed")).toBeInTheDocument();
			expect(screen.getByTestId("terminal-task-reopen")).toBeDisabled();
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();
			expect(screen.queryByText("Task environment error")).not.toBeInTheDocument();

			// A second click while the move is in flight sends nothing.
			await user.click(screen.getByTestId("terminal-task-reopen"));
			expect(mockedApi.request.moveTask).toHaveBeenCalledTimes(1);

			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://pty/1" });
			const prepared = makeTask({ status: "in-progress" });
			await act(async () => {
				resolveMove(prepared);
				view.rerender(renderWith(prepared));
			});

			await waitFor(() => expect(screen.getByTestId("terminal-view")).toBeInTheDocument());
			expect(screen.queryByText("Task environment error")).not.toBeInTheDocument();
		});

		it("hands over to the preparing view once the server reports the preparation", async () => {
			const user = userEvent.setup();
			mockedApi.request.moveTask.mockImplementation(() => new Promise(() => {}));
			const renderWith = (task: Task) => (
				<I18nProvider>
					<TaskTerminal projectId="p1" taskId="t1" tasks={[task]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} />
				</I18nProvider>
			);
			let view!: ReturnType<typeof render>;
			await act(async () => {
				view = render(renderWith(makeTask({ status: "cancelled", worktreePath: null, branchName: null })));
			});

			await user.click(screen.getByTestId("terminal-task-reopen"));
			await act(async () => {
				view.rerender(renderWith(makeTask({ status: "in-progress", worktreePath: null, branchName: null, preparing: true })));
			});

			expect(screen.queryByTestId("terminal-task-closed-screen")).not.toBeInTheDocument();
		});

		it("replaces a live terminal with the closed screen when the task completes under it", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://pty/1" });
			const { rerender } = render(
				<I18nProvider>
					<TaskTerminal projectId="p1" taskId="t1" tasks={[makeTask()]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} />
				</I18nProvider>,
			);
			await waitFor(() => expect(screen.getByTestId("terminal-view")).toBeInTheDocument());

			await act(async () => {
				rerender(
					<I18nProvider>
						<TaskTerminal
							projectId="p1"
							taskId="t1"
							tasks={[makeTask({ status: "completed", worktreePath: null })]}
							projects={[project]}
							navigate={vi.fn()}
							dispatch={vi.fn()}
						/>
					</I18nProvider>,
				);
			});

			expect(screen.getByTestId("terminal-task-closed-screen")).toBeInTheDocument();
			expect(screen.queryByTestId("terminal-view")).not.toBeInTheDocument();
		});

		// The teardown push reverts the optimistic completion (old status, live
		// worktree) while the PTY is being destroyed.
		it("shows the shutdown state instead of reattaching while the task tears down", async () => {
			const shuttingDown = makeTask({ status: "review-by-user", shuttingDown: true });

			await act(async () => {
				renderTerminal({ tasks: [shuttingDown] });
			});
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:ptyDied", { detail: { taskId: "t1" } }));
			});

			expect(screen.getByTestId("terminal-task-shutting-down")).toBeInTheDocument();
			expect(screen.queryByText("Terminal session ended")).not.toBeInTheDocument();
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();
			expect(mockedApi.request.checkWorktreeState).not.toHaveBeenCalled();
		});

		it("keeps the shutdown state for a later teardown snapshot without the transient flag", async () => {
			const tearingDown = makeTask({
				status: "review-by-user",
				runtimeState: { runtime: "tearing-down", stage: "completed", updatedAt: 1 },
			});

			await act(async () => {
				renderTerminal({ tasks: [tearingDown] });
			});

			expect(screen.getByTestId("terminal-task-shutting-down")).toBeInTheDocument();
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();
		});

		it("keeps the task header above the shutdown state", async () => {
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ shuttingDown: true })] });
			});

			expect(screen.getByTestId("task-info-panel")).toBeInTheDocument();
			expect(screen.getByTestId("terminal-task-shutting-down")).toBeInTheDocument();
		});

		// A failed teardown keeps the tearing-down runtime for its retry, marked failed;
		// the pane must come back instead of spinning forever.
		it("reads the session again once the teardown fails", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://pty/1" });
			const tearingDown = { runtime: "tearing-down" as const, stage: "completed", runId: "r1", updatedAt: 1 };
			const { rerender } = renderTerminal({ tasks: [makeTask({ shuttingDown: true, runtimeState: tearingDown })] });
			await act(async () => {});
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();

			await act(async () => {
				rerender(
					<I18nProvider>
						<TaskTerminal
							projectId="p1"
							taskId="t1"
							tasks={[makeTask({ runtimeState: { ...tearingDown, failed: true } })]}
							projects={[project]}
							navigate={vi.fn()}
							dispatch={vi.fn()}
						/>
					</I18nProvider>,
				);
			});

			await waitFor(() => expect(screen.getByTestId("terminal-view")).toBeInTheDocument());
			expect(screen.queryByTestId("terminal-task-shutting-down")).not.toBeInTheDocument();
		});
	});

	describe("worktree check after a lost session", () => {
		it.each([
			[true, true],
			[false, false],
		])("asks for .git when a gitless project's task has ownWorktree=%s: %s", async (ownWorktree, requireGit) => {
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");

			await act(async () => {
				renderTerminal({ tasks: [makeTask({ ownWorktree })], projects: [{ ...project, gitWorkflow: false }] });
			});

			await waitFor(() => {
				expect(mockedApi.request.checkWorktreeState).toHaveBeenCalledWith(expect.objectContaining({ requireGit }));
			});
		});
	});

	describe("handleMove sets movedAt", () => {
		it("sets movedAt when completing task from error screen", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const navigate = vi.fn();

			// getPtyUrl fails → triggers error classification
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			mockedApi.request.moveTask.mockResolvedValue({ ...makeTask(), status: "completed" });

			await act(async () => {
				renderTerminal({ dispatch, navigate });
			});

			// Wait for error screen to appear (session-ended because worktree exists)
			await waitFor(() => {
				expect(screen.getByText(/Complete/i)).toBeInTheDocument();
			});

			await user.click(screen.getByText(/Complete/i));

			expect(dispatch).toHaveBeenCalledWith(
				expect.objectContaining({
					type: "updateTask",
					task: expect.objectContaining({
						status: "completed",
						worktreePath: null,
						branchName: null,
					}),
				}),
			);

			// Verify movedAt is set
			const updateCall = dispatch.mock.calls.find(
				(c: unknown[]) => (c[0] as AppAction).type === "updateTask",
			);
			expect(updateCall).toBeDefined();
			const dispatchedTask = (updateCall![0] as { task: Task }).task;
			expect(dispatchedTask.movedAt).toBeDefined();
			expect(typeof dispatchedTask.movedAt).toBe("string");
			const movedAtMs = new Date(dispatchedTask.movedAt!).getTime();
			expect(movedAtMs).toBeGreaterThan(Date.now() - 5000);

			expect(closed).toHaveBeenCalledTimes(1);
			expect(mockedTrackEvent).toHaveBeenCalledWith("task_moved", {
				from_status: "in-progress",
				to_status: "completed",
				agent_name: "unknown",
			});
		});

		it("runs the unsaved-work dialog first when the attached repo lies in the task's own folder", async () => {
			const user = userEvent.setup();
			vi.mocked(confirmTaskCompletion).mockClear();
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			mockedApi.request.moveTask.mockResolvedValue({ ...makeTask(), status: "completed" });

			await act(async () => {
				renderTerminal({ tasks: [makeTask({ attachedRepo: "/tmp/wt/t1/wt" })] });
			});
			await waitFor(() => expect(screen.getByText(/Complete/i)).toBeInTheDocument());
			await user.click(screen.getByText(/Complete/i));

			expect(confirmTaskCompletion).toHaveBeenCalledWith(expect.objectContaining({ attachedRepo: "/tmp/wt/t1/wt" }), expect.anything(), "completed", expect.anything(), undefined, expect.anything());
		});

		it("does not ask again for any other task, where the buttons are the confirmation", async () => {
			const user = userEvent.setup();
			vi.mocked(confirmTaskCompletion).mockClear();
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			mockedApi.request.moveTask.mockResolvedValue({ ...makeTask(), status: "completed" });

			await act(async () => {
				renderTerminal({ tasks: [makeTask({ attachedRepo: "/repo" })] });
			});
			await waitFor(() => expect(screen.getByText(/Complete/i)).toBeInTheDocument());
			await user.click(screen.getByText(/Complete/i));

			expect(confirmTaskCompletion).not.toHaveBeenCalled();
		});

		it("sets movedAt when cancelling task from error screen", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const navigate = vi.fn();

			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("missing");
			mockedApi.request.moveTask.mockResolvedValue({ ...makeTask(), status: "cancelled" });

			await act(async () => {
				renderTerminal({ dispatch, navigate });
			});

			// Wait for error screen (worktree-gone variant)
			await waitFor(() => {
				expect(screen.getByText(/Cancel/i)).toBeInTheDocument();
			});

			await user.click(screen.getByText(/Cancel/i));

			const updateCall = dispatch.mock.calls.find(
				(c: unknown[]) => (c[0] as AppAction).type === "updateTask",
			);
			expect(updateCall).toBeDefined();
			const dispatchedTask = (updateCall![0] as { task: Task }).task;
			expect(dispatchedTask.movedAt).toBeDefined();
			expect(dispatchedTask.status).toBe("cancelled");
			expect(dispatchedTask.worktreePath).toBeNull();
			expect(dispatchedTask.branchName).toBeNull();

			expect(closed).toHaveBeenCalledTimes(1);
		});

		it("fires moveTask API call in background", async () => {
			const user = userEvent.setup();

			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			mockedApi.request.moveTask.mockResolvedValue({ ...makeTask(), status: "completed" });

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText(/Complete/i)).toBeInTheDocument();
			});

			await user.click(screen.getByText(/Complete/i));

			// The shared move helper tries a normal move first (force is only the
			// fallback when that fails), so the background call carries no force flag.
			expect(mockedApi.request.moveTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				newStatus: "completed",
				clientPlayedSound: true,
			});
		});
	});

	describe("Session recovery prompt", () => {
		it("shows recovery prompt when getPtyUrl returns recoverable", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Previous agent session found")).toBeInTheDocument();
				expect(screen.getByText("Resume Session")).toBeInTheDocument();
				expect(screen.getByText("Start Fresh")).toBeInTheDocument();
			});
		});

		it("calls resumeTask when clicking Resume Session", async () => {
			const user = userEvent.setup();
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});
			mockedApi.request.resumeTask.mockResolvedValue("ws://localhost:9999?session=t1");

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Resume Session")).toBeInTheDocument();
			});

			await act(async () => {
				await user.click(screen.getByText("Resume Session"));
			});

			expect(mockedApi.request.resumeTask).toHaveBeenCalledWith({ taskId: "t1" });
		});

		it("leaves the recovery screen when the session is resumed elsewhere (dev3 agent resume)", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({
				recoverable: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});
			await act(async () => {
				renderTerminal();
			});
			await waitFor(() => expect(screen.getByText("Resume Session")).toBeInTheDocument());

			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:9999?session=t1" });
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:taskTerminalResumed", { detail: { taskId: "other", projectId: "p1" } }));
			});
			expect(screen.getByText("Resume Session")).toBeInTheDocument();
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:taskTerminalResumed", { detail: { taskId: "t1", projectId: "p1" } }));
			});
			await waitFor(() => expect(screen.queryByText("Resume Session")).not.toBeInTheDocument());
			expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
		});

		it("replaces a visible terminal after a restart even when its URL stays the same", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:9999?session=t1" });
			await act(async () => { renderTerminal(); });
			const before = await screen.findByTestId("terminal-view");
			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:taskTerminalResumed", { detail: { taskId: "t1", projectId: "p1" } }));
			});
			await waitFor(() => expect(screen.getByTestId("terminal-view")).not.toBe(before));
			expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
		});

		it("shows the exact resume failure instead of hiding it behind session-ended", async () => {
			const user = userEvent.setup();
			const message = "Codex conversation was not found in the available account stores.";
			const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
			mockedApi.request.getPtyUrl.mockResolvedValue({ recoverable: true, sessionState: { panes: [{ agentCmd: "codex", sessionId: "sid-1", agentId: "builtin-codex", configId: "cfg-1" }] } });
			mockedApi.request.resumeTask.mockRejectedValue(new Error(message));
			try {
				await act(async () => { renderTerminal(); });
				await user.click(await screen.findByText("Resume Session"));
				await waitFor(() => expect(errorToast).toHaveBeenCalledWith(message));
				expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			} finally { errorToast.mockRestore(); }
		});

		it("shows the wake screen instead of auto-restoring a hibernated task", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				hibernated: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByTestId("terminal-wake-screen")).toBeInTheDocument();
				expect(screen.getByText("This task is hibernated")).toBeInTheDocument();
				expect(screen.getByText("Wake and resume agent")).toBeInTheDocument();
				expect(screen.getByText("Wake with a plain shell")).toBeInTheDocument();
			});
			expect(screen.queryByText("Previous agent session found")).toBeNull();
		});

		describe("resume account", () => {
			const hibernatedClaude = (accountId?: string | null) => ({
				recoverable: true as const,
				hibernated: true as const,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1", ...(accountId !== undefined ? { accountId } : {}) }] },
			});

			it("keeps the saved account unless another is picked", async () => {
				const user = userEvent.setup();
				mockedApi.request.getPtyUrl.mockResolvedValue(hibernatedClaude("acct-1"));
				mockedApi.request.resumeTask.mockResolvedValue("ws://localhost:9999?session=t1");
				await act(async () => { renderTerminal(); });
				expect(await screen.findByTestId("account-pill")).toHaveTextContent("acct-1");
				await act(async () => { await user.click(screen.getByText("Wake and resume agent")); });
				expect(mockedApi.request.resumeTask).toHaveBeenCalledWith({ taskId: "t1" });
			});

			it("wakes on the picked account", async () => {
				const user = userEvent.setup();
				mockedApi.request.getPtyUrl.mockResolvedValue(hibernatedClaude("acct-1"));
				mockedApi.request.resumeTask.mockResolvedValue("ws://localhost:9999?session=t1");
				await act(async () => { renderTerminal(); });
				await user.click(await screen.findByTestId("account-pill"));
				expect(screen.getByTestId("account-pill")).toHaveTextContent("acct-2");
				await act(async () => { await user.click(screen.getByText("Wake and resume agent")); });
				expect(mockedApi.request.resumeTask).toHaveBeenCalledWith({ taskId: "t1", accountId: "acct-2" });
			});

			it("stays on the wake screen when the picked account is refused", async () => {
				const user = userEvent.setup();
				const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
				mockedApi.request.getPtyUrl.mockResolvedValue(hibernatedClaude("acct-1"));
				mockedApi.request.resumeTask.mockRejectedValue(new Error("The chosen account cannot see conversation sid-1"));
				try {
					await act(async () => { renderTerminal(); });
					await user.click(await screen.findByTestId("account-pill"));
					await act(async () => { await user.click(screen.getByText("Wake and resume agent")); });
					await waitFor(() => expect(errorToast).toHaveBeenCalledWith("The chosen account cannot see conversation sid-1"));
					expect(screen.getByTestId("terminal-wake-screen")).toBeInTheDocument();
					expect(screen.getByTestId("account-pill")).toHaveTextContent("acct-2");
					expect(mockedApi.request.checkWorktreeState).not.toHaveBeenCalled();
				} finally { errorToast.mockRestore(); }
			});

			it("offers no account when no saved pane runs Claude", async () => {
				mockedApi.request.getPtyUrl.mockResolvedValue({
					recoverable: true,
					hibernated: true,
					sessionState: { panes: [{ agentCmd: "codex", sessionId: "sid-1", agentId: "builtin-codex", configId: "cfg-1" }] },
				});
				await act(async () => { renderTerminal(); });
				await screen.findByText("Wake and resume agent");
				expect(screen.queryByTestId("account-pill")).toBeNull();
			});
		});

		it("offers only the plain shell when a hibernated task has no stored panes", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				hibernated: true,
				sessionState: { panes: [] },
			});

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Wake with a plain shell")).toBeInTheDocument();
			});
			expect(screen.queryByText("Wake and resume agent")).toBeNull();
		});

		it("drops an open terminal to the wake screen when the task is hibernated live", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:9999?session=t1" });

			let view: ReturnType<typeof renderTerminal>;
			await act(async () => {
				view = renderTerminal();
			});
			await waitFor(() => expect(screen.queryByTestId("terminal-wake-screen")).toBeNull());

			await act(async () => {
				view!.rerender(
					<I18nProvider>
						<TaskTerminal
							projectId="p1"
							taskId="t1"
							tasks={[{ ...makeTask(), hibernated: true }]}
							projects={[project]}
							navigate={vi.fn()}
							dispatch={vi.fn()}
						/>
					</I18nProvider>,
				);
			});

			await waitFor(() => {
				expect(screen.getByTestId("terminal-wake-screen")).toBeInTheDocument();
			});
		});

		it("wakes a hibernated task into a plain shell, never restarting its agent", async () => {
			const user = userEvent.setup();
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				hibernated: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});
			mockedApi.request.wakeTaskShell.mockResolvedValue("ws://localhost:9999?session=t1");

			await act(async () => {
				renderTerminal();
			});
			await waitFor(() => expect(screen.getByText("Wake with a plain shell")).toBeInTheDocument());
			await act(async () => {
				await user.click(screen.getByText("Wake with a plain shell"));
			});

			expect(mockedApi.request.wakeTaskShell).toHaveBeenCalledWith({ taskId: "t1" });
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
		});

		it("calls restartTask when clicking Start Fresh", async () => {
			const user = userEvent.setup();
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});
			mockedApi.request.restartTask.mockResolvedValue("ws://localhost:9999?session=t1");

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Start Fresh")).toBeInTheDocument();
			});

			await act(async () => {
				await user.click(screen.getByText("Start Fresh"));
			});

			expect(mockedApi.request.restartTask).toHaveBeenCalledWith({ taskId: "t1" });
		});

		it("renders terminal after successful resume", async () => {
			const user = userEvent.setup();
			mockedApi.request.getPtyUrl.mockResolvedValue({
				recoverable: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});
			mockedApi.request.resumeTask.mockResolvedValue("ws://localhost:9999?session=t1");

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Resume Session")).toBeInTheDocument();
			});

			await act(async () => {
				await user.click(screen.getByText("Resume Session"));
			});

			await waitFor(() => {
				expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
			});
		});

		it("keeps the old terminal unmounted until the resumed session is registered", async () => {
			const user = userEvent.setup();
			const url = "ws://localhost:9999?session=t1";
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({ url });
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			await act(async () => { renderTerminal(); });
			await screen.findByTestId("terminal-view");

			await act(async () => {
				window.dispatchEvent(new CustomEvent("rpc:ptyDied", { detail: { taskId: "t1" } }));
			});
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({
				recoverable: true,
				sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
			});
			await act(async () => { await user.click(await screen.findByText("Resume Session")); });
			await screen.findByText("Previous agent session found");

			let finishResume!: (value: string) => void;
			mockedApi.request.resumeTask.mockReturnValue(new Promise<string>((resolve) => { finishResume = resolve; }));
			await act(async () => { await user.click(screen.getByText("Resume Session")); });
			expect(screen.queryByTestId("terminal-view")).toBeNull();

			await act(async () => { finishResume(url); });
			expect(await screen.findByTestId("terminal-view")).toBeInTheDocument();
		});
	});

	// A restarted server forgets a session the open view was streaming; TerminalView
	// asks the owner to register it again before reconnecting.
	describe("Forgotten session after a server restart", () => {
		const panes = [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }];

		async function renderStreamingTerminal() {
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({ url: "ws://localhost:9999?session=t1" });
			await act(async () => { renderTerminal(); });
			await screen.findByTestId("terminal-view");
			expect(terminalViewOnSessionUnknown).toBeDefined();
		}

		it("re-registers the session and keeps the terminal when it is still alive", async () => {
			await renderStreamingTerminal();
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({ url: "ws://localhost:9999?session=t1" });

			let reconnect: boolean | undefined;
			await act(async () => { reconnect = await terminalViewOnSessionUnknown!(); });

			expect(reconnect).toBe(true);
			expect(mockedApi.request.getPtyUrl).toHaveBeenLastCalledWith({ taskId: "t1" });
			expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
		});

		it("drops to the recovery prompt when the session is gone", async () => {
			await renderStreamingTerminal();
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({ recoverable: true, sessionState: { panes } });

			let reconnect: boolean | undefined;
			await act(async () => { reconnect = await terminalViewOnSessionUnknown!(); });

			expect(reconnect).toBe(false);
			expect(screen.queryByTestId("terminal-view")).toBeNull();
			expect(screen.getByText("Previous agent session found")).toBeInTheDocument();
		});

		it("drops to the wake screen when the task was hibernated meanwhile", async () => {
			await renderStreamingTerminal();
			mockedApi.request.getPtyUrl.mockResolvedValueOnce({ recoverable: true, hibernated: true, sessionState: { panes } });

			let reconnect: boolean | undefined;
			await act(async () => { reconnect = await terminalViewOnSessionUnknown!(); });

			expect(reconnect).toBe(false);
			expect(screen.queryByTestId("terminal-view")).toBeNull();
			expect(screen.getByTestId("terminal-wake-screen")).toBeInTheDocument();
		});
	});

	describe("Resume Session button", () => {
		it("shows Resume Session button on session-ended error", async () => {
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Resume Session")).toBeInTheDocument();
			});
		});

		it("calls getPtyUrl with resume: true when clicking Resume Session", async () => {
			const user = userEvent.setup();
			// Both calls fail — we only care that the second call has resume: true
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText("Resume Session")).toBeInTheDocument();
			});

			await act(async () => {
				await user.click(screen.getByText("Resume Session"));
			});

			expect(mockedApi.request.getPtyUrl).toHaveBeenLastCalledWith({
				taskId: "t1",
				resume: true,
			});
		});

		it("does not show Resume Session button when worktree is gone", async () => {
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("missing");

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByText(/Cancel Task/i)).toBeInTheDocument();
			});

			expect(screen.queryByText("Resume Session")).not.toBeInTheDocument();
		});
	});

	describe("A terminal a chat took over", () => {
		it("reports a session the host found gone instead of offering to restore it", async () => {
			const onEnded = vi.fn();
			mockedApi.request.getPtyUrl.mockResolvedValue({ ended: true });
			await act(async () => { renderTerminal({ secondary: { reopened: false, onEnded } }); });
			await waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1));
			expect(mockedApi.request.getPtyUrl).toHaveBeenCalledExactlyOnceWith({ taskId: "t1" });
			expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
			expect(screen.queryByText(/Resume|Start Fresh|Complete|Cancel Task/)).toBeNull();
		});

		it("hands back to the chat when its session ends, offering no lifecycle action", async () => {
			const onEnded = vi.fn();
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost/pty?session=t1" });
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			await act(async () => { renderTerminal({ secondary: { reopened: false, onEnded } }); });
			await screen.findByTestId("terminal-view");
			act(() => { window.dispatchEvent(new CustomEvent("rpc:ptyDied", { detail: { taskId: "t1" } })); });
			expect(onEnded).toHaveBeenCalledTimes(1);
			expect(mockedApi.request.checkWorktreeState).not.toHaveBeenCalled();
			expect(screen.queryByText("Terminal session ended")).toBeNull();
			expect(screen.queryByText(/Complete|Cancel Task/)).toBeNull();
			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		});

		it("keeps Resume but never Complete or Cancel when a reopened terminal cannot attach", async () => {
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			await act(async () => { renderTerminal({ secondary: { reopened: true, onEnded: vi.fn() } }); });
			await screen.findByText("Resume Session");
			expect(mockedApi.request.getPtyUrl).toHaveBeenCalledWith({ taskId: "t1" });
			expect(screen.queryByText(/^Complete$|Cancel Task/)).toBeNull();
		});

		it("offers to resume a reopened terminal's stored conversation, launching nothing until the user picks", async () => {
			const user = userEvent.setup();
			const onEnded = vi.fn();
			const sessionState = { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: null }] };
			mockedApi.request.getPtyUrl.mockResolvedValue({ ended: true });
			mockedApi.request.resumeTask.mockResolvedValue("ws://localhost/pty?session=t1");
			await act(async () => { renderTerminal({ tasks: [makeTask({ sessionState })], secondary: { reopened: true, onEnded } }); });
			await screen.findByTestId("terminal-recovery-screen");
			expect(onEnded).not.toHaveBeenCalled();
			expect(mockedApi.request.getPtyUrl).toHaveBeenCalledExactlyOnceWith({ taskId: "t1" });
			expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			await user.click(screen.getByRole("button", { name: "Resume Session" }));
			expect(mockedApi.request.resumeTask).toHaveBeenCalledTimes(1);
		});

		it("offers the resume screen, never a launch, while it does not yet know a chat took over, then yields", async () => {
			const onEnded = vi.fn();
			mockedApi.request.getPtyUrl.mockResolvedValue({ ended: true });
			const view = await act(async () => renderTerminal());
			await screen.findByTestId("terminal-recovery-screen");
			expect(screen.queryByRole("button", { name: "Resume Session" })).toBeNull();
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
			view.rerender(
				<I18nProvider>
					<TaskTerminal projectId="p1" taskId="t1" tasks={[makeTask()]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} secondary onEnded={onEnded} />
				</I18nProvider>,
			);
			expect(onEnded).toHaveBeenCalledTimes(1);
			expect(mockedApi.request.getPtyUrl).toHaveBeenCalledTimes(1);
		});

		it("forgets the missing session once it is relaunched, so a later promotion keeps the live terminal", async () => {
			const user = userEvent.setup();
			const onEnded = vi.fn();
			const changed = vi.fn();
			const unsubscribe = subscribeTmuxWindowsChanged("t1", changed);
			mockedApi.request.getPtyUrl.mockResolvedValue({ ended: true });
			mockedApi.request.restartTask.mockResolvedValue("ws://localhost/pty?session=t1");
			const view = await act(async () => renderTerminal({ secondary: { reopened: true, onEnded } }));
			await user.click(await screen.findByRole("button", { name: "Start Fresh" }));
			await screen.findByTestId("terminal-view");
			expect(changed).toHaveBeenCalled();
			unsubscribe();
			view.rerender(
				<I18nProvider>
					<TaskTerminal projectId="p1" taskId="t1" tasks={[makeTask()]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} secondary onEnded={onEnded} />
				</I18nProvider>,
			);
			expect(onEnded).not.toHaveBeenCalled();
		});

		it("offers only a fresh start when a reopened terminal has no stored conversation", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ ended: true });
			await act(async () => { renderTerminal({ secondary: { reopened: true, onEnded: vi.fn() } }); });
			await screen.findByTestId("terminal-recovery-screen");
			expect(screen.queryByRole("button", { name: "Resume Session" })).toBeNull();
			expect(screen.getByRole("button", { name: "Start Fresh" })).toBeInTheDocument();
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
		});
	});

	describe("Launch failure", () => {
		const recoverable = {
			recoverable: true as const,
			sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
		};
		const failure = (overrides?: Partial<NonNullable<Task["launchFailure"]>>) => ({
			exitCode: 2, at: "2026-11-19T10:00:00Z", output: "wrapper: cannot reach the login server", neverStarted: false, sessionId: "sid-1", ...overrides,
		});

		it("shows the captured output and the exit code on the recovery screen, keeping Resume for a crash", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue(recoverable);
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure() })] });
			});
			await waitFor(() => {
				expect(screen.getByTestId("terminal-launch-failure")).toHaveTextContent("wrapper: cannot reach the login server");
			});
			expect(screen.getByText("The agent exited with code 2")).toBeInTheDocument();
			expect(screen.getByText("Resume Session")).toBeInTheDocument();
			expect(screen.getByText("Start Fresh")).toBeInTheDocument();
		});

		it("offers one Start again button for a conversation that never started, and it resumes through the backend", async () => {
			const user = userEvent.setup();
			mockedApi.request.getPtyUrl.mockResolvedValue(recoverable);
			mockedApi.request.resumeTask.mockResolvedValue("ws://localhost:9999?session=t1");
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ neverStarted: true }) })] });
			});
			await waitFor(() => {
				expect(screen.getByText("The agent did not start (exit code 2)")).toBeInTheDocument();
			});
			expect(screen.queryByText("Resume Session")).not.toBeInTheDocument();
			expect(screen.queryByText("Start Fresh")).not.toBeInTheDocument();
			await act(async () => {
				await user.click(screen.getByText("Start again"));
			});
			expect(mockedApi.request.resumeTask).toHaveBeenCalledWith({ taskId: "t1" });
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
		});

		it("says so when no output was captured", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue(recoverable);
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ output: null, exitCode: null }) })] });
			});
			await waitFor(() => {
				expect(screen.getByTestId("terminal-launch-failure")).toHaveTextContent("The agent's output was not captured.");
			});
			expect(screen.getByText("The agent exited")).toBeInTheDocument();
		});

		it("shows the failure on the session-ended screen and replaces Resume with Start again, which resumes through the backend", async () => {
			const user = userEvent.setup();
			mockedApi.request.getPtyUrl.mockRejectedValue(new Error("no pty"));
			mockedApi.request.checkWorktreeState.mockResolvedValue("present");
			mockedApi.request.resumeTask.mockResolvedValue("ws://localhost:9999?session=t1");
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ neverStarted: true }) })] });
			});
			await waitFor(() => {
				expect(screen.getByTestId("terminal-launch-failure")).toBeInTheDocument();
			});
			expect(screen.getByText("The agent did not start (exit code 2)")).toBeInTheDocument();
			expect(screen.queryByText("Resume Session")).not.toBeInTheDocument();
			await act(async () => {
				await user.click(screen.getByText("Start again"));
			});
			expect(mockedApi.request.resumeTask).toHaveBeenCalledWith({ taskId: "t1" });
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			await waitFor(() => {
				expect(screen.queryByTestId("terminal-launch-failure")).not.toBeInTheDocument();
			});
		});

		it("offers Start Fresh after a refused Start again, and it restarts without resuming", async () => {
			const user = userEvent.setup();
			const panes = [...recoverable.sessionState.panes, { agentCmd: "claude", sessionId: "extra-saved", agentId: "builtin-claude", configId: "cfg-1" }];
			const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
			mockedApi.request.getPtyUrl.mockResolvedValue({ ...recoverable, sessionState: { panes } });
			mockedApi.request.resumeTask.mockRejectedValue(new Error("Cannot read extra history. Restore access or choose Start fresh for a new conversation."));
			mockedApi.request.restartTask.mockResolvedValue("ws://localhost:9999?session=t1");
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ neverStarted: true }), sessionState: { panes } })] });
			});
			expect(screen.queryByRole("button", { name: "Start Fresh" })).not.toBeInTheDocument();
			await act(async () => {
				await user.click(await screen.findByRole("button", { name: "Start again" }));
			});
			await waitFor(() => expect(errorToast).toHaveBeenCalled());
			await act(async () => {
				await user.click(await screen.findByRole("button", { name: "Start Fresh" }));
			});
			expect(mockedApi.request.restartTask).toHaveBeenCalledWith({ taskId: "t1" });
		});

		it("puts the exit code in the recovery title once, and the block carries no second heading", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue(recoverable);
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ neverStarted: true }) })] });
			});
			await waitFor(() => {
				expect(screen.getAllByText("The agent did not start (exit code 2)")).toHaveLength(1);
			});
			expect(screen.getByText("Its first launch failed before a conversation was created, so there is nothing to resume.")).toBeInTheDocument();
			expect(screen.queryByText("Previous agent session found")).not.toBeInTheDocument();
		});

		it("keeps Resume when the main pane already carries another conversation", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue(recoverable);
			const sessionState = { panes: [{ agentCmd: "claude", sessionId: "later-session", agentId: "builtin-claude", configId: "cfg-1" }] };
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ neverStarted: true }), sessionState })] });
			});
			await waitFor(() => {
				expect(screen.getByTestId("terminal-launch-failure")).toBeInTheDocument();
			});
			expect(screen.getByText("Resume Session")).toBeInTheDocument();
			expect(screen.getByText("Previous agent session found")).toBeInTheDocument();
			expect(screen.queryByText("Start again")).not.toBeInTheDocument();
		});

		it("shows the failure block on the hibernated wake screen too, keeping its buttons", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ ...recoverable, hibernated: true });
			await act(async () => {
				renderTerminal({ tasks: [makeTask({ launchFailure: failure({ neverStarted: true }) })] });
			});
			await waitFor(() => {
				expect(screen.getByTestId("terminal-wake-screen")).toBeInTheDocument();
			});
			expect(screen.getByTestId("terminal-launch-failure")).toBeInTheDocument();
			expect(screen.getByText("Wake and resume agent")).toBeInTheDocument();
			expect(screen.getByText("Wake with a plain shell")).toBeInTheDocument();
		});

		it("stays on the recovery screen after a refused resume, with the reason in a toast and Start Fresh still offered", async () => {
			const user = userEvent.setup();
			const errorToast = vi.spyOn(toast, "error").mockImplementation(() => "test-toast");
			mockedApi.request.getPtyUrl.mockResolvedValue(recoverable);
			mockedApi.request.resumeTask.mockRejectedValue(new Error("Cannot read this task's conversation history (/x: EACCES)."));
			await act(async () => {
				renderTerminal();
			});
			await waitFor(() => {
				expect(screen.getByText("Resume Session")).toBeInTheDocument();
			});
			await act(async () => {
				await user.click(screen.getByText("Resume Session"));
			});
			await waitFor(() => {
				expect(errorToast).toHaveBeenCalledWith("Cannot read this task's conversation history (/x: EACCES).");
			});
			expect(screen.getByTestId("terminal-recovery-screen")).toBeInTheDocument();
			expect(screen.getByText("Start Fresh")).toBeInTheDocument();
		});
	});

	describe("Preparing state", () => {
		it("shows preparing loading view and skips getPtyUrl while task is preparing", async () => {
			const preparingTask = makeTask({
				preparing: true,
				preparingStage: "fetching-origin",
				preparingProgress: 24,
			});

			await act(async () => {
				renderTerminal({ tasks: [preparingTask] });
			});

			await waitFor(() => {
				expect(screen.getByText("Preparing…")).toBeInTheDocument();
			});
			expect(screen.getByText("Fetching origin")).toBeInTheDocument();
			expect(screen.queryByTestId("terminal-view")).not.toBeInTheDocument();
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();
		});

		it("cancels preparation, dispatches the reverted task, and navigates back", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const navigate = vi.fn();
			const preparingTask = makeTask({ preparing: true, preparingStage: "creating-worktree" });
			const revertedTask = makeTask({ status: "todo", preparing: false, worktreePath: null });
			mockedApi.request.cancelTaskPreparation.mockResolvedValue(revertedTask);

			await act(async () => {
				renderTerminal({ tasks: [preparingTask], dispatch, navigate });
			});

			await waitFor(() => {
				expect(screen.getByText("Preparing…")).toBeInTheDocument();
			});

			await act(async () => {
				await user.click(screen.getByText("Cancel"));
			});

			expect(mockedApi.request.cancelTaskPreparation).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: revertedTask });
			expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1", taskView: true });
		});

		it("cancelling preparation returns fullscreen open-mode users to the Kanban board", async () => {
			localStorage.setItem("dev3-task-open-mode", "fullscreen");
			try {
				const user = userEvent.setup();
				const dispatch = vi.fn();
				const navigate = vi.fn();
				const preparingTask = makeTask({ preparing: true, preparingStage: "creating-worktree" });
				const revertedTask = makeTask({ status: "todo", preparing: false, worktreePath: null });
				mockedApi.request.cancelTaskPreparation.mockResolvedValue(revertedTask);

				await act(async () => {
					renderTerminal({ tasks: [preparingTask], dispatch, navigate });
				});

				await waitFor(() => {
					expect(screen.getByText("Preparing…")).toBeInTheDocument();
				});

				await act(async () => {
					await user.click(screen.getByText("Cancel"));
				});

				expect(navigate).toHaveBeenCalledWith({ screen: "project", projectId: "p1" });
			} finally {
				localStorage.removeItem("dev3-task-open-mode");
			}
		});

		it("connects to the PTY once preparing flips to false", async () => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234?session=t1" });
			const navigate = vi.fn();
			const dispatch = vi.fn();

			const { rerender } = render(
				<I18nProvider>
					<TaskTerminal
						projectId="p1"
						taskId="t1"
						tasks={[makeTask({ preparing: true })]}
						projects={[project]}
						navigate={navigate}
						dispatch={dispatch}
					/>
				</I18nProvider>,
			);

			await waitFor(() => {
				expect(screen.getByText("Preparing…")).toBeInTheDocument();
			});
			expect(mockedApi.request.getPtyUrl).not.toHaveBeenCalled();

			await act(async () => {
				rerender(
					<I18nProvider>
						<TaskTerminal
							projectId="p1"
							taskId="t1"
							tasks={[makeTask({ preparing: false })]}
							projects={[project]}
							navigate={navigate}
							dispatch={dispatch}
						/>
					</I18nProvider>,
				);
			});

			await waitFor(() => {
				expect(mockedApi.request.getPtyUrl).toHaveBeenCalledWith({ taskId: "t1" });
				expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
			});
		});
	});

	describe("ExtraKeyBar visibility", () => {
		it("does not show ExtraKeyBar on non-touch desktop browser", async () => {
			setTouchDevice(false);
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234" });

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
			});

			await act(async () => {
				await new Promise((r) => setTimeout(r, 10));
			});

			expect(screen.queryByTestId("extra-key-bar")).not.toBeInTheDocument();
		});

		it("shows ExtraKeyBar on touch device (mobile)", async () => {
			setTouchDevice(true);
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234" });

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
			});

			await act(async () => {
				await new Promise((r) => setTimeout(r, 10));
			});

			await waitFor(() => {
				expect(screen.getByTestId("extra-key-bar")).toBeInTheDocument();
			});
		});

		it("stays hidden on a touchscreen laptop, whose primary pointer is the mouse", async () => {
			setTouchDevice(true);
			setCoarsePointer(false);
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234" });

			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => {
				expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
			});

			await act(async () => {
				await new Promise((r) => setTimeout(r, 10));
			});

			expect(screen.queryByTestId("extra-key-bar")).not.toBeInTheDocument();
		});
	});
	describe("scroll-to-latest button (touch)", () => {
		async function renderTouchTerminal() {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234" });
			await act(async () => { renderTerminal(); });
			await waitFor(() => expect(screen.getByTestId("terminal-view")).toBeInTheDocument());
			await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
		}

		it("appears only while the pane is scrolled into history and jumps back on tap", async () => {
			setTouchDevice(true);
			await renderTouchTerminal();
			expect(screen.queryByTestId("scroll-to-latest")).not.toBeInTheDocument();

			act(() => { terminalViewOnScrolledIntoHistory?.(true); });
			const btn = screen.getByTestId("scroll-to-latest");
			await userEvent.click(btn);
			expect(terminalViewMockHandle.scrollToBottom).toHaveBeenCalledTimes(1);

			act(() => { terminalViewOnScrolledIntoHistory?.(false); });
			expect(screen.queryByTestId("scroll-to-latest")).not.toBeInTheDocument();
		});

		it("never renders on a pointer device — a click on the canvas already leaves copy-mode there", async () => {
			setTouchDevice(false);
			await renderTouchTerminal();
			act(() => { terminalViewOnScrolledIntoHistory?.(true); });
			expect(screen.queryByTestId("scroll-to-latest")).not.toBeInTheDocument();
		});
	});

	// A failed setupScript leaves a live shell in the pane, so nothing else here
	// reads as broken. Which offer the pane may make depends on whether the agent
	// was already running when setup failed — see `setupFailedAgentRunning`.
	describe("setup-failure notice", () => {
		beforeEach(() => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234" });
			mockedApi.request.dismissSetupFailure.mockResolvedValue(undefined);
			mockedApi.request.rerunSetupScript.mockResolvedValue(undefined);
		});

		it("stays hidden while the setup script succeeded", async () => {
			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => expect(screen.getByTestId("terminal-view")).toBeInTheDocument());
			expect(screen.queryByTestId("terminal-setup-failed-card")).not.toBeInTheDocument();
			expect(screen.queryByTestId("terminal-setup-failed-strip")).not.toBeInTheDocument();
		});

		describe("agent never started (blocking / native launch)", () => {
			it("offers the exit code, a setup re-run and the agent as a fallback", async () => {
				await act(async () => {
					renderTerminal({ tasks: [makeTask({ setupFailedExitCode: 127 })] });
				});

				const card = await screen.findByTestId("terminal-setup-failed-card");
				expect(card).toHaveTextContent("127");
				expect(screen.getByRole("button", { name: /re-run setup/i })).toBeInTheDocument();
				expect(screen.getByRole("button", { name: /start agent anyway/i })).toBeInTheDocument();
				// The pane keeps running underneath — the card never replaces the log.
				expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
			});

			// The old card autofocused the session-destroying button, so the next Enter
			// typed into a terminal landed on it.
			it("never autofocuses the destructive button", async () => {
				await act(async () => {
					renderTerminal({ tasks: [makeTask({ setupFailedExitCode: 1 })] });
				});

				await screen.findByTestId("terminal-setup-failed-card");
				expect(screen.getByRole("button", { name: /start agent anyway/i })).not.toHaveFocus();
			});

			it("relaunches the agent without re-running setup", async () => {
				const user = userEvent.setup();
				mockedApi.request.restartTask.mockResolvedValue("ws://localhost:4321?session=t1");

				await act(async () => {
					renderTerminal({ tasks: [makeTask({ setupFailedExitCode: 1 })] });
				});

				await screen.findByTestId("terminal-setup-failed-card");
				await act(async () => {
					await user.click(screen.getByRole("button", { name: /start agent anyway/i }));
				});

				expect(mockedApi.request.restartTask).toHaveBeenCalledWith({ taskId: "t1" });
			});
		});

		describe("agent already running (parallel tmux launch)", () => {
			const runningTask = () => makeTask({ setupFailedExitCode: 1, setupFailedAgentRunning: true });

			// A dialog over a live agent covers the session and swallows keystrokes.
			it("shows a strip instead of a dialog, with no restart offer", async () => {
				await act(async () => {
					renderTerminal({ tasks: [runningTask()] });
				});

				await screen.findByTestId("terminal-setup-failed-strip");
				expect(screen.queryByTestId("terminal-setup-failed-card")).not.toBeInTheDocument();
				expect(screen.queryByRole("button", { name: /start agent anyway/i })).not.toBeInTheDocument();
				expect(screen.getByRole("button", { name: /re-run setup/i })).toBeInTheDocument();
			});

			it("re-runs setup without touching the session", async () => {
				const user = userEvent.setup();

				await act(async () => {
					renderTerminal({ tasks: [runningTask()] });
				});

				await screen.findByTestId("terminal-setup-failed-strip");
				await act(async () => {
					await user.click(screen.getByRole("button", { name: /re-run setup/i }));
				});

				expect(mockedApi.request.rerunSetupScript).toHaveBeenCalledWith({ taskId: "t1" });
				expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			});
		});

		// A local-only dismissal came back every time this component was re-created
		// (key={taskId} on task switch), which read as a popup that cannot be closed.
		it("clears the verdict in the task when dismissed", async () => {
			const user = userEvent.setup();

			await act(async () => {
				renderTerminal({ tasks: [makeTask({ setupFailedExitCode: 1 })] });
			});

			await screen.findByTestId("terminal-setup-failed-card");
			await act(async () => {
				await user.click(screen.getByRole("button", { name: /dismiss/i }));
			});

			expect(screen.queryByTestId("terminal-setup-failed-card")).not.toBeInTheDocument();
			expect(mockedApi.request.dismissSetupFailure).toHaveBeenCalledWith({ taskId: "t1" });
			expect(mockedApi.request.restartTask).not.toHaveBeenCalled();
			expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
		});
	});

	// Cloning finishes before the agent starts, so by the time anyone looks the
	// agent has already run without the file. Nothing else in the pane says so.
	describe("clone-failure notice", () => {
		beforeEach(() => {
			mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://localhost:1234" });
			mockedApi.request.dismissCloneFailures.mockResolvedValue(undefined);
		});

		it("stays hidden when every clone path arrived", async () => {
			await act(async () => {
				renderTerminal();
			});

			await waitFor(() => expect(screen.getByTestId("terminal-view")).toBeInTheDocument());
			expect(screen.queryByTestId("terminal-clone-failed-strip")).not.toBeInTheDocument();
		});

		it("names the failed path and why it failed", async () => {
			await act(async () => {
				renderTerminal({
					tasks: [makeTask({
						cloneFailures: [{ path: ".env", error: "Permission denied (cp -R exited 1)" }],
					})],
				});
			});

			const strip = await screen.findByTestId("terminal-clone-failed-strip");
			expect(strip).toHaveTextContent(".env");
			expect(strip).toHaveTextContent("Permission denied");
			// Read-only news: the pane underneath keeps running.
			expect(screen.getByTestId("terminal-view")).toBeInTheDocument();
		});

		it("stacks under the setup strip when both fired", async () => {
			await act(async () => {
				renderTerminal({
					tasks: [makeTask({
						setupFailedExitCode: 1,
						setupFailedAgentRunning: true,
						cloneFailures: [{ path: ".env", error: "cp -R exited 1" }],
					})],
				});
			});

			await screen.findByTestId("terminal-setup-failed-strip");
			expect(screen.getByTestId("terminal-clone-failed-strip")).toBeInTheDocument();
		});

		it("clears the list in the task when dismissed", async () => {
			const user = userEvent.setup();

			await act(async () => {
				renderTerminal({
					tasks: [makeTask({ cloneFailures: [{ path: ".env", error: "cp -R exited 1" }] })],
				});
			});

			await screen.findByTestId("terminal-clone-failed-strip");
			await act(async () => {
				await user.click(screen.getByRole("button", { name: /dismiss/i }));
			});

			expect(screen.queryByTestId("terminal-clone-failed-strip")).not.toBeInTheDocument();
			expect(mockedApi.request.dismissCloneFailures).toHaveBeenCalledWith({ taskId: "t1" });
		});
	});

	it("leaves the window bar to the workspace on a narrow screen and zooms again only for another window", async () => {
		const width = window.innerWidth;
		Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });
		window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
		mockedApi.request.getPtyUrl.mockResolvedValue({ url: "ws://example" });
		const panes = { taskId: "t1", backend: "tmux", zoomedPaneId: null, panes: [{ paneId: "%1", active: true, label: "a" }, { paneId: "%2", active: false, label: "b" }] } as never;
		mockedApi.request.taskPaneState.mockResolvedValue(panes);
		mockedApi.request.taskPaneAction.mockResolvedValue(panes);
		const actions = () => mockedApi.request.taskPaneAction.mock.calls.length;
		const zooms = () => mockedApi.request.taskPaneAction.mock.calls.filter(([{ action }]) => action.kind === "zoom" && action.mode === "on").length;
		const settle = async () => { for (let round = 0; round < 5; round++) await act(async () => {}); };
		const terminal = (activeWindowId: string) => (
			<I18nProvider>
				<TaskTerminal projectId="p1" taskId="t1" tasks={[makeTask()]} projects={[project]} navigate={vi.fn()} dispatch={vi.fn()} workspaceTabs activeWindowId={activeWindowId} />
			</I18nProvider>
		);
		try {
			const view = render(terminal("@1"));
			await waitFor(() => expect(zooms()).toBe(1));
			await settle();
			expect(actions()).toBe(1);

			const reads = mockedApi.request.taskPaneState.mock.calls.length;
			view.rerender(terminal("@2"));
			await waitFor(() => expect(zooms()).toBe(2));
			await settle();
			expect(mockedApi.request.taskPaneState.mock.calls.length).toBeGreaterThan(reads);
			expect(actions()).toBe(2);

			// Un-zooming stays: the notice a pane action sends is no window switch.
			await act(async () => { await runPaneAction("t1", { kind: "zoom", mode: "off" }); });
			await settle();
			expect(zooms()).toBe(2);
			expect(actions()).toBe(3);
			expect(mockedApi.request.tmuxWindowNavigate).not.toHaveBeenCalled();
		} finally {
			Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
		}
	});
});
