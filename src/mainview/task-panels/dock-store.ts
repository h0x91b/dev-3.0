import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useSyncExternalStore } from "react";

/**
 * One task's dock: which panels are open (in opening order) and which tab is in front.
 * A `floating` panel is open but not in the dock: it has no tab and draws itself as a
 * lightbox (the artifact viewer under the popup preference, or opened from a paneless surface).
 */
export interface TaskDockState {
	open: readonly string[];
	active: string | null;
	floating: readonly string[];
}

/**
 * A task's seat: the pane that shows its workspace. `element` is the dock body
 * when the pane has room for a dock; `null` while it shows the task without one
 * (narrow viewport, immersive). No seat at all = the task is not on screen.
 */
interface Seat {
	owner: object;
	element: HTMLElement | null;
	/** The pane has room for a dock, even while no panel is open in it. */
	dockable: boolean;
	/** The dock is a drawer over a narrow pane: it shows only while opened, whatever Hide says. */
	drawer: boolean;
	/** A wide dock's own column for one panel (Session), beside the tab in front. */
	pinned: { panelId: string; element: HTMLElement } | null;
}

export interface SeatOptions {
	dockable?: boolean;
	drawer?: boolean;
	pinned?: Seat["pinned"];
}

const ACTIVE_KEY = "dev3-task-dock-active";
const HIDDEN_KEY = "dev3-task-dock-hidden";
const SIDE_KEY = "dev3-task-dock-side";
const MAX_REMEMBERED = 200;
const EMPTY: TaskDockState = { open: [], active: null, floating: [] };

const docks = new Map<string, TaskDockState>();
const seats = new Map<string, Seat>();
const listeners = new Set<() => void>();
let docksSnapshot: ReadonlyMap<string, TaskDockState> = new Map();
let seatsVersion = 0;
const hiddenTaskIds = readHiddenTaskIds();
let side = readSide();
/** Tasks whose drawer is open. Never stored: a narrow pane starts with the chat at full width. */
const openDrawers = new Set<string>();
/** Tasks whose closed drawer got a panel brought to the front without the user asking (an agent's artifact). */
const unseenDrawers = new Set<string>();

/** Owner task ids with a hidden dock, newest last. Anything else stored there hides nothing. */
function readHiddenTaskIds(): Set<string> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
		return new Set(Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : []);
	} catch {
		return new Set();
	}
}

function readSide(): TaskDockSide {
	try {
		return localStorage.getItem(SIDE_KEY) === "left" ? "left" : "right";
	} catch {
		return "right";
	}
}

function readRemembered(): Record<string, string> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(ACTIVE_KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
	} catch {
		return {};
	}
}

/** The tab each task had in front before the one it has now. */
const frontBefore = new Map<string, string>();
const pickListeners = new Set<(taskId: string, panelId: string) => void>();

/** Calls back when the user brings a tab to the front themselves. */
export function onTaskPanelPick(listener: (taskId: string, panelId: string) => void): void {
	pickListeners.add(listener);
}

function picked(taskId: string, panelId: string): void {
	const front = getTaskDock(taskId).active;
	if (front && front !== panelId) frontBefore.set(taskId, front);
	for (const listener of pickListeners) listener(taskId, panelId);
}

/** The user's last tab pick per task, newest last, capped so it cannot grow forever. */
function remember(taskId: string, panelId: string): void {
	const remembered = readRemembered();
	delete remembered[taskId];
	remembered[taskId] = panelId;
	const ids = Object.keys(remembered);
	for (const stale of ids.slice(0, Math.max(0, ids.length - MAX_REMEMBERED))) delete remembered[stale];
	try {
		localStorage.setItem(ACTIVE_KEY, JSON.stringify(remembered));
	} catch { /* storage full or blocked: the pick only lasts this session */ }
}

function changed(): void {
	docksSnapshot = new Map(docks);
	for (const listener of listeners) listener();
}

function setDock(taskId: string, next: TaskDockState): void {
	if (next.open.length === 0) docks.delete(taskId);
	else docks.set(taskId, next);
	changed();
}

export function getTaskDock(taskId: string): TaskDockState {
	return docks.get(taskId) ?? EMPTY;
}

