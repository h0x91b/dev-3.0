import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isOptionHeld, msUntilQuiet, msUntilDictationQuiet } from "./user-input-activity";
import { hostOptionAnswerPending, setHostOptionPolling } from "./host-option-poll";
import { LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS, LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS } from "../shared/agent-approval";

export { LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS, LAUNCH_DIALOG_MAX_WAIT_MS, LAUNCH_DIALOG_SHORT_PAUSE_MS, UNSOLICITED_DIALOG_IDLE_MS };

/**
 * Dialogs nobody asked for — an agent asking to launch, resume, hibernate, complete
 * or cancel a task, or for a secret — take focus, so one that
 * opens while the user types steals the next keystrokes. They wait here for a turn:
 * at most one is on screen per page, and a new one opens only after the user has
 * neither typed, clicked nor held a key for {@link UNSOLICITED_DIALOG_IDLE_MS}. Answering an
 * agent's dialog is not typing elsewhere, so a run of requests shows back to back. See
 * `decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md` and
 * `decisions/2026/12/16/answering-agent-requests-is-not-activity.md`.
 *
 * A full-screen viewer (the media lightbox, a modal artifact viewer) holds every new
 * turn until it closes: see {@link useHoldUnsolicitedDialogs}.
 *
 * A launch request's wait is bounded (`boundedWait`): a user who keeps clicking and
 * typing never pauses for 15 s, and the requesting agent would block for minutes. See
 * `decisions/2026/12/20/bound-launch-dialog-quiet-wait.md`.
 */
let idleMs = UNSOLICITED_DIALOG_IDLE_MS;
let owner: string | null = null;
/** The owner is a stack the user works through: requests queued behind it stay held while they are active. */
let ownerHoldsQueue = false;
/** Full-screen viewers open on this page; while any is, no unsolicited dialog takes a turn. */
let viewerHolds = 0;
const releaseListeners = new Set<() => void>();
const viewerHoldListeners = new Set<() => void>();
/** Dialogs asking for a turn now, with when they started asking; `bounded` ones need less quiet the longer they wait. */
const waiters = new Map<string, { since: number; boundFrom: number; bounded: boolean; waitsForQuiet: boolean }>();
/** While a dialog waits for quiet, the host is asked whether Option is down: see `host-option-poll.ts`. */
function syncHostOptionPoll(): void {
	setHostOptionPolling([...waiters.values()].some((waiter) => waiter.waitsForQuiet));
}

/** Test seam: no dialog holds the screen, and the quiet window is `ms` (the shared setup uses 0). */
export function resetUnsolicitedDialogTurn(ms: number = UNSOLICITED_DIALOG_IDLE_MS): void {
	owner = null;
	ownerHoldsQueue = false;
	viewerHolds = 0;
	waiters.clear();
	syncHostOptionPoll();
	queuedAgentRequests.requests = [];
	queuedAgentRequests.batchRows = [];
	idleMs = ms;
}

/** Milliseconds until the user has been quiet long enough; 0 = now. See {@link msUntilQuiet}. */
export function msUntilUserIdle(now: number = Date.now(), { includeAnswers = false }: { includeAnswers?: boolean } = {}): number {
	return msUntilQuiet(idleMs, now, { includeAnswers });
}

/**
 * Milliseconds until a dialog that started asking at `since` (its request arrived at `boundFrom`) may take a free turn; 0 = now.
 * Unbounded: the full quiet window. Bounded: the full window first, then a short pause once
 * it has waited that long, then nothing at all past {@link LAUNCH_DIALOG_MAX_WAIT_MS} — except
 * that Option held keeps it off, and after an Option hold of 3 s or more (the host's too) is
 * released the full window applies from it. A bounded dialog takes its turn at once {@link LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS} after `boundFrom`.
 * A non-zero answer is also when to look again: the next step can come before the quiet.
 */
