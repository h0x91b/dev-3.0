/**
 * What every dev3 harness turn carries beside the user's message (H4c): the task's env for the agent's bash, and a
 * system prompt with the harness protocol plus the task's recent notes, read fresh so a note added mid-task reaches
 * the very next turn. The user's response style is read fresh too; the turn sends it as a message, not system text.
 */
import { harnessChatId, harnessOwnerTaskId } from "../shared/harness-chats";
import { chatHandoff } from "./harness-chat-store";
import { dev3AgentProofEnv, harnessSenderEnv, speaksForTask } from "./harness-sender";
import { isDev3Variant } from "../shared/dev3-agent";
import { harnessTaskWatchHost, taskWatchAllowed, topicsAllowed } from "./harness-task-watch";
import { autonomyOn, autonomyRules } from "../shared/coordinator-autonomy";
import { readAutonomy } from "./harness/autonomy-store";
import { harnessTaskWatchBackend } from "./harness-task-watch-backend";
import { harnessLaterRules, harnessSkillBodyFor } from "../shared/agent-skill-content";
import { harnessProgressCadence } from "../shared/harness-progress";
import { harnessResponseStyle } from "../shared/harness-response-style";
import { kindListText, kindsForProject } from "../shared/harness-subagent-kinds";
import { renderRecentNotesContext } from "../shared/recent-notes-context";
import { artifactsDisabled, COORDINATOR_DIGGING_RULES, inUsersFolder, isCoordinatorTask, presetPromptForTaskType, presetPromptSourceForTaskType, taskProtocolMode, type ProtocolMode, type Task } from "../shared/types";
import * as data from "./data";
import { FIRST_COORDINATOR_RULES, folderNote, JOB_CLOSES_ITSELF } from "./first-coordinator";
import { dev3TaskEnv, harnessClaudeDir } from "./harness-task-env";
import { leftOutFolders } from "./git";
import type { HarnessTurnContext } from "./harness/conversation";
import type { OpenAtStart } from "./harness/start-checklist";
import type { HarnessOfferHost } from "./harness/offer-tool";
import { readSubagentKinds } from "./harness/subagent-kind-store";
import { createLogger } from "./logger";
import { loadSettings } from "./settings";
import { getUserIdleSeconds } from "./user-activity";
import { loadTurnProfile } from "./user-profile-store";

const log = createLogger("harness-turn-context");
/** What the start checklist still asks for, as the board has it. */
const openAtStart = (task: Task, mode: ProtocolMode): OpenAtStart => ({
	...(mode === "worktree" ? { branch: true as const } : {}),
	...(!task.titleEditedByUser && !task.customTitle?.trim() && (/^Scratch — /.test(task.title) || /(…|\.\.\.)$/.test(task.title)) ? { title: true as const } : {}),
	...(task.overview?.trim() ? {} : { overview: true as const }),
});
/** What a coordinator gets from the start. */
const TASK_COMMAND_RULES = ["tasks", "message"] as const;

