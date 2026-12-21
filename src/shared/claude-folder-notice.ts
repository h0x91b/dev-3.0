/**
 * What a newly added project's Claude agents will use as their config folder, reported once
 * at add time. Absent when they use `~/.claude` because nothing pins another folder.
 * - `ready`: a pinned folder that already holds a Claude login.
 * - `no-login`: a pinned folder with no login yet; the first task asks the user to sign in.
 * - `refused`: off macOS, the folder's login file would not stay out of git, so the global default
 *   is not applied or the launch drops the project's own pin, and agents keep `~/.claude`.
 *   `reason` says why: git would track the file (`exposed`), or git could not answer (`git-error`).
 */
export type ClaudeFolderNotice =
	| { state: "ready" | "no-login"; dir: string }
	| { state: "refused"; dir: string; reason: ClaudeFolderRefusal };

export type ClaudeFolderRefusal = "exposed" | "git-error";

/** Active tasks whose Claude folder the "Each project uses its own Claude folder" switch would change. */
export interface ClaudeFolderSwitchImpact {
	taskCount: number;
	projectNames: string[];
}

/** `dir` as `<project name>/<rest>` when it sits inside the project, so a toast shows no home path. */
export function claudeFolderLabel(dir: string, project: { name: string; path: string }): string {
	const root = project.path.replace(/[\\/]+$/, "");
	const sep = dir.charAt(root.length);
	return dir.startsWith(root) && (sep === "/" || sep === "\\") ? `${project.name}${sep}${dir.slice(root.length + 1)}` : dir;
}
