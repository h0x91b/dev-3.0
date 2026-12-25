import { describe, expect, it } from "vitest";
import { type AltClickPane, altClickIneligibleReason, clientCellToWindowCell, findAltClickPane } from "../alt-click";

function pane(over: Partial<AltClickPane> = {}): AltClickPane {
	return {
		paneId: "%1",
		active: true,
		left: 0,
		top: 1, // dev3 status bar sits on row 0
		width: 120,
		height: 40,
		inMode: false,
		dead: false,
		cursorX: 10,
		cursorY: 5,
		command: "zsh",
		zoomed: false,
		...over,
	};
}

describe("clientCellToWindowCell", () => {
	it("hits the pane under the click, not the one a row below", () => {
		const top = pane({ paneId: "%1", top: 0, height: 10 });
		const bottom = pane({ paneId: "%2", top: 11, height: 10 });
		// Client row 11 = window row 9 = last row of the top pane.
		const cell = clientCellToWindowCell(1, 11, { statusLines: 1, statusAtTop: true });
		expect(cell).not.toBeNull();
		expect(findAltClickPane([top, bottom], cell!.x0, cell!.y0)?.paneId).toBe("%1");
	});
});

describe("altClickIneligibleReason", () => {
	it("accepts a live shell pane; rejects copy-mode, dead panes, and non-shells (claude/vim/htop)", () => {
		expect(altClickIneligibleReason(pane())).toBeNull();
		expect(altClickIneligibleReason(pane({ inMode: true }))).toMatch(/copy-mode/);
		expect(altClickIneligibleReason(pane({ dead: true }))).toMatch(/dead/);
		expect(altClickIneligibleReason(pane({ command: "node" }))).toMatch(/not a shell/);
	});
});

