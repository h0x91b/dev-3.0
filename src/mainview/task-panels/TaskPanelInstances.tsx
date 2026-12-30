import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Project, Task } from "../../shared/types";
import { useT } from "../i18n";
import { createPortal } from "react-dom";
import { CordisContext } from "../plugins/react";
import { SlotErrorBoundary } from "../plugins/SlotHost";
import { isBuiltinItem, type SlotEntry } from "../plugins/slot-registry";
import { isTabShown, taskPanelSlot } from "./dock-layout";
import { closeTaskPanel, getTaskDocks, getTaskDockSeat, getTaskDockSeatsVersion, getTaskPanelSeat, isFrontTab, isTaskDockAway, subscribeTaskDocks } from "./dock-store";
import { getTaskPanelsRegistry, type TaskPanelDef, type TaskPanelPresentation } from "./registry";
import type { TaskInlineDiffRequest } from "../components/task-inline-diff";

function presentationOf(taskId: string, panelId: string, floating: boolean, registered: (id: string) => boolean): { presentation: TaskPanelPresentation; seat: HTMLElement | null } {
	if (floating) return { presentation: "floating", seat: null };
	const anyBody = getTaskDockSeat(taskId);
	// A dock the user hid (or a drawer left closed) waits like an offscreen one: no popup takes its place.
	if (anyBody === undefined || !isTabShown(taskId, panelId) || isTaskDockAway(taskId, taskPanelSlot(panelId))) return { presentation: "offscreen", seat: null };
	const seat = getTaskPanelSeat(taskId, panelId);
	// A panel whose column is not drawn yet waits offscreen; no body at all is a pane without a dock.
	if (!seat) return { presentation: anyBody ? "offscreen" : "undocked", seat: null };
	return { presentation: isFrontTab(taskId, panelId, registered) ? "docked" : "inactive", seat };
}

/** A host moved to another body loses its focus and scroll: notes both and returns what restores them. */
function holdView(host: HTMLElement): () => void {
	const active = document.activeElement;
	const focused = active instanceof HTMLElement && host.contains(active) ? active : null;
	const scrolled = [host, ...host.querySelectorAll<HTMLElement>("*")].filter((el) => el.scrollTop || el.scrollLeft).map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft }));
	return () => {
		for (const { el, top, left } of scrolled) {
			el.scrollTop = top;
			el.scrollLeft = left;
		}
		if (focused && document.activeElement === document.body) focused.focus({ preventScroll: true });
	};
}

function PanelInstance({ taskId, task, project, tasks, entry, presentation, seat, parking, openDiff }: {
	taskId: string;
	task: Task | undefined;
	project: Project | undefined;
	tasks: readonly Task[];
	entry: SlotEntry<TaskPanelDef>;
	presentation: TaskPanelPresentation;
	seat: HTMLElement | null;
	parking: HTMLElement;
	openDiff?: (request: TaskInlineDiffRequest) => void;
}) {
	// One element for the instance's whole life, moved between the dock and the
	// parking lot: React never sees its portal container change, so the panel
	// keeps its state across tab switches, task switches and narrow/immersive flips.
	const [host] = useState(() => {
		const el = document.createElement("div");
		el.className = "h-full min-h-0 min-w-0 flex flex-col";
		el.dataset.taskPanel = entry.def.id;
		return el;
	});
	// Kept while the host waits in the parking lot for its new body.
	const restoreView = useRef<(() => void) | null>(null);
	useLayoutEffect(() => {
		const target = seat ?? parking;
		if (target && host.parentElement !== target) {
			restoreView.current ??= holdView(host);
			target.appendChild(host);
		}
		host.hidden = presentation !== "docked";
		// The `flex` class outranks the `[hidden]` rule, so the attribute alone leaves a background tab drawn.
		host.style.display = host.hidden ? "none" : "";
		if (!host.hidden) {
			restoreView.current?.();
			restoreView.current = null;
		}
	}, [host, seat, parking, presentation]);
	useLayoutEffect(() => () => host.remove(), [host]);
	const Component = entry.def.component;
	const panelId = entry.def.id;
	return createPortal(
		<SlotErrorBoundary slot="taskPanels" resetKey={panelId} fallback={() => (isBuiltinItem(panelId) ? <PanelCrashed onClose={() => closeTaskPanel(taskId, panelId)} /> : <DropPanel taskId={taskId} panelId={panelId} />)}>
			<CordisContext.Provider value={entry.ctx}>
				<Component ctx={entry.ctx} taskId={taskId} task={task} project={project} tasks={tasks} presentation={presentation} close={() => closeTaskPanel(taskId, panelId)} openDiff={openDiff} />
			</CordisContext.Provider>
		</SlotErrorBoundary>,
		host,
	);
}

