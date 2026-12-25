import { act, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import TaskContextMenu from "../TaskContextMenu";
import { I18nProvider } from "../../i18n";
import type { Project, Task } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			setTaskLabels: vi.fn(),
			setTaskPriority: vi.fn().mockResolvedValue([]),
			setTaskHidden: vi.fn().mockResolvedValue([]),
			toggleTaskWatch: vi.fn().mockResolvedValue({ id: "t1" }),
			hibernateTask: vi.fn().mockResolvedValue({ task: { id: "t1" }, freedRssBytes: 0 }),
			resumeTask: vi.fn().mockResolvedValue("ws://localhost:9999?session=t1"),
			restartDev3Task: vi.fn().mockResolvedValue({ id: "t1" }),
			deleteTask: vi.fn().mockResolvedValue(undefined),
			moveTaskToProject: vi.fn().mockResolvedValue(undefined),
			moveTaskToCustomColumn: vi.fn(),
			moveTask: vi.fn(),
			getAvailableApps: vi.fn().mockResolvedValue([{ id: "finder", name: "Finder", macAppName: "Finder" }]),
			openInApp: vi.fn().mockResolvedValue(undefined),
			clearTaskLaunchAfter: vi.fn().mockResolvedValue({ id: "t1" }),
		},
	},
}));

vi.mock("../../confirm", () => ({ confirm: vi.fn().mockResolvedValue(true), ConfirmHost: () => null }));
vi.mock("../../analytics", () => ({ trackEvent: vi.fn(), agentNameFromId: vi.fn(() => "unknown") }));
vi.mock("../TaskDetailModal", () => ({
	default: ({ autoRename }: { autoRename?: boolean }) => (
		<div data-testid="task-detail-modal">{autoRename ? "renaming" : "details"}</div>
	),
}));
vi.mock("../LabelPicker", () => ({
	default: () => <div data-testid="label-picker" />,
	LabelPickerPanel: () => <input data-testid="label-picker-panel" />,
}));
vi.mock("../MoveToProjectPicker", () => ({
	default: () => <div data-testid="move-project-picker" />,
	MoveToProjectPanel: () => <div data-testid="move-project-panel" />,
}));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";
import { installTaskMenuBuiltins } from "../../task-menu/__tests__/install-builtins";
import { getTaskMenuRegistry } from "../../task-menu/registry";
import { getAppRoot } from "../../plugins/root";
import type { Context } from "cordis";

// The menu's rows come from the taskMenu slot; every test starts on a fresh root with its built-ins.
beforeEach(installTaskMenuBuiltins);

const mockedApi = vi.mocked(api);

const project: Project = {
	id: "p1",
	name: "Proj",
	path: "/tmp/p1",
	labels: [{ id: "l1", name: "Bug", color: "#ef4444" }],
} as unknown as Project;

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		seq: 1,
		projectId: "p1",
		title: "My task",
		description: "My task",
		status: "in-progress",
		worktreePath: "/tmp/worktree",
		branchName: "dev3/test",
		createdAt: Date.now(),
		...overrides,
	} as Task;
}

function renderMenu(task: Task = makeTask(), onOpenTask = vi.fn()) {
	const onClose = vi.fn();
	render(
		<I18nProvider>
			<TaskContextMenu
				task={task}
				project={project}
				dispatch={vi.fn()}
				pos={{ x: 40, y: 60 }}
				onClose={onClose}
				onOpenTask={onOpenTask}
				testId="task-menu"
			/>
		</I18nProvider>,
	);
	return { onClose, onOpenTask };
}

