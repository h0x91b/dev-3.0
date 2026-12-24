import { useCallback, useEffect, useRef, useState } from "react";
import type { TmuxWindowEntry } from "../../shared/types";
import { api } from "../rpc";
import { subscribeTmuxWindowsChanged } from "../terminal-window-nav";

// Windows open, close and rename outside React (⌃B c, an agent, a script), and
// tmux pushes nothing, so the list is polled — one list-windows per visible task.
const WINDOW_POLL_MS = 3000;

export interface TmuxWindowsState {
	windows: TmuxWindowEntry[];
	active: TmuxWindowEntry | null;
	home: TmuxWindowEntry | null;
	/** Windows that printed something since the user last looked at them. */
	unseen: ReadonlySet<string>;
	/** The host has answered at least once: an empty `windows` now means no session. */
	loaded: boolean;
	/** The latest window that appeared on its own — for a polite screen-reader announcement. */
	arrived: TmuxWindowEntry | null;
	/** Resolves true when the answer shows the requested `windowId` active. */
	navigate: (opts: { step?: "next" | "prev"; windowId?: string }) => Promise<boolean>;
}

/** Home window first, then tmux order. */
export function orderWindows(windows: readonly TmuxWindowEntry[]): TmuxWindowEntry[] {
	const home = windows.filter((w) => w.home);
	return [...home, ...windows.filter((w) => !w.home)];
}

const NOT_READ: TmuxWindowEntry[] = [];

export function useTmuxWindows(
	taskId: string,
	enabled = true,
	{
		viewing = true,
		quietHome = true,
	}: {
		/** The terminal is on screen, so its active window counts as seen. */
		viewing?: boolean;
		/** Never count the home window as unseen. Off where the caller knows which agent leads. */
		quietHome?: boolean;
	} = {},
): TmuxWindowsState {
	const [read, setRead] = useState<TmuxWindowEntry[] | null>(null);
	const windows = read ?? NOT_READ;
	const [unseen, setUnseen] = useState<ReadonlySet<string>>(new Set());
	const [arrived, setArrived] = useState<TmuxWindowEntry | null>(null);
	const seenActivityRef = useRef(new Map<string, number>());
	const knownIdsRef = useRef<Set<string> | null>(null);
	const busyRef = useRef(false);
	/** Set when a change notice met a read in flight: the read to repeat once it ends. */
	const rereadRef = useRef<(() => void) | null>(null);
	const seqRef = useRef(0);
	const viewingRef = useRef(viewing);
	viewingRef.current = viewing;
	const viewedRef = useRef(viewing);

	const apply = useCallback((next: TmuxWindowEntry[]) => {
		const seen = seenActivityRef.current;
		const known = knownIdsRef.current;
		let newcomer: TmuxWindowEntry | null = null;
		const viewing = viewingRef.current;
		// The first read after leaving the terminal still covers what was on screen.
		const looked = viewing || viewedRef.current;
		viewedRef.current = viewing;
		for (const w of next) {
			// A window counts as "seen" up to its activity while it is active, and on
			// first sight — the arrival itself is the news, not its first prompt.
			if ((w.active && looked) || !seen.has(w.windowId)) seen.set(w.windowId, w.activity);
			if (known && !known.has(w.windowId)) newcomer = w;
		}
		const ids = new Set(next.map((w) => w.windowId));
		for (const id of [...seen.keys()]) if (!ids.has(id)) seen.delete(id);
		knownIdsRef.current = ids;
		// A leading agent's window repaints constantly (spinners, timers, a redraw on
		// every resize), so "printed since you looked" would be permanent noise there.
		const quiet = (w: TmuxWindowEntry) => (w.active && viewing) || (w.home && quietHome);
		setUnseen(new Set(next.filter((w) => !quiet(w) && w.activity > (seen.get(w.windowId) ?? 0)).map((w) => w.windowId)));
		if (newcomer) setArrived(newcomer);
		setRead(next);
	}, [quietHome]);

	const request = useCallback(
		async (opts?: { step?: "next" | "prev"; windowId?: string }): Promise<boolean> => {
			const moves = !!(opts?.step || opts?.windowId);
			// A poll never stacks on another poll; a click always goes through.
			if (busyRef.current && !moves) return false;
			busyRef.current = true;
			const seq = ++seqRef.current;
			try {
				const res = await api.request.tmuxWindowNavigate({ taskId, ...opts });
				// A poll that started before a click must not paint the pre-click state.
				if (seq === seqRef.current) apply(res.windows);
				return res.windows.some((w) => w.active && w.windowId === opts?.windowId);
			} catch {
				// A gone session or a dropped RPC: keep the last known list until the next poll.
				return false;
			} finally {
				if (seq === seqRef.current) {
					busyRef.current = false;
					const reread = rereadRef.current;
					rereadRef.current = null;
					reread?.();
				}
			}
		},
		[taskId, apply],
	);

	// Nothing read survives another task or a disabled spell: a woken task must not flash its dead windows.
	useEffect(
		() => () => {
			seqRef.current++;
			busyRef.current = false;
			knownIdsRef.current = null;
			seenActivityRef.current.clear();
			setRead(null);
			setUnseen(new Set());
			setArrived(null);
		},
		[taskId, enabled],
	);

	const poll = useCallback(() => {
		if (typeof document === "undefined" || document.visibilityState !== "hidden") void request();
	}, [request]);

	useEffect(() => {
		if (!enabled) return;
		const id = setInterval(poll, WINDOW_POLL_MS);
		const unsubscribe = subscribeTmuxWindowsChanged(taskId, () => {
			// The read in flight may predate the change, so the notice must not be dropped.
			if (busyRef.current) rereadRef.current = poll;
			else poll();
		});
		return () => {
			clearInterval(id);
			unsubscribe();
			rereadRef.current = null;
		};
	}, [taskId, enabled, poll]);

	// Reads at once on mount, a new task, a re-enable and a switch between chat and terminal.
	// Apart from the effect above, so that switch drops no pending reread.
	useEffect(() => {
		if (enabled) poll();
	}, [enabled, poll, viewing]);

	return {
		windows,
		active: windows.find((w) => w.active) ?? null,
		home: windows.find((w) => w.home) ?? null,
		unseen,
		loaded: read !== null,
		arrived,
		navigate: request,
	};
}
