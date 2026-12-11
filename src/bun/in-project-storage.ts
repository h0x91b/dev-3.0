import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { inProjectDataDir, projectHarnessWorktreesRoot, projectWorktreesRoot } from "../shared/project-storage";
import { DEV3_HOME } from "./paths";
import { excludeFromBackups } from "./backup-exclusion";

/** `*` ignores the folder AND this file, so the repo never sees it and the user's `.gitignore` is never touched. */
export const IN_PROJECT_GITIGNORE = "*\n";

function ensureSelfIgnoringDir(dir: string): void {
	mkdirSync(dir, { recursive: true });
	const file = `${dir}/.gitignore`;
	if (existsSync(file) && readFileSync(file, "utf-8") === IN_PROJECT_GITIGNORE) return;
	writeFileSync(file, IN_PROJECT_GITIGNORE);
}

/**
 * Creates `<project>/.dev3/data` and `.dev3/worktrees`, each ignoring itself in git, worktrees kept
 * out of backups. `.dev3/harness-worktrees` gets the same, but only once a harness task needs it.
 */
export async function ensureInProjectStorageDirs(projectPath: string, options: { harness?: boolean } = {}): Promise<void> {
	ensureSelfIgnoringDir(inProjectDataDir(projectPath));
	const roots = [projectWorktreesRoot(DEV3_HOME, projectPath, "project")];
	if (options.harness) roots.push(projectHarnessWorktreesRoot(DEV3_HOME, projectPath, "project"));
	for (const root of roots) {
		ensureSelfIgnoringDir(root);
		// `tmutil` can take seconds; it is best-effort and never throws, so nothing waits on it.
		void excludeFromBackups(root);
	}
}
