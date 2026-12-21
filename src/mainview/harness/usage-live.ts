/**
 * Each task's session usage, for the composer's meter and whatever else shows it: one store, so two views never
 * disagree and never read twice. A running turn's `turn-stats` push replaces it after every model call; the session
 * file is read when a view first asks, when asked again, and at each turn's end, which counts what the pushes do not.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { HarnessConversationEvent, HarnessUsage } from "../../shared/harness-conversation";
import { api } from "../rpc";
import { HARNESS_EVENT } from "./useHarnessConversation";

export interface HarnessUsageLive {
	usage: HarnessUsage | null;
	/** The newest read failed; the last numbers stay. */
	error: string | null;
}

/** Tasks whose usage is kept; the oldest goes first. */
const MAX_TASKS = 20;
const EMPTY: HarnessUsageLive = { usage: null, error: null };

const tasks = new Map<string, HarnessUsageLive & { version: number }>();
const listeners = new Set<() => void>();
const taskKey = (projectId: string, taskId: string) => `${projectId}\u0000${taskId}`;

function set(key: string, next: HarnessUsageLive): void {
	const version = (tasks.get(key)?.version ?? 0) + 1;
	tasks.delete(key);
	tasks.set(key, { ...next, version });
	while (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value as string);
	for (const listener of listeners) listener();
}

/** Reads the session file; a push that lands during the read is newer than it, so the read is dropped then. */
export function refreshHarnessUsage(projectId: string, taskId: string): Promise<void> {
	const key = taskKey(projectId, taskId);
	const before = tasks.get(key)?.version ?? 0;
	return api.request.getHarnessUsage({ projectId, taskId }).then(
		(usage) => {
			if ((tasks.get(key)?.version ?? 0) === before) set(key, { usage, error: null });
		},
		(err) => {
			if ((tasks.get(key)?.version ?? 0) !== before) return;
			set(key, { usage: tasks.get(key)?.usage ?? null, error: String((err as Error)?.message ?? err) });
		},
	);
}

/** One conversation push into the store; exported for tests, the listener below is the only other caller. */
export function applyUsageEvent(event: HarnessConversationEvent): void {
	if (event.kind === "turn-stats") {
		if (event.usage) set(taskKey(event.projectId, event.taskId), { usage: event.usage, error: null });
	} else if ((event.kind === "turn-ended" || event.kind === "restarted") && tasks.has(taskKey(event.projectId, event.taskId))) {
		void refreshHarnessUsage(event.projectId, event.taskId);
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** The task's usage; `readKey` reads the file when the view first shows and whenever it changes (another account). */
export function useHarnessUsage(projectId: string, taskId: string, readKey: string | null): HarnessUsageLive {
	useEffect(() => {
		if (readKey !== null) void refreshHarnessUsage(projectId, taskId);
	}, [projectId, taskId, readKey]);
	return useSyncExternalStore(subscribe, () => tasks.get(taskKey(projectId, taskId)) ?? EMPTY);
}

/** Tests start from an empty store. */
export function _resetUsageLive(): void {
	tasks.clear();
	for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
	window.addEventListener(HARNESS_EVENT, (e) => {
		const event = (e as CustomEvent<HarnessConversationEvent>).detail;
		if (event) applyUsageEvent(event);
	});
}
