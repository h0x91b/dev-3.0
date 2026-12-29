/** Whether somebody is at this window now: a desktop left open while its user is on the phone shows nothing to anyone. */
const IDLE_MS = 2 * 60_000;

let lastAct = Date.now();

if (typeof document !== "undefined") {
	const act = () => void (lastAct = Date.now());
	for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchmove"]) document.addEventListener(type, act, { capture: true, passive: true });
}

export const userPresent = (): boolean => document.visibilityState === "visible" && document.hasFocus() && Date.now() - lastAct < IDLE_MS;
