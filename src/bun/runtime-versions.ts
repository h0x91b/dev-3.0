import { BUILD_ELECTROBUN_VERSION } from "../shared/build-info.generated";
import type { RuntimeVersions } from "../shared/types";
import { tmux } from "./tmux";

/**
 * Versions of the runtime pieces this process actually runs, for the About dialog.
 * Each is read from the build or the live binary, so a version bump needs no edit here.
 */
export async function getRuntimeVersions(): Promise<RuntimeVersions> {
	const tmuxVersion = await tmux.probeVersion(tmux.binaryPath());
	return {
		bun: Bun.version,
		// `dev3 remote` runs without the Electrobun shell, so it has no Electrobun to report.
		...(process.env.DEV3_HEADLESS === "1" || !BUILD_ELECTROBUN_VERSION ? {} : { electrobun: BUILD_ELECTROBUN_VERSION }),
		...(tmuxVersion ? { tmux: tmuxVersion.replace(/^tmux\s+/, "") } : {}),
	};
}
