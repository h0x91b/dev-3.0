import { useMemo, useRef, useState } from "react";

/**
 * `items` in the order given, except that nothing moves under the pointer: while it rests on the list, what arrives is
 * added at the end. The order given is back once the pointer leaves, or as soon as an item goes.
 */
export function useSteadyOrder<T>(items: readonly T[], keyOf: (item: T) => string): { shown: readonly T[]; hold: { onPointerEnter: () => void; onPointerLeave: () => void } } {
	const [held, setHeld] = useState(false);
	const last = useRef<string[]>([]);
	const byKey = new Map(items.map((item) => [keyOf(item), item]));
	const same = last.current.every((key) => byKey.has(key));
	const known = new Set(last.current);
	const shown = held && same ? [...last.current.map((key) => byKey.get(key)!), ...items.filter((item) => !known.has(keyOf(item)))] : items;
	last.current = shown.map(keyOf);
	const hold = useMemo(() => ({ onPointerEnter: () => setHeld(true), onPointerLeave: () => setHeld(false) }), []);
	return { shown, hold };
}
