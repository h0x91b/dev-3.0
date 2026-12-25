import { api } from "./rpc";
import { confirm } from "./confirm";
import type { TFunction } from "./i18n";

const WINDOWS_CHANGED_EVENT = "dev3:tmuxWindowsChanged";

/** Tell every window navigator of `taskId` to re-read now (the app just changed its windows). */
export function notifyTmuxWindowsChanged(taskId: string): void {
	window.dispatchEvent(new CustomEvent(WINDOWS_CHANGED_EVENT, { detail: { taskId } }));
}

export function subscribeTmuxWindowsChanged(taskId: string, onChange: () => void): () => void {
	const listener = (e: Event) => {
		if ((e as CustomEvent<{ taskId: string }>).detail?.taskId === taskId) onChange();
	};
	window.addEventListener(WINDOWS_CHANGED_EVENT, listener);
	return () => window.removeEventListener(WINDOWS_CHANGED_EVENT, listener);
}

/** Open a new tmux window in the task's session and refresh its navigators at once. False when none was created. */
export async function openTmuxWindow(taskId: string): Promise<boolean> {
	let opened = true;
	try {
		await api.request.tmuxNewWindow({ taskId });
	} catch {
		// A failed new-window is silent; the poll stays truthful.
		opened = false;
	}
	notifyTmuxWindowsChanged(taskId);
	return opened;
}

/** Give a window a sticky name; "" hands it back to automatic naming. Refreshes its navigators. */
export async function renameTmuxWindow(taskId: string, windowId: string, name: string): Promise<void> {
	try {
		await api.request.tmuxRenameWindow({ taskId, windowId, name });
	} finally {
		notifyTmuxWindowsChanged(taskId);
	}
}

/**
 * Close one tmux window — `windowId`, or the active one when omitted. The agent's
 * window, or one where the user's shell beside dev3 Agent still runs something, only
 * goes after the user agreed, to that same window; the backend keeps a
 * primary terminal's last window. The one close path for the header button and the tabs.
 */
export async function closeTmuxWindow(taskId: string, windowId: string | undefined, t: TFunction): Promise<void> {
	try {
		const first = await api.request.tmuxCloseWindow({ taskId, windowId });
		if (first.closed || (first.reason !== "agentWindow" && first.reason !== "busy")) return;
		const agreed = await confirm(first.reason === "busy" ? {
			title: t("userTerminal.closeTitle"),
			message: first.commands ? t("userTerminal.closeBusy", { commands: first.commands.join(", ") }) : t("userTerminal.closeUnknown"),
			confirmLabel: t("userTerminal.closeLabel"),
			danger: true,
			focusCancel: true,
		} : {
			title: t("tmux.closeAgentWindowConfirmTitle"),
			message: t("tmux.closeAgentWindowConfirmMessage"),
			confirmLabel: t("tmux.closeAgentWindowConfirmLabel"),
			danger: true,
		});
		if (agreed) await api.request.tmuxCloseWindow({ taskId, windowId: first.windowId, force: true });
	} finally {
		notifyTmuxWindowsChanged(taskId);
	}
}