/**
 * The tab that is really in front among `available` (the open panels that are registered
 * and not dropped): the stored front tab if it is there, else the user's last pick, else
 * the newest. Keeps a selected, Tab-reachable tab when the stored one went away.
 */
export function resolveActiveTab(taskId: string, available: readonly string[], active: string | null): string | null {
	if (active !== null && available.includes(active)) return active;
	const remembered = readRemembered()[taskId];
	if (remembered && available.includes(remembered)) return remembered;
	return available[available.length - 1] ?? null;
}

/** Every task that has an open panel. The same map until something changes. */
export function getTaskDocks(): ReadonlyMap<string, TaskDockState> {
	return docksSnapshot;
}

/**
 * Opens a panel's tab for a task. `activate` brings it to the front; otherwise it
 * goes in front only when the user last picked it here, or nothing else is open.
 * `reveal`: the user asked for it. Only that opens a drawer over the chat; anything
 * else (an agent's artifact) marks the drawer's Show rail instead. It also counts as
 * the user's pick, unless `remember` is false (a tab gone after a reload).
 * `front`: a newly opened panel goes in front unless the user's pick is already there.
 */
export function openTaskPanel(taskId: string, panelId: string, { activate = true, floating = false, reveal = false, remember: keep = true, front = false }: { activate?: boolean; floating?: boolean; reveal?: boolean; remember?: boolean; front?: boolean } = {}): void {
	// Bringing a panel to the front is asking to see it: a hidden dock shows again.
	if (activate && !floating) {
		if (!isTaskDockDrawer(taskId)) setTaskDockHidden(taskId, false);
		else if (reveal) setTaskDockDrawerOpen(taskId, true);
		else if (!openDrawers.has(taskId)) markDrawerUnseen(taskId);
	}
	if (reveal && keep && !floating) remember(taskId, panelId);
	if (reveal && !floating) picked(taskId, panelId);
	const dock = getTaskDock(taskId);
	const open = dock.open.includes(panelId) ? dock.open : [...dock.open, panelId];
	const takesFront = front && open !== dock.open && !dock.open.includes(readRemembered()[taskId] ?? "");
	const wasFloating = dock.floating.includes(panelId);
	const floats = floating === wasFloating ? dock.floating : floating ? [...dock.floating, panelId] : dock.floating.filter((id) => id !== panelId);
	let active = dock.active;
	if (floating) {
		if (active === panelId) active = null;
	} else if (activate || takesFront || active === null || readRemembered()[taskId] === panelId) {
		active = panelId;
	}
	if (open === dock.open && active === dock.active && floats === dock.floating) return;
	setDock(taskId, { open, active, floating: floats });
}

/**
 * Puts a panel in front without the user asking: a hidden dock or a closed drawer stays shut, and the user's own pick
 * is kept. False when the user is working inside the panel it would cover; nothing changes then.
 */
export function bringTaskPanelForward(taskId: string, panelId: string): boolean {
	const dock = getTaskDock(taskId);
	if (dock.active === panelId && dock.open.includes(panelId)) return true;
	if (focusedDockBody() === taskId) return false;
	if (dock.active) frontBefore.set(taskId, dock.active);
	setDock(taskId, { open: dock.open.includes(panelId) ? dock.open : [...dock.open, panelId], active: panelId, floating: dock.floating.filter((id) => id !== panelId) });
	return true;
}

/** Opens a panel's tab without the user asking, behind the one on screen, whatever they picked last. */
export function openTaskPanelBehind(taskId: string, panelId: string): void {
	const dock = getTaskDock(taskId);
	if (dock.open.includes(panelId)) return;
	// The stored front can be the pinned panel, which has its own column; the new tab must not win over the one on screen.
	const pinned = getTaskDockPinnedSeat(taskId)?.panelId;
	const active = resolveActiveTab(taskId, dockedPanelIds(dock).filter((id) => id !== pinned), dock.active);
	setDock(taskId, { ...dock, open: [...dock.open, panelId], active: active ?? panelId });
}

