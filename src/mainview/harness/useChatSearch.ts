import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatHistoryNav } from "../../shared/harness-history";
import { HISTORY_SEARCH_PAGE, type HarnessHistoryHit } from "../../shared/harness-history-search";
import { api } from "../rpc";
import { chatSearchTarget } from "./chat-search-highlight";

const TYPING_MS = 120;
const REFRESH_MS = 400;
/** Hits the bar keeps, around the page last read: the rest are read again when they are scrolled to. */
const KEPT_HITS = 1000;

/** One query's results. `hits` holds the pages read so far, by rank, the oldest message first. */
export interface ChatSearchFound {
	query: string;
	sessionId: string;
	total: number;
	hits: ReadonlyMap<number, HarnessHistoryHit>;
}

export type ChatSearchProblem = "search" | "reveal" | "gone";

export interface ChatSearch {
	/** Null before the first answer and for an empty query. */
	found: ChatSearchFound | null;
	busy: boolean;
	problem: ChatSearchProblem | null;
	/** The rank picked, and the message once the chat shows it. */
	selected: number | null;
	shownEntryId: string | null;
	/** Counts the jumps that ended: the same message can be jumped to again. */
	jumps: number;
	/** -1: the older match, 1: the newer one; round the ends. The first step takes the newest, or the oldest. */
	step: (delta: 1 | -1) => void;
	pick: (rank: number) => void;
	/** Reads the pages behind these ranks, if they are not here yet. */
	want: (from: number, to: number) => void;
	retry: () => void;
}

interface Options {
	projectId: string;
	taskId: string;
	query: string;
	/** Changes when the stored history does. */
	revision: string;
	nav: ChatHistoryNav;
}

/** Not `crypto.randomUUID`: remote mode over plain http has none. It only tells open bars apart. */
const newView = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

