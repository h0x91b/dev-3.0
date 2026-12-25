import { hasDev3Terminal } from "../shared/dev3-agent";
import type { Task } from "../shared/types";
import { createLogger } from "./logger";
import { nativeTaskPanesState } from "./native-task-panes";
import { runProbeText } from "./probe-spawn";
import { type PaneProcess, parseCommandLines, parseProcessGroups, projectTerminalBusyCommands } from "./project-terminal-busy";
import { openTerminalBackend } from "./task-terminal-backend";
import { DEFAULT_TMUX_SOCKET, TASK_PANE_COMMAND_FORMAT, taskSessionName, tmux } from "./tmux";

const log = createLogger("dev3-terminal-commands");

const PS_TIMEOUT_MS = 2000;

/**
 * What runs in a dev3 task's terminal outside its agents' panes, for the dialogs that would end it. Undefined: no such
 * pane. Empty: only idle shells. Null: could not tell, as always on Windows, which has no `ps`. Background `&` jobs are not seen.
 */
export async function terminalCommands(task: Task, windowId?: string): Promise<string[] | null | undefined> {
	if (!hasDev3Terminal(task)) return undefined;
	const target = taskSessionName(task.id);
	const socket = task.tmuxSocket ?? DEFAULT_TMUX_SOCKET;
	try {
		if (openTerminalBackend(task) === "native") {
			const panes = (await nativeTaskPanesState(task.id))?.panes.filter((pane) => pane.alive) ?? [];
			if (!panes.length) return undefined;
			return process.platform === "win32" ? null : await busyCommands(panes.map((pane) => ({ panePid: pane.shellPid, currentCommand: "" })));
		}
		if (!(await tmux.hasSession(`=${target}`, { socket }))) return undefined;
		const agentPanes = new Set((task.sessionState?.panes ?? []).flatMap((pane) => (pane.paneId && !pane.parked ? [pane.paneId] : [])));
		const panes = (await tmux.listPanes(TASK_PANE_COMMAND_FORMAT, { target, scope: "session", socket }))
			.filter((pane) => !pane.agent && !agentPanes.has(pane.paneId) && (!windowId || pane.windowId === windowId));
		return panes.length ? await busyCommands(panes) : undefined;
	} catch (error) {
		log.warn("Could not check what runs in a dev3 task's terminal", { taskId: task.id.slice(0, 8), error: String(error) });
		return null;
	}
}

async function busyCommands(panes: PaneProcess[]): Promise<string[]> {
	const groups = parseProcessGroups(await runProbeText(["ps", "-o", "pid=,pgid=,tpgid=", "-p", panes.map((pane) => pane.panePid).join(",")], PS_TIMEOUT_MS));
	const busy = panes.flatMap((pane) => {
		const names = projectTerminalBusyCommands([pane], groups);
		if (!names) throw new Error(`no process group for shell ${pane.panePid}`);
		return names.map((name) => ({ name, leader: groups.get(pane.panePid)?.tpgid ?? 0 }));
	});
	const leaders = busy.flatMap(({ leader }) => (leader > 0 ? [leader] : []));
	const lines = leaders.length ? parseCommandLines(await runProbeText(["ps", "-o", "pid=,args=", "-p", leaders.join(",")], PS_TIMEOUT_MS)) : new Map<number, string>();
	return busy.map(({ name, leader }) => lines.get(leader) ?? name);
}
