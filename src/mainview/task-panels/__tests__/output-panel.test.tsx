import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Task } from "../../../shared/types";
import type { Dev3RunView } from "../../../shared/dev3-task-runs";
import { I18nProvider } from "../../i18n";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { CONTEXT_PANEL_ID } from "../context-panel";
import { setTaskPanelSlot } from "../dock-layout";
import { activateTaskPanel, closeTaskPanel, DOCK_BODY_ATTR, DOCK_COLUMN_ATTR, getTaskDock, hideTaskTab, isTaskDockAway, openTaskPanel, setTaskDockSeat, toggleTaskDockHiddenFor } from "../dock-store";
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

function Screen({ dev3, paneWidth }: { dev3?: boolean; paneWidth?: number }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[task]} />
			<div className="flex"><TaskDock taskId="t1" covered={false} canDock dev3={dev3} paneWidth={paneWidth} /></div>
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

		expect(getTaskDock("t1").recent[0]).toBe(OUTPUT_PANEL_ID);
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
			return getTaskDock("t1").recent[0];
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
		expect(getTaskDock("t1").recent[0]).toBe(SESSION_PANEL_ID);
		expect(await see(web("4"))).toBe(SESSION_PANEL_ID);
		expect(await see(web("4", failed))).toBe(OUTPUT_PANEL_ID);
		act(() => activateTaskPanel("t1", SESSION_PANEL_ID));
		expect(await see(web("4", failed))).toBe(SESSION_PANEL_ID);
	});

	it("keeps a hidden log off screen when it is alone on its side, until a server fails", async () => {
		act(() => {
			setTaskPanelSlot(SESSION_PANEL_ID, "left");
			openTaskPanel("t1", SESSION_PANEL_ID);
		});
		render(<Screen />);
		const see = async (overrides: Partial<Dev3RunView> = {}) => {
			vi.mocked(api.request.listDev3Runs).mockResolvedValue([run({ kind: "dev-server", name: "web", running: true, ...overrides })]);
			await act(() => refreshTaskRuns("t1", "p1"));
		};
		await see();
		expect(isTaskDockAway("t1", "right")).toBe(false);

		act(() => hideServerLog("t1"));
		expect(isTaskDockAway("t1", "right")).toBe(true);
		act(() => toggleTaskDockHiddenFor("t1"));
		act(() => toggleTaskDockHiddenFor("t1"));
		expect([isTaskDockAway("t1", "left"), isTaskDockAway("t1", "right")]).toEqual([false, true]);
		// Never drawn: only the dock's state matters here.
		act(() => {
			openTaskPanel("t1", CONTEXT_PANEL_ID);
			closeTaskPanel("t1", CONTEXT_PANEL_ID);
		});
		expect(isTaskDockAway("t1", "right")).toBe(true);

		await see({ running: false, exitCode: 1 });
		expect(isTaskDockAway("t1", "right")).toBe(false);
	});

	it("keeps a hidden log out of an open drawer when its last neighbour is hidden", () => {
		render(<Screen dev3 paneWidth={1000} />);
		act(() => {
			openTaskPanel("t1", SESSION_PANEL_ID);
			openTaskPanel("t1", OUTPUT_PANEL_ID, { reveal: true });
		});
		act(() => hideServerLog("t1"));
		expect(isTaskDockAway("t1", "right")).toBe(false);

		act(() => hideTaskTab("t1", SESSION_PANEL_ID, [SESSION_PANEL_ID, OUTPUT_PANEL_ID]));
		expect(isTaskDockAway("t1", "right")).toBe(true);
		expect(screen.queryByTestId("task-dock")).toBeNull();
	});

	it("keeps a lone log hidden when storage refuses the write", () => {
		render(<Screen />);
		act(() => openTaskPanel("t1", OUTPUT_PANEL_ID, { reveal: true }));
		const stored = localStorage;
		vi.stubGlobal("localStorage", {
			getItem: (key: string) => stored.getItem(key),
			setItem: () => {
				throw new Error("quota");
			},
			removeItem: (key: string) => stored.removeItem(key),
		});
		act(() => hideServerLog("t1"));
		vi.unstubAllGlobals();
		expect(isTaskDockAway("t1", "right")).toBe(true);
	});

	it.each([
		["Output was the last pick", false],
		["the log was hidden", true],
	])("opens behind the panel the user types in: %s", async (_case, hidden) => {
		const body = document.body.appendChild(document.createElement("div"));
		body.setAttribute(DOCK_BODY_ATTR, "t1");
		body.setAttribute(DOCK_COLUMN_ATTR, "right");
		const field = body.appendChild(document.createElement("textarea"));
		openTaskPanel("t1", SESSION_PANEL_ID);
		openTaskPanel("t1", OUTPUT_PANEL_ID, { reveal: true });
		closeTaskPanel("t1", OUTPUT_PANEL_ID);
		setTaskDockSeat("t1", {}, { right: body }, { dockable: true });
		if (hidden) hideServerLog("t1");
		field.focus();

		vi.mocked(api.request.listDev3Runs).mockResolvedValue([run({ kind: "dev-server", name: "web", running: true })]);
		await refreshTaskRuns("t1", "p1");
		const { recent, open } = getTaskDock("t1");
		body.remove();
		expect(open).toContain(OUTPUT_PANEL_ID);
		expect(recent[0]).toBe(SESSION_PANEL_ID);
	});
});
