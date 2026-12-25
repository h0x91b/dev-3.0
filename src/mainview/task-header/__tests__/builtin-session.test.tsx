import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { applyBuiltinPlugins, resetPluginsForTests } from "../../plugins/runtime";
import { getAppRoot } from "../../plugins/root";
import { syncHiddenControlsFromGlobalSettings } from "../../hidden-controls";
import type { Project, Task } from "../../../shared/types";
import { ACTIVE_STATUSES } from "../../../shared/types";
import type { TaskBranchStatusController } from "../../components/task-info-panel/useTaskBranchStatus";
import { BUILTIN_TASK_HEADER_PLUGIN } from "../builtins";
import { _resetHostTmuxForTests } from "../../hooks/useHostTmux";
import { api } from "../../rpc";
import { focusHarnessChat } from "../../harness/chat-selection";
import { DEV3_AGENT } from "../../../shared/dev3-agent";
import type { TaskSessionController } from "../useTaskSession";
import { TaskHeaderProvider, TaskHeaderRegionItems, type TaskHeaderLayout, type TaskHeaderSurface } from "../scope";

vi.mock("../../rpc", () => ({ api: { request: { getAgents: vi.fn(async () => []), getNativeTerminalAvailability: vi.fn(async () => ({ tmuxSupported: true })) } } }));
vi.mock("../../harness/chat-selection", async (original) => ({ ...await original<object>(), focusHarnessChat: vi.fn() }));
vi.mock("../../components/ScheduledMessagesChip", () => ({ default: () => <i data-testid="scheduled-chip" /> }));
vi.mock("../../components/task-info-panel/TaskPaneControls", () => ({
	default: ({ compact }: { compact?: boolean }) => <i data-testid="pane-controls" data-compact={String(!!compact)} />,
}));

const baseTask = { id: "t1", projectId: "p1", title: "Task", status: "in-progress", worktreePath: "/wt" } as Task;
const project = { id: "p1", name: "Project" } as Project;
const DESKTOP: TaskHeaderLayout = { compact: false, collapsed: true, tight: false, narrow: false };
const NARROW: TaskHeaderLayout = { ...DESKTOP, narrow: true };

function controller(): TaskSessionController {
	return {
		openSpawnAgent: vi.fn(),
		openTerminal: vi.fn(async () => {}),
		openingTerminal: false,
		openMigrateToDev3: vi.fn(),
		openBugHunters: vi.fn(),
		openScheduleMessage: vi.fn(),
		hibernate: vi.fn(async () => {}),
		hibernating: false,
		dialogs: null,
	};
}

function renderSession({ task = baseTask, layout = DESKTOP, surface = "bar" as TaskHeaderSurface, session = controller(), closeSheet = vi.fn() } = {}) {
	render(
		<I18nProvider>
			<TaskHeaderProvider
				value={{
					scope: { task, project, dispatch: vi.fn(), navigate: vi.fn() },
					layout,
					isTaskActive: ACTIVE_STATUSES.includes(task.status), resolvedProject: project,
					git: {} as TaskBranchStatusController,
					session,
					closeSheet,
					variants: [],
				}}
			>
				<div data-testid="bar">
					<TaskHeaderRegionItems region="session" surface={surface} />
				</div>
			</TaskHeaderProvider>
		</I18nProvider>,
	);
	return session;
}

function labels(): string[] {
	return Array.from(screen.getByTestId("bar").querySelectorAll("[aria-label], [data-testid]"), (el) =>
		el.getAttribute("aria-label") ?? (el as HTMLElement).dataset.testid!);
}

function hide(ids: string[], simplifiedMode = false) {
	syncHiddenControlsFromGlobalSettings({ simplifiedMode, personalHiddenControls: ids as never });
}

beforeEach(() => {
	resetPluginsForTests();
	applyBuiltinPlugins([], [BUILTIN_TASK_HEADER_PLUGIN]);
	hide([]);
});

