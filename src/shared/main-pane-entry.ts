type PaneRoles = { main?: boolean; parked?: boolean; hunter?: boolean; columnAgent?: boolean };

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
 * With no main entry left, the one remaining running agent becomes the main, moved to index 0
 * where resume looks for it. Two or more stay extras: which one is the task's own cannot be told.
 * Bug hunters, the AI Review agent and parked conversations are never promoted.
 */
export function withSoleAgentAsMain<T extends PaneRoles>(panes: readonly T[]): T[] {
	if (mainPaneEntry(panes)) return [...panes];
	const agents = panes.filter((pane) => !pane.parked && !pane.hunter && !pane.columnAgent);
	if (agents.length !== 1) return [...panes];
	const [sole] = agents;
	return [{ ...sole, main: true }, ...panes.filter((pane) => pane !== sole)];
}
