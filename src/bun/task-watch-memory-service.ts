import {
	annotateWatchSnapshot,
	overlayWatchMemory,
	WATCH_MAX_TARGETS,
	watchedTargets,
	WatchMemoryError,
	watchTargetKey,
	type WatchEventRef,
	type WatchHoldOn,
	type WatchMemoryFile,
	type WatchMemoryOp,
	type WatchMemoryOverlay,
	type WatchTargetKey,
	type WatchTargetMemory,
} from "../shared/task-watch-memory";
import { getTaskTitle, parentTaskIdOf, type Project, type Task, type TaskStatus } from "../shared/types";
import { formatTaskRef, parseTaskHandle } from "../shared/task-refs";
import { resolveTaskAcrossProjects, resolveTaskFromParams, taskNotFoundError } from "./cli-socket/task-resolution";
import { loadTaskWatchSnapshot, watchDependenciesFor, watchEventsFor } from "./task-watch-snapshot";
import type { WatchDependency } from "../shared/task-watch-obligations";
import { allBoards } from "./task-lineage";
import { readWakeFile } from "./task-watch-wake-store";
import type { TaskWatchSnapshot } from "../shared/task-watch";
import { loadWatchMemory, mutateWatchMemory } from "./task-watch-memory";

/**
 * The host API of Task Watch memory: the CLI's socket handlers and the native
 * tool both call these, so every surface resolves, validates and writes alike.
 */

export interface WatchTaskInfo {
	taskId: string;
	projectId: string;
	seq: number;
	title: string;
	status: TaskStatus;
}

/** How a caller names the watching parent and the watched target: id, id prefix, `seq:N` or `seq:proj/N`. */
export interface WatchRefs {
	parentRef: string;
	targetRef?: string;
	/** Board a bare `seq:N` target resolves on; absent = search every board. */
	targetProjectId?: string;
	/** Bare `seq:N` targets and dependencies mean the parent's own board, and no other is searched. */
	bareSeqOnParentBoard?: boolean;
	/** The task whose agent asks (its worktree, or the native tool's own task). A write must come from the parent itself. */
	requesterTaskId?: string;
}

/** An op as a caller sends it; the service fills baselines and event versions from what it observes. */
export type WatchMemoryRequestOp =
	| { kind: "follow"; expectation?: string; nextAction?: string }
	| { kind: "unfollow" }
	| { kind: "set"; expectation?: string | null; nextAction?: string | null; nextCheck?: string | null; hold?: { on: WatchHoldOn; reason?: string } | null; /** Task refs, resolved here like the target. */ dependsOn?: string[] | null }
	| { kind: "snooze"; until?: string }
	| { kind: "unsnooze" }
	| { kind: "ack"; all: true }
	| { kind: "ack"; events: Array<{ id: string; version?: string }> }
	| { kind: "forget" };

export interface WatchMemoryTargetView {
	parent: WatchTaskInfo;
	target: WatchTaskInfo;
	relation: "child" | "other";
	record: WatchTargetMemory | null;
	overlay: WatchMemoryOverlay;
	dependencies: WatchDependency[];
	/** Whether the parent asked for notices: without them a next check wakes nobody. */
	noticesOn: boolean;
	rev: number;
}

export interface WatchMemoryApplyView extends WatchMemoryTargetView {
	changed: boolean;
}

function describe(project: Project, task: Task): WatchTaskInfo {
	return { taskId: task.id, projectId: project.id, seq: task.seq, title: getTaskTitle(task), status: task.status };
}

async function resolveParent(ref: string): Promise<{ project: Project; task: Task }> {
	const trimmed = ref.trim();
	if (!trimmed) throw new WatchMemoryError("A parent task is required: run inside a task worktree or pass --parent <task>.");
	const found = await resolveTaskAcrossProjects(trimmed);
	if (!found) throw taskNotFoundError(trimmed);
	return found;
}

