import type { UserProfile, UserProfileEdit } from "../../shared/user-profile";
import { editUserProfile as writeEdit, loadUserProfile } from "../user-profile-store";
import { getPushMessage } from "./shared";

async function getUserProfile(_params: Record<string, never>): Promise<UserProfile> {
	return loadUserProfile();
}

/** The profile page's edits. Renderer-only: the CLI socket must never expose it, or an agent could speak as the person. */
async function editUserProfile(params: { edit: UserProfileEdit }): Promise<UserProfile> {
	const profile = await writeEdit(params.edit);
	getPushMessage()?.("userProfileUpdated", { profile });
	return profile;
}

export const userProfileHandlers = { getUserProfile, editUserProfile };
