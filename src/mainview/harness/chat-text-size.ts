import { useSyncExternalStore } from "react";

/**
 * The dev3 conversation's text size: one local preference for every dev3 task, in the same
 * steps as a dev3 artifact's A− / 100% / A+ control. Only the chat's text reads it, through
 * `--dev3-text-scale`; app zoom, the terminal and artifacts keep their own settings.
 */
export const CHAT_TEXT_SCALE_STEPS = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5] as const;
export const DEFAULT_CHAT_TEXT_SCALE = 1;
export const CHAT_TEXT_SCALE_KEY = "dev3-chat-text-scale";
/** The custom property every scaled font size multiplies by (tailwind.config.js and the chat's CSS). */
export const TEXT_SCALE_PROPERTY = "--dev3-text-scale";

const DEFAULT_INDEX = CHAT_TEXT_SCALE_STEPS.indexOf(DEFAULT_CHAT_TEXT_SCALE);

/** A stored value that is not one of the steps (hand-edited, from a future build) reads as the default. */
function indexOf(raw: string | null): number {
	if (raw === null || raw.trim() === "") return DEFAULT_INDEX;
	const index = (CHAT_TEXT_SCALE_STEPS as readonly number[]).indexOf(Number(raw));
	return index === -1 ? DEFAULT_INDEX : index;
}

function load(): number {
	try {
		return indexOf(localStorage.getItem(CHAT_TEXT_SCALE_KEY));
	} catch {
		return DEFAULT_INDEX;
	}
}

let index = load();
const listeners = new Set<() => void>();
const notify = () => {
	for (const listener of listeners) listener();
};

export function getChatTextScale(): number {
	return CHAT_TEXT_SCALE_STEPS[index];
}

function setIndex(next: number): void {
	if (next === index || CHAT_TEXT_SCALE_STEPS[next] === undefined) return;
	index = next;
	try {
		// The default is stored as no value at all, so a reset leaves nothing behind.
		if (next === DEFAULT_INDEX) localStorage.removeItem(CHAT_TEXT_SCALE_KEY);
		else localStorage.setItem(CHAT_TEXT_SCALE_KEY, String(CHAT_TEXT_SCALE_STEPS[next]));
	} catch { /* private mode: the size still applies until reload */ }
	notify();
}

/** One step smaller (-1) or larger (+1); a step past either end does nothing. */
export function stepChatTextScale(step: -1 | 1): void {
	setIndex(index + step);
}

export function resetChatTextScale(): void {
	setIndex(DEFAULT_INDEX);
}

export const canStepChatTextScale = (step: -1 | 1, scale = getChatTextScale()) =>
	CHAT_TEXT_SCALE_STEPS[(CHAT_TEXT_SCALE_STEPS as readonly number[]).indexOf(scale) + step] !== undefined;

/** The readout the control shows and announces: "120%". */
export const chatTextScalePercent = (scale: number) => `${Math.round(scale * 100)}%`;

// Another window of the app (or a remote tab on the same origin) changed it.
if (typeof window !== "undefined") {
	window.addEventListener("storage", (event) => {
		if (event.key !== CHAT_TEXT_SCALE_KEY && event.key !== null) return;
		const next = load();
		if (next === index) return;
		index = next;
		notify();
	});
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useChatTextScale(): number {
	return useSyncExternalStore(subscribe, getChatTextScale, getChatTextScale);
}

/** The style that scales one subtree's text; at the default it sets nothing, so the chat renders as before. */
export function chatTextScaleStyle(scale: number): Record<string, string> | undefined {
	return scale === DEFAULT_CHAT_TEXT_SCALE ? undefined : { [TEXT_SCALE_PROPERTY]: String(scale) };
}

/** Test-only: re-read storage and drop listeners. */
export function _resetChatTextScale(): void {
	index = load();
	listeners.clear();
}
