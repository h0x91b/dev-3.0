import { artifactActivity } from "./artifact-activity";
import { keyHeldAsWork, userInput } from "./user-input-activity";

/** The update countdown never restarts the app sooner than this after the user last worked. */
export const UPDATE_RESTART_QUIET_MS = 30_000;

/**
 * Seconds until the user has been quiet for {@link UPDATE_RESTART_QUIET_MS}; 0 = now.
 * Pointer movement and scrolling are not activity; typing, clicking, artifact input and a held key are.
 */
export function secondsUntilUpdateQuiet(now: number = Date.now()): number {
	if (keyHeldAsWork(now)) return UPDATE_RESTART_QUIET_MS / 1000;
	const last = Math.max(userInput.lastDeliberateInputAt, artifactActivity.lastInputAt);
	if (last === 0) return 0;
	return Math.ceil(Math.max(0, last + UPDATE_RESTART_QUIET_MS - now) / 1000);
}
