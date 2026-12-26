/**
 * Builds `dev3 task watch` snapshots from state dev3 already holds: the boards, the
 * in-memory activity clock, prompt ledger, turn reports and approval registry, the PR
 * cache the poller wrote, and the agent message logs (time and subject only). It
 * never writes, never polls GitHub, and never reads transcripts or terminal text.
 */

import type { Project, Task } from "../shared/types";
import { getTaskTitle, parentTaskIdOf } from "../shared/types";
import { mainPaneEntry } from "../shared/main-pane-entry";
import { refUri, projectRefQualifier } from "../shared/task-refs";
import {
	TASK_WATCH_SNAPSHOT_VERSION,
	deriveWatchItem,
	isActionable,
	plainLine,
	sortWatchItems,
	type TaskWatchItem,
	type TaskWatchReport,
	type TaskWatchSnapshot,
	type WatchApprovalObservation,
	type WatchEventRef,
	type WatchObservation,
} from "../shared/task-watch";
import type { AgentMessageLogRow } from "../shared/agent-message-log";
import { allBoards } from "./task-lineage";
import { lastTaskActivity } from "./task-activity";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { paneTurnReport } from "./extra-agent-exit-state";
import { listPendingApprovalSummaries } from "./agent-requests";
import { readAgentMessageLog } from "./agent-message-log";
import { evaluateLaunchAfter, isPrMerged, prerequisiteMembers, prNumberOf } from "./launch-after";
import type { WatchDependency } from "../shared/task-watch-obligations";
import { readLedger } from "./harness/ledger";
import { runLockLive } from "./harness/lock";
import { workBeside } from "./harness/beside";
import { DEV3_HOME } from "./paths";
import { harnessConversationKey } from "../shared/harness-chats";
import { harnessTaskDataDir } from "../shared/project-storage";
import { isDev3Variant } from "../shared/dev3-agent";
import { primaryChat } from "./harness-sender";
import { findTaskByRef, parseSeqRef, resolveTaskAcrossProjects, taskMatchesSeqRef } from "./cli-socket/task-resolution";

/** How many recent message-log rows per board are scanned for reports; bounds the cost on busy boards. */
export const WATCH_MESSAGE_SCAN_LIMIT = 2000;

const PROCESS_STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);

/** The parent ref resolves to no task the caller can see. */
export class TaskWatchParentNotFoundError extends Error {
	constructor(ref: string) {
		super(`Task not found: ${ref}`);
		this.name = "TaskWatchParentNotFoundError";
	}
}

export interface TaskWatchSnapshotParams {
	/** Task id, id prefix, `seq:N` or `seq:<project>/N`. */
	parentRef: string;
	/** Scopes a bare `seq:N` to one board, as every task-targeting command does. */
	projectId?: string;
	includeClosed?: boolean;
	now?: number;
	/** Explicitly followed tasks (task watch memory); keys resolve across every board. */
	followed?: ReadonlyArray<{ projectId: string; taskId: string }>;
	/** `${projectId}:${taskId}` keys hidden from the default list unless `includeMuted`. */
	muted?: ReadonlySet<string>;
	includeMuted?: boolean;
	/** Called once the parent is resolved, so memory is read for exactly that task; overrides followed/muted. */
	watchMemory?: (parentTaskId: string) => Promise<{ followed: ReadonlyArray<{ projectId: string; taskId: string }>; muted: ReadonlySet<string>; dependsOn?: ReadonlyMap<string, readonly WatchTarget[]> }>;
}

type WatchTarget = { projectId: string; taskId: string };
type Board = { project: Project; tasks: Task[] };

