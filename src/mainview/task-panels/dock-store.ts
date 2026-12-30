import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useSyncExternalStore } from "react";
import { getTaskDockSide, hideTab, isTabShown, moveWholeSide, otherSide, resetTaskDockLayoutForTests, restoreTab, revealTab, setTaskPanelSide, SIDES, subscribeTaskDockLayout, taskPanelSide, useTaskDockSide, type TaskDockSide } from "./dock-layout";
import { resetTaskDockWidthsForTests } from "./dock-widths";

/**
 * One task's dock: which panels are open (in opening order) and which were in front.
 * A side's front tab is the first entry of `recent` that stands on it and is visible.
 * A `floating` panel is open but not in the dock: it has no tab and draws itself as a
 * lightbox (the artifact viewer under the popup preference, or opened from a paneless surface).
 */
export interface TaskDockState {
	open: readonly string[];
	/** The docked (not floating) open panels, newest front first. */
	recent: readonly string[];
	floating: readonly string[];
}

/** The panel bodies of a task on screen, by the side each stands on. */
export type TaskDockBodies = Partial<Record<TaskDockSide, HTMLElement>>;

/**
 * A task's seat: the pane that shows its workspace. `bodies` is `null` while the pane
 * shows the task with no dock drawn (narrow viewport, immersive, hidden).
 * No seat at all = the task is not on screen.
 */
interface Seat {
	owner: object;
	bodies: TaskDockBodies | null;
	/** The pane has room for a dock, even while no panel is open in it. */
	dockable: boolean;
	/** The dock is a drawer over a narrow pane: it shows only while opened, whatever Hide says. */
	drawer: boolean;
	/** One panel holds every tab, standing on this side. */
	merged: TaskDockSide | null;
}

export interface SeatOptions {
	dockable?: boolean;
	drawer?: boolean;
	merged?: TaskDockSide | null;
}

const ACTIVE_KEY = "dev3-task-dock-active";
const HIDDEN_KEY = "dev3-task-dock-hidden";
const MAX_REMEMBERED = 200;
/** Tab picks kept per task: one per tab a strip shows. */
const MAX_PICKS = 4;
const EMPTY: TaskDockState = { open: [], recent: [], floating: [] };

const docks = new Map<string, TaskDockState>();
const seats = new Map<string, Seat>();
const listeners = new Set<() => void>();
let docksSnapshot: ReadonlyMap<string, TaskDockState> = new Map();
let seatsVersion = 0;
const hiddenEntries = readHiddenEntries();
let seatedSide = getTaskDockSide();
/** Tasks whose drawer is open. Never stored: a narrow pane starts with the chat at full width. */
const openDrawers = new Set<string>();
/** Tasks whose closed drawer got a panel brought to the front without the user asking (an agent's artifact). */
const unseenDrawers = new Set<string>();

function seatsChanged(): void {
	seatsVersion++;
	for (const listener of listeners) listener();
}

subscribeTaskDockLayout(() => {
	// A new default side takes the main column across with its body. The seats follow at once, or
	// its panels would be re-parented before the column publishes again (an artifact's iframe reloads).
	if (getTaskDockSide() !== seatedSide) {
		seatedSide = getTaskDockSide();
		for (const [taskId, seat] of seats) {
			const bodies = seat.bodies && { left: seat.bodies.right, right: seat.bodies.left };
			seats.set(taskId, { ...seat, bodies, merged: seat.merged && otherSide(seat.merged) });
		}
	}
	seatsChanged();
});

/** Owner task ids with a hidden side (`<id>:left`), newest last. A bare id, from an older version, hides both. */
function readHiddenEntries(): Set<string> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
		return new Set(Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : []);
	} catch {
		return new Set();
	}
}

