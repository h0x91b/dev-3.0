import { artifactActivity } from "./artifact-activity";
import { DICTATION_HOLD_MIN_MS } from "../shared/agent-approval";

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
 * their cap ({@link holdCapMs}), so a lost `keyup` cannot hold dialogs back for good.
 * The host's own view of Option ({@link noteHostOptionDown}) joins the same holds, for when
 * the page misses the key. See `decisions/2026/12/18/held-key-counts-as-activity.md` and
 * `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`.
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
/** Option's own cap: a dictation of several minutes must not be cut. */
export const OPTION_HOLD_MAX_MS = 10 * 60_000;
/** WebKit reports a lock key's keydown/keyup as the toggle turning on/off, not as held. */
const LOCK_KEY_CODES = new Set(["CapsLock", "NumLock", "ScrollLock"]);
const MODIFIER_FLAG_OF_CODE: Record<string, "shiftKey" | "ctrlKey" | "altKey" | "metaKey"> = {
	ShiftLeft: "shiftKey", ShiftRight: "shiftKey",
	ControlLeft: "ctrlKey", ControlRight: "ctrlKey",
	AltLeft: "altKey", AltRight: "altKey",
	MetaLeft: "metaKey", MetaRight: "metaKey",
};

/** The OS's word that Option is down, kept among the holds under a name no `KeyboardEvent.code` has. */
const HOST_OPTION = "HostOption";

type HoldEndReason = "keyup" | "cmd-up" | "flag-off" | "blur" | "hidden" | "cap" | "host-release" | "host-up" | "poll-stop" | "agent-dialog-reclaim";
type HeldKeyLog = (message: string, extra: Record<string, string | number>) => void;
let heldKeyLog: HeldKeyLog | null = null;

/** Where the Option hold lines go (the app log). No other key is reported. */
export function setHeldKeyLog(sink: HeldKeyLog | null): void {
	heldKeyLog = sink;
}

/** The page's Option keys and the host's word: what dictation holds, and the only holds that are logged. */
function isOptionHold(code: string): boolean {
	return code === HOST_OPTION || code === "AltLeft" || code === "AltRight";
}

/** How long a hold of `code` counts before it is taken for a lost release. */
function holdCapMs(code: string): number {
	return isOptionHold(code) ? OPTION_HOLD_MAX_MS : HELD_KEY_MAX_MS;
}

let probeFailureLogged = false;

/** The host probe failed: said once, in the same log, so a dead probe is not mistaken for "Option is up". */
export function logHostOptionProbeFailure(error: unknown): void {
	if (probeFailureLogged) return;
	probeFailureLogged = true;
	heldKeyLog?.("host probe failed", { error: String(error) });
}

function logHoldStart(code: string): void {
	if (isOptionHold(code)) heldKeyLog?.("hold started", { code });
}

/** Past the cap the hold was already given up on, whatever ends it now. */
function logHoldEnd(code: string, since: number, now: number, reason: HoldEndReason): void {
	if (!isOptionHold(code)) return;
	heldKeyLog?.("hold ended", { code, reason: now - since >= holdCapMs(code) ? "cap" : reason, heldMs: now - since });
}

/** The OS's word on Option outlives the page losing focus; only the host's release ends it. */
function clearHolds(reason: HoldEndReason): void {
	const now = Date.now();
	for (const [code, since] of heldKeys) {
		if (code === HOST_OPTION) continue;
		logHoldEnd(code, since, now, reason);
		heldKeys.delete(code);
	}
}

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

/** When an Option hold of {@link DICTATION_HOLD_MIN_MS} or more (page or host) was last let go. 0 = none since load. */
let lastHoldReleaseAt = 0;

/** A release; only an Option hold of `dictationMs` >= the minimum opens the window, so taps and other keys never keep a launch dialog off. */
function stampHoldRelease(now: number, dictationMs: number): void {
	if (dictationMs >= DICTATION_HOLD_MIN_MS) lastHoldReleaseAt = now;
	stampRelease(now);
}

/** Drops the holds `shouldDrop` picks and stamps one release if any was live; the longest Option hold decides the window. */
function dropHolds(shouldDrop: (code: string, since: number) => boolean, reason: HoldEndReason, now: number): void {
	let anyLive = false;
	let oldestOption: number | null = null;
	for (const [code, since] of heldKeys) {
		if (!shouldDrop(code, since)) continue;
		heldKeys.delete(code);
		logHoldEnd(code, since, now, reason);
		if (now - since >= holdCapMs(code)) continue;
		anyLive = true;
		if (isOptionHold(code)) oldestOption = Math.min(oldestOption ?? since, since);
	}
	if (anyLive) stampHoldRelease(now, oldestOption === null ? 0 : now - oldestOption);
}

