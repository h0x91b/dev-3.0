/**
 * What every dev3 harness turn carries beside the user's message (H4c): the task's env for the agent's bash, and a
 * system prompt with the harness protocol plus the task's recent notes, read fresh so a note added mid-task reaches
 * the very next turn. The user's response style is read fresh too; the turn sends it as a message, not system text.
 */
import { harnessChatId, harnessOwnerTaskId } from "../shared/harness-chats";
import { chatHandoff } from "./harness-chat-store";
import { harnessSenderEnv, speaksForTask } from "./harness-sender";
import { harnessTaskWatchHost, type TaskWatchBackend } from "./harness-task-watch";
import { harnessSkillBodyFor } from "../shared/agent-skill-content";
import { harnessResponseStyle } from "../shared/harness-response-style";
import { renderRecentNotesContext } from "../shared/recent-notes-context";
import { taskProtocolMode } from "../shared/types";
import * as data from "./data";
import { dev3TaskEnv } from "./harness-task-env";
import type { HarnessTurnContext } from "./harness/conversation";
import { createLogger } from "./logger";
import { loadSettings } from "./settings";

const log = createLogger("harness-turn-context");

/**
 * The Task Watch backend the tool and digest answer from: the snapshot and memory services behind `dev3 task watch`.
 * Null until those services are part of this build, and then there is no tool and no digest.
 */
let taskWatchBackend: TaskWatchBackend | null = null;

export function setHarnessTaskWatchBackend(backend: TaskWatchBackend | null): void {
	taskWatchBackend = backend;
}

export async function harnessTurnContext(ids: { projectId: string; taskId: string }): Promise<HarnessTurnContext> {
	const project = await data.getProject(ids.projectId);
	const task = await data.getTask(project, harnessOwnerTaskId(ids.taskId));
	const chatId = harnessChatId(ids.taskId);
	if (!task?.worktreePath) {
		log.warn("Harness turn runs without the task's env or protocol: the task has no folder", { taskId: ids.taskId.slice(0, 8), found: !!task });
		return {};
	}
	const handoff = chatId ? chatHandoff(project, task, ids.taskId) : undefined;
	const notes = renderRecentNotesContext(task.notes ?? []);
	const settings = await loadSettings();
	const taskWatch = await harnessTaskWatchHost({
		task,
		speaksForTask: speaksForTask(task, { chatId }),
		backend: taskWatchBackend,
		liveTask: () => data.getTask(project, task.id),
		liveSpeaksForTask: (live) => speaksForTask(live, { chatId }),
	});
	return {
		...(taskWatch ? { taskWatch } : {}),
		responseStyle: harnessResponseStyle(settings.harnessResponseStyle),
		taskEnv: { ...await dev3TaskEnv(project, task, task.worktreePath, task.branchName), ...harnessSenderEnv(task.id, chatId) },
		...(handoff?.summary ? { handoffSummary: handoff.summary } : {}),
		appendSystemPrompt: [harnessSkillBodyFor(taskProtocolMode(project, task)), ...(notes ? [notes] : [])],
	};
}
