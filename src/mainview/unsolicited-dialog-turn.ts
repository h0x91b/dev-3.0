import { useEffect, useRef, useState } from "react";
import { artifactActivity } from "./artifact-activity";
import { userInput } from "./user-input-activity";

/**
 * Dialogs nobody asked for — an agent asking to launch, resume, hibernate, complete
 * or cancel a task, a merged branch offering completion — take focus, so one that
 * opens while the user types steals the next keystrokes. They wait here for a turn:
 * at most one is on screen per page, and a new one opens only after the user has
 * neither typed nor clicked for {@link UNSOLICITED_DIALOG_IDLE_MS}. See
 * `decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`.
 */
export const UNSOLICITED_DIALOG_IDLE_MS = 15_000;

let idleMs = UNSOLICITED_DIALOG_IDLE_MS;
let owner: string | null = null;
const releaseListeners = new Set<() => void>();
let clock: () => number = () => Date.now();

/** Test seam: drive the idle window with a fake clock. */
export function setUnsolicitedDialogClock(next: (() => number) | null): void {
	clock = next ?? (() => Date.now());
}

/** Test seam: no dialog holds the screen, and the quiet window is `ms` (the shared setup uses 0). */
export function resetUnsolicitedDialogTurn(ms: number = UNSOLICITED_DIALOG_IDLE_MS): void {
	owner = null;
	idleMs = ms;
}

/** Milliseconds until the user has been quiet long enough; 0 = now. Input inside an artifact frame counts too. */
export function msUntilUserIdle(now: number = clock()): number {
	const last = Math.max(userInput.lastDeliberateInputAt, artifactActivity.lastInputAt);
	return last === 0 ? 0 : Math.max(0, last + idleMs - now);
}

function tryTakeTurn(id: string): boolean {
	if (owner === id) return true;
	if (owner !== null || msUntilUserIdle() > 0) return false;
	owner = id;
	return true;
}

function releaseTurn(id: string): void {
	if (owner !== id) return;
	owner = null;
	for (const listener of [...releaseListeners]) listener();
}

/**
 * Whether the unsolicited dialog `id` may be on screen now. Once granted the turn is
 * kept until `id` changes or the caller unmounts, whatever the user does next — a
 * dialog never vanishes from under the person reading it.
 *
 * `enabled: false` (the host is busy with a dialog the user asked for) stops a NEW
 * grant without taking back one already given.
 */
export function useUnsolicitedDialogTurn(id: string | null, enabled = true): boolean {
	const [granted, setGranted] = useState<string | null>(null);
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;

	useEffect(() => {
		if (id === null) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const attempt = () => {
			clearTimeout(timer);
			timer = undefined;
			if (owner === id || (enabledRef.current && tryTakeTurn(id))) {
				setGranted(id);
				return;
			}
			// Another dialog has the screen: its release calls back. Otherwise look again when the quiet is due.
			if (enabledRef.current && owner === null) timer = setTimeout(attempt, Math.max(50, msUntilUserIdle()));
		};
		attempt();
		releaseListeners.add(attempt);
		return () => {
			clearTimeout(timer);
			releaseListeners.delete(attempt);
		};
	}, [id, enabled]);

	// Declared after the effect above so its listener is gone before the release
	// notifies: an outgoing id must not grab the turn it is giving back.
	useEffect(() => {
		if (id === null) return;
		return () => releaseTurn(id);
	}, [id]);

	return id !== null && granted === id;
}