/** Takes a panel out of the front: the tab it covered comes back, else the user's last pick, else the first one open. */
export function sendTaskPanelBack(taskId: string, panelId: string): void {
	const dock = getTaskDock(taskId);
	const pinned = seats.get(taskId)?.pinned?.panelId;
	const others = dockedPanelIds(dock).filter((id) => id !== panelId && id !== pinned);
	const next = [frontBefore.get(taskId), readRemembered()[taskId]].find((id) => id && others.includes(id)) ?? others[0];
	if (!next || dock.active !== panelId) return;
	if (readRemembered()[taskId] === panelId) remember(taskId, next);
	if (focusIsInDock()) pendingFocus = { target: "tab", taskId, panelId: next };
	setDock(taskId, { ...dock, active: next });
}

/** The open panels that sit in the dock as tabs: every open one that is not floating. */
export function dockedPanelIds(dock: TaskDockState): readonly string[] {
	return dock.floating.length === 0 ? dock.open : dock.open.filter((id) => !dock.floating.includes(id));
}

export function closeTaskPanel(taskId: string, panelId: string): void {
	const dock = getTaskDock(taskId);
	if (!dock.open.includes(panelId)) return;
	const open = dock.open.filter((id) => id !== panelId);
	const floating = dock.floating.filter((id) => id !== panelId);
	let active = dock.active;
	if (active === panelId) active = resolveActiveTab(taskId, open.filter((id) => !floating.includes(id)), null);
	setDock(taskId, { open, active, floating });
}

/** Swaps one open panel for another in place: same position, same front and floating state. */
export function replaceTaskPanel(taskId: string, from: string, to: string): void {
	const dock = getTaskDock(taskId);
	if (!dock.open.includes(from) || dock.open.includes(to)) return;
	const swap = (id: string) => (id === from ? to : id);
	// The tab and its panel remount under the new id; focus inside either would drop to the page.
	if (focusIsOnPanel(taskId, from, dock.active)) pendingFocus = { target: "tab", taskId, panelId: to };
	setDock(taskId, { open: dock.open.map(swap), active: dock.active === from ? to : dock.active, floating: dock.floating.map(swap) });
}

/** The user picked a tab: it goes in front and, unless `remember` is false (a tab gone after a reload), is remembered for this task. */
export function activateTaskPanel(taskId: string, panelId: string, { remember: keep = true }: { remember?: boolean } = {}): void {
	const dock = getTaskDock(taskId);
	if (!dock.open.includes(panelId) || dock.floating.includes(panelId)) return;
	if (keep) remember(taskId, panelId);
	picked(taskId, panelId);
	if (dock.active !== panelId) setDock(taskId, { ...dock, active: panelId });
}

/**
 * The user's choice to hide the dock (⌘\), one per task, shared by its chats. A hidden dock
 * keeps its tabs and panels; they wait offscreen until it shows again.
 */
export function isTaskDockHidden(taskId: string): boolean {
	return hiddenTaskIds.has(harnessOwnerTaskId(taskId));
}

/** Marks the dock, its resize handle and the Show button: focus inside them moves with a hide or show. */
export const DOCK_REGION_ATTR = "data-task-dock-region";

type DockFocus = { target: "show" } | { target: "tab"; taskId?: string; panelId?: string };
let pendingFocus: DockFocus | null = null;

function focusIsInDock(): boolean {
	const el = typeof document === "undefined" ? null : document.activeElement;
	return !!el?.closest?.(`[${DOCK_REGION_ATTR}]`);
}

/** Marks the task dock's panel body; its value is the task id. */
export const DOCK_BODY_ATTR = "data-task-dock-body";

export function tabDomId(taskId: string, panelId: string): string {
	return `task-dock-tab-${taskId}-${panelId.replace(/[^\w-]/g, "_")}`;
}

/** The task whose dock body holds the focus. */
function focusedDockBody(): string | null {
	const el = typeof document === "undefined" ? null : document.activeElement;
	return el?.closest?.(`[${DOCK_BODY_ATTR}]`)?.getAttribute(DOCK_BODY_ATTR) ?? null;
}

/** Focus is on the panel's tab, or inside its body while it is the one in front. */
function focusIsOnPanel(taskId: string, panelId: string, active: string | null): boolean {
	const el = typeof document === "undefined" ? null : document.activeElement;
	const tab = el?.closest?.('[role="tab"]');
	if (tab) return tab.id === tabDomId(taskId, panelId);
	return active === panelId && focusedDockBody() === taskId;
}

