import { useEffect, useRef } from "react";

const OPEN_CONTEXT_LIMITS_EVENT = "dev3:openContextLimits";

/** Opens the token limits of this task's chat in its model menu, the one place that edits them. */
export function openContextLimits(taskId: string): void {
	// After the click that asked: the menu closes on an outside click, and this one is still on its way.
	setTimeout(() => window.dispatchEvent(new CustomEvent<string>(OPEN_CONTEXT_LIMITS_EVENT, { detail: taskId })));
}

export function useContextLimitsRequest(taskId: string, open: () => void): void {
	const latest = useRef(open);
	latest.current = open;
	useEffect(() => {
		const onOpen = (e: Event) => (e as CustomEvent<string>).detail === taskId && latest.current();
		window.addEventListener(OPEN_CONTEXT_LIMITS_EVENT, onOpen);
		return () => window.removeEventListener(OPEN_CONTEXT_LIMITS_EVENT, onOpen);
	}, [taskId]);
}
