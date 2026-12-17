import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { agyHookDialect, mergeAgyHooks, serializeHookSettings } from "../shared/agent-hooks";
import { resolveAccountHome } from "../shared/user-home";
import { registerCurrentPreparationSpawn } from "./preparation-runtime";
import { buildAgySkillContent } from "./agent-skills";

const execute = promisify(execFile);
const workspaceDirs = [".agents", ".agent", "_agents", "_agent", ".gemini", ".antigravity"];
const directories = [...workspaceDirs, ".codex", ".claude"];
const files = [".mcp.json", ".dev3/config.json", ".dev3/config.local.json"];
const executablePaths = [...directories, ...directories.map(path => `${path}/**`), ...files]
	.map(path => `:(icase,glob)**/${path}`);
const instructions = [":(icase,literal)AGENTS.md", ":(icase,literal)GEMINI.md"];
const configPaths = [...executablePaths, ...instructions];
const rootPaths = [...directories, ...files, "AGENTS.md", "GEMINI.md"].map(path => `:(icase,literal)${path}`);

export async function canTrustForeignAgyWorkspace(worktreePath: string): Promise<boolean> {
	if (!worktreePath) return false;
	const git = (...args: string[]) => {
		const result = execute("git", args, { cwd: worktreePath, timeout: 5000 });
		const registration = registerCurrentPreparationSpawn(result.child.pid, ["git", ...args], result);
		if (registration?.cancelled) result.child.kill();
		return result;
	};
	try {
		// The task base can name the reviewed head, and the worktree can override project settings.
		await git("remote", "get-url", "origin");
		const base = "refs/remotes/origin/HEAD";
		const { stdout: target } = await git("symbolic-ref", base);
		if (!target.startsWith("refs/remotes/origin/")) return false;
		if ((await git("rev-parse", "--show-prefix")).stdout.trim()) return false;
		const diff = ["diff", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];
		await git(...diff, base, "HEAD", "--", ...executablePaths);
		// Upstream-only edits to prose do not change the instructions supplied by the reviewed branch.
		await git(...diff, `${base}...HEAD`, "--", ...instructions);
		await git(...diff, "HEAD", "--", ...configPaths);

		// Include ignored files. A clean diff cannot vouch for a symlink target or a nested repo.
		const { stdout: listed } = await git("ls-files", "-z", "-v", "--stage", "--others", "--exclude-standard", "--", ...configPaths);
		const { stdout: ignored } = await git("ls-files", "-z", "-v", "--others", "--ignored", "--exclude-standard", "--", ...rootPaths);
		for (const row of (listed + ignored).split("\0")) {
			if (!row) continue;
			if (/^H 100(644|755) [a-f0-9]+ 0\t/.test(row)) {
				// Even an unchanged hook or plugin can invoke a script changed elsewhere in the PR.
				const parts = row.slice(row.indexOf("\t") + 1).toLowerCase().split("/");
				if (parts.some(part => workspaceDirs.includes(part) || part === ".mcp.json")) return false;
				continue;
			}
			if (!row.startsWith("? ")) return false;
			const entry = row.slice(2);
			// Other harnesses write their own local hooks. agy does not load either file.
			if (entry === ".codex/hooks.json" || entry === ".claude/settings.local.json") continue;
			if (entry !== ".agents/hooks.json" && entry !== ".agents/skills/dev3/SKILL.md") return false;
			const file = join(worktreePath, entry);
			if (!(await lstat(file)).isFile()) return false;
			const expected = entry === ".agents/hooks.json"
				? serializeHookSettings(mergeAgyHooks({}, { dialect: agyHookDialect(resolveAccountHome()) }))
				: buildAgySkillContent();
			if (await readFile(file, "utf8") !== expected) return false;
		}
		return true;
	} catch {
		return false;
	}
}
