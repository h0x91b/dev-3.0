import * as data from "./data";
import { changeTaskLabels } from "./board-operations/labels";
import { boardPorts } from "./board-operations/runtime";
import { updateTaskMetadata } from "./board-operations/task-metadata";
import { AGENT_ACTOR } from "./board-operations/types";
import type { OwnTaskDetails } from "./harness/own-task-tool";
import type { HarnessTopicReply } from "./harness/topic-tool";
import { harnessOwnerTaskId } from "../shared/harness-chats";
import { getTaskTitle } from "../shared/types";

/** Writes what `describe_task` said about the conversation's own task, by the rules every agent's edit follows. */
export async function describeOwnTask({ projectId, taskId: conversation }: { projectId: string; taskId: string }, details: OwnTaskDetails): Promise<HarnessTopicReply> {
	const taskId = harnessOwnerTaskId(conversation);
	const project = await data.getProject(projectId);
	const board = project.labels ?? [];
	const wanted = (details.labels ?? []).map((name) => ({ name, id: board.find((label) => label.name.toLowerCase() === name.toLowerCase())?.id }));
	const labelIds = wanted.flatMap(({ id }) => (id ? [id] : []));
	const missing = wanted.filter(({ id }) => !id).map(({ name }) => name);
	const notes: string[] = [];
	if (details.title !== undefined || details.overview !== undefined) {
		const change = { ...(details.title !== undefined ? { title: { value: details.title } } : {}), ...(details.overview !== undefined ? { overview: details.overview } : {}) };
		const { rejected } = await updateTaskMetadata(boardPorts, project, taskId, change, AGENT_ACTOR);
		if (rejected.includes("title")) notes.push("The title stays: the user wrote it.");
	}
	if (labelIds.length) await changeTaskLabels(boardPorts, project, taskId, { mode: "add", labelIds }, AGENT_ACTOR);
	if (missing.length) notes.push(`This board has no label ${missing.join(", ")}.`);
	const task = await data.getTask(project, taskId);
	const names = board.filter((label) => task.labelIds?.includes(label.id)).map((label) => label.name);
	return { ok: true, text: [`Title: ${getTaskTitle(task)}`, `Overview: ${task.overview ?? "none"}`, `Labels: ${names.join(", ") || "none"}`, `Labels of this board: ${board.map((label) => label.name).join(", ") || "none"}`, ...notes].join("\n") };
}
