import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { agyHookDialect, mergeAgyHooks, serializeHookSettings } from "../shared/agent-hooks";
import { resolveAccountHome } from "../shared/user-home";
import { spawn } from "./spawn";
import { buildAgySkillContent } from "./agent-skills";

const workspaceDirs = [".agents", ".agent", "_agents", "_agent", ".gemini", ".antigravity"];
const directories = [...workspaceDirs, ".codex", ".claude"];
const files = [".mcp.json", ".dev3/config.json", ".dev3/config.local.json"];
const executablePaths = [...directories, ...directories.map(path => `${path}/**`), ...files]
	.map(path => `:(icase,glob)**/${path}`);
const instructions = [":(icase,literal)AGENTS.md", ":(icase,literal)GEMINI.md"];
const configPaths = [...executablePaths, ...instructions];
const rootPaths = [...directories, ...files, "AGENTS.md", "GEMINI.md"].map(path => `:(icase,literal)${path}`);

async function git(cwd: string, ...args: string[]): Promise<string> {
	const process = spawn(["git", ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5000 });
	const reader = (process.stdout as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let output = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			output += decoder.decode(value, { stream: true });
			if (output.length > 1024 * 1024) throw new Error("Workspace probe output too large");
		}
		if (await process.exited !== 0) throw new Error("Workspace probe failed");
		return output + decoder.decode();
	} catch (error) {
		process.kill();
		throw error;
	}
}

export async function isAgyWorkspaceTrusted(worktreePath: string): Promise<boolean> {
	if (!worktreePath) return false;
	try {
		// The task base can name the reviewed head, and the worktree can override project settings.
		await git(worktreePath, "remote", "get-url", "origin");
		const base = "refs/remotes/origin/HEAD";
		const target = await git(worktreePath, "symbolic-ref", base);
		if (!target.startsWith("refs/remotes/origin/")) return false;
		if ((await git(worktreePath, "rev-parse", "--show-prefix")).trim()) return false;
		const diff = ["diff", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"];
		await git(worktreePath, ...diff, base, "HEAD", "--", ...executablePaths);
		// Upstream-only edits to prose do not change the instructions supplied by the reviewed branch.
		await git(worktreePath, ...diff, `${base}...HEAD`, "--", ...instructions);
		await git(worktreePath, ...diff, "HEAD", "--", ...configPaths);

		// Include ignored files. A clean diff cannot vouch for a symlink target or a nested repo.
		const listed = await git(worktreePath, "ls-files", "-z", "-v", "--stage", "--others", "--exclude-standard", "--", ...configPaths);
		const ignored = await git(worktreePath, "ls-files", "-z", "-v", "--others", "--ignored", "--exclude-standard", "--", ...rootPaths);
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
