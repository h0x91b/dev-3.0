import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeUserDir, readClaudeProjectInstructions, readClaudeUserInstructions } from "../claude-files";
import { harnessSkillCatalog } from "../skill-catalog";

function write(path: string, content: string): string {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	return path;
}

const scratch = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

describe("readClaudeUserInstructions", () => {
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
});

describe("readClaudeProjectInstructions", () => {
	it("reads nothing on someone else's branch", () => {
		const cwd = scratch("claude-checkout-");
		write(join(cwd, "CLAUDE.md"), "Project\n");
		expect(readClaudeProjectInstructions(cwd, true)).toEqual([]);
	});
});
