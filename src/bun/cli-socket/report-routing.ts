/**
 * Where a report goes when the task that asked for it has finished: up the chain of creators to the next task that can
 * take it, then to the board's only coordinator, and with neither into a note for the user. See
 * `decisions/2026/12/26/reports-to-finished-creators-move-up.md`.
 */
import { formatTaskRefFor } from "../../shared/task-refs";
import { getTaskTitle, isCoordinatorTask, parentTaskIdOf, type AgentMessageSource, type Project, type Task } from "../../shared/types";
import * as data from "../data";
import { boardPorts } from "../board-operations/runtime";
import { addNote } from "../board-operations/task-notes";
import { AGENT_ACTOR } from "../board-operations/types";
import { resolveTaskAcrossProjects } from "./task-resolution";
import { log } from "./shared";

export type Located = { project: Project; task: Task };

export const isFinished = (task: Task) => task.status === "completed" || task.status === "cancelled";

/** The creators of `task`, nearest first. */
export async function creatorsOf(task: Task): Promise<Located[]> {
	const chain: Located[] = [];
	const seen = new Set([task.id]);
	for (let id = parentTaskIdOf(task); id && !seen.has(id);) {
		seen.add(id);
		const found = await resolveTaskAcrossProjects(id).catch(() => null);
		if (!found || found.task.id !== id) break;
		chain.push(found);
		id = parentTaskIdOf(found.task);
	}
	return chain;
}

/**
 * Live tasks that may take a report `sender` addressed to its finished creator `target`, best first; null when the
 * target is no creator of the sender, whose message is then refused as before.
 */
export async function reportRecipients(sender: Located, target: Task): Promise<Located[] | null> {
	if (!isFinished(target) || sender.task.id === target.id) return null;
	const chain = await creatorsOf(sender.task);
	const at = chain.findIndex(({ task }) => task.id === target.id);
	if (at < 0) return null;
	const live = chain.slice(at + 1).filter(({ task }) => !isFinished(task) && task.status !== "todo");
	const coordinators = (await data.loadTasks(sender.project))
		.filter((task) => isCoordinatorTask(task) && !isFinished(task) && task.status !== "todo" && task.id !== sender.task.id);
	// Several coordinators: dev3 does not guess whose work this is.
	if (coordinators.length === 1 && !live.some(({ task }) => task.id === coordinators[0].id)) live.push({ project: sender.project, task: coordinators[0] });
	return live;
}

/** The first line the new recipient reads: why a report it never asked for is here. */
export function reroutedText(text: string, target: Task, recipientProjectId: string): string {
	return `[dev3] This was sent to ${formatTaskRefFor(target.seq, target.projectId, recipientProjectId)}, "${getTaskTitle(target)}", which has finished. It is passed to you as the next live task above it.\n\n${text}`;
}

/** Nobody is left to read it: the report stays as a note on the sender's task, and the user is called to it. */
export async function keepReportForUser(sender: Located, target: Task, report: { subject: string; text: string }): Promise<string> {
	const ref = formatTaskRefFor(target.seq, target.projectId, sender.project.id);
	const { note } = await addNote(boardPorts, sender.project, sender.task.id, `Report for you (${ref} has finished): ${report.subject}\n\n${report.text}`, AGENT_ACTOR);
	const { raiseTurnAttention } = await import("../turn-attention");
	await raiseTurnAttention(sender.project, sender.task, `A report waits for you in this task's notes: ${report.subject}`)
		.catch((error) => log.warn("Could not call the user to a kept report", { taskId: sender.task.id.slice(0, 8), error: String(error) }));
	return note.id;
}

export function reportSender(source: AgentMessageSource | null): Promise<Located | null> {
	return source ? resolveTaskAcrossProjects(source.taskId).catch(() => null) : Promise.resolve(null);
}
