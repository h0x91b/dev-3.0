import { useEffect, useReducer, useRef } from "react";
import { readAttentionBadges, writeAttentionBadges } from "./attention-badge-storage";
import type { DevServerSummary, PortInfo, Project, Task, ResourceUsage } from "../shared/types";
import { keepLoadedDetails, withFinishedDescriptions } from "../shared/finished-task-cards";
import type { SettingsEntryAnchor, SettingsRouteSectionId } from "./settings-registry";
import type { TaskInlineDiffRequest } from "./components/task-inline-diff";

// ---- Routes ----

/**
 * Global Settings route vocabulary. New callers use category ids; legacy
 * section ids remain accepted so existing events and deep links keep working.
 */
export type SettingsSectionId = SettingsRouteSectionId;
export type { LegacySettingsSectionId, SettingsCategoryId } from "./settings-registry";

/** Fired by any surface that wants to jump the user to a Global Settings
 *  section (e.g. clicking a proxy-gated preset in the launch picker). App
 *  listens and navigates to `{ screen: "settings", section }`. Legacy details
 *  are normalized by GlobalSettings using the registry map. */
export const OPEN_SETTINGS_SECTION_EVENT = "dev3:openSettingsSection";

/** One preset a deep-link wants opened and scrolled to on its agent's page in Settings → Agents.
 *  A section alone lands the user on a screen and leaves them to find the row. */
export interface SettingsPresetTarget {
	agentId: string;
	configId: string;
}

/** What the event carries. A bare section id is still the common case; the
 *  object form exists for callers that know exactly which record they mean. */
export type OpenSettingsSectionDetail =
	| SettingsSectionId
	| { section: SettingsSectionId; agent?: string; anchor?: SettingsEntryAnchor; preset?: SettingsPresetTarget };

/** The Agents page itself, with no agent open. */
export const AGENTS_SETTINGS_ROUTE = { screen: "settings", section: "agents" } as const;

/**
 * The diff viewer is a full-bleed surface that replaces the task workspace, so
 * it reads as a page and Back must return to the task. It is NOT a destination
 * (no new `screen`, no breadcrumb, no nav entry) — it rides on the task route
 * as an extra field, which is what puts it on the back/forward stack.
 */
export type Route =
	| { screen: "dashboard" }
	/**
	 * `taskDetailId` opens the board's own task-detail modal on arrival — the
	 * surface a completed/cancelled/todo card opens when clicked. It rides the
	 * board route (no `activeTaskId`) because such a task has no terminal to
	 * select, so the Active Tasks pane would land on nothing.
	 */
	| { screen: "project"; projectId: string; spaceId?: string; activeTaskId?: string; taskView?: boolean; taskDetailId?: string; openUnresolvedComments?: boolean; diff?: TaskInlineDiffRequest }
	| { screen: "project-terminal"; projectId: string }
	| { screen: "task"; projectId: string; spaceId?: string; taskId: string; openUnresolvedComments?: boolean; diff?: TaskInlineDiffRequest }
	| { screen: "project-settings"; projectId: string; tab?: "global" | "project" | "worktree" | "automations"; worktreeTaskId?: string }
	/** `agent` opens that agent's page inside Agents; `settingsLocation` says which page a route shows. */
	| { screen: "settings"; section?: SettingsSectionId; agent?: string; anchor?: SettingsEntryAnchor; preset?: SettingsPresetTarget }
	| { screen: "changelog" }
	| { screen: "stats" }
	| { screen: "sessions"; scopeProjectId?: string }
	| { screen: "library"; scopeProjectId?: string }
	/**
	 * Agent traffic. The id seeds the screen's scope filter with the project the
	 * user came from; it is NOT a location, and the field is deliberately not
	 * called `projectId` — the screen is global, shows every project's traffic,
	 * and several call sites read a bare `"projectId" in route` as "the user is
	 * inside this project", which here would put a project in the breadcrumb and
	 * in the task switcher's scope.
	 *
	 * `focusTaskId`/`focusProjectId` name one endpoint the screen must open with
	 * selected — an arrival from a notification click, which is about one task, not
	 * about the screen. Both halves travel together: an endpoint is a task inside a
	 * project, and the same task id can exist on two boards.
	 */
	| { screen: "agent-traffic"; scopeProjectId?: string; focusTaskId?: string; focusProjectId?: string }
	| { screen: "gauge-demo" }
	| { screen: "viewport-lab" }
	| { screen: "native-pane-layout-lab" };

// ---- State ----

/** Maximum number of entries kept in the navigation history stack. */
export const HISTORY_LIMIT = 15;

/** Max attention reasons kept per task in the hover preview, offer reasons aside; oldest drop off. */
export const MAX_ATTENTION_REASONS = 5;

