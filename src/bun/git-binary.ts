import { accessSync, constants, existsSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { GIT_MISSING_ERROR } from "../shared/types/project";

/**
 * On a Mac without developer tools these are Apple's placeholders: running one opens an install window.
 * So whether git is there is read from files only, and `spawn` refuses to start a placeholder.
 * Why: decisions/2026/12/27/start-without-git.md.
 */
const APPLE_PLACEHOLDERS = new Set(["/usr/bin/git", "/usr/bin/sample"]);
/** Where `xcrun` looks for the selected developer folder, in its own order. */
const APPLE_DEVELOPER_DIRS = ["/var/db/xcode_select_link", "/Applications/Xcode.app/Contents/Developer", "/Library/Developer/CommandLineTools"];

export class GitMissingError extends Error {
	readonly code = "ENOENT";
	constructor() {
		super(GIT_MISSING_ERROR);
		this.name = "GitMissingError";
	}
}

function isExecutable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function gitOnPath(path: string): string | null {
	const name = process.platform === "win32" ? "git.exe" : "git";
	for (const dir of path.split(delimiter)) {
		const candidate = dir && join(dir.replace(/^"|"$/g, ""), name);
		if (candidate && isExecutable(candidate)) return candidate;
	}
	return null;
}

export function isApplePlaceholder(tool: string, developerDirs = APPLE_DEVELOPER_DIRS, platform = process.platform): boolean {
	if (platform !== "darwin" || !APPLE_PLACEHOLDERS.has(tool)) return false;
	const dirs = [process.env.DEVELOPER_DIR, ...developerDirs].filter((dir): dir is string => !!dir);
	return !dirs.some((dir) => existsSync(join(dir, tool.slice(1))) || existsSync(join(dir, "Contents/Developer", tool.slice(1))));
}

let foundOn: string | null = null;
let windowsPath: string | null | undefined;

export function setWindowsGitPath(path: string | null): void {
	windowsPath = path;
}

export function gitCommand(cmd: string[]): string[] {
	return cmd[0] === "git" && windowsPath ? [windowsPath, ...cmd.slice(1)] : cmd;
}

/** Asked before every git start, so only a "yes" is remembered: git installed later is seen without a restart. */
export function gitInstalled(path = process.env.PATH ?? ""): boolean {
	if (windowsPath !== undefined) return !!windowsPath && isExecutable(windowsPath);
	if (foundOn === path) return true;
	const git = gitOnPath(path);
	if (!git || isApplePlaceholder(git)) return false;
	foundOn = path;
	return true;
}

/** Whether `path` sits in a repository, read without git. */
export function hasGitEntryAbove(path: string): boolean {
	for (let dir = path; ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git"))) return true;
		if (dirname(dir) === dir) return false;
	}
}
