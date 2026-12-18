import { useEffect, useSyncExternalStore } from "react";

/**
 * When the user last had a dev3 conversation on screen, per task: renderer-only, in localStorage,
 * never on disk under ~/.dev3.0. The conversation view writes it when the user leaves (the view goes
 * away, or the page is hidden) and snapshots the previous value when they come back, so the Session
 * tab can say what happened in between.
 */
const KEY = "dev3-harness-last-seen";
const MAX_REMEMBERED = 200;

function readAll(): Record<string, string> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
	} catch {
		return {};
	}
}

export function readLastSeen(taskId: string): string | null {
	const value = readAll()[taskId];
	return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
}

/** Newest last, capped, so the map cannot grow forever. */
export function markSeen(taskId: string, at: Date = new Date()): void {
	const all = readAll();
	delete all[taskId];
	all[taskId] = at.toISOString();
	const ids = Object.keys(all);
	for (const stale of ids.slice(0, Math.max(0, ids.length - MAX_REMEMBERED))) delete all[stale];
	try {
		localStorage.setItem(KEY, JSON.stringify(all));
	} catch { /* storage full or blocked: the next visit shows no summary */ }
}

/** The marker as it was when the user came back to each task's conversation: what "since you left" counts from. */
const returnedFrom = new Map<string, string | null>();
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

function arrive(taskId: string): void {
	returnedFrom.set(taskId, readLastSeen(taskId));
	notify();
}

/** Mounted by the conversation view while it is on screen: snapshots on arrival, marks on leaving. */
export function useLastSeenMarker(taskId: string): void {
	useEffect(() => {
		arrive(taskId);
		const onVisibility = () => {
			if (document.visibilityState === "hidden") markSeen(taskId);
			else arrive(taskId);
		};
		const onPageHide = () => markSeen(taskId);
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("pagehide", onPageHide);
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("pagehide", onPageHide);
			markSeen(taskId);
		};
	}, [taskId]);
}

/** When the user left this task's conversation before this visit; null on a first visit. */
export function useReturnedFrom(taskId: string): string | null {
	return useSyncExternalStore(subscribe, () => returnedFrom.get(taskId) ?? null);
}

export function resetLastSeenForTests(): void {
	returnedFrom.clear();
	notify();
}