export function msUntilTurn(since: number, bounded: boolean, boundFrom: number, now: number): number {
	if (!bounded) return msUntilUserIdle(now);
	const waited = now - since;
	const untilBound = LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS - (now - boundFrom);
	if (untilBound <= 0) return 0;
	// Dictation pastes its text a few seconds after the key is let go: the full window, short step and cap included.
	const afterRelease = msUntilDictationQuiet(idleMs, now);
	// A dictation of 15-30 s must not be cut by the cap; asking again every 500 ms (the host poll) starts the release window promptly.
	if (waited >= LAUNCH_DIALOG_MAX_WAIT_MS) return Math.min(isOptionHeld(now) ? 500 : afterRelease, untilBound);
	const shortStep = waited >= idleMs;
	const untilQuiet = Math.max(afterRelease, msUntilQuiet(shortStep ? Math.min(idleMs, LAUNCH_DIALOG_SHORT_PAUSE_MS) : idleMs, now, { includeAnswers: false }));
	if (untilQuiet === 0) return 0;
	return Math.min(untilQuiet, Math.max(1, (shortStep ? LAUNCH_DIALOG_MAX_WAIT_MS : idleMs) - waited), untilBound);
}

/**
 * The soonest any dialog waiting now may take a free turn; with none waiting, the plain quiet window.
 * A waiter past its absolute bound is left out: its launch is released by its own bound
 * ({@link queuedIds}), and it must not release the younger requests behind it.
 */
function msUntilAnyTurn(now: number): number {
	let soonest = Number.POSITIVE_INFINITY;
	for (const { since, boundFrom, bounded } of waiters.values()) {
		if (bounded && now - boundFrom >= LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS) continue;
		soonest = Math.min(soonest, msUntilTurn(since, bounded, boundFrom, now));
	}
	return Number.isFinite(soonest) ? soonest : msUntilUserIdle(now);
}

/** A queued request's id; `arrivedAt` is when a launch reached the page, absent for a secret. */
type QueuedRequest = { id: string; arrivedAt?: number };

/**
 * Agent launch/secret requests queued on this page but not drawn; `App.tsx` keeps
 * `requests` current, `AgentBatchRequestModal` `batchRows`, the launch rows of batches not on screen.
 */
export const queuedAgentRequests: { requests: QueuedRequest[]; batchRows: QueuedRequest[] } = { requests: [], batchRows: [] };

/** The queued ids; with `now`, a launch whose bound from arrival has passed is left out: its CLI gives up soon after. */
function queuedIds(now?: number): string[] {
	return [...queuedAgentRequests.requests, ...queuedAgentRequests.batchRows]
		.filter(({ arrivedAt }) => now === undefined || arrivedAt === undefined || now - arrivedAt < LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS)
		.map(({ id }) => id);
}

/**
 * The queued requests this page holds for its user's sake, asked at heartbeat time.
 * Only while the user is active and either nothing is on screen (the input gate keeps
 * them off) or a stack of agent requests is, which the user is answering one by one.
 * Answering that stack counts as being active here, though it opens no turn.
 * A request waiting behind another dialog — one the user may have walked away from —
 * keeps its deadline, so an absent user's launches still approve themselves.
 * A launch is released once {@link LAUNCH_DIALOG_ABSOLUTE_MAX_WAIT_MS} has passed since it
 * arrived, a secret ahead of it or not; only a viewer holds it longer.
 */
export function agentRequestsHeldForInput(now: number = Date.now()): string[] {
	if (owner !== null && !ownerHoldsQueue) return [];
	// A viewer holds them whether or not the user is active: a launch must not approve itself unseen behind it.
	if (owner === null && viewerHolds > 0) return queuedIds();
	const untilTurn = owner !== null ? msUntilUserIdle(now, { includeAnswers: true }) : msUntilAnyTurn(now);
	if (untilTurn === 0) return [];
	return queuedIds(now);
}

function tryTakeTurn(id: string, holdsQueue: boolean, waitForQuiet = true): boolean {
	if (owner === id) return true;
	if (owner !== null || viewerHolds > 0 || (waitForQuiet && (hostOptionAnswerPending() || msUntilTurnFor(id) > 0))) return false;
	owner = id;
	ownerHoldsQueue = holdsQueue;
	waiters.delete(id);
	syncHostOptionPoll();
	return true;
}

function msUntilTurnFor(id: string): number {
	const waiter = waiters.get(id);
	return waiter ? msUntilTurn(waiter.since, waiter.bounded, waiter.boundFrom, Date.now()) : msUntilUserIdle();
}

function notifyTurnFree(): void {
	for (const listener of [...releaseListeners]) listener();
}

function releaseTurn(id: string): void {
	if (owner !== id) return;
	owner = null;
	ownerHoldsQueue = false;
	notifyTurnFree();
}

