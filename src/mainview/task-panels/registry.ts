import type { Context } from "cordis";
import type { ComponentType } from "react";
import type { Project, Task } from "../../shared/types";
import type { TFunction } from "../i18n";
import type { TaskInlineDiffRequest } from "../components/task-inline-diff";
import { defineAppSlot } from "../plugins/root";
import { SlotRegistry, type SlotItem } from "../plugins/slot-registry";
import { reportSlotItemFailure } from "../plugins/runtime";

// Internal for now: no manifest kind declares `taskPanels`, so the extension guard
// unloads any extension that registers here (decisions/2026/11/21/task-panels-slot.md).
declare module "cordis" {
	interface Context {
		taskPanels: TaskPanelsRegistry;
	}
}

/**
 * Where an open panel stands right now:
 * - `docked`: the active tab of its task's dock, on screen;
 * - `inactive`: in an on-screen dock behind another tab;
 * - `undocked`: its task is on screen but there is no room for a dock (narrow viewport);
 * - `offscreen`: the route left its task, or the inline diff or immersive fullscreen covers it;
 * - `floating`: opened floating (`openTaskPanel(..., { floating: true })`): no tab, the panel draws itself as a lightbox.
 * The host shows only `docked` itself. The panel stays mounted in every state, so it keeps its state.
 */
export type TaskPanelPresentation = "docked" | "inactive" | "undocked" | "offscreen" | "floating";

export interface TaskPanelProps {
	ctx: Context;
	taskId: string;
	/** The task's record when it is in the loaded project, for panels that read it (review, live artifact, worktree). */
	task: Task | undefined;
	/** The task's project, when it is loaded. */
	project: Project | undefined;
	/** The loaded project's tasks, for panels that name other tasks. */
	tasks?: readonly Task[];
	presentation: TaskPanelPresentation;
	/** Closes this panel's tab for this task. */
	close: () => void;
	/** Opens the task's inline diff (a changed file's row); absent while the task is not the route's. */
	openDiff?: (request: TaskInlineDiffRequest) => void;
}

/** A count a panel's tab shows beside its title (Session: decisions waiting on the user); 0 shows nothing. */
export interface TaskPanelBadge {
	count: (taskId: string) => number;
	subscribe: (onChange: () => void) => () => void;
	/** What the count means, for screen readers: "2 waiting on you". */
	label: (t: TFunction, count: number) => string;
	/** News that asks for nothing: a dot with no number, beside the count. It changes with `subscribe` too. */
	dot?: Pick<TaskPanelBadge, "count" | "label">;
}

/** What the panel's subject is doing (Output: a dev server runs, or failed); null shows nothing. */
export interface TaskPanelStatus {
	get: (taskId: string) => "running" | "failed" | null;
	subscribe: (onChange: () => void) => () => void;
	label: (t: TFunction, status: "running" | "failed") => string;
}

/** One kind of panel the task dock can show, a tab per task it is open for. */
export interface TaskPanelDef extends SlotItem {
	title: (t: TFunction) => string;
	component: ComponentType<TaskPanelProps>;
	/** False: the tab has no ✕ and the panel closes itself (the artifact viewer's own Close). A function decides per task. */
	closable?: boolean | ((taskId: string) => boolean);
	/** True when the dock's menu may open this panel for the task. Absent: only its own trigger opens it. */
	openable?: (task: Task | undefined, conversationKey: string) => boolean;
	/** The user can move the tab to any column on its own and reorder it. */
	arrangeable?: boolean;
	/** False: an arrangeable tab the menu never hides in every task. */
	hideable?: false;
	/** A built-in tab that still folds into More when the strip is full, like an extension's (a conversation item). */
	foldable?: boolean;
	/** Also summed on the Show rail while the dock is hidden, so a hidden count is never lost. */
	badge?: TaskPanelBadge;
	/** A state dot on the tab, and on the Show rail while the dock is away. */
	status?: TaskPanelStatus;
	/** The dock's width while this tab is in front, until the user sizes the dock. */
	autoWidth?: number;
}

export class TaskPanelsRegistry extends SlotRegistry<TaskPanelDef> {
	constructor(ctx: Context) {
		super(ctx, "taskPanels", { kind: "contribute", noun: "task panel" });
	}
}

export const getTaskPanelsRegistry = defineAppSlot((root) => new TaskPanelsRegistry(root));

// Keyed on the def, so a reloaded panel with the same id reports again.
const reportedTitleFailures = new WeakSet<TaskPanelDef>();

/** Whether the dock's menu offers the panel for this task; a throwing `openable` counts as no. */
export function panelOpenable(def: TaskPanelDef, task: Task | undefined, conversationKey: string): boolean {
	if (!def.openable) return false;
	try {
		return def.openable(task, conversationKey);
	} catch (err) {
		reportSlotItemFailure("taskPanels", def.id, "callback", "openable() threw", err);
		return false;
	}
}

/** Whether the tab has a ✕ for this task. */
export function panelClosable(def: TaskPanelDef, taskId: string): boolean {
	return typeof def.closable === "function" ? def.closable(taskId) : def.closable !== false;
}

/** The task's count from `source`, the panel's badge or its dot; no source or a throwing `count` is none. */
export function panelBadgeCount(def: TaskPanelDef, taskId: string, source: Pick<TaskPanelBadge, "count"> | undefined): number {
	if (!source) return 0;
	try {
		const count = source.count(taskId);
		return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
	} catch (err) {
		reportSlotItemFailure("taskPanels", def.id, "callback", "badge.count() threw", err);
		return 0;
	}
}

/** A panel's tab label; a throwing `title` falls back to its id (logged once), so the tab stays closable. */
export function panelTitle(def: TaskPanelDef, t: TFunction): string {
	try {
		return def.title(t);
	} catch (err) {
		reportSlotItemFailure("taskPanels", def.id, "callback", "title() threw", err);
		if (!reportedTitleFailures.has(def)) {
			reportedTitleFailures.add(def);
			console.error(`[slots] title() of task panel ${def.id} threw; showing its id:`, err);
		}
		return def.id;
	}
}
