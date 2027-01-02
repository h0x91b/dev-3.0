import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import type { TaskStatus } from "../../shared/types";

const DEFAULT_COLLAPSED: TaskStatus[] = ["completed", "cancelled"];

function storageKey(projectId: string) {
	return `dev3-kanban-collapsed-${projectId}`;
}

function userCollapsedStorageKey(projectId: string) {
	return `dev3-kanban-user-collapsed-${projectId}`;
}

function parseStoredSet(raw: string | null): Set<string> | null {
	if (!raw) return null;
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) && parsed.every((value) => typeof value === "string")
			? new Set(parsed)
			: null;
	} catch {
		return null;
	}
}

interface LoadedCollapseState {
	collapsed: Set<string>;
	userCollapsed: Set<string>;
}

function safeGetItem(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function safeSetItem(key: string, value: string): void {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Restricted or full storage must never crash toggling a column.
	}
}

function loadCollapsed(projectId: string): LoadedCollapseState {
	const storedCollapsed = parseStoredSet(safeGetItem(storageKey(projectId)));
	const collapsed = storedCollapsed ?? new Set(DEFAULT_COLLAPSED);
	const storedUserCollapsed = parseStoredSet(safeGetItem(userCollapsedStorageKey(projectId)));
	if (storedUserCollapsed) return { collapsed, userCollapsed: storedUserCollapsed };

	// Older versions only persisted the complete collapsed set. Treat the built-in
	// defaults as responsive defaults so they remain reachable in the mobile carousel.
	const userCollapsed = new Set(
		[...collapsed].filter((columnId) => !DEFAULT_COLLAPSED.includes(columnId as TaskStatus)),
	);
	return { collapsed, userCollapsed };
}

function saveCollapsed(projectId: string, collapsed: Set<string>) {
	safeSetItem(storageKey(projectId), JSON.stringify([...collapsed]));
}

function saveUserCollapsed(projectId: string, userCollapsed: Set<string>) {
	safeSetItem(userCollapsedStorageKey(projectId), JSON.stringify([...userCollapsed]));
}

// Keep sibling subscribers (e.g. KanbanView and KanbanOptions popover) in sync for the same board.
const projectListeners = new Map<string, Set<(next: LoadedCollapseState) => void>>();
const projectStates = new Map<string, LoadedCollapseState>();

function readProjectState(projectId: string): LoadedCollapseState {
	return projectStates.get(projectId) ?? loadCollapsed(projectId);
}

function subscribeProject(projectId: string, listener: (next: LoadedCollapseState) => void): () => void {
	let listeners = projectListeners.get(projectId);
	if (!listeners) {
		listeners = new Set();
		projectListeners.set(projectId, listeners);
	}
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0) {
			projectListeners.delete(projectId);
			projectStates.delete(projectId);
		}
	};
}

function notifyProject(projectId: string, next: LoadedCollapseState) {
	if (projectListeners.has(projectId)) {
		projectStates.set(projectId, next);
	}
	const listeners = projectListeners.get(projectId);
	if (!listeners) return;
	for (const listener of listeners) listener(next);
}

export interface ColumnCollapseState {
	isCollapsed: (columnId: string) => boolean;
	isUserCollapsed: (columnId: string) => boolean;
	toggle: (columnId: string) => void;
	setCollapsed: (columnId: string, collapsed: boolean) => void;
	dragExpandHandlers: (columnId: string) => {
		onDragEnter: () => void;
		onDragLeave: () => void;
		onDragEnd: () => void;
	};
}

export function useColumnCollapse(projectId: string): ColumnCollapseState {
	const [collapseState, setCollapseState] = useState<LoadedCollapseState>(() => readProjectState(projectId));
	const [dragExpanded, setDragExpanded] = useState<Set<string>>(new Set());
	const { collapsed, userCollapsed } = collapseState;

	const stateRef = useRef(collapseState);
	stateRef.current = collapseState;

	const dragLeaveTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

	// Re-load when projectId changes, and stay in sync with sibling hooks on the same board
	useEffect(() => {
		const initial = readProjectState(projectId);
		stateRef.current = initial;
		setCollapseState(initial);
		setDragExpanded(new Set());
		return subscribeProject(projectId, (next) => {
			stateRef.current = next;
			setCollapseState(next);
		});
	}, [projectId]);

	// Clear all timers on unmount
	useEffect(() => {
		return () => {
			for (const t of dragLeaveTimers.current.values()) clearTimeout(t);
		};
	}, []);

	const isCollapsed = useCallback((columnId: string) => {
		if (dragExpanded.has(columnId)) return false;
		return collapsed.has(columnId);
	}, [collapsed, dragExpanded]);

	const isUserCollapsed = useCallback((columnId: string) => {
		if (dragExpanded.has(columnId)) return false;
		return userCollapsed.has(columnId);
	}, [dragExpanded, userCollapsed]);

	const setCollapsed = useCallback((columnId: string, shouldCollapse: boolean) => {
		const prev = stateRef.current;
		// Check both sets: a default-collapsed column (completed/cancelled) is in `collapsed`
		// but not `userCollapsed`, so hiding it from the mobile carousel still needs to record it.
		if (prev.collapsed.has(columnId) === shouldCollapse && prev.userCollapsed.has(columnId) === shouldCollapse) {
			return;
		}
		const nextCollapsed = new Set(prev.collapsed);
		const nextUserCollapsed = new Set(prev.userCollapsed);
		if (shouldCollapse) {
			nextCollapsed.add(columnId);
			nextUserCollapsed.add(columnId);
		} else {
			nextCollapsed.delete(columnId);
			nextUserCollapsed.delete(columnId);
		}
		const next: LoadedCollapseState = { collapsed: nextCollapsed, userCollapsed: nextUserCollapsed };
		stateRef.current = next;
		saveCollapsed(projectId, nextCollapsed);
		saveUserCollapsed(projectId, nextUserCollapsed);
		notifyProject(projectId, next);
	}, [projectId]);

	const toggle = useCallback((columnId: string) => {
		const prev = stateRef.current;
		setCollapsed(columnId, !prev.collapsed.has(columnId));
	}, [setCollapsed]);

	const dragExpandHandlers = useCallback((columnId: string) => ({
		onDragEnter: () => {
			// Clear any pending collapse timer
			const existing = dragLeaveTimers.current.get(columnId);
			if (existing) {
				clearTimeout(existing);
				dragLeaveTimers.current.delete(columnId);
			}

			if (!stateRef.current.collapsed.has(columnId)) return;
			setDragExpanded((prev) => new Set(prev).add(columnId));
		},
		onDragLeave: () => {
			// Delay collapse slightly to avoid flicker when moving between children
			const timer = setTimeout(() => {
				setDragExpanded((prev) => {
					if (!prev.has(columnId)) return prev;
					const next = new Set(prev);
					next.delete(columnId);
					return next;
				});
				dragLeaveTimers.current.delete(columnId);
			}, 150);
			dragLeaveTimers.current.set(columnId, timer);
		},
		onDragEnd: () => {
			// Clear all drag expansions
			setDragExpanded(new Set());
			for (const t of dragLeaveTimers.current.values()) clearTimeout(t);
			dragLeaveTimers.current.clear();
		},
	}), []);

	return useMemo(() => ({
		isCollapsed, isUserCollapsed, toggle, setCollapsed, dragExpandHandlers,
	}), [isCollapsed, isUserCollapsed, toggle, setCollapsed, dragExpandHandlers]);
}
