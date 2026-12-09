import { useRef, useCallback, useEffect, useMemo } from "react";

/**
 * Returns a debounced version of the callback, plus `flush()` to run a pending
 * invocation now. Pending invocations are also flushed on unmount so no edits are lost.
 */
export function useDebouncedCallback<T extends (...args: any[]) => any>(
	callback: T,
	delayMs: number,
): T & { flush: () => void } {
	const callbackRef = useRef(callback);
	callbackRef.current = callback;

	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const argsRef = useRef<Parameters<T> | null>(null);

	const flush = useCallback(() => {
		if (timerRef.current === null) return;
		clearTimeout(timerRef.current);
		timerRef.current = null;
		const args = argsRef.current;
		argsRef.current = null;
		if (args !== null) callbackRef.current(...args);
	}, []);

	useEffect(() => flush, [flush]);

	const debounced = useCallback((...args: Parameters<T>) => {
		argsRef.current = args;
		if (timerRef.current !== null) clearTimeout(timerRef.current);
		timerRef.current = setTimeout(() => {
			timerRef.current = null;
			argsRef.current = null;
			callbackRef.current(...args);
		}, delayMs);
	}, [delayMs]);

	return useMemo(() => Object.assign(debounced, { flush }) as T & { flush: () => void }, [debounced, flush]);
}
