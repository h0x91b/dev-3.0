import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	bundleRootOfLauncher,
	linuxBundleIcon,
	linuxBundleLauncher,
	linuxDesktopEntryPath,
	readDesktopEntryLauncher,
	repointDesktopEntry,
} from "../shared/linux-desktop-entry";
import { isNewerVersion } from "../shared/version";

export type DesktopEntryReconcile =
	| "guest-instance"
	| "not-updater-root"
	| "absent"
	| "foreign"
	| "current"
	| "not-newer"
	| "repointed";

function bundleVersion(root: string): string | null {
	try {
		const parsed = JSON.parse(readFileSync(join(root, "Resources", "version.json"), "utf-8")) as { version?: unknown };
		return typeof parsed.version === "string" ? parsed.version : null;
	} catch {
		return null;
	}
}

/**
 * Heal the #2553 split only: an older updater installed this build into Electrobun's
 * `{appDataFolder}/app` while the `dev3 gui` entry still starts an older or missing bundle.
 * See decisions/2026/12/10/linux-update-swaps-the-running-bundle.md.
 */
export function reconcileLinuxDesktopEntry(input: {
	home: string;
	runningRoot: string;
	runningVersion: string;
	/** Electrobun's `{appDataFolder}/app`, the only place an older updater installs to. */
	updaterAppRoot: string;
	hostTaskId: string | null;
}): DesktopEntryReconcile {
	if (input.hostTaskId) return "guest-instance";
	if (input.runningRoot !== input.updaterAppRoot) return "not-updater-root";
	const entryPath = linuxDesktopEntryPath(input.home);
	if (!existsSync(entryPath)) return "absent";
	const body = readFileSync(entryPath, "utf-8");
	const launcher = readDesktopEntryLauncher(body);
	if (!launcher) return "foreign";
	if (launcher === linuxBundleLauncher(input.runningRoot)) return "current";

	const targetRoot = bundleRootOfLauncher(launcher) as string;
	const targetVersion = existsSync(launcher) ? bundleVersion(targetRoot) : null;
	if (targetVersion && !isNewerVersion(targetVersion, input.runningVersion)) return "not-newer";

	const iconExists = existsSync(linuxBundleIcon(input.runningRoot));
	writeFileSync(entryPath, repointDesktopEntry(body, { fromRoot: targetRoot, toRoot: input.runningRoot, iconExists }));
	return "repointed";
}
