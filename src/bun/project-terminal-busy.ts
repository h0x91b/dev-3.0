import { isShellCommand } from "./tmux";

export interface PaneProcess {
	panePid: number;
	currentCommand: string;
}

export interface ProcessGroups {
	pgid: number;
	tpgid: number;
}

/** Parse `ps -o pid=,pgid=,tpgid=` lines into pid -> process groups. */
export function parseProcessGroups(output: string): Map<number, ProcessGroups> {
	const groups = new Map<number, ProcessGroups>();
	for (const line of output.split("\n")) {
		const m = line.trim().match(/^(\d+)\s+(-?\d+)\s+(-?\d+)$/);
		if (m) groups.set(Number(m[1]), { pgid: Number(m[2]), tpgid: Number(m[3]) });
	}
	return groups;
}

const COMMAND_LINE_MAX = 80;

/** `ps -o pid=,args=` lines into pid -> a short command line, its program without the folder. */
export function parseCommandLines(output: string): Map<number, string> {
	const lines = new Map<number, string>();
	for (const line of output.split("\n")) {
		const m = line.trim().match(/^(\d+)\s+(\S+)(.*)$/);
		if (!m) continue;
		const text = `${m[2].split("/").pop()}${m[3]}`.trim();
		lines.set(Number(m[1]), text.length > COMMAND_LINE_MAX ? `${text.slice(0, COMMAND_LINE_MAX - 1)}…` : text);
	}
	return lines;
}

/**
 * Commands Repo panes run beyond an idle shell; null when a pane's process groups are unknown.
 * Busy: a non-shell foreground command, or a foreground group other than the shell's own
 * (`bash build.sh`, a nested shell). Background `&` jobs are not seen.
 */
export function projectTerminalBusyCommands(panes: PaneProcess[], groups: Map<number, ProcessGroups>): string[] | null {
	const busy: string[] = [];
	for (const pane of panes) {
		if (pane.currentCommand && !isShellCommand(pane.currentCommand)) {
			busy.push(pane.currentCommand);
			continue;
		}
		const group = groups.get(pane.panePid);
		if (!group) return null;
		if (group.tpgid > 0 && group.tpgid !== group.pgid) busy.push(pane.currentCommand || "?");
	}
	return busy;
}