describe("TaskContextMenu", () => {
	beforeEach(() => vi.clearAllMocks());

	it("confirms before deleting", async () => {
		renderMenu();
		await userEvent.click(screen.getByTestId("task-menu-delete"));
		await waitFor(() => expect(confirm).toHaveBeenCalled());
		await waitFor(() => expect(mockedApi.request.deleteTask).toHaveBeenCalled());
	});

	it("restarts a dev3 task as a new conversation, never through the terminal resume", async () => {
		renderMenu(makeTask({ agentId: "builtin-dev3" }));
		await userEvent.click(screen.getByRole("menuitem", { name: "Restart conversation…" }));
		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "Start a new conversation?", confirmLabel: "Start new conversation" }));
		await waitFor(() => expect(mockedApi.request.restartDev3Task).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1" }));
		expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
	});

	it("confirms the terminal replacement and restarts through managed resume", async () => {
		const { onClose } = renderMenu();
		await userEvent.click(screen.getByRole("menuitem", { name: "Restart agent session…" }));
		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
			title: "Restart agent session?",
			message: expect.stringContaining("All terminal panes close"),
			confirmLabel: "Restart and resume",
			info: expect.objectContaining({ projectId: "p1" }),
		}));
		await waitFor(() => expect(mockedApi.request.resumeTask).toHaveBeenCalledWith({ taskId: "t1", restart: true }));
		expect(onClose).toHaveBeenCalled();
		expect(mockedApi.request.hibernateTask).not.toHaveBeenCalled();
	});

	it("leaves the session alone when restart is cancelled", async () => {
		vi.mocked(confirm).mockResolvedValueOnce(false);
		renderMenu();
		await userEvent.click(screen.getByTestId("task-menu-restartSession"));
		expect(mockedApi.request.resumeTask).not.toHaveBeenCalled();
	});

	it("shows the refusal instead of claiming restart succeeded", async () => {
		const errorToast = vi.spyOn(toast, "error").mockImplementation(() => {});
		vi.mocked(api.request.resumeTask).mockRejectedValueOnce(new Error("No saved conversation. Nothing was stopped."));
		try {
			renderMenu();
			await userEvent.click(screen.getByTestId("task-menu-restartSession"));
			await waitFor(() => expect(errorToast).toHaveBeenCalledWith("No saved conversation. Nothing was stopped.", { taskId: "t1" }));
		} finally {
			errorToast.mockRestore();
		}
	});
});

// R1 (Seq 2003 review 2003-010): "Move to → Agent is Working" on a To Do card must
// open the launch dialog; a bare moveTask is refused by the lifecycle.
describe("TaskContextMenu → start a To Do card", () => {
	it("hands the start to the launch dialog, sending no moveTask", async () => {
		startAutoClock();
		const { LAUNCH_REQUESTED_EVENT } = await import("../../utils/moveTaskToStatus");
		const listener = vi.fn();
		window.addEventListener(LAUNCH_REQUESTED_EVENT, listener);
		try {
			renderMenu(makeTask({ status: "todo", worktreePath: null }));
			await userEvent.hover(screen.getByText("Move to"));
			await userEvent.click(await screen.findByText("Agent is Working"));
			await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
			expect((listener.mock.calls[0]![0] as CustomEvent).detail.targetStatus).toBe("in-progress");
			expect(mockedApi.request.moveTask).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener(LAUNCH_REQUESTED_EVENT, listener);
		}
	});
});

describe("TaskContextMenu on a phone", () => {
	const width = window.innerWidth;
	const matchMedia = window.matchMedia;
	beforeEach(() => {
		vi.clearAllMocks();
		Object.defineProperty(window, "innerWidth", { configurable: true, value: 400 });
		window.matchMedia = ((query: string) => ({
			...matchMedia(query),
			matches: query.includes("max-width"),
		})) as typeof window.matchMedia;
	});
	afterEach(() => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
		window.matchMedia = matchMedia;
	});

	it("keeps listening while its sheet is up, so unloading the sheet's plugin takes the sheet down", async () => {
		const fiber = getAppRoot().plugin({
			name: "sheet-owner",
			inject: ["taskMenu"],
			apply: (ctx: Context) =>
				void ctx.taskMenu.register({ id: "probe:sheet", region: "open", label: () => "Probe sheet", submenu: { flyout: () => null, sheet: () => <div data-testid="probe-sheet" /> } }),
		});
		await waitFor(() => expect(getTaskMenuRegistry().get("probe:sheet")).toBeTruthy());
		// The host clears `pos` when the menu closes for the sheet, as cards and rows do.
		function Host() {
			const [pos, setPos] = useState<{ x: number; y: number } | null>({ x: 0, y: 0 });
			return <TaskContextMenu task={makeTask()} project={project} dispatch={vi.fn()} pos={pos} onClose={() => setPos(null)} onOpenTask={vi.fn()} testId="task-menu" />;
		}
		render(<I18nProvider><Host /></I18nProvider>);
		await userEvent.click(screen.getByTestId("task-menu-probe:sheet"));
		expect(await screen.findByTestId("probe-sheet")).toBeInTheDocument();
		expect(screen.queryByTestId("task-menu")).not.toBeInTheDocument();
		await act(async () => {
			await fiber.dispose();
		});
		expect(screen.queryByTestId("probe-sheet")).not.toBeInTheDocument();
	});
});