/**
 * A crashed built-in keeps its tab and says so in the body (bible §5.12), with a
 * Close so even a panel without a ✕ can be dismissed. `floating`: the panel had no
 * dock to say it in, so the notice is centred over the page, where its popup was.
 */
export function PanelCrashed({ onClose, floating = false }: { onClose: () => void; floating?: boolean }) {
	const t = useT();
	const notice = (
		<div role="alert" data-testid="task-panel-crashed" className={`flex items-center gap-3 rounded-xl px-4 py-3 text-sm text-danger ${floating ? "bg-overlay shadow-lg" : "m-3 bg-danger/10"}`}>
			<span>{t("taskDock.panelCrashed")}</span>
			<button type="button" onClick={onClose} className="ml-auto shrink-0 rounded-md px-2 py-1 underline underline-offset-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.96]">
				{t("common.close")}
			</button>
		</div>
	);
	if (!floating) return notice;
	return createPortal(<div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 glass-scrim">{notice}</div>, document.body);
}

/** A crashed extension panel vanishes from the dock: its tab closes. */
function DropPanel({ taskId, panelId }: { taskId: string; panelId: string }) {
	useEffect(() => closeTaskPanel(taskId, panelId), [taskId, panelId]);
	return null;
}

/**
 * Every open task panel, for every task, mounted once here at the app level. A
 * workspace pane only offers a seat (`TaskDock`); a panel whose task has no seat
 * waits hidden in the parking lot, still mounted.
 */
export default function TaskPanelInstances({ tasks, projects = [], diffTaskId, onOpenDiff }: {
	tasks: readonly Task[];
	projects?: readonly Project[];
	/** The task whose inline diff can open now (the route's), and how to open it. */
	diffTaskId?: string | null;
	onOpenDiff?: (request: TaskInlineDiffRequest) => void;
}) {
	const registry = getTaskPanelsRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const docks = useSyncExternalStore(subscribeTaskDocks, getTaskDocks);
	useSyncExternalStore(subscribeTaskDocks, getTaskDockSeatsVersion);
	const [parking] = useState(() => {
		const el = document.createElement("div");
		el.hidden = true;
		el.dataset.testid = "task-panels-parking";
		return el;
	});
	useLayoutEffect(() => {
		document.body.appendChild(parking);
		return () => parking.remove();
	}, [parking]);
	const byId = new Map(entries.map((entry) => [entry.def.id, entry]));
	const registered = (id: string) => byId.has(id);
	const instances = [];
	for (const [taskId, dock] of docks) {
		const ownerTaskId = harnessOwnerTaskId(taskId);
		const task = tasks.find((candidate) => candidate.id === ownerTaskId);
		const project = task ? projects.find((candidate) => candidate.id === task.projectId) : undefined;
		for (const panelId of dock.open) {
			const entry = byId.get(panelId);
			if (!entry) continue;
			const { presentation, seat } = presentationOf(taskId, panelId, dock.floating.includes(panelId), registered);
			instances.push(
				<PanelInstance key={`${taskId}\u0000${panelId}`} taskId={taskId} task={task} project={project} tasks={tasks} entry={entry} presentation={presentation} seat={seat} parking={parking} openDiff={ownerTaskId === diffTaskId ? onOpenDiff : undefined} />,
			);
		}
	}
	return <>{instances}</>;
}
