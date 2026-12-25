import { render, screen, waitFor, within } from "@testing-library/react";
import { plainTaskLinks } from "../TaskSeqLink";
import userEvent from "@testing-library/user-event";
import type { DependencySummary } from "../../../shared/task-dependencies";
import TaskCard from "../TaskCard";
import { I18nProvider } from "../../i18n";
import type { CodingAgent, DevServerSummary, Label, PortInfo, Project, Task, TaskPRBadgeInfo, TaskStatus } from "../../../shared/types";
import { getPreparingStageProgress } from "../../../shared/types";
import { startBranchMissingMessage } from "../../../shared/preparation-failure";
import type { AppAction, Route } from "../../state";

/**
 * The lifecycle rail is the status control. Its first button carries the full
 * column label as its accessible name; the rail only *prints* a short uppercase
 * form, so tests must not look the trigger up by the full label text.
 */
function statusTrigger(): HTMLElement {
	return within(screen.getByTestId("task-card-rail")).getAllByRole("button")[0];
}

vi.mock("../../rpc", () => ({
	api: {
		request: {
			moveTask: vi.fn(),
			cancelTaskPreparation: vi.fn(),
			moveTaskToCustomColumn: vi.fn(),
			deleteTask: vi.fn(),
			setTaskLabels: vi.fn(),
			toggleTaskWatch: vi.fn(),
			getTerminalPreview: vi.fn(),
			getAvailableApps: vi.fn().mockResolvedValue([
				{ id: "finder", name: "Finder", macAppName: "Finder" },
				{ id: "vscode", name: "VS Code", macAppName: "Visual Studio Code" },
			]),
			openInApp: vi.fn().mockResolvedValue(undefined),
			cancelScheduledMessage: vi.fn().mockResolvedValue({ id: "t1", scheduledMessages: [] }),
			sendScheduledMessageNow: vi.fn().mockResolvedValue({ id: "t1", scheduledMessages: [] }),
			stopDevServer: vi.fn().mockResolvedValue({}),
			cancelScheduledLaunch: vi.fn(),
			resolveTaskPrRef: vi.fn(),
			startScheduledLaunchNow: vi.fn(),
			startTaskLaunchAfterNow: vi.fn(),
			clearTaskLaunchAfter: vi.fn(),
			setTaskStartBranch: vi.fn(),
			setTaskLaunchAfterPreApproved: vi.fn(),
			refreshTaskPrStatus: vi.fn().mockResolvedValue(undefined),
			getAgentRateLimits: vi.fn().mockResolvedValue({ snapshots: [], sessions: [], generatedAt: 0 }),
		},
	},
}));

vi.mock("../../analytics", () => ({
	trackEvent: vi.fn(),
	agentNameFromId: vi.fn(() => "unknown"),
}));

vi.mock("../../utils/confirmTaskCompletion", () => ({
	confirmTaskCompletion: vi.fn().mockResolvedValue(true),
}));

vi.mock("../../utils/ansi-to-html", () => ({
	ansiToHtml: vi.fn((s: string) => s),
}));

vi.mock("../TaskDetailModal", () => ({
	// Mirror the real modal's root onClick stopPropagation (TaskDetailModal.tsx)
	// so clicks inside it don't bubble (via the React portal) back to the card.
	default: ({ onClose }: { onClose: () => void }) => (
		<div data-testid="task-detail-modal" onClick={(e) => e.stopPropagation()}>
			<button onClick={onClose}>Close modal</button>
		</div>
	),
}));

const { mobileMock } = vi.hoisted(() => ({ mobileMock: vi.fn(() => false) }));

