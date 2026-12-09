/**
 * The task's own agent entry among its saved panes. The launch writes `main: true` and every
 * later agent writes `main: false`, so a dead main is never replaced by the entry at index 0.
 * A main saved before the flag existed has no `main` key and stands at index 0: it stays the
 * main while extras with `main: false` follow it.
 */
export function mainPaneEntry<T extends { main?: boolean }>(panes: readonly T[]): T | undefined {
	return panes.find((pane) => pane.main === true) ?? (panes[0]?.main === undefined ? panes[0] : undefined);
}

/**
 * The panes with `paneId` as the task's main agent: it moves to index 0, because resume
 * relaunches `panes[0]` as the main pane, and it alone carries `main: true`. Null when no
 * entry has that pane id.
 */
export function withMainPane<T extends { main?: boolean; paneId?: string | null }>(panes: readonly T[], paneId: string): T[] | null {
	const target = panes.find((pane) => pane.paneId === paneId);
	if (!target) return null;
	return [{ ...target, main: true }, ...panes.filter((pane) => pane !== target).map((pane) => ({ ...pane, main: false }))];
}
