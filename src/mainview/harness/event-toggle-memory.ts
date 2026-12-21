import { useLayoutEffect, useRef, useState } from "react";

/**
 * Open toggles of dev3 event rows, remembered by task and by the block's exact text. A live turn's prompt and the
 * stored message that replaces it are different components with no shared id, but the same block text: keyed by it,
 * an opened board stays open, and keeps focus, across that handoff.
 */
const MAX_REMEMBERED = 200;
const FOCUS_HANDOFF_MS = 1_000;
const opened = new Map<string, true>();
let focused: { key: string; at: number } | null = null;

export function eventToggleKey(taskId: string, part: string, raw: string): string {
	return `${taskId}\0${part}\0${raw}`;
}

function remember(key: string, open: boolean): void {
	opened.delete(key);
	if (!open) return;
	opened.set(key, true);
	if (opened.size > MAX_REMEMBERED) opened.delete(opened.keys().next().value as string);
}

export function _resetEventToggleMemory(): void {
	opened.clear();
	focused = null;
}

export function useRememberedToggle<T extends HTMLElement>(key: string) {
	const [open, setOpen] = useState(() => opened.has(key));
	const ref = useRef<T>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		// Only a row that replaced the focused one a moment ago takes focus; coming back to the task later does not.
		if (element && focused?.key === key && Date.now() - focused.at < FOCUS_HANDOFF_MS) element.focus({ preventScroll: true });
		if (focused?.key === key) focused = null;
		return () => {
			if (element && document.activeElement === element) focused = { key, at: Date.now() };
		};
	}, [key]);
	const toggle = () => {
		remember(key, !open);
		setOpen(!open);
	};
	return { open, toggle, ref };
}
