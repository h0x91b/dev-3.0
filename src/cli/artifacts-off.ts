import { readFileSync } from "node:fs";
import { resolveDev3Home } from "../shared/dev3-home";
import { artifactsDisabled, type GlobalSettings } from "../shared/types";
import { readProjectDirect } from "./context";

/** For `dev3 current`, which an agent reads again after a compaction or a resume. */
export const ARTIFACTS_OFF_HINT = "off for this project - make or suggest one only when the user asks for a dev3 artifact by name";

/**
 * Whether the project has dev3 artifacts turned off, read from the files so it works while dev3 is offline.
 * Never throws: anything unreadable means the default, on.
 */
export function projectArtifactsOff(projectId: string | undefined, dev3Home: string = resolveDev3Home()): boolean {
	try {
		const project = projectId ? readProjectDirect(projectId) : null;
		if (!project) return false;
		let settings: Pick<GlobalSettings, "artifactTemplate"> = {};
		try {
			settings = JSON.parse(readFileSync(`${dev3Home}/settings.json`, "utf-8"));
		} catch {
			// No settings file yet: the project's own choice still counts.
		}
		return artifactsDisabled(project, settings);
	} catch {
		return false;
	}
}
