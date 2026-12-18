/**
 * agent-column — where "+ Agent" and a woken task put extra agent panes.
 *
 * What must hold: the anchors come from the given main/column pane ids, never from
 * focus; the first agent splits the main pane to the right; later ones split the
 * bottom pane of the last column and the rows are re-cut equally; a full column
 * opens a new full-height column and restores the widths; panes that are not
 * agents are never split or resized; a missing main pane falls back to the old
 * split of the active pane; a failed resize keeps the pane that opened.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";
import { createSplitTree, splitCreatedBySplitting, splitPane } from "../../shared/split-tree";

const mocks = vi.hoisted(() => ({
	listPanes: vi.fn(),
	resizePane: vi.fn(),
	displayMessage: vi.fn(),
	resizeWindow: vi.fn(),
	unsetWindowOption: vi.fn(),
	splitTaskPane: vi.fn(),
	nativeTaskPaneLayout: vi.fn(),
	nativeTaskPanesState: vi.fn(),
	setNativeTaskPaneLayout: vi.fn(),
	backend: vi.fn(() => "tmux"),
}));

vi.mock("../tmux", async () => ({
	parseWindowLayout: (await vi.importActual<typeof import("../tmux/formats")>("../tmux/formats")).parseWindowLayout,
	AGENT_COLUMN_LAYOUT_FORMAT: { formatString: "" },
	WINDOW_SIZE_FORMAT: { formatString: "" },
	TmuxError: class TmuxError extends Error {
		constructor(readonly stderr = "") {
			super("tmux failed");
		}
	},
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: {
		listPanes: mocks.listPanes,
		resizePane: mocks.resizePane,
		displayMessage: mocks.displayMessage,
		resizeWindow: mocks.resizeWindow,
		unsetWindowOption: mocks.unsetWindowOption,
	},
}));
vi.mock("../task-aux-panes", () => ({ splitTaskPane: mocks.splitTaskPane }));
vi.mock("../native-task-panes", () => ({
	nativeTaskPaneLayout: mocks.nativeTaskPaneLayout,
	nativeTaskPanesState: mocks.nativeTaskPanesState,
	setNativeTaskPaneLayout: mocks.setNativeTaskPaneLayout,
}));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.backend }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { equalizeNativeColumn, giveWindowRoom, nativeColumnRatios, splitAgentColumnPane } from "../agent-column";

const TASK = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", seq: 7, worktreePath: "/wt" } as unknown as Task;
const LAUNCH = {
	task: TASK,
	cwd: "/wt",
	socket: "dev3",
	tmuxCommand: "bash run.sh",
	nativeLaunch: { executable: "bash", argv: ["run.sh"] },
};

function row(paneId: string, left: number, top: number, width: number, height: number, extra: Record<string, unknown> = {}) {
	return { windowId: "@1", paneId, left, top, width, height, dead: false, zoomed: false, layout: "", ...extra };
}

/** Main on the left, one column of `ids` on the right of a 200x50 window. */
function layout(ids: string[], extraRows: ReturnType<typeof row>[] = []) {
	const each = Math.floor((50 - (ids.length - 1)) / ids.length);
	return [
		row("%0", 0, 0, 99, 50),
		...ids.map((id, i) => row(id, 100, i * (each + 1), 100, i === ids.length - 1 ? 50 - i * (each + 1) : each)),
		...extraRows,
	];
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.backend.mockReturnValue("tmux");
	mocks.listPanes.mockResolvedValue([]);
	mocks.resizePane.mockResolvedValue(undefined);
	mocks.resizeWindow.mockResolvedValue(undefined);
	mocks.unsetWindowOption.mockResolvedValue(undefined);
	mocks.setNativeTaskPaneLayout.mockResolvedValue(undefined);
	mocks.nativeTaskPanesState.mockResolvedValue(null);
	mocks.splitTaskPane.mockResolvedValue({ backend: "tmux", paneId: "%9" });
});

