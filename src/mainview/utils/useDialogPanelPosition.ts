import { type CSSProperties, type RefObject, useCallback, useLayoutEffect, useState } from "react";

const PAD = 8;
const GAP = 6;

/**
 * Where a portalled panel sits beside its trigger, never over it: below or above inside the dialog the trigger is in, else
 * below or above in the window, else on the roomier side, cut to the room there. The panel's own list must be able to shrink.
 */
export function useDialogPanelPosition(panelRef: RefObject<HTMLElement | null>, anchor: DOMRect, triggerRef: RefObject<HTMLElement | null>): CSSProperties {
	// Opacity, not `visibility`, hides the pre-measure frame: a visibility-hidden element cannot take focus.
	const [style, setStyle] = useState<CSSProperties>({ top: anchor.top, left: anchor.left, opacity: 0 });
	const place = useCallback(() => {
		if (!panelRef.current) return;
		// Measured without the cut an earlier pass made, or a panel once cut would never grow back.
		const cut = panelRef.current.style.maxHeight;
		panelRef.current.style.maxHeight = "";
		const panel = panelRef.current.getBoundingClientRect();
		panelRef.current.style.maxHeight = cut;
		const dialog = triggerRef.current?.closest("[role=dialog]")?.getBoundingClientRect() ?? null;
		const minTop = Math.max(PAD, dialog ? dialog.top + PAD : PAD);
		const maxBottom = Math.min(window.innerHeight - PAD, dialog ? dialog.bottom - PAD : window.innerHeight - PAD);
		const below = anchor.bottom + GAP;
		const above = anchor.top - panel.height - GAP;
		const roomBelow = window.innerHeight - PAD - below;
		const roomAbove = anchor.top - GAP - PAD;
		const fits = (room: number) => panel.height <= room;
		const goesBelow = fits(maxBottom - below) || (above < minTop && (fits(roomBelow) || (!fits(roomAbove) && roomBelow >= roomAbove)));
		const top = goesBelow ? below : Math.max(PAD, above);
		const room = goesBelow ? roomBelow : roomAbove;
		const minLeft = Math.max(PAD, dialog ? dialog.left + PAD : PAD);
		const maxRight = Math.min(window.innerWidth - PAD, dialog ? dialog.right - PAD : window.innerWidth - PAD);
		const inDialog = anchor.left + panel.width > maxRight ? Math.max(minLeft, maxRight - panel.width) : anchor.left;
		const left = Math.max(PAD, Math.min(inDialog, window.innerWidth - PAD - panel.width));
		setStyle({ top, left, opacity: 1, ...(fits(room) ? {} : { maxHeight: room }) });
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