/**
 * `moveFocus`: the dock's own controls pass true; otherwise focus moves only when it is inside the
 * dock of a task on screen, which hiding would strand offscreen. Focus elsewhere stays put.
 */
export function setTaskDockHidden(taskId: string, next: boolean, { moveFocus }: { moveFocus?: boolean } = {}): void {
	const owner = harnessOwnerTaskId(taskId);
	if (hiddenTaskIds.has(owner) === next) return;
	if (moveFocus ?? (seats.has(taskId) && focusIsInDock())) pendingFocus = next ? { target: "show" } : { target: "tab" };
	// Re-read, so this write keeps another window's choices for other tasks.
	const stored = readHiddenTaskIds();
	for (const set of [hiddenTaskIds, stored]) {
		if (next) set.add(owner);
		else set.delete(owner);
	}
	try {
		if (stored.size > 0) localStorage.setItem(HIDDEN_KEY, JSON.stringify([...stored].slice(-MAX_REMEMBERED)));
		else localStorage.removeItem(HIDDEN_KEY);
	} catch { /* storage blocked: the choice only lasts this session */ }
	seatsVersion++;
	for (const listener of listeners) listener();
}

export type TaskDockSide = "left" | "right";

/** The side of the pane the dock stands on, one choice for every task. */
export function getTaskDockSide(): TaskDockSide {
	return side;
}

export function setTaskDockSide(next: TaskDockSide): void {
	if (side === next) return;
	side = next;
	try {
		if (next === "left") localStorage.setItem(SIDE_KEY, next);
		else localStorage.removeItem(SIDE_KEY);
	} catch { /* storage blocked: the choice only lasts this session */ }
	for (const listener of listeners) listener();
}

export function useTaskDockSide(): TaskDockSide {
	return useSyncExternalStore(subscribeTaskDocks, getTaskDockSide);
}

/** The icon of a control that opens something as a tab: the panel on the dock's side. */
export function useDockTabIcon() {
	return useTaskDockSide() === "left" ? "panel-left-open" : "panel-right-open";
}

/** Where Escape sends focus when it closes a task's drawer: the row whose keyboard open brought the drawer up. */
const drawerReturns = new Map<string, HTMLElement>();

export function setTaskDockDrawerReturn(taskId: string, element: HTMLElement): void {
	drawerReturns.set(taskId, element);
}

/** The element Escape should focus, if it is still on screen; asking forgets it. */
export function takeTaskDockDrawerReturn(taskId: string): HTMLElement | null {
	const element = drawerReturns.get(taskId);
	drawerReturns.delete(taskId);
	return element?.isConnected ? element : null;
}

/** A drawer opens and closes on its own; it never touches the Hide choice wider panes keep. */
export function setTaskDockDrawerOpen(taskId: string, open: boolean, { moveFocus }: { moveFocus?: boolean } = {}): void {
	if (openDrawers.has(taskId) === open) return;
	if (!open) drawerReturns.delete(taskId);
	if (moveFocus ?? focusIsInDock()) pendingFocus = open ? { target: "tab", taskId } : { target: "show" };
	if (open) {
		openDrawers.add(taskId);
		unseenDrawers.delete(taskId);
	} else openDrawers.delete(taskId);
	seatsVersion++;
	for (const listener of listeners) listener();
}

function markDrawerUnseen(taskId: string): void {
	if (unseenDrawers.has(taskId)) return;
	unseenDrawers.add(taskId);
	seatsVersion++;
	for (const listener of listeners) listener();
}

export function isTaskDockDrawerOpen(taskId: string): boolean {
	return openDrawers.has(taskId);
}

/** Something came to the front of this task's closed drawer that the user has not looked at yet. */
export function isTaskDockDrawerUnseen(taskId: string): boolean {
	return unseenDrawers.has(taskId);
}

export function isTaskDockDrawer(taskId: string): boolean {
	return seats.get(taskId)?.drawer ?? false;
}

/** The task's dock is out of sight by the user's choice: hidden, or a drawer left closed. */
export function isTaskDockAway(taskId: string): boolean {
	const seat = seats.get(taskId);
	if (!seat?.dockable) return false;
	return seat.drawer ? !openDrawers.has(taskId) : isTaskDockHidden(taskId);
}