async function resolveParent(ref: string, projectId: string | undefined, boards: Board[]): Promise<{ project: Project; task: Task }> {
	if (projectId) {
		const board = boards.find((b) => b.project.id === projectId);
		if (!board) throw new TaskWatchParentNotFoundError(ref);
		const seq = parseSeqRef(ref);
		const task = seq === null ? findTaskByRef(board.tasks, ref) : board.tasks.find((t) => taskMatchesSeqRef(t, seq)) ?? null;
		if (!task) throw new TaskWatchParentNotFoundError(ref);
		return { project: board.project, task };
	}
	const found = await resolveTaskAcrossProjects(ref).catch((err) => {
		if (String(err).includes("Ambiguous")) throw err;
		return null;
	});
	if (!found) throw new TaskWatchParentNotFoundError(ref);
	return found;
}

function groupSizes(boards: Board[]): Map<string, number> {
	const sizes = new Map<string, number>();
	for (const { tasks } of boards) for (const t of tasks) if (t.groupId) sizes.set(t.groupId, (sizes.get(t.groupId) ?? 0) + 1);
	return sizes;
}

function variantIndexOf(task: Task, sizes: ReadonlyMap<string, number>): number | null {
	return task.groupId !== null && (sizes.get(task.groupId) ?? 0) > 1 ? task.variantIndex : null;
}

/** Newest child→parent report and parent→child message per child, from each involved board's log. */
function messageIndex(projects: Project[], parentIds: ReadonlySet<string>) {
	const reports = new Map<string, TaskWatchReport>();
	const fromParent = new Map<string, string>();
	for (const project of projects) {
		let rows: AgentMessageLogRow[];
		try {
			rows = readAgentMessageLog(project, WATCH_MESSAGE_SCAN_LIMIT).rows;
		} catch {
			continue;
		}
		for (const row of rows) {
			if (row.status === "not-delivered" || row.kind === "scheduled") continue;
			if (row.fromTaskId && parentIds.has(row.toTaskId) && !reports.has(row.fromTaskId)) {
				reports.set(row.fromTaskId, { at: row.at, subject: row.subject ? plainLine(row.subject).slice(0, 120) : null, messageId: row.messageId ?? null });
			} else if (row.fromTaskId && parentIds.has(row.fromTaskId)) {
				const seen = fromParent.get(row.toTaskId);
				if (!seen || Date.parse(row.at) > Date.parse(seen)) fromParent.set(row.toTaskId, row.at);
			}
		}
	}
	return { reports, fromParent };
}

function approvalsByTask(): Map<string, WatchApprovalObservation[]> {
	const out = new Map<string, WatchApprovalObservation[]>();
	const add = (taskId: string, entry: WatchApprovalObservation) => out.set(taskId, [...(out.get(taskId) ?? []), entry]);
	for (const request of listPendingApprovalSummaries()) {
		add(request.taskId, { kind: request.kind, requestId: request.requestId, createdAt: request.createdAt, role: "target" });
		if (request.kind === "launch" && request.requesterTaskId && request.requesterTaskId !== request.taskId) {
			add(request.requesterTaskId, { kind: "launch", requestId: request.requestId, createdAt: request.createdAt, role: "requester", targetTitle: request.taskTitle });
		}
	}
	return out;
}

/** The dev3 chat that is this task's primary, when it still exists and the harness is on. */
function primaryHarnessChat(task: Task): string | null {
	const id = primaryChat(task);
	return id && (task.harnessChats ?? []).some((chat) => chat.id === id) ? id : null;
}

/** What a dev3 Agent task's chats do: a turn while a live dev3 holds a run lock, else what `workBeside` finds. Read-only: stat, read, pid check. */
function harnessWork(project: Project, task: Task): WatchObservation["harnessWork"] {
	if (!isDev3Variant(task) && !primaryHarnessChat(task)) return null;
	try {
		const keys = [task.id, ...(task.harnessChats ?? []).map((chat) => harnessConversationKey(task.id, chat.id))];
		const dirs = keys.map((key) => harnessTaskDataDir(DEV3_HOME, project, key));
		if (dirs.some((dir) => runLockLive(dir))) return "turn";
		return dirs.some((dir) => workBeside(readLedger(dir), dir)) ? "background" : "none";
	} catch {
		return null;
	}
}

