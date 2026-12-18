/**
 * Where an extra agent pane goes when the main-half layout does not manage the
 * window: a plain split, no resizes.
 */

import { planAuxiliarySplit, type PaneSplitCandidate } from "./pane-split-plan";
import type { SplitOrientation } from "./split-tree";

export interface LocalAgentSplit {
	target: string;
	orientation: SplitOrientation;
	size: string;
}

/**
 * Where an agent goes when the layout cannot be re-cut: the first one halves the main
 * pane; later ones halve the biggest agent pane that still makes two usable panes
 * (the `dev3 pane run` rule). Past the minimum, the least bad split is used anyway.
 */
export function planLocalAgentSplit(input: { mainPaneId: string; agents: PaneSplitCandidate[]; separator: number }): LocalAgentSplit {
	const { mainPaneId, agents, separator } = input;
	if (agents.length === 0) return { target: mainPaneId, orientation: "horizontal", size: "50%" };
	const plan = planAuxiliarySplit(agents, ["horizontal", "vertical"], separator);
	if (plan.kind === "split") return { target: plan.paneId, orientation: plan.orientation, size: "" };
	if (!plan.closest) throw new Error("planAuxiliarySplit gave no option for a non-empty pane list");
	return { target: plan.closest.paneId, orientation: plan.closest.orientation, size: "" };
}
