import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Task } from "../../../shared/types";
import type { Dev3RunView } from "../../../shared/dev3-task-runs";
import { I18nProvider } from "../../i18n";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { CONTEXT_PANEL_ID } from "../context-panel";
import { activateTaskPanel, closeTaskPanel, DOCK_BODY_ATTR, getTaskDock, openTaskPanel, resolveActiveTab, setTaskDockSeat } from "../dock-store";
import { OUTPUT_PANEL_ID, showTaskRunOutput } from "../output-panel";
import { SESSION_PANEL_ID } from "../session-panel";
import { hideServerLog, refreshTaskRuns } from "../task-runs";
import { installTaskPanelBuiltins } from "./install-builtins";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listDev3Runs: vi.fn(),
			readDev3RunLog: vi.fn(),
			getDevServerStatus: vi.fn(() => Promise.resolve({ servers: [] })),
			stopDevServer: vi.fn(),
			stopDev3Script: vi.fn(),
			getTaskReview: vi.fn(() => Promise.resolve(null)),
		},
	},
}));

import { api } from "../../rpc";

const task = { id: "t1", projectId: "p1", agentId: "builtin-dev3", configId: "dev3-never-ask" } as unknown as Task;

function run(overrides: Partial<Dev3RunView>): Dev3RunView {
	return { kind: "script", name: "make test", running: false, exitCode: null, stopped: false, startedAt: "2026-12-12T00:00:00Z", restarted: false, logPath: "/x.log", ...overrides };
}

function Screen() {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[task]} />
			<div className="flex"><TaskDock taskId="t1" covered={false} canDock /></div>
		</I18nProvider>
	);
}

beforeEach(async () => {
	localStorage.clear();
	vi.mocked(api.request.listDev3Runs).mockReset().mockResolvedValue([]);
	vi.mocked(api.request.readDev3RunLog).mockReset().mockResolvedValue({ text: "", cursor: null, reset: false, skipped: false });
	vi.mocked(api.request.stopDevServer).mockReset().mockResolvedValue(undefined as never);
	vi.mocked(api.request.stopDev3Script).mockReset().mockResolvedValue(undefined as never);
	await installTaskPanelBuiltins();
});

describe("output panel", () => {
	it("opens on the run that was just started and tails its log", async () => {
		vi.mocked(api.request.listDev3Runs).mockResolvedValue([
			run({ kind: "dev-server", name: "web", running: true }),
			run({ kind: "script", name: "make test", exitCode: 2 }),
		]);
		vi.mocked(api.request.readDev3RunLog).mockResolvedValue({ text: "FAIL a.test.ts", cursor: null, reset: false, skipped: false });
		render(<Screen />);
		act(() => showTaskRunOutput("t1", { kind: "script", name: "make test" }));
		await act(() => refreshTaskRuns("t1", "p1"));

		expect(getTaskDock("t1").active).toBe(OUTPUT_PANEL_ID);
		await waitFor(() => expect(screen.getByTestId("task-output-state")).toHaveTextContent("Exited with 2"));
		await waitFor(() => expect(screen.getByTestId("task-output-log")).toHaveTextContent("FAIL a.test.ts"));
		expect(api.request.readDev3RunLog).toHaveBeenCalledWith(expect.objectContaining({ taskId: "t1", projectId: "p1", kind: "script", name: "make test" }));
		expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
	});

	it("stops a running dev server through stopDevServer and a script through stopDev3Script", async () => {
		vi.mocked(api.request.listDev3Runs).mockResolvedValue([run({ kind: "dev-server", name: "web", running: true })]);
		render(<Screen />);
		act(() => showTaskRunOutput("t1", { kind: "dev-server", name: "web" }));
		await act(() => refreshTaskRuns("t1", "p1"));
		fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
		await waitFor(() => expect(api.request.stopDevServer).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", server: "web" }));

		vi.mocked(api.request.listDev3Runs).mockResolvedValue([run({ kind: "script", name: "make lint", running: true })]);
		act(() => showTaskRunOutput("t1", { kind: "script", name: "make lint" }));
		await act(() => refreshTaskRuns("t1", "p1"));
		fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
		await waitFor(() => expect(api.request.stopDev3Script).toHaveBeenCalledWith({ taskId: "t1", projectId: "p1", name: "make lint" }));
	});

	it("shows a server's log by itself, and leaves the user's own choice alone until there is news", async () => {
		render(<Screen />);
		act(() => openTaskPanel("t1", SESSION_PANEL_ID));
		const see = async (...runs: Dev3RunView[]) => {
			vi.mocked(api.request.listDev3Runs).mockResolvedValue(runs);
			await act(() => refreshTaskRuns("t1", "p1"));
			return getTaskDock("t1").active;
		};
		const web = (startedAt: string, overrides: Partial<Dev3RunView> = {}) => run({ kind: "dev-server", name: "web", running: true, startedAt, ...overrides });
		const failed = { running: false, exitCode: 1 };

		expect(await see(web("1"))).toBe(OUTPUT_PANEL_ID);
		// Another tab picked by hand holds through a plain restart, and until the next start.
		act(() => activateTaskPanel("t1", SESSION_PANEL_ID));
		expect(await see(web("2", { restarted: true }))).toBe(SESSION_PANEL_ID);
		expect(await see(web("3"))).toBe(OUTPUT_PANEL_ID);
		// Hide holds through a start too; only a failure brings the log back, once.
		fireEvent.click(screen.getByTestId("task-output-hide"));
		expect(getTaskDock("t1").active).toBe(SESSION_PANEL_ID);
		expect(await see(web("4"))).toBe(SESSION_PANEL_ID);
		expect(await see(web("4", failed))).toBe(OUTPUT_PANEL_ID);
		act(() => activateTaskPanel("t1", SESSION_PANEL_ID));
		expect(await see(web("4", failed))).toBe(SESSION_PANEL_ID);
	});

	it.each([
		["Output was the last pick", SESSION_PANEL_ID, false, false],
		["Session is pinned beside it", CONTEXT_PANEL_ID, true, false],
		["Session is pinned and the log was hidden", CONTEXT_PANEL_ID, true, true],
	])("opens behind the panel the user types in: %s", async (_case, typedIn, pinned, hidden) => {
		const body = document.body.appendChild(document.createElement("div"));
		body.setAttribute(DOCK_BODY_ATTR, "t1");
		const field = body.appendChild(document.createElement("textarea"));
		openTaskPanel("t1", SESSION_PANEL_ID);
		if (pinned) openTaskPanel("t1", CONTEXT_PANEL_ID, { activate: false });
		else {
			openTaskPanel("t1", OUTPUT_PANEL_ID, { reveal: true });
			closeTaskPanel("t1", OUTPUT_PANEL_ID);
		}
		setTaskDockSeat("t1", {}, body, { dockable: true, pinned: pinned ? { panelId: SESSION_PANEL_ID, element: document.createElement("div") } : null });
		if (hidden) hideServerLog("t1");
		field.focus();

		vi.mocked(api.request.listDev3Runs).mockResolvedValue([run({ kind: "dev-server", name: "web", running: true })]);
		await refreshTaskRuns("t1", "p1");
		const { active, open } = getTaskDock("t1");
		const onScreen = resolveActiveTab("t1", open.filter((id) => !pinned || id !== SESSION_PANEL_ID), active);
		body.remove();
		expect(open).toContain(OUTPUT_PANEL_ID);
		expect(onScreen).toBe(typedIn);
	});
});
