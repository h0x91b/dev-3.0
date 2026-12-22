import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { api } from "../rpc";
import { boardUrlView, clearBoardUrlView, subscribeBoardUrl } from "../board-url";
import {
	activeSavedView,
	defaultBoardViewState,
	namedSavedViews,
	namedViewModified,
	applyNamedViewChange,
	namedViewAddChange,
	namedViewUpdateChange,
	withLayout,
	withNamedViewApplied,
	withNamedViews,
	withViewType,
	type BoardFormFactor,
	type BoardRef,
	type BoardViewState,
	type NamedViewChange,
	type SavedBoardView,
} from "../../shared/board-view-state";

export interface BoardViewStateHandle {
	viewType: string;
	layout: (viewId: string) => unknown;
	setLayout: (viewId: string, layout: unknown) => void;
	setViewType: (viewType: string) => void;
	/** Named presets of this board, shared by both form factors. */
	namedViews: readonly SavedBoardView[];
	/** The named view last applied in this form factor this session, if it still exists. */
	appliedNamedId: string | null;
	/** True when the board no longer shows what the applied named view holds. */
	appliedNamedModified: (query: string) => boolean;
	/** The named view edits resolve to true once the host has stored them. */
	saveNamed: (name: string, query: string) => Promise<boolean>;
	/** Loads the view type and layouts and returns the query the caller must set. */
	applyNamed: (id: string) => string | null;
	updateNamed: (id: string, query: string) => Promise<boolean>;
	renameNamed: (id: string, name: string) => Promise<boolean>;
	deleteNamed: (id: string) => Promise<boolean>;
	/** Leaves the applied named view; the board keeps what it shows. */
	clearApplied: () => void;
	/** Picks up named views other windows saved; this window's working view stays as it is. */
	refresh: () => void;
}

/** Why a named view edit did not save: another view has the name, or the request failed. */
export type NamedChangeFailure = "name-taken" | "error";

class NameTakenError extends Error {}

// Survives remounts within a session, so returning to a board shows its view at
// once instead of flashing the default while the file is read again.
const cache = new Map<string, BoardViewState>();
const DEFAULT_STATE = defaultBoardViewState();
// One read per board at a time, shared by the prefetch and the hook.
const reads = new Map<string, Promise<void>>();
// Boards whose read has landed, failed or timed out: the board may render.
const settled = new Set<string>();
// Bumped on every user change: a read that started before one must not overwrite it.
const editCounts = new Map<string, number>();
// Saves not yet acknowledged: the host reads without its lock, so a read started now may return the old file.
const savesInFlight = new Map<string, number>();
// Counts reads per board: a result lands only if no newer read has started since.
const readGenerations = new Map<string, number>();
const listeners = new Set<() => void>();
// Which named view each board × form factor last applied. Session memory only: a restored
// query may have been edited since, so a fresh launch never claims a view it does not show.
const appliedNamed = new Map<string, string>();

/** Lets a silent (lost) request stop holding the board hidden; the transport itself waits 6 minutes. */
export const VIEW_STATE_READ_TIMEOUT_MS = 3_000;

function boardKey(board: BoardRef): string {
	return `${board.kind}:${board.id}`;
}

export function resetBoardViewStateCacheForTests(): void {
	cache.clear();
	reads.clear();
	settled.clear();
	editCounts.clear();
	savesInFlight.clear();
	readGenerations.clear();
	appliedNamed.clear();
}

function notify(): void {
	for (const listener of listeners) listener();
}

function markSettled(key: string): void {
	settled.add(key);
	notify();
}

