import type { Route } from "../state";
import { routeShowsTaskWorkspace } from "../state";
import { requestTaskTerminalFocus } from "../terminal-focus-request";

export type ViewerKind = "file-preview" | "image";

/**
 * Hand the keyboard back after a viewer closes. Runs in a frame so the image
 * viewer's visibility:hidden on the terminal is already lifted when it focuses.
 * Any other modal still on screen (another viewer included) keeps the keyboard; the closing one is excluded.
 */
export function restoreFocusAfterViewer(getRoute: () => Route, taskId: string, viewer: ViewerKind, fallback?: () => void): void {
	requestAnimationFrame(() => {
		if (document.querySelector(`[aria-modal='true']:not([data-viewer='${viewer}'])`)) return;
		if (routeShowsTaskWorkspace(getRoute(), taskId)) requestTaskTerminalFocus(taskId, { currentPane: true });
		else fallback?.();
	});
}
