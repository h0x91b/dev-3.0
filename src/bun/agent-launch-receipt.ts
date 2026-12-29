import { LAUNCH_ANNOTATION_MAX_ADDED_CHARS } from "../shared/path-refs";
import { noteDev3TypedPrompt } from "./agent-typed-prompt-claims";
import { withAbsolutePaths } from "./path-refs-agent";

/** The receipt for a launch brief, expanded as the launch command expands it: the hook reports that text. */
export async function noteDev3LaunchBrief(taskId: string, brief: string): Promise<void> {
	noteDev3TypedPrompt(taskId, await withAbsolutePaths(brief, LAUNCH_ANNOTATION_MAX_ADDED_CHARS));
}
