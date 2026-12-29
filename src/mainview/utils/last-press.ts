import { isTouchPrimary } from "./platform";

let touched = isTouchPrimary();

// From the start of the app: the press that opens a panel comes before the panel does.
if (typeof document !== "undefined") {
	document.addEventListener("pointerdown", (event) => void (touched = event.pointerType === "touch" || event.pointerType === "pen"), true);
	document.addEventListener("keydown", () => void (touched = false), true);
}

/** Whether the user last pressed with a finger or a pen: a field dev3 focuses then would open the on-screen keyboard. */
export const pressedByTouch = (): boolean => touched;
