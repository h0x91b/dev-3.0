import { useState, useSyncExternalStore } from "react";
import { SlotErrorBoundary } from "../plugins/SlotHost";
import type { LiveArtifact, SharedArtifact, TaskStatus } from "../../shared/types";
import TaskArtifactViewer from "../components/TaskArtifactViewer";
import { getCachedGlobalSettings, patchGlobalSettings } from "../global-settings-cache";
import { requestTaskTerminalFocus } from "../terminal-focus-request";
import { isTouchPrimary } from "../utils/platform";
import { activeDockKey, closeTaskPanel, getTaskDockSeat, openTaskPanel, taskCanDock } from "./dock-store";
import type { TaskPanelProps } from "./registry";
import { PanelCrashed } from "./TaskPanelInstances";

export const ARTIFACT_PANEL_ID = "builtin:artifact";

/**
 * The one artifact viewer the app has open. `paneless`: opened from a surface with
 * no workspace behind it (the task detail modal, a task not on screen); such a viewer
 * is a popup for its whole life, it neither docks nor hides with the route.
 */
export interface ArtifactViewerState {
	taskId: string;
	projectId?: string;
	taskStatus?: TaskStatus;
	artifacts: SharedArtifact[];
	index: number;
	paneless?: boolean;
	live?: LiveArtifact;
	/** The task's main agent is dev3 Agent: a popup unless the user docked it (`dockDev3AgentArtifacts`). */
	dev3Agent?: boolean;
}

let viewer: ArtifactViewerState | null = null;
let viewerDock: string | null = null;
/** Bumped on every show, so a crashed viewer gets a fresh try the next time it is shown. */
let shown = 0;
let popupPreference = false;
let dev3Docked = false;
/** What had the keyboard before a dev3 Agent popup took it. */
let returnFocus: HTMLElement | null = null;
const listeners = new Set<() => void>();

function floats(state: ArtifactViewerState): boolean {
	return state.paneless === true || (state.dev3Agent ? !dev3Docked : popupPreference);
}

function notify(): void {
	for (const listener of listeners) listener();
}

/**
 * Keeps the viewer's panel open for its task, and only its task: one viewer app-wide.
 * Opening or republishing brings it to the front of the dock; in a dev3 Agent task, under the
 * popup preference, or paneless, it floats instead of taking a tab.
 */
function setViewer(next: ArtifactViewerState | null, reveal = false): void {
	const previous = viewerDock;
	if (next?.dev3Agent && floats(next) && !(viewer && floats(viewer))) {
		returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	}
	viewerDock = next && activeDockKey(next.taskId);
	viewer = next;
	if (next) shown++;
	if (previous && previous !== viewerDock) closeTaskPanel(previous, ARTIFACT_PANEL_ID);
	if (next && viewerDock) openTaskPanel(viewerDock, ARTIFACT_PANEL_ID, { floating: floats(next), reveal });
	notify();
}

/** `reveal`: the user opened it (a badge, a toast), so a closed drawer opens; an agent's publish only marks it. */
export function showArtifactViewer(next: ArtifactViewerState | ((previous: ArtifactViewerState | null) => ArtifactViewerState), { reveal = false }: { reveal?: boolean } = {}): void {
	setViewer(typeof next === "function" ? next(viewer) : next, reveal);
}

/** Closes the viewer and hands the keyboard back: the task's terminal when it is on screen, else the badge. */
export function closeArtifactViewer(): void {
	const taskId = viewer?.taskId;
	const dev3Popup = viewer?.dev3Agent && floats(viewer);
	setViewer(null);
	if (dev3Popup && taskId) return focusChat(taskId);
	const focusBadge = () => document.querySelector<HTMLButtonElement>("[data-testid='shared-artifacts-badge']")?.focus();
	requestAnimationFrame(() => {
		if (!taskId || getTaskDockSeat(activeDockKey(taskId)) === undefined) return focusBadge();
		if (activeDockKey(taskId) === taskId) requestTaskTerminalFocus(taskId, { currentPane: true });
		else document.querySelector<HTMLElement>(`[data-task-workspace="${CSS.escape(taskId)}"] [data-testid="harness-composer-input"]`)?.focus();
	});
}

/**
 * Hands the keyboard back to the chat a popup covered: the field that had it, caret and draft included,
 * else the composer. A phone gets no composer focus, which would open its keyboard.
 */
function focusChat(taskId: string): void {
	const before = returnFocus;
	returnFocus = null;
	requestAnimationFrame(() => {
		const typedIn = before?.isConnected && before.matches("textarea, input, [contenteditable='true']") && before.getClientRects().length > 0;
		// Opened from a dialog that is still up: the keyboard stays with it.
		if (typedIn || document.querySelector("[aria-modal='true']")) return before?.focus({ preventScroll: true });
		if (isTouchPrimary()) return;
		const composer = document.querySelector<HTMLElement>(`[data-task-workspace="${CSS.escape(taskId)}"] [data-testid="harness-composer-input"]`);
		(composer ?? document.querySelector<HTMLElement>("[data-testid='shared-artifacts-badge']"))?.focus({ preventScroll: true });
	});
}

