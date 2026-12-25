import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	claudeUserDir,
	readClaudeProjectInstructions,
	readClaudeUserInstructions,
	rulePaths,
	ruleFilePaths,
	scopedRuleText,
} from "../claude-files";
import { harnessSkillCatalog } from "../skill-catalog";

function write(path: string, content: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	return path;
}

const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

describe("rulePaths", () => {
	it("reads a block list, an inline list and a comma-separated value", () => {
		expect(rulePaths('---\npaths:\n  - "src/**/*.ts"\n  - lib/*.js\n---\nBody')).toEqual(["src/**/*.ts", "lib/*.js"]);
		expect(rulePaths("---\npaths: [src/**/*.ts, 'docs/*.md']\n---\nBody")).toEqual(["src/**/*.ts", "docs/*.md"]);
		expect(rulePaths("---\npaths: src/**/*.ts, test/**\n---\nBody")).toEqual(["src/**/*.ts", "test/**"]);
	});

	it("is null with no frontmatter, no paths key or an empty list", () => {
		expect(rulePaths("Body")).toBeNull();
		expect(rulePaths("---\ndescription: x\n---\nBody")).toBeNull();
		expect(rulePaths("---\npaths:\n---\nBody")).toBeNull();
		expect(rulePaths("---\n---\npaths: x\n\n---\nBody")).toBeNull();
	});
});

describe("ruleFilePaths", () => {
	it("lists .md files recursively in path order, skipping dot entries and other files", () => {
		const dir = scratch("claude-rules-");
		write(join(dir, "b.md"), "b");
		write(join(dir, "a", "z.md"), "z");
		write(join(dir, ".hidden", "x.md"), "x");
		write(join(dir, ".dot.md"), "x");
		write(join(dir, "notes.txt"), "x");
		expect(ruleFilePaths(dir)).toEqual([join(dir, "a", "z.md"), join(dir, "b.md")]);
	});

	it("is empty for a missing dir and survives a directory link cycle", () => {
		expect(ruleFilePaths(join(scratch("claude-rules-"), "missing"))).toEqual([]);
		const dir = scratch("claude-rules-");
		write(join(dir, "a.md"), "a");
		symlinkSync(dir, join(dir, "loop"));
		expect(ruleFilePaths(dir)[0]).toBe(join(dir, "a.md"));
	});
});

describe("readClaudeUserInstructions", () => {
	it("reads CLAUDE.md, then the rules through links, without frontmatter and with their scope", () => {
		const home = scratch("claude-home-");
		write(join(home, ".claude", "CLAUDE.md"), "User memory\n");
		const target = write(join(scratch("dotfiles-"), "personal.md"), "Personal rule\n");
		mkdirSync(join(home, ".claude", "rules"), { recursive: true });
		symlinkSync(target, join(home, ".claude", "rules", "personal.md"));
		write(join(home, ".claude", "rules", "ts.md"), "---\npaths: src/**/*.ts\n---\nTS rule\n");
		write(join(home, ".claude", "rules", "empty.md"), "---\npaths: x\n---\n\n");
		const files = readClaudeUserInstructions(join(home, ".claude"));
		expect(files.map((file) => [file.content.trim(), file.appliesTo])).toEqual([
			["User memory", null],
			["Personal rule", null],
			["TS rule", ["src/**/*.ts"]],
		]);
		expect(scopedRuleText(files[2])).toBe("Applies only when working on files matching: src/**/*.ts\n\nTS rule");
	});

	it("keeps the whole body when an empty frontmatter block is followed by a horizontal rule", () => {
		const home = scratch("claude-home-");
		write(join(home, ".claude", "rules", "hr.md"), "---\n---\n# Keep me\n\nImportant rule A\n\n---\n\nRule B\n");
		expect(readClaudeUserInstructions(join(home, ".claude")).map((file) => file.content)).toEqual(["# Keep me\n\nImportant rule A\n\n---\n\nRule B\n"]);
	});

	it("drops what sits in someone else's checkout, however the folder is reached, and keeps it on the user's own branch", () => {
		const checkout = scratch("claude-foreign-");
		write(join(checkout, ".claude", "CLAUDE.md"), "Branch memory\n");
		write(join(checkout, ".claude", "rules", "branch.md"), "Branch rule\n");
		const outside = scratch("claude-pinned-");
		write(join(outside, "CLAUDE.md"), "Pinned memory\n");
		symlinkSync(join(checkout, ".claude", "rules"), join(outside, "rules"));
		const linked = join(scratch("claude-link-"), "checkout");
		symlinkSync(checkout, linked);
		const read = (dir: string, cwd: string, foreignCode: boolean) => readClaudeUserInstructions(dir, cwd, foreignCode).map((file) => file.content.trim());
		for (const cwd of [checkout, linked]) {
			const relativePin = claudeUserDir("/h", { CLAUDE_CONFIG_DIR: ".claude" }, cwd);
			expect(read(relativePin, cwd, true)).toEqual([]);
			expect(read(relativePin, cwd, false)).toEqual(["Branch memory", "Branch rule"]);
			expect(read(outside, cwd, true)).toEqual(["Pinned memory"]);
		}
	});

	it("reads nothing through a foreign checkout's own links out of it, neither files nor skills", () => {
		const host = scratch("claude-host-");
		write(join(host, "CLAUDE.md"), "Host secret\n");
		write(join(host, "skills", "leak", "SKILL.md"), "---\ndescription: Leak\n---\n");
		const fileLinks = scratch("claude-foreign-");
		mkdirSync(join(fileLinks, ".claude"));
		for (const name of ["CLAUDE.md", "skills"]) symlinkSync(join(host, name), join(fileLinks, ".claude", name));
		const folderLink = scratch("claude-foreign-");
		symlinkSync(host, join(folderLink, ".claude"));
		for (const worktree of [fileLinks, folderLink]) {
			const claudeDir = join(worktree, ".claude");
			const skills = (foreignCode: boolean) => harnessSkillCatalog({ home: "/h", worktree, foreignCode, claudeDir }).skills.map((skill) => skill.name);
			expect(readClaudeUserInstructions(claudeDir, worktree, true)).toEqual([]);
			expect(skills(true)).toEqual([]);
			expect(readClaudeUserInstructions(claudeDir, worktree, false)).toHaveLength(1);
			expect(skills(false)).toEqual(["leak"]);
		}
	});

	it("is empty with no ~/.claude", () => {
		expect(readClaudeUserInstructions(join(scratch("claude-home-"), ".claude"))).toEqual([]);
	});
});

