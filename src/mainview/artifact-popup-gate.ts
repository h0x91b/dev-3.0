import { isPopupOpen } from "./popup-presence";
import { activeDockKey, getTaskDockSeat } from "./task-panels/dock-store";
import { msUntilUserIdle, unsolicitedDialogOnScreen } from "./unsolicited-dialog-turn";

/** How often a held artifact looks again: nothing tells the page that the user went quiet. */
export const ARTIFACT_POPUP_RETRY_MS = 500;

/** The user has an answer in progress in this task's question dock: focus, a pick or words not sent yet. */
function answeringQuestion(taskId: string): boolean {
	const panels = document.querySelectorAll<HTMLElement>(`[data-task-workspace="${CSS.escape(taskId)}"] [data-decision-panel]`);
	return [...panels].some((panel) => panel.contains(document.activeElement)
		|| panel.querySelector("input:checked") !== null
		|| [...panel.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>("textarea, input[type='text']")].some((field) => field.value.trim() !== ""));
}

/**
 * Whether an artifact an agent just published may cover its task's chat now: the rule agent dialogs
 * wait under (nothing typed or clicked for 15 s, no other dialog), plus no popup or viewer open and
 * no question being answered. See `decisions/2026/12/25/artifacts-open-as-popup-in-dev3-agent.md`.
 */
export function artifactPopupMayOpen(taskId: string): boolean {
	return getTaskDockSeat(activeDockKey(taskId)) !== undefined
		&& !unsolicitedDialogOnScreen()
		&& !isPopupOpen()
		&& msUntilUserIdle() === 0
		&& !answeringQuestion(taskId);
}
