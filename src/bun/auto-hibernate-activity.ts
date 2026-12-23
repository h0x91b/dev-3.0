import type { Task } from "../shared/types";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { getNativeTaskOutputTime, getSessionTmuxName } from "./pty-server";
import { tmux, PEEK_PANE_FORMAT, PANE_SPLIT_LAYOUT_FORMAT, DEFAULT_TMUX_SOCKET } from "./tmux";
import { nativeTaskPanesState } from "./native-task-panes";
import { discoverPeerSockets } from "./instance-broadcast";
import { readLiveDevServerNames } from "./rpc-handlers/tmux-pty/dev-servers";
import { liveAgentPaneIds } from "./scheduled-message-author";
import { createLogger } from "./logger";

const log = createLogger("auto-hibernate-activity");

export async function readAutoHibernateOutputAt(task: Task): Promise<number | null> {
	// Instance-local clocks cannot prove idleness while another app is running.
	if (discoverPeerSockets().length > 0) return null;
	// A browser can use a quiet server without producing terminal output.
	if ((await readLiveDevServerNames(task, task.tmuxSocket ?? DEFAULT_TMUX_SOCKET)).length > 0) return null;
	if (taskTerminalBackendIdentity(task) === "native") {
		const state = await nativeTaskPanesState(task.id);
		if (!state || state.panes.length !== 1 || !state.panes[0].alive) return null;
		const pane = state.panes[0];
		if (!task.sessionState?.panes.some(entry => entry.paneId === pane.paneId && entry.agentCmd && !entry.parked)) return null;
		return getNativeTaskOutputTime(task.id, [pane.paneId]);
	}
	const target = { target: getSessionTmuxName(task.id), scope: "session" as const, socket: task.tmuxSocket ?? undefined };
	// No session (or no server) is a known state, not a probe failure worth a warning per tick.
	if (!await tmux.hasSession(target.target, { socket: target.socket })) return null;
	const layout = await tmux.listPanes(PANE_SPLIT_LAYOUT_FORMAT, target);
	if (layout.length !== 1 || layout[0].dead || layout[0].agentTag !== "1") return null;
	const panes = await tmux.listPanes(PEEK_PANE_FORMAT, {
		target: getSessionTmuxName(task.id), scope: "session", socket: task.tmuxSocket ?? undefined,
	});
	if (panes.length !== 1 || panes[0].paneId !== layout[0].paneId || panes.some(pane => !Number.isFinite(pane.windowActivity) || pane.windowActivity <= 0)) return null;
	return Math.max(...panes.map(pane => pane.windowActivity * 1000));
}

// The pane tag and the recorded agent command outlive the agent: its shell stays, silent.
// Only the process table tells the two apart, so unknown counts as no live agent.
export async function hasSoleLiveAgent(task: Task): Promise<boolean> {
	try {
		return (await liveAgentPaneIds(task))?.length === 1;
	} catch (error) {
		log.warn("Agent liveness check failed", { taskId: task.id.slice(0, 8), error: String(error) });
		return false;
	}
}
