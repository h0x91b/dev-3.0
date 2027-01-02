/**
 * The keyboard goes to a dev3 chat's composer once each time the user opens that chat; a stream, a reload or a
 * wake is never an entry. Why a gesture window and not "focus on mount": decisions/2026/12/21/composer-focus-on-chat-entry.md.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { getTabbableOverlayLayerElements } from "../utils/overlay-layers";
import { isTouchPrimary } from "../utils/platform";
import { registerPopupReturn, selectingElsewhere } from "../utils/popup-focus";

/** A chat mounted this soon after the user's own click or key is the user opening it. */
export const ENTRY_GESTURE_MS = 1500;
/** An entry whose box is not ready by then is dropped: focusing it later would surprise whoever is reading. */
export const ENTRY_TTL_MS = 15_000;
const RETRY_MS = 100;

/** `within`: the task whose workspace took the gesture, off its tab strip — working in that task, not opening it. */
let lastGesture: { at: number; within: string | null } = { at: Number.NEGATIVE_INFINITY, within: null };
const requested = new Map<string, number>();

function workspaceOf(target: EventTarget | null): string | null {
	if (!(target instanceof Element) || target.closest('[role="tablist"]')) return null;
	return target.closest("[data-task-workspace]")?.getAttribute("data-task-workspace") ?? null;
}

function noteGesture(event: Event) {
	if (event.isTrusted) lastGesture = { at: performance.now(), within: workspaceOf(event.target) };
}

if (typeof window !== "undefined") {
	window.addEventListener("pointerdown", noteGesture, true);
	window.addEventListener("keydown", noteGesture, true);
}

/** For an entry that mounts later than a click allows: a launched chat appears once the host has made it. */
export function requestComposerEntry(conversationKey: string): void {
	requested.set(conversationKey, performance.now() + ENTRY_TTL_MS);
}

/** @internal Tests only. */
export function _resetComposerEntryForTests(): void {
	lastGesture = { at: Number.NEGATIVE_INFINITY, within: null };
	requested.clear();
}

/** @internal Tests only: a gesture as the capture listener would record it. */
export function _noteGestureForTests(at = performance.now(), target: Element | null = null): void {
	lastGesture = { at, within: workspaceOf(target) };
}

const TEXT_ENTRY = 'textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"], [role="combobox"], [role="searchbox"], input:not([type="button"], [type="checkbox"], [type="radio"], [type="submit"], [type="reset"])';

/** Where the user's keyboard already has a job: typing elsewhere, arrowing a tab strip, a terminal. */
function keepsKeyboard(element: Element): boolean {
	return element.matches(TEXT_ENTRY) || element.matches('[role="tab"]') || !!element.closest('[data-terminal="true"]');
}

function overlayOpen(): boolean {
	return getTabbableOverlayLayerElements().length > 0 || !!document.querySelector("[aria-modal='true'], [role='alertdialog'], [role='menu']");
}

// Settings replaces the workspace. Only an otherwise eligible entry to the same chat uses its saved range.
let lastRange: { key: string; start: number; end: number; direction: HTMLTextAreaElement["selectionDirection"]; length: number } | null = null;

type Attempt = "focused" | "wait" | "drop";

function attempt(box: HTMLTextAreaElement | null, from: Element | null, key: string): Attempt {
	if (!box || !box.isConnected || box.disabled || box.closest("[inert]") || box.getClientRects().length === 0) return "wait";
	const active = document.activeElement;
	if (active === box) return "focused";
	const untouched = !active || active === document.body || (active === from && !keepsKeyboard(active));
	if (!untouched || overlayOpen() || selectingElsewhere(box)) return "drop";
	// A question or an approval waiting in the dock is the user's to pick: typing there would answer nothing.
	if (box.closest("[data-task-workspace]")?.querySelector("[data-decision-panel]:not([hidden])")) return "drop";
	// A draft read back into a fresh box has its caret at the start; typing goes on after it. A selection made stays.
	const untouchedCaret = box.value.length > 0 && box.selectionStart === 0 && box.selectionEnd === 0;
	box.focus({ preventScroll: true });
	if (document.activeElement !== box) return "wait";
	if (lastRange?.key === key && lastRange.length === box.value.length) box.setSelectionRange(lastRange.start, lastRange.end, lastRange.direction);
	else if (untouchedCaret) box.setSelectionRange(box.value.length, box.value.length);
	lastRange = null;
	return "focused";
}

/**
 * Called by the chat's view, keyed by its conversation: `ready` once its conversation is read. Waits for the box
 * when it is not there yet, and gives the entry up the moment the user clicks anywhere or focus moves elsewhere.
 * `shown` false means mounted out of sight; showing it again is an entry under the same rules.
 */
export function useComposerEntryFocus(conversationKey: string, input: RefObject<HTMLTextAreaElement | null>, ready: boolean, shown = true): void {
	const entry = useRef<{ from: Element | null; until: number; settle: () => void } | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

	useLayoutEffect(() => {
		const box = input.current;
		if (!ready || !shown || !box) return;
		const unregister = registerPopupReturn(box);
		return () => {
			lastRange = { key: conversationKey, start: box.selectionStart, end: box.selectionEnd, direction: box.selectionDirection, length: box.value.length };
			unregister();
		};
	}, [conversationKey, input, ready, shown]);

	useLayoutEffect(() => {
		if (!shown) return;
		const now = performance.now();
		const asked = (requested.get(conversationKey) ?? Number.NEGATIVE_INFINITY) >= now;
		const opened = now - lastGesture.at <= ENTRY_GESTURE_MS && lastGesture.within !== harnessOwnerTaskId(conversationKey);
		if ((!asked && !opened) || isTouchPrimary()) return;
		const from = document.activeElement;
		const stop = () => {
			if (entry.current?.settle !== settle) return;
			entry.current = null;
			if (timer.current) clearTimeout(timer.current);
			timer.current = null;
			document.removeEventListener("pointerdown", onPointer, true);
			document.removeEventListener("focusin", onFocus, true);
		};
		// Settled for good; an unmount only stops, so a remount (StrictMode's included) still finds a launch's request.
		const settle = () => {
			stop();
			requested.delete(conversationKey);
		};
		const onPointer = (event: Event) => {
			if (event.target !== input.current) settle();
		};
		const onFocus = (event: Event) => {
			if (event.target !== input.current && event.target !== from) settle();
		};
		entry.current = { from, until: now + ENTRY_TTL_MS, settle };
		document.addEventListener("pointerdown", onPointer, true);
		document.addEventListener("focusin", onFocus, true);
		return stop;
	}, [conversationKey, shown]);

	useEffect(() => {
		if (!ready || !entry.current || timer.current) return;
		const run = () => {
			timer.current = null;
			const pending = entry.current;
			if (!pending) return;
			const result = performance.now() > pending.until ? "drop" : attempt(input.current, pending.from, conversationKey);
			if (result === "wait") timer.current = setTimeout(run, RETRY_MS);
			else pending.settle();
		};
		run();
	});
}
