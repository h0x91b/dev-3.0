import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { applyBuiltinPlugins, resetPluginsForTests } from "../../plugins/runtime";
import { getAppRoot } from "../../plugins/root";
import { syncHiddenControlsFromGlobalSettings } from "../../hidden-controls";
import type { Project, Task } from "../../../shared/types";
import { ACTIVE_STATUSES } from "../../../shared/types";
import type { TaskBranchStatusController } from "../../components/task-info-panel/useTaskBranchStatus";
import { BUILTIN_TASK_HEADER_PLUGIN } from "../builtins";
import { api } from "../../rpc";
import { focusHarnessChat } from "../../harness/chat-selection";
import { DEV3_AGENT } from "../../../shared/dev3-agent";
import type { TaskSessionController } from "../useTaskSession";
import { TaskHeaderProvider, TaskHeaderRegionItems, type TaskHeaderLayout, type TaskHeaderSurface } from "../scope";

vi.mock("../../rpc", () => ({ api: { request: { getAgents: vi.fn(async () => []), getNativeTerminalAvailability: vi.fn(async () => ({ tmuxSupported: true })) } } }));
const beside = vi.hoisted(() => ({ shown: true, selected: false }));
vi.mock("../../harness/chat-selection", async (original) => ({ ...await original<object>(), focusHarnessChat: vi.fn(), useDev3TaskTerminal: () => beside }));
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
	it("offers no + Agent on a dev3 task that cannot open a tmux terminal or is not running", () => {
		for (const extra of [{ terminalBackend: "native" }, { hibernated: true }, { preparing: true }]) {
			renderSession({ task: { ...baseTask, agentId: "builtin-dev3", ...extra } as Task });
			expect(labels(), JSON.stringify(extra)).not.toContain("Add another agent to this task");
			expect(labels().includes("New terminal"), JSON.stringify(extra)).toBe("terminalBackend" in extra);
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

	it("offers the pane buttons on a dev3 task only while its terminal is in front of the chat", () => {
		const task = { ...baseTask, agentId: "builtin-dev3", userTerminal: { backend: "tmux", openedAt: "1" } } as Task;
		for (const selected of [false, true]) {
			beside.selected = selected;
			renderSession({ task });
			expect(screen.queryAllByTestId("pane-controls")).toHaveLength(selected ? 1 : 0);
			cleanup();
		}
	});

	it("closes the sheet before the Bug Hunters window opens, so Enter never launches hunters from behind it", () => {
		const closeSheet = vi.fn();
		const session = renderSession({ layout: NARROW, surface: "sheet", closeSheet });
		fireEvent.click(screen.getByTestId("task-actions-bug-hunters"));
		expect(closeSheet).toHaveBeenCalledOnce();
		expect(session.openBugHunters).toHaveBeenCalledOnce();
	});

	it("closes the sheet before the hibernate flow asks", () => {
		const closeSheet = vi.fn();
		const session = renderSession({ layout: NARROW, surface: "sheet", closeSheet });
		fireEvent.click(screen.getByTestId("task-actions-hibernate"));
		expect(closeSheet).toHaveBeenCalledOnce();
		expect(session.hibernate).toHaveBeenCalledOnce();
	});

	it("closes the sheet before the + Agent window opens, so Enter never starts an agent from behind it", () => {
		const closeSheet = vi.fn();
		const session = renderSession({ layout: NARROW, surface: "sheet", closeSheet });
		fireEvent.click(screen.getByTestId("task-actions-spawn-agent"));
		expect(closeSheet).toHaveBeenCalledOnce();
		expect(session.openSpawnAgent).toHaveBeenCalledOnce();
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

	it("reads as progress while the summary runs, and a click shows that chat instead of a second migration", async () => {
		offerDev3(true);
		const task = { ...coordinator, harnessChats: [{ id: "c1", configId: "dev3-ask-changes", handoff: { state: "preparing" }, promoteOnHandoff: { from: null, migrate: true } }] } as Task;
		const session = renderSession({ task });
		fireEvent.click(await screen.findByRole("button", { name: "Migrating…" }));
		expect(session.openMigrateToDev3).not.toHaveBeenCalled();
		expect(focusHarnessChat).toHaveBeenCalledWith("t1", "c1");
	});
});

