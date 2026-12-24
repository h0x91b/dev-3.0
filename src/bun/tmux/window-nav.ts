import type { TmuxWindowEntry } from "../../shared/types";
import type { WINDOW_PANE_FORMAT, TmuxFormatRow, WINDOW_SWITCHER_FORMAT } from "./formats";

export type WindowRow = TmuxFormatRow<typeof WINDOW_SWITCHER_FORMAT>;
export type AgentPaneRow = TmuxFormatRow<typeof WINDOW_PANE_FORMAT>;

// Agent CLIs prefix their pane title with a status glyph (Claude: "✳ ", or a
// braille spinner frame while working). It flickers, so it never reaches a label.
const STATUS_GLYPH_PREFIX = /^[^\p{L}\p{N}\s]\s+/u;

/**
 * The one naming rule for a window: the active pane's title when something set
 * it (tmux defaults it to the hostname, which names nothing), else the window
 * name (tmux auto-renames it after the running command), else "".
 */
export function windowLabel(row: Pick<WindowRow, "title" | "hostShort" | "host" | "name">): string {
	const title = row.title.trim().replace(STATUS_GLYPH_PREFIX, "").trim();
	// macOS hands tmux the full name ("mac.local") as the default title, Linux often the short one.
	if (title && title !== row.hostShort.trim() && title !== row.host.trim()) return title;
	return row.name.trim();
}

/**
 * The agent's "home" window: where the agent pane the user last focused lives,
 * else the first window holding any agent pane, else none.
 */
export function homeWindowId(agentPanes: readonly AgentPaneRow[], lastAgentPaneId: string | null): string | null {
	const agents = agentPanes.filter((p) => p.agent);
	const last = lastAgentPaneId ? agents.find((p) => p.paneId === lastAgentPaneId) : undefined;
	return (last ?? agents[0])?.windowId ?? null;
}

/** A left-right split is `{...}` up to tmux 3.7 and a `"t":"h"` node in the JSON layout of tmux 3.8. */
function hasLeftRightSplit(layout: string): boolean {
	return layout.startsWith("{") ? layout.includes('"t":"h"') : layout.includes("{");
}

export function buildWindowEntries(
	rows: readonly WindowRow[],
	panes: readonly AgentPaneRow[],
	lastAgentPaneId: string | null,
): TmuxWindowEntry[] {
	const home = homeWindowId(panes, lastAgentPaneId);
	return rows.map((row) => ({
		windowId: row.windowId,
		index: row.index,
		label: windowLabel(row),
		...(row.customName.trim() ? { customName: row.customName.trim() } : {}),
		active: row.active,
		home: row.windowId === home,
		paneIds: panes.filter((p) => p.windowId === row.windowId).map((p) => p.paneId),
		panes: row.panes,
		sideBySide: hasLeftRightSplit(row.layout),
		activity: row.activity,
		bell: row.bell,
	}));
}
