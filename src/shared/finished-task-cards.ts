import { getTaskTitle, TERMINAL_STATUSES, type Task } from "./types";

/**
 * How much of a completed or cancelled task `getTasks` sends to the UI. History is 98% of a large board's bytes
 * and the board draws only its cards. Absent means `whole`: that is what a page opened before this existed asks for.
 */
export type FinishedTaskDetail = "card" | "card-and-moves" | "whole";

export function isFinishedTask(task: Pick<Task, "status">): boolean {
	return TERMINAL_STATUSES.includes(task.status);
}

function toCard(task: Task, detail: FinishedTaskDetail): Task {
	const {
		notes: _notes, sharedArtifacts: _artifacts, sharedImages: _images, review: _review, history: _history,
		sessionState: _session, mergeCompletionPrompt: _prompt, completedDiffStats: _diff, statusDurations: _durations,
		movements, prStatusCache, ...card
	} = task;
	return {
		...card,
		// A card offers to show a description only when it says more than the title.
		description: task.description === getTaskTitle(task) ? task.description : "",
		cardOnly: "bare",
		...(prStatusCache ? { prStatusCache: { ...prStatusCache, checks: [] } } : {}),
		...(detail === "card-and-moves" && movements ? { movements } : {}),
	};
}

export function cardsForFinishedTasks(tasks: Task[], detail: FinishedTaskDetail): Task[] {
	return detail === "whole" ? tasks : tasks.map((task) => (isFinishedTask(task) ? toCard(task, detail) : task));
}

/**
 * A fresh list of cards must not take back what this page already loaded: a task that did not change since keeps its
 * whole record or its description. Returns `incoming` itself when it holds no cards.
 */
export function keepLoadedDetails(known: readonly Task[] | undefined, incoming: Task[]): Task[] {
	if (!known || !incoming.some((task) => task.cardOnly === "bare")) return incoming;
	const loaded = new Map(known.filter((task) => task.cardOnly !== "bare").map((task) => [task.id, task]));
	return incoming.map((task) => {
		if (task.cardOnly !== "bare") return task;
		const before = loaded.get(task.id);
		if (!before || before.updatedAt !== task.updatedAt || before.status !== task.status) return task;
		return before.cardOnly ? { ...task, description: before.description, cardOnly: before.cardOnly } : before;
	});
}

export function withFinishedDescriptions(tasks: Task[], projectId: string, descriptions: Readonly<Record<string, string>>): Task[] {
	return tasks.map((task) =>
		task.projectId === projectId && task.cardOnly === "bare" ? { ...task, description: descriptions[task.id] ?? "", cardOnly: "described" } : task);
}