export function useChatSearch({ projectId, taskId, query: typed, revision, nav }: Options): ChatSearch {
	const query = typed.trim();
	const [view] = useState(newView);
	const [found, setFoundState] = useState<ChatSearchFound | null>(null);
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<ChatSearchProblem | null>(null);
	const [selected, setSelectedState] = useState<number | null>(null);
	const [shownEntryId, setShown] = useState<string | null>(null);
	const [jumps, setJumps] = useState(0);
	// The refs are what async work reads: a held-down key steps faster than React renders.
	const foundRef = useRef(found);
	const selectedRef = useRef(selected);
	const queryRef = useRef(query);
	queryRef.current = query;
	const navRef = useRef(nav);
	navRef.current = nav;
	const pickedEntry = useRef<string | null>(null);
	const wanted = useRef<number | undefined>(undefined);
	const pages = useRef(new Map<number, Promise<void>>());
	const searching = useRef<{ query: string; done: Promise<void> } | null>(null);
	const latest = useRef(0);
	const typing = useRef<ReturnType<typeof setTimeout> | null>(null);

	const setFound = (next: ChatSearchFound | null) => {
		foundRef.current = next;
		setFoundState(next);
	};
	const setSelected = (next: number | null) => {
		pickedEntry.current = null;
		selectedRef.current = next;
		setSelectedState(next);
	};

	const search = useCallback(
		(text: string, start?: number): Promise<void> => {
			if (typing.current) clearTimeout(typing.current);
			typing.current = null;
			const mine = ++latest.current;
			pages.current = new Map();
			setBusy(true);
			const done = (async () => {
				try {
					const result = await api.request.searchHarnessHistory({ projectId, taskId, view, query: text, ...(start === undefined ? {} : { start }) });
					if (mine !== latest.current || result.status !== "ok") return;
					const hits = new Map(result.hits.map((hit) => [hit.rank, hit]));
					const picked = selectedRef.current;
					// An edit or a Restart renumbers the messages: a pick that no longer names its message is let go.
					const moved = picked !== null && (foundRef.current?.sessionId !== result.sessionId || picked >= result.total || (pickedEntry.current !== null && hits.has(picked) && hits.get(picked)?.entryId !== pickedEntry.current));
					if (moved) {
						setSelected(null);
						setShown(null);
					}
					setFound({ query: text, sessionId: result.sessionId, total: result.total, hits });
					setProblem((current) => (current === "gone" ? current : null));
				} catch {
					if (mine === latest.current) setProblem("search");
				} finally {
					if (mine === latest.current) {
						searching.current = null;
						setBusy(false);
					}
				}
			})();
			searching.current = { query: text, done };
			return done;
		},
		[projectId, taskId, view],
	);

	const loadPage = useCallback(
		(rank: number): Promise<void> => {
			const start = Math.floor(rank / HISTORY_SEARCH_PAGE) * HISTORY_SEARCH_PAGE;
			const running = pages.current.get(start);
			if (running) return running;
			const mine = latest.current;
			const text = foundRef.current?.query;
			if (text === undefined) return Promise.resolve();
			const own = pages.current;
			const loading = (async () => {
				try {
					const result = await api.request.searchHarnessHistory({ projectId, taskId, view, query: text, start, limit: HISTORY_SEARCH_PAGE });
					const current = foundRef.current;
					if (mine !== latest.current || !current || result.status !== "ok") return;
					if (result.sessionId !== current.sessionId) {
						void search(text);
						return;
					}
					const merged = new Map([...current.hits, ...result.hits.map((hit) => [hit.rank, hit] as const)]);
					if (merged.size > KEPT_HITS) for (const kept of merged.keys()) if (Math.abs(kept - start) > KEPT_HITS / 2) merged.delete(kept);
					setFound({ ...current, total: result.total, hits: merged });
				} catch {
					if (mine === latest.current) setProblem("search");
				} finally {
					own.delete(start);
				}
			})();
			pages.current.set(start, loading);
			return loading;
		},
		[projectId, taskId, view, search],
	);

	const pick = useCallback(
		async (rank: number) => {
			setSelected(rank);
			setProblem(null);
			if (!foundRef.current?.hits.has(rank)) await loadPage(rank);
			const current = foundRef.current;
			const hit = current?.hits.get(rank);
			if (!current || !hit || selectedRef.current !== rank) return;
			pickedEntry.current = hit.entryId;
			const mine = () => selectedRef.current === rank && foundRef.current?.query === current.query;
			const result = await navRef.current.reveal({ sessionId: current.sessionId, entryId: hit.entryId }, { target: (row) => chatSearchTarget(row, current.query) }).catch(() => "failed" as const);
			if (!mine() || result === "superseded") return;
			if (result === "shown") {
				setShown(hit.entryId);
				setJumps((count) => count + 1);
			} else {
				setProblem(result === "gone" ? "gone" : "reveal");
				if (result === "gone") void search(current.query, wanted.current);
			}
		},
		[loadPage, search],
	);

	const step = useCallback(
		async (delta: 1 | -1) => {
			const text = queryRef.current;
			if (!text) return;
			// Enter right after typing steps through what was typed, not through the older results on screen.
			if (searching.current?.query === text) await searching.current.done;
			else if (foundRef.current?.query !== text) await search(text);
			const current = foundRef.current;
			if (!current || current.query !== text || queryRef.current !== text || current.total === 0) return;
			const from = selectedRef.current;
			await pick(from === null ? (delta < 0 ? current.total - 1 : 0) : (from + delta + current.total) % current.total);
		},
		[pick, search],
	);

	const want = useCallback(
		(from: number, to: number) => {
			// Half a page above it too: a refresh keeps what the next scroll shows.
			wanted.current = Math.max(0, from - HISTORY_SEARCH_PAGE / 2);
			const current = foundRef.current;
			if (!current) return;
			for (let rank = Math.max(0, from); rank <= Math.min(to, current.total - 1); rank++) if (!current.hits.has(rank)) void loadPage(rank);
		},
		[loadPage],
	);

	useEffect(() => {
		setSelected(null);
		setShown(null);
		setProblem(null);
		wanted.current = undefined;
		if (!query) {
			latest.current++;
			searching.current = null;
			setBusy(false);
			setFound(null);
			return;
		}
		typing.current = setTimeout(() => void search(query), TYPING_MS);
		return () => {
			if (typing.current) clearTimeout(typing.current);
			typing.current = null;
		};
	}, [query, search]);

	// Messages stored since: the same ranks, a longer list. The page on screen is read again in place.
	const shownRevision = useRef(revision);
	useEffect(() => {
		if (shownRevision.current === revision) return;
		const timer = setTimeout(() => {
			shownRevision.current = revision;
			if (foundRef.current && foundRef.current.query === queryRef.current) void search(foundRef.current.query, wanted.current);
		}, REFRESH_MS);
		return () => clearTimeout(timer);
	}, [revision, search]);

	useEffect(
		() => () => {
			latest.current++;
			void Promise.resolve(api.request.cancelHarnessHistorySearch({ projectId, taskId, view })).catch(() => {});
		},
		[projectId, taskId, view],
	);

	const retry = useCallback(() => {
		setProblem(null);
		if (selectedRef.current !== null && foundRef.current?.query === queryRef.current) void pick(selectedRef.current);
		else if (queryRef.current) void search(queryRef.current);
	}, [pick, search]);

	return { found, busy, problem, selected, shownEntryId, jumps, step, pick, want, retry };
}