/** Hide, Show and ⌘\ on one task: a drawer opens or closes, any other dock flips the Hide choice. */
export function setTaskDockShown(taskId: string, shown: boolean, options: { moveFocus?: boolean } = {}): void {
	if (isTaskDockDrawer(taskId)) setTaskDockDrawerOpen(taskId, shown, options);
	else setTaskDockHidden(taskId, !shown, options);
}

/** Chat panels follow their conversation. Task-level controls target the dock currently on screen. */
export function activeDockKey(taskId: string): string {
	for (const key of seats.keys()) if (harnessOwnerTaskId(key) === taskId) return key;
	return taskId;
}

export function useChatSelected(taskId: string): boolean {
	return useSyncExternalStore(subscribeTaskDocks, () => activeDockKey(taskId) !== taskId);
}

/** ⌘\ and its palette command: a no-op unless the task shows a dock, so the choice never flips unseen. */
export function toggleTaskDockHiddenFor(owner: string | null): void {
	const taskId = owner && activeDockKey(owner);
	if (!taskId || !taskCanDock(taskId) || dockedPanelIds(getTaskDock(taskId)).length === 0) return;
	setTaskDockShown(taskId, isTaskDockAway(taskId));
}

/** Asks the task's dock to focus a tab once it is drawn: a "+" pick, whose trigger may be gone by then. */
export function requestTaskDockTabFocus(taskId: string, panelId: string): void {
	pendingFocus = { target: "tab", taskId, panelId };
}

export function peekTaskDockFocus(): DockFocus | null {
	return pendingFocus;
}

export function clearTaskDockFocus(): void {
	pendingFocus = null;
}

export function useTaskDockHidden(taskId: string): boolean {
	return useSyncExternalStore(subscribeTaskDocks, () => isTaskDockHidden(taskId));
}

/** Claims the task's seat for `owner`; `undefined` releases it, but only `owner`'s own. */
export function setTaskDockSeat(taskId: string, owner: object, element: HTMLElement | null | undefined, options: SeatOptions = {}): void {
	const current = seats.get(taskId);
	if (element === undefined) {
		if (current?.owner !== owner) return;
		seats.delete(taskId);
	} else {
		const next: Seat = { owner, element, dockable: options.dockable ?? !!element, drawer: options.drawer ?? false, pinned: options.pinned ?? null };
		if (current && sameSeat(current, next)) return;
		seats.set(taskId, next);
	}
	seatsVersion++;
	for (const listener of listeners) listener();
}

function sameSeat(a: Seat, b: Seat): boolean {
	return a.owner === b.owner && a.element === b.element && a.dockable === b.dockable && a.drawer === b.drawer
		&& a.pinned?.panelId === b.pinned?.panelId && a.pinned?.element === b.pinned?.element;
}

/** The wide dock's column for `panelId`, when the dock has one for it. */
export function getTaskDockPinnedSeat(taskId: string): Seat["pinned"] {
	return seats.get(taskId)?.pinned ?? null;
}

/** `undefined`: the task is not on screen; `null`: on screen with no room for a dock. */
export function getTaskDockSeat(taskId: string): HTMLElement | null | undefined {
	const seat = seats.get(taskId);
	return seat ? seat.element : undefined;
}

/** The task is on screen in a pane that can show a dock: a panel opened now would be seen. */
export function taskCanDock(taskId: string): boolean {
	return seats.get(taskId)?.dockable ?? false;
}

/** Bumps whenever any seat changes, so a hook can re-read `getTaskDockSeat`. */
export function getTaskDockSeatsVersion(): number {
	return seatsVersion;
}

export function subscribeTaskDocks(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useTaskDock(taskId: string): TaskDockState {
	return useSyncExternalStore(subscribeTaskDocks, () => getTaskDock(taskId));
}

export function resetTaskDocksForTests(): void {
	drawerReturns.clear();
	frontBefore.clear();
	docks.clear();
	seats.clear();
	seatsVersion = 0;
	hiddenTaskIds.clear();
	side = "right";
	openDrawers.clear();
	unseenDrawers.clear();
	pendingFocus = null;
	changed();
}
