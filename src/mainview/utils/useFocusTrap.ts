import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { getOverlayLayerElements, getTabbableOverlayLayerElements } from "./overlay-layers";
import { managesPopupFocus } from "./popup-focus";

/**
 * Selector for natively-focusable / tabbable elements. Mirrors the common
 * "tabbable" set: links with href, enabled form controls, and anything with a
 * non-negative tabindex. Elements with tabindex="-1" are focusable only
 * programmatically, so they're excluded from the Tab ring.
 */
const FOCUSABLE_SELECTOR = [
	"a[href]",
	"button:not([disabled])",
	"input:not([disabled])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	'[tabindex]:not([tabindex="-1"])',
].join(",");

function collect(root: HTMLElement): HTMLElement[] {
	return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
		// A `button` with tabindex="-1" still matches the selector above but is not
		// tabbable — that is how a roving-focus listbox marks its rows.
		(el) => el.getAttribute("aria-hidden") !== "true" && el.tabIndex >= 0,
	);
}

/**
 * The innermost open portalled panel, when it has rows of its own to tab
 * through. `Select` keeps focus on its trigger and roves with
 * `aria-activedescendant`, so its options are `tabindex="-1"` and it deliberately
 * yields nothing here. See `utils/overlay-layers.ts`.
 */
function tabbablePanel(container: HTMLElement): { panel: HTMLElement; rows: HTMLElement[] } | null {
	const all = getTabbableOverlayLayerElements();
	// A dialog that is itself a layer (a picker over another dialog) answers only to layers opened above it.
	let own = -1;
	for (let i = 0; i < all.length; i++) if (all[i].contains(container)) own = i;
	const layers = all.slice(own + 1).filter((el) => !container.contains(el));
	const top = layers[layers.length - 1];
	if (!top) return null;
	const rows = collect(top);
	return rows.length > 0 ? { panel: top, rows } : null;
}

/**
 * While a portalled panel is open the ring narrows to that panel — Tab cycles
 * its rows instead of walking the dialog behind it, exactly as a dialog captures
 * Tab from the page. Unioning both would technically reach the rows, but only
 * after tabbing through the whole dialog, and it would let the user operate
 * controls the panel covers.
 */
function getFocusable(container: HTMLElement): HTMLElement[] {
	return tabbablePanel(container)?.rows ?? collect(container);
}

const NON_TEXT_INPUT_TYPES = new Set(["button", "submit", "reset", "checkbox", "radio", "file", "image", "range", "color", "hidden"]);