export function getArtifactViewer(): ArtifactViewerState | null {
	return viewer;
}

/** Open for this task and visible somewhere, not waiting offscreen for its task to come back. */
export function isArtifactViewerShowing(taskId: string): boolean {
	if (viewer?.taskId !== taskId) return false;
	const staysOffTask = viewer.paneless || (floats(viewer) && !viewer.dev3Agent);
	return staysOffTask || (!!viewerDock && getTaskDockSeat(viewerDock) !== undefined);
}

/** `openArtifactsInPopup` (terminal agents), mirrored from Global Settings. Flipping it re-hosts the open viewer. */
export function setArtifactPopupPreference(enabled: boolean): void {
	if (popupPreference === enabled) return;
	popupPreference = enabled;
	if (viewer && viewerDock) openTaskPanel(viewerDock, ARTIFACT_PANEL_ID, { floating: floats(viewer) });
	notify();
}

/**
 * An artifact this task publishes now would cover its chat, so it must wait for the user
 * (`artifact-popup-gate.ts`). False for a terminal agent, a docked choice and a phone: they open as before.
 */
export function artifactPopupCoversChat(taskId: string, dev3Agent: boolean): boolean {
	if (!dev3Agent || dev3Docked) return false;
	const key = activeDockKey(taskId);
	return getTaskDockSeat(key) === undefined || taskCanDock(key);
}

/** `dockDev3AgentArtifacts`, mirrored from Global Settings. Flipping it re-hosts an open dev3 Agent viewer. */
export function setDev3ArtifactsDocked(docked: boolean): void {
	if (dev3Docked === docked) return;
	dev3Docked = docked;
	if (viewer?.dev3Agent && viewerDock) openTaskPanel(viewerDock, ARTIFACT_PANEL_ID, { floating: floats(viewer), reveal: true });
	notify();
}

/** The viewer's own button: applies at once, is remembered for every dev3 Agent task, rolls back when the save fails. */
export async function saveDev3ArtifactsDocked(docked: boolean): Promise<void> {
	setDev3ArtifactsDocked(docked);
	// The button is redrawn in the panel. Focus stays on it: in the chat it would close a laptop's drawer.
	if (docked) requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-testid='artifact-viewer-move']")?.focus({ preventScroll: true }));
	if (!(await patchGlobalSettings({ dockDev3AgentArtifacts: docked }))) {
		setDev3ArtifactsDocked(getCachedGlobalSettings()?.dockDev3AgentArtifacts === true);
	}
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function resetArtifactViewerForTests(): void {
	viewer = null;
	viewerDock = null;
	shown = 0;
	popupPreference = false;
	dev3Docked = false;
	returnFocus = null;
	notify();
}

/**
 * The dock's built-in artifact panel: the one viewer, docked in the panel's own element,
 * a popup when it floats or the task is on screen without a dock (narrow, immersive),
 * hidden while its task is off screen or another tab is in front.
 */
export function ArtifactPanel({ taskId, task, presentation }: TaskPanelProps) {
	const state = useSyncExternalStore(subscribe, getArtifactViewer);
	const docked = useSyncExternalStore(subscribe, () => dev3Docked);
	const [dock, setDock] = useState<HTMLDivElement | null>(null);
	if (!state || viewerDock !== taskId) return null;
	const inDock = presentation === "docked" || presentation === "inactive";
	const seat = getTaskDockSeat(taskId);
	// A dev3 Agent popup belongs to its chat: like the docked panel, it waits hidden while another task is on screen.
	const leftTask = presentation === "floating" && state.dev3Agent && !state.paneless && seat === undefined;
	const hidden = presentation === "inactive" || presentation === "offscreen" || leftTask;
	const phone = seat !== undefined && !taskCanDock(taskId);
	return (
		<>
			<div ref={setDock} className="min-h-0 min-w-0 flex-1 overflow-hidden" />
			<SlotErrorBoundary slot="taskPanels" resetKey={`${ARTIFACT_PANEL_ID}#${shown}`} fallback={() => <PanelCrashed onClose={closeArtifactViewer} floating={!inDock && !hidden} />}>
				<TaskArtifactViewer
					taskId={state.taskId}
					projectId={state.projectId}
					task={task}
					taskStatus={state.taskStatus}
					live={task?.liveArtifact ?? state.live}
					artifacts={state.artifacts}
					initialIndex={state.index}
					dock={inDock ? dock : null}
					offscreen={hidden}
					dev3Agent={state.dev3Agent && !phone}
					onMove={state.dev3Agent && !state.paneless && taskCanDock(taskId) ? () => void saveDev3ArtifactsDocked(!docked) : undefined}
					onClose={closeArtifactViewer}
				/>
			</SlotErrorBoundary>
		</>
	);
}
