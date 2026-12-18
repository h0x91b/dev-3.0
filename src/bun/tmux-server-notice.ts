import type { TmuxServerNotice } from "../shared/types";

/**
 * Every open window and remote tab polls the notice, and reading it runs several `spawnSync`
 * probes on the main thread, so one reading serves them all for this long.
 */
export const TMUX_SERVER_NOTICE_TTL_MS = 60_000;

export interface TmuxServerNoticeDeps {
	read: () => TmuxServerNotice;
	now: () => number;
	warn: (message: string, data?: Record<string, unknown>) => void;
}

/** A cached reading of the tmux server's state that logs only when that state changes. */
export function createTmuxServerNotice(deps: TmuxServerNoticeDeps) {
	let cached: { at: number; notice: TmuxServerNotice } | null = null;
	let lastLogged = JSON.stringify({ predatesLaunchd: false, staleBinary: null });

	function logChange(notice: TmuxServerNotice): void {
		const key = JSON.stringify(notice);
		if (key === lastLogged) return;
		lastLogged = key;
		if (notice.predatesLaunchd) deps.warn("tmux server predates the launchd start; task terminals can still lose folder access");
		if (notice.staleBinary) {
			deps.warn("tmux server runs a tmux outside this app bundle; task terminals lose folder access once it is deleted", {
				staleBinary: notice.staleBinary,
			});
		}
	}

	return {
		get(): TmuxServerNotice {
			if (cached && deps.now() - cached.at < TMUX_SERVER_NOTICE_TTL_MS) return cached.notice;
			const notice = deps.read();
			cached = { at: deps.now(), notice };
			logChange(notice);
			return notice;
		},
		/** After a restart the next reading must be fresh, or the pill would outlive the stale server. */
		invalidate(): void {
			cached = null;
		},
	};
}
