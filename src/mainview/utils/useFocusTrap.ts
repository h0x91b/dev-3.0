import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { getTabbableOverlayLayerElements } from "./overlay-layers";

/**
 * Selector for natively-focusable / tabbable elements. Mirrors the common
 * "tabbable" set: links with href, enabled form controls, and anything with a
 * non-negative tabindex. Elements with tabindex="-1" are focusable only
 * programmatically, so they're excluded from the Tab ring.
 */
const FOCUSABLE_SELECTOR = [
	"a[href]",
	"button:not([disabled])",
	'input:not([disabled]):not([type="hidden"])',
	"select:not([disabled])",
	"textarea:not([disabled])",
	"summary",
	'[tabindex]:not([tabindex="-1"])',
].join(",");

function isNamedRadio(el: HTMLElement): el is HTMLInputElement {
	return el instanceof HTMLInputElement && el.type === "radio" && el.name !== "";
}

/** A radio group is one Tab stop, as natively: its checked button, else its first. */
function oneStopPerRadioGroup(els: HTMLElement[]): HTMLElement[] {
	const stops = new Map<string, HTMLInputElement>();
	for (const el of els) {
		if (!isNamedRadio(el)) continue;
		const current = stops.get(el.name);
		if (!current || (!current.checked && el.checked)) stops.set(el.name, el);
	}
	return els.filter((el) => !isNamedRadio(el) || stops.get(el.name) === el);
}

function collect(root: HTMLElement): HTMLElement[] {
	return oneStopPerRadioGroup(
		Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
			// A `button` with tabindex="-1" still matches the selector above but is not
			// tabbable — that is how a roving-focus listbox marks its rows.
			(el) => el.getAttribute("aria-hidden") !== "true" && el.tabIndex >= 0,
		),
	);
}

/**
 * The innermost open portalled panel, when it has rows of its own to tab
 * through. `Select` keeps focus on its trigger and roves with
 * `aria-activedescendant`, so its options are `tabindex="-1"` and it deliberately
 * yields nothing here. See `utils/overlay-layers.ts`.
 */
function tabbablePanel(container: HTMLElement): HTMLElement[] | null {
	const layers = getTabbableOverlayLayerElements().filter((el) => !container.contains(el));
	const top = layers[layers.length - 1];
	if (!top) return null;
	const rows = collect(top);
	return rows.length > 0 ? rows : null;
}

/**
 * While a portalled panel is open the ring narrows to that panel — Tab cycles
 * its rows instead of walking the dialog behind it, exactly as a dialog captures
 * Tab from the page. Unioning both would technically reach the rows, but only
 * after tabbing through the whole dialog, and it would let the user operate
 * controls the panel covers.
 */
function getFocusable(container: HTMLElement): HTMLElement[] {
	return tabbablePanel(container) ?? collect(container);
}

/** Mounted trap containers, and where each one hands focus back on close. */
const liveContainers = new Set<HTMLElement>();
const restoreTargets = new WeakMap<HTMLElement, Element | null>();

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

/**
 * The trap that answers Tab: the innermost one holding focus, else the newest.
 * A confirm portalled over a modal and a dialog nested inside one would
 * otherwise both move focus on the same key press.
 */
function owningTrap(): HTMLElement | undefined {
	const active = document.activeElement;
	let owner: HTMLElement | undefined;
	let newest: HTMLElement | undefined;
	for (const c of liveContainers) {
		newest = c;
		if (active && c.contains(active) && (!owner || owner.contains(c))) owner = c;
	}
	return owner ?? newest;
}

/**
 * Where a step from `active` starts in `ring`. An element outside the ring —
 * the container itself, a `tabindex="-1"` row, or focus that already escaped —
 * steps to the nearest ring element in document order, wrapping at the ends.
 */
