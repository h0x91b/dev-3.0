/**
 * Which coordinator takes a dev3 Agent task's question before the user, and what became of a conversation a question
 * waits for. decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md
 */
import { harnessChatId, harnessConversationKey, harnessOwnerTaskId } from "../shared/harness-chats";
import { getTaskTitle, isCoordinatorTask, type Task } from "../shared/types";
import { creatorsOf, isFinished } from "./cli-socket/report-routing";
import { findTaskStrict } from "./data";
import type { ConversationDeps } from "./harness/conversation";
import { primaryChat, speaksForTask } from "./harness-sender";
import { harnessTaskParked, harnessTaskTakesMessages, isPrimaryChat, loadHarnessTask } from "./rpc-handlers/harness-conversation";

type Ids = { projectId: string; taskId: string };

/** The conversation that speaks for a dev3 Agent task; null for a terminal agent's. */
function mainChat(task: Task): string | null {
	const chat = primaryChat(task);
	return chat ? harnessConversationKey(task.id, chat) : speaksForTask(task, { dev3Agent: true }) ? task.id : null;
}

/**
 * The nearest live coordinator above the task. Only the chat that speaks for the task asks it, never a coordinator or
 * somebody else's code. A terminal coordinator has no way to answer yet, so the user is asked.
 */
export async function coordinatorFor(ids: Ids): ReturnType<NonNullable<ConversationDeps["coordinatorFor"]>> {
	const { task } = await loadHarnessTask(ids);
	if (task.foreignCode || isCoordinatorTask(task) || !isPrimaryChat(task)) return null;
	const above = (await creatorsOf({ ...task, id: harnessOwnerTaskId(task.id) })).find((each) => isCoordinatorTask(each.task) && !isFinished(each.task));
	const chat = above && mainChat(above.task);
	if (!above || !chat || above.task.foreignCode) return null;
	const coordinator = { projectId: above.project.id, taskId: chat };
	return (await chatNow(coordinator))?.state === "live"
		? { coordinator: { ...coordinator, seq: above.task.seq, title: getTaskTitle(above.task) }, task: { seq: task.seq, title: getTaskTitle(task) } }
		: null;
}

/** False while a board cannot be read: nothing is over because of that. */
export async function chatDeleted(ids: Ids): Promise<boolean> {
	const found = await findTaskStrict(ids.projectId, harnessOwnerTaskId(ids.taskId)).catch(() => undefined);
	if (!found) return found === null;
	const chat = harnessChatId(ids.taskId);
	return !!chat && !found.task.harnessChats?.some(({ id }) => id === chat);
}

export async function chatNow(ids: Ids): ReturnType<NonNullable<ConversationDeps["chatNow"]>> {
	const loaded = await loadHarnessTask(ids).catch(() => null);
	if (!loaded) return null;
	return { ...loaded, state: harnessTaskTakesMessages(loaded.task) ? "live" : harnessTaskParked(loaded.task) ? "parked" : "gone" };
}