export interface AppState {
	route: Route;
	routeHistory: Route[];
	historyIndex: number;
	projects: Project[];
	/**
	 * The tasks of the board currently on screen. One project's on a project
	 * board; every member project's on a space board (`route.spaceId`), which is
	 * why `setTasks` replaces one project's slice instead of the whole list.
	 */
	currentProjectTasks: Task[];
	/**
	 * The last fetched task list per project, kept across board switches so a
	 * board seen before renders at once while its refetch runs. Only projects
	 * already fetched have an entry.
	 */
	taskSnapshots: Record<string, Task[]>;
	loading: boolean;
	bellCounts: Map<string, number>;
	/**
	 * Accumulated human-readable reasons per attention badge, set by repeated
	 * `dev3 attention "reason"` calls and by the questions badge (its reason is
	 * worded by the renderer). Keyed by task id, mirrors `bellCounts` lifecycle
	 * (cleared when the badge is cleared). Repeated reasons are kept once and
	 * moved to the newest position; empty reasons add nothing here.
	 */
	bellReasons: Map<string, string[]>;
	/**
	 * The part of a task's badge that came from entering User questions: how many
	 * increments and the worded reason. Taken back off when the task leaves that
	 * column, so a resumed task does not keep saying it waits for an answer.
	 * `beforeMoveOf`: raised while the card could not move yet; it holds as long as the card has this `movedAt`.
	 * Not restored from storage: after a restart no move is on its way.
	 */
	questionBells: Map<string, { count: number; reason: string; beforeMoveOf?: string | null }>;
	/**
	 * The part of a badge raised by a pending completion offer, one reason per bell.
	 * Kept out of storage: the backend replays pending offers on connect.
	 */
	offerBells: Map<string, string[]>;
	taskPorts: Map<string, PortInfo[]>;
	/** Live dev-server state per task, feeding the dev control on the Kanban card. */
	taskDevServers: Map<string, DevServerSummary>;
	taskResourceUsage: Map<string, ResourceUsage>;
	/**
	 * Most-recently-used task ids, newest first. Bumped whenever navigation
	 * lands on a task (full-page or split). Powers the Option+Tab switcher's
	 * order so a quick tap-tap toggles the two most recent tasks. In-memory
	 * only — reset on reload.
	 */
	taskMru: string[];
}

export const initialState: AppState = {
	route: { screen: "dashboard" },
	routeHistory: [{ screen: "dashboard" }],
	historyIndex: 0,
	projects: [],
	currentProjectTasks: [],
	taskSnapshots: {},
	loading: true,
	bellCounts: new Map(),
	bellReasons: new Map(),
	questionBells: new Map(),
	offerBells: new Map(),
	taskPorts: new Map(),
	taskDevServers: new Map(),
	taskResourceUsage: new Map(),
	taskMru: [],
};

/** The task id a route lands on, or null if the route is not a task view. */
export function routeTaskId(route: Route): string | null {
	if (route.screen === "task") return route.taskId;
	if (route.screen === "project" && route.activeTaskId) return route.activeTaskId;
	return null;
}

/** True on the Active Tasks layout (a task picked or not) and on a full-page task. */
export function routeIsTaskView(route: Route): boolean {
	return route.screen === "task" || (route.screen === "project" && (Boolean(route.activeTaskId) || Boolean(route.taskView)));
}

/** The inline-diff request a route carries, or null when the diff is closed. */
export function routeDiffRequest(route: Route): TaskInlineDiffRequest | null {
	if (route.screen === "task") return route.diff ?? null;
	if (route.screen === "project" && route.activeTaskId) return route.diff ?? null;
	return null;
}

/**
 * True when the route shows this task's workspace pane — the terminal and the
 * artifact dock beside it. The inline diff replaces that pane, so it does not count.
 */
export function routeShowsTaskWorkspace(route: Route, taskId: string): boolean {
	return routeTaskId(route) === taskId && routeDiffRequest(route) === null;
}

/**
 * The same route with the diff open. Returns null for routes that cannot hold
 * one (no task in view) so the reducer can ignore a stray open.
 */
export function routeWithDiff(route: Route, request: TaskInlineDiffRequest): Route | null {
	if (route.screen === "task") return { ...route, diff: request };
	if (route.screen === "project" && route.activeTaskId) return { ...route, diff: request };
	return null;
}

/** The same route with the diff closed. */
export function routeWithoutDiff(route: Route): Route {
	if (route.screen === "task" || route.screen === "project") {
		const { diff: _diff, ...rest } = route;
		return rest;
	}
	return route;
}

/** True when two routes are the same task surface, ignoring the diff field. */
function sameTaskLocation(a: Route, b: Route): boolean {
	if (a.screen !== b.screen) return false;
	if (a.screen === "task" && b.screen === "task") return a.projectId === b.projectId && a.taskId === b.taskId;
	if (a.screen === "project" && b.screen === "project") {
		return a.projectId === b.projectId && a.activeTaskId === b.activeTaskId && a.taskView === b.taskView;
	}
	return false;
}

/** The task open-mode preference (`dev3-task-open-mode`); "split" is the default. */
export type TaskOpenMode = "split" | "fullscreen";

/** Read the persisted task open-mode preference; "split" is the default. */
export function getTaskOpenMode(): TaskOpenMode {
	return localStorage.getItem("dev3-task-open-mode") === "fullscreen" ? "fullscreen" : "split";
}

/**
 * The home surface a user lands on after leaving a closed task's view:
 * fullscreen open-mode → the project's Kanban board; split open-mode → the
 * split task view with no task selected. Call sites that already know the user
 * is on the closing task's surface (cancelling its preparation) use this
 * directly; App-level flows that may fire while the user is elsewhere
 * go through routeAfterTaskClosed, which adds the "viewing this task?" gate.
 */
