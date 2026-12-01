/**
 * The renderer's stacking scale, lowest first. Each tier is a band: call sites keep
 * their literal Tailwind `z-[N]` (JIT needs literals), and the number must fall in
 * the tier's band. `__tests__/z-layers.test.ts` scans the renderer and fails when
 * anything outside the menu tier reaches the toast layer.
 * Why toasts sit above modals: `decisions/2026/12/01/toast-layer-above-modals.md`.
 */
export const Z_LAYER = {
	/** In-page layering: sticky headers, resize handles, card decorations (0–50). */
	content: 50,
	/** Remote-only status pills in the bottom-left corner (`StatusDock`). */
	dock: 55,
	/** Dialogs, viewers, lightboxes, the confirm host, blocking gates (60–1000). */
	modal: 1000,
	/** Hover cards, tooltips, help cards, header flyouts (1100–1250). */
	popover: 1250,
	/** The toast stack: feedback must stay readable over whatever surface raised it. */
	toast: 1300,
	/**
	 * Anchored menus and dropdowns, plus the tooltip tier that rides on them
	 * (9999–10100). They open on a press and close on the next one, so covering a
	 * toast for that moment beats a toast covering the menu the user is reading.
	 */
	menu: 10100,
} as const;
