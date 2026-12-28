import { useEffect, useRef } from "react";

const PAUSE_MS = 1_000;

/** Saves a text field that has no Save button: once the user pauses, at once on blur, and when the field goes away. */
export function useSaveOnPause(save: (value: string) => void): { later: (value: string) => void; now: (value: string) => void } {
	const latest = useRef(save);
	latest.current = save;
	const waiting = useRef<{ value: string; timer: ReturnType<typeof setTimeout> } | null>(null);
	const now = (value: string) => {
		if (waiting.current) clearTimeout(waiting.current.timer);
		waiting.current = null;
		latest.current(value);
	};
	const later = (value: string) => {
		if (waiting.current) clearTimeout(waiting.current.timer);
		waiting.current = { value, timer: setTimeout(() => now(value), PAUSE_MS) };
	};
	useEffect(() => () => {
		if (waiting.current) now(waiting.current.value);
	}, []); // eslint-disable-line react-hooks/exhaustive-deps
	return { later, now };
}
