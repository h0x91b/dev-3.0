/**
 * The permission questions of the dev3 Agent tasks below a coordinator, for its chat. Nothing is kept here: every read
 * asks the tasks' own conversations, so an answer given in either place closes the question in both.
 * decisions/2026/12/27/a-jobs-permission-question-in-its-coordinators-chat.md
 */
import { harnessConversationKey } from "../shared/harness-chats";
import type { TaskApproval } from "../shared/task-approvals";
import { getTaskTitle, isCoordinatorTask, parentTaskIdOf } from "../shared/types";
import * as data from "./data";
import { primaryChat } from "./harness-sender";
import { coordinatorFor } from "./question-coordinator";
import { harnessTaskTakesMessages, loadHarnessTask, openApproval } from "./rpc-handlers/harness-conversation";

export async function taskApprovals(source: { projectId: string; taskId: string }): Promise<TaskApproval[] | null> {
	const { task: own } = await loadHarnessTask(source);
	if (!isCoordinatorTask(own) || own.foreignCode) return null;
	const projects = (await data.loadProjects()).filter((project) => !project.deleted);
	const boards = await Promise.all(projects.map(async (project) => (await data.loadTasks(project).catch(() => [])).map((task) => ({ project, task }))));
	const found = await Promise.all(boards.flat().filter(({ task }) => parentTaskIdOf(task) && harnessTaskTakesMessages(task)).map(async ({ project, task }): Promise<TaskApproval | null> => {
		const chat = primaryChat(task);
		const ids = { projectId: project.id, taskId: chat ? harnessConversationKey(task.id, chat) : task.id };
		// The cheap question first: who coordinates it is read from every board.
		const approval = await openApproval(ids).catch(() => null);
		if (!approval) return null;
		const above = (await coordinatorFor(ids))?.coordinator;
		return above?.projectId === source.projectId && above.taskId === source.taskId ? { task: { ...ids, seq: task.seq, title: getTaskTitle(task) }, approval } : null;
	}));
	return found.filter((each) => each !== null).sort((a, b) => a.approval.parkedAt.localeCompare(b.approval.parkedAt));
}
