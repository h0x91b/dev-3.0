import { type RefObject, useLayoutEffect } from "react";

/** Names a panel that opened from a control inside a modal dialog; `index.css` lifts it and dims what is under it. */
const OVER_DIALOG_ATTR = "data-over-dialog";

/**
 * A portalled panel and the dialog it opened from share one surface level, so alone it reads as part of the dialog.
 * `useOverlayLayer` calls this; a panel outside that stack calls it itself. `trigger` null: whatever had focus as it opened.
 */
export function useLiftOverDialog(panelRef: RefObject<HTMLElement | null>, trigger: () => Element | null | undefined): void {
	useLayoutEffect(() => {
		const opener = trigger() ?? document.activeElement;
		if (opener?.closest('[aria-modal="true"]')) panelRef.current?.setAttribute(OVER_DIALOG_ATTR, "");
	}, []);
}