function stepStart(ring: HTMLElement[], active: Element | null, backward: boolean): number {
	const at = active ? ring.indexOf(active as HTMLElement) : -1;
	if (at >= 0) return backward ? at - 1 : at + 1;
	if (!active) return backward ? ring.length - 1 : 0;
	if (backward) {
		for (let i = ring.length - 1; i >= 0; i--) {
			if (ring[i].compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) return i;
		}
		return ring.length - 1;
	}
	const next = ring.findIndex((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
	return next >= 0 ? next : 0;
}

/**
 * Moves focus one Tab stop along the ring, skipping any element that refuses
 * focus (hidden, inside a closed `<details>` or an inert subtree).
 * `focusVisible` keeps the ring showing in WebKit, which otherwise hides it on
 * a scripted focus that follows a mouse click; Chromium shows it either way.
 */
function stepFocus(container: HTMLElement, backward: boolean) {
	const ring = getFocusable(container);
	if (ring.length === 0) {
		if (!container.contains(document.activeElement)) container.focus();
		return;
	}
	const start = stepStart(ring, document.activeElement, backward);
	for (let i = 0; i < ring.length; i++) {
		const offset = backward ? -i : i;
		const el = ring[(((start + offset) % ring.length) + ring.length) % ring.length];
		el.focus({ focusVisible: true });
		if (document.activeElement === el) return;
	}
}

/** True when focus sits in the dialog or in the panel that currently owns its ring. */
function focusInsideRing(container: HTMLElement): boolean {
	const active = document.activeElement;
	if (!active) return false;
	const panel = tabbablePanel(container);
	return panel ? panel.includes(active as HTMLElement) : container.contains(active);
}

/** True when another mounted trap already holds focus — it opened in this dialog's place. */
function focusTakenByAnotherTrap(container: HTMLElement): boolean {
	const active = document.activeElement;
	if (!active) return false;
	for (const other of liveContainers) {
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
 *      moving focus itself on every press (see below),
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
 * The trap never lets the browser perform a Tab move. Under macOS's default
 * keyboard setting WKWebView's native Tab skips buttons and links, so a
 * "wrap only at the first/last element" trap let it jump straight past them and
 * out of the dialog. A component that claims Tab itself (`preventDefault` in its
 * own handler, e.g. an autocomplete accepting a suggestion) keeps it.
 *
 * Works identically in the Electrobun desktop shell and the browser remote mode.
 */
export function useFocusTrap<T extends HTMLElement = HTMLElement>(
	options?: { shouldRestoreFocus?: () => boolean },
): RefObject<T | null> {
	const ref = useRef<T>(null);
	const shouldRestore = useRef(options?.shouldRestoreFocus);
	shouldRestore.current = options?.shouldRestoreFocus;

	// Capture the trigger element at first render — before the dialog mounts and
	// before any `autoFocus` child runs — so focus can be restored on close.
	const previouslyFocused = useRef<Element | null>(null);
	if (previouslyFocused.current === null) {
		previouslyFocused.current = document.activeElement;
	}

	// Layout phase, so a dialog that replaces another in one commit is registered
	// before the replaced dialog's passive cleanup decides whether to restore focus.
	useLayoutEffect(() => {
		const container = ref.current;
		if (!container) return;
		liveContainers.add(container);
		restoreTargets.set(container, previouslyFocused.current);
		return () => {
			liveContainers.delete(container);
		};
	}, []);

	useEffect(() => {
		const container = ref.current;
		if (!container) return;

		// Pull focus into the dialog so the very first Tab is already trapped —
		// but don't steal it from an element inside that's already focused (an
		// autoFocus input, a programmatically-focused field).
		if (!container.contains(document.activeElement)) {
			container.focus();
		}

		// Capture marks the press as ours before any handler runs; the window-level
		// bubble listener moves focus after every handler had its say. A handler
		// that stops propagation instead lets the native move happen, so the timer
		// pulls focus back if that move left the dialog.
		let pending: KeyboardEvent | null = null;

		function onKeyDownCapture(e: KeyboardEvent) {
			if (e.key !== "Tab" || !container || owningTrap() !== container) return;
			pending = e;
			setTimeout(() => {
				if (pending !== e) return;
				pending = null;
				if (!e.defaultPrevented && !focusInsideRing(container)) stepFocus(container, e.shiftKey);
			}, 0);
		}

		function onKeyDownBubble(e: KeyboardEvent) {
			if (pending !== e || !container) return;
			pending = null;
			if (e.defaultPrevented) return;
			e.preventDefault();
			stepFocus(container, e.shiftKey);
		}

		document.addEventListener("keydown", onKeyDownCapture, true);
		window.addEventListener("keydown", onKeyDownBubble);
		return () => {
			document.removeEventListener("keydown", onKeyDownCapture, true);
			window.removeEventListener("keydown", onKeyDownBubble);
			pending = null;
			// Return focus to where the user was before the dialog opened — unless a
			// dialog that replaced this one already took it.
			if (shouldRestore.current?.() === false) return;
			if (focusTakenByAnotherTrap(container)) return;
			(resolveRestoreTarget(previouslyFocused.current) as HTMLElement | null)?.focus?.();
		};
	}, []);

	return ref;
}
