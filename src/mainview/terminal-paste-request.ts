/**
 * "Type this text into that terminal" - asked for by a surface that holds a
 * path the user wants to hand to the agent (the file explorer), and answered by
 * the terminal itself, the only component that knows which pane has focus. A
 * target with no mounted terminal simply drops the request.
 *
 * The target is a task id, or `project-<projectId>` for the project terminal -
 * the same session key that terminal registers under.
 */

const EVENT = "dev3:requestTerminalPaste";

export function terminalPasteTarget(projectId: string, taskId?: string | null): string {
	return taskId || `project-${projectId}`;
}

export function requestTerminalPaste(target: string, text: string): void {
	window.dispatchEvent(new CustomEvent(EVENT, { detail: { target, text } }));
}

/** Targets a message box answers, counted per mounted box. */
const messageTargets = new Map<string, number>();

/** "message" while a dev3 message box takes the target's paths, so the menu names where they go. */
export function pasteTargetKind(target: string): "terminal" | "message" {
	return messageTargets.has(target) ? "message" : "terminal";
}

export function subscribeTerminalPaste(target: string, onRequest: (text: string) => void, kind: "terminal" | "message" = "terminal"): () => void {
	if (kind === "message") messageTargets.set(target, (messageTargets.get(target) ?? 0) + 1);
	const listener = (event: Event) => {
		const detail = (event as CustomEvent<{ target?: string; text?: string }>).detail;
		if (detail?.target === target && typeof detail.text === "string") onRequest(detail.text);
	};
	window.addEventListener(EVENT, listener);
	return () => {
		window.removeEventListener(EVENT, listener);
		if (kind !== "message") return;
		const left = (messageTargets.get(target) ?? 1) - 1;
		if (left > 0) messageTargets.set(target, left);
		else messageTargets.delete(target);
	};
}
