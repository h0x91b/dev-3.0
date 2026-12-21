import { artifactActivity } from "./artifact-activity";

/**
 * The page's one record of when the user last touched it. The heartbeat reports it
 * to the host (`renderer-heartbeat.ts`), and dialogs nobody asked for wait on it
 * (`unsolicited-dialog-turn.ts`). Capture listeners on `window`, so keys typed into a
 * terminal count exactly like keys typed into a form, in a desktop window and in a
 * remote browser tab alike.
 *
 * A key held down counts as work until it is released (dictation by holding Option
 * sends one `keydown` and no repeat), and release restarts the quiet window. Holds
 * are dropped when the page loses focus, a modifier flag says the key is up, or after
 * {@link HELD_KEY_MAX_MS}, so a lost `keyup` cannot hold dialogs back for good.
 * See `decisions/2026/12/18/held-key-counts-as-activity.md`.
 *
 * Installed when this module is imported. `dialog-keyboard-guard.ts` imports it first
 * so these listeners run before the guard can swallow a key.
 */

/** User input only: `scroll` fires for terminal output too; `input` catches dictation that skips `keydown`. */
const INPUT_EVENTS = ["keydown", "keyup", "input", "pointerdown", "pointermove", "wheel"] as const;
/** Typing and clicking: what a dialog appearing under the user's hands would intercept. */
const DELIBERATE_EVENTS = new Set<string>(["keydown", "input", "pointerdown"]);

/**
 * Marks a dialog an agent raised (launch, secret, completion ask…). Answering one is
 * not work elsewhere, so it never makes the next queued request wait. Wrap the dialog
 * in `AgentRequestDialogScope`, which also covers its portalled popovers.
 * See `decisions/2026/12/16/answering-agent-requests-is-not-activity.md`.
 */
export const AGENT_REQUEST_DIALOG_ATTR = "data-agent-request-dialog";

/** A hold older than this no longer counts: its `keyup` was lost. */
export const HELD_KEY_MAX_MS = 3 * 60_000;
/** WebKit reports a lock key's keydown/keyup as the toggle turning on/off, not as held. */
const LOCK_KEY_CODES = new Set(["CapsLock", "NumLock", "ScrollLock"]);
const MODIFIER_FLAG_OF_CODE: Record<string, "shiftKey" | "ctrlKey" | "altKey" | "metaKey"> = {
	ShiftLeft: "shiftKey", ShiftRight: "shiftKey",
	ControlLeft: "ctrlKey", ControlRight: "ctrlKey",
	AltLeft: "altKey", AltRight: "altKey",
	MetaLeft: "metaKey", MetaRight: "metaKey",
};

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
/** `KeyboardEvent.code` of each key pressed as work and not yet released, with its press time. */
const heldKeys = new Map<string, number>();
/** The code `lastWorkEvent` added or refreshed in {@link heldKeys}, if any. */
let heldByLastWorkEvent: string | null = null;

function insideAgentRequestDialog(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest(`[${AGENT_REQUEST_DIALOG_ATTR}]`) !== null;
}

/** A release restarts the quiet window, so dictation that ends here does not open a dialog at once. */
function stampRelease(now: number): void {
	userInput.lastInputAt = now;
	userInput.lastDeliberateInputAt = now;
	userInput.lastWorkInputAt = now;
}

function releaseKey(e: KeyboardEvent): void {
	const now = Date.now();
	// An expired hold was already given up on: its late release is not activity.
	if (e.code === "MetaLeft" || e.code === "MetaRight") {
		// macOS delivers no keyup for other keys while Cmd is down.
		const live = isWorkKeyHeld(now);
		heldKeys.clear();
		if (live) stampRelease(now);
		return;
	}
	const since = heldKeys.get(e.code);
	if (since === undefined) return;
	heldKeys.delete(e.code);
	if (now - since < HELD_KEY_MAX_MS) stampRelease(now);
}

/** An event whose modifier flag is off proves that modifier is up, whatever happened to its `keyup`: that is a release too. */
function dropReleasedModifiers(e: Event): void {
	const flags = e as Partial<KeyboardEvent>;
	// Only the browser's own events prove a key state: the terminal re-dispatches touch scrolls as wheels with every flag off.
	if (!e.isTrusted || typeof flags.altKey !== "boolean") return;
	const now = Date.now();
	let droppedLive = false;
	for (const [code, since] of heldKeys) {
		const flag = MODIFIER_FLAG_OF_CODE[code];
		if (flag && flags[flag] === false) {
			heldKeys.delete(code);
			if (now - since < HELD_KEY_MAX_MS) droppedLive = true;
		}
	}
	if (droppedLive) stampRelease(now);
}