export function taskClosedHomeRoute(projectId: string, openMode: TaskOpenMode): Route {
	return openMode === "fullscreen"
		? { screen: "project", projectId }
		: { screen: "project", projectId, taskView: true };
}

/**
 * Where a "open this task" click lands. An ACTIVE task goes to its workspace in
 * the user's open mode. An ARCHIVED one (completed, cancelled, todo — anything
 * with no terminal) goes to its project's Kanban with the board's detail modal
 * open: the Active Tasks pane has nothing to show for it, which is what made
 * such clicks look like they did nothing.
 */
export function taskOpenRoute(
	taskId: string,
	projectId: string,
	openMode: TaskOpenMode,
	archived: boolean,
): Route {
	if (archived) return { screen: "project", projectId, taskDetailId: taskId };
	return openMode === "fullscreen"
		? { screen: "task", projectId, taskId }
		: { screen: "project", projectId, activeTaskId: taskId };
}

/**
 * Where to land after `taskId` is completed/cancelled and its worktree is
 * destroyed. The destination is driven by the user's *configured* open-mode,
 * not the transient route, so each user lands back on the surface they live in:
 *
 *  - fullscreen open-mode → that project's Kanban board (their home surface)
 *  - split open-mode      → the split task view with the task deselected
 *                           (`{ screen: "project", taskView: true }`, no
 *                           `activeTaskId`) — the "select a task" placeholder pane
 *  - not viewing this task (Kanban, a different task) → null (don't navigate)
 *
 * Why gate on the preference and not the route: a full-page task view
 * (`screen: "task"`) is reached both by fullscreen-mode users *and* by a
 * split-mode user who temporarily "zoomed" a task. Fullscreen users have no
 * split task list, so collapsing to `{ taskView: true }` would dump them into a
 * layout (board columns / task-list sidebar on the left) they never use — they
 * want the board. A split-mode user, even mid-zoom, should return to their
 * split task view, not the bare board. Returning null means the caller should
 * not navigate at all (the completed card simply leaves the board).
 */
export function routeAfterTaskClosed(route: Route, taskId: string, openMode: TaskOpenMode): Route | null {
	const viewingClosingTask =
		(route.screen === "task" && route.taskId === taskId) ||
		(route.screen === "project" && route.activeTaskId === taskId);
	if (!viewingClosingTask) return null;
	return taskClosedHomeRoute(route.projectId, openMode);
}

/**
 * The space a route is being viewed THROUGH, or null when its subject is the
 * project alone. A project can sit in several spaces, so which one the user came
 * through is not derivable — it has to travel with them.
 *
 * A space is not a place: it rides on the route as an extra field, exactly like
 * the inline diff does. Both board and task routes carry one, so opening a task
 * from a space board keeps that space's scope. A space board still resolves to a
 * project (the one the user zoomed out of), so everything reading
 * `projectIdForRoute` keeps getting an id and nothing has to learn about spaces.
 */
export function routeSpaceId(route: Route): string | null {
	if (route.screen === "project" || route.screen === "task") return route.spaceId ?? null;
	return null;
}

/**
 * The space whose members make up the BOARD a route shows, or null for a
 * single-project board. Narrower than {@link routeSpaceId} on purpose: a
 * fullscreen task route carries a space for scope and breadcrumb purposes, but
 * it renders no board, so the task-store branches keyed off this must not treat
 * it as a multi-project one.
 */
function boardSpaceId(route: Route): string | null {
	return route.screen === "project" ? route.spaceId ?? null : null;
}

/**
 * May a task from `projectId` enter the task store as it stands right now?
 *
 * The store holds exactly one board's tasks, so every branch that APPENDS one
 * has to ask — a task created into another project from the picker, the
 * variants a launch spawns for it, a response arriving after the user switched
 * boards. Without this the card lands on the board the user is looking at until
 * the next fetch replaces it.
 *
 * A space board holds several projects and filters its own cards by membership
 * (ProjectView), so there the board decides and the store only has to keep them.
 */
function acceptsTaskFrom(state: AppState, projectId: string): boolean {
	if (boardSpaceId(state.route) !== null) return true;
	const viewingProjectId =
		state.route.screen === "project" || state.route.screen === "task" || state.route.screen === "project-settings"
			? state.route.projectId
			: null;
	return viewingProjectId !== null && projectId === viewingProjectId;
}

/**
 * Identity of the set of tasks a route's board holds. Changing it empties the
 * cached task list, so zooming out to a space refetches instead of rendering the
 * one project's cards as if they were the whole space.
 */
function boardScopeKey(route: Route): string {
	return `${projectIdForRoute(route) ?? ""}|${boardSpaceId(route) ?? ""}`;
}

/**
 * Carry the current space onto a route that opens a task but names no space.
 *
 * Threading `spaceId` through every one of the ~30 call sites that open a task
 * (cards, info panel, sibling popover, variant switcher, task switcher, activity
 * overview, tmux manager, agent traffic…) would lose it at whichever one a future
 * change forgets, and most of those components never see the route. One rule here
 * cannot be forgotten, and Back/Forward keeps working because history stores
 * whole routes.
 *
 * Only task-bearing destinations inherit. A bare board route is left alone: it is
 * what the project switcher navigates to, and there it means "this project's own
 * board", not "the space I was in". The id is not validated here — a space the
 * target project does not belong to is dropped by `spaceScopeProjectIds`.
 */
