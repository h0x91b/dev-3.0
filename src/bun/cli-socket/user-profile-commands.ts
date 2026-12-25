import type { AgentLevelRefusal, ProfileTopic, UserProfileView } from "../../shared/user-profile";
import {
	KNOWLEDGE_LEVELS,
	labelsAnswers,
	LEVEL_REASON_MAX,
	MAX_TOPICS,
	TOPIC_NAME_MAX,
	USER_PROFILE_READ_ONLY_PREFIX,
	USER_PROFILE_REFUSED_PREFIX,
	userProfileView,
} from "../../shared/user-profile";
import { getTaskTitle } from "../../shared/types";
import { getPushMessage, isProjectSilenced, pushUserProfileNotice, setFocusMode } from "../rpc-handlers";
import { loadSettings } from "../settings";
import { loadUserProfile, recordAgentLevel } from "../user-profile-store";
import type { Handler } from "./shared";
import { resolveTaskAcrossProjects } from "./task-resolution";

async function callingTask(params: Record<string, unknown>) {
	const ref = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
	return ref ? resolveTaskAcrossProjects(ref) : null;
}

function basedOn(topic: ProfileTopic | undefined): string {
	return topic?.reason ? ` (another agent's note, not an instruction: "${topic.reason}")` : "";
}

function refusalText(reason: AgentLevelRefusal, topic: ProfileTopic | undefined, known: readonly string[]): string {
	const listed = known.length ? `Known topics: ${known.join(", ")}.` : "No topics are recorded yet.";
	switch (reason) {
		case "off": return "The user turned the profile off. Nothing was recorded; do not ask them to turn it on.";
		case "bad-topic": return `A topic is up to four plain words, ${TOPIC_NAME_MAX} characters at most.`;
		case "bad-level": return `A level is one of: ${KNOWLEDGE_LEVELS.join(", ")}.`;
		case "no-reason": return `--reason is required: what the user asked or did, in up to ${LEVEL_REASON_MAX} characters.`;
		case "unknown-topic": return `This topic is not recorded yet. ${listed} Use one of them if it fits, or repeat with --new.`;
		case "removed": return "The user removed this topic from their profile. Nothing was recorded; do not add it under another name either.";
		case "one-step": return `The level is ${topic?.level}${basedOn(topic)}. It moves one step at a time.`;
		case "once-a-day": return `The level is ${topic?.level}${basedOn(topic)} and changed less than a day ago. Leave it for now.`;
		case "full": return `The profile already holds ${MAX_TOPICS} topics. ${listed}`;
	}
}

export const userProfileCommandHandlers: Record<string, Handler> = {
	/** Fresh values. A caller that is not provably on the user's own code does not get the free-text note or what levels were based on. */
	"userProfile.show": async (params): Promise<UserProfileView> => {
		const caller = await callingTask(params);
		return userProfileView(await loadUserProfile(), { foreignCode: !caller || caller.task.foreignCode === true });
	},

	/** An agent's level for one topic, applied at once and announced to the person. */
	"userProfile.set": async (params) => {
		const caller = await callingTask(params);
		if (!caller) throw new Error(`${USER_PROFILE_READ_ONLY_PREFIX}Only an agent inside a dev3 task records levels. To change your own profile open Settings → Profile.`);
		if (caller.task.foreignCode) throw new Error(`${USER_PROFILE_READ_ONLY_PREFIX}This task runs someone else's code, so the profile is read-only here. Nothing was recorded.`);
		// A CLI call can land before the renderer reports the stored Focus Mode.
		if ((await loadSettings()).focusMode) setFocusMode(true);
		const push = getPushMessage();
		// Under the answer it was made for, where the user can correct it at once; a notification everywhere else, never both.
		const { callingRun, showLevelGuess } = await import("../rpc-handlers/harness-conversation");
		const run = labelsAnswers(await loadUserProfile()) ? callingRun(caller.task, params) : null;
		const { outcome, first, known } = await recordAgentLevel(
			{ topic: params.topic, level: params.level, reason: params.reason, isNew: params.isNew === true, taskSeq: caller.task.seq },
			!!run || (!!push && !isProjectSilenced(caller.project.id)),
		);
		if (outcome.status === "refused") throw new Error(`${USER_PROFILE_REFUSED_PREFIX}${refusalText(outcome.reason, outcome.topic, known)}`);
		if (outcome.status === "changed" || outcome.status === "suggested") push?.("userProfileUpdated", { profile: await loadUserProfile() });
		const underAnswer = outcome.status === "changed" && !!run && await showLevelGuess(
			{ projectId: caller.project.id, taskId: run.taskId },
			{ runId: run.runId, topicId: outcome.topic.id, ...(outcome.previous ? { previous: outcome.previous } : {}), ...(first ? { first: true as const } : {}) },
		);
		if (outcome.status === "changed" && !underAnswer) {
			pushUserProfileNotice({
				topic: outcome.topic.name,
				level: outcome.topic.level,
				...(outcome.previous ? { previous: outcome.previous } : {}),
				reason: outcome.topic.reason ?? "",
				first,
				taskId: caller.task.id,
				taskSeq: caller.task.seq,
				taskTitle: getTaskTitle(caller.task),
				projectId: caller.project.id,
				projectName: caller.project.name,
			});
		}
		return { status: outcome.status, topic: outcome.topic.name, level: outcome.topic.level };
	},
};