/** Milliseconds until `windowMs` has passed since a held key was last released; 0 = no such release within it. */
export function msUntilReleaseQuiet(windowMs: number, now: number): number {
	return lastHoldReleaseAt === 0 ? 0 : Math.max(0, lastHoldReleaseAt + windowMs - now);
}

function releaseKey(e: KeyboardEvent): void {
	const now = Date.now();
	if (e.code === "MetaLeft" || e.code === "MetaRight") {
		// macOS delivers no keyup for other keys while Cmd is down; a modifier the event still shows down stays held.
		dropHolds((code) => {
			const flag = MODIFIER_FLAG_OF_CODE[code];
			return code !== HOST_OPTION && !(flag && flag !== "metaKey" && e.isTrusted && e[flag] === true);
		}, "cmd-up", now);
		return;
	}
	// An expired hold was already given up on: its late release is not activity.
	dropHolds((code) => code === e.code, "keyup", now);
}

/** An event whose modifier flag is off proves that modifier is up, whatever happened to its `keyup`: that is a release too. */
function dropReleasedModifiers(e: Event): void {
	const flags = e as Partial<KeyboardEvent>;
	// Only the browser's own events prove a key state: the terminal re-dispatches touch scrolls as wheels with every flag off.
	if (!e.isTrusted || typeof flags.altKey !== "boolean") return;
	dropHolds((code) => {
		const flag = MODIFIER_FLAG_OF_CODE[code];
		return flag !== undefined && flags[flag] === false;
	}, "flag-off", Date.now());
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
	logHoldStart(e.code);
}

/**
 * The OS says whether Option was down when the probe was asked (`askedAt`). Down adds a hold that starts
 * then. Up drops it and page Option holds pressed before the ask; a hold of 3 s or more between the two
 * samples opens the 15 s window, like a page Option key.
 */
export function noteHostOptionDown(down: boolean, askedAt: number): void {
	const now = Date.now();
	const since = heldKeys.get(HOST_OPTION);
	if (down) {
		if (since !== undefined) return;
		heldKeys.set(HOST_OPTION, askedAt);
		logHoldStart(HOST_OPTION);
		return;
	}
	dropHolds((code, pressedAt) => code !== HOST_OPTION && isOptionHold(code) && pressedAt < askedAt, "host-up", now);
	if (since === undefined) return;
	heldKeys.delete(HOST_OPTION);
	logHoldEnd(HOST_OPTION, since, now, "host-release");
	stampHoldRelease(now, askedAt - since);
}

/** Nobody is asking the host any more, so its hold means nothing: not a release, the quiet window is not restarted. */
export function dropHostOptionHold(): void {
	const since = heldKeys.get(HOST_OPTION);
	if (since === undefined) return;
	heldKeys.delete(HOST_OPTION);
	logHoldEnd(HOST_OPTION, since, Date.now(), "poll-stop");
}

/** Whether Option is down now, by the page's word or the host's; a stuck one stops counting at {@link OPTION_HOLD_MAX_MS}. */
export function isOptionHeld(now: number): boolean {
	for (const [code, since] of heldKeys) if (isOptionHold(code) && now - since < holdCapMs(code)) return true;
	return false;
}

/** Whether a key pressed as work is still down, so the user is typing, dictating or shortcutting right now. */
export function isWorkKeyHeld(now: number): boolean {
	for (const [code, since] of heldKeys) if (now - since < holdCapMs(code)) return true;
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
	if (heldByLastWorkEvent !== null) {
		const since = heldKeys.get(heldByLastWorkEvent);
		if (since !== undefined) logHoldEnd(heldByLastWorkEvent, since, Date.now(), "agent-dialog-reclaim");
		heldKeys.delete(heldByLastWorkEvent);
	}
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
	window.addEventListener("blur", () => clearHolds("blur"));
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") clearHolds("hidden");
	});
}

/** Test seam: each suite starts from a page nobody has touched. */
export function resetUserInputActivity(): void {
	userInput.lastInputAt = 0;
	userInput.lastDeliberateInputAt = 0;
	userInput.lastWorkInputAt = 0;
	lastWorkEvent = null;
	workInputBefore = 0;
	lastHoldReleaseAt = 0;
	heldKeys.clear();
	heldKeyLog = null;
	probeFailureLogged = false;
	heldByLastWorkEvent = null;
	pointerX = Number.NaN;
	pointerY = Number.NaN;
}