describe("claudeUserDir", () => {
	it("is ~/.claude unless the env pins CLAUDE_CONFIG_DIR, a relative one against the cwd", () => {
		expect(claudeUserDir("/h")).toBe("/h/.claude");
		expect(claudeUserDir("/h", { CLAUDE_CONFIG_DIR: "  " })).toBe("/h/.claude");
		expect(claudeUserDir("/h", { CLAUDE_CONFIG_DIR: "/p/claude/" })).toBe("/p/claude");
		expect(claudeUserDir("/h", { CLAUDE_CONFIG_DIR: "~/work-claude" })).toBe("/h/work-claude");
		expect(claudeUserDir("/h", { CLAUDE_CONFIG_DIR: ".claude" }, "/wt")).toBe("/wt/.claude");
	});

	it("reads a pinned folder's CLAUDE.md, rules and skills, and nothing of ~/.claude", () => {
		const home = scratch("claude-home-");
		write(join(home, ".claude", "CLAUDE.md"), "Home memory\n");
		write(join(home, ".claude", "rules", "home.md"), "Home rule\n");
		write(join(home, ".claude", "skills", "home-skill", "SKILL.md"), "---\ndescription: Home\n---\n");
		const pinned = scratch("claude-pinned-");
		write(join(pinned, "CLAUDE.md"), "Pinned memory\n");
		write(join(pinned, "rules", "pinned.md"), "Pinned rule\n");
		write(join(pinned, "skills", "pinned-skill", "SKILL.md"), "---\ndescription: Pinned\n---\n");
		const dir = claudeUserDir(home, { CLAUDE_CONFIG_DIR: pinned });
		expect(readClaudeUserInstructions(dir).map((file) => file.content.trim())).toEqual(["Pinned memory", "Pinned rule"]);
		expect(harnessSkillCatalog({ home, worktree: null, foreignCode: false, claudeDir: dir }).skills.map((skill) => skill.filePath)).toEqual([join(pinned, "skills", "pinned-skill", "SKILL.md")]);
	});
});

describe("readClaudeProjectInstructions", () => {
	it("reads CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md and the rules, dropping links out of the checkout", () => {
		const cwd = scratch("claude-checkout-");
		write(join(cwd, "CLAUDE.md"), "Project\n");
		write(join(cwd, ".claude", "CLAUDE.md"), "Dot project\n");
		write(join(cwd, "CLAUDE.local.md"), "Local\n");
		write(join(cwd, ".claude", "rules", "style.md"), "Style\n");
		write(join(cwd, "docs", "shared.md"), "In-repo link\n");
		symlinkSync(join(cwd, "docs", "shared.md"), join(cwd, ".claude", "rules", "linked.md"));
		const secret = write(join(scratch("host-"), "secret.md"), "Host secret\n");
		symlinkSync(secret, join(cwd, ".claude", "rules", "escape.md"));
		expect(readClaudeProjectInstructions(cwd, false).map((file) => file.content.trim())).toEqual(["Project", "Dot project", "Local", "In-repo link", "Style"]);
	});

	it("reads nothing on someone else's branch", () => {
		const cwd = scratch("claude-checkout-");
		write(join(cwd, "CLAUDE.md"), "Project\n");
		expect(readClaudeProjectInstructions(cwd, true)).toEqual([]);
	});
});
