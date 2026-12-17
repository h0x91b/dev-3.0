import type { Route } from "../state";

/** Whether the current route has a task terminal that can own immersive mode; a harness task has none. */
export function isTaskTerminalRoute(route: Route, harnessTaskIds: ReadonlySet<string>): boolean {
	const taskId = route.screen === "task" ? route.taskId : route.screen === "project" ? route.activeTaskId : undefined;
	return Boolean(taskId) && !harnessTaskIds.has(taskId as string);
}

/** Platform-aware label used by the fullscreen tooltip and shortcut reference. */
export function terminalFullscreenShortcutLabel(mac: boolean): string {
	return mac ? "F11 · ⌘⇧F" : "F11 · Ctrl+Shift+F";
}
