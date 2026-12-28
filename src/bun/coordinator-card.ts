/**
 * The card of a coordinator whose jobs run. Its own turns move it; between them it shows what its jobs
 * need of the user, so it never says "Has Questions" with no question. Also lets a job that waits its turn begin.
 */
import { isDev3Variant } from "../shared/dev3-agent";
import { harnessTaskDataDir } from "../shared/project-storage";
import { ACTIVE_STATUSES, isCoordinatorTask, parentTaskIdOf, taskUsesWorktree, type Project, type Task, type TaskStatus } from "../shared/types";
import { deliverStatus, waitingStatus } from "./card-delivery";
import * as data from "./data";
import { harnessIdleState } from "./harness/board";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { liveStorage } from "./project-storage-live";

const log = createLogger("coordinator-card");

const statusNow = (task: Task): TaskStatus => waitingStatus(task)?.status ?? task.status;

/** Where the jobs put their coordinator; null when it has none. */
export function statusFromJobs(jobs: readonly Task[]): TaskStatus | null {
	if (jobs.length === 0) return null;
	const statuses = jobs.map(statusNow);
	if (jobs.some((job, index) => statuses[index] === "user-questions" || (statuses[index] === "todo" && !job.coordinatorJobWaits))) return "user-questions";
	return statuses.includes("in-progress") ? "in-progress" : "review-by-user";
}

/** Jobs that work right in one folder and are not finished with it. */
export const busyInFolder = (project: Project, tasks: readonly Task[], except?: string): Task | null =>
	tasks.find((task) => task.id !== except && task.coordinatorJob && !taskUsesWorktree(project, task) && (statusNow(task) === "in-progress" || statusNow(task) === "user-questions")) ?? null;

/** Whether its jobs, not an ended turn, say where this card belongs. */
export async function followsJobs(project: Project, task: Task): Promise<boolean> {
	return isCoordinatorTask(task) && (await data.loadTasks(project)).some((job) => job.coordinatorJob && job.status !== "cancelled" && parentTaskIdOf(job) === task.id);
}

/** A job's card moved, or the coordinator's own turn ended. */
export async function jobsMoved(ids: { projectId: string; taskId: string }): Promise<void> {
	try {
		const project = await data.getProject(ids.projectId);
		const tasks = await data.loadTasks(project);
		const task = tasks.find(({ id }) => id === ids.taskId);
		if (!task) return;
		if (!busyInFolder(project, tasks)) {
			const next = tasks.filter((each) => each.coordinatorJobWaits && each.status === "todo").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
			if (next) await (await import("./coordinator-jobs")).startJob({ projectId: project.id, taskId: next.id });
		}
		await placeCoordinator(project, task.coordinatorJob ? parentTaskIdOf(task) : task.id);
		if (task.coordinatorJob) await (await import("./coordinator-jobs")).bringResult(project, task);
	} catch (error) {
		log.warn("A coordinator's card did not follow its jobs", { taskId: ids.taskId.slice(0, 8), error: String(error) });
	}
}

async function placeCoordinator(project: Project, id: string | null): Promise<void> {
	const tasks = await data.loadTasks(project);
	const own = tasks.find((task) => task.id === id);
	if (!own || !isCoordinatorTask(own) || !isDev3Variant(own) || own.hibernated || !ACTIVE_STATUSES.includes(own.status)) return;
	const status = statusFromJobs(tasks.filter((task) => task.coordinatorJob && parentTaskIdOf(task) === own.id && task.status !== "cancelled"));
	if (!status || statusNow(own) === status) return;
	// Its own turn, question or failure speaks for the card.
	const idle = harnessIdleState(harnessTaskDataDir(DEV3_HOME, liveStorage(project), own.id));
	if (!idle || idle.failed || idle.interrupted || idle.open?.length || idle.approval) return;
	await deliverStatus(own.id, { projectId: project.id, status, keepColumn: true, from: own, owns: isDev3Variant }).tried;
}