vi.mock("../../hooks/useMobile", () => ({
	useMobile: mobileMock,
	detectMobile: mobileMock,
	MobileProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock("../LabelPicker", () => ({
	default: ({ onClose }: { onClose: () => void }) => (
		<div data-testid="label-picker">
			<button onClick={onClose}>Close picker</button>
		</div>
	),
	LabelPickerPanel: () => <div data-testid="label-picker-panel" />,
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import { trackEvent } from "../../analytics";
import { confirmTaskCompletion } from "../../utils/confirmTaskCompletion";
import type { CardLineage } from "../../utils/taskLineage";
import { installTaskMenuBuiltins } from "../../task-menu/__tests__/install-builtins";
import { installTaskMarkerBuiltins } from "../../task-markers/__tests__/install-builtins";
import { installOpenInTargetBuiltins } from "../../open-in-targets/__tests__/install-builtins";

// The menu's rows come from the taskMenu slot; every test starts on a fresh root with its built-ins,
// and the identity glyphs from the taskMarkers slot.
beforeEach(async () => {
	await installTaskMenuBuiltins();
	await installTaskMarkerBuiltins();
	await installOpenInTargetBuiltins();
});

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

// ---- Fixtures ----

const claudeAgent: CodingAgent = {
	id: "builtin-claude",
	name: "Claude",
	baseCommand: "claude",
	isDefault: true,
	configurations: [
		{ id: "claude-default", name: "Default", model: "sonnet" },
		{ id: "claude-plan", name: "Plan (Opus 4.7)" },
		{ id: "claude-opus-medium", name: "Auto (Opus 5.5, Medium)", model: "claude-opus-5-5[1m]", effort: "medium" },
	],
	defaultConfigId: "claude-default",
};

const codexAgent: CodingAgent = {
	id: "builtin-codex",
	name: "Codex",
	baseCommand: "codex",
	isDefault: true,
	configurations: [{ id: "codex-default", name: "Default" }, { id: "codex-medium", name: "Medium", effort: "medium" }],
	defaultConfigId: "codex-default",
};

const agents = [claudeAgent, codexAgent];

const testLabel: Label = { id: "lbl-1", name: "Bug", color: "#ff0000" };
const testLabel2: Label = { id: "lbl-2", name: "Feature", color: "#00ff00" };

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

const projectWithLabels: Project = {
	...project,
	labels: [testLabel, testLabel2],
};

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "t1",
		seq: 1,
		projectId: "p1",
		title: "My task",
		description: "My task",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: "2025-01-01T00:00:00Z",
		updatedAt: "2025-01-01T00:00:00Z",
		...overrides,
	};
}

function renderCard(
	task: Task,
	opts?: {
		dispatch?: React.Dispatch<AppAction>;
		navigate?: (route: Route) => void;
		onLaunchVariants?: (task: Task, targetStatus: TaskStatus) => void;
		onAddAttempts?: (task: Task) => void;
		onDragStart?: (taskId: string) => void;
		bellCount?: number;
		isActiveInSplit?: boolean;
		isMoving?: boolean;
		projectOverride?: Project;
		prInfo?: TaskPRBadgeInfo;
		onOpenUnresolvedComments?: (task: Task) => void;
		groupMembers?: Task[];
		onEditDraft?: (task: Task) => void;
		devServer?: DevServerSummary;
		ports?: PortInfo[];
		lineage?: CardLineage;
		dependency?: DependencySummary;
	},
) {
	return render(
		<I18nProvider>
			<TaskCard
				task={task}
				project={opts?.projectOverride ?? project}
				dispatch={opts?.dispatch ?? vi.fn()}
				navigate={opts?.navigate ?? vi.fn()}
				agents={agents}
				onLaunchVariants={opts?.onLaunchVariants ?? vi.fn()}
				onAddAttempts={opts?.onAddAttempts ?? vi.fn()}
				onDragStart={opts?.onDragStart ?? vi.fn()}
				bellCount={opts?.bellCount}
				isActiveInSplit={opts?.isActiveInSplit}
				isMoving={opts?.isMoving}
				prInfo={opts?.prInfo}
				onOpenUnresolvedComments={opts?.onOpenUnresolvedComments}
				groupMembers={opts?.groupMembers}
				onEditDraft={opts?.onEditDraft}
				devServer={opts?.devServer}
				ports={opts?.ports}
				lineage={opts?.lineage}
				dependency={opts?.dependency}
			/>
		</I18nProvider>,
	);
}

describe("TaskCard", () => {
	describe("start-branch-missing recovery button", () => {
		const gone = startBranchMissingMessage("origin/feat/merged-away");

		it("clears the start branch through the RPC, then starts the task like Run does", async () => {
			const task = makeTask({ preparationError: gone });
			const updated = makeTask({ preparationError: null, existingBranch: null });
			mockedApi.request.setTaskStartBranch.mockResolvedValueOnce(updated);
			const dispatch = vi.fn();
			const onLaunchVariants = vi.fn();
			renderCard(task, { dispatch, onLaunchVariants });

			await userEvent.click(screen.getByRole("button", { name: `Start from ${project.defaultBaseBranch}` }));

			await waitFor(() => expect(onLaunchVariants).toHaveBeenCalledWith(updated, "in-progress"));
			expect(mockedApi.request.setTaskStartBranch).toHaveBeenCalledWith({ projectId: project.id, taskId: task.id, branch: null });
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
		});

		it("does not start the task when the reset fails", async () => {
			mockedApi.request.setTaskStartBranch.mockRejectedValueOnce(new Error("boom"));
			const onLaunchVariants = vi.fn();
			renderCard(makeTask({ preparationError: gone }), { onLaunchVariants });

			await userEvent.click(screen.getByRole("button", { name: `Start from ${project.defaultBaseBranch}` }));

			await waitFor(() => expect(mockedApi.request.setTaskStartBranch).toHaveBeenCalled());
			expect(onLaunchVariants).not.toHaveBeenCalled();
			expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Couldn’t reset the start branch"), expect.anything());
		});
	});

	beforeEach(() => {
		vi.clearAllMocks();
		mockedConfirmTaskCompletion.mockResolvedValue(true);
	});

	describe("start-after chip", () => {
		const launchAfter = { taskId: "t9", seq: 9, until: "completed" as const, armedAt: "2026-11-04T10:00:00Z" };

		it("removes the condition from its popover", async () => {
			const dispatch = vi.fn();
			const cleared = makeTask({ status: "todo", launchAfter: null });
			mockedApi.request.clearTaskLaunchAfter.mockResolvedValueOnce(cleared);
			renderCard(makeTask({ status: "todo", launchAfter }), { dispatch });
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			await userEvent.click(screen.getByRole("menuitem", { name: "Remove start condition" }));
			expect(mockedApi.request.clearTaskLaunchAfter).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: cleared });
		});

		it("starts the task now from its popover", async () => {
			renderCard(makeTask({ status: "todo", launchAfter }));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			await userEvent.click(screen.getByRole("menuitem", { name: "Start now" }));
			expect(mockedApi.request.startTaskLaunchAfterNow).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
		});

		it("turns Start without asking on only after the warning is confirmed", async () => {
			const armed = { ...launchAfter, armedBy: { taskId: "t4", seq: 4, projectId: "p-coord" } };
			const dispatch = vi.fn();
			const approved = makeTask({ status: "todo", launchAfter: { ...armed, preApproved: true } });
			mockedApi.request.setTaskLaunchAfterPreApproved.mockResolvedValueOnce(approved);
			vi.mocked(confirm).mockResolvedValueOnce(false);
			renderCard(makeTask({ status: "todo", launchAfter: armed }), { dispatch });
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			const item = screen.getByRole("menuitemcheckbox", { name: "Start without asking" });
			expect(item).toHaveAttribute("aria-checked", "false");
			await userEvent.click(item);
			expect(plainTaskLinks(vi.mocked(confirm).mock.calls[0]![0].message)).toContain("task #4");
			// Both tasks the warning names open from it.
			expect(vi.mocked(confirm).mock.calls[0]![0].taskLinks).toMatchObject({ after: { seq: 9, taskId: "t9" }, armed: { seq: 4, taskId: "t4", projectId: "p-coord" } });
			expect(mockedApi.request.setTaskLaunchAfterPreApproved).not.toHaveBeenCalled();

			vi.mocked(confirm).mockResolvedValueOnce(true);
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Start without asking" }));
			expect(mockedApi.request.setTaskLaunchAfterPreApproved).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", armedAt: "2026-11-04T10:00:00Z", preApproved: true });
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: approved });
		});
	});

	describe("scheduled-message chip", () => {
		function taskWithMessage() {
			return makeTask({
				status: "in-progress",
				worktreePath: "/tmp/wt",
				scheduledMessages: [
					{ id: "m1", text: "continue when CI is green", at: new Date(Date.now() + 1_800_000).toISOString(), target: { kind: "agent" } },
				],
			});
		}

		it("cancels a pending message from the popover", async () => {
			const dispatch = vi.fn();
			renderCard(taskWithMessage(), { dispatch });
			await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
			await userEvent.click(screen.getByText("Cancel"));
			expect(mockedApi.request.cancelScheduledMessage).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", messageId: "m1" });
		});

		it("sends a pending message immediately from the popover", async () => {
			renderCard(taskWithMessage());
			await userEvent.click(screen.getByTestId("task-card-scheduled-message-badge"));
			await userEvent.click(screen.getByText("Send now"));
			expect(mockedApi.request.sendScheduledMessageNow).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", messageId: "m1" });
		});
	});

	describe("todo card", () => {
		it("Run button triggers onLaunchVariants with in-progress", async () => {
			const user = userEvent.setup();
			const onLaunchVariants = vi.fn();
			const task = makeTask({ status: "todo" });
			renderCard(task, { onLaunchVariants });

			await user.click(screen.getByRole("button", { name: "Run" }));

			expect(onLaunchVariants).toHaveBeenCalledWith(task, "in-progress");
			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		});

		it("+ Variant button triggers onAddAttempts for active tasks", async () => {
			const user = userEvent.setup();
			const onAddAttempts = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" });
			renderCard(task, { onAddAttempts });

			await user.click(screen.getByRole("button", { name: "+ Variant" }));

			expect(onAddAttempts).toHaveBeenCalledWith(task);
		});

		it("X button asks for confirmation before cancelling", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "todo" });
			vi.mocked(confirm).mockResolvedValue(false);

			renderCard(task);

			await user.click(screen.getByLabelText("Cancel"));

			expect(vi.mocked(confirm)).toHaveBeenCalled();
			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		});

		it("X button moves to cancelled when confirmed", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "todo" });
			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.moveTask.mockResolvedValue({ ...task, status: "cancelled" });

			renderCard(task, { dispatch });

			await user.click(screen.getByLabelText("Cancel"));

			expect(mockedApi.request.moveTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
				newStatus: "cancelled",
				clientPlayedSound: true,
			});
		});

		it("quick-complete check moves the task straight to completed", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			mockedConfirmTaskCompletion.mockResolvedValue(true);
			mockedApi.request.moveTask.mockResolvedValue({ ...task, status: "completed" });

			renderCard(task);

			await user.click(screen.getByTestId("task-card-quick-complete"));

			// A one-click control must never complete silently — it forces the dialog
			// even when the branch is clean.
			expect(mockedConfirmTaskCompletion).toHaveBeenCalledWith(
				expect.objectContaining({ id: "t1" }),
				expect.anything(),
				"completed",
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ alwaysConfirm: true }),
			);
			await waitFor(() => {
				expect(mockedApi.request.moveTask).toHaveBeenCalledWith(
					expect.objectContaining({ taskId: "t1", newStatus: "completed" }),
				);
			});
		});

		it("does not move the task when the quick-complete confirmation is declined", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			mockedConfirmTaskCompletion.mockResolvedValue(false);

			renderCard(task);

			await user.click(screen.getByTestId("task-card-quick-complete"));

			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		});
	});

	describe("hibernated card quick-cancel", () => {
		const hibernated = () =>
			makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", branchName: "dev3/test", hibernated: true });

		it("offers Cancel task and routes it through the always-on confirmation", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = hibernated();
			mockedApi.request.moveTask.mockResolvedValue({ ...task, status: "cancelled" });
			renderCard(task, { navigate });

			await user.click(screen.getByRole("button", { name: "Cancel task" }));

			expect(mockedConfirmTaskCompletion).toHaveBeenCalledWith(
				expect.objectContaining({ id: "t1" }),
				expect.anything(),
				"cancelled",
				expect.anything(),
				expect.anything(),
				expect.objectContaining({ alwaysConfirm: true }),
			);
			await waitFor(() => {
				expect(mockedApi.request.moveTask).toHaveBeenCalledWith(
					expect.objectContaining({ taskId: "t1", newStatus: "cancelled" }),
				);
			});
			expect(navigate).not.toHaveBeenCalled();
		});
	});

	describe("cancelled card", () => {
		it("X button deletes task when confirmed", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "cancelled" });
			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.deleteTask.mockResolvedValue(undefined);

			renderCard(task, { dispatch });

			await user.click(screen.getByLabelText("Delete"));

			expect(mockedApi.request.deleteTask).toHaveBeenCalledWith({
				taskId: "t1",
				projectId: "p1",
			});
			await waitFor(() => {
				expect(dispatch).toHaveBeenCalledWith({ type: "removeTask", taskId: "t1" });
			});
		});
	});

	describe("click behavior", () => {
		it("clicking active task navigates to split view", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			renderCard(task, { navigate });

			await user.click(screen.getByText("My task"));

			expect(navigate).toHaveBeenCalledWith({
				screen: "project",
				projectId: "p1",
				activeTaskId: "t1",
			});
		});
	});

	describe("show description button", () => {
		it("shows cancel action while preparing and reverts task to todo", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const preparingTask = makeTask({
				status: "in-progress",
				preparing: true,
				preparingStage: "launching-pty",
				preparingProgress: getPreparingStageProgress("launching-pty"),
				worktreePath: null,
				branchName: null,
				title: "Short title",
				description: "Long description different from title",
			});
			const updatedTask = {
				...preparingTask,
				status: "todo" as TaskStatus,
				preparing: false,
				preparingStage: null,
				preparingProgress: null,
			};
			mockedApi.request.cancelTaskPreparation.mockResolvedValue(updatedTask);

			renderCard(preparingTask, { dispatch });

			await user.click(screen.getByRole("button", { name: "Cancel" }));

			expect(mockedApi.request.cancelTaskPreparation).toHaveBeenCalledWith({
				taskId: preparingTask.id,
				projectId: project.id,
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updatedTask });
		});
	});

	describe("handleMove — actual status transitions", () => {
		it("moves in-progress task to completed and dispatches updateTask", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			const updated = { ...task, status: "completed" as TaskStatus };
			mockedApi.request.moveTask.mockResolvedValue(updated);

			renderCard(task, { dispatch });

			await user.click(statusTrigger());
			await user.click(screen.getByText("Completed"));

			await waitFor(() => {
				expect(mockedConfirmTaskCompletion).toHaveBeenCalled();
			});

			await waitFor(() => {
				expect(mockedApi.request.moveTask).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					newStatus: "completed",
					clientPlayedSound: true,
				});
			});

			await waitFor(() => {
				expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
				expect(mockedTrackEvent).toHaveBeenCalledWith("task_moved", {
					from_status: "in-progress",
					to_status: "completed",
					agent_name: "unknown",
				});
			});
		});

		it("aborts move when confirmTaskCompletion returns false", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			mockedConfirmTaskCompletion.mockResolvedValue(false);

			renderCard(task, { dispatch });

			await user.click(statusTrigger());
			await user.click(screen.getByText("Cancelled"));

			await waitFor(() => {
				expect(mockedConfirmTaskCompletion).toHaveBeenCalled();
			});

			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
			expect(dispatch).not.toHaveBeenCalled();
		});

		it("retries with force when first moveTask fails", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "user-questions", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			const updated = { ...task, status: "in-progress" as TaskStatus };

			mockedApi.request.moveTask
				.mockRejectedValueOnce(new Error("env broken"))
				.mockResolvedValueOnce(updated);

			renderCard(task, { dispatch });

			await user.click(statusTrigger());
			await user.click(screen.getByText("Agent is Working"));

			await waitFor(() => {
				expect(mockedApi.request.moveTask).toHaveBeenCalledTimes(2);
			});

			expect(mockedApi.request.moveTask).toHaveBeenNthCalledWith(1, {
				taskId: "t1",
				projectId: "p1",
				newStatus: "in-progress",
				clientPlayedSound: false,
			});
			expect(mockedApi.request.moveTask).toHaveBeenNthCalledWith(2, {
				taskId: "t1",
				projectId: "p1",
				newStatus: "in-progress",
				force: true,
				clientPlayedSound: false,
			});
			expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
		});
	});

	describe("handleDelete — dispatch", () => {
		it("dispatches removeTask and tracks event after successful delete", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "cancelled" });
			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.deleteTask.mockResolvedValue(undefined);

			renderCard(task, { dispatch });

			await user.click(screen.getByLabelText("Delete"));

			await waitFor(() => {
				expect(dispatch).toHaveBeenCalledWith({ type: "removeTask", taskId: "t1" });
				expect(mockedTrackEvent).toHaveBeenCalledWith("task_deleted", { project_id: "p1" });
			});
		});
	});

	describe("label chips", () => {
		it("removes label via API and dispatches update", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ labelIds: ["lbl-1", "lbl-2"] });
			const updated = { ...task, labelIds: ["lbl-2"] };
			mockedApi.request.setTaskLabels.mockResolvedValue(updated);

			renderCard(task, { dispatch, projectOverride: projectWithLabels });

			await user.click(screen.getByTitle("Remove Bug"));

			await waitFor(() => {
				expect(mockedApi.request.setTaskLabels).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					labelIds: ["lbl-2"],
				});
				expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updated });
			});
		});
	});

	describe("custom columns in status dropdown", () => {
		const projectWithCustomColumns: Project = {
			...project,
			customColumns: [
				{ id: "col-1", name: "On Hold", color: "#f59e0b", llmInstruction: "When waiting" },
				{ id: "col-2", name: "Blocked", color: "#ef4444", llmInstruction: "When blocked" },
			],
		};

		it("calls moveTaskToCustomColumn when clicking a custom column", async () => {
			const user = userEvent.setup();
			const updatedTask = makeTask({ status: "in-progress", customColumnId: "col-1" });
			mockedApi.request.moveTaskToCustomColumn.mockResolvedValueOnce(updatedTask);
			const dispatch = vi.fn();

			renderCard(
				makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }),
				{ projectOverride: projectWithCustomColumns, dispatch },
			);

			await user.click(statusTrigger());

			await waitFor(() => {
				expect(screen.getByText("On Hold")).toBeInTheDocument();
			});

			await user.click(screen.getByText("On Hold"));

			await waitFor(() => {
				expect(mockedApi.request.moveTaskToCustomColumn).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
					customColumnId: "col-1",
				});
			});
		});
	});
});