/** Whether WebKit's default Tab order (macOS Full Keyboard Access off) stops here: it skips buttons and links. */
function visitedByDefaultTab(el: HTMLElement): boolean {
	if (el.hasAttribute("tabindex")) return true;
	if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
	if (el instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(el.type);
	return el.isContentEditable;
}

/**
 * Mounted trap containers, each with its stacking stamp (higher = on top), and where
 * each one hands focus back on close. The stamp is taken at first render, parent
 * before child; registration runs in layout effects, child first, so its order is not
 * the stacking order when an outer and an inner dialog mount in one commit.
 */
const liveContainers = new Map<HTMLElement, number>();
let lastTrapStamp = 0;
const restoreTargets = new WeakMap<HTMLElement, Element | null>();

/**
 * The one trap that answers Tab: the innermost one holding focus, else the newest.
 * Without it, a dialog portalled over another had both traps answer, and the outer
 * one — seeing focus outside itself — dragged every Tab to the inner one's first row.
 */
function owningTrap(): HTMLElement | undefined {
	const active = document.activeElement;
	let owner: HTMLElement | undefined;
	let newest: HTMLElement | undefined;
	for (const [candidate, stamp] of liveContainers) {
		if (!newest || stamp > (liveContainers.get(newest) ?? 0)) newest = candidate;
		if (active && candidate.contains(active) && (!owner || owner.contains(candidate))) owner = candidate;
	}
	return owner ?? newest;
}

/**
 * True when no other trapped dialog sits over `container`: it owns focus, or is the
 * newest. A dialog without a trap of its own passes null. For window-level key handlers.
 */
export function isTopmostTrap(container: HTMLElement | null): boolean {
	const owner = owningTrap();
	return !owner || owner === container;
}

/** True when a mounted trapped dialog does not hold `element`, so focusing it would type behind that dialog. */
export function trapCovers(element: Element): boolean {
	for (const container of liveContainers.keys()) if (!container.contains(element)) return true;
	return false;
}

/**
 * A dialog that replaced another in the same commit captured an element inside
 * the old, now-detached dialog. Follow the chain back to the first element still
 * in the document — the trigger the replaced dialog would have restored to.
 */
function resolveRestoreTarget(target: Element | null): Element | null {
	let el = target;
	while (el && !el.isConnected) {
		let node: Element | null = el;
		while (node && !restoreTargets.has(node as HTMLElement)) node = node.parentElement;
		if (!node) return null;
		el = restoreTargets.get(node as HTMLElement) ?? null;
	}
	return el;
}

/** True when another mounted trap already holds focus — it opened in this dialog's place. */
function focusTakenByAnotherTrap(container: HTMLElement): boolean {
	const active = document.activeElement;
	if (!active) return false;
	for (const other of liveContainers.keys()) {
		if (other !== container && other.contains(active)) return true;
	}
	return false;
}

/**
 * Keeps keyboard focus inside a modal/dialog while it is mounted.
 *
 * Without a trap, Tab/Shift+Tab walk straight out of the modal into the page
 * behind it (task cards, labels, etc.), which is both confusing and lets the
 * user operate hidden UI. This hook:
 *   1. moves focus into the dialog container on mount (unless something inside
 *      already grabbed it, e.g. an `autoFocus` input),
 *   2. cycles Tab / Shift+Tab within the container's focusable elements,
 *   3. restores focus to whatever was focused before the dialog opened.
 *
 * Attach the returned ref to the dialog container element. The container should
 * be focusable itself (`tabIndex={-1}`) so step 1 has a target even when the
 * dialog has no focusable children yet.
 *
 * `shouldRestoreFocus` opts step 3 out: a dialog that hands the keyboard to
 * something else on success (a terminal it just spawned an agent into) must not
 * have focus yanked back to its own trigger button on unmount. It is a callback,
 * not a flag, because the decision is made in the click handler — the dialog
 * unmounts in that same commit and never re-renders to publish a new value.
 *
 * Works identically in the Electrobun desktop shell and the browser remote mode.
 */
export function useFocusTrap<T extends HTMLElement = HTMLElement>(
	options?: { shouldRestoreFocus?: () => boolean; enabled?: boolean },
): RefObject<T | null> {
	const ref = useRef<T>(null);
	const shouldRestore = useRef(options?.shouldRestoreFocus);
	shouldRestore.current = options?.shouldRestoreFocus;

	// Capture the trigger element at first render — before the dialog mounts and
	// before any `autoFocus` child runs — so focus can be restored on close.
	const previouslyFocused = useRef<Element | null>(null);
	const enabled = options?.enabled ?? true;
	if (!enabled) previouslyFocused.current = null;
	else if (previouslyFocused.current === null) {
		previouslyFocused.current = document.activeElement;
	}
	const stamp = useRef(0);
	if (!enabled) stamp.current = 0;
	else if (stamp.current === 0) stamp.current = ++lastTrapStamp;

	// Layout phase, so a dialog that replaces another in one commit is registered
	// before the replaced dialog's passive cleanup decides whether to restore focus.
	useLayoutEffect(() => {
		const container = ref.current;
		if (!enabled || !container) return;
		liveContainers.set(container, stamp.current);
		restoreTargets.set(container, previouslyFocused.current);
		return () => {
			liveContainers.delete(container);
		};
	}, [enabled]);

	useEffect(() => {
		const container = ref.current;
		if (!enabled || !container) return;
		const previous = previouslyFocused.current;

		// Pull focus into the dialog so the very first Tab is already trapped —
		// but don't steal it from an element inside that's already focused (an
		// autoFocus input, a programmatically-focused field).
		if (!container.contains(document.activeElement)) {
			container.focus();
		}

		// The Tab this trap let through, while its native move is in flight. A Tab anyone
		// prevents (this trap's own wrap, a component's handler) moves nothing natively.
		let nativeTab: KeyboardEvent | null = null;

		/**
		 * Focus that left what owns the ring: the open panel when there is one, else this
		 * dialog. Overlay layers and dialogs stacked above this one are not escapes; a
		 * dialog underneath is — typing there would edit what this one covers.
		 */
		function escaped(el: Element | null): boolean {
			if (!container || !el) return false;
			const open = tabbablePanel(container);
			if (open) return !open.panel.contains(el);
			if (container.contains(el)) return false;
			if (getOverlayLayerElements().some((layer) => layer.contains(el))) return false;
			const mine = liveContainers.get(container) ?? 0;
			for (const [other, stamp] of liveContainers) {
				if (other !== container && stamp > mine && other.contains(el)) return false;
			}
			return true;
		}

		/** Wrap a Tab that escaped. Native order skipped the dialog's ends to escape, so aim at an end it stops on. */
		function wrapBack(shift: boolean) {
			if (!container) return;
			const focusables = getFocusable(container);
			const stops = focusables.filter(visitedByDefaultTab);
			const pool = stops.length > 0 ? stops : focusables;
			const target = shift ? pool[pool.length - 1] : pool[0];
			target?.focus();
			// A hidden or inert target ignores focus(); never leave it on the element that escaped.
			if (!target || document.activeElement !== target) container.focus();
		}

		// WebKit's own Tab order skips buttons unless macOS Full Keyboard Access is on, so the
		// first/last the trap watches can be elements focus never visits — the native move then
		// leaves the dialog. Catch that and wrap instead. See decisions/2026/12/21/focus-trap-catches-webkit-tab-escape.md
		function onFocusIn(e: FocusEvent) {
			if (!nativeTab || nativeTab.defaultPrevented || !escaped(e.target as Element)) return;
			e.stopPropagation();
			const { shiftKey } = nativeTab;
			nativeTab = null;
			wrapBack(shiftKey);
		}

		function onKeyDown(e: KeyboardEvent) {
			if (e.key !== "Tab" || !container || owningTrap() !== container) return;
			if (!e.defaultPrevented) {
				nativeTab = e;
				// No focusin at all when focus leaves the page (to <body> or the browser chrome).
				setTimeout(() => {
					if (nativeTab !== e) return;
					nativeTab = null;
					if (e.defaultPrevented) return;
					const active = document.activeElement;
					if (!active || active === document.body || escaped(active)) wrapBack(e.shiftKey);
				}, 0);
			}

			const focusables = getFocusable(container);
			if (focusables.length === 0) {
				// Nothing to focus inside — keep focus on the container itself.
				e.preventDefault();
				return;
			}

			const first = focusables[0];
			const last = focusables[focusables.length - 1];
			const active = document.activeElement;

			// An open panel owns the ring. Focus still on its trigger (or anywhere
			// else in the dialog) is pulled straight into the panel, so the very
			// first Tab after opening a popover lands on one of its rows.
			const panel = tabbablePanel(container)?.rows;
			if (panel && !panel.includes(active as HTMLElement)) {
				e.preventDefault();
				(e.shiftKey ? last : first).focus();
				return;
			}

			const inside = panel ? true : container.contains(active);

			if (e.shiftKey) {
				// Backward: wrap to the last element at the first element, the
				// container, or if focus has escaped the dialog.
				if (active === first || active === container || !inside) {
					e.preventDefault();
					last.focus();
				}
			} else {
				// Forward: wrap to the first element only at the last element or if
				// focus escaped. When the container ITSELF holds focus (dialog just
				// opened), DON'T preventDefault — let the browser Tab natively into
				// the first child. A native Tab reliably triggers :focus-visible,
				// whereas a programmatic .focus() from the (non-focus-visible)
				// container does not, which left the very first Tab showing no ring.
				if (active === last || (!inside && active !== container)) {
					e.preventDefault();
					first.focus();
				}
			}
		}

		// Capture phase so the trap wins regardless of other keydown listeners.
		document.addEventListener("keydown", onKeyDown, true);
		document.addEventListener("focusin", onFocusIn, true);
		return () => {
			nativeTab = null;
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("focusin", onFocusIn, true);
			// Return focus to where the user was before the dialog opened — unless a
			// dialog that replaced this one already took it.
			if (shouldRestore.current?.() === false) return;
			if (focusTakenByAnotherTrap(container)) return;
			const active = document.activeElement;
			if (active && active !== document.body && !container.contains(active)) return;
			const target = resolveRestoreTarget(previous) as HTMLElement | null;
			if (!managesPopupFocus(target)) target?.focus?.();
		};
	}, [enabled]);

	return ref;
}