function onInput(e: Event): void {
	if (e.type === "keyup") {
		releaseKey(e as KeyboardEvent);
		dropReleasedModifiers(e);
		return;
	}
	if (e.type === "pointermove") {
		// Browsers also fire it when content scrolls under a still cursor — terminal output does that all day.
		const { screenX, screenY } = e as PointerEvent;
		if (screenX === pointerX && screenY === pointerY) return;
		pointerX = screenX;
		pointerY = screenY;
	}
	dropReleasedModifiers(e);
	const now = Date.now();
	userInput.lastInputAt = now;
	if (!DELIBERATE_EVENTS.has(e.type)) return;
	userInput.lastDeliberateInputAt = now;
	if (insideAgentRequestDialog(e.target)) return;
	lastWorkEvent = e;
	workInputBefore = userInput.lastWorkInputAt;
	userInput.lastWorkInputAt = now;
	heldByLastWorkEvent = null;
	if (e.type === "keydown") holdKey(e as KeyboardEvent, now);
}

function holdKey(e: KeyboardEvent, now: number): void {
	if (e.repeat || !e.code || LOCK_KEY_CODES.has(e.code)) return;
	// A Cmd chord is a shortcut, and macOS sends no keyup for it.
	if (e.metaKey && !(e.code in MODIFIER_FLAG_OF_CODE)) return;
	// A fresh press restarts the age: an entry left by a lost keyup must not make it start old.
	heldKeys.set(e.code, now);
	heldByLastWorkEvent = e.code;
}

/** Whether a key pressed as work is still down, so the user is typing, dictating or shortcutting right now. */
export function isWorkKeyHeld(now: number): boolean {
	for (const since of heldKeys.values()) if (now - since < HELD_KEY_MAX_MS) return true;
	return false;
}

/**
 * Milliseconds until the user has been quiet for `windowMs`; 0 = now. A held key is the user
 * at work: the full window. Input inside an artifact frame counts too; with `includeAnswers`,
 * so do keys and clicks answering an agent's dialog.
 */
export function msUntilQuiet(windowMs: number, now: number, { includeAnswers }: { includeAnswers: boolean }): number {
	if (isWorkKeyHeld(now)) return windowMs;
	const own = includeAnswers ? userInput.lastDeliberateInputAt : userInput.lastWorkInputAt;
	const last = Math.max(own, artifactActivity.lastInputAt);
	return last === 0 ? 0 : Math.max(0, last + windowMs - now);
}

/** Since the last key or click, artifact included, as {@link msUntilQuiet} with answers counts it; 0 while a key is held, null when untouched. */
export function msSinceTyping(now: number): number | null {
	if (isWorkKeyHeld(now)) return 0;
	const last = Math.max(userInput.lastDeliberateInputAt, artifactActivity.lastInputAt);
	return last === 0 ? null : Math.max(0, now - last);
}

/**
 * `e` answered an agent-request dialog from outside its DOM (a portalled picker): take it
 * back off the work clock. Runs from React's capture phase, after the window listener above.
 */
export function noteAgentRequestInput(e: Event): void {
	if (e !== lastWorkEvent) return;
	userInput.lastWorkInputAt = workInputBefore;
	if (heldByLastWorkEvent !== null) heldKeys.delete(heldByLastWorkEvent);
	lastWorkEvent = null;
	heldByLastWorkEvent = null;
}

/**
 * Input that came through an agent-request dialog but is work all the same: a key typed
 * blind at it (the guard swallowed it), or opening a task from it.
 */
/** Unsent chat input changed without a key or click here (a file dropped in, a stash restored): it counts like one. */
export function noteDraftInput(): void {
	stampRelease(Date.now());
}

export function noteWorkInput(): void {
	userInput.lastWorkInputAt = Date.now();
}

if (typeof window !== "undefined") {
	for (const type of INPUT_EVENTS) window.addEventListener(type, onInput, { capture: true, passive: true });
	// Leaving the window clears holds without a release stamp on purpose: whoever walked away may get the dialog at once.
	window.addEventListener("blur", () => heldKeys.clear());
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") heldKeys.clear();
	});
}

/** Test seam: each suite starts from a page nobody has touched. */
export function resetUserInputActivity(): void {
	userInput.lastInputAt = 0;
	userInput.lastDeliberateInputAt = 0;
	userInput.lastWorkInputAt = 0;
	lastWorkEvent = null;
	workInputBefore = 0;
	heldKeys.clear();
	heldByLastWorkEvent = null;
	pointerX = Number.NaN;
	pointerY = Number.NaN;
}