function inheritSpace(from: Route, to: Route): Route {
	const spaceId = routeSpaceId(from);
	if (!spaceId || routeSpaceId(to) !== null) return to;
	if (to.screen === "task") return { ...to, spaceId };
	if (to.screen === "project" && (to.activeTaskId || to.taskView)) return { ...to, spaceId };
	return to;
}

/** The project id a route lands on, or null for project-less screens (dashboard, settings…). */
export function projectIdForRoute(route: Route): string | null {
	switch (route.screen) {
		case "project":
		case "project-terminal":
		case "task":
		case "project-settings":
			return route.projectId;
		default:
			return null;
	}
}

/** Move `taskId` to the front of the MRU list (newest first); no-op if null. */
function bumpMru(mru: string[], route: Route): string[] {
	const taskId = routeTaskId(route);
	if (!taskId) return mru;
	if (mru[0] === taskId) return mru;
	return [taskId, ...mru.filter((id) => id !== taskId)];
}

// ---- Actions ----

export type AppAction =
	| ({ type: "navigate"; route: Route } & NavigateOptions)
	| { type: "goBack" }
	| { type: "goForward" }
	| { type: "openTaskDiff"; request: TaskInlineDiffRequest }
	| { type: "closeTaskDiff" }
	| { type: "setProjects"; projects: Project[] }
	| { type: "reorderProjects"; projectIds: string[] }
	| { type: "setTasks"; projectId: string; tasks: Task[] }
	| { type: "setFinishedDescriptions"; projectId: string; descriptions: Readonly<Record<string, string>> }
	| { type: "updateTask"; task: Task }
	| { type: "addTask"; task: Task }
	| { type: "removeTask"; taskId: string; projectId?: string }
	| { type: "spawnVariants"; sourceTaskId: string; variants: Task[] }
	| { type: "addAttempts"; sourceTaskId: string; newAttempts: Task[]; updatedSource: Task }
	| { type: "addProject"; project: Project }
	| { type: "removeProject"; projectId: string }
	| { type: "updateProject"; project: Project }
	| { type: "setLoading"; loading: boolean }
	| { type: "addBell"; taskId: string; reason?: string; force?: boolean; source?: "question" | "offer"; beforeMoveOf?: string | null }
	| { type: "clearBell"; taskId: string }
	| { type: "removeBellReason"; taskId: string; reason: string }
	| { type: "removeQuestionBell"; taskId: string }
	| { type: "reconcileRestoredBells"; restored: BellMaps; activeTasks: Task[] }
	| { type: "setPorts"; taskId: string; ports: PortInfo[] }
	| { type: "clearPorts"; taskId: string }
	| { type: "setDevServer"; summary: DevServerSummary }
	| { type: "setResourceUsage"; taskId: string; usage: ResourceUsage }
	| { type: "clearResourceUsage"; taskId: string };

export type BellMaps = Pick<AppState, "bellCounts" | "bellReasons" | "questionBells" | "offerBells">;

function withoutKey<V>(map: Map<string, V>, key: string): Map<string, V> {
	if (!map.has(key)) return map;
	const next = new Map(map);
	next.delete(key);
	return next;
}

function dropBell<T extends BellMaps>(state: T, taskId: string): T {
	if (!state.bellCounts.has(taskId) && !state.bellReasons.has(taskId) && !state.questionBells.has(taskId) && !state.offerBells.has(taskId)) return state;
	return {
		...state,
		bellCounts: withoutKey(state.bellCounts, taskId),
		bellReasons: withoutKey(state.bellReasons, taskId),
		questionBells: withoutKey(state.questionBells, taskId),
		offerBells: withoutKey(state.offerBells, taskId),
	};
}

/**
 * Clear the attention badge (count + reason) for whichever task the given route
 * is now focused on. Returns the same map references untouched when there is
 * nothing to clear, so callers can spread them without forcing a re-render.
 */
function clearBellForRoute(state: BellMaps, route: Route): BellMaps {
	let focusedTaskId: string | null = null;
	if (route.screen === "task") focusedTaskId = route.taskId;
	else if (route.screen === "project" && route.activeTaskId) focusedTaskId = route.activeTaskId;

	return focusedTaskId ? dropBell(state, focusedTaskId) : state;
}

/** Take the User questions share of a badge back off a task that left that column. */
function dropQuestionBell(state: AppState, task: Task): AppState {
	const share = state.questionBells.get(task.id);
	if (!share || task.status === "user-questions") return state;
	if (share.beforeMoveOf !== undefined && share.beforeMoveOf === (task.movedAt ?? null)) return state;
	return removeQuestionBell(state, task.id);
}

