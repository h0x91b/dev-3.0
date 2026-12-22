import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { withoutProfileInPromptFiles } from "./agent-system-prompt-file";
import { atomicWriteFile } from "./atomic-write";
import { withFileLock } from "./file-lock";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import {
	applyAgentLevel,
	applyProfileEdit,
	editRemovesData,
	emptyUserProfile,
	parseUserProfile,
	profilePromptSection,
	USER_PROFILE_FILE_NAME,
	type AgentLevelInput,
	type AgentLevelOutcome,
	type UserProfile,
	type UserProfileEdit,
} from "../shared/user-profile";

const log = createLogger("user-profile");

// Additive sibling file (AGENTS.md on-disk rule 5). Left out of state-backup.ts on purpose: a copy would outlive erasing.
const PROFILE_FILE = `${DEV3_HOME}/${USER_PROFILE_FILE_NAME}`;

export async function loadUserProfile(): Promise<UserProfile> {
	let text: string;
	try {
		text = await readFile(PROFILE_FILE, "utf8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyUserProfile();
		throw err;
	}
	return parseUserProfile(JSON.parse(text));
}

async function mutate<T>(fn: (profile: UserProfile) => { profile: UserProfile; result: T }): Promise<T> {
	return withFileLock(PROFILE_FILE, async () => {
		const before = await loadUserProfile();
		const { profile, result } = fn(before);
		if (profile !== before) {
			await mkdir(dirname(PROFILE_FILE), { recursive: true });
			await atomicWriteFile(PROFILE_FILE, JSON.stringify(profile, null, 2));
		}
		return result;
	});
}

/** An agent's level. `canNotify` is false when no window can show the first, explaining notification: it then waits. */
export async function recordAgentLevel(input: AgentLevelInput, canNotify: boolean): Promise<{ outcome: AgentLevelOutcome; first: boolean; known: string[] }> {
	return mutate((before) => {
		const { profile, outcome } = applyAgentLevel(before, input, Date.now(), randomUUID());
		const first = outcome.status === "changed" && !before.introduced;
		return {
			profile: first && canNotify ? { ...profile, introduced: true as const } : profile,
			result: { outcome, first, known: before.topics.map((topic) => topic.name) },
		};
	});
}

/** The person's own change, from the profile page only. */
export async function editUserProfile(edit: UserProfileEdit): Promise<UserProfile> {
	const profile = await mutate((before) => {
		const next = applyProfileEdit(before, edit, Date.now(), randomUUID());
		return { profile: next, result: next };
	});
	if (editRemovesData(edit)) withoutProfileInPromptFiles();
	return profile;
}

/** The prompt block for one launch or turn. An unreadable profile never stops an agent from starting. */
export async function loadProfileSection(foreignCode: boolean): Promise<string> {
	try {
		return profilePromptSection(await loadUserProfile(), { foreignCode });
	} catch (err) {
		log.warn("User profile left out of the prompt: it cannot be read", { error: String(err) });
		return "";
	}
}
