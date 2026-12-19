/**
 * local-agent-split — where an extra agent goes when the main-half layout does not
 * manage the window: the first one halves the main pane, later ones halve the biggest
 * agent pane that still makes two usable panes.
 */
import { describe, it, expect } from "vitest";
import { planLocalAgentSplit } from "../../shared/local-agent-split";
import { planAuxiliarySplit, splitCells } from "../../shared/pane-split-plan";

describe("planLocalAgentSplit", () => {
	const agent = (paneId: string, cols: number, rows: number, order: number) => ({ paneId, cols, rows, order });

	it("halves the main pane for the first agent", () => {
		expect(planLocalAgentSplit({ mainPaneId: "%0", agents: [], separator: 1 })).toEqual({ target: "%0", orientation: "horizontal", size: "50%" });
	});

	it("halves the biggest agent pane that still makes two usable panes", () => {
		const plan = planLocalAgentSplit({ mainPaneId: "%0", agents: [agent("%1", 100, 10, 0), agent("%2", 100, 30, 1)], separator: 1 });
		expect(plan.target).toBe("%2");
	});

	it("uses the least bad split when nothing fits the minimum", () => {
		const agents = [agent("%1", 30, 6, 0), agent("%2", 30, 9, 1)];
		const refused = planAuxiliarySplit(agents, ["horizontal", "vertical"], 1);
		if (refused.kind !== "no-room" || !refused.closest) throw new Error("expected a refused plan with a closest option");
		expect(planLocalAgentSplit({ mainPaneId: "%0", agents, separator: 1 })).toEqual({ target: refused.closest.paneId, orientation: refused.closest.orientation, size: "" });
	});

	it("splits a wide but very short pane side by side, not into zero-row halves", () => {
		const plan = planLocalAgentSplit({ mainPaneId: "%0", agents: [agent("%1", 59, 2, 0), agent("%2", 59, 2, 1)], separator: 1 });
		expect(plan.orientation).toBe("horizontal");
	});

	it("splits the biggest pane every time, not the last one, over five spawns beside a foreign pane", () => {
		let agents = [agent("%1", 100, 40, 0)];
		const rowsAfter: number[][] = [];
		for (let n = 2; n <= 6; n++) {
			const plan = planLocalAgentSplit({ mainPaneId: "%0", agents, separator: 1 });
			const area = (a: { cols: number; rows: number }) => a.cols * a.rows;
			const target = agents.find((a) => a.paneId === plan.target)!;
			expect(area(target)).toBe(Math.max(...agents.map(area)));
			const { kept, added } = splitCells(target, plan.orientation, 1);
			agents = [...agents.filter((a) => a !== target), { ...target, ...kept }, agent(`%${n}`, added.cols, added.rows, n)];
			rowsAfter.push(agents.map((a) => a.rows).sort((x, y) => y - x));
		}
		// The old rule (always halve the last pane) left 20/10/5/2/2.
		expect(rowsAfter[rowsAfter.length - 1]).not.toEqual([20, 10, 5, 2, 2]);
		expect(Math.min(...rowsAfter[rowsAfter.length - 1])).toBeGreaterThanOrEqual(8);
	});
});
