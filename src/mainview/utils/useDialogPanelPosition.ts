import { type CSSProperties, type RefObject, useCallback, useLayoutEffect, useState } from "react";

const PAD = 8;
const GAP = 6;

/**
 * Where a portalled panel sits under its trigger: below, else above, clamped inside the dialog the trigger is in. Opening
 * upward covered the dialog's own title, and past its edge the panel hid behind the modal's chrome.
 */
export function useDialogPanelPosition(panelRef: RefObject<HTMLElement | null>, anchor: DOMRect, triggerRef: RefObject<HTMLElement | null>): CSSProperties {
	// Opacity, not `visibility`, hides the pre-measure frame: a visibility-hidden element cannot take focus.
	const [style, setStyle] = useState<CSSProperties>({ top: anchor.top, left: anchor.left, opacity: 0 });
	const place = useCallback(() => {
		if (!panelRef.current) return;
		const panel = panelRef.current.getBoundingClientRect();
		const dialog = triggerRef.current?.closest("[role=dialog]")?.getBoundingClientRect() ?? null;
		const minTop = Math.max(PAD, dialog ? dialog.top + PAD : PAD);
		const maxBottom = Math.min(window.innerHeight - PAD, dialog ? dialog.bottom - PAD : window.innerHeight - PAD);
		const below = anchor.bottom + GAP;
		const above = anchor.top - panel.height - GAP;
		// The final clamp is against the viewport: a panel taller than its dialog stays fully visible.
		let top = below + panel.height > maxBottom && above >= minTop ? above : below;
		top = Math.max(PAD, Math.min(top, window.innerHeight - PAD - panel.height));
		const minLeft = Math.max(PAD, dialog ? dialog.left + PAD : PAD);
		const maxRight = Math.min(window.innerWidth - PAD, dialog ? dialog.right - PAD : window.innerWidth - PAD);
		const inDialog = anchor.left + panel.width > maxRight ? Math.max(minLeft, maxRight - panel.width) : anchor.left;
		const left = Math.max(PAD, Math.min(inDialog, window.innerWidth - PAD - panel.width));
		setStyle({ top, left, opacity: 1 });
	}, [anchor, panelRef, triggerRef]);
	// The panel grows after mount (usage arrives async, rows expand), so measuring once would leave it off the screen.
	useLayoutEffect(() => {
		place();
		const panel = panelRef.current;
		if (!panel || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(place);
		observer.observe(panel);
		return () => observer.disconnect();
	}, [place, panelRef]);
	return style;
}
