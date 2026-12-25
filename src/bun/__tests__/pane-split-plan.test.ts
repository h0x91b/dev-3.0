/**
 * pane-split-plan (seq 2124) — where a `dev3 pane run` pane goes.
 *
 * What must hold: the first pane halves the main pane to the right; every later
 * pane splits auxiliary space only, so the main pane keeps its size however many
 * runs open; the orientation follows usability rather than "always right"; ties
 * resolve the same way every time; and a layout with no room says so instead of
 * opening a strip.
 */
import { describe, it, expect } from "vitest";
import { describeNoRoom, planPaneSplit, PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS, type PaneSplitCandidate, type PaneSplitRequest } from "../../shared/pane-split-plan";
import type { SplitOrientation } from "../../shared/split-tree";

const BOTH: SplitOrientation[] = ["horizontal", "vertical"];

function request(main: PaneSplitCandidate, auxiliary: PaneSplitCandidate[], orientations = BOTH): PaneSplitRequest {
	return { main, auxiliary, orientations, separator: 1 };
}

/** Open `count` panes one after another, applying each plan the way tmux would. */
function openPanes(cols: number, rows: number, count: number, orientations = BOTH) {
	let main: PaneSplitCandidate = { paneId: "main", cols, rows, order: 0 };
	const aux: PaneSplitCandidate[] = [];
	const plans = [];
	for (let n = 1; n <= count; n++) {
		const plan = planPaneSplit(request(main, aux, orientations));
		plans.push(plan);
		if (plan.kind !== "split") break;
		if (plan.splitsMain) main = { ...main, ...plan.kept };
		else Object.assign(aux.find((pane) => pane.paneId === plan.paneId)!, plan.kept);
		aux.push({ paneId: `r${n}`, ...plan.added, order: n });
	}
	return { main, aux, plans };
}

describe("planPaneSplit", () => {
	it("never changes the main pane after the first split, however many panes open", () => {
		for (const [cols, rows] of [[300, 80], [200, 50], [100, 90]] as const) {
			const { main, plans } = openPanes(cols, rows, 6);
			expect(plans.filter((plan) => plan.kind === "split" && plan.splitsMain)).toHaveLength(1);
			expect(main.cols).toBe(cols - Math.floor(cols / 2) - 1);
			expect(main.rows).toBe(rows);
		}
	});

	it("refuses rather than open a pane below the minimum, and never offers the main pane", () => {
		const { plans, main } = openPanes(100, 30, 3);
		const last = plans[2];
		expect(last.kind).toBe("no-room");
		expect(main.cols).toBe(49);
		if (last.kind === "no-room") {
			expect(last.closest?.paneId).not.toBe("main");
			expect(describeNoRoom(last)).toMatch(`below the ${PANE_SPLIT_MIN_COLS}x${PANE_SPLIT_MIN_ROWS} minimum`);
		}
	});
});
