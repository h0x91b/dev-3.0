import { fireEvent, render, screen, act, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import TaskHeader from "../TaskHeader";
import { I18nProvider } from "../../i18n";
import type { Task, Project, BranchStatus, DevServerStatus, Label } from "../../../shared/types";
import type { AppAction, Route } from "../../state";
import type { TaskInlineDiffRequest } from "../task-inline-diff";
import { applyBuiltinPlugins } from "../../plugins/runtime";
import { BUILTIN_TASK_HEADER_PLUGIN } from "../../task-header/builtins";

// The header's bars render the `taskHeader` slot; main.tsx starts its built-ins at boot.
applyBuiltinPlugins([], [BUILTIN_TASK_HEADER_PLUGIN]);

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getNativeTerminalAvailability: vi.fn(async () => ({ tmuxSupported: true })),
			moveTask: vi.fn(),
			addTaskNote: vi.fn(),
			updateTaskNote: vi.fn(),
			deleteTaskNote: vi.fn(),
			getResolvedProject: vi.fn(),
			setTaskPriority: vi.fn(),
			runDevServer: vi.fn(),
			checkDevServer: vi.fn(),
			stopDevServer: vi.fn(),
			restartDevServer: vi.fn(),
			getDevServerStatus: vi.fn(),
			listDev3Runs: vi.fn(),
			getBranchStatus: vi.fn(),
			refreshTaskPrStatus: vi.fn().mockResolvedValue({ outcome: "updated" }),
			prepareMergeCompletionPrompt: vi.fn(),
			dismissMergeCompletionPrompt: vi.fn(),
			setTaskManualCompletion: vi.fn(),
			setTaskCompletionOwner: vi.fn(),
			rebaseTask: vi.fn(),
			resolveTaskRebase: vi.fn(),
			rebaseTaskViaAgent: vi.fn(),
			commitTaskViaAgent: vi.fn(),
			mergeTask: vi.fn(),
			pushTask: vi.fn(),
			createPullRequest: vi.fn(),
			openPullRequest: vi.fn(),
			setTaskAttachedRepo: vi.fn().mockResolvedValue({}),
			renameTask: vi.fn(),
			getPortAllocations: vi.fn().mockResolvedValue([]),
			getGlobalSettings: vi.fn().mockResolvedValue({ defaultAgentId: "builtin-claude", defaultConfigId: "claude-default", taskSortOrder: "oldest-first", updateChannel: "stable" }),
			saveGlobalSettings: vi.fn().mockResolvedValue(undefined),
			getAvailableApps: vi.fn().mockResolvedValue([
				{ id: "finder", name: "Finder", macAppName: "Finder" },
				{ id: "text-mate", name: "TextMate", macAppName: "TextMate" },
			]),
			openInApp: vi.fn().mockResolvedValue(undefined),
			taskPaneState: vi.fn().mockResolvedValue({
				backend: "tmux",
				panes: [],
				activePaneId: null,
				zoomedPaneId: null,
				layout: null,
				layoutPreset: null,
				capabilities: ["split", "zoom", "newWindow"],
			}),
			hibernateTask: vi.fn(),
		},
	},
}));

vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
}));

vi.mock("../../utils/confirmTaskCompletion", () => ({
	confirmTaskCompletion: vi.fn().mockResolvedValue(true),
	completionSkipsGitCheck: vi.fn().mockReturnValue(true),
	unsavedWorkWarning: vi.fn().mockReturnValue(null),
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { offerCompletion } from "../../completion-offers";

vi.mock("../../completion-offers", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../completion-offers")>()),
	offerCompletion: vi.fn().mockResolvedValue(false),
}));
import { toast } from "../../toast";
import { trackEvent } from "../../analytics";
import { confirmTaskCompletion } from "../../utils/confirmTaskCompletion";
import { TASK_CLOSED_EVENT } from "../../utils/moveTaskToStatus";
import { openFolderPicker } from "../../folder-picker";
import { getTaskDock } from "../../task-panels/dock-store";
import { OUTPUT_PANEL_ID } from "../../task-panels/output-panel";

vi.mock("../../folder-picker", () => ({
	openFolderPicker: vi.fn(),
}));

vi.mock("../../confirm", () => ({
	confirm: vi.fn(),
	ConfirmHost: () => null,
}));

vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
	ToastHost: () => null,
}));

const mockedApi = vi.mocked(api, true);
const mockedTrackEvent = vi.mocked(trackEvent);
const mockedConfirmTaskCompletion = vi.mocked(confirmTaskCompletion);

/**
 * Stub window.matchMedia + innerWidth for a given viewport width. The component
 * reads two independent breakpoints (compact at 1600px, narrow at 768px), so the
 * mock must answer each `max-width` query against a real width rather than a
 * single flat boolean — otherwise "compact" and "narrow" can't be distinguished.
 */
function mockViewport(width: number) {
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => {
			const m = query.match(/max-width:\s*(\d+)/);
			const matches = m ? width <= Number(m[1]) : false;
			return {
				matches,
				media: query,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			};
		}),
	});
}