function readRemembered(): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(ACTIVE_KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** The user's tab picks for a task, oldest first. Older versions stored the last one alone. */
function picksOf(taskId: string): string[] {
	const stored = readRemembered()[taskId];
	if (typeof stored === "string") return [stored];
	return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
}

const pickListeners = new Set<(taskId: string, panelId: string) => void>();

/** Calls back when the user brings a tab to the front themselves. */
export function onTaskPanelPick(listener: (taskId: string, panelId: string) => void): void {
	pickListeners.add(listener);
}

function picked(taskId: string, panelId: string): void {
	for (const listener of pickListeners) listener(taskId, panelId);
}

/** The user's last tab picks per task, newest task last, capped so it cannot grow forever. */
function remember(taskId: string, panelId: string): void {
	const picks = [...picksOf(taskId).filter((id) => id !== panelId), panelId].slice(-MAX_PICKS);
	const remembered = readRemembered();
	delete remembered[taskId];
	remembered[taskId] = picks;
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

/** Keeps the array when the id is not in it, so an unchanged dock is not published. */
function without(ids: readonly string[], panelId: string): readonly string[] {
	return ids.includes(panelId) ? ids.filter((id) => id !== panelId) : ids;
}

function fronted(ids: readonly string[], panelId: string): readonly string[] {
	return ids[0] === panelId ? ids : [panelId, ...without(ids, panelId)];
}

/** Which ids share a panel with `panelId`: every visible one in a merged panel, else those of its side. */
export function samePanel(taskId: string, panelId: string): (id: string) => boolean {
	const merged = !!seats.get(taskId)?.merged;
	const side = taskPanelSide(panelId);
	return (id) => isTabShown(taskId, id) && (merged || taskPanelSide(id) === side);
}

type PutAwayCheck = (taskId: string, panelId: string) => boolean;
let putAway: PutAwayCheck = () => false;

/** Registers who says a panel was put away by its own Hide button. */
export function setPutAwayCheck(check: PutAwayCheck): void {
	putAway = check;
}

/** What the registered check answers has changed. */
export function putAwayChanged(): void {
	seatsChanged();
}

/** The tab a panel shows of those `has` passes: the newest one not put away, else the newest. */
export function frontOf(taskId: string, has: (id: string) => boolean): string | undefined {
	const ids = getTaskDock(taskId).recent.filter(has);
	return ids.find((id) => !putAway(taskId, id)) ?? ids[0];
}

/** The tab is the one its panel shows, among the ids `available` passes (the registered ones). */
export function isFrontTab(taskId: string, panelId: string, available: (id: string) => boolean = () => true): boolean {
	const shares = samePanel(taskId, panelId);
	return frontOf(taskId, (id) => available(id) && shares(id)) === panelId;
}

/** The user's last pick among the tabs `shares` passes. */
function lastPick(taskId: string, shares: (id: string) => boolean): string | undefined {
	const picks = picksOf(taskId).filter(shares);
	return picks[picks.length - 1];
}

/**
 * Where an opened tab goes in `recent`. Without `activate`, a docked one comes forward only as the last
 * pick of its panel; a newly docked one stands by the pick order, or with `front` behind that pick alone.
 */
function placed(taskId: string, recent: readonly string[], panelId: string, activate: boolean, front: boolean): readonly string[] {
	if (activate) return fronted(recent, panelId);
	const shares = samePanel(taskId, panelId);
	const last = lastPick(taskId, shares);
	if (recent.includes(panelId)) return last === panelId ? fronted(recent, panelId) : recent;
	const picks = picksOf(taskId);
	const rank = picks.indexOf(panelId);
	let to = -1;
	if (front) to = last === panelId ? 0 : last && recent.includes(last) ? recent.indexOf(last) + 1 : recent.findIndex(shares);
	else if (rank !== -1) to = recent.findIndex((id) => picks.indexOf(id) <= rank);
	if (to === -1) to = recent.length;
	return [...recent.slice(0, to), panelId, ...recent.slice(to)];
}

/** Every task that has an open panel. The same map until something changes. */
export function getTaskDocks(): ReadonlyMap<string, TaskDockState> {
	return docksSnapshot;
}

/**
 * Opens a panel's tab for a task. `activate` brings it to the front; otherwise the
 * user's own pick keeps its place there (`placed`).
 * `reveal`: the user asked for it. Only that opens a drawer over the chat, or shows a tab hidden
 * in every task; anything else (an agent's artifact) marks the drawer's Show rail instead. It also
 * counts as the user's pick, unless `remember` is false (a tab gone after a reload).
 * `front`: a newly opened panel goes in front, unless the user's last pick is open beside it.
 */
export function openTaskPanel(taskId: string, panelId: string, { activate = true, floating = false, reveal = false, remember: keep = true, front = false }: { activate?: boolean; floating?: boolean; reveal?: boolean; remember?: boolean; front?: boolean } = {}): void {
	if (reveal && !floating) revealTab(taskId, panelId);
	// Bringing a panel to the front is asking to see it: its side of a hidden dock shows again.
	if (activate && !floating && isTabShown(taskId, panelId)) {
		if (!isTaskDockDrawer(taskId)) setTaskDockHidden(taskId, false, { side: taskPanelSide(panelId) });
		else if (reveal) setTaskDockDrawerOpen(taskId, true);
		else if (!openDrawers.has(taskId)) markDrawerUnseen(taskId);
	}
	if (reveal && keep && !floating) remember(taskId, panelId);
	if (reveal && !floating) picked(taskId, panelId);
	const dock = getTaskDock(taskId);
	const added = !dock.open.includes(panelId);
	const open = added ? [...dock.open, panelId] : dock.open;
	const wasFloating = dock.floating.includes(panelId);
	const floats = floating === wasFloating ? dock.floating : floating ? [...dock.floating, panelId] : without(dock.floating, panelId);
	const recent = floating ? without(dock.recent, panelId) : placed(taskId, dock.recent, panelId, activate, front && added);
	if (open === dock.open && recent === dock.recent && floats === dock.floating) return;
	setDock(taskId, { open, recent, floating: floats });
}

/**
 * Puts a panel in front without the user asking: a hidden dock or a closed drawer stays shut, and the user's own pick
 * is kept. False when the user is working inside the panel it would cover; nothing changes then.
 */
export function bringTaskPanelForward(taskId: string, panelId: string): boolean {
	const dock = getTaskDock(taskId);
	if (dock.open.includes(panelId) && isFrontTab(taskId, panelId)) return true;
	if (focusIsInBodyOf(taskId, panelId)) return false;
	setDock(taskId, { open: dock.open.includes(panelId) ? dock.open : [...dock.open, panelId], recent: fronted(dock.recent, panelId), floating: without(dock.floating, panelId) });
	return true;
}

/** Opens a panel's tab without the user asking, behind the one on screen, whatever they picked last. */
export function openTaskPanelBehind(taskId: string, panelId: string): void {
	const dock = getTaskDock(taskId);
	if (dock.open.includes(panelId)) return;
	setDock(taskId, { open: [...dock.open, panelId], recent: [...dock.recent, panelId], floating: dock.floating });
}

/** A merged panel left with tabs of a hidden side alone would fold into the rail with `next`: that side shows again. */
function keepMergedShown(taskId: string, leaving: string, next: string): void {
	if (!seats.get(taskId)?.merged || isTaskDockDrawer(taskId)) return;
	const stays = dockedPanelIds(getTaskDock(taskId)).some((id) => id !== leaving && isTabShown(taskId, id) && !putAway(taskId, id) && !isTaskDockHidden(taskId, taskPanelSide(id)));
	if (!stays) setTaskDockHidden(taskId, false, { side: taskPanelSide(next), moveFocus: false });
}

/**
 * Takes a panel out of the front: it goes behind the others of its panel, so the tab it covered
 * comes back. With no other tab there, a drawer closes; the caller then puts the panel away.
 */
export function sendTaskPanelBack(taskId: string, panelId: string): void {
	const dock = getTaskDock(taskId);
	if (!isFrontTab(taskId, panelId)) return;
	const shares = samePanel(taskId, panelId);
	const recent = [...without(dock.recent, panelId), panelId];
	const next = recent.find(shares);
	if (!next || next === panelId) {
		if (isTaskDockDrawer(taskId)) setTaskDockDrawerOpen(taskId, false);
		else if (focusIsInDock()) pendingFocus = { target: "show", side: taskPanelSide(panelId) };
	} else {
		if (lastPick(taskId, shares) === panelId) remember(taskId, next);
		keepMergedShown(taskId, panelId, next);
		if (focusIsInDock()) pendingFocus = { target: "tab", taskId, panelId: next };
	}
	// Also when alone: a log that later stops being put away must not take the front from a tab opened since.
	setDock(taskId, { ...dock, recent });
}

/** The open panels that sit in the dock as tabs: every open one that is not floating. */
export function dockedPanelIds(dock: TaskDockState): readonly string[] {
	return dock.floating.length === 0 ? dock.open : dock.open.filter((id) => !dock.floating.includes(id));
}

/** The tab that was in front before a closed one comes back. */
export function closeTaskPanel(taskId: string, panelId: string): void {
	const dock = getTaskDock(taskId);
	if (!dock.open.includes(panelId)) return;
	setDock(taskId, { open: without(dock.open, panelId), recent: without(dock.recent, panelId), floating: without(dock.floating, panelId) });
}

/** Swaps one open panel for another in place: same position, same front and floating state. */
export function replaceTaskPanel(taskId: string, from: string, to: string): void {
	const dock = getTaskDock(taskId);
	if (!dock.open.includes(from) || dock.open.includes(to)) return;
	const swap = (id: string) => (id === from ? to : id);
	// The tab and its panel remount under the new id; focus inside either would drop to the page.
	if (focusIsOnPanel(taskId, from)) pendingFocus = { target: "tab", taskId, panelId: to };
	setDock(taskId, { open: dock.open.map(swap), recent: dock.recent.map(swap), floating: dock.floating.map(swap) });
}

/** The user picked a tab: it goes in front and, unless `remember` is false (a tab gone after a reload), is remembered for this task. */
export function activateTaskPanel(taskId: string, panelId: string, { remember: keep = true }: { remember?: boolean } = {}): void {
	const dock = getTaskDock(taskId);
	if (!dock.open.includes(panelId) || dock.floating.includes(panelId)) return;
	if (keep) remember(taskId, panelId);
	picked(taskId, panelId);
	if (dock.recent[0] !== panelId) setDock(taskId, { ...dock, recent: fronted(dock.recent, panelId) });
}

/** Puts `next` in the place `panelId` has in front, without counting as a pick. */
function passFront(taskId: string, row: readonly string[], panelId: string): void {
	const at = row.indexOf(panelId);
	const awake = (id: string) => !putAway(taskId, id);
	const next = row.slice(at + 1).find(awake) ?? row.slice(0, at).reverse().find(awake);
	const dock = getTaskDock(taskId);
	if (next && isFrontTab(taskId, panelId)) setDock(taskId, { ...dock, recent: fronted(dock.recent, next) });
}

/**
 * Moves one tab to the other side of the chat, for every task. In this one it comes to the front
 * there and takes the focus; `row` is the strip it leaves, whose neighbour comes forward.
 */
export function moveTaskTabAcross(taskId: string, panelId: string, to: TaskDockSide, row: readonly string[]): void {
	passFront(taskId, row, panelId);
	setTaskPanelSide(panelId, to);
	setTaskDockHidden(taskId, false, { side: to, moveFocus: false });
	requestTaskDockTabFocus(taskId, panelId);
	activateTaskPanel(taskId, panelId);
}

/** Hides a tab in every task. `row` is its strip in this one. */
export function hideTaskTab(taskId: string, panelId: string, row: readonly string[]): void {
	passFront(taskId, row, panelId);
	hideTab(panelId);
	const others = row.filter((id) => id !== panelId);
	const next = frontOf(taskId, (id) => others.includes(id));
	if (next && !putAway(taskId, next)) {
		keepMergedShown(taskId, panelId, next);
		requestTaskDockTabFocus(taskId, next);
		return;
	}
	const drawer = isTaskDockDrawer(taskId);
	const onScreen = dockSidesInUse(taskId).some((side) => !(drawer ? holdsOnlyPutAway(taskId, side) : isDockSideAway(taskId, side)));
	// A drawer left open with nothing on screen would show the next agent's panel over the chat.
	if (drawer && !onScreen) setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
	pendingFocus = onScreen ? { target: "tab", taskId } : { target: "show" };
}

/** Brings a hidden tab back in every task, at its old side and place, and in front in this one. */
export function restoreTaskTab(taskId: string, panelId: string): void {
	restoreTab(panelId);
	openTaskPanel(taskId, panelId, { reveal: true });
	requestTaskDockTabFocus(taskId, panelId);
}

/**
 * Moves the whole panel on `from` across the chat, where it stays on screen. The move is for every
 * task, so a Hide follows the tabs: onto an empty side as it was, onto a used one only if both were hidden.
 */
export function moveTaskDockPanel(taskId: string, from: TaskDockSide, arrangeableIds: readonly string[]): void {
	const to = otherSide(from);
	// A side with nothing but put-away tabs does not count: its Hide is not the one that follows.
	const occupied = (key: string) => dockSidesInUse(key).filter((side) => !holdsOnlyPutAway(key, side));
	const used = new Map<string, TaskDockSide[]>();
	for (const key of docks.keys()) {
		const owner = harnessOwnerTaskId(key);
		used.set(owner, [...(used.get(owner) ?? []), ...occupied(key)]);
	}
	// A task not opened since the start is taken to look like this one.
	const here = occupied(taskId);
	moveWholeSide(from, arrangeableIds);
	writeHidden((entries) => {
		for (const owner of new Set([...entries].map(ownerOfEntry))) {
			const sides = used.get(owner) ?? here;
			if (!sides.includes(from)) continue;
			const hidden = hidesSide(entries, owner, from) && (!sides.includes(to) || hidesSide(entries, owner, to));
			storeSides(entries, owner, (side) => side === to && hidden);
		}
	});
	setTaskDockHidden(taskId, false, { side: to, moveFocus: false });
}

function hidesSide(entries: ReadonlySet<string>, owner: string, side: TaskDockSide): boolean {
	return entries.has(owner) || entries.has(`${owner}:${side}`);
}

function ownerOfEntry(entry: string): string {
	return entry.replace(/:(left|right)$/, "");
}

/** Writes one task's two sides anew, as the newest entries. */
function storeSides(entries: Set<string>, owner: string, hides: (side: TaskDockSide) => boolean): void {
	const hidden = SIDES.filter(hides);
	entries.delete(owner);
	for (const side of SIDES) entries.delete(`${owner}:${side}`);
	for (const side of hidden) entries.add(`${owner}:${side}`);
}

/** Changes the Hide choice here and in storage, re-read so another window's choices for other tasks stay. */
function writeHidden(change: (entries: Set<string>) => void): void {
	const stored = readHiddenEntries();
	change(hiddenEntries);
	change(stored);
	// The cap counts tasks, so a task's two sides are never split.
	const kept = new Set([...new Set([...stored].map(ownerOfEntry))].slice(-MAX_REMEMBERED));
	try {
		if (stored.size > 0) localStorage.setItem(HIDDEN_KEY, JSON.stringify([...stored].filter((entry) => kept.has(ownerOfEntry(entry)))));
		else localStorage.removeItem(HIDDEN_KEY);
	} catch { /* storage blocked: the choice only lasts this session */ }
	seatsChanged();
}

/**
 * The user's choice to hide a side of the dock, or both (⌘\), per task and shared by its chats.
 * A hidden side keeps its tabs and panels; they wait offscreen until it shows again.
 */
export function isTaskDockHidden(taskId: string, side?: TaskDockSide): boolean {
	const owner = harnessOwnerTaskId(taskId);
	return (side ? [side] : SIDES).every((each) => hidesSide(hiddenEntries, owner, each));
}

/** Marks a dock column, its resize handle and its Show button, by side: focus inside moves with a hide or show. */
export const DOCK_REGION_ATTR = "data-task-dock-region";

type DockFocus = { side?: TaskDockSide } & ({ target: "show" } | { target: "tab"; taskId?: string; panelId?: string });
let pendingFocus: DockFocus | null = null;

/** The dock region that holds the focus, on `side` when given. */
function focusedRegion(side?: TaskDockSide): Element | null {
	const el = typeof document === "undefined" ? null : document.activeElement;
	const region = el?.closest?.(`[${DOCK_REGION_ATTR}]`) ?? null;
	const value = region?.getAttribute(DOCK_REGION_ATTR);
	return side && value && value !== side ? null : region;
}

function focusIsInDock(): boolean {
	return !!focusedRegion();
}

/** Marks a dock panel body; its value is the task id. */
export const DOCK_BODY_ATTR = "data-task-dock-body";
/** The side a dock panel body stands on; empty for a merged one. */
export const DOCK_SIDE_ATTR = "data-task-dock-side";

export function tabDomId(taskId: string, panelId: string): string {
	return `task-dock-tab-${taskId}-${panelId.replace(/[^\w-]/g, "_")}`;
}

/** Focus is inside the panel body that shows, or would show, `panelId`. */
function focusIsInBodyOf(taskId: string, panelId: string): boolean {
	const el = typeof document === "undefined" ? null : document.activeElement;
	const body = el?.closest?.(`[${DOCK_BODY_ATTR}]`);
	if (body?.getAttribute(DOCK_BODY_ATTR) !== taskId) return false;
	const side = body.getAttribute(DOCK_SIDE_ATTR);
	return !side || side === taskPanelSide(panelId);
}

/** Focus is on the panel's tab, or inside its body while it is the one in front. */
function focusIsOnPanel(taskId: string, panelId: string): boolean {
	const el = typeof document === "undefined" ? null : document.activeElement;
	const tab = el?.closest?.('[role="tab"]');
	if (tab) return tab.id === tabDomId(taskId, panelId);
	return isFrontTab(taskId, panelId) && focusIsInBodyOf(taskId, panelId);
}

/**
 * Hides or shows one side, or both without `side`. `moveFocus`: the dock's own controls pass true;
 * otherwise focus moves only when it is inside the side of a task on screen, which hiding would
 * strand offscreen. Focus elsewhere stays put.
 */
export function setTaskDockHidden(taskId: string, next: boolean, { side, moveFocus }: { side?: TaskDockSide; moveFocus?: boolean } = {}): void {
	const owner = harnessOwnerTaskId(taskId);
	const targets = side ? [side] : SIDES;
	if (targets.every((each) => hidesSide(hiddenEntries, owner, each) === next)) return;
	if (moveFocus ?? (seats.has(taskId) && !!focusedRegion(side))) {
		const at = side ?? ((focusedRegion()?.getAttribute(DOCK_REGION_ATTR) || undefined) as TaskDockSide | undefined);
		pendingFocus = next ? { target: "show", side: at } : { target: "tab", side: at };
	}
	writeHidden((entries) => storeSides(entries, owner, (each) => (targets.includes(each) ? next : hidesSide(entries, owner, each))));
}

/** The icon of a control that opens something as a tab: the panel on the default side. */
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
	seatsChanged();
}

function markDrawerUnseen(taskId: string): void {
	if (unseenDrawers.has(taskId)) return;
	unseenDrawers.add(taskId);
	seatsChanged();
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

/** The sides that have a visible tab for the task. */
function dockSidesInUse(taskId: string): TaskDockSide[] {
	const ids = dockedPanelIds(getTaskDock(taskId)).filter((id) => isTabShown(taskId, id));
	return SIDES.filter((side) => ids.some((id) => taskPanelSide(id) === side));
}

/** The side has tabs, and every one of them was put away. */
function holdsOnlyPutAway(taskId: string, side: TaskDockSide): boolean {
	const ids = dockedPanelIds(getTaskDock(taskId)).filter((id) => isTabShown(taskId, id) && taskPanelSide(id) === side);
	return ids.length > 0 && ids.every((id) => putAway(taskId, id));
}

/** A side off screen outside a drawer: hidden by the user, or holding only put-away tabs. */
export function isDockSideAway(taskId: string, side: TaskDockSide): boolean {
	return isTaskDockHidden(taskId, side) || holdsOnlyPutAway(taskId, side);
}

/** A drawer shows nothing: it is closed, or has no tab that is not put away. Hide does not count. */
export function isTaskDrawerAway(taskId: string): boolean {
	if (!openDrawers.has(taskId)) return true;
	return dockSidesInUse(taskId).every((side) => holdsOnlyPutAway(taskId, side));
}

/**
 * The side's panel is out of sight by the user's choice: away, or a drawer left closed.
 * A merged panel is away only when every side that has tabs is.
 */
export function isTaskDockAway(taskId: string, side: TaskDockSide): boolean {
	const seat = seats.get(taskId);
	if (!seat?.dockable) return false;
	if (seat.drawer) return isTaskDrawerAway(taskId);
	if (!seat.merged) return isDockSideAway(taskId, side);
	const sides = dockSidesInUse(taskId);
	return sides.length > 0 && sides.every((each) => isDockSideAway(taskId, each));
}

/** Hide, Show and ⌘\ on one task: a drawer opens or closes, any other dock flips the Hide choice. */
export function setTaskDockShown(taskId: string, shown: boolean, options: { side?: TaskDockSide; moveFocus?: boolean } = {}): void {
	if (isTaskDockDrawer(taskId)) setTaskDockDrawerOpen(taskId, shown, options);
	else setTaskDockHidden(taskId, !shown, options);
	if (shown) bringBackPutAway(taskId, options);
}

/** Asked to show a place that holds only put-away tabs: the newest of them comes back. */
function bringBackPutAway(taskId: string, { side, moveFocus }: { side?: TaskDockSide; moveFocus?: boolean }): void {
	const ids = dockedPanelIds(getTaskDock(taskId)).filter((id) => isTabShown(taskId, id) && (!side || taskPanelSide(id) === side));
	if (!ids.every((id) => putAway(taskId, id))) return;
	const front = frontOf(taskId, (id) => ids.includes(id));
	if (!front) return;
	const focus = moveFocus ?? !!focusedRegion(side);
	activateTaskPanel(taskId, front);
	if (focus) requestTaskDockTabFocus(taskId, front);
}

/** Chat panels follow their conversation. Task-level controls target the dock currently on screen. */
export function activeDockKey(taskId: string): string {
	for (const key of seats.keys()) if (harnessOwnerTaskId(key) === taskId) return key;
	return taskId;
}

export function useChatSelected(taskId: string): boolean {
	return useSyncExternalStore(subscribeTaskDocks, () => activeDockKey(taskId) !== taskId);
}

/**
 * ⌘\ and its palette command: hides the sides that have tabs while any is on screen, else shows them. A no-op
 * unless the task shows a dock, so the choice never flips unseen.
 */
export function toggleTaskDockHiddenFor(owner: string | null): void {
	const taskId = owner && activeDockKey(owner);
	if (!taskId || !taskCanDock(taskId)) return;
	const sides = dockSidesInUse(taskId);
	if (sides.length === 0) return;
	const drawer = isTaskDockDrawer(taskId);
	const shown = drawer ? !isTaskDrawerAway(taskId) : !sides.every((side) => isDockSideAway(taskId, side));
	if (!shown) setTaskDockShown(taskId, true);
	else if (drawer) setTaskDockDrawerOpen(taskId, false);
	else setTaskDockHidden(taskId, true, { side: sides.length === 1 ? sides[0] : undefined });
}

/** Asks the task's dock to focus a tab once it is drawn: a menu pick, whose trigger may be gone by then. */
export function requestTaskDockTabFocus(taskId: string, panelId: string): void {
	pendingFocus = { target: "tab", taskId, panelId };
}

export function peekTaskDockFocus(): DockFocus | null {
	return pendingFocus;
}

export function clearTaskDockFocus(): void {
	pendingFocus = null;
}

/** Claims the task's seat for `owner`; `undefined` releases it, but only `owner`'s own. */
export function setTaskDockSeat(taskId: string, owner: object, bodies: TaskDockBodies | null | undefined, options: SeatOptions = {}): void {
	const current = seats.get(taskId);
	if (bodies === undefined) {
		if (current?.owner !== owner) return;
		seats.delete(taskId);
	} else {
		const next: Seat = { owner, bodies, dockable: options.dockable ?? !!bodies, drawer: options.drawer ?? false, merged: options.merged ?? null };
		if (current && sameSeat(current, next)) return;
		seats.set(taskId, next);
	}
	seatsChanged();
}

function sameSeat(a: Seat, b: Seat): boolean {
	return a.owner === b.owner && a.dockable === b.dockable && a.drawer === b.drawer && a.merged === b.merged
		&& !a.bodies === !b.bodies && a.bodies?.left === b.bodies?.left && a.bodies?.right === b.bodies?.right;
}

/** `undefined`: the task is not on screen; `null`: on screen with no dock drawn. */
export function getTaskDockSeat(taskId: string): HTMLElement | null | undefined {
	const seat = seats.get(taskId);
	return seat ? seat.bodies?.left ?? seat.bodies?.right ?? null : undefined;
}

/** The body the panel goes in: the merged one, or its side's. `null` while that one is not drawn. */
export function getTaskPanelSeat(taskId: string, panelId: string): HTMLElement | null {
	const seat = seats.get(taskId);
	return seat?.bodies?.[seat.merged ?? taskPanelSide(panelId)] ?? null;
}

/** The task is on screen in a pane that can show a dock: a panel opened now would be seen. */
export function taskCanDock(taskId: string): boolean {
	return seats.get(taskId)?.dockable ?? false;
}

/** Bumps whenever a seat, the Hide choice, a drawer or the tab layout changes. */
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
	docks.clear();
	seats.clear();
	seatsVersion = 0;
	hiddenEntries.clear();
	openDrawers.clear();
	unseenDrawers.clear();
	pendingFocus = null;
	resetTaskDockWidthsForTests();
	resetTaskDockLayoutForTests();
	changed();
}
