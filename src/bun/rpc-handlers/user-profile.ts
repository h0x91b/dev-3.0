import { type AnswerLevelEdit, isKnowledgeLevel, type KnowledgeLevel, type UserProfile, type UserProfileEdit } from "../../shared/user-profile";
import { editUserProfile as writeEdit, loadUserProfile } from "../user-profile-store";
import { tellAnswerLevel } from "./harness-conversation";
import { getPushMessage } from "./shared";
import { log } from "./shared-pure";

async function getUserProfile(_params: Record<string, never>): Promise<UserProfile> {
	return loadUserProfile();
}

/** The profile page's edits. Renderer-only: the CLI socket must never expose it, or an agent could speak as the person. */
async function editUserProfile(params: { edit: UserProfileEdit }): Promise<UserProfile> {
	const profile = await writeEdit(params.edit);
	getPushMessage()?.("userProfileUpdated", { profile });
	return profile;
}

/**
 * The same, under an answer of a dev3 Agent chat: that chat's agent is told beside the user's next message. Renderer-only
 * for the same reason. A note that cannot be kept never undoes the level: the profile already holds it.
 */
async function setAnswerLevel({ projectId, taskId, edit, written }: { projectId: string; taskId: string; edit: AnswerLevelEdit; written?: KnowledgeLevel }): Promise<UserProfile> {
	if (edit.type !== "setLevel" && edit.type !== "restoreTopic") throw new Error("Only a level is changed under an answer");
	const profile = await editUserProfile({ edit });
	const topicId = edit.type === "setLevel" ? edit.id : edit.topic.id;
	const level = profile.topics.find((topic) => topic.id === topicId)?.level;
	try {
		if (level) await tellAnswerLevel({ projectId, taskId }, { topicId, level, ...(isKnowledgeLevel(written) ? { written } : {}), ...(edit.type === "restoreTopic" ? { undo: true as const } : {}) });
	} catch (error) {
		log.warn("A level changed under an answer, and its chat was not told", { taskId: taskId.slice(0, 8), error: String(error) });
	}
	return profile;
}

export const userProfileHandlers = { getUserProfile, editUserProfile, setAnswerLevel };
