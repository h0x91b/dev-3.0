import type { TmuxServerNotice } from "../shared/types";

/** Every open window and remote tab polls the notice, so one reading serves them all for this long. */
export const TMUX_SERVER_NOTICE_TTL_MS = 60_000;

export interface TmuxServerNoticeDeps {
	read: () => Promise<TmuxServerNotice>;
	now: () => number;
	warn: (message: string, data?: Record<string, unknown>) => void;
}

const QUIET: TmuxServerNotice = { versionSkew: null };

/** A cached reading of the tmux server's state that logs only when that state changes. */
export function createTmuxServerNotice(deps: TmuxServerNoticeDeps) {
	let cached: { at: number; notice: Promise<TmuxServerNotice> } | null = null;
	let lastLogged = JSON.stringify(QUIET);
	// A reading started before invalidate() may settle after the fresh one; only the latest may log.
	let generation = 0;

	function logChange(notice: TmuxServerNotice): void {
		const key = JSON.stringify(notice);
		if (key === lastLogged) return;
		lastLogged = key;
		if (notice.versionSkew) {
			deps.warn("tmux server runs another tmux version than this app; new task terminals may fail to open", notice.versionSkew);
		}
	}

	return {
		get(): Promise<TmuxServerNotice> {
			if (cached && deps.now() - cached.at < TMUX_SERVER_NOTICE_TTL_MS) return cached.notice;
			// Callers inside the TTL share the reading in flight instead of probing again.
			const notice = deps.read().catch(() => QUIET);
			cached = { at: deps.now(), notice };
			const mine = ++generation;
			void notice.then((reading) => {
				if (mine === generation) logChange(reading);
			});
			return notice;
		},
		/** After a restart the next reading must be fresh, or the pill would outlive the old server. */
		invalidate(): void {
			cached = null;
			generation++;
		},
	};
}
