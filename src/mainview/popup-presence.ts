/**
 * Whether the user has a popup or a viewer open on this page. The toast layer reads it to
 * hold news about background events (`decisions/2026/12/24/hold-background-toasts-under-popups.md`).
 *
 * A new popup counts without doing anything: it closes on Escape (`useEscapeKey`,
 * `useOverlayLayer`) or carries a dialog/menu role. A viewer that is neither marks its
 * root with `data-holds-toasts`; `="focused"` counts only while focus is inside it.
 */

let claims = 0;
const claimListeners = new Set<() => void>();

/** Claim an open popup for as long as it is up. Returns the release function (idempotent). */
export function claimPopup(): () => void {
	claims += 1;
	for (const listener of claimListeners) listener();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		claims -= 1;
		for (const listener of claimListeners) listener();
	};
}

const POPUP_SELECTOR = [
	"[aria-modal='true']",
	"dialog[open]",
	"[role='dialog']",
	"[role='alertdialog']",
	"[role='menu']",
	"[data-holds-toasts]",
].join(",");

/** Hover readouts and previews come and go with the pointer: nobody opened them. */
const NOT_A_POPUP = "[data-toast-stack],[data-header-flyout],[data-hover-preview]";

function isShown(el: Element): boolean {
	return typeof el.checkVisibility === "function" ? el.checkVisibility({ visibilityProperty: true }) : true;
}

/** Popups and viewers on screen now, outermost first. */
export function openPopupElements(): Element[] {
	return [...document.querySelectorAll(POPUP_SELECTOR)].filter((el) => {
		if (el.closest(NOT_A_POPUP) || !isShown(el)) return false;
		if (el.getAttribute("data-holds-toasts") !== "focused" || el.matches("[aria-modal='true']")) return true;
		return el.contains(document.activeElement);
	});
}

export function isPopupOpen(): boolean {
	return claims > 0 || openPopupElements().length > 0;
}

/**
 * Calls back after anything that may open, close or relayout a popup. It watches the whole
 * document, so subscribe only while a toast is waiting for the answer.
 */
export function watchPopups(onChange: () => void): () => void {
	let timer: ReturnType<typeof setTimeout> | null = null;
	const schedule = () => {
		timer ??= setTimeout(() => {
			timer = null;
			onChange();
		}, 0);
	};
	const observer = new MutationObserver((records) => {
		// An anchored confirmation moves by inline style; every other style write is noise.
		if (records.some((record) => record.attributeName !== "style" || (record.target as Element).matches("[data-confirm-panel]"))) schedule();
	});
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["role", "aria-modal", "aria-expanded", "open", "hidden", "data-open", "data-holds-toasts", "style"],
	});
	claimListeners.add(schedule);
	// `focus`/`blur` on the window is how focus moving into an iframe shows itself.
	const events = ["focusin", "focus", "blur", "toggle"] as const;
	for (const name of events) window.addEventListener(name, schedule, true);
	return () => {
		if (timer) clearTimeout(timer);
		observer.disconnect();
		claimListeners.delete(schedule);
		for (const name of events) window.removeEventListener(name, schedule, true);
	};
}
