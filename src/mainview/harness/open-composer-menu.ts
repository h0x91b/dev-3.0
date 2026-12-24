import { useEffect, useRef } from "react";

const OPEN_COMPOSER_MENU_EVENT = "dev3:openComposerMenu";

type ComposerMenuView = "context" | "account";

function request(taskId: string, view: ComposerMenuView): void {
	// After the click that asked: the menu closes on an outside click, and this one is still on its way.
	setTimeout(() => window.dispatchEvent(new CustomEvent(OPEN_COMPOSER_MENU_EVENT, { detail: { taskId, view } })));
}

/** Opens the token limits of this task's chat in its model menu, the one place that edits them. */
export const openContextLimits = (taskId: string): void => request(taskId, "context");

/** Opens the chat's model menu on the accounts that run its model, with its other models one step away. */
export const openAccountPicker = (taskId: string): void => request(taskId, "account");

export function useComposerMenuRequest(taskId: string, open: (view: ComposerMenuView) => void): void {
	const latest = useRef(open);
	latest.current = open;
	useEffect(() => {
		const onOpen = (e: Event) => {
			const { taskId: asked, view } = (e as CustomEvent<{ taskId: string; view: ComposerMenuView }>).detail;
			if (asked === taskId) latest.current(view);
		};
		window.addEventListener(OPEN_COMPOSER_MENU_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_COMPOSER_MENU_EVENT, onOpen);
	}, [taskId]);
}
