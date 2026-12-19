import { matchesShortcut } from "../keymap";
import { toggleTaskDockHiddenFor } from "./dock-store";

export const TOGGLE_DOCK_SHORTCUT = "toggle-side-panels";

/**
 * The app's ⌘\ branch, run in the capture phase so a focused terminal cannot swallow the key.
 * Off a task route the key passes through; behind the quit dialog it is consumed and does nothing.
 */
export function handleSidePanelsShortcut(e: KeyboardEvent, taskId: string | null, blocked: boolean): boolean {
	if (taskId === null || !matchesShortcut(e, TOGGLE_DOCK_SHORTCUT)) return false;
	e.preventDefault();
	e.stopPropagation();
	if (!blocked) toggleTaskDockHiddenFor(taskId);
	return true;
}