describe("session items", () => {
	it("draws the desktop session bar in its fixed order", () => {
		renderSession();
		expect(labels()).toEqual([
			"Spawn a swarm of read-only bug hunters in the right pane",
			"Add another agent to this task",
			"Message agent",
			"Hibernate",
			"scheduled-chip",
			"pane-controls",
		]);
	});

	it("leaves out a control the user hid, and keeps the rest", () => {
		hide(["bug-hunters", "hibernate", "tmux-pane-controls"]);
		renderSession();
		expect(screen.queryByTestId("task-hibernate-button")).toBeNull();
		expect(screen.queryByTestId("pane-controls")).toBeNull();
		expect(screen.getByTestId("scheduled-chip")).toBeInTheDocument();
		expect(screen.getAllByRole("button")).toHaveLength(2);
	});

	it("draws what a dev3 task serves: + Agent beside it, messages later, scheduled ones, and hibernate", () => {
		renderSession({ task: { ...baseTask, agentId: "builtin-dev3" } as Task });
		expect(labels()).toEqual(["New terminal", "Add another agent to this task", "Message agent", "Hibernate", "scheduled-chip"]);
	});

	it("offers no + Agent on a dev3 task that cannot open a tmux terminal or is not running", () => {
		for (const extra of [{ terminalBackend: "native" }, { hibernated: true }, { preparing: true }]) {
			renderSession({ task: { ...baseTask, agentId: "builtin-dev3", ...extra } as Task });
			expect(labels(), JSON.stringify(extra)).not.toContain("Add another agent to this task");
			expect(labels(), JSON.stringify(extra)).not.toContain("New terminal");
			cleanup();
		}
	});

	it("opens the user's own terminal from the bar and from the phone's sheet, which closes first", () => {
		const task = { ...baseTask, agentId: "builtin-dev3" } as Task;
		const bar = renderSession({ task });
		fireEvent.click(screen.getByTestId("task-new-terminal"));
		expect(bar.openTerminal).toHaveBeenCalledOnce();
		cleanup();
		const closeSheet = vi.fn();
		const sheet = renderSession({ task, layout: NARROW, surface: "sheet", closeSheet });
		fireEvent.click(screen.getByTestId("task-actions-new-terminal"));
		expect(sheet.openTerminal).toHaveBeenCalledOnce();
		expect(closeSheet).toHaveBeenCalledOnce();
	});

	it("offers no new terminal once a Windows host says it has no tmux", async () => {
		_resetHostTmuxForTests();
		vi.mocked(api.request.getNativeTerminalAvailability).mockResolvedValueOnce({ tmuxSupported: false } as never);
		renderSession({ task: { ...baseTask, agentId: "builtin-dev3" } as Task });
		await waitFor(() => expect(screen.queryByTestId("task-new-terminal")).toBeNull());
		_resetHostTmuxForTests();
	});

	it("shows only the pane controls once the task has no live session", () => {
		renderSession({ task: { ...baseTask, status: "completed" } as Task });
		expect(labels()).toEqual(["pane-controls"]);
	});

	it("folds the labels when compact and the pane controls when tight", () => {
		renderSession({ layout: { ...DESKTOP, compact: true, tight: true } });
		expect(screen.queryByText("Message")).toBeNull();
		expect(screen.getByTestId("pane-controls").dataset.compact).toBe("true");
	});

	it("runs the header's one controller from the bar", () => {
		const session = renderSession();
		for (const button of screen.getAllByRole("button")) fireEvent.click(button);
		expect(session.openBugHunters).toHaveBeenCalledOnce();
		expect(session.openSpawnAgent).toHaveBeenCalledOnce();
		expect(session.openScheduleMessage).toHaveBeenCalledOnce();
		expect(session.hibernate).toHaveBeenCalledOnce();
	});

	it("draws nothing on the narrow summary bar", () => {
		renderSession({ layout: NARROW });
		expect(screen.getByTestId("bar").textContent).toBe("");
		expect(labels()).toEqual([]);
	});

	it("gives the sheet Find bugs, + Agent and Hibernate rows, ignoring personal hiding", () => {
		hide(["bug-hunters", "spawn-agent", "hibernate"]);
		renderSession({ layout: NARROW, surface: "sheet" });
		expect(labels()).toEqual(["task-actions-bug-hunters", "task-actions-spawn-agent", "task-actions-hibernate"]);
	});

	it("drops the sheet rows under Simplified Mode", () => {
		hide([], true);
		renderSession({ layout: NARROW, surface: "sheet" });
		expect(labels()).toEqual([]);
	});

	it("closes the sheet before the hibernate flow asks", () => {
		const closeSheet = vi.fn();
		const session = renderSession({ layout: NARROW, surface: "sheet", closeSheet });
		fireEvent.click(screen.getByTestId("task-actions-hibernate"));
		expect(closeSheet).toHaveBeenCalledOnce();
		expect(session.hibernate).toHaveBeenCalledOnce();
	});

	it("isolates a crashing session item: the rest of the bar keeps rendering", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		function Crash(): never {
			throw new Error("boom");
		}
		await act(async () => {
			await getAppRoot().plugin({
				name: "crashing-session-item",
				inject: ["taskHeader"],
				apply(ctx: Context) {
					ctx.taskHeader.register({ id: "builtin:session.crash-test", region: "session", label: "taskHeaderItem.status.watch", order: -1, component: Crash });
				},
			});
		});
		renderSession();
		expect(screen.getByTestId("task-hibernate-button")).toBeInTheDocument();
		expect(screen.getByTestId("pane-controls")).toBeInTheDocument();
		expect(error.mock.calls.some((call) => String(call[0]).includes("builtin:session.crash-test crashed"))).toBe(true);
		error.mockRestore();
	});
});

