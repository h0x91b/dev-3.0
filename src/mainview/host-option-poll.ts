import { isMac, isRemote } from "./utils/platform";
import { dropHostOptionHold, logHostOptionProbeFailure, noteHostOptionDown } from "./user-input-activity";

// Polls the host for the physical Option key while an agent dialog waits (desktop macOS only).
// The page can miss a dictation hold. See `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`.

export const HOST_OPTION_POLL_MS = 500;
/** A probe that never answers must not keep a dialog off the screen, nor stall the polling. */
const PROBE_TIMEOUT_MS = 1_000;

let probe: (() => Promise<boolean>) | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let awaitingFirstAnswer = false;
let firstAnswerTimer: ReturnType<typeof setTimeout> | null = null;
let abandonTimer: ReturnType<typeof setTimeout> | null = null;
/** Bumped on every call, abandonment and stop: a reply that is not the latest call's must not touch anything. */
let callId = 0;

/** The host's answer; wired to the RPC in `main.tsx`, a test seam otherwise. */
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

function clearAbandonTimer(): void {
	if (abandonTimer !== null) clearTimeout(abandonTimer);
	abandonTimer = null;
}

function poll(): void {
	if (!probe || inFlight) return;
	inFlight = true;
	callId += 1;
	const asked = callId;
	// A call that hangs is given up on, so the next tick asks again; the hold stays as it was.
	abandonTimer = setTimeout(() => {
		if (asked !== callId) return;
		callId += 1;
		inFlight = false;
	}, PROBE_TIMEOUT_MS);
	const settle = (down: boolean | null, error?: unknown) => {
		if (asked !== callId) return;
		clearAbandonTimer();
		inFlight = false;
		settleFirstAnswer();
		// A failed probe says nothing about the key: the hold stays as it was.
		if (down === null) logHostOptionProbeFailure(error);
		else noteHostOptionDown(down);
	};
	try {
		probe().then((down) => settle(down === true), (error) => settle(null, error));
	} catch (error) {
		settle(null, error);
	}
}

/** Poll while `active`; stopping lets go of the hold the host put on, without counting it as a release. */
export function setHostOptionPolling(active: boolean): void {
	const shouldPoll = active && probe !== null && !isRemote() && isMac();
	if (shouldPoll) {
		if (timer !== null) return;
		timer = setInterval(poll, HOST_OPTION_POLL_MS);
		awaitingFirstAnswer = true;
		firstAnswerTimer = setTimeout(settleFirstAnswer, PROBE_TIMEOUT_MS);
		poll();
		return;
	}
	if (timer === null) return;
	callId += 1;
	clearAbandonTimer();
	clearInterval(timer);
	timer = null;
	inFlight = false;
	settleFirstAnswer();
	dropHostOptionHold();
}

/** Test seam: no poll, no probe. */
export function resetHostOptionPoll(): void {
	setHostOptionPolling(false);
	probe = null;
}
