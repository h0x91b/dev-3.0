/**
 * Where an extra agent pane lands: last in the right half beside the main agent,
 * on both backends. The main-half layout then re-cuts the window. A window the
 * user rearranged gets a plain local split instead. Anchors are explicit pane ids,
 * never focus.
 */

import { planLocalAgentSplit } from "../shared/local-agent-split";
import type { PaneSplitCandidate } from "../shared/pane-split-plan";
import { DEFAULT_PTY_SIZE } from "../shared/terminal-size";
import { splitTaskPaneRaw, type AuxPaneHandle, type SplitTaskPaneSpec } from "./task-aux-panes";
import { withMainHalfLayout, type MainHalfWindow } from "./main-half-layout";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { WINDOW_SIZE_FORMAT, taskSessionName, tmux } from "./tmux";
import { createLogger } from "./logger";

const log = createLogger("agent-column");

export interface AgentColumnSplitSpec extends Omit<SplitTaskPaneSpec, "placement" | "size" | "tmuxTarget" | "nativeAnchor" | "full"> {
	/** The task's main agent pane; null when it is not known. */
	mainPaneId: string | null;
	/** The extra agent panes that already exist, oldest first; only a tie between equal panes to split follows this order. */
	columnPaneIds: string[];
}

type PaneLaunch = Omit<AgentColumnSplitSpec, "mainPaneId" | "columnPaneIds">;

/** Open one extra agent pane beside the main agent, on whichever backend the task runs. */
export function splitAgentColumnPane(spec: AgentColumnSplitSpec): Promise<AuxPaneHandle> {
	const { mainPaneId, columnPaneIds, ...launch } = spec;
	return withMainHalfLayout(
		launch.task,
		launch.socket,
		async (window) => {
			if (!window.mainAlive || !mainPaneId) return splitBesideActivePane(launch, "the main pane is not alive");
			if (window.managed && window.appendTarget) {
				try {
					return await splitAtEnd(launch, window.appendTarget, window.appendTarget === mainPaneId);
				} catch (err) {
					log.warn("Could not split the last pane — falling back to a local split", { taskId: launch.task.id.slice(0, 8), error: String(err) });
				}
			}
			return splitLocally(launch, mainPaneId, localCandidates(window, columnPaneIds));
		},
		{ mainPaneId },
	);
}

function splitAtEnd(launch: PaneLaunch, target: string, alone: boolean): Promise<AuxPaneHandle> {
	return splitTaskPaneRaw({ ...launch, placement: alone ? "right" : "below", size: "", tmuxTarget: target, nativeAnchor: target });
}

/** The old placement: split whatever pane is active, on its right. */
function splitBesideActivePane(launch: PaneLaunch, reason: string): Promise<AuxPaneHandle> {
	log.warn("Agent column anchor not found — splitting the active pane instead", { taskId: launch.task.id.slice(0, 8), reason });
	return splitTaskPaneRaw({ ...launch, placement: "right", size: "" });
}

function localCandidates(window: MainHalfWindow, columnPaneIds: string[]): PaneSplitCandidate[] {
	return window.others.flatMap((pane) => (columnPaneIds.includes(pane.paneId) ? [{ ...pane, order: columnPaneIds.indexOf(pane.paneId) }] : []));
}

/**
 * A layout the user rearranged: one plain split, no resizes. The first agent halves the
 * main pane; later ones halve the biggest agent pane (`pane run` rule).
 */
function splitLocally(launch: PaneLaunch, mainPaneId: string, agents: PaneSplitCandidate[]): Promise<AuxPaneHandle> {
	log.info("Agent pane placed by a local split", { taskId: launch.task.id.slice(0, 8) });
	const { target, orientation, size } = planLocalAgentSplit({ mainPaneId, agents, separator: taskTerminalBackendIdentity(launch.task) === "native" ? 0 : 1 });
	return splitTaskPaneRaw({
		...launch,
		placement: orientation === "horizontal" ? "right" : "below",
		size,
		tmuxTarget: target,
		nativeAnchor: target,
	});
}

/**
 * A fresh detached session is 80x24 until a client attaches, too small for a column
 * layout. Grow the window to the default terminal size, and hand back the call that
 * returns it to automatic sizing. Best effort: failures are logged and the splits go on.
 */
export async function giveWindowRoom(taskId: string, socket: string): Promise<() => Promise<void>> {
	const target = taskSessionName(taskId);
	try {
		const size = await tmux.displayMessage(WINDOW_SIZE_FORMAT, { target, socket });
		if (!size || (size.width >= DEFAULT_PTY_SIZE.cols && size.height >= DEFAULT_PTY_SIZE.rows)) return async () => {};
		await tmux.resizeWindow({ target: size.windowId, cols: Math.max(size.width, DEFAULT_PTY_SIZE.cols), rows: Math.max(size.height, DEFAULT_PTY_SIZE.rows), socket });
		return async () => {
			// resize-window pinned the window to manual sizing; dropping that hands it back to the client.
			await tmux.unsetWindowOption(size.windowId, "window-size", { socket }).catch((err) =>
				log.warn("Could not restore automatic window sizing", { taskId: taskId.slice(0, 8), error: String(err) }),
			);
		};
	} catch (err) {
		log.warn("Could not give the window room for the agent columns", { taskId: taskId.slice(0, 8), error: String(err) });
		return async () => {};
	}
}
