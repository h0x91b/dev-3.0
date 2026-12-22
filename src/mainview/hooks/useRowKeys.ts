import { useRef } from "react";

/**
 * Stable React keys for a list whose rows carry no id. With `key={index}` a removed row's component is reused by the
 * row that moves up, together with whatever it was still waiting for. Call `dropKey` in the handler that removes a row.
 */
export function useRowKeys(count: number): { keys: readonly number[]; dropKey: (index: number) => void } {
	const keys = useRef<number[]>([]);
	const next = useRef(0);
	while (keys.current.length < count) keys.current.push(next.current++);
	keys.current.length = count;
	return { keys: keys.current, dropKey: (index) => void keys.current.splice(index, 1) };
}

/**
 * Moves focus off a Remove button about to unmount: left on <body>, the next Enter would launch the dialog.
 * It goes to a neighbour's Remove button, or to Add variant when only one row, which has no Remove, will be left.
 */
export function moveFocusOffRemoved(button: HTMLElement): void {
	if (document.activeElement !== button) return;
	const removes = [...(button.closest('[role="dialog"]')?.querySelectorAll<HTMLElement>("[data-row-remove]") ?? [])];
	const at = removes.indexOf(button);
	const next = removes.length > 2
		? (removes[at + 1] ?? removes[at - 1])
		: button.closest('[role="dialog"]')?.querySelector<HTMLElement>("[data-row-add]");
	next?.focus();
}
