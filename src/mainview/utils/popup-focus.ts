import { isPopupOpen, openPopupElements, watchPopups } from "../popup-presence";
import { isTouchPrimary } from "./platform";

export function selectingElsewhere(box: HTMLElement): boolean {
	const selection = document.getSelection();
	return !!selection && !selection.isCollapsed && !box.contains(selection.anchorNode);
}

const managed = new WeakSet<Element>();
let interrupted: { box: HTMLTextAreaElement; cancel: () => void; key: (event: KeyboardEvent, quietMs: number) => boolean } | null = null;

/** A trap must not restore a covered composer, or undo a deliberate move to another field. */
export function managesPopupFocus(target: Element | null): boolean {
	return !!target && managed.has(target);
}

/** Runs before dialog shortcuts and the guard that normally discards stray keystrokes. */
export function keepInterruptedTyping(event: KeyboardEvent, quietMs: number): boolean {
	return interrupted?.key(event, quietMs) ?? false;
}

const FIELD = "textarea,input,select,[contenteditable=true],[data-terminal=true]";
const TRIGGER = "button, a, [role=button]";

/** Insert only plain text, never replay a shortcut or submit a form. Keep keyboard focus inside the dialog. */
function insertText(box: HTMLTextAreaElement, text: string) {
	const at = box.selectionStart;
	const value = box.value.slice(0, at) + text + box.value.slice(box.selectionEnd);
	// React tracks writes through the instance setter; the native setter lets the input event report the edit.
	Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, value);
	box.setSelectionRange(at + text.length, at + text.length);
	box.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
}

/** Only watch popup lifetimes after the keyboard actually left this box. */
export function registerPopupReturn(box: HTMLTextAreaElement): () => void {
	managed.add(box);
	let pressed: Element | null = null;
	function pointer(event: PointerEvent) {
		pressed = document.activeElement === box && event.target instanceof Element ? event.target.closest(TRIGGER) : null;
	}
	function blur(event: FocusEvent) {
		if (isTouchPrimary() || document.activeElement === box) return;
		interrupted?.cancel();
		const next = event.relatedTarget instanceof Element ? event.relatedTarget : null;
		const trigger = pressed ?? next?.closest(TRIGGER);
		pressed = null;
		if (next?.matches(FIELD) && !isPopupOpen()) return;
		// Disclosures, side panels and actionable notifications have no modal role or Escape claim.
		const toast = trigger?.closest("[data-toast-id]");
		const dock = trigger?.matches("[data-task-dock-region], [role=tab], [data-dock-nodrag]")
			? trigger.closest("[data-task-dock-region]")?.getAttribute("data-task-dock-region") : null;
		const controls = trigger?.getAttribute("aria-controls");
		const disclosure = controls && document.getElementById(controls)?.matches("[data-decision-panel]");
		let opened = !!toast || (!!dock && !!trigger?.closest("[data-dock-column]")) || isPopupOpen();
		let top: Element | undefined;
		let frame = 0;
		let typing = true;
		let since = performance.now();
		const stopWatching = watchPopups(sync);
		// A pointer press can blur before the click mounts its popup. Don't watch unrelated work indefinitely.
		const expiry = setTimeout(() => { if (!opened) cancel(); }, 1500);
		function cancel() {
			clearTimeout(expiry);
			cancelAnimationFrame(frame);
			stopWatching();
			document.removeEventListener("pointerdown", deliberate, true);
			document.removeEventListener("focusin", onFocus, true);
			window.removeEventListener("focus", sync);
			if (interrupted?.box === box) interrupted = null;
		}
		function onFocus(event: FocusEvent) {
			const active = event.target;
			if (!(active instanceof Element)) return;
			if (active === box) return cancel();
			// Each new request gets its own opening interval, even when the previous one held focus for minutes.
			const popup = openPopupElements().find((el) => el.contains(active));
			if (!popup && active.matches(FIELD)) return cancel();
			if (popup && popup !== top) {
				top = popup;
				opened = true;
				typing = true;
				since = performance.now();
			}
		}
		function deliberate() {
			typing = false;
			if (!opened && !isPopupOpen()) cancel();
		}
		function canReturn() {
			const active = document.activeElement;
			return box.isConnected && !box.disabled && !box.closest("[hidden],[inert]") && !selectingElsewhere(box)
				&& (!active || active === document.body || active === trigger || (!!dock && active.getAttribute("data-task-dock-region") === dock));
		}
		function covered() {
			return isPopupOpen() || toast?.isConnected
				|| (disclosure && trigger?.isConnected && trigger.getAttribute("aria-expanded") === "true")
				|| (dock && document.querySelector(`[data-dock-column="${CSS.escape(dock)}"]`));
		}
		function sync() {
			if (interrupted?.cancel !== cancel) return;
			const active = document.activeElement;
			if (active === box || !box.isConnected) return cancel();
			if (covered()) {
				if (!opened) since = performance.now();
				opened = true;
				return;
			}
			if (!opened || frame || !document.hasFocus()) return;
			// Trap cleanups and the next queued dialog can land in different React commits.
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (!document.hasFocus() || covered()) return;
				cancel();
				if (canReturn()) box.focus({ preventScroll: true });
			});
		}
		function key(e: KeyboardEvent, quietMs: number) {
			if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey || e.altKey) return false;
			if (e.key === "Tab" || e.key.startsWith("Arrow")) typing = false;
			if (e.key !== "Enter" && e.key.length !== 1) return false;
			const active = document.activeElement;
			if (active?.matches(FIELD) || box.disabled || !box.isConnected) return false;
			if (isPopupOpen()) {
				if (!typing || performance.now() - since > quietMs || selectingElsewhere(box)) return false;
			} else if (!opened || !canReturn() || covered()) return false;
			since = performance.now();
			if (e.key !== "Enter") insertText(box, e.key);
			return true;
		}
		interrupted = { box, cancel, key };
		document.addEventListener("pointerdown", deliberate, true);
		document.addEventListener("focusin", onFocus, true);
		window.addEventListener("focus", sync);
		queueMicrotask(sync);
	}
	document.addEventListener("pointerdown", pointer, true);
	box.addEventListener("blur", blur);
	return () => {
		managed.delete(box);
		if (interrupted?.box === box) interrupted.cancel();
		document.removeEventListener("pointerdown", pointer, true);
		box.removeEventListener("blur", blur);
	};
}
