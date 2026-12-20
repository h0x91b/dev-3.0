import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * Where the user last left each task's dev3 conversation: renderer-only, in localStorage, never on disk
 * under ~/.dev3.0. It names the newest message they had on screen rather than a time, so a browser whose
 * clock disagrees with the host's counts the same messages. Tabs of one origin share it.
 */
const KEY = "dev3-harness-last-seen";
export const MAX_REMEMBERED = 200;

/** The newest stored message on screen when the user left (null: the conversation was empty), and when, by this browser's clock. */
export interface LastSeen {
	id: string | null;
	at: number;
}

/** One stay on a task's conversation: counted from where the user last left, up to what was there when they came back. */
export interface Visit {
	from: LastSeen | null;
	/** The newest message once the conversation loaded on arrival; undefined until it has. Later messages were watched live. */
	until: string | null | undefined;
	arrivedAt: number;
}

function isLastSeen(value: unknown): value is LastSeen {
	if (!value || typeof value !== "object") return false;
	const { id, at } = value as Record<string, unknown>;
	return (id === null || typeof id === "string") && typeof at === "number" && Number.isFinite(at);
}

function readAll(): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

export function readLastSeen(taskId: string): LastSeen | null {
	const value = readAll()[taskId];
	return isLastSeen(value) ? value : null;
}

/** Newest last, capped, so the map cannot grow forever. */
export function markSeen(taskId: string, id: string | null, at: number = Date.now()): void {
	const all = readAll();
	delete all[taskId];
	all[taskId] = { id, at } satisfies LastSeen;
	const ids = Object.keys(all);
	for (const stale of ids.slice(0, Math.max(0, ids.length - MAX_REMEMBERED))) delete all[stale];
	try {
		localStorage.setItem(KEY, JSON.stringify(all));
	} catch { /* storage full or blocked: the next visit shows no summary */ }
}

const visits = new Map<string, Visit>();
/** A visit whose view just unmounted, kept to the end of the commit: StrictMode and a moved view mount it again at once. */
const ending = new Map<string, symbol>();
const listeners = new Set<() => void>();

function notify(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function arrive(taskId: string, newest: string | null | undefined): void {
	visits.set(taskId, { from: readLastSeen(taskId), until: newest, arrivedAt: Date.now() });
	notify();
}

/**
 * Mounted by the conversation view while it is on screen, with the newest stored message's id (undefined
 * while loading). Leaving marks it; coming back starts a visit, and a glance away that missed nothing keeps it.
 */
export function useLastSeenMarker(taskId: string, newest: string | null | undefined): void {
	const newestRef = useRef(newest);
	newestRef.current = newest;
	useEffect(() => {
		if (!ending.delete(taskId)) arrive(taskId, newestRef.current);
		// Before the conversation loads nothing was seen, so the earlier marker stands.
		const leave = () => {
			if (newestRef.current !== undefined) markSeen(taskId, newestRef.current);
		};
		let hiddenWith: string | null | undefined;
		let hidden = false;
		const onVisibility = () => {
			if (document.visibilityState === "hidden") {
				hidden = true;
				hiddenWith = newestRef.current;
				leave();
			} else if (hidden) {
				hidden = false;
				if (newestRef.current !== hiddenWith) arrive(taskId, newestRef.current);
			}
		};
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("pagehide", leave);
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("pagehide", leave);
			leave();
			const token = Symbol(taskId);
			ending.set(taskId, token);
			queueMicrotask(() => {
				if (ending.get(taskId) !== token) return;
				ending.delete(taskId);
				visits.delete(taskId);
				notify();
			});
		};
	}, [taskId]);
	useEffect(() => {
		const visit = visits.get(taskId);
		if (!visit || visit.until !== undefined || newest === undefined) return;
		visits.set(taskId, { ...visit, until: newest });
		notify();
	}, [taskId, newest]);
}

/** This visit to the task's conversation; null while the conversation is not on screen. */
export function useVisit(taskId: string): Visit | null {
	return useSyncExternalStore(subscribe, () => visits.get(taskId) ?? null);
}

export function resetLastSeenForTests(): void {
	ending.clear();
	visits.clear();
	notify();
}