function removeQuestionBell(state: AppState, taskId: string): AppState {
	const share = state.questionBells.get(taskId);
	if (!share) return state;
	const bellCounts = new Map(state.bellCounts);
	const remaining = (bellCounts.get(taskId) ?? 0) - share.count;
	if (remaining > 0) bellCounts.set(taskId, remaining);
	else bellCounts.delete(taskId);
	const bellReasons = new Map(state.bellReasons);
	const reasons = (bellReasons.get(taskId) ?? []).filter((reason) => reason !== share.reason);
	if (reasons.length > 0) bellReasons.set(taskId, reasons);
	else bellReasons.delete(taskId);
	return { ...state, bellCounts, bellReasons, questionBells: withoutKey(state.questionBells, taskId) };
}

function normalizeProjectPath(path: string): string {
	return path.replace(/\/+$/, "");
}

/** `inheritSpace: false` marks a project SWITCH: it lands on that project alone, never on the space board left behind. */
export interface NavigateOptions {
	inheritSpace?: boolean;
	/** Overwrite the current entry, so Back skips a screen the user just closed. */
	replace?: boolean;
}

function sameRoute(a: Route, b: Route): boolean {
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	return [...keys].every((key) => (a as Record<string, unknown>)[key] === (b as Record<string, unknown>)[key]);
}

/** Push `route` onto the history stack, truncating any forward entries. */
function pushRoute(state: AppState, requested: Route, inherit = true, replace = false): AppState {
	// Inheritance happens here and not in stepHistory/replaceRoute: Back and
	// Forward must replay stored routes verbatim, or the stack stops matching
	// where the user has been.
	const route = inherit ? inheritSpace(state.route, requested) : requested;
	const previous = state.routeHistory[state.historyIndex - 1];
	// Replacing with the entry right before it collapses onto that entry instead of doubling it.
	if (replace && previous && sameRoute(previous, route)) return stepHistory({ ...state, routeHistory: state.routeHistory.slice(0, state.historyIndex) }, state.historyIndex - 1);
	const { bellCounts, bellReasons, questionBells, offerBells } = clearBellForRoute(state, route);
	// Truncate any forward history beyond the current index, then push
	const base = state.routeHistory.slice(0, replace ? state.historyIndex : state.historyIndex + 1);
	base.push(route);
	// Trim oldest entries if over the limit
	const routeHistory = base.length > HISTORY_LIMIT ? base.slice(base.length - HISTORY_LIMIT) : base;
	return {
		...state,
		route,
		routeHistory,
		historyIndex: routeHistory.length - 1,
		bellCounts,
		bellReasons,
		questionBells,
		offerBells,
		taskMru: bumpMru(state.taskMru, route),
		currentProjectTasks: boardScopeKey(state.route) === boardScopeKey(route) ? state.currentProjectTasks : [],
	};
}

/** Overwrite the current history entry instead of stacking a new one. */
function replaceRoute(state: AppState, route: Route): AppState {
	const routeHistory = state.routeHistory.slice();
	routeHistory[state.historyIndex] = route;
	return { ...state, route, routeHistory };
}

/** Move to an existing history entry (Back / Forward). */
function stepHistory(state: AppState, newIndex: number): AppState {
	if (newIndex < 0 || newIndex >= state.routeHistory.length) return state;
	const route = state.routeHistory[newIndex];
	const { bellCounts, bellReasons, questionBells, offerBells } = clearBellForRoute(state, route);
	return {
		...state,
		route,
		historyIndex: newIndex,
		bellCounts,
		bellReasons,
		questionBells,
		offerBells,
		taskMru: bumpMru(state.taskMru, route),
		currentProjectTasks:
			boardScopeKey(state.route) === boardScopeKey(route) ? state.currentProjectTasks : [],
	};
}

/** Upsert `tasks` into the snapshots that already exist for their projects. */
function upsertIntoSnapshots(snapshots: Record<string, Task[]>, tasks: Task[]): Record<string, Task[]> {
	let next = snapshots;
	for (const task of tasks) {
		const list = next[task.projectId];
		if (!list) continue;
		const index = list.findIndex((t) => t.id === task.id);
		if (list[index] === task) continue;
		const updated = index === -1 ? [...list, task] : list.map((t, i) => (i === index ? task : t));
		if (next === snapshots) next = { ...snapshots };
		next[task.projectId] = updated;
	}
	return next;
}

/** Drop task ids from one project's snapshot, or from every snapshot when `projectId` is null. */
function dropFromSnapshots(
	snapshots: Record<string, Task[]>,
	taskIds: Set<string>,
	projectId: string | null,
): Record<string, Task[]> {
	let next = snapshots;
	for (const [id, list] of Object.entries(snapshots)) {
		if (projectId !== null && id !== projectId) continue;
		if (!list.some((t) => taskIds.has(t.id))) continue;
		if (next === snapshots) next = { ...snapshots };
		next[id] = list.filter((t) => !taskIds.has(t.id));
	}
	return next;
}

