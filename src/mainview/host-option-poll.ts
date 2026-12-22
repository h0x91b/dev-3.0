import { isMac, isRemote } from "./utils/platform";
import { noteHostOptionDown } from "./user-input-activity";

/**
 * While an agent dialog waits for the user to be quiet, ask the host whether Option is
 * physically down: dictation by holding Option can leave the page without a live hold.
 * Desktop macOS only; a remote tab's host is not the user's keyboard.
 * See `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`.
 */

export const HOST_OPTION_POLL_MS = 500;
/** A probe that never answers must not keep a dialog off the screen. */
const FIRST_ANSWER_TIMEOUT_MS = 1_000;

let probe: (() => Promise<boolean>) | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let awaitingFirstAnswer = false;
let firstAnswerTimer: ReturnType<typeof setTimeout> | null = null;

/** The host's answer; wired to the RPC in `host-modifier-bridge.ts`, a test seam otherwise. */
export function setHostOptionProbe(next: (() => Promise<boolean>) | null): void {
	probe = next;
}

/** Between the first probe being asked and answered: a dialog should not open on a blind page meanwhile. */
export function hostOptionAnswerPending(): boolean {
	return awaitingFirstAnswer;
}

function settleFirstAnswer(): void {
	awaitingFirstAnswer = false;
	if (firstAnswerTimer !== null) clearTimeout(firstAnswerTimer);
	firstAnswerTimer = null;
}

function poll(): void {
	if (!probe || inFlight) return;
	inFlight = true;
	const settle = (down: boolean) => {
		inFlight = false;
		if (timer === null) return;
		settleFirstAnswer();
		noteHostOptionDown(down);
	};
	try {
		probe().then((down) => settle(down === true), () => settle(false));
	} catch {
		settle(false);
	}
}

/** Poll while `active`; stopping lets go of the hold the host put on, as a release. */
export function setHostOptionPolling(active: boolean): void {
	const should = active && probe !== null && !isRemote() && isMac();
	if (should) {
		if (timer !== null) return;
		timer = setInterval(poll, HOST_OPTION_POLL_MS);
		awaitingFirstAnswer = true;
		firstAnswerTimer = setTimeout(settleFirstAnswer, FIRST_ANSWER_TIMEOUT_MS);
		poll();
		return;
	}
	if (timer === null) return;
	clearInterval(timer);
	timer = null;
	inFlight = false;
	settleFirstAnswer();
	noteHostOptionDown(false);
}

/** Test seam: no poll, no probe. */
export function resetHostOptionPoll(): void {
	if (timer !== null) clearInterval(timer);
	timer = null;
	inFlight = false;
	probe = null;
	settleFirstAnswer();
}
