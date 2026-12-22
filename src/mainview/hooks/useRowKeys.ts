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

/** Hands focus from a row's Remove button to a neighbour's: left on <body>, the next Enter would launch the dialog. */
export function focusNeighbourRemove(button: HTMLElement): void {
	if (document.activeElement !== button) return;
	const row = button.closest('[role="group"]');
	const removeIn = (el: Element | null | undefined) => el?.querySelector<HTMLElement>("[data-row-remove]");
	(removeIn(row?.nextElementSibling) ?? removeIn(row?.previousElementSibling))?.focus();
}
