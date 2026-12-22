/**
 * "Type this text into that terminal" - asked for by a surface that holds a
 * path the user wants to hand to the agent (the file explorer), and answered by
 * the terminal itself, the only component that knows which pane has focus. A
 * target nothing listens on gets no Insert row (pasteTargetKind is null).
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

type PasteKind = "terminal" | "message";

/** Mounted listeners per target and kind: the menu offers Insert only where one answers. */
const listeners = new Map<string, Record<PasteKind, number>>();

/** Where the target's paths land right now: a dev3 message box first, else a terminal; null when nothing listens. */
export function pasteTargetKind(target: string): PasteKind | null {
	const count = listeners.get(target);
	if (count?.message) return "message";
	return count?.terminal ? "terminal" : null;
}

export function subscribeTerminalPaste(target: string, onRequest: (text: string) => void, kind: PasteKind = "terminal"): () => void {
	const count = listeners.get(target) ?? { terminal: 0, message: 0 };
	count[kind] += 1;
	listeners.set(target, count);
	const listener = (event: Event) => {
		const detail = (event as CustomEvent<{ target?: string; text?: string }>).detail;
		if (detail?.target === target && typeof detail.text === "string") onRequest(detail.text);
	};
	window.addEventListener(EVENT, listener);
	return () => {
		window.removeEventListener(EVENT, listener);
		count[kind] -= 1;
		if (!count.terminal && !count.message && listeners.get(target) === count) listeners.delete(target);
	};
}
