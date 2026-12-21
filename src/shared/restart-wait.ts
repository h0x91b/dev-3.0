/**
 * What the host's restart gate tells every window: whether an app restart waits for dev3 Agent work to finish,
 * how many conversations it waits for, and the last deferred restart that failed.
 */

/** Who asked for the restart. Every value is a restart of the dev3 process itself, never a plain quit. */
export type RestartSource = "update" | "update-auto" | "update-cli" | "update-silent" | "move-to-applications";

/** `waiting`: work holds it. `restarting`: sealed, the restart runs and no new turn starts. */
export type RestartPhase = "idle" | "waiting" | "restarting";

export interface RestartWaitState {
	phase: RestartPhase;
	/** dev3 Agent conversations working right now, in every project; a background chat counts as its own. */
	working: number;
	/** No dev3 Agent work is left, and the restart now waits for the user to stop typing for 30 seconds. */
	typing: boolean;
	source: RestartSource | null;
	/** Epoch ms the pending restart was first asked for. */
	since: number | null;
	/** The last restart that ran after a wait and failed; `at` tells a new failure from one already shown. */
	failure: { message: string; at: number } | null;
}

export const IDLE_RESTART_WAIT: RestartWaitState = { phase: "idle", working: 0, typing: false, source: null, since: null, failure: null };
