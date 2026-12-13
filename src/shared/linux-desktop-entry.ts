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

export function linuxBundleIcon(bundleRoot: string): string {
	return join(bundleRoot, "Resources", "AppIcon.png");
}

/** `<root>/bin/launcher` → `<root>`; null for anything that is not a bundle launcher. */
export function bundleRootOfLauncher(launcher: string): string | null {
	if (!launcher.startsWith("/") || !launcher.endsWith("/bin/launcher")) return null;
	return dirname(dirname(launcher));
}

const EXEC_RESERVED = /[\s"'\\><~|&;$*?#()`]/;

/**
 * Desktop Entry spec, three layers: `%` doubles (field codes), an argument with
 * reserved characters is double-quoted with `"`, `` ` ``, `$`, `\` backslash-escaped,
 * and the whole value is a string, whose own escaping doubles every backslash.
 */
export function encodeExecArg(arg: string): string {
	let value = arg.replace(/%/g, "%%");
	if (EXEC_RESERVED.test(value)) value = `"${value.replace(/(["`$\\])/g, "\\$1")}"`;
	return value.replace(/\\/g, "\\\\");
}

/** Inverse of {@link encodeExecArg} for a single-argument Exec; null for anything else. */
export function decodeExecArg(raw: string): string | null {
	let value = raw.trim().replace(/\\(.)/g, (_m, c: string) => ({ s: " ", n: "\n", t: "\t", r: "\r" })[c] ?? c);
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		value = value.slice(1, -1).replace(/\\(["`$\\])/g, "$1");
	} else if (EXEC_RESERVED.test(value)) {
		return null;
	}
	if (value.replace(/%%/g, "").includes("%")) return null;
	return value.replace(/%%/g, "%");
}

export function buildLinuxDesktopEntry(input: { bundleRoot: string; iconExists: boolean }): string {
	return [
		"[Desktop Entry]",
		"Version=1.0",
		"Type=Application",
		"Name=dev-3.0",
		"Comment=Terminal-centric project manager for AI coding agents",
		`Exec=${encodeExecArg(linuxBundleLauncher(input.bundleRoot))}`,
		input.iconExists ? `Icon=${linuxBundleIcon(input.bundleRoot)}` : "Icon=dev-3.0",
		"Terminal=false",
		"StartupWMClass=dev-3.0",
		"Categories=Utility;Development;",
		"",
	].join("\n");
}

/** Line indexes of the main `[Desktop Entry]` group; `[Desktop Action …]` groups are not it. */
function mainGroupLines(lines: string[]): number[] {
	const result: number[] = [];
	let inMain = false;
	lines.forEach((line, i) => {
		const header = line.trim().match(/^\[(.+)\]$/);
		if (header) inMain = header[1] === "Desktop Entry";
		else if (inMain) result.push(i);
	});
	return result;
}

/**
 * The bundle launcher the main group's `Exec=` runs, or null when it runs anything
 * else (a wrapper script, extra arguments) — a hand-edited entry is never ours to
 * follow or rewrite.
 */
export function readDesktopEntryLauncher(body: string): string | null {
	const lines = body.split("\n");
	const execIndex = mainGroupLines(lines).find((i) => lines[i].startsWith("Exec="));
	if (execIndex === undefined) return null;
	const launcher = decodeExecArg(lines[execIndex].slice("Exec=".length));
	return launcher && bundleRootOfLauncher(launcher) ? launcher : null;
}

/**
 * Re-point an entry at another bundle by rewriting only its main group's `Exec=`,
 * and `Icon=` when that names the old bundle's icon; every other line is kept.
 */
export function repointDesktopEntry(body: string, input: { fromRoot: string; toRoot: string; iconExists: boolean }): string {
	const lines = body.split("\n");
	for (const i of mainGroupLines(lines)) {
		if (lines[i].startsWith("Exec=")) {
			lines[i] = `Exec=${encodeExecArg(linuxBundleLauncher(input.toRoot))}`;
		} else if (lines[i] === `Icon=${linuxBundleIcon(input.fromRoot)}` && input.iconExists) {
			lines[i] = `Icon=${linuxBundleIcon(input.toRoot)}`;
		}
	}
	return lines.join("\n");
}

/** Leftover siblings of an interrupted in-place update: `.<name>.update-*` and `.<name>.previous-*`. */
export function updateLeftoverPrefixes(bundleRoot: string): { staging: string; previous: string } {
	const name = bundleRoot.split("/").pop() ?? "";
	return { staging: `.${name}.update-`, previous: `.${name}.previous-` };
}
