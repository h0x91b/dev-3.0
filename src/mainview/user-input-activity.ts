/**
 * The page's one record of when the user last touched it. The heartbeat reports it
 * to the host (`renderer-heartbeat.ts`), and dialogs nobody asked for wait on it
 * (`unsolicited-dialog-turn.ts`). Capture listeners on `window`, so keys typed into a
 * terminal count exactly like keys typed into a form, in a desktop window and in a
 * remote browser tab alike.
 *
 * Installed when this module is imported. `dialog-keyboard-guard.ts` imports it first
 * so these listeners run before the guard can swallow a key.
 */

/** User input only: `scroll` fires for terminal output too; `input` catches dictation that skips `keydown`. */
const INPUT_EVENTS = ["keydown", "input", "pointerdown", "pointermove", "wheel"] as const;
/** Typing and clicking: what a dialog appearing under the user's hands would intercept. */
const DELIBERATE_EVENTS = new Set<string>(["keydown", "input", "pointerdown"]);

export const userInput = {
	/** Any input, pointer movement included, epoch ms. 0 = untouched since load, so a reload is not attention. */
	lastInputAt: 0,
	/** Last key or click, epoch ms. 0 = none since load. */
	lastDeliberateInputAt: 0,
};

let pointerX = Number.NaN;
let pointerY = Number.NaN;

function onInput(e: Event): void {
	if (e.type === "pointermove") {
		// Browsers also fire it when content scrolls under a still cursor — terminal output does that all day.
		const { screenX, screenY } = e as PointerEvent;
		if (screenX === pointerX && screenY === pointerY) return;
		pointerX = screenX;
		pointerY = screenY;
	}
	const now = Date.now();
	userInput.lastInputAt = now;
	if (DELIBERATE_EVENTS.has(e.type)) userInput.lastDeliberateInputAt = now;
}

if (typeof window !== "undefined") {
	for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
}

/** Test seam: each suite starts from a page nobody has touched. */
export function resetUserInputActivity(): void {
	userInput.lastInputAt = 0;
	userInput.lastDeliberateInputAt = 0;
	pointerX = Number.NaN;
	pointerY = Number.NaN;
}
