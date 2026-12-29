import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { HarnessAway, HarnessAwayEntry, HarnessAwayFacts } from "../../shared/harness-away";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useT } from "../i18n";
import { api } from "../rpc";
import { toast } from "../toast";
import { userPresent } from "./present";

/** An entry older than this did not come while the user watched: this window was asleep or offline. */
const ARRIVED_MS = 60_000;

/** The list as the user opened it: what was new then stays new until it is closed. */
export interface OpenAway {
	fresh: HarnessAwayEntry[];
	/** Everything, newest first; null while it is read. */
	all: HarnessAwayEntry[] | null;
	facts?: HarnessAwayFacts;
}

export interface AwayTab {
	/** Newest first; without those that came in front of the user. */
	unseen: HarnessAwayEntry[];
	count: number;
	opened: OpenAway | null;
	onOpen: (open: boolean) => void;
}

/** "While you were away" of one chat. Opening it is what marks its entries seen. `ready`: the conversation is loaded. */
export function useAwayTab({ projectId, taskId, away, ready, onScreen }: { projectId: string; taskId: string; away: HarnessAway | undefined; ready: boolean; onScreen: boolean }): AwayTab {
	const t = useT();
	const [opened, setOpened] = useState<OpenAway | null>(null);
	const [passing, setPassing] = useState<ReadonlySet<string>>(new Set());
	const known = useRef<Set<string> | null>(null);
	const reading = useRef(0);

	const see = useCallback(async (ids: string[]) => {
		if (ids.length) await api.request.seeHarnessAway({ projectId, taskId, ids });
	}, [projectId, taskId]);

	// Before paint: an entry the user watches come never shows as something they missed.
	useLayoutEffect(() => {
		if (!ready) return;
		const before = known.current;
		const unseen = away?.unseen ?? [];
		known.current = new Set([...(before ?? []), ...unseen.map((entry) => entry.id)]);
		if (!before || !onScreen || !userPresent()) return;
		const came = unseen.filter((entry) => !before.has(entry.id) && Math.abs(Date.now() - Date.parse(entry.at)) < ARRIVED_MS).map((entry) => entry.id);
		if (!came.length) return;
		setPassing((now) => new Set([...now, ...came]));
		// An open list shows them too, or they would be seen without having been on it.
		const arrived = unseen.filter((entry) => came.includes(entry.id));
		const join = (list: HarnessAwayEntry[]) => [...arrived.filter((entry) => !list.some((each) => each.id === entry.id)), ...list];
		setOpened((now) => now && { ...now, fresh: join(now.fresh), all: now.all && join(now.all) });
		// Unsaved, it waits as something not seen.
		see(came).catch(() => setPassing((now) => new Set([...now].filter((id) => !came.includes(id)))));
	}, [away, ready, onScreen, see]);

	const pushed = useRef(away);
	pushed.current = away;
	const onOpen = useCallback((open: boolean) => {
		const mine = ++reading.current;
		if (!open) {
			setOpened(null);
			return;
		}
		const first = pushed.current?.unseen ?? [];
		setOpened({ fresh: first, all: null });
		void (async () => {
			try {
				const { entries, facts } = await api.request.getHarnessAway({ projectId, taskId });
				if (mine !== reading.current) return;
				const fresh = entries.filter((entry) => !entry.seen);
				setOpened({ fresh, all: entries, ...(facts ? { facts } : {}) });
				await see(fresh.map((entry) => entry.id));
			} catch (error) {
				if (mine === reading.current) toast.error(t("away.readFailed", { error: String((error as Error)?.message ?? error) }), { taskId: harnessOwnerTaskId(taskId) });
			}
		})();
	}, [projectId, taskId, see, t]);

	const unseen = (away?.unseen ?? []).filter((entry) => !passing.has(entry.id));
	const hidden = (away?.unseen.length ?? 0) - unseen.length;
	return { unseen, count: (away?.unseenCount ?? 0) - hidden, opened, onOpen };
}
