import "../harness/conversation.css";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Task } from "../../shared/types";
import type { SlotEntry } from "../plugins/slot-registry";
import { isOuter, isTabShown, orderDockTabs, otherSide, outerOf, sideOf, SIDES, SLOTS, taskPanelSlot, useTaskDockSide, type DockSlot, type TaskDockSide } from "./dock-layout";
import { dockedPanelIds, frontOf, getTaskDockSeatsVersion, isDockSlotAway, isTaskDockDrawerOpen, isTaskDrawerAway, setTaskDockDrawerOpen, setTaskDockSeat, subscribeTaskDocks, useTaskDock, type TaskDockBodies } from "./dock-store";
import { DEV3_DRAWER_BELOW, DEV3_DRAWER_BELOW_FREE, dockFits, dockRoom, fitDockColumns, fitDockWidth, HANDLE_WIDTH, inheritedDockWidth, maxDockWidth, MIN_WIDTH, RAIL_WIDTH, setTaskDockWidths, useTaskDockWidth } from "./dock-widths";
import { DockColumn } from "./DockColumn";
import { restorableTabs } from "./dock-menu";
import { DockRail } from "./DockTabs";
import { getTaskPanelsRegistry, panelClosable, panelOpenable, type TaskPanelDef } from "./registry";

interface TaskDockProps {
	taskId: string;
	/** The inline diff covers the workspace: no seat at all, open panels wait offscreen. */
	covered: boolean;
	/** Room for a side panel (not narrow, not immersive). Without it the task sits with no dock. */
	canDock: boolean;
	/** The task's record, for the panels the menu may open; a dev3 task also gets the auto width. */
	task?: Task;
	dev3?: boolean;
	/** The workspace pane's width, 0 before it is measured. Picks a dev3 dock's column or drawer, together with `explorerWidth`. */
	paneWidth?: number;
	/** The part of the pane a pinned Explorer on screen takes. */
	explorerWidth?: number;
}

/** The order the columns are rendered in: the main one never moves in the DOM, so its iframes keep running. */
const COLUMN_KEYS = ["main", "other", "left-outer", "right-outer"] as const;

/**
 * The task workspace's side dock: up to two columns on each side of the chat, fewer where they do not
 * fit. It renders no panel itself: it publishes the column bodies as the task's seat, and
 * `TaskPanelInstances` moves the open panels into them.
 */