/** Keeps `taskSnapshots` in step with the actions that change tasks; board scope does not apply here. */
function reduceSnapshots(snapshots: Record<string, Task[]>, action: AppAction): Record<string, Task[]> {
	switch (action.type) {
		case "setTasks":
			return { ...snapshots, [action.projectId]: action.tasks };
		case "setFinishedDescriptions": {
			const list = snapshots[action.projectId];
			return list ? { ...snapshots, [action.projectId]: withFinishedDescriptions(list, action.projectId, action.descriptions) } : snapshots;
		}
		case "updateTask": {
			let next = snapshots;
			for (const [projectId, list] of Object.entries(snapshots)) {
				if (projectId !== action.task.projectId && list.some((t) => t.id === action.task.id)) {
					next = dropFromSnapshots(next, new Set([action.task.id]), projectId);
				}
			}
			return upsertIntoSnapshots(next, [action.task]);
		}
		case "addTask":
			return upsertIntoSnapshots(snapshots, [action.task]);
		case "removeTask":
			return dropFromSnapshots(snapshots, new Set([action.taskId]), action.projectId ?? null);
		case "spawnVariants": {
			const ids = new Set([action.sourceTaskId, ...action.variants.map((v) => v.id)]);
			const projectIds = new Set(action.variants.map((v) => v.projectId));
			let next = snapshots;
			for (const projectId of projectIds) next = dropFromSnapshots(next, ids, projectId);
			return upsertIntoSnapshots(next, action.variants);
		}
		case "addAttempts": {
			const attemptIds = new Set(action.newAttempts.map((v) => v.id));
			const projectIds = new Set([action.updatedSource.projectId, ...action.newAttempts.map((v) => v.projectId)]);
			let next = snapshots;
			for (const projectId of projectIds) {
				const list = snapshots[projectId];
				const attempts = action.newAttempts.filter((v) => v.projectId === projectId);
				if (!list || (attempts.length === 0 && !list.some((t) => t.id === action.sourceTaskId || attemptIds.has(t.id)))) continue;
				const kept = list
					.filter((t) => !attemptIds.has(t.id))
					.map((t) => (t.id === action.sourceTaskId ? action.updatedSource : t));
				if (next === snapshots) next = { ...snapshots };
				next[projectId] = [...kept, ...attempts];
			}
			return next;
		}
		case "removeProject": {
			if (!(action.projectId in snapshots)) return snapshots;
			const { [action.projectId]: _removed, ...rest } = snapshots;
			return rest;
		}
		default:
			return snapshots;
	}
}

export function reducer(state: AppState, incoming: AppAction): AppState {
	const action: AppAction = incoming.type === "setTasks"
		? { ...incoming, tasks: keepLoadedDetails(state.taskSnapshots[incoming.projectId], incoming.tasks) }
		: incoming;
	const taskSnapshots = reduceSnapshots(state.taskSnapshots, action);
	return reduceBoard(taskSnapshots === state.taskSnapshots ? state : { ...state, taskSnapshots }, action);
}

