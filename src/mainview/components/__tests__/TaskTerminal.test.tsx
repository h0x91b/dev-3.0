import { render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskTerminal from "../TaskTerminal";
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
let terminalViewOnSessionUnknown: (() => Promise<boolean>) | undefined;

vi.mock("../../TerminalView", () => ({
	default: ({ ptyUrl, onReady, onSessionUnknown }: { ptyUrl: string; onReady?: (h: unknown) => void; onScrolledIntoHistory?: (v: boolean) => void; onSessionUnknown?: () => Promise<boolean> }) => {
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

import { api } from "../../rpc";
import { trackEvent } from "../../analytics";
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
	});

	describe("Session recovery prompt", () => {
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
	});

	// A restarted server forgets a session the open view was streaming; TerminalView
	// asks the owner to register it again before reconnecting.
	describe("Forgotten session after a server restart", () => {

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
	});

	describe("A terminal a chat took over", () => {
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
	});

	describe("Launch failure", () => {
		const recoverable = {
			recoverable: true as const,
			sessionState: { panes: [{ agentCmd: "claude", sessionId: "sid-1", agentId: "builtin-claude", configId: "cfg-1" }] },
		};
		const failure = (overrides?: Partial<NonNullable<Task["launchFailure"]>>) => ({
			exitCode: 2, at: "2026-11-19T10:00:00Z", output: "wrapper: cannot reach the login server", neverStarted: false, sessionId: "sid-1", ...overrides,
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
	});

	describe("Preparing state", () => {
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

		describe("agent never started (blocking / native launch)", () => {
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
	});
});
