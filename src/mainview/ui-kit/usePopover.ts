import { useCallback, useEffect, useRef } from "react";
import { createOverlayKit, type OverlayKit } from "../../shared/ui-kit/overlay.js";

let kit: OverlayKit | null = null;

/** The window's one overlay kit: the same module the artifact starter inlines into app.js. */
export function overlayKit(): OverlayKit {
	kit ??= createOverlayKit(window);
	return kit;
}

/**
 * A kit popover menu: top-layer placement, flip, arrow keys, Escape and outside
 * click come from the shared overlay module. Render the panel unconditionally
 * inside a `.dev3-ui` subtree; the kit hides it until it opens.
 */
export function usePopover<T extends HTMLElement = HTMLButtonElement>({ onOpen, haspopup }: { onOpen?: () => void; haspopup?: "menu" | "listbox" | "dialog" } = {}) {
	const triggerRef = useRef<T>(null);
	const panelRef = useRef<HTMLDivElement>(null);
	const onOpenRef = useRef(onOpen);
	onOpenRef.current = onOpen;

	useEffect(() => {
		const trigger = triggerRef.current;
		const panel = panelRef.current;
		if (!trigger || !panel) return;
		const ui = overlayKit();
		const controller = new AbortController();
		ui.bindPopover(trigger, panel, controller.signal);
		// The kit announces a menu; a panel that is a listbox or a dialog says so instead.
		if (haspopup) trigger.setAttribute("aria-haspopup", haspopup);
		const handle = ui.popoverHandle(panel);
		// The kit's own click listener stops propagation, so React never sees this click.
		trigger.addEventListener("click", () => {
			if (handle.isOpen) onOpenRef.current?.();
		}, { signal: controller.signal });
		// The kit closes on Escape at the document; inside the app it must not also
		// reach the view's own Escape handlers.
		panel.addEventListener("keydown", (event) => {
			if (event.key !== "Escape" || !handle.isOpen) return;
			event.stopPropagation();
			handle.close();
		}, { signal: controller.signal });
		return () => controller.abort();
	}, []);

	const close = useCallback(() => overlayKit().popoverHandle(panelRef.current).close(), []);
	return { triggerRef, panelRef, close };
}