function observe(
	project: Project,
	task: Task,
	relation: WatchObservation["relation"],
	readerProjectId: string,
	sizes: ReadonlyMap<string, number>,
	approvals: ReadonlyMap<string, WatchApprovalObservation[]>,
	messages: ReturnType<typeof messageIndex>,
): WatchObservation {
	const activity = lastTaskActivity(task.id);
	const mainPane = mainPaneEntry(task.sessionState?.panes ?? [])?.paneId ?? null;
	const turn = mainPane ? paneTurnReport(task.id, mainPane) : null;
	return {
		task: { ...task, title: getTaskTitle(task), customTitle: null },
		projectName: project.name,
		ref: refUri({ kind: "task", number: task.seq, project: project.id === readerProjectId ? undefined : projectRefQualifier(project.id) }),
		relation,
		variantIndex: variantIndexOf(task, sizes),
		customColumns: project.customColumns ?? [],
		lastActivityMs: activity > 0 ? activity : null,
		approvals: approvals.get(task.id) ?? [],
		prompts: agentPromptLedger.openPromptSummaries(task.id).map(({ paneId, sessionId, toolName, openedAt }) => ({ paneId, sessionId, toolName, openedAt })),
		lastReport: messages.reports.get(task.id) ?? null,
		lastParentMessageAt: messages.fromParent.get(task.id) ?? null,
		prMerged: isPrMerged(task),
		prNumber: prNumberOf(task),
		mainTurn: turn,
		harnessWork: harnessWork(project, task),
		primaryChatId: primaryHarnessChat(task),
	};
}

/**
 * What a watched task waits for: the parent's memo, then its own armed "start after" condition. States come from the
 * boards alone; a dependency no board holds any more is `gone`, never assumed done.
 */
function dependenciesOf(board: Board, task: Task, memo: readonly WatchTarget[], boards: Board[], readerProjectId: string): WatchDependency[] {
	const refOf = (project: Project, seq: number) => refUri({ kind: "task", number: seq, project: project.id === readerProjectId ? undefined : projectRefQualifier(project.id) });
	const named = memo.map(({ projectId, taskId }): WatchDependency => {
		for (const { project, tasks } of boards) {
			const on = tasks.find((each) => each.id === taskId);
			if (!on) continue;
			const state = on.status === "completed" ? "done" : on.status === "cancelled" ? "cancelled" : isPrMerged(on) ? "merged" : "open";
			return { ref: refOf(project, on.seq), state, via: "memo" };
		}
		return { ref: `seq:${projectId.slice(0, 8)}/0`, state: "gone", via: "memo" };
	});
	const after = task.launchAfter;
	if (!after) return named;
	const ref = refOf(board.project, after.seq);
	if (named.some((dependency) => dependency.ref === ref)) return named;
	const verdict = evaluateLaunchAfter(after, prerequisiteMembers(after, board.tasks)).kind;
	return [...named, { ref, state: verdict === "fire" ? "done" : verdict === "abandon" ? "cancelled" : "open", via: "start-after" }];
}

/** The same for one task, for a memo write's answer. Never writes. */
export async function watchDependenciesFor(project: Project, task: Task, memo: readonly WatchTarget[], readerProjectId: string): Promise<WatchDependency[]> {
	const boards = await allBoards();
	return dependenciesOf(boards.find((board) => board.project.id === project.id) ?? { project, tasks: [task] }, task, memo, boards, readerProjectId);
}