describe("splitAgentColumnPane on tmux", () => {
	it("splits the main pane to the right for the first extra agent, with no resize", async () => {
		mocks.listPanes.mockResolvedValue(layout([]));
		const handle = await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: [] });

		expect(handle).toEqual({ backend: "tmux", paneId: "%9" });
		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", size: "50%", tmuxTarget: "%0", full: false }));
		expect(mocks.resizePane).not.toHaveBeenCalled();
	});

	it("splits the bottom pane of the column and re-cuts all rows top to bottom", async () => {
		mocks.listPanes.mockResolvedValue(layout(["%1", "%2"]));
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2"] });

		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "below", size: "", tmuxTarget: "%2", full: false }));
		expect(mocks.resizePane.mock.calls.map(([paneId, size]) => [paneId, size])).toEqual([
			["%1", { height: 16 }],
			["%2", { height: 16 }],
		]);
	});

	it("never touches a pane that is not in the column, wherever it sits", async () => {
		mocks.listPanes.mockResolvedValue(layout(["%1"], [row("%7", 0, 51, 99, 10, { windowId: "@2" }), row("%8", 100, 0, 5, 5, { dead: true })]));
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1"] });

		const touched = [...mocks.resizePane.mock.calls.map(([paneId]) => paneId), mocks.splitTaskPane.mock.calls[0][0].tmuxTarget];
		expect(touched.every((paneId) => ["%0", "%1"].includes(paneId))).toBe(true);
	});

	it("opens a full-height column at its final width, then restores the widths without crushing a pane", async () => {
		const before = layout(["%1", "%2", "%3", "%4", "%5"]);
		// tmux shrinks the old panes together to make room: main 74, the old column 75.
		const after = before.map((r) => ({ ...r, width: r.paneId === "%0" ? 74 : 75 })).concat(row("%9", 151, 0, 49, 50));
		mocks.listPanes.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3", "%4", "%5"] });

		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", size: "49", tmuxTarget: "%5", full: true }));
		expect(mocks.resizePane.mock.calls.map(([paneId, size]) => [paneId, size])).toEqual([["%0", { width: 99 }]]);
	});

	it("plans the new column around the main pane's own width, not half the window", async () => {
		const ids = ["%1", "%2", "%3", "%4", "%5"];
		const wide = [row("%0", 0, 0, 140, 50), ...ids.map((id, i) => row(id, 141, i * 10, 59, i === 4 ? 10 : 9))];
		mocks.listPanes.mockResolvedValueOnce(wide).mockResolvedValueOnce([]);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ids });

		// 200 columns, main kept at 140 would leave 58 for two columns: main is bounded to 118, new column 40.
		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ size: "40", full: true }));
	});

	it("keeps the new pane when the widths cannot be read back", async () => {
		mocks.listPanes.mockResolvedValueOnce(layout(["%1", "%2", "%3", "%4", "%5"])).mockResolvedValueOnce([]);
		await expect(splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3", "%4", "%5"] })).resolves.toEqual({ backend: "tmux", paneId: "%9" });
		expect(mocks.resizePane).not.toHaveBeenCalled();
	});

	describe("with pane-border-status top, where row 0 is a title bar", () => {
		/** Same as `layout`, but every pane starts one row lower and the window has 49 usable rows. */
		function titled(ids: string[]) {
			const rows = 49;
			const each = Math.floor((rows - (ids.length - 1)) / ids.length);
			return [
				row("%0", 0, 1, 99, rows),
				...ids.map((id, i) => row(id, 100, 1 + i * (each + 1), 100, i === ids.length - 1 ? rows - i * (each + 1) : each)),
			];
		}

		it("still runs the managed stack and re-cuts the rows", async () => {
			mocks.listPanes.mockResolvedValue(titled(["%1", "%2"]));
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2"] });

			expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "below", tmuxTarget: "%2" }));
			// 49 rows - 2 dividers = 47 over three rows.
			expect(mocks.resizePane.mock.calls.map(([paneId, size]) => [paneId, size])).toEqual([
				["%1", { height: 16 }],
				["%2", { height: 16 }],
			]);
		});

		it("still opens a new full-height column when the rows would be too short", async () => {
			const before = titled(["%1", "%2", "%3", "%4", "%5"]);
			const after = before.map((r) => ({ ...r, width: r.paneId === "%0" ? 74 : 75 })).concat(row("%9", 151, 1, 49, 49));
			mocks.listPanes.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3", "%4", "%5"] });

			expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ size: "49", tmuxTarget: "%5", full: true }));
			expect(mocks.resizePane).toHaveBeenCalledWith("%0", { width: 99 }, expect.anything());
		});
	});

	it("halves the biggest agent pane when rows are short and a new column would be too narrow", async () => {
		const narrow = layout(["%1", "%2", "%3", "%4", "%5"]).map((r) => ({ ...r, width: r.paneId === "%0" ? 59 : 60, left: r.paneId === "%0" ? 0 : 60 }));
		mocks.listPanes.mockResolvedValue(narrow);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3", "%4", "%5"] });

		// Not the bottom row again, and nothing resized: the local rule picks the biggest agent pane.
		expect(["%1", "%2", "%3", "%4", "%5"]).toContain(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget);
		expect(mocks.splitTaskPane.mock.calls[0][0].full).toBeFalsy();
		expect(mocks.resizePane).not.toHaveBeenCalled();
	});

	it("halves the biggest pane, not the last one, once the managed stack is squeezed", async () => {
		const narrow = [
			row("%0", 0, 0, 59, 50),
			row("%1", 60, 0, 60, 20),
			row("%2", 60, 21, 60, 8),
			row("%3", 60, 30, 60, 8),
			row("%4", 60, 39, 60, 8),
			row("%5", 60, 48, 60, 2),
		];
		mocks.listPanes.mockResolvedValue(narrow);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3", "%4", "%5"] });
		expect(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget).toBe("%1");
	});

	it("puts the pane after a closed one at the bottom of the column and re-equalizes it", async () => {
		// %2 was closed: the column is %1 and %3, each tall.
		mocks.listPanes.mockResolvedValue(layout(["%1", "%3"]));
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3"] });

		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ tmuxTarget: "%3" }));
		expect(mocks.resizePane).toHaveBeenCalledTimes(2);
	});

	it("keeps the new pane when a resize fails, and stops resizing", async () => {
		mocks.listPanes.mockResolvedValue(layout(["%1", "%2"]));
		mocks.resizePane.mockRejectedValue(new Error("no such pane"));

		await expect(splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2"] })).resolves.toEqual({ backend: "tmux", paneId: "%9" });
		expect(mocks.resizePane).toHaveBeenCalledTimes(1);
	});

	it.each([
		["the main pane is gone", layout([]).slice(1), "%0"],
		["no main pane is known", layout([]), null],
	])("falls back to splitting the active pane when %s", async (_name, rows, mainPaneId) => {
		mocks.listPanes.mockResolvedValue(rows);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId, columnPaneIds: [] });

		const call = mocks.splitTaskPane.mock.calls[0][0];
		expect(call).toMatchObject({ placement: "right", size: "" });
		expect(call.tmuxTarget).toBeUndefined();
		expect(call.nativeAnchor).toBeUndefined();
		expect(mocks.resizePane).not.toHaveBeenCalled();
	});

	describe("a layout the managed resizes cannot handle", () => {
		const AGENTS = ["%1", "%2", "%3", "%4", "%5"];
		const untouched = () => {
			expect(mocks.resizePane).not.toHaveBeenCalled();
			expect(mocks.splitTaskPane.mock.calls[0][0].full).toBeFalsy();
		};
		const cases: [string, ReturnType<typeof row>[]][] = [
			["a pane run below an agent", [row("%6", 100, 40, 100, 10)]],
			["a pane run beside the main pane", [row("%6", 0, 40, 99, 10)]],
			["a full-width pane below everything", [row("%6", 0, 51, 200, 10)]],
			["a dead pane that still takes space", [row("%6", 0, 51, 200, 10, { dead: true })]],
		];
		it.each(cases)("splits an agent pane locally and resizes nothing next to %s", async (_name, extra) => {
			mocks.listPanes.mockResolvedValue(layout(AGENTS, extra));
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: AGENTS });

			expect(AGENTS).toContain(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget);
			untouched();
		});

		it("counts a dead agent pane as foreign too", async () => {
			mocks.listPanes.mockResolvedValue(layout(["%1", "%2"]).map((r) => (r.paneId === "%2" ? { ...r, dead: true } : r)));
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2"] });

			expect(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget).toBe("%1");
			untouched();
		});

		it("halves the main pane for the first extra agent when the window holds another pane", async () => {
			mocks.listPanes.mockResolvedValue(layout([], [row("%6", 0, 51, 200, 10)]));
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: [] });

			expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", size: "50%", tmuxTarget: "%0" }));
			untouched();
		});

		it("splits the biggest agent pane, not the last one", async () => {
			mocks.listPanes.mockResolvedValue([
				row("%0", 0, 0, 99, 50),
				row("%1", 100, 0, 100, 10),
				row("%2", 100, 11, 100, 30),
				row("%6", 0, 51, 200, 10),
			]);
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%2", "%1"] });
			expect(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget).toBe("%2");
		});

		/** A tmux `window_layout` for these cells; only the leaves matter to the parser. */
		const windowLayout = (cells: ReturnType<typeof row>[]) =>
			`abcd,200x50,0,0{${cells.map((c) => `${c.width}x${c.height},${c.left},${c.top},${c.paneId.slice(1)}`).join(",")}}`;

		it("splits locally in a zoomed window and reads the real sizes from window_layout", async () => {
			const cells = layout(["%1", "%2"]);
			const text = windowLayout(cells);
			// Only the zoomed pane reports the whole window; the rest keep their real cells.
			mocks.listPanes.mockResolvedValue(cells.map((r) => ({ ...r, zoomed: true, layout: text, ...(r.paneId === "%2" ? { left: 0, top: 0, width: 200, height: 50 } : {}) })));
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2"] });

			expect(["%1", "%2"]).toContain(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget);
			untouched();
		});

		it("does not take a zoomed small agent for the biggest pane", async () => {
			// %0 99x50; column 1 %1..%5 50x9; column 2 %6 49x50; %1 is zoomed and reports 200x50.
			const cells = [
				row("%0", 0, 0, 99, 50),
				...["%1", "%2", "%3", "%4", "%5"].map((id, i) => row(id, 100, i * 10, 50, 9)),
				row("%6", 151, 0, 49, 50),
			];
			const text = windowLayout(cells);
			mocks.listPanes.mockResolvedValue(cells.map((r) => ({ ...r, zoomed: true, layout: text, ...(r.paneId === "%1" ? { left: 0, top: 0, width: 200, height: 50 } : {}) })));
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3", "%4", "%5", "%6"] });

			expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "below", tmuxTarget: "%6" }));
			untouched();
		});

		it("splits locally after a Tiled preset, so the main pane keeps its size", async () => {
			mocks.listPanes.mockResolvedValue([row("%0", 0, 0, 99, 24), row("%1", 100, 0, 100, 24), row("%2", 0, 25, 99, 25), row("%3", 100, 25, 100, 25)]);
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2", "%3"] });

			expect(["%1", "%2", "%3"]).toContain(mocks.splitTaskPane.mock.calls[0][0].tmuxTarget);
			untouched();
		});

		it("splits locally when the agent column leaves a gap at the bottom", async () => {
			mocks.listPanes.mockResolvedValue([row("%0", 0, 0, 99, 50), row("%1", 100, 0, 100, 20), row("%2", 100, 21, 100, 20)]);
			await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: ["%1", "%2"] });
			untouched();
		});
	});

	it("falls back when tmux cannot list the panes", async () => {
		const { TmuxError } = await import("../tmux");
		mocks.listPanes.mockRejectedValue(new (TmuxError as unknown as new (stderr?: string) => Error)("no server"));
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "%0", columnPaneIds: [] });
		expect(mocks.splitTaskPane.mock.calls[0][0]).toMatchObject({ placement: "right", size: "" });
	});
});

