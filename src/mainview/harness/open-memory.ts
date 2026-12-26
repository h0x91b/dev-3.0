import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { StepChoice } from "./RunStory";

/**
 * What the reader opened and closed in a chat, by task: ids of messages and calls, never their text. It outlives the
 * view, so leaving the task, paging away or restarting the app folds nothing they opened.
 */
interface Opened {
	/** Calls opened in place, by scoped id. */
	tools: ReadonlySet<string>;
	/** Steps, files and earlier steps, by scoped call id. */
	steps: ReadonlyMap<string, StepChoice>;
}

const KEY = "dev3-chat-opened";
const MAX_TASKS = 40;
const MAX_IDS = 300;
const SAVE_AFTER_MS = 400;
const NOTHING: Opened = { tools: new Set(), steps: new Map() };

const listeners = new Set<() => void>();
let byTask: Map<string, Opened> | null = null;
let order = 0;
let saving: ReturnType<typeof setTimeout> | null = null;

function load(): Map<string, Opened> {
	if (byTask) return byTask;
	byTask = new Map();
	try {
		const stored = JSON.parse(localStorage.getItem(KEY) ?? "[]") as [string, string[], [string, boolean, number][]][];
		for (const [taskId, tools, steps] of stored) {
			byTask.set(taskId, { tools: new Set(tools), steps: new Map(steps.map(([id, open, at]) => [id, { open, order: at }])) });
			for (const [, , at] of steps) order = Math.max(order, at);
		}
	} catch {
		// Unreadable or no storage: everything starts folded.
	}
	return byTask;
}

function save(): void {
	saving = null;
	// A running turn's ids end with it.
	const stored = (id: string) => id.startsWith("m:");
	const rows = [...load()].map(([taskId, { tools, steps }]) => [taskId, [...tools].filter(stored).slice(-MAX_IDS), [...steps].filter(([id]) => stored(id)).slice(-MAX_IDS).map(([id, choice]) => [id, choice.open, choice.order])]);
	try {
		localStorage.setItem(KEY, JSON.stringify(rows));
	} catch {
		// Full or blocked: it still holds until the app closes.
	}
}

function change(taskId: string, next: Opened): void {
	const all = load();
	all.delete(taskId);
	all.set(taskId, next);
	if (all.size > MAX_TASKS) all.delete(all.keys().next().value as string);
	saving ??= setTimeout(save, SAVE_AFTER_MS);
	for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** Forgets what was read, as a new page does. */
export function _reloadOpenMemory(): void {
	if (saving !== null) {
		clearTimeout(saving);
		save();
	}
	byTask = null;
}

export function useOpenMemory(taskId: string) {
	const opened = useSyncExternalStore(subscribe, () => load().get(taskId) ?? NOTHING);
	const toggleTool = useCallback((id: string) => {
		const now = load().get(taskId) ?? NOTHING;
		const tools = new Set(now.tools);
		if (!tools.delete(id)) tools.add(id);
		change(taskId, { ...now, tools });
	}, [taskId]);
	const choose = useCallback((ids: readonly string[], open: boolean) => {
		const now = load().get(taskId) ?? NOTHING;
		const steps = new Map(now.steps);
		order++;
		for (const id of ids) {
			steps.delete(id);
			steps.set(id, { open, order });
		}
		change(taskId, { ...now, steps });
	}, [taskId]);
	/** Moves what was opened in a running turn to where its messages are stored now. */
	const carry = useCallback((storedIdOf: (id: string) => string) => {
		const now = load().get(taskId) ?? NOTHING;
		const tools = [...now.tools].map(storedIdOf);
		const steps = [...now.steps].map(([id, choice]) => [storedIdOf(id), choice] as const);
		if (tools.every((id) => now.tools.has(id)) && steps.every(([id]) => now.steps.has(id))) return;
		change(taskId, { tools: new Set(tools), steps: new Map(steps) });
	}, [taskId]);
	return useMemo(() => ({ ...opened, toggleTool, choose, carry }), [opened, toggleTool, choose, carry]);
}