// A draft card must read as "not ready" at a glance and route clicks to the
// New Task popup instead of the read-only detail modal.
describe("TaskCard — drafts", () => {
	beforeEach(() => vi.clearAllMocks());

	it("refuses the status menu's active targets instead of opening the launch flow", async () => {
		const onLaunchVariants = vi.fn();
		renderCard(makeTask({ draft: true }), { onEditDraft: vi.fn(), onLaunchVariants });

		await userEvent.click(statusTrigger());
		// The second click is on the menu's "Agent is Working" row, not the rail.
		await userEvent.click(screen.getByText("Agent is Working"));

		expect(onLaunchVariants).not.toHaveBeenCalled();
		expect(vi.mocked(toast.error)).toHaveBeenCalled();
	});
});

describe("TaskCard dev-server control", () => {
	const active = () => makeTask({ status: "in-progress", worktreePath: "/tmp/wt" });
	/**
	 * A one-server summary by default. The per-server list follows the top-level
	 * ports unless the case supplies its own — the card reads the list, and a
	 * fixture where the two disagree would prove nothing.
	 */
	const summary = (over?: Partial<DevServerSummary>): DevServerSummary => {
		const base: DevServerSummary = {
			taskId: "t1",
			hasDevScript: true,
			running: true,
			ports: [5173, 9229],
			conflictPorts: [],
			declaredCount: 1,
			runningCount: 1,
			servers: [],
			...over,
		};
		if (over?.servers) return base;
		return {
			...base,
			runningCount: base.running ? 1 : 0,
			servers: [{ name: "dev", isDefault: true, running: base.running, ports: base.ports }],
		};
	};

	it("stops the server without asking for confirmation", async () => {
		const { api } = await import("../../rpc");
		renderCard(active(), { devServer: summary() });

		await userEvent.click(within(screen.getByTestId("task-card-dev-control")).getByRole("button", { name: /stop the dev server/i }));
		// `all`: a card-level stop is coarse on purpose — it takes down every dev
		// server of the task, never one of several.
		expect(api.request.stopDevServer).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", all: true });
	});
});