/** Back-compat wrapper: `true` = compact (but not narrow), `false` = roomy desktop. */
function mockMatchMedia(compact: boolean) {
	mockViewport(compact ? 1024 : 1920);
}

// Default to the roomy layout (button text labels visible). happy-dom's default
// viewport (1024px) would otherwise trip the compact breakpoint and hide labels.
beforeEach(() => mockMatchMedia(false));

/** Counts "the user closed this task"; App turns it into the navigation. */
const closed = vi.fn();
beforeEach(() => {
	closed.mockClear();
	window.addEventListener(TASK_CLOSED_EVENT, closed);
});
afterEach(() => window.removeEventListener(TASK_CLOSED_EVENT, closed));

// ---- Fixtures ----

const label1: Label = { id: "lbl1", name: "Bug", color: "#ef4444" };
const label2: Label = { id: "lbl2", name: "Feature", color: "#3b82f6" };

const project: Project = {
	id: "p1",
	name: "Test Project",
	path: "/tmp/test",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	// A remote-backed project always reaches the renderer with this resolved (see
	// resolveProjectConfig). Unset means "no remote", and the panel then names the
	// local base branch instead of inventing `origin/<base>`.
	defaultCompareRef: "origin/main",
	createdAt: "2025-01-01T00:00:00Z",
	labels: [label1, label2],
};

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "t1",
		seq: 42,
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

const defaultBranchStatus: BranchStatus = {
	ahead: 3,
	behind: 0,
	baseUnreachable: false,
	canRebase: true,
	insertions: 0,
	deletions: 0,
	unpushed: 0,
	preservedOutsideBranch: false,
	mergedByContent: false,
	diffFiles: 0,
	diffInsertions: 0,
	diffDeletions: 0,
	diffFileStats: [],
	prNumber: null,
	prUrl: null,
	prState: null,
	mergeCompletionFingerprint: null,
	hasRemote: true,
	remoteIsGitHub: true,
	remoteAhead: 0,
};

const defaultDevServerStatus: DevServerStatus = {
	projectId: "p1",
	taskId: "t1",
	running: true,
	hasDevScript: true,
	worktreePath: "/tmp/wt/t1",
	tmuxSocket: "dev3",
	backend: "tmux",
	taskSessionName: "dev3-t1",
	assignedPorts: [],
	namedPorts: {},
	ports: [],
	configErrors: [],
	servers: [{
		name: "dev",
		title: "Dev Server",
		isDefault: true,
		running: true,
		exitCode: null,
		devSessionName: "dev3-dev-t1",
		viewerPaneId: "%17",
		panePids: [12345],
		namedPorts: {},
		logPath: null,
		devPorts: [],
		publishedPorts: [],
		portConflicts: [],
		extraEnvKeys: [],
		scriptArgs: [],
	}],
};

function renderPanel(
	task: Task,
	opts?: {
		dispatch?: React.Dispatch<AppAction>;
		navigate?: (route: Route) => void;
		project?: Project;
		tasks?: Task[];
		isFullPage?: boolean;
		isTerminalFullscreen?: boolean;
		onToggleTerminalFullscreen?: () => void;
		onOpenInlineDiff?: (request: TaskInlineDiffRequest) => void;
	},
) {
	const dispatch = opts?.dispatch ?? vi.fn();
	const navigate = opts?.navigate ?? vi.fn();
	const usedProject = opts?.project ?? project;
	// Ensure getResolvedProject returns the same project used in this render
	mockedApi.request.getResolvedProject.mockResolvedValue(usedProject);
	return render(
		<I18nProvider>
			<TaskHeader
				task={task}
				project={usedProject}
				dispatch={dispatch}
				navigate={navigate}
				tasks={opts?.tasks}
				isFullPage={opts?.isFullPage}
				isTerminalFullscreen={opts?.isTerminalFullscreen}
				onToggleTerminalFullscreen={opts?.onToggleTerminalFullscreen}
				onOpenInlineDiff={opts?.onOpenInlineDiff}
			/>
		</I18nProvider>,
	);
}

