/**
 * Claude Code's instruction files and skills, read for a harness turn the way Claude Code reads them, so a dev3 Agent
 * follows the same rules as a terminal Claude agent. See `decisions/2026/12/21/harness-loads-claude-code-files.md`.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { explicitClaudeConfigDir } from "../../shared/claude-config-dir";
import { type InstructionFile, isCheckoutDir, isInsideDir, readInstructionFile, realOrSelf } from "./instruction-files";

/** A rules tree is a few files deep at most; the caps stop a link cycle or a huge tree from stalling a turn. */
const MAX_RULES_DEPTH = 5;
const MAX_RULE_FILES = 200;

export type ClaudeInstructionFile = InstructionFile & { appliesTo: string[] | null };

/** A leading `---` block. The lazy optional body lets an empty block (`---\n---`) close at once, not at a later horizontal rule. */
const FRONTMATTER = /^---\r?\n(?:([\s\S]*?)\r?\n)??---(?:\r?\n|$)/;

/** `paths:` of a rule's frontmatter (a list or one comma-separated value), or null when it applies everywhere. */
export function rulePaths(content: string): string[] | null {
	const match = content.match(FRONTMATTER);
	if (!match?.[1]) return null;
	const lines = match[1].split(/\r?\n/);
	const at = lines.findIndex((line) => /^paths\s*:/.test(line));
	if (at === -1) return null;
	const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "").trim();
	const inline = lines[at].replace(/^paths\s*:/, "").trim();
	let values: string[];
	if (inline.startsWith("[")) values = inline.replace(/^\[|\]$/g, "").split(",");
	else if (inline) values = inline.split(",");
	else {
		values = [];
		for (const line of lines.slice(at + 1)) {
			const item = line.match(/^\s*-\s*(.*)$/);
			if (!item) break;
			values.push(item[1]);
		}
	}
	const paths = values.map(unquote).filter(Boolean);
	return paths.length ? paths : null;
}

function withoutFrontmatter(content: string): string {
	return content.replace(FRONTMATTER, "");
}

/** Every `.md` under `dir`, sorted by relative path; dot entries are skipped, links are followed. */
export function ruleFilePaths(dir: string): string[] {
	const found: string[] = [];
	const walk = (current: string, depth: number) => {
		if (depth > MAX_RULES_DEPTH || found.length >= MAX_RULE_FILES) return;
		let names: string[];
		try {
			names = readdirSync(current).sort();
		} catch {
			return;
		}
		for (const name of names) {
			if (name.startsWith(".") || found.length >= MAX_RULE_FILES) continue;
			const path = join(current, name);
			let stat;
			try {
				stat = statSync(path);
			} catch {
				continue;
			}
			if (stat.isDirectory()) walk(path, depth + 1);
			else if (stat.isFile() && name.toLowerCase().endsWith(".md")) found.push(path);
		}
	};
	walk(dir, 0);
	return found.sort((a, b) => relative(dir, a).localeCompare(relative(dir, b)));
}

function readAll(paths: string[], keep: (realPath: string) => boolean): ClaudeInstructionFile[] {
	const seen = new Set<string>();
	const files: ClaudeInstructionFile[] = [];
	for (const path of paths) {
		const read = readInstructionFile(path);
		if (!read.ok || !keep(read.realPath) || seen.has(read.realPath)) continue;
		seen.add(read.realPath);
		const appliesTo = rulePaths(read.content);
		const content = withoutFrontmatter(read.content);
		if (!content.trim()) continue;
		files.push({ path: read.path, realPath: read.realPath, content, appliesTo });
	}
	return files;
}

/**
 * Claude Code's user folder for a turn: the `CLAUDE_CONFIG_DIR` the task's env pins (a relative one against its cwd, as
 * Claude resolves it), else `~/.claude`. A pinned folder replaces `~/.claude`, never adds to it.
 */
export function claudeUserDir(home: string, env: Record<string, string | undefined> = {}, cwd?: string): string {
	return explicitClaudeConfigDir(env.CLAUDE_CONFIG_DIR, home, cwd) ?? join(home, ".claude");
}

/**
 * `<claudeDir>/CLAUDE.md`, then `<claudeDir>/rules/**\/*.md`: Claude Code's user memory (`claudeUserDir`). On someone
 * else's branch a folder or file inside the checkout is theirs, not the user's, even when a relative pin leads there.
 */
export function readClaudeUserInstructions(claudeDir: string, cwd = "", foreignCode = false): ClaudeInstructionFile[] {
	if (foreignCode && isCheckoutDir(claudeDir, cwd)) return [];
	const checkout = realOrSelf(cwd);
	return readAll([join(claudeDir, "CLAUDE.md"), ...ruleFilePaths(join(claudeDir, "rules"))], (realPath) => !(foreignCode && isInsideDir(realPath, checkout)));
}

/**
 * The checkout's own Claude Code files besides the one pi already picked per directory: `CLAUDE.md`,
 * `.claude/CLAUDE.md`, `CLAUDE.local.md` and `.claude/rules/**\/*.md`. None on someone else's branch, and none whose
 * real path leaves the checkout, the same rule `harnessContextFiles` holds a checkout's `AGENTS.md` to.
 */
export function readClaudeProjectInstructions(cwd: string, foreignCode: boolean): ClaudeInstructionFile[] {
	if (foreignCode) return [];
	const checkout = realOrSelf(cwd);
	const paths = [join(cwd, "CLAUDE.md"), join(cwd, ".claude", "CLAUDE.md"), join(cwd, "CLAUDE.local.md"), ...ruleFilePaths(join(cwd, ".claude", "rules"))];
	return readAll(paths, (realPath) => isInsideDir(realPath, checkout));
}

/** The line a path-scoped rule carries, so the model applies it only where Claude Code would load it. */
export function scopedRuleText(file: ClaudeInstructionFile): string {
	if (!file.appliesTo) return file.content.trim();
	return `Applies only when working on files matching: ${file.appliesTo.join(", ")}\n\n${file.content.trim()}`;
}
