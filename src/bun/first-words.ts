import { isCoordinatorTask, presetPromptForTaskType, type Task, withoutPresetPrompt } from "../shared/types";
import * as data from "./data";
import { loadSettings } from "./settings";

/** A dev3 coordinator has its brief in every turn's system prompt, so a description that starts with that very text is sent without it. */
export async function firstWords(task: Task): Promise<string> {
	if (!isCoordinatorTask(task)) return task.description;
	const brief = presetPromptForTaskType("coordinator", await data.getProject(task.projectId), await loadSettings());
	return withoutPresetPrompt(task.description, brief).trim() || task.description;
}
