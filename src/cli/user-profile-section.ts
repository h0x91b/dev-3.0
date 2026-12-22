import { readFileSync } from "node:fs";
import { resolveDev3Home } from "../shared/dev3-home";
import { emptyUserProfile, parseUserProfile, profilePromptSection, USER_PROFILE_FILE_NAME, type UserProfile } from "../shared/user-profile";
import { readTaskDirect, type CliContext } from "./context";

function readProfile(dev3Home: string): UserProfile {
	let text: string;
	try {
		text = readFileSync(`${dev3Home}/${USER_PROFILE_FILE_NAME}`, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyUserProfile();
		throw err;
	}
	return parseUserProfile(JSON.parse(text));
}

/**
 * The user profile for a SessionStart hook's protocol text, read from the files so it works while dev3 is offline.
 * A task it cannot find counts as someone else's code. Never throws: a hook must always answer.
 */
export function withUserProfile(protocol: string, context: CliContext | null, dev3Home: string = resolveDev3Home()): string {
	try {
		const task = context ? readTaskDirect(context.projectId, context.taskId) : null;
		const section = profilePromptSection(readProfile(dev3Home), { foreignCode: !task || task.foreignCode === true });
		return section ? `${protocol}\n\n${section}` : protocol;
	} catch {
		return protocol;
	}
}