describe("TaskHeader", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers({ shouldAdvanceTime: true });
		localStorage.clear();
		// Default: getBranchStatus resolves immediately
		mockedApi.request.getBranchStatus.mockResolvedValue(defaultBranchStatus);
		mockedApi.request.prepareMergeCompletionPrompt.mockResolvedValue({
			shouldPrompt: true,
			fingerprint: "v1:dev3/task-t1:abc123",
		});
		mockedApi.request.dismissMergeCompletionPrompt.mockResolvedValue(makeTask());
		mockedApi.request.setTaskManualCompletion.mockResolvedValue(makeTask({ manualCompletion: true }));
		// Default: the user approves. Merge (with a remote) and a diverged Push both
		// go through `confirm` now, and an unset mock resolves undefined — which
		// silently CANCELS, making every one of those tests fail for the wrong reason.
		// The tests that care about the refusal set it to false themselves.
		vi.mocked(confirm).mockResolvedValue(true);
		// Default: getResolvedProject returns the project as-is
		mockedApi.request.getResolvedProject.mockResolvedValue(project);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe("status dropdown", () => {
		it("opens the allowed transitions on click and moves the task to the picked status", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const dispatch = vi.fn();
			const task = makeTask({ status: "in-progress" });
			const updatedTask = { ...task, status: "user-questions" as const };
			mockedApi.request.moveTask.mockResolvedValue(updatedTask);

			await act(async () => {
				renderPanel(task, { dispatch });
			});

			await user.click(screen.getByText("Agent is Working"));

			// in-progress can go to all other statuses
			expect(screen.getByText("To Do")).toBeInTheDocument();
			expect(screen.getByText("Completed")).toBeInTheDocument();
			expect(screen.getByText("Cancelled")).toBeInTheDocument();
			await user.click(screen.getByText("Has Questions"));

			expect(mockedApi.request.moveTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				newStatus: "user-questions",
				clientPlayedSound: true,
			});
			expect(dispatch).toHaveBeenCalledWith({
				type: "updateTask",
				task: updatedTask,
			});
			expect(mockedTrackEvent).toHaveBeenCalledWith("task_moved", {
				from_status: "in-progress",
				to_status: "user-questions",
				agent_name: "unknown",
			});
		});

		it("announces the close on completed and stamps movedAt via the fast-path", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const dispatch = vi.fn();
			const navigate = vi.fn();
			const task = makeTask({ status: "in-progress" });
			mockedApi.request.moveTask.mockResolvedValue({ ...task, status: "completed" });

			await act(async () => {
				renderPanel(task, { dispatch, navigate });
			});

			await user.click(screen.getByText("Agent is Working"));
			await user.click(screen.getByText("Completed"));

			expect(closed).toHaveBeenCalledTimes(1);
			expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
				type: "updateTask",
				task: expect.objectContaining({ status: "completed", worktreePath: null, branchName: null }),
			}));
			const dispatchedTask = dispatch.mock.calls.find(
				(c: unknown[]) => (c[0] as AppAction).type === "updateTask",
			)?.[0] as { type: string; task: Task } | undefined;
			expect(typeof dispatchedTask!.task.movedAt).toBe("string");
			// movedAt should be a recent ISO timestamp
			expect(new Date(dispatchedTask!.task.movedAt!).getTime()).toBeGreaterThan(Date.now() - 5000);
		});

		it("asks for confirmation before completing active task", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedConfirmTaskCompletion.mockResolvedValue(false);
			const task = makeTask({ status: "in-progress" });

			await act(async () => {
				renderPanel(task);
			});

			await user.click(screen.getByText("Agent is Working"));
			await user.click(screen.getByText("Completed"));

			expect(mockedConfirmTaskCompletion).toHaveBeenCalledWith(
				task,
				project,
				"completed",
				expect.any(Function),
				expect.any(Function),
				expect.objectContaining({ alwaysConfirm: false }),
			);
			// Move was blocked
			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		});
	});

	describe("notes", () => {
		it("adds and deletes notes through the RPCs and dispatches the result", async () => {
			localStorage.setItem("dev3-panel-collapsed", "false");
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const dispatch = vi.fn();
			const task = makeTask({
				notes: [
					{ id: "n1", content: "Delete me", source: "user", createdAt: "2025-06-15T10:00:00Z", updatedAt: "2025-06-15T10:00:00Z" },
				],
			});
			const added = { ...task, notes: [...task.notes!, { id: "n-new", content: "", source: "user" as const, createdAt: "2025-06-15T12:00:00Z", updatedAt: "2025-06-15T12:00:00Z" }] };
			const deleted = { ...task, notes: [] };
			mockedApi.request.addTaskNote.mockResolvedValue(added);
			mockedApi.request.deleteTaskNote.mockResolvedValue(deleted);

			await act(async () => {
				renderPanel(task, { dispatch });
			});

			await user.click(screen.getByText("+ Add Note"));
			expect(mockedApi.request.addTaskNote).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				content: "",
				source: "user",
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: added });

			await user.click(screen.getByTitle("Delete note"));
			expect(mockedApi.request.deleteTaskNote).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				noteId: "n1",
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: deleted });
		});
	});

	describe("dev server button", () => {
		it("renders a neutral play state while stopped and calls runDevServer on click", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.checkDevServer.mockResolvedValue({ running: false });
			mockedApi.request.runDevServer.mockResolvedValue(defaultDevServerStatus);

			await act(async () => {
				renderPanel(makeTask(), { project: { ...project, devScript: "bun run dev" } });
			});

			const buttons = screen.getAllByText("Dev Server");
			const btn = buttons[0].closest("button")!;
			expect(btn).not.toBeDisabled();
			await waitFor(() => expect(btn.className).toContain("text-fg-2"));
			expect(btn.className).not.toContain("text-success");
			// play affordance, not a pulsing dot
			expect(btn.querySelector(".animate-pulse")).toBeNull();

			await user.click(btn);

			expect(mockedApi.request.checkDevServer).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				opId: expect.stringMatching(/^[0-9a-f]{8}$/),
			});
			// opId is the renderer-minted correlation id the handler echoes (seq 1407).
			expect(mockedApi.request.runDevServer).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				opId: expect.stringMatching(/^[0-9a-f]{8}$/),
				focus: true,
			});
		});

		it("restarts dev server via restartDevServer (stop → delay → start)", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.checkDevServer.mockResolvedValue({ running: true });
			mockedApi.request.restartDevServer.mockResolvedValue(defaultDevServerStatus);

			await act(async () => {
				renderPanel(makeTask(), { project: { ...project, devScript: "bun run dev" } });
			});

			const buttons = screen.getAllByText("Dev Server");
			await user.click(buttons[0].closest("button")!);
			await waitFor(() => expect(screen.getByText("Restart")).toBeInTheDocument());

			await user.click(screen.getByText("Restart"));

			await waitFor(() => expect(mockedApi.request.restartDevServer).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				focus: true,
			}));
			expect(mockedApi.request.runDevServer).not.toHaveBeenCalled();
		});

		it("stops dev server from running menu", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.checkDevServer.mockResolvedValue({ running: true });
			mockedApi.request.stopDevServer.mockResolvedValue({
				...defaultDevServerStatus,
				running: false,
				servers: [{ ...defaultDevServerStatus.servers[0], running: false, viewerPaneId: null, panePids: [] }],
			});

			await act(async () => {
				renderPanel(makeTask(), { project: { ...project, devScript: "bun run dev" } });
			});

			const buttons = screen.getAllByText("Dev Server");
			await user.click(buttons[0].closest("button")!);
			await waitFor(() => expect(screen.getByText("Stop")).toBeInTheDocument());

			await user.click(screen.getByText("Stop"));

			await waitFor(() => expect(mockedApi.request.stopDevServer).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				opId: expect.stringMatching(/^[0-9a-f]{8}$/),
			}));
		});
	});

	// A project with several declared servers cannot answer one click with one
	// action — which server would it start? The list is the control, and the
	// toolbar still carries exactly one button.
	describe("dev server list for several declared servers", () => {
		const multiProject = {
			...project,
			devScript: "bun run dev",
			devServers: { api: { script: "bun run api" } },
		};
		const multiStatus = {
			...defaultDevServerStatus,
			running: true,
			servers: [
				{ ...defaultDevServerStatus.servers[0], name: "dev", isDefault: true, running: false },
				{
					...defaultDevServerStatus.servers[0],
					name: "api",
					title: "API",
					isDefault: false,
					running: true,
					devPorts: [{ port: 55930, pid: 900, processName: "bun" }],
				},
			],
		};

		async function openList(user: ReturnType<typeof userEvent.setup>) {
			mockedApi.request.checkDevServer.mockResolvedValue({ running: false });
			mockedApi.request.getDevServerStatus.mockResolvedValue(multiStatus);
			mockedApi.request.runDevServer.mockResolvedValue(multiStatus);
			await act(async () => {
				renderPanel(makeTask(), { project: multiProject });
			});
			const trigger = screen.getAllByText("Dev Server")[0].closest("button")!;
			await user.click(trigger);
			const list = await screen.findByTestId("dev-server-list");
			await waitFor(() => expect(screen.getByTestId("dev-server-row-api").textContent).toContain("Stop"));
			return { trigger, list };
		}

		it("Start all and a named Restart are user actions: both ask for focus, Stop does not; Stop all stops every server", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.restartDevServer.mockResolvedValue(multiStatus);
			mockedApi.request.stopDevServer.mockResolvedValue(multiStatus);
			const { list } = await openList(user);

			await user.click(within(list).getByText("Start all"));
			expect(mockedApi.request.runDevServer).toHaveBeenCalledWith(expect.objectContaining({ all: true, focus: true }));

			await user.click(within(screen.getByTestId("dev-server-row-api")).getByText("Restart"));
			expect(mockedApi.request.restartDevServer).toHaveBeenCalledWith(expect.objectContaining({ server: "api", focus: true }));

			await user.click(within(screen.getByTestId("dev-server-row-api")).getByText("Stop"));
			expect(mockedApi.request.stopDevServer.mock.calls[0][0]).not.toHaveProperty("focus");

			// Stop all takes down every server in one action.
			await user.click(within(list).getByText("Stop all"));
			expect(mockedApi.request.stopDevServer).toHaveBeenLastCalledWith(expect.objectContaining({ all: true }));
			expect(mockedApi.request.stopDevServer).not.toHaveBeenCalledWith(expect.objectContaining({ server: "dev" }));
		});

		it("a dev3 task opens each server's own output, also of one that has ended, and never starts it for that", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.checkDevServer.mockResolvedValue({ running: true });
			mockedApi.request.getDevServerStatus.mockResolvedValue(multiStatus);
			const ended = { running: false, exitCode: 1, stopped: false, startedAt: "2026-12-28T00:00:00Z", restarted: false, logPath: "/x.log" };
			mockedApi.request.listDev3Runs.mockResolvedValue([{ ...ended, kind: "dev-server", name: "dev" }, { ...ended, kind: "script", name: "api" }]);
			await act(async () => {
				renderPanel(makeTask({ agentId: "builtin-dev3", configId: "dev3-never-ask" }), { project: multiProject });
			});
			await user.click(screen.getAllByText("Dev Server")[0].closest("button")!);

			await user.click(await screen.findByTestId("dev-server-output-dev"));
			expect(getTaskDock("t1").recent[0]).toBe(OUTPUT_PANEL_ID);
			// No dock on this screen: the answer names the server whose log to read.
			expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("dev-server logs dev`"), { taskId: "t1" });
			expect(mockedApi.request.runDevServer).not.toHaveBeenCalled();
			// A script of the same name is not the server's output.
			expect(screen.queryByTestId("dev-server-output-api")).toBeNull();
		});
	});

	describe("git action buttons", () => {
		// Default status: 3 ahead, 0 behind, a GitHub remote, nothing diverged, no PR.
		it("shows the git buttons for an active task: rebase off, push/PR live, plain Push, Create PR; push alerts on failure, then calls pushTask", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.pushTask
				.mockRejectedValueOnce(new Error("no remote"))
				.mockResolvedValue(undefined);
			await act(async () => {
				renderPanel(makeTask());
			});

			// The standalone Diff button is gone: the two counters are the diff entry points.
			expect(screen.queryAllByText("Diff")).toHaveLength(0);
			expect(screen.queryByText("Unpushed")).not.toBeInTheDocument();
			expect(screen.getAllByText("Merge").length).toBeGreaterThanOrEqual(1);
			// Not behind: rebase is disabled on every copy.
			for (const btn of screen.getAllByText("Rebase")) {
				expect(btn.closest("button")).toBeDisabled();
			}
			// A remote and nothing diverged: plain Push and PR are live.
			expect(screen.queryAllByText("Force push")).toHaveLength(0);
			expect(screen.getAllByText("Push")[0].closest("button")!).not.toBeDisabled();
			expect(screen.getAllByText("PR")[0].closest("button")!).not.toBeDisabled();
			expect(screen.queryByText("Open PR")).not.toBeInTheDocument();
			// No confirmation for a push that did not diverge; a failed push alerts.
			const enabledPush = () => screen.getAllByText("Push").find(b => !b.closest("button")!.disabled)!;
			await user.click(enabledPush().closest("button")!);
			await waitFor(() => expect(toast.error).toHaveBeenCalled());
			await user.click(enabledPush().closest("button")!);
			await waitFor(() => expect(mockedApi.request.pushTask).toHaveBeenCalledTimes(2));

			expect(mockedApi.request.pushTask).toHaveBeenLastCalledWith({
				taskId: "t1",
				projectId: "p1",
			});
			expect(vi.mocked(confirm)).not.toHaveBeenCalled();
		});

		// A foreign-code task exists to READ commits the local user did not write. A
		// disabled Push there still invites a click and an explanation; the three
		// write actions are gone instead.
		it("removes push, PR and merge for a foreign-code task", async () => {
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				ahead: 3,
				hasRemote: true,
			});

			await act(async () => {
				renderPanel(makeTask({ foreignCode: true }));
			});

			for (const label of ["Push", "Force push", "PR", "Auto PR", "Merge"]) {
				expect(screen.queryAllByText(label)).toHaveLength(0);
			}
			// Read-only git stays: the diff counter and the rebase both serve the review.
			expect(screen.getByText("3 commits ahead")).toBeInTheDocument();
			expect(screen.getAllByText("Rebase").length).toBeGreaterThan(0);
		});

		it("rebases with no pane: a failure opens the rebase popup, Try again succeeds silently and closes it", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				behind: 2,
				canRebase: true,
			});
			mockedApi.request.rebaseTask
				.mockRejectedValueOnce(new Error("Cannot rebase: origin/main does not exist in this repository"))
				.mockResolvedValue({ kind: "rebased" });

			await act(async () => {
				renderPanel(makeTask());
			});

			const enabledRebase = () => screen.getAllByText("Rebase").find(b => !b.closest("button")!.disabled);
			await user.click(enabledRebase()!.closest("button")!);
			const dialog = await screen.findByRole("dialog", { name: "Couldn't rebase" });
			expect(within(dialog).getByTestId("task-rebase-output")).toHaveTextContent("does not exist in this repository");
			expect(toast.error).not.toHaveBeenCalled();

			await user.click(within(dialog).getByTestId("task-rebase-retry"));
			await waitFor(() => expect(mockedApi.request.rebaseTask).toHaveBeenCalledTimes(2));
			await waitFor(() => expect(screen.queryByRole("dialog", { name: "Couldn't rebase" })).not.toBeInTheDocument());
			expect(toast.error).not.toHaveBeenCalled();
			expect(toast.success).not.toHaveBeenCalled();
			expect(mockedApi.request.rebaseTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				compareRef: "origin/main",
			});
		});

		it("a rebase paused on conflicts shows its files; Continue sends that exact pause back", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({ ...defaultBranchStatus, behind: 2, canRebase: true });
			mockedApi.request.rebaseTask.mockResolvedValue({
				kind: "paused", pausedRebase: "token-1", conflictedFiles: ["src/app.ts"], output: "CONFLICT (content): Merge conflict in src/app.ts", alreadyPaused: false,
			});
			mockedApi.request.resolveTaskRebase.mockResolvedValue({ kind: "rebased" });

			await act(async () => {
				renderPanel(makeTask());
			});
			const enabledRebase = () => screen.getAllByText("Rebase").find(b => !b.closest("button")!.disabled);
			await user.click(enabledRebase()!.closest("button")!);

			const dialog = await screen.findByRole("dialog", { name: "Rebase paused on conflicts" });
			expect(within(dialog).getByTestId("task-rebase-conflicts")).toHaveTextContent("src/app.ts");
			await user.click(within(dialog).getByTestId("task-rebase-continue"));
			await waitFor(() => expect(mockedApi.request.resolveTaskRebase).toHaveBeenCalledWith({
				taskId: "t1", projectId: "p1", action: "continue", pausedRebase: "token-1",
			}));
			await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
		});

		it("asks before merging into a pushed base: declined does nothing, a failure alerts, confirmed calls mergeTask", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				ahead: 2,
				behind: 0,
			});
			mockedApi.request.mergeTask
				.mockRejectedValueOnce(new Error("merge error"))
				.mockResolvedValue(undefined);
			// With a remote, Merge squashes AND pushes the base branch — that crosses
			// review and CI, so it must not happen on a bare click.
			vi.mocked(confirm).mockResolvedValueOnce(false);

			await act(async () => {
				renderPanel(makeTask());
			});

			const mergeButtons = screen.getAllByText("Merge");
			const enabledBtn = mergeButtons.find(b => !b.closest("button")!.disabled);
			expect(enabledBtn).toBeTruthy();
			await user.click(enabledBtn!.closest("button")!);
			await waitFor(() => expect(vi.mocked(confirm)).toHaveBeenCalledTimes(1));
			expect(mockedApi.request.mergeTask).not.toHaveBeenCalled();

			// Confirmed but the merge fails: an alert.
			await user.click(enabledBtn!.closest("button")!);
			await waitFor(() => expect(toast.error).toHaveBeenCalled());

			await user.click(screen.getAllByText("Merge").find(b => !b.closest("button")!.disabled)!.closest("button")!);
			await waitFor(() => expect(mockedApi.request.mergeTask).toHaveBeenCalledTimes(2));

			expect(mockedApi.request.mergeTask).toHaveBeenLastCalledWith({
				taskId: "t1",
				projectId: "p1",
				// The ref the git bar measured against travels with the click, so the
				// server's rebase guard cannot check a different one.
				compareRef: "origin/main",
				expectRoute: "local-squash",
			});
		});

		/**
		 * The defect: with a PR open, Merge squashed into the local base and pushed it,
		 * bypassing the PR's own review and CI. An open PR makes the button say what it
		 * will do — "Merge PR" — and send the route it promised.
		 */
		it("merges the pull request when the branch has one open", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				ahead: 2,
				// Behind the base does NOT disable this route: mergeability is GitHub's
				// call, not a reason to demand a local rebase first.
				behind: 4,
				prNumber: 1475,
				prUrl: "https://github.com/h0x91b/dev-3.0/pull/1475",
			});
			mockedApi.request.mergeTask.mockResolvedValue(undefined);
			vi.mocked(confirm).mockResolvedValueOnce(false);

			await act(async () => {
				renderPanel(makeTask());
			});

			const merge = screen.getAllByText("Merge PR").find((b) => !b.closest("button")!.disabled)!;
			expect(merge).toBeTruthy();
			// Declined: nothing merges.
			await user.click(merge.closest("button")!);
			await waitFor(() => expect(vi.mocked(confirm)).toHaveBeenCalledTimes(1));
			expect(mockedApi.request.mergeTask).not.toHaveBeenCalled();

			await user.click(merge.closest("button")!);

			await waitFor(() => expect(mockedApi.request.mergeTask).toHaveBeenCalledWith({
				taskId: "t1",
				compareRef: "origin/main",
				projectId: "p1",
				expectRoute: "pull-request",
			}));
			// Confirmed, but not as a destructive act — GitHub still gates the landing.
			expect(vi.mocked(confirm)).toHaveBeenCalledWith(expect.not.objectContaining({ danger: true }));
		});

		it("does not show the previous task's branch status while switching to another task", async () => {
			const view = renderPanel(makeTask({ id: "t1" }));
			await waitFor(() => {
				expect(screen.getByText("3 commits ahead")).toBeInTheDocument();
			});

			// New task's status never resolves — the panel must clear the stale
			// badge and show the loading state instead of the old task's data.
			mockedApi.request.getBranchStatus.mockImplementation(() => new Promise(() => {}));

			await act(async () => {
				view.rerender(
					<I18nProvider>
						<TaskHeader
							task={makeTask({ id: "t2", branchName: "dev3/task-t2" })}
							project={project}
							dispatch={vi.fn()}
							navigate={vi.fn()}
						/>
					</I18nProvider>,
				);
			});

			expect(screen.queryByText("3 commits ahead")).not.toBeInTheDocument();
		});

		// With a remote, Merge squashes AND pushes the base branch — that crosses
		// review and CI, so it must not happen on a bare click.
		// The rebase-then-push case: origin/<branch> holds commits HEAD does not, so
		// a plain push is refused as non-fast-forward. The label has to say so before
		// the click, because the backend escalates to a leased force push.
		it("renames Push to Force push when the branch diverged, and confirms before it (declined: nothing)", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				ahead: 1,
				hasRemote: true,
				remoteAhead: 2,
			});
			vi.mocked(confirm).mockResolvedValue(false);

			await act(async () => {
				renderPanel(makeTask());
			});

			expect(screen.queryAllByText("Push")).toHaveLength(0);
			const push = screen.getAllByText("Force push").find((b) => !b.closest("button")!.disabled)!;
			await user.click(push.closest("button")!);

			await waitFor(() => expect(vi.mocked(confirm)).toHaveBeenCalled());
			expect(mockedApi.request.pushTask).not.toHaveBeenCalled();
		});

		it("calls createPullRequest when Create PR is clicked (no existing PR)", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				ahead: 3,
				unpushed: 0,
				prNumber: null,
			});
			mockedApi.request.createPullRequest.mockResolvedValue({ delivery: { status: "delivered" } });

			await act(async () => {
				renderPanel(makeTask());
			});

			const createPRButtons = screen.getAllByText("PR");
			const enabledBtn = createPRButtons.find(b => !b.closest("button")!.disabled);
			expect(enabledBtn).toBeTruthy();
			await user.click(enabledBtn!.closest("button")!);

			expect(mockedApi.request.createPullRequest).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				autoMerge: false,
			});
		});

		it("calls createPullRequest with autoMerge when 'PR + auto-merge' is clicked", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				ahead: 3,
				unpushed: 0,
				prNumber: null,
			});
			mockedApi.request.createPullRequest.mockResolvedValue({ delivery: { status: "delivered" } });

			await act(async () => {
				renderPanel(makeTask());
			});

			const autoMergeButtons = screen.getAllByText("Auto PR");
			const enabledBtn = autoMergeButtons.find(b => !b.closest("button")!.disabled);
			expect(enabledBtn).toBeTruthy();
			await user.click(enabledBtn!.closest("button")!);

			expect(mockedApi.request.createPullRequest).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				autoMerge: true,
			});
		});
	});

	describe("post-merge auto-complete", () => {
		// The chip opens a menu; a click on it alone must never change the owner.
		async function chooseOwner(task: Task, option: RegExp, opts: Parameters<typeof renderPanel>[1] = {}) {
			await act(async () => {
				renderPanel(task, opts);
			});
			await act(async () => {
				fireEvent.click(screen.getAllByTestId("task-completion-owner")[0]);
			});
			expect(mockedApi.request.setTaskCompletionOwner).not.toHaveBeenCalled();
			await act(async () => {
				fireEvent.click(screen.getByRole("menuitemradio", { name: option }));
			});
		}

		it("hands completion to the agent only after a danger confirmation; a cancel grants nothing", async () => {
			vi.mocked(confirm).mockResolvedValueOnce(false as never).mockResolvedValue(true as never);
			mockedApi.request.setTaskCompletionOwner.mockResolvedValue(makeTask({ selfCompletion: true }));

			await chooseOwner(makeTask({ manualCompletion: true }), /Agent completes it/);
			expect(mockedApi.request.setTaskCompletionOwner).not.toHaveBeenCalled();
			await act(async () => {
				fireEvent.click(screen.getAllByTestId("task-completion-owner")[0]);
			});
			await act(async () => {
				fireEvent.click(screen.getByRole("menuitemradio", { name: /Agent completes it/ }));
			});

			expect(vi.mocked(confirm)).toHaveBeenCalledWith(expect.objectContaining({ danger: true, confirmLabel: "Let the agent complete it" }));
			expect(mockedApi.request.setTaskCompletionOwner).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", owner: "agent" });
		});

		it("completes the task when the offer is answered after the task view closed", async () => {
			const dispatch = vi.fn();
			const task = makeTask({ status: "review-by-colleague" });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				mergedByContent: true,
			});
			let answer!: (value: boolean) => void;
			vi.mocked(offerCompletion).mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
			mockedApi.request.moveTask.mockResolvedValue({ ...task, status: "completed" });

			let unmount!: () => void;
			await act(async () => {
				({ unmount } = renderPanel(task, { dispatch }));
			});
			await waitFor(() => expect(vi.mocked(offerCompletion)).toHaveBeenCalled());
			// The user left for another screen and answered there (the dialog, the Ready to complete list).
			unmount();
			await act(async () => { answer(true); });

			await waitFor(() => expect(mockedApi.request.moveTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", newStatus: "completed" })));
		});

		it("does not offer auto-complete while the worktree has uncommitted changes", async () => {
			const dispatch = vi.fn();
			const navigate = vi.fn();
			const task = makeTask({ status: "review-by-user" });
			mockedApi.request.getBranchStatus.mockResolvedValue({
				...defaultBranchStatus,
				mergedByContent: true,
				insertions: 5,
				deletions: 2,
				mergeCompletionFingerprint: "v1:dev3/task-t1:abc123",
			});
			vi.mocked(offerCompletion).mockResolvedValue(true);

			await act(async () => {
				renderPanel(task, { dispatch, navigate });
			});

			await waitFor(() => {
				expect(mockedApi.request.getBranchStatus).toHaveBeenCalled();
			});
			expect(mockedApi.request.prepareMergeCompletionPrompt).not.toHaveBeenCalled();
			expect(vi.mocked(offerCompletion)).not.toHaveBeenCalled();
		});
	});

	describe("inline rename", () => {
		beforeEach(() => {
			localStorage.setItem("dev3-panel-collapsed", "false");
		});

		it("saves new title on Enter", async () => {
			const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
			const dispatch = vi.fn();
			const updatedTask = makeTask({ title: "My task", customTitle: "New name" });
			mockedApi.request.renameTask.mockResolvedValue(updatedTask);

			await act(async () => {
				renderPanel(makeTask({ title: "My task" }), { dispatch });
			});
			await user.click(screen.getByTitle("Edit title"));
			const input = screen.getByDisplayValue("My task");
			await user.clear(input);
			await user.type(input, "New name{Enter}");

			await waitFor(() => {
				expect(mockedApi.request.renameTask).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					customTitle: "New name",
				});
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updatedTask });
			expect(mockedTrackEvent).toHaveBeenCalledWith("task_renamed");
		});
	});
});

