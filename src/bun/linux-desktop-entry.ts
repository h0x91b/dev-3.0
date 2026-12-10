import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	buildLinuxDesktopEntry,
	bundleRootOfLauncher,
	linuxBundleLauncher,
	linuxDesktopEntryPath,
	readDesktopEntryLauncher,
} from "../shared/linux-desktop-entry";
import { isNewerVersion } from "../shared/version";

export type DesktopEntryReconcile = "absent" | "foreign" | "current" | "target-newer" | "repointed";

function bundleVersion(root: string): string | null {
	try {
		const parsed = JSON.parse(readFileSync(join(root, "Resources", "version.json"), "utf-8")) as { version?: unknown };
		return typeof parsed.version === "string" ? parsed.version : null;
	} catch {
		return null;
	}
}

/**
 * Point the `dev3 gui` desktop entry at the bundle that is running.
 *
 * An updater older than the fix for #2553 installs into Electrobun's
 * `{appDataFolder}/app` while the entry keeps starting the old `dev3 gui` bundle,
 * and that bundle then also writes its own older CLI over `~/.dev3.0/bin/dev3`.
 * The new version runs right after such an update, so it re-points the entry here.
 * Never creates an entry, never follows a hand-edited one, never points it at an
 * older bundle, and never deletes the bundle it stops pointing at.
 */
export function reconcileLinuxDesktopEntry(input: {
	home: string;
	runningRoot: string;
	runningVersion: string;
}): DesktopEntryReconcile {
	const entryPath = linuxDesktopEntryPath(input.home);
	if (!existsSync(entryPath)) return "absent";
	const launcher = readDesktopEntryLauncher(readFileSync(entryPath, "utf-8"));
	if (!launcher) return "foreign";
	if (launcher === linuxBundleLauncher(input.runningRoot)) return "current";

	const targetRoot = bundleRootOfLauncher(launcher);
	const targetVersion = targetRoot && existsSync(launcher) ? bundleVersion(targetRoot) : null;
	if (targetVersion && isNewerVersion(input.runningVersion, targetVersion)) return "target-newer";

	const iconExists = existsSync(join(input.runningRoot, "Resources", "AppIcon.png"));
	writeFileSync(entryPath, buildLinuxDesktopEntry({ bundleRoot: input.runningRoot, iconExists }));
	return "repointed";
}