async function resolveOnParentBoard(seq: number, parentProject: Project): Promise<{ project: Project; task: Task }> {
	const found = await resolveTaskAcrossProjects(`seq:${parentProject.id}/${seq}`);
	if (!found) throw new WatchMemoryError(`No task seq:${seq} on this board. Name a task on another board as seq:<project>/${seq} or by its full id.`);
	return found;
}

async function resolveTarget(refs: WatchRefs, parent: { project: Project; task: Task }): Promise<{ project: Project; task: Task }> {
	const ref = refs.targetRef?.trim();
	if (!ref) throw new WatchMemoryError("Name the watched task.");
	const handle = refs.bareSeqOnParentBoard ? parseTaskHandle(ref) : null;
	const found = handle && !handle.project
		? await resolveOnParentBoard(handle.seq, parent.project)
		: await resolveTaskFromParams({ taskId: ref, ...(refs.targetProjectId ? { projectId: refs.targetProjectId } : {}) });
	if (found.task.id === parent.task.id) throw new WatchMemoryError("A task cannot watch itself.");
	return found;
}

/** Turn a request op into the pure op, against what the snapshot observes now. */
export function toWatchMemoryOp(
	op: WatchMemoryRequestOp,
	isChild: boolean,
	observed: { closed: boolean; events: WatchEventRef[] },
	dependsOn?: WatchTargetKey[] | null,
): WatchMemoryOp {
	switch (op.kind) {
		case "follow":
			return { kind: "follow", isChild, expectation: op.expectation, nextAction: op.nextAction };
		case "unfollow":
			return { kind: "unfollow", isChild };
		case "set":
			return { kind: "set", expectation: op.expectation, nextAction: op.nextAction, nextCheck: op.nextCheck, hold: op.hold, dependsOn };
		case "snooze":
			if (observed.closed) throw new WatchMemoryError("The task is closed; there is nothing to snooze.");
			return { kind: "snooze", until: op.until, baseline: observed.events };
		case "unsnooze":
			return { kind: "unsnooze" };
		case "ack": {
			if ("all" in op) {
				return { kind: "ack", events: observed.events };
			}
			// An event that is over between the digest and the ack leaves nothing to acknowledge.
			const events = op.events.flatMap(({ id, version }) => {
				if (version) return [{ id, version }];
				const seen = observed.events.find((event) => event.id === id);
				return seen ? [seen] : [];
			});
			return { kind: "ack", events };
		}
		case "forget":
			return { kind: "forget" };
	}
}

async function resolveDependencies(op: WatchMemoryRequestOp, refs: WatchRefs, parent: { project: Project; task: Task }): Promise<WatchTargetKey[] | null | undefined> {
	if (op.kind !== "set" || !op.dependsOn) return op.kind === "set" ? op.dependsOn as null | undefined : undefined;
	const keys: WatchTargetKey[] = [];
	for (const targetRef of op.dependsOn) {
		const { project, task } = await resolveTarget({ ...refs, targetRef }, parent);
		keys.push({ projectId: project.id, taskId: task.id });
	}
	return keys;
}

/** Closed tasks by memory key, read only when the file is at its cap: their memos make room for a live one. */
async function closedTargets(parentTaskId: string): Promise<ReadonlySet<string> | undefined> {
	const memory = await loadWatchMemory(parentTaskId);
	if (Object.keys(memory?.targets ?? {}).length < WATCH_MAX_TARGETS) return undefined;
	const closed = new Set<string>();
	for (const { project, tasks } of await allBoards()) {
		for (const task of tasks) if (task.status === "completed" || task.status === "cancelled") closed.add(watchTargetKey({ projectId: project.id, taskId: task.id }));
	}
	return closed;
}

async function noticesOn(parentTaskId: string): Promise<boolean> {
	const read = await readWakeFile(parentTaskId).catch(() => null);
	return read?.kind === "ok" && read.file.optIn?.enabled === true;
}