/** The one snapshot builder: `list --json`, the native tool and wake all read this. Never writes. */
export async function loadTaskWatchSnapshot(params: TaskWatchSnapshotParams): Promise<TaskWatchSnapshot> {
	const now = params.now ?? Date.now();
	const boards = await allBoards();
	const { project: parentProject, task: parentTask } = await resolveParent(params.parentRef, params.projectId, boards);
	const remembered = params.watchMemory ? await params.watchMemory(parentTask.id) : null;
	const followed = remembered?.followed ?? params.followed ?? [];
	const muted = remembered?.muted ?? params.muted;
	const sizes = groupSizes(boards);

	// The parent is its whole variant group: a child created by any variant belongs to the group.
	const parentGroup = parentTask.groupId
		? (boards.find((b) => b.project.id === parentProject.id)?.tasks ?? []).filter((t) => t.id === parentTask.id || (t.seq === parentTask.seq && t.groupId === parentTask.groupId))
		: [parentTask];
	const parentIds = new Set(parentGroup.map((t) => t.id));

	const picked = new Map<string, { project: Project; task: Task; relation: WatchObservation["relation"] }>();
	for (const { project, tasks } of boards) {
		for (const task of tasks) {
			const parentId = parentTaskIdOf(task);
			if (parentId && parentIds.has(parentId)) picked.set(task.id, { project, task, relation: "child" });
		}
	}
	for (const target of followed) {
		if (picked.has(target.taskId) || parentIds.has(target.taskId)) continue;
		for (const { project, tasks } of boards) {
			const task = tasks.find((t) => t.id === target.taskId);
			if (task) {
				picked.set(task.id, { project, task, relation: "followed" });
				break;
			}
		}
	}

	let closedHidden = 0;
	const visible = [...picked.values()].filter(({ project, task }) => {
		if (!params.includeMuted && muted?.has(`${project.id}:${task.id}`)) return false;
		const closed = task.status === "completed" || task.status === "cancelled";
		if (closed && !params.includeClosed) {
			closedHidden++;
			return false;
		}
		return true;
	});

	const logProjects = new Map<string, Project>([[parentProject.id, parentProject]]);
	for (const { project } of visible) logProjects.set(project.id, project);
	const messages = messageIndex([...logProjects.values()], parentIds);
	const approvals = approvalsByTask();

	const items: TaskWatchItem[] = sortWatchItems(visible.map(({ project, task, relation }) => {
		const item = deriveWatchItem(observe(project, task, relation, parentProject.id, sizes, approvals, messages), PROCESS_STARTED_AT);
		const memo = remembered?.dependsOn?.get(`${project.id}:${task.id}`) ?? [];
		if (item.closed || (!memo.length && !task.launchAfter)) return item;
		const board = boards.find((each) => each.project.id === project.id) ?? { project, tasks: [task] };
		return { ...item, dependencies: dependenciesOf(board, task, memo, boards, parentProject.id) };
	}));

	const limits: string[] = [];
	if (now - PROCESS_STARTED_AT < 30 * 60_000) {
		limits.push(`activity, prompts, turns and approvals are observed in memory since the app started ${Math.max(0, Math.round((now - PROCESS_STARTED_AT) / 60_000))}m ago`);
	}

	return {
		v: TASK_WATCH_SNAPSHOT_VERSION,
		observedAt: new Date(now).toISOString(),
		parent: {
			taskId: parentTask.id,
			projectId: parentProject.id,
			projectName: parentProject.name,
			seq: parentTask.seq,
			variantIndex: variantIndexOf(parentTask, sizes),
			title: plainLine(getTaskTitle(parentTask)),
		},
		items,
		counts: { shown: items.length, actionable: items.filter(isActionable).length, closedHidden },
		limits,
	};
}

/**
 * The current events of any one task (child or not, open or closed, any board), as the
 * watch memory needs them for `ack --all` and snooze baselines. Never writes.
 */
export async function watchEventsFor(project: Project, task: Task): Promise<{ closed: boolean; events: WatchEventRef[] }> {
	const boards = await allBoards();
	const sizes = groupSizes(boards);
	const parentId = parentTaskIdOf(task);
	// Reports land in the parent's board log; `origin.projectId` is only a hint, so find the parent by id.
	const parentBoard = parentId ? boards.find((b) => b.tasks.some((t) => t.id === parentId)) : undefined;
	const messages = messageIndex([...new Set([project, parentBoard?.project].filter((p): p is Project => !!p))], new Set(parentId ? [parentId] : []));
	const item = deriveWatchItem(observe(project, task, "followed", project.id, sizes, approvalsByTask(), messages), PROCESS_STARTED_AT);
	return { closed: item.closed, events: item.events };
}
