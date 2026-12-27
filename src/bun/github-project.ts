import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Project } from "../shared/types";

/** The repository's own config, read as a file. A `.git` file (a worktree, a submodule) names the folder that has it. */
function gitConfigText(path: string): string {
	const entry = join(path, ".git");
	if (statSync(entry).isDirectory()) return readFileSync(join(entry, "config"), "utf8");
	const target = readFileSync(entry, "utf8").replace(/^gitdir:\s*/, "").trim();
	const gitDir = isAbsolute(target) ? target : join(path, target);
	try {
		const common = readFileSync(join(gitDir, "commondir"), "utf8").trim();
		return readFileSync(join(isAbsolute(common) ? common : join(gitDir, common), "config"), "utf8");
	} catch {
		return readFileSync(join(gitDir, "config"), "utf8");
	}
}

/** SSH aliases (`github.com-work`) and company hosts (`github.acme.com`) count. A host dev3 cannot recognise only loses a hint. */
export function livesOnGitHub(project: Pick<Project, "path" | "githubAuthLogin">): boolean {
	if (project.githubAuthLogin) return true;
	try {
		return /^\s*url\s*=\s*(?:\w+:\/\/)?(?:[^@/\s]+@)?[^:/\s]*github[^:/\s]*[:/]/im.test(gitConfigText(project.path));
	} catch {
		return false;
	}
}