/** Loaded at the first call: the service reaches the terminal delivery path, which a turn itself never needs. */
function messageOffers(ids: { projectId: string; taskId: string }): HarnessOfferHost {
	let offers: Promise<ReturnType<typeof import("./message-offers/service").offerHost>> | undefined;
	return {
		async call(call) {
			if ("tasks" in call) {
				const { createPermissionCard } = await import("./permission-requests/service");
				return createPermissionCard(ids, call).catch((error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) }));
			}
			return (await (offers ??= import("./message-offers/service").then((m) => m.offerHost(ids)))).call(call);
		},
	};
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
	const { section: profile, topics: profileTopics } = await loadTurnProfile(task.foreignCode === true);
	// This turn IS the dev3 task's own agent: it gets the proof that lets its commands speak for the task.
	const dev3Own = isDev3Variant(task) && !chatId;
	const ownAgent = { chatId, ...(dev3Own ? { dev3Agent: true as const } : {}) };
	const settings = await loadSettings();
	const taskWatch = await harnessTaskWatchHost({
		task,
		speaksForTask: speaksForTask(task, ownAgent),
		backend: harnessTaskWatchBackend,
		liveTask: () => data.getTask(project, task.id),
		liveSpeaksForTask: (live) => speaksForTask(live, ownAgent),
		userIdleSeconds: getUserIdleSeconds,
	});
	const progress = harnessProgressCadence(task);
	const own = readSubagentKinds();
	// The digging rules are here alone: only dev3's own agent has the `subagent` tool they name.
	// A brief the user wrote governs alone, so nothing built-in is added to it.
	const builtInRules = isCoordinatorTask(task) && speaksForTask(task, ownAgent) && presetPromptSourceForTaskType("coordinator", project, settings) === "built-in";
	// The user's own switches, so they stand beside a brief the user wrote too.
	const autonomy = taskWatchAllowed(task, speaksForTask(task, ownAgent)) ? `\n\n${autonomyRules(autonomyOn(readAutonomy(), project.id).kinds)}` : "";
	const leads = isCoordinatorTask(task) && !task.foreignCode && speaksForTask(task, ownAgent);
	// The whole role on every turn: a compaction, a promotion or a move from a terminal takes it out of the conversation.
	const brief = isCoordinatorTask(task) && speaksForTask(task, ownAgent) ? `\n\n${presetPromptForTaskType("coordinator", project, settings)}${builtInRules ? `\n\n${COORDINATOR_DIGGING_RULES}` : ""}${leads && task.quietStart ? `\n\n${FIRST_COORDINATOR_RULES}` : ""}` : "";
	const ends = task.coordinatorJob && speaksForTask(task, ownAgent) && inUsersFolder(project, task) ? `\n\n${JOB_CLOSES_ITSELF}` : "";
	const folder = leads && task.quietStart ? await folderNote(project.name, task.worktreePath) : null;
	// After everything that stays the same: a job that moved on re-sends only what follows it.
	const jobs = leads ? await import("./coordinator-jobs").then(({ jobsNote }) => jobsNote({ projectId: project.id, taskId: task.id })).catch((error: unknown) => {
		log.warn("A coordinator's turn runs without its job list", { taskId: task.id.slice(0, 8), error: String(error) });
		return null;
	}) : null;
	const leftOut = await leftOutFolders(task.worktreePath).catch(() => null);
	const mode = taskProtocolMode(project, task);
	const artifactsOff = artifactsDisabled(project, settings);
	// A coordinator's work is other tasks: holding its first command to show the rules would only cost it a step.
	const taskRules = isCoordinatorTask(task) && speaksForTask(task, ownAgent) ? `\n\n${TASK_COMMAND_RULES.map((rule) => harnessLaterRules(mode)[rule]).join("\n\n")}` : "";
	const protocol = harnessSkillBodyFor(mode, artifactsOff);
	return {
		...(progress ? { progress } : {}),
		...(taskWatch ? { taskWatch } : {}),
		...(topicsAllowed(task, speaksForTask(task, ownAgent), () => settings) ? { topics: true as const } : {}),
		...(speaksForTask(task, ownAgent) ? { ownTask: true as const } : {}),
		// Only for the coordinator dev3 itself opened: elsewhere the launch dialog stays.
		...(leads && task.quietStart ? { startsJobs: true as const } : {}),
		...(task.foreignCode ? {} : { messageOffers: messageOffers(ids) }),
		...(profileTopics.length ? { profileTopics } : {}),
		responseStyle: harnessResponseStyle(settings.harnessResponseStyle),
		...(own.status === "ok" ? { subagentKinds: kindListText(kindsForProject(own.kinds, project.id)) } : {}),
		taskEnv: { ...await dev3TaskEnv(project, task, task.worktreePath, task.branchName), ...harnessSenderEnv(task.id, chatId), ...(dev3Own ? dev3AgentProofEnv(task.id) : {}) },
		claudeDir: await harnessClaudeDir(project, task, task.worktreePath),
		...(handoff?.summary ? { handoffSummary: handoff.summary } : {}),
		laterRules: { ...(speaksForTask(task, ownAgent) ? { open: openAtStart(task, mode) } : {}), mode, own: [task.id, `seq:${task.seq}`], ...(artifactsOff ? { artifactsOff: true as const } : {}), ...(taskRules ? { given: TASK_COMMAND_RULES } : {}) },
		appendSystemPrompt: [{ part: "protocol", text: `${protocol}${taskRules}${brief}${autonomy}${ends}` }, ...(profile ? [{ part: "profile" as const, text: profile }] : []), ...(notes || folder || jobs || leftOut ? [{ part: "notes" as const, text: [leftOut, notes, folder, jobs].filter(Boolean).join("\n\n") }] : [])],
	};
}
