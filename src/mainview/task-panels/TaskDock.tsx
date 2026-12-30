import "../harness/conversation.css";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Task } from "../../shared/types";
import type { SlotEntry } from "../plugins/slot-registry";
import { isTabShown, orderDockTabs, otherSide, SIDES, taskPanelSide, useTaskDockSide, type TaskDockSide } from "./dock-layout";
import { dockedPanelIds, frontOf, getTaskDockSeatsVersion, isDockSideAway, isTaskDockDrawerOpen, isTaskDrawerAway, setTaskDockDrawerOpen, setTaskDockSeat, subscribeTaskDocks, useTaskDock, type TaskDockBodies } from "./dock-store";
import { DEV3_DRAWER_BELOW, DEV3_DRAWER_BELOW_FREE, dockPairRoom, fitDockPair, fitDockWidth, inheritedDockWidth, maxDockWidth, MIN_WIDTH, setTaskDockWidths, SPLIT_MIN_WIDTH, useTaskDockWidth } from "./dock-widths";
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

/**
 * The task workspace's side dock: up to two columns, one on each side of the chat, or one holding
 * every tab where two do not fit. It renders no panel itself: it publishes the column bodies as the
 * task's seat, and `TaskPanelInstances` moves the open panels into them.
 */
export default function TaskDock({ taskId, covered, canDock, task, dev3 = false, paneWidth = 0, explorerWidth = 0 }: TaskDockProps) {
	const dock = useTaskDock(taskId);
	const defaultSide = useTaskDockSide();
	// Hide, an open drawer and the tab layout all bump it.
	useSyncExternalStore(subscribeTaskDocks, getTaskDockSeatsVersion);
	const registry = getTaskPanelsRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const chosen = { left: useTaskDockWidth(taskId, "left"), right: useTaskDockWidth(taskId, "right") };

	const taken = dev3 ? explorerWidth : 0;
	const drawer = dev3 && paneWidth > 0 && (paneWidth < DEV3_DRAWER_BELOW || paneWidth - taken < DEV3_DRAWER_BELOW_FREE);
	const paneTotal = (paneWidth || window.innerWidth) - taken;
	const free = (paneWidth || window.innerWidth) - explorerWidth;
	const splitFits = !drawer && (paneWidth <= 0 || paneWidth - explorerWidth >= SPLIT_MIN_WIDTH);

	const visible = dockedPanelIds(dock)
		.map((id) => entries.find((entry) => entry.def.id === id))
		.filter((entry): entry is SlotEntry<TaskPanelDef> => !!entry && isTabShown(taskId, entry.def.id));
	const tabsOn = (side: TaskDockSide) => orderDockTabs(visible.filter((entry) => taskPanelSide(entry.def.id) === side));
	const sides = SIDES.filter((side) => visible.some((entry) => taskPanelSide(entry.def.id) === side));
	const merged = drawer || (sides.length === 2 && !splitFits);
	// "main" stands on the default side and keeps its element when the whole panel moves; a merged
	// panel whose tabs are all on one side stands there.
	const planned = merged
		? [{ key: "main", side: sides.length === 1 ? sides[0] : defaultSide, tabs: [...tabsOn("left"), ...tabsOn("right")] }]
		: [{ key: "main", side: defaultSide, tabs: tabsOn(defaultSide) }, { key: "other", side: otherSide(defaultSide), tabs: tabsOn(otherSide(defaultSide)) }];
	const sideAway = (side: TaskDockSide) => isDockSideAway(taskId, side);
	const away = (side: TaskDockSide) => (drawer ? isTaskDrawerAway(taskId) : merged ? sides.every(sideAway) : sideAway(side));
	const columns = planned
		.filter((column) => column.tabs.length > 0)
		.map((column) => ({
			...column,
			front: frontOf(taskId, (id) => column.tabs.some((tab) => tab.def.id === id)) ?? null,
			shown: !covered && canDock && !away(column.side),
		}));

	// The auto width is the front tab's, in a dev3 task only; every width is fitted here and never rewritten.
	// A width from before widths were per task stands where the one dock stood; 0 is the standard by choice.
	const widthOf = (side: TaskDockSide, panelId: string | null) => {
		const own = chosen[side] ?? (side === defaultSide ? inheritedDockWidth(dev3) : null);
		const auto = dev3 ? entries.find((entry) => entry.def.id === panelId)?.def.autoWidth : undefined;
		return fitDockWidth(own || auto || null, paneTotal, dev3);
	};
	const open = columns.filter((column) => column.shown);
	const wanted = open.map((column) => widthOf(column.side, column.front));
	const widths = open.length === 2 ? fitDockPair(wanted[0], wanted[1], dockPairRoom(free)) : wanted;

	const [owner] = useState(() => ({}));
	const [mainBody, setMainBody] = useState<HTMLDivElement | null>(null);
	const [otherBody, setOtherBody] = useState<HTMLDivElement | null>(null);
	const mergedSide = merged ? columns[0]?.side ?? defaultSide : null;
	useLayoutEffect(() => {
		const bodies: TaskDockBodies = {};
		for (const column of columns) {
			const body = column.key === "main" ? mainBody : otherBody;
			if (column.shown && body) bodies[column.side] = body;
		}
		setTaskDockSeat(taskId, owner, covered ? undefined : bodies.left || bodies.right ? bodies : null, { dockable: canDock, drawer, merged: mergedSide });
	});
	useLayoutEffect(() => () => setTaskDockSeat(taskId, owner, undefined), [taskId, owner]);
	// A pane that widens past the drawer leaves it closed, so narrowing again starts with the chat at full width.
	// So does a drawer with nothing left to show, or the next agent's panel would open it over the chat.
	const emptied = drawer && isTaskDockDrawerOpen(taskId) && isTaskDrawerAway(taskId);
	useEffect(() => {
		if (!drawer || emptied) setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
	}, [drawer, emptied, taskId]);

	if (covered || !canDock) return null;

	const scope = { taskId, task, entries, canCross: splitFits };
	const restorable = restorableTabs(taskId, task, entries);
	if (columns.length === 0) {
		// Every tab is hidden: one rail stays, to bring one back.
		if (restorable.length === 0) return null;
		const rail = { ...scope, row: [], front: null, side: defaultSide, canCross: false };
		return <DockRail dev3={dev3} taskId={taskId} side={defaultSide} merged hasOtherSide={false} drawer={drawer} panels={[]} menu={rail} />;
	}
	const offersTabs = restorable.length > 0 || entries.some((entry) => !dock.open.includes(entry.def.id) && panelOpenable(entry.def, task, taskId));

	return (
		<>
			{columns.map((column) => {
				const index = open.indexOf(column);
				const other = open.length === 2 && index !== -1 ? 1 - index : null;
				const beside = other === null ? null : widths[other];
				const resize = (width: number | null) => {
					// A squeezed neighbour keeps what it shows, or the pair shrinks again and misses the handle.
					const squeezed = width !== null && other !== null && widths[other] < wanted[other];
					setTaskDockWidths(taskId, { [column.side]: width, ...(squeezed && { [open[other].side]: widths[other] }) });
				};
				const maxWidth = (total: number) => {
					const max = maxDockWidth(total - taken, dev3);
					return beside === null ? max : Math.max(MIN_WIDTH, Math.min(max, dockPairRoom(total - explorerWidth) - beside));
				};
				const acrossWidth = (panelId: string) => {
					const to = otherSide(column.side);
					const there = open.findIndex((other) => other.side === to);
					if (there !== -1) return widths[there];
					const width = widthOf(to, panelId);
					return column.tabs.length > 1 ? fitDockPair(widths[index], width, dockPairRoom(free))[1] : width;
				};
				// A lone panel needs no strip unless it can be closed or moved, or the menu has a tab to offer.
				const showStrip = dev3 || columns.length > 1 || offersTabs || column.tabs.length > 1 || column.tabs.some((tab) => tab.def.arrangeable || panelClosable(tab.def, taskId));
				return (
					<DockColumn
						key={column.key}
						dev3={dev3}
						scope={{ ...scope, row: column.tabs, front: column.front, side: column.side }}
						shown={column.shown}
						drawer={drawer}
						merged={merged}
						hasOtherSide={columns.length === 2}
						showStrip={showStrip}
						width={widths[index] ?? 0}
						maxWidth={maxWidth}
						onResize={resize}
						acrossWidth={acrossWidth}
						onBody={column.key === "main" ? setMainBody : setOtherBody}
					/>
				);
			})}
		</>
	);
}