function reduceBoard(state: AppState, action: AppAction): AppState {
	switch (action.type) {
		case "navigate":
			return pushRoute(state, action.route, action.inheritSpace !== false, action.replace === true);
		case "goBack":
			return stepHistory(state, state.historyIndex - 1);
		case "goForward":
			return stepHistory(state, state.historyIndex + 1);
		case "openTaskDiff": {
			const route = routeWithDiff(state.route, action.request);
			if (!route) return state;
			// Re-opening while already in the diff (a PR deep link, a different
			// focus file) retargets the current entry — it must not stack a second
			// diff step that Back would then have to walk through twice.
			if (routeDiffRequest(state.route)) return replaceRoute(state, route);
			return pushRoute(state, route);
		}
		case "closeTaskDiff": {
			if (!routeDiffRequest(state.route)) return state;
			const previous = state.routeHistory[state.historyIndex - 1];
			// Closing is the same movement as Back when the diff was opened from
			// this very task: step back so Forward still returns to the diff.
			if (previous && sameTaskLocation(previous, state.route)) return stepHistory(state, state.historyIndex - 1);
			return replaceRoute(state, routeWithoutDiff(state.route));
		}
		case "setProjects":
			return { ...state, projects: action.projects };
		case "reorderProjects": {
			const byId = new Map(state.projects.map((project) => [project.id, project]));
			const seen = new Set<string>();
			const reordered: Project[] = [];
			for (const projectId of action.projectIds) {
				const project = byId.get(projectId);
				if (!project || seen.has(project.id)) continue;
				reordered.push(project);
				seen.add(project.id);
			}
			for (const project of state.projects) {
				if (!seen.has(project.id)) reordered.push(project);
			}
			return { ...state, projects: reordered };
		}
		case "setTasks": {
			// Task fetches are asynchronous. Ignore a response that belongs to a
			// project the user has already left instead of repopulating the new
			// project's board with stale cards. A space board holds several
			// projects, so there it is the space, not one id, that bounds the scope.
			const inScope = boardSpaceId(state.route) !== null
				? true
				: projectIdForRoute(state.route) === action.projectId;
			if (!inScope) return state;
			// Only this project's slice is replaced: a space board merges one fetch
			// per member project, and a project board holds nothing else anyway.
			const others = state.currentProjectTasks.filter((task) => task.projectId !== action.projectId);
			return { ...state, currentProjectTasks: others.length > 0 ? [...others, ...action.tasks] : action.tasks };
		}
		case "setFinishedDescriptions":
			return { ...state, currentProjectTasks: withFinishedDescriptions(state.currentProjectTasks, action.projectId, action.descriptions) };
		case "updateTask": {
			const next = dropQuestionBell(state, action.task);
			const exists = next.currentProjectTasks.some((t) => t.id === action.task.id);
			if (exists) {
				return {
					...next,
					currentProjectTasks: next.currentProjectTasks.map((t) =>
						t.id === action.task.id ? action.task : t,
					),
				};
			}
			// New task (e.g. created via CLI) — add only if this board holds it.
			if (!acceptsTaskFrom(next, action.task.projectId)) return next;
			return {
				...next,
				currentProjectTasks: [...next.currentProjectTasks, action.task],
			};
		}
		case "addTask":
			if (state.currentProjectTasks.some((t) => t.id === action.task.id))
				return state;
			if (!acceptsTaskFrom(state, action.task.projectId)) return state;
			return {
				...state,
				currentProjectTasks: [...state.currentProjectTasks, action.task],
			};
		case "removeTask":
			// When scoped to a project (cross-project move sync), only clear the card
			// if that project's board is the one currently shown — otherwise a
			// `taskRemoved` for the SOURCE project would also strip the freshly-added
			// card from a window viewing the TARGET (same task id). Unscoped removals
			// (local delete) always filter, preserving prior behavior.
			if (action.projectId && boardSpaceId(state.route) === null && projectIdForRoute(state.route) !== action.projectId) return state;
			return {
				...state,
				currentProjectTasks: state.currentProjectTasks.filter(
					(t) => t.id !== action.taskId,
				),
			};
		case "spawnVariants": {
			// Collect variant IDs to filter out any duplicates already added
			// by a concurrent pushMessage("taskUpdated") race
			const variantIds = new Set(action.variants.map((v) => v.id));
			// Launching a task that belongs to another project must not put its
			// variants on the board in view (create-in-B-then-Launch-from-A).
			const variants = action.variants.filter((v) => acceptsTaskFrom(state, v.projectId));
			const kept = state.currentProjectTasks.filter(
				(t) => t.id !== action.sourceTaskId && !variantIds.has(t.id),
			);
			if (variants.length === 0 && kept.length === state.currentProjectTasks.length) return state;
			return { ...state, currentProjectTasks: [...kept, ...variants] };
		}
		case "addAttempts": {
			const attemptIds = new Set(action.newAttempts.map((v) => v.id));
			const attempts = action.newAttempts.filter((v) => acceptsTaskFrom(state, v.projectId));
			const onBoard = state.currentProjectTasks.some((t) => t.id === action.sourceTaskId || attemptIds.has(t.id));
			if (attempts.length === 0 && !onBoard) return state;
			const kept = state.currentProjectTasks
				.filter((t) => !attemptIds.has(t.id))
				.map((t) => t.id === action.sourceTaskId ? action.updatedSource : t);
			return { ...state, currentProjectTasks: [...kept, ...attempts] };
		}
		case "addProject": {
			const normalizedPath = normalizeProjectPath(action.project.path);
			const existingIndex = state.projects.findIndex((project) =>
				project.id === action.project.id ||
				normalizeProjectPath(project.path) === normalizedPath,
			);
			if (existingIndex === -1) {
				return { ...state, projects: [...state.projects, action.project] };
			}
			return {
				...state,
				projects: state.projects.map((project, index) =>
					index === existingIndex ? action.project : project,
				),
			};
		}
		case "removeProject":
			return {
				...state,
				projects: state.projects.filter((p) => p.id !== action.projectId),
			};
		case "updateProject":
			return {
				...state,
				projects: state.projects.map((p) =>
					p.id === action.project.id ? action.project : p,
				),
			};
		case "setLoading":
			return { ...state, loading: action.loading };
		case "addBell": {
			// Don't add bell if user is already viewing this task's terminal
			if (!action.force &&
				state.route.screen === "task" &&
				state.route.taskId === action.taskId
			) {
				return state;
			}
			// Also suppress bell when viewing task in split view
			if (!action.force &&
				state.route.screen === "project" &&
				state.route.activeTaskId === action.taskId
			) {
				return state;
			}
			const bellCounts = new Map(state.bellCounts);
			bellCounts.set(action.taskId, (bellCounts.get(action.taskId) ?? 0) + 1);
			// Only some badges carry a reason (`dev3 attention`, entering User questions).
			const trimmed = action.reason?.trim();
			const questionBells = action.source === "question" && trimmed
				? new Map(state.questionBells).set(action.taskId, {
					count: (state.questionBells.get(action.taskId)?.count ?? 0) + 1,
					reason: trimmed,
					...(action.beforeMoveOf !== undefined ? { beforeMoveOf: action.beforeMoveOf } : {}),
				})
				: state.questionBells;
			const offerBells = action.source === "offer" && trimmed
				? new Map(state.offerBells).set(action.taskId, [...(state.offerBells.get(action.taskId) ?? []), trimmed])
				: state.offerBells;
			if (!trimmed) {
				return { ...state, bellCounts };
			}
			const bellReasons = new Map(state.bellReasons);
			// Unique, a repeat moves to newest. The cap covers non-offer reasons only:
			// offer ones are never stored, so they must not evict a stored one.
			const reasons = [...(bellReasons.get(action.taskId) ?? []).filter((reason) => reason !== trimmed), trimmed];
			const offered = offerBells.get(action.taskId) ?? [];
			const evicted = new Set(reasons.filter((reason) => !offered.includes(reason)).slice(0, -MAX_ATTENTION_REASONS));
			bellReasons.set(action.taskId, reasons.filter((reason) => !evicted.has(reason)));
			return { ...state, bellCounts, bellReasons, questionBells, offerBells };
		}
		case "clearBell":
			return dropBell(state, action.taskId);
		case "removeQuestionBell":
			return removeQuestionBell(state, action.taskId);
		case "removeBellReason": {
			// Withdraws one bell whose cause went away (an offer answered on another
			// client), leaving every other bell on the task ringing.
			const trimmed = action.reason.trim();
			const reasons = state.bellReasons.get(action.taskId) ?? [];
			const offered = state.offerBells.get(action.taskId) ?? [];
			const at = offered.indexOf(trimmed);
			if (!reasons.includes(trimmed) && at < 0) return state;
			const left = offered.filter((_, index) => index !== at);
			const bellReasons = new Map(state.bellReasons);
			// Another offer with the same text may still be up: its reason stays.
			const rest = left.includes(trimmed) ? reasons : reasons.filter((reason) => reason !== trimmed);
			if (rest.length > 0) bellReasons.set(action.taskId, rest);
			else bellReasons.delete(action.taskId);
			const bellCounts = new Map(state.bellCounts);
			const count = (bellCounts.get(action.taskId) ?? 1) - 1;
			if (count > 0) bellCounts.set(action.taskId, count);
			else bellCounts.delete(action.taskId);
			if (at < 0) return { ...state, bellCounts, bellReasons };
			const offerBells = left.length > 0
				? new Map(state.offerBells).set(action.taskId, left)
				: withoutKey(state.offerBells, action.taskId);
			return { ...state, bellCounts, bellReasons, offerBells };
		}
		case "reconcileRestoredBells": {
			const active = new Map(action.activeTasks.map((task) => [task.id, task]));
			const { restored } = action;
			return [...restored.bellCounts.keys()].reduce((next, taskId) => {
				// Cleared or raised since the restore: newer than this answer. A reasonless entry has no
				// reference of its own, so any change to the counts skips it (`state`: before these drops).
				const bare = !restored.bellReasons.has(taskId) && !restored.questionBells.has(taskId) && !restored.offerBells.has(taskId);
				const untouched = (!bare || state.bellCounts === restored.bellCounts)
					&& next.bellCounts.get(taskId) === restored.bellCounts.get(taskId)
					&& next.bellReasons.get(taskId) === restored.bellReasons.get(taskId)
					&& next.questionBells.get(taskId) === restored.questionBells.get(taskId)
					&& next.offerBells.get(taskId) === restored.offerBells.get(taskId);
				if (!untouched) return next;
				const task = active.get(taskId);
				return task ? dropQuestionBell(next, task) : dropBell(next, taskId);
			}, state);
		}
		case "setPorts": {
			const taskPorts = new Map(state.taskPorts);
			if (action.ports.length === 0) {
				taskPorts.delete(action.taskId);
			} else {
				taskPorts.set(action.taskId, action.ports);
			}
			return { ...state, taskPorts };
		}
		case "setDevServer": {
			const { summary } = action;
			const taskDevServers = new Map(state.taskDevServers);
			// A task with no dev script has nothing to show and nothing to act on —
			// keeping an entry would only make the card ask about it every render.
			if (!summary.hasDevScript) taskDevServers.delete(summary.taskId);
			else taskDevServers.set(summary.taskId, summary);
			return { ...state, taskDevServers };
		}
		case "clearPorts": {
			if (!state.taskPorts.has(action.taskId)) return state;
			const taskPorts = new Map(state.taskPorts);
			taskPorts.delete(action.taskId);
			return { ...state, taskPorts };
		}
		case "setResourceUsage": {
			// Zero memory: nothing of the task runs.
			if (action.usage.rss === 0) return { ...state, taskResourceUsage: withoutKey(state.taskResourceUsage, action.taskId) };
			const taskResourceUsage = new Map(state.taskResourceUsage);
			taskResourceUsage.set(action.taskId, action.usage);
			return { ...state, taskResourceUsage };
		}
		case "clearResourceUsage": {
			if (!state.taskResourceUsage.has(action.taskId)) return state;
			const taskResourceUsage = new Map(state.taskResourceUsage);
			taskResourceUsage.delete(action.taskId);
			return { ...state, taskResourceUsage };
		}
		default:
			return state;
	}
}

export function canGoBack(state: AppState): boolean {
	return state.historyIndex > 0;
}

export function canGoForward(state: AppState): boolean {
	return state.historyIndex < state.routeHistory.length - 1;
}

export function useAppState() {
	const store = useReducer(reducer, initialState, (state) => ({ ...state, ...readAttentionBadges(MAX_ATTENTION_REASONS) }));
	const { bellCounts, bellReasons, questionBells, offerBells } = store[0];
	// What this window last saved, at first the maps it started with: only what differs is written.
	const baseline = useRef<BellMaps>(store[0]);
	useEffect(() => {
		const current = { bellCounts, bellReasons, questionBells, offerBells };
		if (writeAttentionBadges(current, baseline.current)) baseline.current = current;
	}, [bellCounts, bellReasons, questionBells, offerBells]);
	return store;
}