describe("Migrate to dev3 Agent", () => {
	const coordinator = { ...baseTask, taskType: "coordinator" } as Task;
	const offerDev3 = (on: boolean) => vi.mocked(api.request.getAgents).mockResolvedValue(on ? [DEV3_AGENT] : []);

	it("leads the bar of a coordinator whose terminal is primary, while dev3 is offered", async () => {
		offerDev3(true);
		const session = renderSession({ task: coordinator });
		fireEvent.click(await screen.findByRole("button", { name: "Migrate to dev3 Agent" }));
		expect(session.openMigrateToDev3).toHaveBeenCalledOnce();
		expect(labels()[0]).toBe("Migrate to dev3 Agent");
		expect(screen.getByText("Migrate to dev3 Agent")).toBeInTheDocument();
	});

	it("stays away from standard tasks, a chat already primary, native terminals and a hidden dev3", async () => {
		offerDev3(true);
		for (const task of [baseTask, { ...coordinator, primaryChatId: "c1" }, { ...coordinator, terminalBackend: "native" }] as Task[]) {
			renderSession({ task });
			await act(async () => {});
			expect(screen.queryByTestId("task-migrate-dev3")).toBeNull();
			cleanup();
		}
		offerDev3(false);
		renderSession({ task: coordinator });
		await act(async () => {});
		expect(screen.queryByTestId("task-migrate-dev3")).toBeNull();
	});

	it("does not read a chat that only asked to become main as a migration", async () => {
		offerDev3(true);
		const task = { ...coordinator, harnessChats: [{ id: "c1", configId: "dev3-ask-changes", handoff: { state: "preparing" }, promoteOnHandoff: { from: null } }] } as Task;
		renderSession({ task });
		expect(await screen.findByRole("button", { name: "Migrate to dev3 Agent" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Migrating…" })).toBeNull();
	});

	it("reads as progress while the summary runs, and a click shows that chat instead of a second migration", async () => {
		offerDev3(true);
		const task = { ...coordinator, harnessChats: [{ id: "c1", configId: "dev3-ask-changes", handoff: { state: "preparing" }, promoteOnHandoff: { from: null, migrate: true } }] } as Task;
		const session = renderSession({ task });
		fireEvent.click(await screen.findByRole("button", { name: "Migrating…" }));
		expect(session.openMigrateToDev3).not.toHaveBeenCalled();
		expect(focusHarnessChat).toHaveBeenCalledWith("t1", "c1");
	});

	it("gives the narrow sheet a Migrate row that closes the sheet first", async () => {
		offerDev3(true);
		const closeSheet = vi.fn();
		const session = renderSession({ task: coordinator, layout: NARROW, surface: "sheet", closeSheet });
		fireEvent.click(await screen.findByTestId("task-actions-migrate-dev3"));
		expect(closeSheet).toHaveBeenCalledOnce();
		expect(session.openMigrateToDev3).toHaveBeenCalledOnce();
	});
});

