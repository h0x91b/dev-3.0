import type { Project, Task, TaskStatus } from "../shared/types";
import { ACTIVE_STATUSES, isCoordinatorTask, isTaskAgentExited, taskSeqLabel } from "../shared/types";
import { parseDev3SessionName, sessionShortId } from "./tmux/session-names";

/** How many sessions a restore relaunches at once, and the pause after each: every agent spikes CPU and RAM while it boots. */
export const RESTORE_CONCURRENCY = 2;
export const RESTORE_STAGGER_MS = 1_500;

export interface RestoreTarget {
	taskId: string;
	projectId: string;
	seqLabel: string;
	/** The column the wake puts a card back in after hibernation parked it in Has Questions. */
	returnTo: TaskStatus | null;
}

/**
 * Only AI Review goes back: re-entering it restarts the review agent a resume does not bring back.
 * An In Progress agent wakes idle, its turn cut off, so Has Questions is the honest column for it.
 */
function parkedFrom(task: Task): TaskStatus | null {
	return task.status === "review-by-ai" && !task.customColumnId ? task.status : null;
}

export type RestoreOutcome = { kind: "resumed" } | { kind: "already-running" } | { kind: "partial"; detail: string };

export interface RestoreSummary {
	total: number;
	resumed: number;
	failed: Array<RestoreTarget & { reason: string }>;
}

/**
 * The tasks a tmux-server restart should bring back: a task terminal on this server whose agent
 * was still running. A hibernated task or a draft has no terminal to lose; an agent that had
 * already exited is left exited. Coordinators first, since they drive the rest.
 */
export function tasksToRestore(sessionNames: string[], boards: Array<{ project: Pick<Project, "id">; tasks: Task[] }>): RestoreTarget[] {
	const live = new Set<string>();
	for (const name of sessionNames) {
		const parsed = parseDev3SessionName(name);
		if (parsed?.kind === "task") live.add(parsed.shortId);
	}
	const picked: Array<RestoreTarget & { coordinator: boolean }> = [];
	for (const { project, tasks } of boards) {
		for (const task of tasks) {
			if (!live.has(sessionShortId(task.id))) continue;
			if (task.hibernated || task.draft || task.preparing || task.shuttingDown || !task.worktreePath || !ACTIVE_STATUSES.includes(task.status)) continue;
			if (!task.sessionState?.panes?.length || isTaskAgentExited(task)) continue;
			picked.push({ taskId: task.id, projectId: project.id, seqLabel: taskSeqLabel(task), returnTo: parkedFrom(task), coordinator: isCoordinatorTask(task) });
		}
	}
	picked.sort((a, b) => Number(b.coordinator) - Number(a.coordinator));
	return picked.map(({ coordinator: _, ...target }) => target);
}

interface RestoreDeps {
	resume: (target: RestoreTarget) => Promise<RestoreOutcome>;
	concurrency?: number;
	staggerMs?: number;
	sleep?: (ms: number) => Promise<void>;
}

/** Resumes every target, a few at a time; one failure is recorded and never stops the rest. */
export async function restoreTaskSessions(targets: RestoreTarget[], deps: RestoreDeps): Promise<RestoreSummary> {
	const concurrency = Math.max(1, deps.concurrency ?? RESTORE_CONCURRENCY);
	const staggerMs = deps.staggerMs ?? RESTORE_STAGGER_MS;
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const summary: RestoreSummary = { total: targets.length, resumed: 0, failed: [] };
	let next = 0;

	async function worker(): Promise<void> {
		while (next < targets.length) {
			const target = targets[next++];
			try {
				const outcome = await deps.resume(target);
				if (outcome.kind === "partial") summary.failed.push({ ...target, reason: outcome.detail });
				else summary.resumed++;
			} catch (err) {
				summary.failed.push({ ...target, reason: err instanceof Error ? err.message : String(err) });
			}
			if (next < targets.length && staggerMs > 0) await sleep(staggerMs);
		}
	}

	await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()));
	return summary;
}

/** One line per task that did not come back, for the summary toast. */
export function describeRestoreFailures(failed: RestoreSummary["failed"]): string {
	return failed.map((entry) => `#${entry.seqLabel}: ${entry.reason}`).join("; ");
}
