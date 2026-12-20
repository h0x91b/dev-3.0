import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { artifactActivity } from "./artifact-activity";
import { userInput } from "./user-input-activity";
import { UNSOLICITED_DIALOG_IDLE_MS } from "../shared/agent-approval";

export { UNSOLICITED_DIALOG_IDLE_MS };

/**
 * Dialogs nobody asked for — an agent asking to launch, resume, hibernate, complete
 * or cancel a task, or for a secret — take focus, so one that
 * opens while the user types steals the next keystrokes. They wait here for a turn:
 * at most one is on screen per page, and a new one opens only after the user has
 * neither typed nor clicked for {@link UNSOLICITED_DIALOG_IDLE_MS}. Answering an
 * agent's dialog is not typing elsewhere, so a run of requests shows back to back. See
 * `decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md` and
 * `decisions/2026/12/16/answering-agent-requests-is-not-activity.md`.
 *
 * A full-screen viewer (the media lightbox, a modal artifact viewer) holds every new
 * turn until it closes: see {@link useHoldUnsolicitedDialogs}.
 */
let idleMs = UNSOLICITED_DIALOG_IDLE_MS;
let owner: string | null = null;
/** The owner is a stack the user works through: requests queued behind it stay held while they are active. */
let ownerHoldsQueue = false;
/** Full-screen viewers open on this page; while any is, no unsolicited dialog takes a turn. */
let viewerHolds = 0;
const releaseListeners = new Set<() => void>();
const viewerHoldListeners = new Set<() => void>();
let clock: () => number = () => Date.now();

/** Test seam: drive the idle window with a fake clock. */
export function setUnsolicitedDialogClock(next: (() => number) | null): void {
	clock = next ?? (() => Date.now());
}

/** Test seam: no dialog holds the screen, and the quiet window is `ms` (the shared setup uses 0). */
export function resetUnsolicitedDialogTurn(ms: number = UNSOLICITED_DIALOG_IDLE_MS): void {
	owner = null;
	ownerHoldsQueue = false;
	viewerHolds = 0;
	queuedAgentRequests.ids = [];
	queuedAgentRequests.batchIds = [];
	idleMs = ms;
}

/**
 * Milliseconds until the user has been quiet long enough; 0 = now. Input inside an artifact
 * frame counts too; with `includeAnswers`, so do keys and clicks answering an agent's dialog.
 */
export function msUntilUserIdle(now: number = clock(), { includeAnswers = false }: { includeAnswers?: boolean } = {}): number {
	const own = includeAnswers ? userInput.lastDeliberateInputAt : userInput.lastWorkInputAt;
	const last = Math.max(own, artifactActivity.lastInputAt);
	return last === 0 ? 0 : Math.max(0, last + idleMs - now);
}

/**
 * Agent launch/secret requests queued on this page but not drawn; `App.tsx` keeps
 * `ids` current, `AgentBatchRequestModal` the launch rows of batches not on screen.
 */
export const queuedAgentRequests: { ids: string[]; batchIds: string[] } = { ids: [], batchIds: [] };

/**
 * The queued requests this page holds for its user's sake, asked at heartbeat time.
 * Only while the user is active and either nothing is on screen (the input gate keeps
 * them off) or a stack of agent requests is, which the user is answering one by one.
 * Answering that stack counts as being active here, though it opens no turn.
 * A request waiting behind another dialog — one the user may have walked away from —
 * keeps its deadline, so an absent user's launches still approve themselves.
 */
export function agentRequestsHeldForInput(now: number = clock()): string[] {
	if (owner !== null && !ownerHoldsQueue) return [];
	// A viewer holds them whether or not the user is active: a launch must not approve itself unseen behind it.
	if (owner === null && viewerHolds > 0) return [...queuedAgentRequests.ids, ...queuedAgentRequests.batchIds];
	if (msUntilUserIdle(now, { includeAnswers: owner !== null }) === 0) return [];
	return [...queuedAgentRequests.ids, ...queuedAgentRequests.batchIds];
}

function tryTakeTurn(id: string, holdsQueue: boolean, waitForQuiet = true): boolean {
	if (owner === id) return true;
	if (owner !== null || viewerHolds > 0 || (waitForQuiet && msUntilUserIdle() > 0)) return false;
	owner = id;
	ownerHoldsQueue = holdsQueue;
	return true;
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
 */
export function useUnsolicitedDialogTurn(id: string | null, enabled = true, holdsQueue = false, { waitForQuiet = true }: { waitForQuiet?: boolean } = {}): boolean {
	const [granted, setGranted] = useState<string | null>(null);
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;
	const holdsQueueRef = useRef(holdsQueue);
	holdsQueueRef.current = holdsQueue;

	useEffect(() => {
		if (id === null) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const attempt = () => {
			clearTimeout(timer);
			timer = undefined;
			if (owner === id || (enabledRef.current && tryTakeTurn(id, holdsQueueRef.current, waitForQuiet))) {
				setGranted(id);
				return;
			}
			// Another dialog or a viewer has the screen: its release calls back. Otherwise look again when the quiet is due.
			if (enabledRef.current && owner === null && viewerHolds === 0) timer = setTimeout(attempt, Math.max(50, msUntilUserIdle()));
		};
		attempt();
		releaseListeners.add(attempt);
		return () => {
			clearTimeout(timer);
			releaseListeners.delete(attempt);
		};
	}, [id, enabled, waitForQuiet]);

	// Declared after the effect above so its listener is gone before the release
	// notifies: an outgoing id must not grab the turn it is giving back.
	// A grant belongs to one showing of `id`: an id that comes back later asks again.
	useEffect(() => {
		if (id === null) return;
		return () => {
			releaseTurn(id);
			setGranted(null);
		};
	}, [id]);

	return id !== null && granted === id;
}
