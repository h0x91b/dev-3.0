/**
 * The real seams of dev3's close of a topic (`harness/topic-actions.ts`): Task Watch for what is present, the board,
 * and the feeds dev3 already has for when a request or a task may be over.
 */
import { agentPromptLedger } from "./agent-prompt-ledger";
import * as data from "./data";
import { createTopicEvents } from "./harness/topic-actions";

export const harnessTopicEvents = createTopicEvents({
	// Loaded on demand: the snapshot and its memory pull in far more than a conversation needs.
	watched: async (parentId) => {
		const { harnessTaskWatchBackend } = await import("./harness-task-watch-backend");
		return (await harnessTaskWatchBackend.view(parentId, { includeClosed: false, now: Date.now() })).items;
	},
	current: async (projectId, taskId) => {
		const found = await data.findTaskStrict(projectId, taskId);
		if (!found) return null;
		const { watchEventsFor } = await import("./task-watch-snapshot");
		const { closed, events } = await watchEventsFor(found.project, found.task);
		return closed ? null : events;
	},
	board: async (projectId) => {
		const project = await data.getProject(projectId);
		// Stamped before the read: a save that lands during it, or before dev3 acts on it, shows.
		const stamp = data.tasksFileStamp(project);
		const tasks = await data.loadTasksUnfiltered(project);
		return { tasks, current: () => stamp !== null && data.tasksFileStamp(project) === stamp };
	},
	onChange: (listener) => {
		const offs = [
			agentPromptLedger.onPromptClosed((taskId) => listener({ taskIds: [taskId] })),
			data.onBoardChanged((projectId) => listener(projectId ? { projectId } : {})),
		];
		return () => {
			for (const off of offs) off();
		};
	},
});
