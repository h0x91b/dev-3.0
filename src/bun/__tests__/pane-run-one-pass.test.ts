/**
 * Two `dev3 pane run` calls at once on a main window with room for exactly one more pane:
 * the room check and the split share one pass of the task's layout queue, so the second
 * run sees the pane the first one added and goes elsewhere instead of overfilling the right half.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "../../shared/types";
import { parseLayoutCells, planMainHalfLayout } from "../../shared/main-half-layout";

const mocks = vi.hoisted(() => ({
	runDir: vi.fn(),
	panes: [] as string[],
	stored: "",
	nextId: 2,
	splitTaskPaneRaw: vi.fn(),
	openTaskPaneWindow: vi.fn(),
	HALF: { name: "half" },
	SPLIT: { name: "split" },
}));

const SIZE = { width: 120, height: 24 };
const layoutNow = () => planMainHalfLayout({ ...SIZE, paneIds: mocks.panes })!.layout;

vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../data", () => ({
	getProject: vi.fn(async () => ({ id: "p1" })),
	getTask: vi.fn(async () => ({ sessionState: { panes: [{ main: true, paneId: "%0" }] } })),
}));
vi.mock("../native-task-panes", () => ({ nativeTaskPaneCommands: vi.fn(), nativeTaskPanesState: vi.fn(), nativeTaskPaneLayout: vi.fn(), setNativeTaskPaneLayout: vi.fn() }));
vi.mock("../task-aux-panes", () => ({
	splitTaskPaneRaw: mocks.splitTaskPaneRaw,
	openTaskPaneWindow: mocks.openTaskPaneWindow,
	closeTaskPane: vi.fn(),
	auxPurposeOfCommand: () => null,
}));
vi.mock("../pane-run-store", async (importOriginal) => ({ ...(await importOriginal<typeof import("../pane-run-store")>()), paneRunDir: mocks.runDir }));
vi.mock("../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	MAIN_HALF_LAYOUT_FORMAT: mocks.HALF,
	PANE_SPLIT_LAYOUT_FORMAT: mocks.SPLIT,
	PANE_START_COMMAND_FORMAT: { formatString: "", parse: () => [] },
	TMUX_MAIN_HALF_LAYOUT_OPTION: "@dev3_main_half_layout",
	TMUX_MAIN_HALF_ARRANGEMENT_OPTION: "@dev3_main_half_arrangement",
	TmuxError: class TmuxError extends Error {},
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: {
		listPanes: vi.fn(async (format: unknown) => {
			const layout = layoutNow();
			const cells = parseLayoutCells(layout)!;
			if (format === mocks.HALF) {
				return mocks.panes.map((paneId, paneIndex) => ({ windowId: "@1", windowActive: true, paneIndex, paneId, zoomed: false, stored: mocks.stored, layout }));
			}
			return mocks.panes.map((paneId) => ({ windowId: "@1", paneId, width: cells.panes.get(paneId)!.width, height: cells.panes.get(paneId)!.height, dead: false, agentTag: "", startCommand: paneId === "%0" ? "claude" : "run" }));
		}),
		selectLayout: vi.fn(async () => {}),
		setWindowOption: vi.fn(async (_window: string, _option: string, value: string) => {
			mocks.stored = value;
		}),
	},
}));

import { startPaneRun } from "../task-pane-runs";

const TASK = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", seq: 7, worktreePath: "/wt" } as unknown as Task;
let dir = "";

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-pane-run-pass-"));
	mocks.runDir.mockReturnValue(dir);
	// Main plus one run: 120x24 holds two right rows of at least 8, so exactly one more fits.
	mocks.panes = ["%0", "%1"];
	mocks.stored = layoutNow();
	mocks.nextId = 2;
	mocks.splitTaskPaneRaw.mockImplementation(async () => {
		await new Promise((resolve) => setTimeout(resolve, 5));
		const paneId = `%${mocks.nextId++}`;
		mocks.panes = [...mocks.panes, paneId];
		return { backend: "tmux", paneId };
	});
	mocks.openTaskPaneWindow.mockResolvedValue({ backend: "tmux", paneId: "%50" });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("two parallel pane runs", () => {
	it("the first fills the last row of the right half, the second goes to a window of its own", async () => {
		const start = () => startPaneRun({ task: TASK, command: "sleep 1", placement: "auto", selfPaneId: "%0", cwd: "/wt", env: {} });
		const [first, second] = await Promise.all([start(), start()]);

		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledTimes(1);
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0]).toMatchObject({ tmuxTarget: "%1", placement: "below" });
		expect(mocks.openTaskPaneWindow).toHaveBeenCalledTimes(1);
		expect(first.paneId).toBe("%2");
		expect(second.paneId).toBe("%50");
		expect(mocks.panes).toHaveLength(3);
	});
});
