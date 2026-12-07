import type { Route } from "../state";
import { routeShowsTaskWorkspace } from "../state";
import { requestTaskTerminalFocus } from "../terminal-focus-request";

/**
 * Hand the keyboard back after a viewer closes. Runs in a frame so the image
 * viewer's visibility:hidden on the terminal is already lifted when it focuses.
 * A dialog still on screen keeps the keyboard; viewers do not count, so the closing one never blocks itself.
 */
export function restoreFocusAfterViewer(getRoute: () => Route, taskId: string, fallback?: () => void): void {
	requestAnimationFrame(() => {
		if (isModalOpen()) return;
		if (routeShowsTaskWorkspace(getRoute(), taskId)) requestTaskTerminalFocus(taskId, { currentPane: true });
		else fallback?.();
	});
}

/** True while an aria-modal dialog other than a viewer is mounted. */
export function isModalOpen(): boolean {
	return document.querySelector('[aria-modal="true"]:not([data-viewer])') !== null;
}