function isReady(key: string): boolean {
	return cache.has(key) || settled.has(key);
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

// One read per board at a time. On a cache hit it is a background refresh: the
// result replaces the cache only if it differs, no user change or save was in progress when it
// started, and no newer read has started since.
function readViewState(board: BoardRef): Promise<void> {
	const key = boardKey(board);
	const inFlight = reads.get(key);
	if (inFlight) return inFlight;
	const editsAtStart = editCounts.get(key) ?? 0;
	const savingAtStart = (savesInFlight.get(key) ?? 0) > 0;
	const generation = (readGenerations.get(key) ?? 0) + 1;
	readGenerations.set(key, generation);
	// A slow read frees its slot so the next mount reads again; the board renders once it settles.
	const timer = setTimeout(() => {
		if (reads.get(key) === read) reads.delete(key);
		if (isReady(key)) return;
		console.warn("[board-views] view state read timed out");
		markSettled(key);
	}, VIEW_STATE_READ_TIMEOUT_MS);
	// Deferred so a transport without this method (an older host) rejects instead of throwing.
	const read: Promise<void> = Promise.resolve()
		.then(() => api.request.getBoardViewState({ board: { kind: board.kind, id: board.id } }))
		.then((state) => {
			const unchanged = !savingAtStart && (editCounts.get(key) ?? 0) === editsAtStart && readGenerations.get(key) === generation;
			if (unchanged && JSON.stringify(cache.get(key)) !== JSON.stringify(state)) cache.set(key, state);
			markSettled(key);
		})
		.catch((err) => {
			console.warn("[board-views] failed to read view state:", err);
			markSettled(key);
		})
		.finally(() => {
			clearTimeout(timer);
			if (reads.get(key) === read) reads.delete(key);
		});
	reads.set(key, read);
	return read;
}

/**
 * Picks up named views other windows saved, without touching this window's working view.
 * Dropped if the user changed anything while it was in flight.
 */
function refreshNamedViews(board: BoardRef): void {
	const key = boardKey(board);
	const editsAtStart = editCounts.get(key) ?? 0;
	if ((savesInFlight.get(key) ?? 0) > 0 || !cache.has(key)) return;
	Promise.resolve()
		.then(() => api.request.getBoardViewState({ board: { kind: board.kind, id: board.id } }))
		.then((onDisk) => {
			const current = cache.get(key);
			if (!current || (editCounts.get(key) ?? 0) !== editsAtStart || (savesInFlight.get(key) ?? 0) > 0) return;
			const next = withNamedViews(current, namedSavedViews(onDisk));
			if (JSON.stringify(next) === JSON.stringify(current)) return;
			cache.set(key, next);
			notify();
		})
		.catch((err) => console.warn("[board-views] failed to refresh saved views:", err));
}

/** Starts reading a board's saved view state so a later mount finds it settled. */
export function prefetchBoardViewState(board: BoardRef): void {
	if (!cache.has(boardKey(board))) void readViewState(board);
}

/** True once the board's saved view state has settled; also starts the read. */
export function useBoardViewStateReady(board: BoardRef): boolean {
	const key = boardKey(board);
	const ready = useSyncExternalStore(subscribe, () => isReady(key));
	const { kind, id } = board;
	useEffect(() => prefetchBoardViewState({ kind, id }), [kind, id]);
	return ready;
}

/**
 * The board's saved view selection and layouts (§4.4), read once per board and
 * written through on every change. A failed read or write keeps the in-memory
 * state: a view preference must never block the board.
 */
export function useBoardViewState(
	board: BoardRef,
	formFactor: BoardFormFactor,
	options?: { onNamedChangeFailed?: (reason: NamedChangeFailure) => void },
): BoardViewStateHandle {
	const key = boardKey(board);
	const state = useSyncExternalStore(subscribe, () => cache.get(key)) ?? DEFAULT_STATE;
	const boardKind = board.kind;
	const boardId = board.id;
	useEffect(() => {
		void readViewState({ kind: boardKind, id: boardId });
	}, [boardKind, boardId]);

	const stateRef = useRef(state);
	stateRef.current = state;
	// Applies `next` at once, then sends it. The host's answer replaces the cache only
	// if nothing changed meanwhile: it carries named views other windows saved.
	const onNamedFailedRef = useRef(options?.onNamedChangeFailed);
	onNamedFailedRef.current = options?.onNamedChangeFailed;
	const commit = useCallback((next: BoardViewState, send: () => Promise<BoardViewState>, named = false): Promise<boolean> => {
		let failure: NamedChangeFailure | null = null;
		stateRef.current = next;
		cache.set(key, next);
		const editsAtSend = (editCounts.get(key) ?? 0) + 1;
		editCounts.set(key, editsAtSend);
		notify();
		savesInFlight.set(key, (savesInFlight.get(key) ?? 0) + 1);
		return Promise.resolve()
			.then(send)
			.then((saved) => {
				const settledHere = (savesInFlight.get(key) ?? 1) === 1 && editCounts.get(key) === editsAtSend;
				if (settledHere && saved && JSON.stringify(cache.get(key)) !== JSON.stringify(saved)) {
					cache.set(key, saved);
					notify();
				}
			})
			.catch((err) => {
				failure = err instanceof NameTakenError ? "name-taken" : "error";
				console.warn("[board-views] failed to save view state:", err);
			})
			.finally(() => {
				savesInFlight.set(key, (savesInFlight.get(key) ?? 1) - 1);
				// A named view is the user's content: say it did not save, and show the file as it is.
				if (failure && named) {
					onNamedFailedRef.current?.(failure);
					void readViewState({ kind: boardKind, id: boardId });
				}
			})
			.then(() => failure === null);
	}, [key, boardKind, boardId]);
	const update = useCallback((change: (state: BoardViewState) => BoardViewState) => {
		const base = stateRef.current;
		const next = change(base);
		if (next === base) return;
		void commit(next, () => api.request.setBoardViewState({ board: { kind: boardKind, id: boardId }, state: next }));
	}, [commit, boardKind, boardId]);
	const changeNamed = useCallback((change: NamedViewChange): Promise<boolean> => {
		const base = stateRef.current;
		const next = applyNamedViewChange(base, change);
		if (next === base) return Promise.resolve(false);
		return commit(next, async () => {
			const result = await api.request.changeNamedBoardView({ board: { kind: boardKind, id: boardId }, change });
			if (result.rejected === "name-taken") throw new NameTakenError("name taken");
			return result.state;
		}, true);
	}, [commit, boardKind, boardId]);
	const refresh = useCallback(() => refreshNamedViews({ kind: boardKind, id: boardId }), [boardKind, boardId]);

	const view = activeSavedView(state, formFactor);
	const layout = useCallback((viewId: string) => view.layouts[viewId], [view]);
	const setLayout = useCallback(
		(viewId: string, value: unknown) => update((state) => withLayout(state, formFactor, viewId, value)),
		[update, formFactor],
	);
	const urlView = useSyncExternalStore(subscribeBoardUrl, () => boardUrlView(board));
	const setViewType = useCallback(
		(viewType: string) => {
			clearBoardUrlView();
			update((state) =>
				activeSavedView(state, formFactor).viewType === viewType ? state : withViewType(state, formFactor, viewType));
		},
		[update, formFactor],
	);
	// A named view stores what is on screen, so the URL's view becomes the working one first.
	const adoptUrlView = useCallback(() => {
		const shown = boardUrlView({ kind: boardKind, id: boardId });
		if (shown) setViewType(shown);
	}, [boardKind, boardId, setViewType]);
	const appliedKey = `${key}:${formFactor}`;
	const namedViews = useMemo(() => namedSavedViews(state), [state]);
	const appliedId = useSyncExternalStore(subscribe, () => appliedNamed.get(appliedKey));
	const appliedNamedId = appliedId && namedViews.some((named) => named.id === appliedId) ? appliedId : null;
	const setApplied = useCallback((id: string | null) => {
		if (id) appliedNamed.set(appliedKey, id);
		else appliedNamed.delete(appliedKey);
		notify();
	}, [appliedKey]);

	const clearApplied = useCallback(() => {
		if (appliedNamed.has(appliedKey)) setApplied(null);
	}, [appliedKey, setApplied]);
	const appliedNamedModified = useCallback(
		(query: string) => !!appliedNamedId && namedViewModified(state, formFactor, appliedNamedId, query),
		[state, formFactor, appliedNamedId],
	);
	const saveNamed = useCallback((name: string, query: string) => {
		adoptUrlView();
		const change = namedViewAddChange(stateRef.current, formFactor, name, query);
		const saved = changeNamed(change);
		setApplied(change.view.id);
		return saved;
	}, [changeNamed, formFactor, setApplied, adoptUrlView]);
	const applyNamed = useCallback((id: string) => {
		const named = namedSavedViews(stateRef.current).find((candidate) => candidate.id === id);
		if (!named) return null;
		clearBoardUrlView();
		update((current) => withNamedViewApplied(current, formFactor, id));
		setApplied(id);
		return named.query;
	}, [update, formFactor, setApplied]);
	const updateNamed = useCallback(
		(id: string, query: string) => {
			adoptUrlView();
			return changeNamed(namedViewUpdateChange(stateRef.current, formFactor, id, query));
		},
		[changeNamed, formFactor, adoptUrlView],
	);
	const renameNamed = useCallback((id: string, name: string) => changeNamed({ kind: "rename", id, name }), [changeNamed]);
	const deleteNamed = useCallback((id: string) => {
		const deleted = changeNamed({ kind: "delete", id });
		// Both form factors: a stale entry must not survive to claim a view saved later.
		for (const [appliedKeyOf, appliedIdOf] of appliedNamed) {
			if (appliedIdOf === id && appliedKeyOf.startsWith(`${key}:`)) appliedNamed.delete(appliedKeyOf);
		}
		notify();
		return deleted;
	}, [changeNamed, key]);

	return {
		viewType: urlView ?? view.viewType, layout, setLayout, setViewType,
		namedViews, appliedNamedId, appliedNamedModified, saveNamed, applyNamed, updateNamed, renameNamed, deleteNamed,
		clearApplied, refresh,
	};
}
