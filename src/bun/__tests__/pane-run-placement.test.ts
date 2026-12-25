/**
 * pane-run-placement (seq 2124) — reading the live layout for `dev3 pane run`.
 *
 * What must hold, per backend: the main pane is found by identity (the caller's
 * pane, then the task's agent pane) and never by focus; only dev3's own output
 * panes are split candidates, so a second agent or a user's shell is never
 * resized; tmux candidates come from the main pane's window only; and a native
 * task never reaches tmux.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";
import { createSplitTree, serializeSplitTree } from "../../shared/split-tree";

const { FakeTmuxError } = vi.hoisted(() => ({
	FakeTmuxError: class FakeTmuxError extends Error {
		constructor(readonly args: string[], readonly exitCode: number, readonly stderr: string) {
			super(`tmux failed (exit ${exitCode})`);
			this.name = "TmuxError";
		}
	},
}));

const mocks = vi.hoisted(() => ({
	tmuxListPanes: vi.fn(),
	nativeTaskPaneCommands: vi.fn(),
	nativeTaskPanesState: vi.fn(),
}));

vi.mock("../native-task-panes", () => ({
	nativeTaskPaneCommands: mocks.nativeTaskPaneCommands,
	nativeTaskPanesState: mocks.nativeTaskPanesState,
}));

vi.mock("../tmux", () => ({
	PANE_SPLIT_LAYOUT_FORMAT: { formatString: "", parse: () => [] },
	TmuxError: FakeTmuxError,
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: { listPanes: mocks.tmuxListPanes },
}));

import { decidePaneRunSplit, type PaneRunPlacementRequest } from "../pane-run-placement";
import type { MainHalfWindow } from "../main-half-layout";

const TMUX_TASK = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", seq: 7, worktreePath: "/wt" } as unknown as Task;
const NATIVE_TASK = { ...TMUX_TASK, terminalBackend: "native" } as unknown as Task;

const RUN = (n: number) => `'/home/u/.dev3.0/bin/dev3' '__pane-run' '/tmp/runs' 'run-${String(n).padStart(12, "0")}'`;

function row(paneId: string, width: number, height: number, startCommand: string, extra: Record<string, unknown> = {}) {
	return { windowId: "@1", paneId, width, height, dead: false, agentTag: "", startCommand, ...extra };
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.tmuxListPanes.mockResolvedValue([]);
	mocks.nativeTaskPaneCommands.mockResolvedValue([]);
	mocks.nativeTaskPanesState.mockResolvedValue(null);
	layoutWindow = unmanaged;
});

const unmanaged: MainHalfWindow = { mainAlive: true, managed: false, deferred: false, appendTarget: null, mainWindowActive: true, paneIds: [], others: [], size: null, arrangement: "rows", native: null };

/** The main window as `withMainHalfLayout` hands it to the placement. */
let layoutWindow: MainHalfWindow = unmanaged;
const decide = (request: PaneRunPlacementRequest) => decidePaneRunSplit(request, layoutWindow);

/** A managed main window of `size` holding main plus `others` right-hand panes. */
const managed = (size: { cols: number; rows: number }, others: number) => ({
	...unmanaged,
	managed: true,
	appendTarget: `%${others}`,
	paneIds: Array.from({ length: others + 1 }, (_, i) => `%${i}`),
	size,
	others: Array.from({ length: others }, (_, i) => ({ paneId: `%${i + 1}`, cols: 80, rows: 10 })),
});

describe("decidePaneRunSplit in a window dev3 lays out", () => {
	it("never splits inside a full managed window: the run goes to an overflow window, else a new one", async () => {
		// 120x24 with two reviewers: a third right pane would leave rows of 7.
		layoutWindow = managed({ cols: 120, rows: 24 }, 3);
		const mainRows = [row("%0", 60, 24, "claude"), row("%2", 59, 11, RUN(1)), row("%3", 59, 12, RUN(2))];
		mocks.tmuxListPanes.mockResolvedValue(mainRows);
		expect(await decide({ task: TMUX_TASK, socket: "dev3", selfPaneId: "%0", below: false })).toMatchObject({ kind: "new-window" });

		mocks.tmuxListPanes.mockResolvedValue([...mainRows, row("%8", 200, 50, RUN(3), { windowId: "@2" })]);
		expect(await decide({ task: TMUX_TASK, socket: "dev3", selfPaneId: "%0", below: false })).toMatchObject({ kind: "split", target: { paneId: "%8" } });
	});
});

describe("decidePaneRunSplit on tmux", () => {
	it("splits an output pane, never the agent or a user's pane, once one exists", async () => {
		mocks.tmuxListPanes.mockResolvedValue([
			row("%0", 149, 80, "claude"),
			row("%2", 150, 40, RUN(1)),
			// A user shell that is bigger than anything else is still not ours to split.
			row("%3", 150, 39, "zsh"),
		]);
		const decision = await decide({ task: TMUX_TASK, socket: "dev3", selfPaneId: "%0", below: false });
		expect(decision).toMatchObject({ kind: "split", target: { paneId: "%2", plan: { splitsMain: false } } });
	});

	it("falls back to the oldest tagged agent pane, then the oldest pane — never the focused one", async () => {
		mocks.tmuxListPanes.mockResolvedValue([row("%9", 200, 50, "zsh"), row("%5", 200, 50, "codex", { agentTag: "1" })]);
		const tagged = await decide({ task: TMUX_TASK, socket: "dev3", selfPaneId: null, below: false });
		expect(tagged).toMatchObject({ target: { paneId: "%5" } });

		mocks.tmuxListPanes.mockResolvedValue([row("%9", 200, 50, "zsh"), row("%5", 200, 50, "zsh")]);
		const oldest = await decide({ task: TMUX_TASK, socket: "dev3", selfPaneId: null, below: false });
		expect(oldest).toMatchObject({ target: { paneId: "%5" } });
	});

	it("never overflows into a window that holds anything besides dev3 output", async () => {
		mocks.tmuxListPanes.mockResolvedValue([
			row("%0", 49, 30, "claude"),
			row("%1", 50, 14, RUN(1)),
			row("%2", 50, 15, RUN(2)),
			row("%5", 110, 32, RUN(3), { windowId: "@2" }),
			row("%6", 110, 32, "zsh", { windowId: "@2" }),
		]);
		const decision = await decide({ task: TMUX_TASK, socket: "dev3", selfPaneId: "%0", below: false });
		expect(decision.kind).toBe("new-window");
	});
});

describe("decidePaneRunSplit on native", () => {
	it("protects the task's first pane even when the CLI was called from elsewhere", async () => {
		mocks.nativeTaskPanesState.mockResolvedValue({
			taskId: NATIVE_TASK.id,
			activePaneId: "pane-1",
			layout: serializeSplitTree(createSplitTree()),
			panes: [{ paneId: "pane-1", cols: 200, rows: 50, alive: true }],
		});
		mocks.nativeTaskPaneCommands.mockResolvedValue([{ paneId: "pane-1", command: ["claude"] }]);
		const decision = await decide({ task: NATIVE_TASK, socket: "dev3", selfPaneId: null, below: false });
		expect(decision).toMatchObject({ target: { paneId: "pane-1", orientation: "horizontal", plan: { splitsMain: true } } });
	});
});
