import { useEffect, useSyncExternalStore } from "react";
import type { Dev3RunKind, Dev3RunView } from "../../shared/dev3-task-runs";
import { api } from "../rpc";
import { bringTaskPanelForward, getTaskDock, isFrontTab, onTaskPanelPick, openTaskPanelBehind, putAwayChanged, samePanel, sendTaskPanelBack, setPutAwayCheck, taskCanDock } from "./dock-store";

export const OUTPUT_PANEL_ID = "builtin:output";

const POLL_MS = 1500;
const VIEW_KEY = "dev3-task-log-view";
const MAX_REMEMBERED = 200;
const NONE: readonly Dev3RunView[] = [];

export interface RunRef {
	kind: Dev3RunKind;
	name: string;
}

export type ServerStatus = "running" | "failed";

/**
 * What the user wants of a task's server log. `away`: they picked another tab, which holds until a server starts or
 * fails. `hidden`: they pressed Hide, which holds until a server fails or they open the log themselves.
 */
type LogView = "shown" | "away" | "hidden";

interface Remembered {
	view: LogView;
	/** The start of each server last looked at, so a start or a failure is news once. */
	seen: Record<string, { startedAt: string; failed: boolean }>;
}

const runsByTask = new Map<string, readonly Dev3RunView[]>();
const selectedByTask = new Map<string, RunRef>();
const lastRequest = new Map<string, number>();
const listeners = new Set<() => void>();

function changed(): void {
	for (const listener of listeners) listener();
}

export function subscribeTaskRuns(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** `fallback`: what this window holds, kept when storage is blocked. */
function readAll(fallback: Record<string, Remembered> = {}): Record<string, Remembered> {
	let raw: string | null;
	try {
		raw = localStorage.getItem(VIEW_KEY);
	} catch {
		return fallback;
	}
	try {
		const parsed: unknown = JSON.parse(raw ?? "{}");
		return isRecord(parsed) ? Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, Remembered] => isRecord(entry[1]))) : {};
	} catch {
		return {};
	}
}

let views = readAll();
/** Entries storage refused: they win over what it still holds until a write passes. */
let unsaved: Record<string, Remembered> = {};

function recall(taskId: string): Remembered {
	const stored = views[taskId];
	return { view: stored?.view ?? "shown", seen: stored?.seen ?? {} };
}

function remember(taskId: string, next: Remembered): void {
	const viewChanged = recall(taskId).view !== next.view;
	// Re-read, so this write keeps another window's choices for other tasks.
	const all = { ...readAll(views), ...unsaved };
	delete all[taskId];
	all[taskId] = next;
	for (const stale of Object.keys(all).slice(0, -MAX_REMEMBERED)) delete all[stale];
	views = all;
	try {
		localStorage.setItem(VIEW_KEY, JSON.stringify(all));
		unsaved = {};
	} catch {
		unsaved[taskId] = next;
	}
	if (viewChanged) putAwayChanged();
}

export const sameRun = (a: RunRef | null | undefined, b: RunRef | null | undefined) => !!a && !!b && a.kind === b.kind && a.name === b.name;

export function runFailed(run: Dev3RunView): boolean {
	return !run.running && !run.stopped && !!run.exitCode;
}

