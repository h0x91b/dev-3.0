import { ACTIVE_STATUSES, isTaskBulkResumable, isTaskDisconnected, type Project, type Task } from "../../shared/types";
import * as data from "../data";
import { routesToHarness } from "../harness-sender";
import { createLogger } from "../logger";
import { sendMessageImmediately } from "../scheduled-message-scheduler";
import { retryLatestHarnessTurn } from "./harness-conversation";
import { getPushMessage } from "./shared";

const log = createLogger("resume-stopped");

/** Plain prompt typed into a stopped terminal agent (or a harness chat with no retryable run). */
export const RESUME_STOPPED_PROMPT = "resume";

const BULK_CONCURRENCY = 4;

export interface ResumeStoppedTaskResult {
	resumed: boolean;
	task?: Task;
	reason?: string;
}

export interface ResumeStoppedTasksResult {
	resumed: number;
	failed: Array<{ taskId: string; projectId: string; seq: number; reason: string }>;
}

async function clearTurnFailure(project: Project, task: Task): Promise<Task> {
	if (!task.turnFailure) return task;
	const updated = await data.updateTask(project, task.id, { turnFailure: undefined });
	if (updated) {
		getPushMessage()?.("taskUpdated", { task: updated });
		return updated;
	}
	return task;
}

export async function resumeOneStoppedTask(project: Project, task: Task): Promise<ResumeStoppedTaskResult> {
	if (!ACTIVE_STATUSES.includes(task.status)) {
		return { resumed: false, reason: "Task is not active" };
	}
	if (task.hibernated) {
		return { resumed: false, reason: "Task is hibernated — wake it first" };
	}
	if (task.preparing || task.shuttingDown || isTaskDisconnected(task)) {
		return { resumed: false, reason: "Task session is not ready" };
	}

	if (routesToHarness(task, { kind: "agent" })) {
		try {
			const retried = await retryLatestHarnessTurn(project, task);
			if (retried) {
				const updated = await clearTurnFailure(project, task);
				return { resumed: true, task: updated };
			}
		} catch (err) {
			log.warn("Harness retry failed, falling back to resume message", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	}

	try {
		const delivery = await sendMessageImmediately(task, RESUME_STOPPED_PROMPT, null, null, {
			hold: false,
			origin: "user",
		});
		if (delivery.status === "not-delivered") {
			return { resumed: false, reason: delivery.detail || delivery.reason || "No live agent pane to resume" };
		}
		const updated = await clearTurnFailure(project, task);
		return { resumed: true, task: updated };
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		log.warn("Failed to resume stopped task", { taskId: task.id.slice(0, 8), error: reason });
		return { resumed: false, reason };
	}
}

async function runWithConcurrency<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		while (next < items.length) {
			const index = next++;
			await work(items[index]);
		}
	});
	await Promise.all(workers);
}

export const resumeStoppedHandlers = {
	async resumeStoppedTask(params: { projectId: string; taskId: string }): Promise<ResumeStoppedTaskResult> {
		const project = await data.getProject(params.projectId);
		const task = await data.getTask(project, params.taskId);
		return resumeOneStoppedTask(project, task);
	},

	async resumeStoppedTasks(params: { projectIds?: string[] }): Promise<ResumeStoppedTasksResult> {
		const [gitProjects, virtualProjects] = await Promise.all([
			data.loadProjects(),
			data.loadVirtualProjects(),
		]);
		const allProjects = [...gitProjects, ...virtualProjects];
		const filterIds = params.projectIds && params.projectIds.length > 0 ? new Set(params.projectIds) : null;
		const projects = filterIds ? allProjects.filter((p) => filterIds.has(p.id)) : allProjects;

		const targets: Array<{ project: Project; task: Task }> = [];
		for (const project of projects) {
			let tasks: Task[];
			try {
				tasks = await data.loadTasks(project);
			} catch (err) {
				log.warn("Could not read project tasks for bulk resume", { projectId: project.id.slice(0, 8), error: String(err) });
				continue;
			}
			for (const task of tasks) {
				if (isTaskBulkResumable(task)) {
					targets.push({ project, task });
				}
			}
		}

		let resumed = 0;
		const failed: ResumeStoppedTasksResult["failed"] = [];

		await runWithConcurrency(targets, BULK_CONCURRENCY, async ({ project, task }) => {
			const result = await resumeOneStoppedTask(project, task);
			if (result.resumed) {
				resumed++;
			} else {
				failed.push({
					taskId: task.id,
					projectId: project.id,
					seq: task.seq,
					reason: result.reason ?? "Could not resume",
				});
			}
		});

		return { resumed, failed };
	},
};