/** The layout "+ Agent" builds: main | a column of `extra` panes. */
function treeWith(extra: number) {
	let tree = createSplitTree();
	const ids = ["pane-1"];
	for (let i = 0; i < extra; i++) {
		tree = splitPane(tree, ids[ids.length - 1], i === 0 ? "horizontal" : "vertical");
		ids.push(tree.activePaneId);
	}
	return { tree, ids };
}

describe("splitAgentColumnPane on native", () => {
	beforeEach(() => mocks.backend.mockReturnValue("native"));

	it("splits the main pane horizontally for the first extra agent", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(treeWith(0).tree);
		mocks.splitTaskPane.mockResolvedValue({ backend: "native", paneId: "pane-2" });
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-1", columnPaneIds: [] });

		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", nativeAnchor: "pane-1" }));
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("splits the bottom column pane vertically and evens out the column ratios", async () => {
		const { tree, ids } = treeWith(2);
		const after = splitPane(tree, ids[2], "vertical");
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce(tree).mockResolvedValueOnce(after);
		mocks.splitTaskPane.mockResolvedValue({ backend: "native", paneId: after.activePaneId });
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-1", columnPaneIds: [ids[2], ids[1]] });

		expect(mocks.splitTaskPane).toHaveBeenCalledWith(expect.objectContaining({ placement: "below", nativeAnchor: ids[2] }));
		const published = mocks.setNativeTaskPaneLayout.mock.calls[0][1];
		expect(splitCreatedBySplitting(published, ids[1])?.ratio).toBe(1 / 3);
		expect(splitCreatedBySplitting(published, ids[2])?.ratio).toBe(1 / 2);
	});

	it("splits locally and equalizes nothing when a shell was split off an agent", async () => {
		const { tree, ids } = treeWith(2);
		mocks.nativeTaskPaneLayout.mockResolvedValue(splitPane(tree, ids[1], "horizontal"));
		mocks.splitTaskPane.mockResolvedValue({ backend: "native", paneId: "pane-5" });
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-1", columnPaneIds: [ids[1], ids[2]] });

		expect([ids[1], ids[2]]).toContain(mocks.splitTaskPane.mock.calls[0][0].nativeAnchor);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("splits locally after a Main vertical preset, whose balanced subtree the equalizer cannot follow", async () => {
		// main | V(V(a, c), V(b, d)): the second agent's split holds only c.
		let tree = createSplitTree();
		tree = splitPane(tree, "pane-1", "horizontal");
		const a = tree.activePaneId;
		tree = splitPane(tree, a, "vertical");
		const b = tree.activePaneId;
		tree = splitPane(tree, a, "vertical");
		const c = tree.activePaneId;
		tree = splitPane(tree, b, "vertical");
		const d = tree.activePaneId;
		mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-1", columnPaneIds: [a, c, b, d] });

		expect([a, c, b, d]).toContain(mocks.splitTaskPane.mock.calls[0][0].nativeAnchor);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("falls back to the active pane when the main pane is not in the layout", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(treeWith(0).tree);
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-9", columnPaneIds: [] });
		expect(mocks.splitTaskPane.mock.calls[0][0].nativeAnchor).toBeUndefined();
	});

	it("does not even out the column when the split returned no pane", async () => {
		const { tree, ids } = treeWith(1);
		mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
		mocks.splitTaskPane.mockResolvedValue({ backend: "native", paneId: "" });
		await splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-1", columnPaneIds: [ids[1]] });
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("keeps the new pane when the ratios cannot be published", async () => {
		const { tree, ids } = treeWith(1);
		mocks.nativeTaskPaneLayout.mockResolvedValue(splitPane(tree, ids[1], "vertical"));
		mocks.setNativeTaskPaneLayout.mockRejectedValue(new Error("gone"));
		mocks.splitTaskPane.mockResolvedValue({ backend: "native", paneId: "pane-3" });
		await expect(splitAgentColumnPane({ ...LAUNCH, mainPaneId: "pane-1", columnPaneIds: [ids[1]] })).resolves.toEqual({ backend: "native", paneId: "pane-3" });
	});
});

describe("native column ratios", () => {
	it("computes the ratios that make each pane of a column equal", () => {
		expect(nativeColumnRatios(1)).toEqual([]);
		expect(nativeColumnRatios(3)).toEqual([1 / 3, 1 / 2]);
		expect(nativeColumnRatios(6)).toEqual([1 / 6, 1 / 5, 1 / 4, 1 / 3, 1 / 2]);
	});

	it("sets the ratio of the split opened off each anchor and publishes once", async () => {
		const { tree, ids } = treeWith(2);
		mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
		await equalizeNativeColumn(TASK.id, [ids[1]]);

		const published = mocks.setNativeTaskPaneLayout.mock.calls[0][1];
		expect(splitCreatedBySplitting(published, ids[1])?.ratio).toBe(1 / 2);
	});

	it("throws when an anchor's split is gone, rather than publishing a guess", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(createSplitTree());
		await expect(equalizeNativeColumn(TASK.id, ["pane-7"])).rejects.toThrow("no longer in the layout");
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});
});

describe("giveWindowRoom", () => {
	const SMALL = { windowId: "@3", width: 80, height: 24 };

	it("grows a small window to the default terminal size and hands back the restore call", async () => {
		mocks.displayMessage.mockResolvedValue(SMALL);
		const restore = await giveWindowRoom(TASK.id, "dev3");

		expect(mocks.resizeWindow).toHaveBeenCalledWith({ target: "@3", cols: 220, rows: 50, socket: "dev3" });
		expect(mocks.unsetWindowOption).not.toHaveBeenCalled();
		await restore();
		expect(mocks.unsetWindowOption).toHaveBeenCalledWith("@3", "window-size", { socket: "dev3" });
		expect(mocks.resizeWindow.mock.invocationCallOrder[0]).toBeLessThan(mocks.unsetWindowOption.mock.invocationCallOrder[0]);
	});

	it("never shrinks a dimension that is already bigger", async () => {
		mocks.displayMessage.mockResolvedValue({ windowId: "@3", width: 300, height: 24 });
		await giveWindowRoom(TASK.id, "dev3");
		expect(mocks.resizeWindow).toHaveBeenCalledWith(expect.objectContaining({ cols: 300, rows: 50 }));
	});

	it("leaves a window that is big enough alone, and restores nothing", async () => {
		mocks.displayMessage.mockResolvedValue({ windowId: "@3", width: 220, height: 50 });
		const restore = await giveWindowRoom(TASK.id, "dev3");
		await restore();
		expect(mocks.resizeWindow).not.toHaveBeenCalled();
		expect(mocks.unsetWindowOption).not.toHaveBeenCalled();
	});

	it("carries on when tmux refuses the resize, and does not try to restore", async () => {
		mocks.displayMessage.mockResolvedValue(SMALL);
		mocks.resizeWindow.mockRejectedValue(new Error("no server"));
		const restore = await giveWindowRoom(TASK.id, "dev3");
		await restore();
		expect(mocks.unsetWindowOption).not.toHaveBeenCalled();
	});

	it("carries on when the restore fails", async () => {
		mocks.displayMessage.mockResolvedValue(SMALL);
		mocks.unsetWindowOption.mockRejectedValue(new Error("gone"));
		const restore = await giveWindowRoom(TASK.id, "dev3");
		await expect(restore()).resolves.toBeUndefined();
	});
});
