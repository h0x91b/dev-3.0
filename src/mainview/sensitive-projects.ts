/**
 * Sensitive projects — the privacy verdict every surface asks.
 *
 * `Project.sensitive` marks a project the user must not show on camera. The flag
 * is inert on its own: it only bites while streamer mode is on, and then it does
 * three things — the project's name and its tasks are masked, the project cannot
 * be entered, and none of its notifications reach the user.
 *
 * The set of sensitive ids lives in this module (published by `App.tsx` from the
 * project list) so a surface that only knows a `projectId` — the tmux session
 * list, a notification payload — can ask without threading the project list
 * through its props.
 *
 * Threat model is streamer mode's (decision 161): a viewer of a recording, not
 * someone with the DOM open. Masking is CSS blur and the values stay in the DOM;
 * the routing block is what actually prevents the leak.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Project } from "../shared/types";
import { isStreamerModeOn, useStreamerMode } from "./streamer-mode";

/** The blur class from index.css. Goes on the text container, never on the row. */
export const MASK_CLASS = "streamer-private";

export const SENSITIVE_PROJECTS_CHANGED_EVENT = "dev3:sensitiveProjectsChanged";

let sensitiveIds: ReadonlySet<string> = new Set();
/** False until the ids come from a loaded project list: before that an empty set means "unknown", not "none". */
let sensitiveIdsLoaded = false;
/** True once no project load is in flight, fetched or failed: dialogs stop waiting. */
let loadSettled = false;
const loadedWaiters = new Set<() => void>();

export function isProjectSensitive(project: Project | null | undefined): boolean {
	return Boolean(project?.sensitive);
}

/** Publish the sensitive project ids. Called by `App.tsx` on every project change; `loaded` is false until a project list was actually fetched. */
export function setSensitiveProjectIds(ids: string[], loaded: boolean): void {
	const loadedChanged = sensitiveIdsLoaded !== loaded;
	sensitiveIdsLoaded = loaded;
	loadSettled = loaded;
	if (loaded) releaseSensitiveProjectWaiters();
	const next = new Set(ids);
	if (!loadedChanged && next.size === sensitiveIds.size && [...next].every((id) => sensitiveIds.has(id))) return;
	sensitiveIds = next;
	window.dispatchEvent(new Event(SENSITIVE_PROJECTS_CHANGED_EVENT));
}

/** The load attempt is over, fetched or failed: stop holding dialogs, `isProjectMaskedForDisplay` decides. */
export function releaseSensitiveProjectWaiters(): void {
	loadSettled = true;
	for (const resolve of loadedWaiters) resolve();
	loadedWaiters.clear();
}

/**
 * Fail-closed verdict for text that names a project: in streamer mode a project is
 * masked when it is sensitive, and every project is while the list has not loaded.
 */
export function isProjectMaskedForDisplay(projectId: string | null | undefined): boolean {
	if (!isStreamerModeOn()) return false;
	return !sensitiveIdsLoaded || (!!projectId && sensitiveIds.has(projectId));
}

/**
 * Resolves once no project load is in flight: at once with streamer mode off, else
 * when the list is fetched or its load failed. A dialog replayed at startup waits on
 * this so it can name public boards. After a failure or `timeoutMs` it opens anyway
 * and `isProjectMaskedForDisplay` masks every board.
 */
export function whenSensitiveProjectsKnown(timeoutMs = 10_000): Promise<void> {
	if (loadSettled || !isStreamerModeOn()) return Promise.resolve();
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			loadedWaiters.delete(done);
			resolve();
		};
		const timer = setTimeout(done, timeoutMs);
		loadedWaiters.add(done);
	});
}

export function getSensitiveProjectIds(): ReadonlySet<string> {
	return sensitiveIds;
}

/** A project, or just its id — surfaces have one or the other, never both. */
export type ProjectRef = Project | string | null | undefined;

export interface ProjectPrivacy {
	/** Whether streamer mode is on for this client. */
	streamerMode: boolean;
	/** True when the project is sensitive AND streamer mode is on. */
	isLocked: (ref: ProjectRef) => boolean;
	/**
	 * `"streamer-private"` when the project must be masked, else `""`. An id masks
	 * in streamer mode until the project list has loaded: it fails closed.
	 */
	maskClass: (ref: ProjectRef) => string;
}

/** Reactive privacy verdict. Re-renders on streamer toggles and flag changes. */
export function useProjectPrivacy(): ProjectPrivacy {
	const streamerMode = useStreamerMode();
	const [ids, setIds] = useState(sensitiveIds);
	const [loaded, setLoaded] = useState(sensitiveIdsLoaded);
	useEffect(() => {
		function onChange() {
			setIds(sensitiveIds);
			setLoaded(sensitiveIdsLoaded);
		}
		onChange();
		window.addEventListener(SENSITIVE_PROJECTS_CHANGED_EVENT, onChange);
		return () => window.removeEventListener(SENSITIVE_PROJECTS_CHANGED_EVENT, onChange);
	}, []);

	const isLocked = useCallback(
		(ref: ProjectRef) => {
			if (!streamerMode || !ref) return false;
			return typeof ref === "string" ? ids.has(ref) : Boolean(ref.sensitive);
		},
		[streamerMode, ids],
	);
	const maskClass = useCallback(
		(ref: ProjectRef) => (isLocked(ref) || (streamerMode && !loaded && typeof ref === "string" && ref !== "") ? MASK_CLASS : ""),
		[isLocked, streamerMode, loaded],
	);
	return useMemo(() => ({ streamerMode, isLocked, maskClass }), [streamerMode, isLocked, maskClass]);
}

/**
 * Non-reactive verdict for event handlers — a push that arrives for a locked
 * project must not reach the screen at all. The backend drops these too; this
 * closes the window where its last privacy report is still in flight.
 */
export function isProjectSilencedForDisplay(projectId: string | null | undefined): boolean {
	if (!projectId || !isStreamerModeOn()) return false;
	return sensitiveIds.has(projectId);
}
