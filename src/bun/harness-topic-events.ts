/**
 * The real seams of a topic's linked event (`harness/topic-actions.ts`): Task Watch for what is present, and the
 * feeds dev3 already has for when a request may be over.
 */
import { onAgentRequestResolved } from "./agent-requests";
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
	onChange: (listener) => {
		const offs = [
			onAgentRequestResolved((taskIds) => listener({ taskIds })),
			agentPromptLedger.onPromptClosed((taskId) => listener({ taskIds: [taskId] })),
			data.onBoardChanged((projectId) => listener(projectId ? { projectId } : {})),
		];
		return () => {
			for (const off of offs) off();
		};
	},
});