/** The dev servers whose log belongs on screen: those that run, and those that ended with an error. */
export function liveServers(runs: readonly Dev3RunView[]): Dev3RunView[] {
	return runs.filter((run) => run.kind === "dev-server" && (run.running || runFailed(run))).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

export function getTaskRuns(taskId: string): readonly Dev3RunView[] {
	return runsByTask.get(taskId) ?? NONE;
}

export function useTaskRuns(taskId: string): readonly Dev3RunView[] {
	return useSyncExternalStore(subscribeTaskRuns, () => getTaskRuns(taskId));
}

export function taskServerStatus(taskId: string): ServerStatus | null {
	const live = liveServers(getTaskRuns(taskId));
	if (live.some(runFailed)) return "failed";
	return live.length > 0 ? "running" : null;
}

export function selectTaskRun(taskId: string, run: RunRef): void {
	selectedByTask.set(taskId, { kind: run.kind, name: run.name });
	changed();
}

export function useSelectedRun(taskId: string): RunRef | null {
	return useSyncExternalStore(subscribeTaskRuns, () => selectedByTask.get(taskId) ?? null);
}

/** Brings the log forward for a server that started or failed since the last look, unless the user put it away. */
function followServers(taskId: string, runs: readonly Dev3RunView[]): void {
	// Not on screen, or no room for a dock: it stays news until there is.
	if (!taskCanDock(taskId)) return;
	const { view: before, seen } = recall(taskId);
	const live = liveServers(runs);
	const started = live.filter((run) => !seen[run.name] || (seen[run.name].startedAt !== run.startedAt && !run.restarted));
	const failed = live.filter((run) => runFailed(run) && !(seen[run.name]?.failed && seen[run.name].startedAt === run.startedAt));
	const news = failed[failed.length - 1] ?? (before === "hidden" ? undefined : started[started.length - 1]);
	let view = news ? "shown" : before;
	const dock = getTaskDock(taskId);
	// Alone on its side a put-away log still counts as the front tab, but nobody is reading it.
	const inFront = before !== "hidden" && isFrontTab(taskId, OUTPUT_PANEL_ID);
	if (live.length > 0 && view === "shown" && (news || !dock.open.includes(OUTPUT_PANEL_ID))) {
		const selected = selectedByTask.get(taskId);
		// A log being read is never swapped for another one; that of a server that ended is done with.
		const reading = inFront && (selected?.kind === "script" || live.some((run) => run.running && sameRun(run, selected)));
		if (!reading) selectTaskRun(taskId, news ?? live[live.length - 1]);
		if (!bringTaskPanelForward(taskId, OUTPUT_PANEL_ID)) view = "away";
	}
	if (live.length > 0) openTaskPanelBehind(taskId, OUTPUT_PANEL_ID);
	const next = Object.fromEntries(live.map((run) => [run.name, { startedAt: run.startedAt, failed: runFailed(run) }]));
	// A server between the two halves of a restart is not up for a moment: what was seen of it stays.
	const merged = { ...seen, ...next };
	if (view !== before || JSON.stringify(merged) !== JSON.stringify(seen)) remember(taskId, { view, seen: merged });
}

export async function refreshTaskRuns(taskId: string, projectId: string): Promise<void> {
	const request = (lastRequest.get(taskId) ?? 0) + 1;
	lastRequest.set(taskId, request);
	const runs = await api.request.listDev3Runs({ taskId, projectId });
	if (lastRequest.get(taskId) !== request) return;
	if (JSON.stringify(runs) !== JSON.stringify(getTaskRuns(taskId))) {
		runsByTask.set(taskId, runs);
		changed();
	}
	followServers(taskId, runs);
}

/** Watches the runs of the task on screen: one poll, whatever reads them. */
export function useTaskRunsWatch(taskId: string, projectId: string, on: boolean): void {
	useEffect(() => {
		if (!on) return;
		let gone = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const look = async () => {
			if (!document.hidden) await refreshTaskRuns(taskId, projectId).catch(() => {});
			if (!gone) timer = setTimeout(look, POLL_MS);
		};
		void look();
		return () => {
			gone = true;
			clearTimeout(timer);
		};
	}, [taskId, projectId, on]);
}

/** The Hide button: the tab that was in front before comes back, or the side goes away, and this task remembers it. */
export function hideServerLog(taskId: string): void {
	// Still in front here, so its neighbour gets the place and the focus.
	sendTaskPanelBack(taskId, OUTPUT_PANEL_ID);
	remember(taskId, { ...recall(taskId), view: "hidden" });
}

setPutAwayCheck((taskId, panelId) => panelId === OUTPUT_PANEL_ID && recall(taskId).view === "hidden");

onTaskPanelPick((taskId, panelId) => {
	const now = recall(taskId);
	// Only a tab in the log's own panel covers it.
	const covers = now.view === "shown" && taskServerStatus(taskId) && samePanel(taskId, OUTPUT_PANEL_ID)(panelId);
	const view = panelId === OUTPUT_PANEL_ID ? "shown" : covers ? "away" : now.view;
	if (view !== now.view) remember(taskId, { ...now, view });
});

export function resetTaskRunsForTests(): void {
	runsByTask.clear();
	selectedByTask.clear();
	lastRequest.clear();
	unsaved = {};
	views = readAll();
}
