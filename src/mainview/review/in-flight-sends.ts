import { useSyncExternalStore } from "react";

/**
 * Comments on their way to an agent, by id. Page-wide, not component state: a surface reopened
 * during a send, and every other surface that lists the same comment, must not send it again.
 */
let inFlight: Readonly<Record<string, boolean>> = {};
const listeners = new Set<() => void>();

function publish(next: Record<string, boolean>): void {
	inFlight = next;
	for (const listener of listeners) listener();
}

/** Takes the items for sending: those another send already has are left out. End with {@link releaseSends}. */
export function claimSends<T extends { id: string }>(items: readonly T[]): T[] {
	const claimed = items.filter((item) => !inFlight[item.id]);
	if (claimed.length > 0) publish({ ...inFlight, ...Object.fromEntries(claimed.map((item) => [item.id, true])) });
	return claimed;
}

export function releaseSends(items: readonly { id: string }[]): void {
	const next = { ...inFlight };
	for (const item of items) delete next[item.id];
	publish(next);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useInFlightSends(): Readonly<Record<string, boolean>> {
	return useSyncExternalStore(subscribe, () => inFlight);
}
