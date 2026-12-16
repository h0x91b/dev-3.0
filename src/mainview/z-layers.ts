/**
 * The renderer's stacking scale, lowest first. Each tier is a band: call sites keep
 * their literal Tailwind `z-[N]` (JIT needs literals) inside the tier's band, and
 * `__tests__/z-layers.test.ts` pins the bands and who may sit above the toasts.
 * Why toasts sit where they do: `decisions/2026/12/01/toast-layer-above-modals.md`.
 */
export const Z_LAYER = {
	/**
	 * In-page layering (0–50): sticky headers, resize handles, card decorations — and,
	 * as a known leftover, several older z-50 dropdowns that still open under toasts.
	 */
	content: 50,
	/** Remote-only status pills in the bottom-left corner (`StatusDock`). */
	dock: 55,
	/** Dialogs, viewers, lightboxes, the confirm host, blocking gates (60–1000). */
	modal: 1000,
	/** The toast stack: above every modal, so feedback a surface raises stays visible. */
	toast: 1050,
	/** Hover cards, tooltips, help cards, header flyouts, anchored pickers (1100–1250). */
	popover: 1250,
	/**
	 * Press-to-open menus and dropdowns with their click-catching backdrops, plus the
	 * tooltip tier that rides on them (9999–10100).
	 */
	menu: 10100,
} as const;

/** Lower edge of the popover and menu bands. */
export const POPOVER_FLOOR = 1100;
export const MENU_FLOOR = 9999;
