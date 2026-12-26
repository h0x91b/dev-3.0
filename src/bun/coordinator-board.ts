/**
 * Collect the `<dev3-board>` snapshot a coordinator receives on every delivered
 * message.
 *
 * The contract and the rendering live in `shared/coordinator-board`; this module
 * only gathers the facts. The design constraint that shapes it: this runs on
 * EVERY message delivered to a coordinator task, so it must be cheap and it must
 * never throw — a snapshot that fails is a missing block, never a blocked agent.
 *
 * Everything here therefore comes out of `tasks.json`, which the caller has
 * already loaded. It deliberately does NOT ask tmux how quiet a task's terminal
 * is: that number is unusable on a real board, and asking cost a `list-panes`
 * per socket for the privilege of printing noise.
 */

import type { Project, Task } from "../shared/types";
import {
	compareTaskSortRank,
	DEFAULT_PRIORITY,
	getTaskTitle,
	isCoordinatorTask,
	STATUS_LABELS,
	type TaskStatus,
} from "../shared/types";
import {
	BOARD_FINISHED_ROWS,
	BOARD_FINISHED_WINDOW_MS,
	BOARD_MAX_ROWS,
	boardRowSignature,
	renderCoordinatorBoard,
	renderCoordinatorBoardDelta,
	type BoardDelta,
	type BoardRow,
	type BoardSnapshot,
} from "../shared/coordinator-board";
import { type BoardBaseline, boardBaseline, forgetBoardBaseline, setBoardBaseline } from "./coordinator-board-baselines";
import * as data from "./data";
import { createLogger } from "./logger";

const log = createLogger("coordinator-board");

/** A task the coordinator is managing right now: not parked in To Do, not finished. */
function isLive(status: TaskStatus): boolean {
	return status !== "todo" && status !== "completed" && status !== "cancelled";
}

function isFinished(status: TaskStatus): boolean {
	return status === "completed" || status === "cancelled";
}

/** When the task reached its terminal column. `movedAt` is that move; `updatedAt` is the floor. */
function finishedAt(task: Task): string {
	return task.movedAt ?? task.updatedAt;
}

/** Built-in column label, or the custom column's own name when the task sits in one. */
function columnOf(task: Task, project: Project): string {
	if (task.customColumnId) {
		const custom = project.customColumns?.find((c) => c.id === task.customColumnId);
		if (custom) return custom.name;
	}
	return STATUS_LABELS[task.status as TaskStatus] ?? task.status;
}

/**
 * When the task entered the column it is in now. `statusEnteredAt` is the
 * precise answer; `movedAt` covers tasks that predate it and also carries
 * custom-column moves, and `createdAt` is the floor for the oldest tasks. Same
 * fallback chain as `accumulateStatusDuration` and `dev3 doctor-worktrees`.
 */
function columnSince(task: Task): string | null {
	return task.statusEnteredAt ?? task.movedAt ?? task.createdAt ?? null;
}

function toRow(task: Task, project: Project, sharedSeqs: Set<number>): BoardRow {
	return {
		taskId: task.id,
		seq: task.seq,
		variantIndex: task.variantIndex ?? null,
		seqShared: sharedSeqs.has(task.seq),
		title: getTaskTitle(task),
		priority: task.priority ?? DEFAULT_PRIORITY,
		column: columnOf(task, project),
		hibernated: task.hibernated === true,
		draft: task.draft === true,
		columnSince: columnSince(task),
		finishedAt: isFinished(task.status as TaskStatus) ? finishedAt(task) : null,
	};
}

/**
 * Which seqs more than one LIVE task still answers to. Only those need the id in
 * parentheses: a variant group usually loses every member but one, and the
 * survivor keeps `variantIndex` forever while its seq is perfectly unambiguous
 * (the same reasoning as `agentReplyRef`). Finished siblings do not count — the
 * CLI resolves against the live board.
 */
function sharedSeqsOf(live: Task[]): Set<number> {
	const seen = new Map<number, number>();
	for (const task of live) seen.set(task.seq, (seen.get(task.seq) ?? 0) + 1);
	return new Set([...seen].filter(([, count]) => count > 1).map(([seq]) => seq));
}

/** A board older than this goes out whole again, the recovery for a context dev3 cannot see being lost. */
export const BOARD_FULL_REFRESH_MS = 60 * 60 * 1000;

/**
 * The board trailer for a message being delivered to `task`, or "" if it is not
 * a coordinator or nothing on its board changed since `recipient` last got one.
 * The first board, and one after its baseline was forgotten or went stale, is
 * whole; later ones list only the rows that changed. The baseline advances as
 * the trailer is built — a caller that then loses the trailer calls
 * `forgetBoardBaseline(recipient)`. Never throws and never blocks a delivery.
 */
export async function coordinatorBoardEpilogue(task: Task, recipient: string): Promise<string> {
	if (!isCoordinatorTask(task)) return "";
	try {
		const project = await data.getProject(task.projectId);
		const tasks = await data.loadTasks(project);
		return coordinatorBoardTrailer(project, tasks, recipient, new Date());
	} catch (err) {
		forgetBoardBaseline(recipient);
		log.warn("could not build the coordinator board trailer", {
			taskId: task.id.slice(0, 8),
			error: String(err),
		});
		return "";
	}
}

