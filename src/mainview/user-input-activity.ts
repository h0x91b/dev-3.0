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

/**
 * Marks a dialog an agent raised (launch, secret, completion ask…). Answering one is
 * not work elsewhere, so it never makes the next queued request wait. Wrap the dialog
 * in `AgentRequestDialogScope`, which also covers its portalled popovers.
 * See `decisions/2026/12/16/answering-agent-requests-is-not-activity.md`.
 */
export const AGENT_REQUEST_DIALOG_ATTR = "data-agent-request-dialog";

export const userInput = {
	/** Any input, pointer movement included, epoch ms. 0 = untouched since load, so a reload is not attention. */
	lastInputAt: 0,
	/** Last key or click anywhere, agent-request dialogs included, epoch ms. 0 = none since load. */
	lastDeliberateInputAt: 0,
	/** Last key or click outside an agent-request dialog: the user working. 0 = none since load. */
	lastWorkInputAt: 0,
};

let pointerX = Number.NaN;
let pointerY = Number.NaN;
/** The last event that moved the work clock, and where it stood before: a dialog's portal can still claim it. */
let lastWorkEvent: Event | null = null;
let workInputBefore = 0;

function insideAgentRequestDialog(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest(`[${AGENT_REQUEST_DIALOG_ATTR}]`) !== null;
}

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
	if (!DELIBERATE_EVENTS.has(e.type)) return;
	userInput.lastDeliberateInputAt = now;
	if (insideAgentRequestDialog(e.target)) return;
	lastWorkEvent = e;
	workInputBefore = userInput.lastWorkInputAt;
	userInput.lastWorkInputAt = now;
}

/**
 * `e` answered an agent-request dialog from outside its DOM (a portalled picker): take it
 * back off the work clock. Runs from React's capture phase, after the window listener above.
 */
export function noteAgentRequestInput(e: Event): void {
	if (e !== lastWorkEvent) return;
	userInput.lastWorkInputAt = workInputBefore;
	lastWorkEvent = null;
}

/**
 * Input that came through an agent-request dialog but is work all the same: a key typed
 * blind at it (the guard swallowed it), or opening a task from it.
 */
export function noteWorkInput(): void {
	userInput.lastWorkInputAt = Date.now();
}

if (typeof window !== "undefined") {
	for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
}

/** Test seam: each suite starts from a page nobody has touched. */
export function resetUserInputActivity(): void {
	userInput.lastInputAt = 0;
	userInput.lastDeliberateInputAt = 0;
	userInput.lastWorkInputAt = 0;
	lastWorkEvent = null;
	workInputBefore = 0;
	pointerX = Number.NaN;
	pointerY = Number.NaN;
}
