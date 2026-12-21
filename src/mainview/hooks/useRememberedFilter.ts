import { useCallback, useEffect, useState } from "react";
import { pruneStaleFacetTokens } from "../utils/taskSearch";

// The live value is a module-level Map, written through to localStorage so a filter
// survives a reload or restart. Each key is its own entry, so one bad value stays local.
const STORAGE_PREFIX = "dev3-filter:";
const STORAGE_VERSION = 1;
/** A stored query past this is not a filter anyone typed: drop it rather than restore it. */
export const MAX_REMEMBERED_QUERY_LENGTH = 1000;

const rememberedFilters = new Map<string, string>();
// Restored from storage and not yet checked against live data (labels, spaces) or edited.
const awaitingReconcile = new Set<string>();

/** Board filter key; a space board keeps its own filter apart from its anchor project. */
export function boardFilterKey(projectId: string, spaceId?: string | null): string {
	return spaceId ? `board:space-${spaceId}` : `board:${projectId}`;
}

export function rememberedFilterStorageKey(key: string): string {
	return `${STORAGE_PREFIX}${key}`;
}

/** Collapses whitespace and control characters, then drops tokens no task can match. */
function sanitizeRestored(query: string): string {
	return pruneStaleFacetTokens(query.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim());
}

function readStored(key: string): string {
	const storageKey = rememberedFilterStorageKey(key);
	try {
		const raw = localStorage.getItem(storageKey);
		if (raw === null) return "";
		const parsed: unknown = JSON.parse(raw);
		const query = typeof parsed === "object" && parsed !== null && (parsed as { v?: unknown }).v === STORAGE_VERSION
			? (parsed as { q?: unknown }).q
			: undefined;
		if (typeof query !== "string" || query.length > MAX_REMEMBERED_QUERY_LENGTH) {
			localStorage.removeItem(storageKey);
			return "";
		}
		const sanitized = sanitizeRestored(query);
		if (sanitized !== query) writeStored(key, sanitized);
		return sanitized;
	} catch {
		try { localStorage.removeItem(storageKey); } catch { /* storage unavailable */ }
		return "";
	}
}

function writeStored(key: string, query: string): void {
	const storageKey = rememberedFilterStorageKey(key);
	try {
		if (query && query.length <= MAX_REMEMBERED_QUERY_LENGTH) localStorage.setItem(storageKey, JSON.stringify({ v: STORAGE_VERSION, q: query }));
		else localStorage.removeItem(storageKey);
	} catch { /* storage full or unavailable: the in-memory value still holds for this run */ }
}

function loadFilter(key: string): string {
	const known = rememberedFilters.get(key);
	if (known !== undefined) return known;
	const restored = readStored(key);
	rememberedFilters.set(key, restored);
	if (restored) awaitingReconcile.add(key);
	return restored;
}

/** Preset the filter a surface will open with — e.g. another board, before navigating there. */
export function rememberFilter(key: string, query: string): void {
	rememberedFilters.set(key, query);
	awaitingReconcile.delete(key);
	writeStored(key, query);
}

/** Drops the in-memory values but keeps storage: what an app reload does. */
export function forgetRememberedFiltersInMemoryForTests() {
	rememberedFilters.clear();
	awaitingReconcile.clear();
}

export function resetRememberedFiltersForTests() {
	forgetRememberedFiltersInMemoryForTests();
	try {
		for (let i = localStorage.length - 1; i >= 0; i--) {
			const storageKey = localStorage.key(i);
			if (storageKey?.startsWith(STORAGE_PREFIX)) localStorage.removeItem(storageKey);
		}
	} catch { /* storage unavailable */ }
}

/**
 * A filter query that outlives the component showing it and the app run. Each key keeps
 * its own value, so switching boards A → B → A restores A's filter and B starts with its own.
 *
 * `reconcile` runs once on a value restored from storage, as soon as the caller passes one
 * (pass `null` until the data it checks against has loaded); it returns the query to keep.
 */
export function useRememberedFilter(key: string, reconcile?: ((query: string) => string) | null): [string, (next: string) => void] {
	const [state, setState] = useState(() => ({ key, query: loadFilter(key) }));
	// Same component re-rendered for another board: load that board's filter.
	const current = state.key === key ? state : { key, query: loadFilter(key) };
	if (current !== state) setState(current);

	const setQuery = useCallback((next: string) => {
		rememberFilter(key, next);
		setState({ key, query: next });
	}, [key]);

	useEffect(() => {
		if (!reconcile || !awaitingReconcile.has(key)) return;
		awaitingReconcile.delete(key);
		const kept = reconcile(current.query);
		if (kept !== current.query) setQuery(kept);
	}, [key, reconcile, current.query, setQuery]);

	return [current.query, setQuery];
}