export default function TaskDock({ taskId, covered, canDock, task, dev3 = false, paneWidth = 0, explorerWidth = 0 }: TaskDockProps) {
	const dock = useTaskDock(taskId);
	const defaultSide = useTaskDockSide();
	// Hide, an open drawer and the tab layout all bump it.
	useSyncExternalStore(subscribeTaskDocks, getTaskDockSeatsVersion);
	const registry = getTaskPanelsRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const chosen: Record<DockSlot, number | null> = {
		"left-outer": useTaskDockWidth(taskId, "left-outer"),
		left: useTaskDockWidth(taskId, "left"),
		right: useTaskDockWidth(taskId, "right"),
		"right-outer": useTaskDockWidth(taskId, "right-outer"),
	};

	const taken = dev3 ? explorerWidth : 0;
	const drawer = dev3 && paneWidth > 0 && (paneWidth < DEV3_DRAWER_BELOW || paneWidth - taken < DEV3_DRAWER_BELOW_FREE);
	const paneTotal = (paneWidth || window.innerWidth) - taken;
	const free = (paneWidth || window.innerWidth) - explorerWidth;
	const fits = (count: number) => paneWidth <= 0 || dockFits(paneWidth - explorerWidth, count);

	const visible = dockedPanelIds(dock)
		.map((id) => entries.find((entry) => entry.def.id === id))
		.filter((entry): entry is SlotEntry<TaskPanelDef> => !!entry && isTabShown(taskId, entry.def.id));
	const tabsIn = (slot: DockSlot) => orderDockTabs(visible.filter((entry) => taskPanelSlot(entry.def.id) === slot));
	const inUse = SLOTS.filter((slot) => tabsIn(slot).length > 0);

	// The column each slot is drawn in. A side has two only with a movable tab next to the chat and a tab outside it.
	const columnFor: Record<DockSlot, DockSlot> = { "left-outer": "left-outer", left: "left", right: "right", "right-outer": "right-outer" };
	const movableInner = (side: TaskDockSide) => tabsIn(side).some((entry) => entry.def.arrangeable);
	const unmade = SIDES.filter((side) => inUse.includes(outerOf(side)) && !movableInner(side));
	for (const side of SIDES) if (!inUse.includes(outerOf(side)) || !movableInner(side)) columnFor[outerOf(side)] = side;
	const drawnCount = () => new Set(inUse.map((slot) => columnFor[slot])).size;
	// Too narrow: the left pair folds first, then the right one, then both sides.
	for (const side of SIDES) {
		const outer = outerOf(side);
		if (drawer || fits(drawnCount()) || !inUse.includes(outer) || columnFor[outer] === side) continue;
		columnFor[outer] = side;
	}
	const sidesInUse = SIDES.filter((side) => inUse.some((slot) => sideOf(slot) === side));
	const merged = drawer || (sidesInUse.length === 2 && !fits(drawnCount()));
	// One column for everything stands where its tabs are, else on the default side.
	if (merged) for (const slot of SLOTS) columnFor[slot] = sidesInUse.length === 1 ? sidesInUse[0] : defaultSide;

	// "main" is the inner column of the default side, or the one that holds everything.
	const keyOf = (slot: DockSlot): (typeof COLUMN_KEYS)[number] => {
		if (!merged && isOuter(slot)) return slot;
		return merged || slot === defaultSide ? "main" : "other";
	};
	const columns = [...new Set(inUse.map((slot) => columnFor[slot]))]
		.map((slot) => {
			const slots = SLOTS.filter((each) => columnFor[each] === slot);
			const tabs = slots.flatMap(tabsIn);
			return {
				key: keyOf(slot),
				slot,
				slots,
				tabs,
				// The slot a tab dropped here gets.
				home: !isOuter(slot) && unmade.includes(sideOf(slot)) ? outerOf(sideOf(slot)) : slot,
				front: frontOf(taskId, (id) => tabs.some((tab) => tab.def.id === id)) ?? null,
				shown: !covered && canDock && !(drawer ? isTaskDrawerAway(taskId) : slots.every((each) => !inUse.includes(each) || isDockSlotAway(taskId, each))),
			};
		})
		.sort((a, b) => COLUMN_KEYS.indexOf(a.key) - COLUMN_KEYS.indexOf(b.key));

	// The auto width is the front tab's, in a dev3 task only; every width is fitted here and never rewritten.
	// A width from before widths were per task stands where the one dock stood; 0 is the standard by choice.
	const widthOf = (slot: DockSlot, panelId: string | null) => {
		const own = chosen[slot] ?? (slot === defaultSide ? inheritedDockWidth(dev3) : null);
		const auto = dev3 ? entries.find((entry) => entry.def.id === panelId)?.def.autoWidth : undefined;
		return fitDockWidth(own || auto || null, paneTotal, dev3);
	};
	const open = columns.filter((column) => column.shown);
	const wanted = open.map((column) => widthOf(column.slot, column.front));
	const widths = open.length > 1 ? fitDockColumns(wanted, dockRoom(free, open.length)) : wanted;

	const [owner] = useState(() => ({}));
	const [mainBody, setMainBody] = useState<HTMLDivElement | null>(null);
	const [otherBody, setOtherBody] = useState<HTMLDivElement | null>(null);
	const [leftOuterBody, setLeftOuterBody] = useState<HTMLDivElement | null>(null);
	const [rightOuterBody, setRightOuterBody] = useState<HTMLDivElement | null>(null);
	const bodyOf = { main: mainBody, other: otherBody, "left-outer": leftOuterBody, "right-outer": rightOuterBody };
	const setBodyOf = { main: setMainBody, other: setOtherBody, "left-outer": setLeftOuterBody, "right-outer": setRightOuterBody };
	useLayoutEffect(() => {
		const bodies: TaskDockBodies = {};
		for (const column of columns) {
			const body = bodyOf[column.key];
			if (column.shown && body) bodies[column.slot] = body;
		}
		setTaskDockSeat(taskId, owner, covered ? undefined : Object.keys(bodies).length > 0 ? bodies : null, { dockable: canDock, drawer, columns: columnFor });
	});
	useLayoutEffect(() => () => setTaskDockSeat(taskId, owner, undefined), [taskId, owner]);
	// A pane that widens past the drawer leaves it closed, so narrowing again starts with the chat at full width.
	// So does a drawer with nothing left to show, or the next agent's panel would open it over the chat.
	const emptied = drawer && isTaskDockDrawerOpen(taskId) && isTaskDrawerAway(taskId);
	useEffect(() => {
		if (!drawer || emptied) setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
	}, [drawer, emptied, taskId]);

	if (covered || !canDock) return null;

	const scope = { taskId, task, entries };
	const restorable = restorableTabs(taskId, task, entries);
	if (columns.length === 0) {
		// Every tab is hidden: one rail stays, to bring one back.
		if (restorable.length === 0) return null;
		const rail = { ...scope, row: [], front: null, slot: defaultSide, slots: [], home: defaultSide, across: null, canSplit: null, neighbour: null };
		return <DockRail dev3={dev3} taskId={taskId} slot={defaultSide} slots={[]} hasOthers={false} drawer={drawer} panels={[]} menu={rail} />;
	}
	const offersTabs = restorable.length > 0 || entries.some((entry) => !dock.open.includes(entry.def.id) && panelOpenable(entry.def, task, taskId));

	return (
		<>
			{columns.map((column) => {
				const side = sideOf(column.slot);
				const index = open.indexOf(column);
				const others = widths.filter((_, at) => at !== index);
				const beside = columns.find((each) => each !== column && sideOf(each.slot) === side);
				// A second column: offered where this side has one that no lack of space folded, with a tab to leave behind.
				const splittable = !drawer && !beside && column.slots.every((slot) => sideOf(slot) === side) && column.tabs.filter((tab) => tab.def.arrangeable).length > 1;
				const canSplit = !splittable ? null : fits(columns.length + 1) ? "yes" : "narrow";
				// Where a tab lands across the chat: a column that is there, a shown one first, else the inner slot.
				const there = otherSide(side);
				const opposite = columns.filter((each) => sideOf(each.slot) === there);
				const across = drawer || !fits(2) ? null : ((opposite.find((each) => each.shown) ?? opposite[0])?.home ?? there);
				// What lies between an inner column and the pane's edge.
				const outer = column.slot === side ? columns.find((each) => each.slot === outerOf(side)) : undefined;
				const edge = !outer ? 0 : outer.shown ? widths[open.indexOf(outer)] + HANDLE_WIDTH : RAIL_WIDTH;
				const resize = (width: number | null) => {
					const next: Partial<Record<DockSlot, number | null>> = { [column.slot]: width };
					// A squeezed neighbour keeps what it shows, or all shrink again and miss the handle.
					if (width !== null) for (const [at, each] of open.entries()) if (at !== index && widths[at] < wanted[at]) next[each.slot] = widths[at];
					setTaskDockWidths(taskId, next);
				};
				const maxWidth = (total: number) => {
					const max = maxDockWidth(total - taken, dev3);
					if (index === -1 || others.length === 0) return max;
					const room = dockRoom(total - explorerWidth, open.length) - others.reduce((sum, width) => sum + width, 0);
					return Math.max(MIN_WIDTH, Math.min(max, room));
				};
				const acrossWidth = (panelId: string) => {
					const width = widthOf(there, panelId);
					const rest = column.tabs.length > 1 ? widths : others;
					return rest.length > 0 ? fitDockColumns([...rest, width], dockRoom(free, rest.length + 1))[rest.length] : width;
				};
				// A lone panel needs no strip unless it can be closed or moved, or the menu has a tab to offer.
				const showStrip = dev3 || columns.length > 1 || offersTabs || column.tabs.length > 1 || column.tabs.some((tab) => tab.def.arrangeable || panelClosable(tab.def, taskId));
				return (
					<DockColumn
						key={column.key}
						dev3={dev3}
						scope={{ ...scope, row: column.tabs, front: column.front, slot: column.slot, slots: column.slots, home: column.home, across, canSplit, neighbour: beside?.home ?? null }}
						shown={column.shown}
						drawer={drawer}
						hasOthers={columns.length > 1}
						showStrip={showStrip}
						width={widths[index] ?? 0}
						edge={edge}
						maxWidth={maxWidth}
						onResize={resize}
						acrossWidth={acrossWidth}
						onBody={setBodyOf[column.key]}
					/>
				);
			})}
		</>
	);
}
