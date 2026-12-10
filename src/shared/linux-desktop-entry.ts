/**
 * The XDG desktop entry `dev3 gui` registers on Linux, and the one place both the
 * CLI and the running app read and write it. The entry's `Exec=` is the launch
 * target the app menu, `dev3 gui` and the in-app updater must agree on (#2553).
 */

import { dirname, join } from "node:path";

export const LINUX_DESKTOP_ENTRY_FILE = "dev-3.0.desktop";

/** `dev3 gui` has always written here (not `$XDG_DATA_HOME`); moving it would orphan existing entries. */
export function linuxDesktopEntryPath(home: string): string {
	return join(home, ".local", "share", "applications", LINUX_DESKTOP_ENTRY_FILE);
}

export function linuxBundleLauncher(bundleRoot: string): string {
	return join(bundleRoot, "bin", "launcher");
}

/** `<root>/bin/launcher` → `<root>`; null for anything that is not a bundle launcher. */
export function bundleRootOfLauncher(launcher: string): string | null {
	if (!launcher.startsWith("/") || !launcher.endsWith("/bin/launcher")) return null;
	return dirname(dirname(launcher));
}

/** Desktop Entry spec: an argument with reserved characters must be double-quoted. */
function quoteExecArg(arg: string): string {
	if (!/[\s"'\\$`]/.test(arg)) return arg;
	return `"${arg.replace(/(["`$\\])/g, "\\$1")}"`;
}

export function buildLinuxDesktopEntry(input: { bundleRoot: string; iconExists: boolean }): string {
	const launcher = linuxBundleLauncher(input.bundleRoot);
	const iconPath = join(input.bundleRoot, "Resources", "AppIcon.png");
	return [
		"[Desktop Entry]",
		"Version=1.0",
		"Type=Application",
		"Name=dev-3.0",
		"Comment=Terminal-centric project manager for AI coding agents",
		`Exec=${quoteExecArg(launcher)}`,
		input.iconExists ? `Icon=${iconPath}` : "Icon=dev-3.0",
		"Terminal=false",
		"StartupWMClass=dev-3.0",
		"Categories=Utility;Development;",
		"",
	].join("\n");
}

/**
 * The bundle launcher an entry's `Exec=` runs, or null when it runs anything else
 * (a wrapper script, extra arguments) — a hand-edited entry is never ours to follow
 * or rewrite.
 */
export function readDesktopEntryLauncher(body: string): string | null {
	const line = body.split("\n").find((l) => l.startsWith("Exec="));
	if (!line) return null;
	let exec = line.slice("Exec=".length).trim();
	if (exec.startsWith('"') && exec.endsWith('"') && exec.length >= 2) {
		exec = exec.slice(1, -1).replace(/\\(["`$\\])/g, "$1");
	} else if (/\s/.test(exec)) {
		return null;
	}
	return bundleRootOfLauncher(exec) ? exec : null;
}
