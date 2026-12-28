import { useSyncExternalStore } from "react";

let open = false;
const listeners = new Set<() => void>();

/** The header asks this: its help callout must not lie over the first screen. */
export function setFirstStartOpen(next: boolean): void {
	if (open === next) return;
	open = next;
	for (const listener of listeners) listener();
}

export function useFirstStartOpen(): boolean {
	return useSyncExternalStore((listener) => {
		listeners.add(listener);
		return () => listeners.delete(listener);
	}, () => open);
}