/** The pure part of {@link coordinatorBoardEpilogue}: decide full, delta or nothing, and advance the baseline. */
export function coordinatorBoardTrailer(project: Project, tasks: Task[], recipient: string, now: Date): string {
	const rows = collectBoardRows(project, tasks, now);
	const signatures = new Map<string, { signature: string; finished: boolean }>();
	for (const row of rows.live) signatures.set(row.taskId, { signature: boardRowSignature(row), finished: false });
	for (const row of rows.finished) signatures.set(row.taskId, { signature: boardRowSignature(row), finished: true });
	const at = now.toISOString();
	const previous = boardBaseline(recipient);
	const full = (finishedNews = 0) => {
		setBoardBaseline(recipient, { rows: signatures, at, fullAt: now.getTime() });
		return renderCoordinatorBoard(capBoard(project, rows, at, finishedNews), now);
	};
	if (!previous || now.getTime() - previous.fullAt >= BOARD_FULL_REFRESH_MS) return full();

	const changed = (row: BoardRow) => previous.rows.get(row.taskId)?.signature !== boardRowSignature(row);
	const live = rows.live.filter(changed);
	const finished = rows.finished.filter(changed);
	// A live task that left the board went back to To Do or was deleted. A finished one
	// that left only aged out of the 24-hour window, which is not news.
	const parked: BoardRow[] = [];
	const removed: BoardDelta["removed"] = [];
	const byId = new Map(tasks.map((t) => [t.id, t]));
	for (const [taskId, before] of previous.rows) {
		if (before.finished || signatures.has(taskId)) continue;
		const task = byId.get(taskId);
		if (task) parked.push(toRow(task, project, new Set()));
		else removed.push({ taskId, seq: seqOf(previous, taskId), seqShared: false, variantIndex: null });
	}
	const listed = live.length + parked.length + finished.length + removed.length;
	if (listed === 0) {
		setBoardBaseline(recipient, { ...previous, rows: signatures, at });
		return "";
	}
	// A delta that lists most of the board says less than the board itself.
	if (listed * 2 > rows.live.length + Math.min(rows.finished.length, Math.max(BOARD_FINISHED_ROWS, finished.length))) return full(finished.length);
	const shownLive = [...live, ...parked].slice(0, BOARD_MAX_ROWS);
	const shownFinished = finished.slice(0, Math.max(0, BOARD_MAX_ROWS - shownLive.length));
	const text = renderCoordinatorBoardDelta({
		at,
		since: previous.at,
		projectName: project.name,
		liveCount: rows.live.length,
		finishedCount: rows.finished.length,
		live: shownLive,
		finished: shownFinished,
		removed,
		omitted: live.length + parked.length + finished.length - shownLive.length - shownFinished.length,
	}, now);
	setBoardBaseline(recipient, { ...previous, rows: signatures, at });
	return text;
}

/** The seq a deleted task had, read back from the ref in its stored signature. */
function seqOf(baseline: BoardBaseline, taskId: string): number {
	const signature = baseline.rows.get(taskId)?.signature ?? "";
	const match = /<seq:(\d+)>/.exec(signature);
	return match ? Number(match[1]) : 0;
}

/** Every row the board has, before the cap: what the delta is computed over. */
export function collectBoardRows(project: Project, tasks: Task[], now: Date): { live: BoardRow[]; finished: BoardRow[] } {
	const nowMs = now.getTime();
	const live = tasks
		.filter((t) => isLive(t.status as TaskStatus))
		.sort((a, b) => compareTaskSortRank(a, b) || a.seq - b.seq);
	const finished = tasks
		.filter((t) => isFinished(t.status as TaskStatus))
		.filter((t) => nowMs - Date.parse(finishedAt(t)) <= BOARD_FINISHED_WINDOW_MS)
		.sort((a, b) => Date.parse(finishedAt(b)) - Date.parse(finishedAt(a)));
	const sharedSeqs = sharedSeqsOf(live);
	const row = (task: Task) => toRow(task, project, sharedSeqs);
	return { live: live.map(row), finished: finished.map(row) };
}

/**
 * Live rows are what the coordinator manages. Of the finished ones only the newest are listed, and every
 * one that is news (`finishedNews`: the rows are newest first); the board says how many more there are.
 */
function capBoard(project: Project, rows: { live: BoardRow[]; finished: BoardRow[] }, at: string, finishedNews = 0): BoardSnapshot {
	const live = rows.live.slice(0, BOARD_MAX_ROWS);
	const finished = rows.finished.slice(0, Math.min(Math.max(BOARD_FINISHED_ROWS, finishedNews), Math.max(0, BOARD_MAX_ROWS - live.length)));
	return {
		at,
		projectName: project.name,
		live,
		finished,
		finishedCount: rows.finished.length,
		omitted: rows.live.length - live.length,
	};
}

/**
 * Build the snapshot for a coordinator's own board. Never throws: the caller is
 * standing between an agent and a message it is owed.
 */
export function collectCoordinatorBoard(project: Project, tasks: Task[], now: Date): BoardSnapshot {
	return capBoard(project, collectBoardRows(project, tasks, now), now.toISOString());
}
