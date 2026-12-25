import { describe, it, expect } from "vitest";
import type { TmuxLayout } from "../../../shared/types";
import { paneHighlightRect } from "../paneHighlight";

// Two side-by-side panes in the active window (winW = 200, winH = 50, no status bar).
const TWO_PANES: TmuxLayout = {
	sessionName: "dev3-task1",
	exists: true,
	windows: [{ index: 0, name: "main", active: true, panes: 2, zoomed: false }],
	panes: [
		{ windowIndex: 0, paneId: "%1", active: true, left: 0, top: 0, width: 99, height: 50, command: "claude", title: "Agent" },
		{ windowIndex: 0, paneId: "%2", active: false, left: 100, top: 0, width: 100, height: 50, command: "zsh", title: "Shell" },
	],
};

// A second window (index 1) is active on screen; the pinned pane %1 lives in the
// background window 0.
const TWO_WINDOWS: TmuxLayout = {
	sessionName: "dev3-task1",
	exists: true,
	windows: [
		{ index: 0, name: "main", active: false, panes: 2, zoomed: false },
		{ index: 1, name: "logs", active: true, panes: 1, zoomed: false },
	],
	panes: [
		...TWO_PANES.panes,
		{ windowIndex: 1, paneId: "%9", active: true, left: 0, top: 0, width: 200, height: 50, command: "tail", title: "Logs" },
	],
};

describe("paneHighlightRect", () => {
	it("maps the left pane of a horizontal split", () => {
		expect(paneHighlightRect(TWO_PANES, "%1")).toEqual({
			leftPct: 0,
			topPct: 0,
			widthPct: (99 / 200) * 100,
			heightPct: 100,
		});
	});

	it("returns null when the pinned pane is in a background window", () => {
		// %1 is in window 0, but window 1 is on screen — highlighting %1 would draw
		// over the wrong window.
		expect(paneHighlightRect(TWO_WINDOWS, "%1")).toBeNull();
	});
});