/** An unsolicited dialog is on screen now: an agent-driven viewer auto-open must not cover it. */
export function unsolicitedDialogOnScreen(): boolean {
	return owner !== null;
}

/**
 * Holds every unsolicited dialog that has no turn yet until the returned release runs
 * and no other viewer holds. A dialog already on screen keeps its turn. Released
 * dialogs go through the ordinary gate, quiet window included.
 */
export function holdUnsolicitedDialogsForViewer(): () => void {
	viewerHolds += 1;
	if (viewerHolds === 1) notifyViewerHold();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		viewerHolds = Math.max(0, viewerHolds - 1);
		if (viewerHolds > 0) return;
		notifyViewerHold();
		if (owner === null) notifyTurnFree();
	};
}

function notifyViewerHold(): void {
	for (const listener of [...viewerHoldListeners]) listener();
}

function subscribeViewerHold(listener: () => void): () => void {
	viewerHoldListeners.add(listener);
	return () => viewerHoldListeners.delete(listener);
}

/**
 * Whether a full-screen viewer holds unsolicited dialogs now. For a dialog that skips the
 * turn but must still wait for the viewer: the lone "Branch merged" offer in `ConfirmHost`.
 */
export function useViewerHoldsUnsolicitedDialogs(): boolean {
	return useSyncExternalStore(subscribeViewerHold, () => viewerHolds > 0);
}

/** A full-screen viewer calls this with `active` while it covers the page. */
export function useHoldUnsolicitedDialogs(active: boolean): void {
	useEffect(() => (active ? holdUnsolicitedDialogsForViewer() : undefined), [active]);
}

/**
 * Whether the unsolicited dialog `id` may be on screen now. Once granted the turn is
 * kept until `id` changes or the caller unmounts, whatever the user does next — a
 * dialog never vanishes from under the person reading it.
 *
 * `enabled: false` (the host is busy with a dialog the user asked for) stops a NEW
 * grant without taking back one already given. `holdsQueue` marks a stack the user
 * answers in place: see {@link agentRequestsHeldForInput}. `waitForQuiet: false` takes a
 * free turn at once, as the single dialog it replaces did (the merged-branch list).
 * `boundedWait` shortens the quiet it waits for the longer it has waited ({@link msUntilTurn}):
 * for launch requests, whose agent blocks on the answer and which nothing destroys. `boundFrom`
 * is when the request arrived, which its absolute bound counts from (default: now).
 */
export function useUnsolicitedDialogTurn(
	id: string | null,
	enabled = true,
	holdsQueue = false,
	{ waitForQuiet = true, boundedWait = false, boundFrom }: { waitForQuiet?: boolean; boundedWait?: boolean; boundFrom?: number } = {},
): boolean {
	const [granted, setGranted] = useState<string | null>(null);
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;
	const holdsQueueRef = useRef(holdsQueue);
	holdsQueueRef.current = holdsQueue;

	useEffect(() => {
		if (id === null) return;
		// The wait belongs to this showing of `id`: kept across re-renders, restarted if `id` comes back later.
		if (owner !== id && !waiters.has(id)) {
			const startedAt = Date.now();
			waiters.set(id, { since: startedAt, boundFrom: boundFrom ?? startedAt, bounded: boundedWait, waitsForQuiet: waitForQuiet });
			syncHostOptionPoll();
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const attempt = () => {
			clearTimeout(timer);
			timer = undefined;
			if (owner === id || (enabledRef.current && tryTakeTurn(id, holdsQueueRef.current, waitForQuiet))) {
				setGranted(id);
				return;
			}
			// Another dialog or a viewer has the screen: its release calls back. Otherwise look again when the quiet is due.
			if (enabledRef.current && owner === null && viewerHolds === 0) timer = setTimeout(attempt, Math.max(50, msUntilTurnFor(id)));
		};
		attempt();
		releaseListeners.add(attempt);
		return () => {
			clearTimeout(timer);
			releaseListeners.delete(attempt);
		};
	}, [id, enabled, waitForQuiet, boundedWait]);

	// Declared after the effect above so its listener is gone before the release
	// notifies: an outgoing id must not grab the turn it is giving back.
	// A grant belongs to one showing of `id`: an id that comes back later asks again.
	useEffect(() => {
		if (id === null) return;
		return () => {
			waiters.delete(id);
			syncHostOptionPoll();
			releaseTurn(id);
			setGranted(null);
		};
	}, [id]);

	return id !== null && granted === id;
}