/** Read-only: the parent's record and overlay for one target. Reading acknowledges nothing. */
export async function readWatchMemoryTarget(refs: WatchRefs, nowMs: number = Date.now()): Promise<WatchMemoryTargetView> {
	const parent = await resolveParent(refs.parentRef);
	const target = await resolveTarget(refs, parent);
	const memory = await loadWatchMemory(parent.task.id);
	const observed = await watchEventsFor(target.project, target.task);
	const key = { projectId: target.project.id, taskId: target.task.id };
	return {
		parent: describe(parent.project, parent.task),
		target: describe(target.project, target.task),
		relation: parentTaskIdOf(target.task) === parent.task.id ? "child" : "other",
		record: memory?.targets[watchTargetKey(key)] ?? null,
		overlay: overlayWatchMemory({ ...key, ...observed }, memory, nowMs),
		dependencies: await watchDependenciesFor(target.project, target.task, memory?.targets[watchTargetKey(key)]?.dependsOn ?? [], parent.project.id),
		noticesOn: await noticesOn(parent.task.id),
		rev: memory?.rev ?? 0,
	};
}

/** Apply one op for the parent on one target, under the memory file's lock. */
export async function applyWatchMemory(refs: WatchRefs, op: WatchMemoryRequestOp, nowMs: number = Date.now()): Promise<WatchMemoryApplyView> {
	const parent = await resolveParent(refs.parentRef);
	if (refs.requesterTaskId && refs.requesterTaskId !== parent.task.id) {
		throw new WatchMemoryError(`A task writes only its own watch memory; ${formatTaskRef(parent.task.seq)} is another task. Drop --parent.`);
	}
	const target = await resolveTarget(refs, parent);
	const isChild = parentTaskIdOf(target.task) === parent.task.id;
	const observed = await watchEventsFor(target.project, target.task);
	const key = { projectId: target.project.id, taskId: target.task.id };
	const dependsOn = await resolveDependencies(op, refs, parent);
	const result = await mutateWatchMemory(parent.task.id, key, toWatchMemoryOp(op, isChild, observed, dependsOn), nowMs, await closedTargets(parent.task.id));
	const memory = await loadWatchMemory(parent.task.id);
	return {
		parent: describe(parent.project, parent.task),
		target: describe(target.project, target.task),
		relation: isChild ? "child" : "other",
		changed: result.changed,
		rev: result.rev,
		record: result.record,
		overlay: overlayWatchMemory({ ...key, ...observed }, memory, nowMs),
		dependencies: await watchDependenciesFor(target.project, target.task, result.record?.dependsOn ?? [], parent.project.id),
		noticesOn: await noticesOn(parent.task.id),
	};
}

/** Read-only: the parent's whole memory, for listing. */
export async function readWatchMemoryOf(parentRef: string) {
	const parent = await resolveParent(parentRef);
	return { parent: describe(parent.project, parent.task), memory: await loadWatchMemory(parent.task.id) };
}

/**
 * The watch snapshot with the parent's memory applied: followed tasks added, muted
 * children hidden unless `includeMuted`, each item's overlay attached. Read-only;
 * `dev3 task watch list` and the native tool both read this.
 */
export async function loadAnnotatedWatchSnapshot(params: {
	parentRef: string;
	projectId?: string;
	includeClosed?: boolean;
	includeMuted?: boolean;
	now?: number;
}): Promise<TaskWatchSnapshot> {
	const now = params.now ?? Date.now();
	let memory: WatchMemoryFile | null = null;
	const snapshot = await loadTaskWatchSnapshot({
		parentRef: params.parentRef,
		projectId: params.projectId,
		includeClosed: params.includeClosed,
		includeMuted: params.includeMuted,
		now,
		watchMemory: async (parentTaskId) => {
			memory = await loadWatchMemory(parentTaskId);
			const { explicit, muted } = watchedTargets(memory);
			return {
				followed: explicit,
				muted: new Set(muted.map(watchTargetKey)),
				dependsOn: new Map(Object.entries(memory?.targets ?? {}).flatMap(([key, record]) => (record.dependsOn ? [[key, record.dependsOn] as const] : []))),
			};
		},
	});
	return annotateWatchSnapshot(snapshot, memory, now);
}
