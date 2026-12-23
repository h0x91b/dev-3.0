import { render, screen, waitFor, fireEvent, act, within, cleanup } from "@testing-library/react";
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
import { resetLiveSessionStatsForTests } from "../../hooks/useLiveSessionStats";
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
	it("keeps the usage limit icon-only on the board", () => {
		renderCard(makeTask({ status: "user-questions", usageLimit: {} }));
		const mark = screen.getByRole("img", { name: "Usage limit reached" });
		expect(mark.textContent).toBe("");
		expect(screen.getByTestId("task-card-identity")).toContainElement(mark);
	});

	it("keeps the last preparation failure visible after a task returns to To Do", () => {
		renderCard(makeTask({ preparationError: "tmux failed to spawn" }));

		expect(screen.getByRole("alert")).toHaveTextContent("Launch failed: tmux failed to spawn");
	});

	it("shows a deleted start branch in full, with the advice, and clamps a raw error", () => {
		const { unmount } = renderCard(makeTask({ preparationError: startBranchMissingMessage("feat/merged-away") }));
		const advice = within(screen.getByRole("alert")).getByText(/probably deleted after its pull request merged\./);
		expect(advice).not.toHaveClass("line-clamp-2");
		expect(advice).toHaveAttribute("title", advice.textContent);
		unmount();

		renderCard(makeTask({ preparationError: "fatal: something long from git" }));
		const raw = within(screen.getByRole("alert")).getByText(/fatal: something long/);
		expect(raw).toHaveClass("line-clamp-2");
		expect(raw).toHaveAttribute("title", "Launch failed: fatal: something long from git");
	});

	describe("start-branch-missing recovery button", () => {
		const gone = startBranchMissingMessage("origin/feat/merged-away");

		it("shows one button naming the base branch for a startable To Do task with that failure", () => {
			renderCard(makeTask({ preparationError: gone }));
			expect(within(screen.getByRole("alert")).getAllByRole("button")).toHaveLength(1);
			expect(within(screen.getByRole("alert")).getByRole("button", { name: `Start from ${project.defaultBaseBranch}` })).toBeEnabled();
		});

		it.each<[string, Partial<Task>]>([
			["review task", { preparationError: gone, taskType: "pr-review" }],
			["draft", { preparationError: gone, draft: true }],
			["other failure", { preparationError: "tmux failed to spawn" }],
			["no failure", {}],
		])("shows no button for a %s", (_label, overrides) => {
			renderCard(makeTask(overrides));
			expect(screen.queryByRole("button", { name: /^Start from /i })).toBeNull();
		});

		it("names the project's default base branch, not a hard-coded main", () => {
			renderCard(makeTask({ preparationError: gone }), { projectOverride: { ...project, defaultBaseBranch: "develop" } });
			expect(screen.getByRole("button", { name: "Start from develop" })).toBeEnabled();
		});

		it("tells a review task to create a new review, with no button", () => {
			renderCard(makeTask({ preparationError: gone, taskType: "pr-review" }));
			expect(within(screen.getByRole("alert")).getByText("Create a new review task for another pull request.")).toBeInTheDocument();
		});

		it("shows no review hint on an ordinary task", () => {
			renderCard(makeTask({ preparationError: gone }));
			expect(screen.queryByText("Create a new review task for another pull request.")).toBeNull();
		});

		it("disables the button while the reset is pending and re-enables it after a failure", async () => {
			let rejectReset: (err: Error) => void = () => {};
			mockedApi.request.setTaskStartBranch.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectReset = reject; }));
			renderCard(makeTask({ preparationError: gone }));
			const button = screen.getByRole("button", { name: `Start from ${project.defaultBaseBranch}` });

			await userEvent.click(button);
			expect(button).toBeDisabled();

			rejectReset(new Error("boom"));
			await waitFor(() => expect(button).toBeEnabled());
		});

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

	it("uses the shared capped variant button on the kanban card", async () => {
		const variants = [1, 2, 3, 4, 5].map((variantIndex) => makeTask({
			id: `t${variantIndex}`,
			seq: variantIndex,
			status: "in-progress",
			groupId: "group-1",
			variantIndex,
		}));

		renderCard(variants[4], {
			groupMembers: variants,
		});

		expect(screen.getAllByTestId(/^variant-indicator-t5-dot-/)).toHaveLength(3);
		expect(screen.getByTestId("variant-indicator-t5-dot-t5")).toHaveClass("ring-1");
		await userEvent.click(screen.getByTestId("variant-indicator-t5"));
		expect(screen.getByRole("dialog", { name: "Siblings" })).toBeInTheDocument();
	});

	describe("dependency chips", () => {
		const dep = (seq: number, state: "open" | "done") => ({ taskId: `t${seq}`, seq, title: `Task ${seq}`, status: state === "open" ? "todo" as const : "completed" as const, state });

		it("names the open dependencies of a blocked task and is not a control", () => {
			const dependencies = [dep(3, "open"), dep(5, "done"), dep(7, "open")];
			renderCard(makeTask({ status: "todo" }), { dependency: { verdict: "blocked", dependencies, open: [dependencies[0], dependencies[2]], cancelled: [] } });
			const chip = screen.getByTestId("task-card-blocked-chip");
			expect(chip).toHaveTextContent("Blocked by #3, #7");
			expect(chip.tagName).toBe("SPAN");
		});

		it("opens each named dependency from its number without opening the card", async () => {
			const dependencies = [dep(3, "open"), dep(7, "open")];
			mockedApi.request.resolveTaskPrRef.mockResolvedValue({ kind: "task", taskId: "t7", projectId: "p1", projectName: "P", seq: 7, title: "Task 7", status: "todo" });
			const seen: unknown[] = [];
			const listener = (event: Event) => seen.push((event as CustomEvent).detail);
			window.addEventListener("rpc:openDeepLink", listener);
			renderCard(makeTask({ status: "todo" }), { dependency: { verdict: "blocked", dependencies, open: dependencies, cancelled: [] } });
			await userEvent.click(within(screen.getByTestId("task-card-blocked-chip")).getByRole("button", { name: "Open task #7" }));
			await waitFor(() => expect(seen).toEqual([{ kind: "task", taskId: "t7", projectId: "p1", archived: true }]));
			window.removeEventListener("rpc:openDeepLink", listener);
		});

		it("shows nothing once every dependency is done, with no dependencies, or on a completed card", () => {
			renderCard(makeTask({ status: "todo" }), { dependency: { verdict: "ready", dependencies: [dep(3, "done")], open: [], cancelled: [] } });
			expect(screen.queryByTestId("task-card-blocked-chip")).toBeNull();
			expect(screen.queryByText("Ready")).toBeNull();
			cleanup();
			renderCard(makeTask({ status: "todo" }));
			expect(screen.queryByTestId("task-card-blocked-chip")).toBeNull();
			cleanup();
			renderCard(makeTask({ status: "completed" }), { dependency: { verdict: "blocked", dependencies: [dep(3, "open")], open: [dep(3, "open")], cancelled: [] } });
			expect(screen.queryByTestId("task-card-blocked-chip")).toBeNull();
		});

		it("leaves the start-after prerequisite to its own chip", () => {
			const launchAfter = { taskId: "t3", seq: 3, until: "completed" as const, armedAt: "2026-11-04T10:00:00Z" };
			renderCard(makeTask({ status: "todo", launchAfter }), { dependency: { verdict: "blocked", dependencies: [dep(3, "open")], open: [dep(3, "open")], cancelled: [] } });
			expect(screen.getByTestId("task-card-starts-after-chip")).toBeInTheDocument();
			expect(screen.queryByTestId("task-card-blocked-chip")).toBeNull();
		});
	});

	describe("start-after chip", () => {
		const launchAfter = { taskId: "t9", seq: 9, until: "completed" as const, armedAt: "2026-11-04T10:00:00Z" };

		it("is a focusable button naming the task it waits for", () => {
			renderCard(makeTask({ status: "todo", launchAfter }));
			const chip = screen.getByTestId("task-card-starts-after-chip");
			expect(chip).toHaveTextContent("Starts after #9");
			expect(chip.tagName).toBe("BUTTON");
			chip.focus();
			expect(chip).toHaveFocus();
		});

		it("floats its menu outside the card, so no item is clipped, and closes it on Escape", async () => {
			const { container } = renderCard(makeTask({ status: "todo", launchAfter: { ...launchAfter, armedBy: { taskId: "t4", seq: 4 } } }));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			const menu = screen.getByRole("menu");
			expect(container.contains(menu)).toBe(false);
			expect(within(menu).getAllByRole("menuitem")).toHaveLength(3);
			expect(within(menu).getByRole("menuitemcheckbox", { name: "Start without asking" })).toBeInTheDocument();
			await userEvent.keyboard("{Escape}");
			expect(screen.queryByRole("menu")).toBeNull();
		});

		it("keeps its menu open while an unrelated panel scrolls, and closes it when the card's own list scrolls", async () => {
			const { container } = renderCard(makeTask({ status: "todo", launchAfter }));
			const elsewhere = document.body.appendChild(document.createElement("div"));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			fireEvent.scroll(elsewhere);
			expect(screen.getByRole("menu")).toBeInTheDocument();
			fireEvent.scroll(container);
			expect(screen.queryByRole("menu")).toBeNull();
			elsewhere.remove();
		});

		it("opens the task it waits for from its menu", async () => {
			mockedApi.request.resolveTaskPrRef.mockResolvedValue({ kind: "task", taskId: "t9", projectId: "p1", projectName: "P", seq: 9, title: "Prereq", status: "in-progress" });
			const seen: unknown[] = [];
			const listener = (event: Event) => seen.push((event as CustomEvent).detail);
			window.addEventListener("rpc:openDeepLink", listener);
			renderCard(makeTask({ status: "todo", launchAfter }));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			await userEvent.click(screen.getByRole("menuitem", { name: "Open task #9" }));
			await waitFor(() => expect(seen).toEqual([{ kind: "task", taskId: "t9", projectId: "p1" }]));
			expect(screen.queryByRole("menu")).toBeNull();
			window.removeEventListener("rpc:openDeepLink", listener);
		});

		it("says when it waits for a merge rather than a completion", () => {
			renderCard(makeTask({ status: "todo", launchAfter: { ...launchAfter, until: "merged" } }));
			const chip = screen.getByTestId("task-card-starts-after-chip");
			expect(chip).toHaveTextContent("Starts after #9 merges");
			expect(chip).toHaveAttribute("data-until", "merged");
		});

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

		it("offers Start without asking only on a condition an agent set", async () => {
			renderCard(makeTask({ status: "todo", launchAfter }));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			expect(screen.queryByRole("menuitemcheckbox", { name: "Start without asking" })).toBeNull();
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

		it("leaves the arming task's number plain in that warning when its board is unknown", async () => {
			vi.mocked(confirm).mockResolvedValueOnce(false);
			renderCard(makeTask({ status: "todo", launchAfter: { ...launchAfter, armedBy: { taskId: "t4", seq: 4 } } }));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Start without asking" }));
			expect(vi.mocked(confirm).mock.calls[0]![0].taskLinks?.armed).toBeNull();
		});

		it("turns Start without asking off with no warning", async () => {
			const armed = { ...launchAfter, armedBy: { taskId: "t4", seq: 4 }, preApproved: true };
			renderCard(makeTask({ status: "todo", launchAfter: armed }));
			await userEvent.click(screen.getByTestId("task-card-starts-after-chip"));
			const item = screen.getByRole("menuitemcheckbox", { name: "Start without asking" });
			expect(item).toHaveAttribute("aria-checked", "true");
			await userEvent.click(item);
			expect(vi.mocked(confirm)).not.toHaveBeenCalled();
			expect(mockedApi.request.setTaskLaunchAfterPreApproved).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", armedAt: "2026-11-04T10:00:00Z", preApproved: false });
		});

		it("reads 'Did not start', not 'Launch failed', when the wait was abandoned", () => {
			renderCard(makeTask({ status: "todo", preparationError: "Did not start: task #9, which this task waited for, was cancelled." }));
			const banner = screen.getByRole("alert");
			expect(banner).toHaveTextContent("Did not start: task #9, which this task waited for, was cancelled.");
			expect(banner).not.toHaveTextContent("Launch failed");
		});

		it("is not shown once the task left To Do", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", launchAfter }));
			expect(screen.queryByTestId("task-card-starts-after-chip")).toBeNull();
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

		it("renders the chip for a live-agent task and not the deferred-launch badge", () => {
			renderCard(taskWithMessage());
			expect(screen.getByTestId("task-card-scheduled-message-badge")).toBeTruthy();
			expect(screen.queryByTestId("task-card-scheduled-badge")).toBeNull();
		});

		it("does not render the message chip on a todo task with a deferred launch", () => {
			renderCard(makeTask({
				status: "todo",
				scheduledLaunch: { at: new Date(Date.now() + 1_800_000).toISOString(), targetStatus: "in-progress", variants: [{ agentId: null, configId: null }] },
				// A stale queue on a todo task must never surface as a chip.
				scheduledMessages: [{ id: "m1", text: "x", at: new Date(Date.now() + 60_000).toISOString(), target: { kind: "agent" } }],
			}));
			expect(screen.queryByTestId("task-card-scheduled-message-badge")).toBeNull();
			expect(screen.getByTestId("task-card-scheduled-badge")).toBeTruthy();
		});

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

	describe("scratch session indicator", () => {
		it("renders a non-empty glyph for scratch tasks (regression: was an empty placeholder)", () => {
			renderCard(makeTask({ scratch: true, customTitle: "Quick shell", title: "Quick shell" }));
			// The label moved from a native title= to the styled Tooltip, so the
			// glyph itself is what identifies the indicator now.
			expect(screen.getByText("\u{F018D}")).toBeInTheDocument();
		});

		it("shows no scratch indicator for a normal task", () => {
			renderCard(makeTask({ scratch: false }));
			expect(screen.queryByText("\u{F018D}")).not.toBeInTheDocument();
		});
	});

	describe("live session config", () => {
		beforeEach(() => resetLiveSessionStatsForTests());
		afterEach(() => resetLiveSessionStatsForTests());

		const runningTask = (overrides: Partial<Task> = {}) => makeTask({
			status: "in-progress",
			worktreePath: "/tmp/wt",
			branchName: "dev3/test",
			agentId: "builtin-claude",
			configId: "claude-opus-medium",
			...overrides,
		});
		const report = (session: Record<string, unknown>, generatedAt = 1) => ({
			snapshots: [],
			generatedAt,
			sessions: [{ taskId: "t1", capturedAt: 1, model: "Opus 5.5", modelId: "claude-opus-5-5[1m]", effort: "medium", ...session }],
		});
		const pushReport = (detail: ReturnType<typeof report>) => act(() => {
			window.dispatchEvent(new CustomEvent("rpc:agentRateLimitsUpdated", { detail }));
		});

		it("shows the effort set with /effort next to the unchanged launch preset", () => {
			renderCard(runningTask());
			pushReport(report({ effort: "high" }));
			expect(screen.getByTestId("task-card-config")).toHaveTextContent("Auto (Opus 5.5, Medium)");
			expect(screen.getByTestId("task-card-live-config")).toHaveTextContent("→ high");
		});

		it("shows a model switched with /model, followed by the effort when that moved too", () => {
			renderCard(runningTask());
			pushReport(report({ model: "Sonnet 5.5", modelId: "claude-sonnet-5-5" }));
			expect(screen.getByTestId("task-card-live-config")).toHaveTextContent(/^→ Sonnet 5\.5$/);
			pushReport(report({ model: "Sonnet 5.5", modelId: "claude-sonnet-5-5", effort: "high" }, 2));
			expect(screen.getByTestId("task-card-live-config")).toHaveTextContent("→ Sonnet 5.5, high");
		});

		it("drops the marker once the session is back on the preset", () => {
			renderCard(runningTask());
			pushReport(report({ effort: "high" }));
			expect(screen.getByTestId("task-card-live-config")).toBeInTheDocument();
			pushReport(report({}, 2));
			expect(screen.queryByTestId("task-card-live-config")).toBeNull();
		});

		it("adds nothing for another task's session, a finished task, or a non-Claude agent", () => {
			const { unmount } = renderCard(runningTask());
			pushReport(report({ taskId: "other", effort: "high" }));
			expect(screen.queryByTestId("task-card-live-config")).toBeNull();
			unmount();

			const done = renderCard(runningTask({ status: "completed" }));
			pushReport(report({ effort: "high" }, 2));
			expect(screen.queryByTestId("task-card-live-config")).toBeNull();
			done.unmount();

			renderCard(runningTask({ agentId: "builtin-codex", configId: "codex-medium" }));
			pushReport(report({ effort: "high" }, 3));
			expect(screen.queryByTestId("task-card-live-config")).toBeNull();
		});

		it("adds nothing on a hibernated task, whose resume relaunches with the preset", () => {
			renderCard(runningTask({ hibernated: true }));
			pushReport(report({ effort: "high" }));
			expect(screen.queryByTestId("task-card-live-config")).toBeNull();
		});

		it("reads the drift from the first fetch, before any push", async () => {
			mockedApi.request.getAgentRateLimits.mockResolvedValueOnce(report({ effort: "high" }) as never);
			renderCard(runningTask());
			expect(await screen.findByTestId("task-card-live-config")).toHaveTextContent("→ high");
		});

		it("does not let a first fetch that resolves late roll back a newer push", async () => {
			let resolveFetch!: (r: unknown) => void;
			mockedApi.request.getAgentRateLimits.mockReturnValueOnce(new Promise((r) => { resolveFetch = r; }) as never);
			renderCard(runningTask());
			pushReport(report({ effort: "high" }, 5));
			await act(async () => {
				resolveFetch(report({}, 4));
			});
			expect(screen.getByTestId("task-card-live-config")).toHaveTextContent("→ high");
		});
	});

	describe("variant badge", () => {
		it("shows seq badge for non-variant tasks", () => {
			renderCard(makeTask({ seq: 7 }));
			expect(screen.getByText("#7")).toBeInTheDocument();
		});

		it("shows a compact N/M fraction when the group really has siblings", () => {
			const task = makeTask({ seq: 5, variantIndex: 2, groupId: "g1" });
			renderCard(task, {
				groupMembers: [task, makeTask({ id: "t2", seq: 5, variantIndex: 1, groupId: "g1" }), makeTask({ id: "t3", seq: 5, variantIndex: 3, groupId: "g1" })],
			});
			expect(screen.getByText("2/3")).toBeInTheDocument();
		});

		it("hides the fraction for a lone variant — 1/1 says nothing", () => {
			const task = makeTask({ seq: 5, variantIndex: 1, groupId: "g1" });
			renderCard(task, { groupMembers: [task] });
			expect(screen.queryByText("1/1")).not.toBeInTheDocument();
			expect(screen.getByText("#5")).toBeInTheDocument();
		});

		it("shows badge with seq, attempt, agent name and config for variant task", () => {
			renderCard(makeTask({
				seq: 5,
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				variantIndex: 1,
				agentId: "builtin-claude",
				configId: "claude-default",
				groupId: "g1",
			}));
			expect(screen.getByText("#5")).toBeInTheDocument();
			expect(screen.getByRole("img", { name: "Claude" })).toBeInTheDocument();
			expect(screen.getByText("Default · sonnet")).toBeInTheDocument();
		});

		it("shows badge with config name without model", () => {
			renderCard(makeTask({
				seq: 5,
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				variantIndex: 2,
				agentId: "builtin-codex",
				configId: "codex-default",
				groupId: "g1",
			}));
			expect(screen.getByText("#5")).toBeInTheDocument();
			expect(screen.getByRole("img", { name: "Codex" })).toBeInTheDocument();
			expect(screen.getByText("Default")).toBeInTheDocument();
		});

		it("shows seq and attempt when agent not found", () => {
			renderCard(makeTask({
				seq: 5,
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				variantIndex: 3,
				agentId: "nonexistent",
				configId: "whatever",
				groupId: "g1",
			}));
			expect(screen.getByText("#5")).toBeInTheDocument();
		});

		it("shows agent name without config when configId does not match", () => {
			renderCard(makeTask({
				seq: 5,
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				variantIndex: 1,
				agentId: "builtin-claude",
				configId: "nonexistent-config",
				groupId: "g1",
			}));
			expect(screen.getByText("#5")).toBeInTheDocument();
			expect(screen.getByRole("img", { name: "Claude" })).toBeInTheDocument();
		});

		it("falls back to first config when no defaultConfigId and configId missing", () => {
			const agentNoDefault: CodingAgent = {
				id: "custom-agent",
				name: "Custom",
				baseCommand: "custom",
				isDefault: false,
				configurations: [{ id: "c1", name: "First", model: "fast" }],
				defaultConfigId: "",
			};
			render(
				<I18nProvider>
					<TaskCard
						task={makeTask({
							seq: 2,
							status: "in-progress",
							worktreePath: "/tmp/wt",
							branchName: "dev3/test",
							variantIndex: 1,
							agentId: "custom-agent",
							groupId: "g1",
						})}
						project={project}
						dispatch={vi.fn()}
						navigate={vi.fn()}
						agents={[agentNoDefault]}
						onLaunchVariants={vi.fn()}
						onAddAttempts={vi.fn()}
						onDragStart={vi.fn()}
					/>
				</I18nProvider>,
			);
			// Seq+attempt and the agent config are separate nodes in the identity header.
			expect(screen.getByText("#2")).toBeInTheDocument();
			expect(screen.getByText("Custom")).toBeInTheDocument();
			expect(screen.getByText("First · fast")).toBeInTheDocument();
		});
	});

	describe("todo card", () => {
		it("shows Run button and status dropdown", () => {
			renderCard(makeTask({ status: "todo" }));

			expect(screen.getByRole("button", { name: "Run" })).toBeInTheDocument();
			expect(screen.getByText("Run")).toBeInTheDocument();
			// The rail prints the short form; the full column label is its a11y name.
			expect(screen.getByTestId("task-card-rail-word")).toHaveTextContent("TODO");
			expect(statusTrigger()).toHaveAccessibleName(/To Do/);
		});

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

		it("offers + Variant on a dev3 variant like any task: the next variant may run on any agent", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test", agentId: "builtin-dev3" }));
			expect(screen.getByRole("button", { name: "+ Variant" })).toBeInTheDocument();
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

		it("acknowledges the quick-complete click while the confirmation is still pending", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			let decide: (ok: boolean) => void = () => {};
			mockedConfirmTaskCompletion.mockReturnValue(new Promise<boolean>((resolve) => { decide = resolve; }));

			renderCard(task);
			const spinning = () => screen.getByTestId("task-card-quick-complete").querySelector(".animate-spin");
			// Hidden until pending, and not spinning while hidden (issue #1949).
			expect(spinning()).toBeNull();

			await user.click(screen.getByTestId("task-card-quick-complete"));

			// The pending state must be visible before the dialog resolves — a slow
			// git check must never look like a dead click.
			expect(screen.getByTestId("task-card-quick-complete")).toBeDisabled();
			expect(spinning()).not.toBeNull();

			await act(async () => { decide(false); });

			expect(screen.getByTestId("task-card-quick-complete")).toBeEnabled();
			expect(spinning()).toBeNull();
		});

		it("does not move the task when the quick-complete confirmation is declined", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "review-by-user", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			mockedConfirmTaskCompletion.mockResolvedValue(false);

			renderCard(task);

			await user.click(screen.getByTestId("task-card-quick-complete"));

			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		});

		it("hides the quick-complete check once the task is completed", () => {
			renderCard(makeTask({ status: "completed" }));

			expect(screen.queryByTestId("task-card-quick-complete")).not.toBeInTheDocument();
		});

		it("status dropdown offers In Progress and Cancelled; In Progress triggers onLaunchVariants", async () => {
			const user = userEvent.setup();
			const onLaunchVariants = vi.fn();
			const task = makeTask({ status: "todo" });
			renderCard(task, { onLaunchVariants });

			await user.click(statusTrigger());
			expect(screen.getByText("Cancelled")).toBeInTheDocument();
			await user.click(screen.getByText("Agent is Working"));

			expect(onLaunchVariants).toHaveBeenCalledWith(task, "in-progress");
		});
	});

	describe("parked card rail", () => {
		it("says PAUSED instead of WORKING on a hibernated in-progress card", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", hibernated: true }));

			expect(screen.getByTestId("task-card-rail-word")).toHaveTextContent("PAUSED");
		});

		it("keeps WORKING on a live in-progress card", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt" }));

			expect(screen.getByTestId("task-card-rail-word")).toHaveTextContent("WORKING");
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

		it("leaves the task untouched when the confirmation is declined", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			mockedConfirmTaskCompletion.mockResolvedValue(false);
			renderCard(hibernated(), { dispatch });

			await user.click(screen.getByTestId("task-card-quick-cancel"));

			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
			expect(dispatch).not.toHaveBeenCalled();
			expect(screen.getByTestId("task-card-quick-cancel")).toBeEnabled();
		});

		it("works from the keyboard without opening the task", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			mockedConfirmTaskCompletion.mockResolvedValue(false);
			renderCard(hibernated(), { navigate });

			screen.getByTestId("task-card-quick-cancel").focus();
			await user.keyboard("{Enter}");

			expect(mockedConfirmTaskCompletion).toHaveBeenCalledWith(
				expect.anything(), expect.anything(), "cancelled", expect.anything(), expect.anything(), expect.objectContaining({ alwaysConfirm: true }),
			);
			expect(navigate).not.toHaveBeenCalled();
		});

		it("trades the ✓ for the ✕ — a parked card offers no one-click complete", () => {
			renderCard(hibernated());

			expect(screen.queryByTestId("task-card-quick-complete")).not.toBeInTheDocument();
			expect(screen.getByTestId("task-card-quick-cancel")).toBeInTheDocument();
		});

		it.each([
			["a live task", makeTask({ status: "review-by-user", worktreePath: "/tmp/wt" })],
			["a todo task", makeTask({ status: "todo" })],
			["a completed task", makeTask({ status: "completed" })],
		])("is absent on %s", (_name, task) => {
			renderCard(task);
			expect(screen.queryByTestId("task-card-quick-cancel")).not.toBeInTheDocument();
		});
	});

	describe("cancelled card", () => {
		it("X button asks for confirmation before deleting", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "cancelled" });
			vi.mocked(confirm).mockResolvedValue(false);

			renderCard(task);

			await user.click(screen.getByLabelText("Delete"));

			expect(vi.mocked(confirm)).toHaveBeenCalled();
			expect(mockedApi.request.deleteTask).not.toHaveBeenCalled();
		});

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

	describe("non-todo status menu", () => {

		it("in-progress task does not show Run button", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }));

			expect(screen.queryByRole("button", { name: "Run" })).not.toBeInTheDocument();
		});

		it("in-progress status opens the move menu and closes on a second trigger click", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }));

			await user.click(statusTrigger());
			expect(screen.getByText("Move to")).toBeInTheDocument();
			expect(screen.getByText("To Do")).toBeInTheDocument();
			expect(screen.getByText("Completed")).toBeInTheDocument();
			expect(screen.getByText("Cancelled")).toBeInTheDocument();
			expect(screen.getByText("Has Questions")).toBeInTheDocument();

			// Click the trigger again to close — it's still the first match
			await user.click(statusTrigger());
			expect(screen.queryByText("Move to")).not.toBeInTheDocument();
		});
	});

	describe("narrow viewport (mobile) status sheet", () => {
		/** Stub matchMedia + innerWidth so useNarrowViewport(768) reports a phone. */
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

		beforeEach(() => mockViewport(390));
		afterEach(() => mockViewport(1024));

		it("opens a bottom sheet instead of the anchored popover", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }));

			await user.click(statusTrigger());

			const sheet = screen.getByTestId("task-status-sheet");
			expect(within(sheet).getByText("Move to")).toBeInTheDocument();
			expect(within(sheet).getByText("Has Questions")).toBeInTheDocument();
			expect(within(sheet).getByText("Completed")).toBeInTheDocument();
		});

		it("moves the task from the sheet without opening the card", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			mockedApi.request.moveTask.mockResolvedValue({ ...task, status: "user-questions" });
			renderCard(task, { navigate });

			await user.click(statusTrigger());
			await user.click(within(screen.getByTestId("task-status-sheet")).getByText("Has Questions"));

			await waitFor(() => {
				expect(mockedApi.request.moveTask).toHaveBeenCalledWith(
					expect.objectContaining({ taskId: "t1", newStatus: "user-questions" }),
				);
			});
			expect(screen.queryByTestId("task-status-sheet")).not.toBeInTheDocument();
			// The tap inside the sheet must not bubble into the card click (navigate).
			expect(navigate).not.toHaveBeenCalled();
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

		it("a macOS Ctrl+click on an active task opens only the menu, not the task", async () => {
			const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
			onTestFinished(() => platform.mockRestore());
			const navigate = vi.fn();
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }), { navigate });
			const card = screen.getByText("My task").closest("[draggable]")!;
			fireEvent.contextMenu(card, { clientX: 100, clientY: 200, ctrlKey: true });
			fireEvent.click(card, { ctrlKey: true });

			expect(await screen.findByTestId("task-menu-labels")).toBeInTheDocument();
			expect(navigate).not.toHaveBeenCalled();
		});

		it("clicking active task in split toggles it off", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			renderCard(task, { navigate, isActiveInSplit: true });

			await user.click(screen.getByText("My task"));

			expect(navigate).toHaveBeenCalledWith({
				screen: "project",
				projectId: "p1",
			});
		});

		it("clicking todo task opens detail modal and does not navigate", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "todo" });
			renderCard(task, { navigate });

			// Click the card background (not title or buttons)
			const card = screen.getByText("My task").closest("[draggable]")!;
			await user.click(card);

			expect(navigate).not.toHaveBeenCalled();
			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();
		});

		it("clicking completed task opens detail modal", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "completed" });
			renderCard(task, { navigate });

			const card = screen.getByText("My task").closest("[draggable]")!;
			await user.click(card);

			expect(navigate).not.toHaveBeenCalled();
			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();
		});

		it("clicking cancelled task opens detail modal", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "cancelled" });
			renderCard(task, { navigate });

			const card = screen.getByText("My task").closest("[draggable]")!;
			await user.click(card);

			expect(navigate).not.toHaveBeenCalled();
			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();
		});

		it("clicking active task while moving does not navigate", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			renderCard(task, { navigate, isMoving: true });

			const card = screen.getByText("My task").closest("[draggable]")!;
			await user.click(card);

			expect(navigate).not.toHaveBeenCalled();
		});

		it("clicking completed task while moving does not open detail", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			const task = makeTask({ status: "completed" });
			renderCard(task, { navigate, isMoving: true });

			const card = screen.getByText("My task").closest("[draggable]")!;
			await user.click(card);

			expect(navigate).not.toHaveBeenCalled();
			expect(screen.queryByTestId("task-detail-modal")).not.toBeInTheDocument();
		});
	});

	describe("drag and drop", () => {
		it("calls onDragStart with task id and sets dataTransfer data", () => {
			const onDragStart = vi.fn();
			const task = makeTask({ status: "todo" });
			renderCard(task, { onDragStart });

			const card = screen.getByText("My task").closest("[draggable]")!;
			const mockDataTransfer = {
				setData: vi.fn(),
				effectAllowed: "",
			};
			fireEvent.dragStart(card, { dataTransfer: mockDataTransfer });

			expect(onDragStart).toHaveBeenCalledWith("t1");
			expect(mockDataTransfer.setData).toHaveBeenCalledWith("text/plain", "t1");
		});

		it("closes terminal preview when drag starts", async () => {
			vi.useFakeTimers();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			mockedApi.request.getTerminalPreview.mockResolvedValue("$ hello");

			await act(async () => {
				renderCard(task);
			});

			const card = screen.getByText("My task").closest("[draggable]")!;

			// Trigger hover to open preview
			await act(async () => {
				fireEvent.mouseEnter(card);
				// Advance past the 400ms hover delay
				await vi.advanceTimersByTimeAsync(500);
			});

			// Preview should be open
			expect(mockedApi.request.getTerminalPreview).toHaveBeenCalled();

			// Start dragging — preview should close
			const mockDataTransfer = { setData: vi.fn(), effectAllowed: "" };
			await act(async () => {
				fireEvent.dragStart(card, { dataTransfer: mockDataTransfer });
			});

			// Preview portal should be gone
			expect(screen.queryByText("$ hello")).not.toBeInTheDocument();

			vi.useRealTimers();
		});
	});

	describe("title click and detail modal", () => {
		it("clicking title on todo task opens detail modal", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({ status: "todo" }));

			await user.click(screen.getByText("My task"));

			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();
		});

		it("closing detail modal removes it", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({ status: "todo" }));

			await user.click(screen.getByText("My task"));
			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();

			await user.click(screen.getByText("Close modal"));
			expect(screen.queryByTestId("task-detail-modal")).not.toBeInTheDocument();
		});
	});

	describe("show description button", () => {
		it("shows description button for non-todo task with long description", () => {
			renderCard(makeTask({
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				title: "Short title",
				description: "This is a much longer description that differs from title",
			}));

			expect(screen.getByRole("button", { name: "Show full description" })).toBeInTheDocument();
		});

		it("does not show description button when title equals description", () => {
			renderCard(makeTask({
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				title: "Same",
				description: "Same",
			}));

			expect(screen.queryByRole("button", { name: "Show full description" })).not.toBeInTheDocument();
		});

		it("does not show description button for todo tasks even with long description", () => {
			renderCard(makeTask({
				status: "todo",
				title: "Short title",
				description: "This is a much longer description that differs from title",
			}));

			expect(screen.queryByRole("button", { name: "Show full description" })).not.toBeInTheDocument();
		});

		it("clicking description button opens detail modal", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({
				status: "in-progress",
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
				title: "Short title",
				description: "Long description different from title",
			}));

			await user.click(screen.getByRole("button", { name: "Show full description" }));

			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();
		});

		it("keeps description accessible while preparing", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({
				status: "todo",
				preparing: true,
				title: "Short title",
				description: "This is a much longer description that differs from title",
			}));

			await user.click(screen.getByRole("button", { name: "Show full description" }));

			expect(screen.getByTestId("task-detail-modal")).toBeInTheDocument();
		});

		it("keeps run action disabled while preparing", async () => {
			const user = userEvent.setup();
			const onLaunchVariants = vi.fn();
			renderCard(makeTask({
				status: "todo",
				preparing: true,
				title: "Short title",
				description: "This is a much longer description that differs from title",
			}), { onLaunchVariants });

			const runButton = screen.getByRole("button", { name: "Run" });
			expect(runButton).toBeDisabled();

			await user.click(screen.getByRole("button", { name: "Show full description" }));

			expect(onLaunchVariants).not.toHaveBeenCalled();
		});

		it("shows compact progress bar with current preparing stage", () => {
			renderCard(makeTask({
				status: "in-progress",
				preparing: true,
				preparingStage: "fetching-origin",
				preparingProgress: getPreparingStageProgress("fetching-origin"),
				worktreePath: null,
				branchName: null,
			}));

			expect(screen.getByText("Fetching origin")).toBeInTheDocument();
			expect(screen.getByRole("progressbar", { name: "Preparing…" })).toHaveAttribute(
				"aria-valuenow",
				String(getPreparingStageProgress("fetching-origin")),
			);
		});

		it("opens a still-preparing active task so the main view can show its loading state", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			renderCard(makeTask({
				id: "prep-1",
				status: "in-progress",
				preparing: true,
				preparingStage: "fetching-origin",
				worktreePath: null,
				branchName: null,
			}), { navigate });

			await user.click(screen.getByText("Fetching origin"));

			expect(navigate).toHaveBeenCalledWith({
				screen: "project",
				projectId: project.id,
				activeTaskId: "prep-1",
			});
		});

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

	describe("shutting down state", () => {
		it("shows the muted shutting-down overlay while tearing down", () => {
			renderCard(makeTask({
				status: "review-by-user",
				shuttingDown: true,
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
			}));

			const status = screen.getByRole("status");
			expect(status).toHaveAttribute("aria-busy", "true");
			expect(screen.getByText("Shutting down…")).toBeInTheDocument();
			expect(screen.getByText("Closing session & worktree")).toBeInTheDocument();
			// No fake progress bar — teardown duration is unknowable.
			expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
		});

		it("does not open a shutting-down task on click", async () => {
			const user = userEvent.setup();
			const navigate = vi.fn();
			renderCard(makeTask({
				id: "sd-1",
				status: "review-by-user",
				shuttingDown: true,
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
			}), { navigate });

			await user.click(screen.getByText("Shutting down…"));
			await user.click(screen.getByText("My task"));

			expect(navigate).not.toHaveBeenCalled();
			expect(screen.queryByTestId("task-detail-modal")).not.toBeInTheDocument();
		});

		it("is not draggable while shutting down", () => {
			const { container } = renderCard(makeTask({
				status: "review-by-user",
				shuttingDown: true,
				worktreePath: "/tmp/wt",
				branchName: "dev3/test",
			}));

			const card = container.querySelector("[data-task-id]");
			expect(card).toHaveAttribute("draggable", "false");
		});
	});

	describe("bell badge", () => {
		it("shows bell badge when bellCount > 0", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }), {
				bellCount: 3,
			});

			expect(screen.getByText("3")).toBeInTheDocument();
		});

		it("shows 9+ when bellCount > 9", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }), {
				bellCount: 15,
			});

			expect(screen.getByText("9+")).toBeInTheDocument();
		});

		it("does not show bell badge when bellCount is 0", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }), {
				bellCount: 0,
			});

			expect(screen.queryByText("9+")).not.toBeInTheDocument();
		});

		it("does not show bell badge when bellCount not provided", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }));

			// No bell badge container should exist
			expect(screen.queryByTitle("Terminal bell")).not.toBeInTheDocument();
		});
	});

	describe("dismiss button visibility", () => {
		it("shows dismiss button for todo tasks", () => {
			renderCard(makeTask({ status: "todo" }));
			expect(screen.getByLabelText("Cancel")).toBeInTheDocument();
		});

		it("shows dismiss button for cancelled tasks", () => {
			renderCard(makeTask({ status: "cancelled" }));
			expect(screen.getByLabelText("Delete")).toBeInTheDocument();
		});

		it("does not show dismiss button for in-progress tasks", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }));
			expect(screen.queryByLabelText("Cancel")).not.toBeInTheDocument();
			expect(screen.queryByLabelText("Delete")).not.toBeInTheDocument();
		});

		it("does not show dismiss button for completed tasks", () => {
			renderCard(makeTask({ status: "completed" }));
			expect(screen.queryByLabelText("Cancel")).not.toBeInTheDocument();
			expect(screen.queryByLabelText("Delete")).not.toBeInTheDocument();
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

		it("alerts when both normal and force retry fail", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "user-questions", worktreePath: "/tmp/wt", branchName: "dev3/test" });

			mockedApi.request.moveTask
				.mockRejectedValueOnce(new Error("first"))
				.mockRejectedValueOnce(new Error("second"));

			renderCard(task);

			await user.click(statusTrigger());
			await user.click(screen.getByText("Agent is Working"));

			await waitFor(() => {
				expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining("second"), { taskId: "t1", projectId: "p1" });
			});
		});

		it("tracks task_moved event after successful move", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "todo" });
			const updated = { ...task, status: "cancelled" as TaskStatus };
			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.moveTask.mockResolvedValue(updated);

			renderCard(task);

			await user.click(screen.getByLabelText("Cancel"));

			await waitFor(() => {
				expect(mockedTrackEvent).toHaveBeenCalledWith("task_moved", {
					from_status: "todo",
					to_status: "cancelled",
					agent_name: "unknown",
				});
			});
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

		it("alerts when delete fails", async () => {
			const user = userEvent.setup();
			const task = makeTask({ status: "cancelled" });
			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.deleteTask.mockRejectedValue(new Error("delete failed"));

			renderCard(task);

			await user.click(screen.getByLabelText("Delete"));

			await waitFor(() => {
				expect(vi.mocked(toast.error)).toHaveBeenCalledWith(expect.stringContaining("delete failed"), { taskId: "t1" });
			});
		});
	});

	describe("label chips", () => {
		it("renders assigned labels", () => {
			const task = makeTask({ labelIds: ["lbl-1"] });
			renderCard(task, { projectOverride: projectWithLabels });

			expect(screen.getByText("Bug")).toBeInTheDocument();
		});

		it("renders multiple labels", () => {
			const task = makeTask({ labelIds: ["lbl-1", "lbl-2"] });
			renderCard(task, { projectOverride: projectWithLabels });

			expect(screen.getByText("Bug")).toBeInTheDocument();
			expect(screen.getByText("Feature")).toBeInTheDocument();
		});

		it("shows add label button", () => {
			renderCard(makeTask(), { projectOverride: projectWithLabels });

			expect(screen.getByText("Add label")).toBeInTheDocument();
		});

		it("clicking add label opens label picker", async () => {
			const user = userEvent.setup();
			renderCard(makeTask(), { projectOverride: projectWithLabels });

			await user.click(screen.getByText("Add label"));

			expect(screen.getByTestId("label-picker")).toBeInTheDocument();
		});

		describe("on mobile", () => {
			beforeEach(() => mobileMock.mockReturnValue(true));
			afterEach(() => mobileMock.mockReturnValue(false));

			it("drops the hover-only add label button", () => {
				renderCard(makeTask({ labelIds: ["lbl-1"] }), { projectOverride: projectWithLabels });

				expect(screen.getByText("Bug")).toBeInTheDocument();
				expect(screen.queryByText("Add label")).not.toBeInTheDocument();
			});

			it("still opens the picker by tapping a chip", async () => {
				const user = userEvent.setup();
				renderCard(makeTask({ labelIds: ["lbl-1"] }), { projectOverride: projectWithLabels });

				await user.click(screen.getByText("Bug"));

				expect(screen.getByTestId("label-picker")).toBeInTheDocument();
			});
		});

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

		it("ignores unknown label IDs gracefully", () => {
			const task = makeTask({ labelIds: ["unknown-id"] });
			renderCard(task, { projectOverride: projectWithLabels });

			// Should not crash, no label chips rendered for unknown IDs
			expect(screen.queryByText("Bug")).not.toBeInTheDocument();
		});
	});

	describe("isActiveInSplit styling", () => {
		it("applies accent border/ring classes when isActiveInSplit is true", () => {
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			renderCard(task, { isActiveInSplit: true });

			const card = screen.getByText("My task").closest("[draggable]")!;
			expect(card.className).toContain("border-accent");
			expect(card.className).toContain("ring-2");
		});

		it("does not apply accent styling when isActiveInSplit is false", () => {
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" });
			renderCard(task, { isActiveInSplit: false });

			const card = screen.getByText("My task").closest("[draggable]")!;
			expect(card.className).not.toContain("ring-accent");
			expect(card.className).not.toContain("ring-2");
		});
	});

	describe("card draggability", () => {
		it("card is draggable by default", () => {
			renderCard(makeTask({ status: "todo" }));
			const card = screen.getByText("My task").closest("[draggable]")!;
			expect(card.getAttribute("draggable")).toBe("true");
		});
	});

	describe("menu close on outside click", () => {
		it("closes menu when clicking outside", async () => {
			const user = userEvent.setup();
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }));

			await user.click(statusTrigger());
			expect(screen.getByText("Move to")).toBeInTheDocument();

			// Click outside the menu
			await user.click(document.body);

			await waitFor(() => {
				expect(screen.queryByText("Move to")).not.toBeInTheDocument();
			});
		});
	});

	describe("cancelled card — delete via dropdown", () => {
		it("delete button in dropdown menu triggers deletion", async () => {
			const user = userEvent.setup();
			const dispatch = vi.fn();
			const task = makeTask({ status: "cancelled" });
			vi.mocked(confirm).mockResolvedValue(true);
			mockedApi.request.deleteTask.mockResolvedValue(undefined);

			renderCard(task, { dispatch });

			// Open status dropdown
			await user.click(statusTrigger());

			// Click "Delete" in the dropdown — it's the button with danger text styling
			const allDeleteBtns = screen.getAllByText("Delete");
			// The dropdown Delete button is the one inside the menu (not the dismiss X)
			const dropdownDelete = allDeleteBtns.find(
				(el) => el.closest("[class*='border-t']") !== null,
			)!;
			await user.click(dropdownDelete);

			await waitFor(() => {
				expect(vi.mocked(confirm)).toHaveBeenCalled();
			});

			await waitFor(() => {
				expect(mockedApi.request.deleteTask).toHaveBeenCalledWith({
					taskId: "t1",
					projectId: "p1",
				});
			});
		});
	});

	describe("context menu", () => {
		it("shows the task menu on right-click for active task with worktree", async () => {
			renderCard(makeTask({
				status: "in-progress",
				worktreePath: "/tmp/worktree",
				branchName: "dev3/test",
			}));
			const card = screen.getByText("My task").closest("[draggable]")!;
			fireEvent.contextMenu(card, { clientX: 100, clientY: 200 });

			await waitFor(() => {
				expect(screen.getByTestId("task-menu-labels")).toBeInTheDocument();
			});
			expect(screen.getByTestId("task-menu-openIn")).not.toBeDisabled();
		});

		it("opens for a todo task without a worktree, with the worktree actions disabled", async () => {
			renderCard(makeTask({ status: "todo", worktreePath: null }));
			const card = screen.getByText("My task").closest("[draggable]")!;
			fireEvent.contextMenu(card, { clientX: 100, clientY: 200 });

			await waitFor(() => {
				expect(screen.getByTestId("task-menu-rename")).toBeInTheDocument();
			});
			expect(screen.getByTestId("task-menu-openIn")).toBeDisabled();
			expect(screen.getByTestId("task-menu-copyPath")).toBeDisabled();
		});

		it("calls openInApp when clicking an app under Open in…", async () => {
			renderCard(makeTask({
				status: "in-progress",
				worktreePath: "/tmp/worktree",
				branchName: "dev3/test",
			}));
			const card = screen.getByText("My task").closest("[draggable]")!;
			fireEvent.contextMenu(card, { clientX: 100, clientY: 200 });

			await userEvent.click(await screen.findByTestId("task-menu-openIn"));

			await waitFor(() => {
				expect(screen.getByText("Finder")).toBeInTheDocument();
			});

			await userEvent.click(screen.getByText("Finder"));

			await waitFor(() => {
				expect(mockedApi.request.openInApp).toHaveBeenCalledWith({
					appId: "finder",
					path: "/tmp/worktree",
				});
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

		it("shows custom columns in the move-to dropdown", async () => {
			const user = userEvent.setup();
			renderCard(
				makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test" }),
				{ projectOverride: projectWithCustomColumns },
			);

			await user.click(statusTrigger());

			await waitFor(() => {
				expect(screen.getByText("On Hold")).toBeInTheDocument();
				expect(screen.getByText("Blocked")).toBeInTheDocument();
			});
		});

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

		it("shows the current custom column as disabled with current marker", async () => {
			const user = userEvent.setup();
			renderCard(
				makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "dev3/test", customColumnId: "col-1" }),
				{ projectOverride: projectWithCustomColumns },
			);

			// Card status button now shows custom column name instead of built-in status
			await user.click(statusTrigger());

			await waitFor(() => {
				expect(screen.getByText("Blocked")).toBeInTheDocument();
			});
			// Current custom column is shown in dropdown but disabled
			const onHoldButtons = screen.getAllByText("On Hold");
			// One is the card button, others are in the dropdown
			const dropdownOnHold = onHoldButtons.find((el) => {
				const btn = el.closest("button");
				return btn?.disabled;
			});
			expect(dropdownOnHold).toBeTruthy();
		});
	});

	describe("PR badge", () => {
		it("wraps crowded completed-card signal badges instead of overlapping them", () => {
			renderCard(makeTask({ status: "completed" }), {
				prInfo: {
					number: 42,
					url: "https://github.com/test/repo/pull/42",
					mergeState: { mergeable: "CONFLICTING", status: "DIRTY" },
					reviewState: "approved",
					unresolvedCount: 7,
				},
			});

			expect(screen.getByTestId("task-card-signals")).toHaveClass("flex-wrap");
		});

		it("renders the PR badge in its own status-badge row for active tasks", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }), {
				prInfo: { number: 42, url: "https://github.com/test/repo/pull/42" },
			});

			const badge = screen.getByText("#42").closest("button");
			// The badge belongs to the git compartment of the signal strip, never to
			// the reserved action strip (Open in / Watch / + Variant).
			expect(screen.getByTestId("task-card-status-badges")).toContainElement(badge);
			expect(screen.getByTestId("task-card-signals")).toContainElement(badge);
			expect(screen.getByTestId("task-card-action-row")).not.toContainElement(badge);
		});

		it("shows PR badge when prInfo is provided", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }), {
				prInfo: { number: 42, url: "https://github.com/test/repo/pull/42" },
			});
			expect(screen.getByText("#42")).toBeInTheDocument();
		});

		it("lays the status-badge row out as a wrapping flex row", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }), {
				prInfo: { number: 42, url: "https://github.com/test/repo/pull/42" },
			});

			expect(screen.getByTestId("task-card-status-badges")).toHaveClass("flex", "flex-wrap", "items-center");
			const badge = screen.getByText("#42").closest("button");
			expect(badge).toHaveClass("h-5", "items-center", "leading-none");
			expect(screen.getByText("#42")).toHaveClass("leading-none");
		});

		it("does not show PR badge when prInfo is undefined", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }));
			expect(screen.queryByText(/#\d+.*PR/)).not.toBeInTheDocument();
		});

		it("opens PR URL in new tab on click", async () => {
			const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
			const user = userEvent.setup();
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }), {
				prInfo: { number: 99, url: "https://github.com/test/repo/pull/99" },
			});
			await user.click(screen.getByText("#99"));
			expect(openSpy).toHaveBeenCalledWith("https://github.com/test/repo/pull/99", "_blank");
			openSpy.mockRestore();
		});

		it("has correct tooltip with PR number", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }), {
				prInfo: { number: 123, url: "https://github.com/test/repo/pull/123" },
			});
			const badge = screen.getByText("#123").closest("button");
			expect(badge).toHaveAttribute("aria-label", "Open PR #123");
		});
	});

	describe("reviewed PR link", () => {
		const reviewed = { number: 2067, url: "https://github.com/h0x91b/dev-3.0/pull/2067" };
		const reviewTask = (overrides?: Partial<Task>) => makeTask({
			status: "review-by-user", worktreePath: "/tmp/wt", branchName: "dev3/task-t1",
			taskType: "pr-review", foreignCode: true, existingBranch: "mcaldas/fix/x", reviewedPr: reviewed, ...overrides,
		});

		it("sits in the git signals and opens the reviewed PR without opening, selecting or dragging the card", async () => {
			const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
			const navigate = vi.fn();
			const dispatch = vi.fn();
			const onDragStart = vi.fn();
			const user = userEvent.setup();
			renderCard(reviewTask(), { navigate, dispatch, onDragStart });

			const link = screen.getByTestId("task-card-reviewed-pr-t1");
			expect(screen.getByTestId("task-card-signals")).toContainElement(link);
			expect(link).toHaveAttribute("href", reviewed.url);
			expect(link).toHaveAttribute("draggable", "false");
			await user.click(link);
			expect(openSpy).toHaveBeenCalledWith(reviewed.url, "_blank");
			fireEvent.keyDown(link, { key: "Enter" });
			fireEvent.dragStart(link);
			expect(navigate).not.toHaveBeenCalled();
			expect(onDragStart).not.toHaveBeenCalled();
			openSpy.mockRestore();
		});

		it("does not repeat a PR the task's own badge already shows", () => {
			renderCard(reviewTask(), { prInfo: { number: 2067, url: reviewed.url } });
			expect(screen.getAllByText("#2067")).toHaveLength(1);
			expect(screen.queryByTestId("task-card-reviewed-pr-t1")).not.toBeInTheDocument();
		});

		it("shows both when the task's own PR is a different one", () => {
			renderCard(reviewTask(), { prInfo: { number: 2100, url: "https://github.com/h0x91b/dev-3.0/pull/2100" } });
			expect(screen.getByText("#2100")).toBeInTheDocument();
			expect(screen.getByTestId("task-card-reviewed-pr-t1")).toHaveTextContent("#2067");
		});

		it("renders nothing for an unknown association or an ordinary task", () => {
			renderCard(reviewTask({ reviewedPr: null }));
			expect(screen.queryByTestId("task-card-reviewed-pr-t1")).not.toBeInTheDocument();
		});
	});

	describe("watch toggle", () => {
		it("renders bell outline icon with Watch text for unwatched task", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" }));
			const btn = screen.getByLabelText("Watch — notify on status changes");
			expect(btn).toBeInTheDocument();
			expect(btn.textContent).toContain("Watch");
		});

		it("renders filled bell icon with Watching text for watched task", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test", watched: true }));
			const btn = screen.getByLabelText("Unwatch — stop notifications");
			expect(btn).toBeInTheDocument();
			expect(btn.textContent).toContain("Watching");
		});

		it("calls toggleTaskWatch API on click", async () => {
			const dispatch = vi.fn();
			const task = makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test" });
			const updatedTask = { ...task, watched: true };
			mockedApi.request.toggleTaskWatch.mockResolvedValue(updatedTask);
			renderCard(task, { dispatch });

			const user = userEvent.setup();
			await user.click(screen.getByLabelText("Watch — notify on status changes"));

			expect(mockedApi.request.toggleTaskWatch).toHaveBeenCalledWith({
				taskId: task.id,
				projectId: project.id,
				watched: true,
			});
			await waitFor(() => {
				expect(dispatch).toHaveBeenCalledWith({ type: "updateTask", task: updatedTask });
			});
		});

		it("watched bell icon has text-accent class", () => {
			renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt", branchName: "feat/test", watched: true }));
			const btn = screen.getByLabelText("Unwatch — stop notifications");
			expect(btn.className).toContain("text-accent");
		});
	});

	describe("CI / review badges", () => {
		const reviewTask = () =>
			makeTask({ status: "review-by-colleague", worktreePath: "/tmp/wt", branchName: "feat/test" });

		it("shows no merge/review badge when prInfo carries no status", () => {
			renderCard(reviewTask(), { prInfo: { number: 12, url: "https://example/pr/12" } });
			expect(screen.queryByLabelText(/mergeable/i)).not.toBeInTheDocument();
			expect(screen.queryByLabelText(/PR approved/)).not.toBeInTheDocument();
		});

		it("renders a mergeable badge with tooltip", () => {
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", mergeState: { mergeable: "MERGEABLE", status: "CLEAN" } },
			});
			expect(screen.getByLabelText(/^PR is mergeable/)).toBeInTheDocument();
		});

		it("renders a not-mergeable badge for a conflicting PR", () => {
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", mergeState: { mergeable: "CONFLICTING", status: "DIRTY" } },
			});
			expect(screen.getByLabelText(/not mergeable/i)).toBeInTheDocument();
			expect(screen.getByText("Conflicts")).toBeInTheDocument();
		});

		it("renders a review-approved badge with tooltip", () => {
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", ciStatus: null, reviewState: "approved" },
			});
			const badge = screen.getByLabelText(/PR approved/);
			expect(badge).toHaveClass("h-5", "w-5", "justify-center", "p-0");
			expect(badge.querySelector("svg")).toBeInTheDocument();
		});

		it("keeps the approval badge visible when the PR is not mergeable", () => {
			renderCard(reviewTask(), {
				prInfo: {
					number: 12,
					url: "https://example/pr/12",
					ciStatus: null,
					reviewState: "approved",
					mergeState: { mergeable: "CONFLICTING", status: "DIRTY" },
				},
			});
			expect(screen.getByLabelText(/PR approved/)).toBeInTheDocument();
			expect(screen.getByLabelText(/not mergeable/i)).toBeInTheDocument();
		});

		it("clicking a badge opens the pull request", async () => {
			const user = userEvent.setup();
			const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", mergeState: { mergeable: "MERGEABLE", status: "CLEAN" } },
			});
			await user.click(screen.getByLabelText(/^PR is mergeable/));
			expect(openSpy).toHaveBeenCalledWith("https://example/pr/12", "_blank");
			openSpy.mockRestore();
		});

		it("shows unresolved comments and opens the status popover", async () => {
			renderCard(reviewTask(), {
				prInfo: {
					number: 12,
					url: "https://example/pr/12",
					unresolvedCount: 3,
					checks: [
						{ name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/build" },
					],
				},
			});
			expect(screen.getByLabelText("3 unresolved comments")).toBeInTheDocument();
			await userEvent.hover(screen.getByLabelText("3 unresolved comments"));
			expect(await screen.findByTestId("pr-status-popover")).toHaveTextContent("Checks");
			expect(screen.getByRole("link", { name: "Open details for build" })).toHaveAttribute("href", "https://ci/build");
			await userEvent.click(screen.getByRole("button", { name: "Refresh PR status" }));
			expect(mockedApi.request.refreshTaskPrStatus).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
		});

		it("deep-links unresolved comments through the board callback", async () => {
			const onOpenUnresolvedComments = vi.fn();
			renderCard(reviewTask(), {
				prInfo: {
					number: 12,
					url: "https://example/pr/12",
					unresolvedCount: 3,
				},
				onOpenUnresolvedComments,
			});

			await userEvent.hover(screen.getByLabelText("3 unresolved comments"));
			await userEvent.click(await screen.findByTestId("pr-popover-unresolved"));

			expect(onOpenUnresolvedComments).toHaveBeenCalledWith(expect.objectContaining({ id: "t1" }));
		});

		it("sorts failed checks first and shows merge conflicts in the popover", async () => {
			renderCard(reviewTask(), {
				prInfo: {
					number: 12,
					url: "https://example/pr/12",
					mergeState: { mergeable: "CONFLICTING", status: "DIRTY" },
					checks: [
						{ name: "lint", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: null },
						{ name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: null },
					],
				},
			});
			await userEvent.hover(screen.getByLabelText("Open PR #12"));
			const popover = await screen.findByTestId("pr-status-popover");
			expect(popover).toHaveTextContent("Merge conflict");
			const rows = popover.querySelectorAll("li");
			expect(rows[0]).toHaveTextContent("build");
			expect(rows[1]).toHaveTextContent("lint");
		});

		it("keeps long check lists scrollable and orders failures before pending and passed checks", async () => {
			const checks = [
				{ name: "passed", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: null },
				{ name: "running", status: "IN_PROGRESS", conclusion: null, detailsUrl: null },
				{ name: "failed", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: null },
				...Array.from({ length: 9 }, (_, index) => ({
					name: `extra-${index}`,
					status: "COMPLETED",
					conclusion: "SUCCESS",
					detailsUrl: null,
				})),
			];
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", checks },
			});
			await userEvent.hover(screen.getByLabelText("Open PR #12"));
			const popover = await screen.findByTestId("pr-status-popover");
			const list = screen.getByTestId("pr-check-list");
			expect(list).toHaveClass("max-h-[17.5rem]", "overflow-y-auto");
			const rows = [...list.querySelectorAll("li")];
			expect(rows).toHaveLength(12);
			expect(rows[0]).toHaveTextContent("failed");
			expect(rows[1]).toHaveTextContent("running");
			expect(rows[2]).toHaveTextContent("passed");
			expect(popover).toBeInTheDocument();
		});

		it("keeps the popover open while scrolling its check list", async () => {
			renderCard(reviewTask(), {
				prInfo: {
					number: 12,
					url: "https://example/pr/12",
					checks: Array.from({ length: 12 }, (_, index) => ({
						name: `check-${index}`,
						status: "COMPLETED",
						conclusion: "SUCCESS",
						detailsUrl: null,
					})),
				},
			});
			await userEvent.hover(screen.getByLabelText("Open PR #12"));
			const popover = await screen.findByTestId("pr-status-popover");
			fireEvent.scroll(screen.getByTestId("pr-check-list"));
			expect(popover).toBeInTheDocument();
		});

		it("keeps its anchored position when the pointer enters the portaled popover", async () => {
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", checks: [] },
			});
			const badge = screen.getByLabelText("Open PR #12");
			vi.spyOn(badge, "getBoundingClientRect").mockReturnValue({
				top: 100,
				bottom: 120,
				left: 50,
				right: 100,
				width: 50,
				height: 20,
			} as DOMRect);

			await userEvent.hover(badge);
			const popover = await screen.findByTestId("pr-status-popover");
			const anchoredTop = popover.style.top;

			await userEvent.hover(popover);
			expect(popover).toHaveStyle({ top: anchoredTop });
		});

		it("auto-refreshes an empty PR status after a two-second hover", async () => {
			vi.useFakeTimers();
			try {
				renderCard(reviewTask(), {
					prInfo: { number: 12, url: "https://example/pr/12", checks: [] },
				});
				act(() => {
					fireEvent.mouseEnter(screen.getByLabelText("Open PR #12"));
				});
				expect(screen.getByTestId("pr-status-popover")).toBeInTheDocument();

				await act(async () => {
					vi.advanceTimersByTime(1999);
				});
				expect(mockedApi.request.refreshTaskPrStatus).not.toHaveBeenCalled();

				await act(async () => {
					vi.advanceTimersByTime(1);
				});
				expect(mockedApi.request.refreshTaskPrStatus).toHaveBeenCalledTimes(1);
				expect(mockedApi.request.refreshTaskPrStatus).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
			} finally {
				vi.useRealTimers();
			}
		});

		it("refreshes cached PR status after hover without hiding the cached data", async () => {
			let resolveRefresh!: () => void;
			mockedApi.request.refreshTaskPrStatus.mockImplementation(() => new Promise((resolve) => {
				resolveRefresh = () => resolve({ outcome: "updated" });
			}));
			vi.useFakeTimers();
			try {
				renderCard(reviewTask(), {
					prInfo: {
						number: 12,
						url: "https://example/pr/12",
						unresolvedCount: 2,
						checks: [{ name: "cached-build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: null }],
					},
				});
				act(() => {
					fireEvent.mouseEnter(screen.getByLabelText("Open PR #12"));
				});
				await act(async () => {
					vi.advanceTimersByTime(2000);
				});

				expect(mockedApi.request.refreshTaskPrStatus).toHaveBeenCalledTimes(1);
				expect(screen.getByTestId("pr-status-popover")).toHaveTextContent("cached-build");
				expect(screen.getByRole("button", { name: "Refreshing PR status…" })).toBeDisabled();

				await act(async () => {
					resolveRefresh();
				});
			} finally {
				vi.useRealTimers();
			}
		});

		it("does not auto-refresh when the pointer leaves before the hover delay", async () => {
			vi.useFakeTimers();
			try {
				renderCard(reviewTask(), {
					prInfo: { number: 12, url: "https://example/pr/12", checks: [] },
				});
				const badge = screen.getByLabelText("Open PR #12");
				act(() => {
					fireEvent.mouseEnter(badge);
					fireEvent.mouseLeave(badge);
				});

				await act(async () => {
					vi.advanceTimersByTime(2000);
				});
				expect(mockedApi.request.refreshTaskPrStatus).not.toHaveBeenCalled();
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("PR status on narrow viewport (mobile)", () => {
		const originalInnerWidth = window.innerWidth;
		const originalMatchMedia = window.matchMedia;
		const reviewTask = () =>
			makeTask({ status: "review-by-colleague", worktreePath: "/tmp/wt", branchName: "feat/test" });

		beforeEach(() => {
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

		it("tapping a PR badge opens a bottom sheet instead of the pull request", async () => {
			const user = userEvent.setup();
			const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
			renderCard(reviewTask(), {
				prInfo: {
					number: 12,
					url: "https://example/pr/12",
					checks: [{ name: "build", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/build" }],
				},
			});
			await user.click(screen.getByLabelText("Open PR #12"));
			expect(openSpy).not.toHaveBeenCalled();
			const sheet = await screen.findByTestId("pr-status-sheet");
			expect(sheet).toHaveTextContent("Checks");
			expect(sheet).toHaveTextContent("build");
			expect(screen.queryByTestId("pr-status-popover")).not.toBeInTheDocument();
			openSpy.mockRestore();
		});

		it("the sheet links to the pull request on GitHub", async () => {
			const user = userEvent.setup();
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", ciStatus: null, reviewState: "approved" },
			});
			await user.click(screen.getByLabelText(/PR approved/));
			const link = await screen.findByRole("link", { name: "Open PR #12" });
			expect(link).toHaveAttribute("href", "https://example/pr/12");
		});

		it("refreshes the PR status from the sheet", async () => {
			const user = userEvent.setup();
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", checks: [] },
			});
			await user.click(screen.getByLabelText("Open PR #12"));
			await user.click(await screen.findByRole("button", { name: "Refresh PR status" }));
			expect(mockedApi.request.refreshTaskPrStatus).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" });
		});

		it("auto-refreshes the PR status two seconds after the sheet opens", async () => {
			vi.useFakeTimers();
			try {
				renderCard(reviewTask(), {
					prInfo: { number: 12, url: "https://example/pr/12", checks: [] },
				});
				act(() => {
					fireEvent.click(screen.getByLabelText("Open PR #12"));
				});
				expect(screen.getByTestId("pr-status-sheet")).toBeInTheDocument();

				await act(async () => {
					vi.advanceTimersByTime(1999);
				});
				expect(mockedApi.request.refreshTaskPrStatus).not.toHaveBeenCalled();

				await act(async () => {
					vi.advanceTimersByTime(1);
				});
				expect(mockedApi.request.refreshTaskPrStatus).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it("closes the sheet on backdrop tap", async () => {
			const user = userEvent.setup();
			renderCard(reviewTask(), {
				prInfo: { number: 12, url: "https://example/pr/12", checks: [] },
			});
			await user.click(screen.getByLabelText("Open PR #12"));
			const sheet = await screen.findByTestId("pr-status-sheet");
			fireEvent.pointerDown(sheet);
			await waitFor(() => {
				expect(screen.queryByTestId("pr-status-sheet")).not.toBeInTheDocument();
			});
		});
	});
});

// A draft card must read as "not ready" at a glance and route clicks to the
// New Task popup instead of the read-only detail modal.
describe("TaskCard — drafts", () => {
	beforeEach(() => vi.clearAllMocks());

	it("shows a Draft badge and a dashed border", () => {
		const { container } = renderCard(makeTask({ draft: true }), { onEditDraft: vi.fn() });

		expect(screen.getByTestId("task-card-draft-badge")).toHaveTextContent("Draft");
		expect(container.querySelector("[data-task-id='t1']")?.className).toContain("border-dashed");
	});

	it("offers no Run button", () => {
		renderCard(makeTask({ draft: true }), { onEditDraft: vi.fn() });

		expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
	});

	it("reopens the New Task popup instead of the detail modal", async () => {
		const onEditDraft = vi.fn();
		const task = makeTask({ draft: true });
		renderCard(task, { onEditDraft });

		await userEvent.click(screen.getByText("My task"));

		expect(onEditDraft).toHaveBeenCalledWith(task);
		expect(screen.queryByTestId("task-detail-modal")).toBeNull();
	});

	it("refuses the status menu's active targets instead of opening the launch flow", async () => {
		const onLaunchVariants = vi.fn();
		renderCard(makeTask({ draft: true }), { onEditDraft: vi.fn(), onLaunchVariants });

		await userEvent.click(statusTrigger());
		// The second click is on the menu's "Agent is Working" row, not the rail.
		await userEvent.click(screen.getByText("Agent is Working"));

		expect(onLaunchVariants).not.toHaveBeenCalled();
		expect(vi.mocked(toast.error)).toHaveBeenCalled();
	});

	it("leaves an ordinary To Do card opening the detail modal", async () => {
		const onEditDraft = vi.fn();
		renderCard(makeTask(), { onEditDraft });

		await userEvent.click(screen.getByText("My task"));

		expect(onEditDraft).not.toHaveBeenCalled();
		expect(screen.getByTestId("task-detail-modal")).toBeTruthy();
	});
});

describe("coordinator card", () => {
	const coordinator = (overrides?: Partial<Task>) =>
		makeTask({ taskType: "coordinator", ...overrides });
	const lineage = (childCount: number, onFilterByChildren: (() => void) | null = null): CardLineage =>
		({ parentLabel: null, parentTitle: null, childCount, onFilterByParent: null, onFilterByChildren });

	it("names the role in an accent band, so colour alone need not carry it", () => {
		renderCard(coordinator());
		const band = screen.getByTestId("task-role-band");

		expect(band).toHaveTextContent(/coordinator/i);
		expect(band.className).toContain("bg-accent-fill");
		expect(band.className).toContain("text-white");
	});

	it("carries identity in an accent halo, not a dashed second border", () => {
		const { container } = renderCard(coordinator());
		const card = container.querySelector("[data-task-id='t1']");

		expect(card?.className).not.toContain("border-dashed");
		expect(card?.className).toContain("border-transparent");
		expect(card?.className).toContain("rgb(var(--accent)/0.5)");
		expect(screen.queryByTestId("task-card-coordinator-badge")).toBeNull();
	});

	it("states the created count once, in the band, and filters by it", async () => {
		const onFilter = vi.fn();
		renderCard(coordinator(), { lineage: lineage(4, onFilter) });

		expect(screen.getByTestId("task-role-band-count")).toHaveTextContent("4");
		expect(screen.queryByTestId("task-card-lineage-children")).toBeNull();
		await userEvent.click(screen.getByTestId("task-role-band-count"));
		expect(onFilter).toHaveBeenCalledOnce();
	});

	it("leaves an ordinary card unmarked", () => {
		const { container } = renderCard(makeTask(), { lineage: lineage(2) });

		expect(screen.queryByTestId("task-role-band")).toBeNull();
		expect(screen.getByTestId("task-card-lineage-children")).toHaveTextContent("2");
		expect(container.querySelector("[data-task-id='t1']")?.className).not.toContain("--accent");
	});
});

describe("card footer bar", () => {
	it("tints from a theme surface token, not a hard-coded black", () => {
		renderCard(makeTask());
		const footer = screen.getByTestId("task-card-action-row").parentElement;

		expect(footer?.className).toContain("bg-base/50");
		expect(footer?.className).not.toMatch(/bg-black/);
	});
});

describe("board-cleanup card", () => {
	it("names the role in a neutral band; dashed and danger stay off the card", () => {
		const { container } = renderCard(makeTask({ taskType: "board-cleanup" }));
		const band = screen.getByTestId("task-role-band");
		const card = container.querySelector("[data-task-id='t1']");

		expect(band).toHaveAttribute("data-role", "board-cleanup");
		expect(band.className).toContain("bg-role-neutral/30");
		expect(band.className).not.toMatch(/danger|accent/);
		expect(card?.className).not.toContain("border-dashed");
		expect(screen.queryByTestId("task-card-board-cleanup-badge")).toBeNull();
	});
});

describe("hibernated card", () => {
	function hibernated(overrides?: Partial<Task>): Task {
		return makeTask({
			status: "review-by-user",
			worktreePath: "/tmp/wt",
			branchName: "feat/x",
			hibernated: true,
			...overrides,
		});
	}

	it("says 'hibernated' on the card, so greyness alone need not carry it", () => {
		renderCard(hibernated());

		expect(screen.getByTestId("task-card-hibernated-badge")).toHaveTextContent(/hibernated/i);
	});

	it("greys the card out", () => {
		const { container } = renderCard(hibernated());
		const card = container.querySelector("[data-task-id='t1']");

		expect(card?.className).toContain("grayscale");
	});

	it("cannot be dragged", () => {
		const { container } = renderCard(hibernated());
		const card = container.querySelector("[data-task-id='t1']");

		expect(card).toHaveAttribute("draggable", "false");
	});

	it("refuses to open the status menu, so the column cannot be changed", () => {
		const { container } = renderCard(hibernated());
		const trigger = container.querySelector("[data-testid='task-card-rail'] button");

		expect(trigger).toBeDisabled();
	});

	it("keeps a terminal move live on the rail: ✕ Cancel in the ✓'s place", () => {
		renderCard(hibernated());

		expect(screen.getByTestId("task-card-quick-cancel")).toBeEnabled();
		expect(screen.queryByTestId("task-card-quick-complete")).toBeNull();
	});

	it("leaves a live card draggable and un-greyed", () => {
		const { container } = renderCard(hibernated({ hibernated: false }));
		const card = container.querySelector("[data-task-id='t1']");

		expect(card).toHaveAttribute("draggable", "true");
		expect(screen.queryByTestId("task-card-hibernated-badge")).toBeNull();
	});
});

describe("disconnected card", () => {
	function disconnected(overrides?: Partial<Task>): Task {
		return makeTask({
			status: "in-progress",
			worktreePath: "/tmp/wt",
			branchName: "feat/x",
			runtimeState: { runtime: "idle", updatedAt: 1 },
			...overrides,
		});
	}

	it("says 'No agent' on the card and greys it out", () => {
		const { container } = renderCard(disconnected());

		expect(screen.getByTestId("task-card-no-agent-badge")).toHaveTextContent("No agent");
		expect(container.querySelector("[data-task-id='t1']")?.className).toContain("grayscale");
	});

	it("says 'No agent' on a running task whose agent exited, and greys it out", () => {
		const { container } = renderCard(disconnected({
			runtimeState: { runtime: "running", updatedAt: 1 },
			agentExitedAt: "2026-11-13T10:00:00.000Z",
		}));

		expect(screen.getByTestId("task-card-no-agent-badge")).toHaveTextContent("No agent");
		expect(container.querySelector("[data-task-id='t1']")?.className).toContain("grayscale");
	});

	it("says PAUSED on the rail of a card in Agent is Working with no agent", () => {
		renderCard(disconnected());

		expect(screen.getByTestId("task-card-rail-word")).toHaveTextContent("PAUSED");
	});

	it("stays a normal card otherwise — a dead session forbids nothing", () => {
		const { container } = renderCard(disconnected());

		expect(container.querySelector("[data-task-id='t1']")).toHaveAttribute("draggable", "true");
		expect(container.querySelector("[data-testid='task-card-rail'] button")).not.toBeDisabled();
	});

	it("says nothing while the session is running", () => {
		const { container } = renderCard(disconnected({ runtimeState: { runtime: "running", updatedAt: 1 } }));

		expect(screen.queryByTestId("task-card-no-agent-badge")).toBeNull();
		expect(container.querySelector("[data-task-id='t1']")?.className).not.toContain("grayscale");
	});

	it("defers to hibernation rather than badging the same card twice", () => {
		renderCard(disconnected({ hibernated: true }));

		expect(screen.getByTestId("task-card-hibernated-badge")).toBeInTheDocument();
		expect(screen.queryByTestId("task-card-no-agent-badge")).toBeNull();
	});
});

describe("TaskCard — native terminal backend mark", () => {
	it("marks a native-backed task next to its title", () => {
		renderCard(makeTask({ terminalBackend: "native" }));

		expect(screen.getByTestId("task-card-native-backend")).toHaveAttribute(
			"aria-label",
			"Native terminal backend",
		);
	});

	it("stays quiet for an explicit tmux task and for a legacy unmarked one", () => {
		const { unmount } = renderCard(makeTask({ terminalBackend: "tmux" }));
		expect(screen.queryByTestId("task-card-native-backend")).toBeNull();
		unmount();

		renderCard(makeTask());
		expect(screen.queryByTestId("task-card-native-backend")).toBeNull();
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

	it("shows nothing when the task has no dev-server data", () => {
		renderCard(active());
		expect(screen.queryByTestId("task-card-dev-control")).toBeNull();
	});

	it("labels a running server with its lowest port and opens that port", async () => {
		const open = vi.spyOn(window, "open").mockImplementation(() => null);
		renderCard(active(), { devServer: summary() });

		const control = screen.getByTestId("task-card-dev-control");
		expect(control).toHaveAttribute("data-dev-state", "running");
		expect(control).toHaveTextContent(":5173");

		await userEvent.click(within(control).getByRole("button", { name: /port 5173/i }));
		expect(open).toHaveBeenCalledWith("http://localhost:5173", "_blank");
		open.mockRestore();
	});

	it("reads a running server with no listener yet as starting", () => {
		renderCard(active(), { devServer: summary({ ports: [] }) });
		expect(screen.getByTestId("task-card-dev-control")).toHaveAttribute("data-dev-state", "starting");
	});

	// The card stays one control however many servers a task declares: a dot, a
	// port and a count. Anything per-server belongs in the task's own header.
	it("counts the running servers when a task declares several", () => {
		renderCard(active(), { devServer: summary({
			declaredCount: 3,
			runningCount: 2,
			ports: [5173],
			servers: [
				{ name: "dev", isDefault: true, running: true, ports: [5173] },
				{ name: "api", isDefault: false, running: true, ports: [8080] },
				{ name: "worker", isDefault: false, running: false, ports: [] },
			],
		}) });

		expect(screen.getByTestId("task-card-dev-count").textContent).toBe("2/3");
		expect(screen.getByTestId("task-card-dev-control").textContent).toContain(":5173");
	});

	it("shows no count for a single-server task", () => {
		renderCard(active(), { devServer: summary() });
		expect(screen.queryByTestId("task-card-dev-count")).toBeNull();
	});

	// The pill opens the DEFAULT server, not whichever one happens to be first
	// in the list — the front end is what the user means by "open the app".
	it("opens the default server's port even when another started first", () => {
		renderCard(active(), { devServer: summary({
			declaredCount: 2,
			runningCount: 2,
			ports: [8080, 5173],
			servers: [
				{ name: "api", isDefault: false, running: true, ports: [8080] },
				{ name: "dev", isDefault: true, running: true, ports: [5173] },
			],
		}) });

		expect(screen.getByTestId("task-card-dev-control").textContent).toContain(":5173");
	});

	it("disappears entirely when the server is stopped", () => {
		renderCard(active(), { devServer: summary({ running: false, ports: [] }) });
		expect(screen.queryByTestId("task-card-dev-control")).toBeNull();
	});

	it("flags a squatted assigned port", () => {
		renderCard(active(), { devServer: summary({ running: false, ports: [], conflictPorts: [5173] }) });
		expect(screen.getByTestId("task-card-dev-control")).toHaveAttribute("data-dev-state", "conflict");
	});

	it("stops the server without asking for confirmation", async () => {
		const { api } = await import("../../rpc");
		renderCard(active(), { devServer: summary() });

		await userEvent.click(within(screen.getByTestId("task-card-dev-control")).getByRole("button", { name: /stop the dev server/i }));
		// `all`: a card-level stop is coarse on purpose — it takes down every dev
		// server of the task, never one of several.
		expect(api.request.stopDevServer).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", all: true });
	});
});

describe("TaskCard ports popover", () => {
	it("lists every port in a popover bounded to the viewport, without opening the task", async () => {
		const navigate = vi.fn();
		const open = vi.spyOn(window, "open").mockImplementation(() => null);
		const ports = Array.from({ length: 60 }, (_, i) => ({ port: 51400 + i, pid: 100 + i, processName: "node" }));
		renderCard(makeTask({ status: "in-progress", worktreePath: "/tmp/wt" }), { ports, navigate });

		await userEvent.click(screen.getByRole("button", { name: "60 ports" }));
		const popover = screen.getByTestId("task-card-ports-popover");
		// A test suite opens dozens of listeners; the list scrolls instead of
		// running off the screen.
		expect(popover.className).toMatch(/max-h-\[min\(24rem,calc\(100vh-2rem\)\)\]/);
		expect(popover).toHaveClass("overflow-y-auto");
		expect(within(popover).getAllByRole("button")).toHaveLength(60);

		await userEvent.click(within(popover).getByText(":51459"));
		expect(open).toHaveBeenCalledWith("http://localhost:51459", "_blank");
		expect(navigate).not.toHaveBeenCalled();
		open.mockRestore();
	});
});

describe("task age stamps", () => {
	it("puts the creation and last-activity stamps in the identity row", () => {
		const createdAt = new Date(Date.now() - 6 * 86_400_000).toISOString();
		const movedAt = new Date(Date.now() - 3 * 60_000).toISOString();
		renderCard(makeTask({ status: "in-progress", createdAt, movedAt }));
		const identity = screen.getByTestId("task-card-identity");

		expect(within(identity).getByTestId("task-card-age-t1-created")).toHaveTextContent("6d");
		const activity = within(identity).getByTestId("task-card-age-t1-activity");
		expect(activity).toHaveTextContent("3m");
		expect(activity).toHaveAttribute("data-freshness", "live");
	});

	it("shows a never-moved To Do task's age on both stamps", () => {
		const createdAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
		renderCard(makeTask({ createdAt, movedAt: undefined }));

		expect(screen.getByTestId("task-card-age-t1-created")).toHaveTextContent("2d");
		expect(screen.getByTestId("task-card-age-t1-activity")).toHaveTextContent("2d");
	});
});