describe("TaskHeader — virtual (Operations) tasks", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.getBranchStatus.mockResolvedValue(defaultBranchStatus);
		mockedApi.request.getResolvedProject.mockResolvedValue(project);
	});

	const vproject: Project = { ...project, kind: "virtual", path: "/tmp/.dev3.0/ops/operations" };

	describe("attaching a git repository", () => {
		const opsTask = (overrides: Partial<Task> = {}) =>
			makeTask({ status: "in-progress", worktreePath: "/tmp/.dev3.0/ops/operations/t1/work", ...overrides });

		it("offers Attach repository on an active task and attaches the picked folder", async () => {
			vi.mocked(openFolderPicker).mockResolvedValue("/Users/me/repo");
			await act(async () => {
				renderPanel(opsTask(), { project: vproject });
			});
			await act(async () => {
				fireEvent.click(screen.getByRole("button", { name: "Attach repository" }));
			});
			expect(openFolderPicker).toHaveBeenCalledWith({ initialPath: "/tmp/.dev3.0/ops/operations/t1/work" });
			expect(mockedApi.request.setTaskAttachedRepo).toHaveBeenCalledWith({
				taskId: "t1", projectId: vproject.id, path: "/Users/me/repo",
			});
		});
	});
});

describe("hibernate button", () => {
	const mockedConfirm = vi.mocked(confirm);

	// This block sits outside the top-level describe that owns the shared
	// clearAllMocks, so call history has to be reset here.
	beforeEach(() => {
		mockedConfirm.mockClear();
		mockedApi.request.hibernateTask.mockClear();
	});

	it("hibernates once confirmed", async () => {
		mockedConfirm.mockResolvedValue(true);
		const task = makeTask();
		mockedApi.request.hibernateTask.mockResolvedValue({
			task: { ...task, hibernated: true },
			freedRssBytes: null,
		});
		let view!: ReturnType<typeof renderPanel>;
		await act(async () => {
			view = renderPanel(task);
		});

		await act(async () => {
			fireEvent.click(view.getAllByTestId("task-hibernate-button")[0]);
		});

		expect(mockedApi.request.hibernateTask).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
	});

	it("warns about the extra agents when the task runs more than one pane, and does nothing when declined", async () => {
		mockedConfirm.mockResolvedValue(false);
		let view!: ReturnType<typeof renderPanel>;
		await act(async () => {
			view = renderPanel(makeTask({
				sessionState: {
					panes: [
						{ agentCmd: "claude", sessionId: "s1", agentId: null, configId: null },
						{ agentCmd: "claude", sessionId: "s2", agentId: null, configId: null },
					],
				},
			}));
		});

		await act(async () => {
			fireEvent.click(view.getAllByTestId("task-hibernate-button")[0]);
		});

		expect(mockedConfirm.mock.calls[0][0].message).toContain("2 agents");
		// Declined: nothing hibernates.
		expect(mockedApi.request.hibernateTask).not.toHaveBeenCalled();
	});
});
