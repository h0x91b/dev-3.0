/**
 * local-agent-split — where an extra agent goes when the main-half layout does not
 * manage the window: the first one halves the main pane, later ones halve the biggest
 * agent pane that still makes two usable panes.
 */
import { describe, it, expect } from "vitest";
import { planLocalAgentSplit } from "../../shared/local-agent-split";

describe("planLocalAgentSplit", () => {
	const agent = (paneId: string, cols: number, rows: number, order: number) => ({ paneId, cols, rows, order });

	it("splits a wide but very short pane side by side, not into zero-row halves", () => {
		const plan = planLocalAgentSplit({ mainPaneId: "%0", agents: [agent("%1", 59, 2, 0), agent("%2", 59, 2, 1)], separator: 1 });
		expect(plan.orientation).toBe("horizontal");
	});
});
