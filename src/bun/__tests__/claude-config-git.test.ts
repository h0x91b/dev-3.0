/**
 * The git `info/exclude` rules dev3 adds for Claude files, against real git in
 * throwaway repos: what matters is what `git status` reports afterwards, which a
 * mocked spawn cannot show.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execSync } from "node:child_process";

vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

// Real git through the async wrapper's shape; `killedBy` makes git end by a signal, with no answer.
const { git } = vi.hoisted(() => ({ git: { killedBy: null as string | null } }));
vi.mock("../spawn", async () => {
	const { createSpawnMock } = await import("./git-test-helpers");
	const real = createSpawnMock();
	return {
		spawn: (cmd: string[], opts?: Record<string, unknown>) =>
			git.killedBy
				? { stdout: new Blob([]).stream(), stderr: new Blob([]).stream(), exited: Promise.resolve(137), signalCode: git.killedBy }
				: real.spawn(cmd, opts),
	};
});

import { isGitTracked, excludeTaskClaudeSettings } from "../claude-config-git";
import { GIT_CONFIG_ISOLATION } from "./git-test-helpers";

const ENV = {
	...process.env,
	...GIT_CONFIG_ISOLATION,
	GIT_AUTHOR_NAME: "Test",
	GIT_AUTHOR_EMAIL: "test@test.com",
	GIT_COMMITTER_NAME: "Test",
	GIT_COMMITTER_EMAIL: "test@test.com",
};

function sh(cmd: string, cwd: string): string {
	return execSync(cmd, { cwd, env: ENV, stdio: "pipe", encoding: "utf-8" });
}

function writeTaskSettings(dir: string): void {
	mkdirSync(join(dir, ".claude"), { recursive: true });
	writeFileSync(join(dir, ".claude", "settings.local.json"), "{\"hooks\":{}}\n");
}

let root: string;
let repo: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-claude-config-git-"));
	repo = join(root, "repo");
	mkdirSync(repo);
	sh("git init -q -b main && git commit -q --allow-empty -m first", repo);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("excludeTaskClaudeSettings", () => {
	it("hides dev3's settings file in a task worktree, so the branch reads as clean", async () => {
		const worktree = join(root, "wt");
		sh(`git worktree add -q -b task "${worktree}"`, repo);
		writeTaskSettings(worktree);
		expect(sh("git status --porcelain", worktree)).toContain(".claude/");

		await excludeTaskClaudeSettings(worktree);

		expect(sh("git status --porcelain", worktree)).toBe("");
		expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf-8")).toContain("/.claude/settings.local.json");
		// Other untracked work under .claude stays visible.
		writeFileSync(join(worktree, ".claude", "agents.md"), "mine\n");
		expect(sh("git status --porcelain -uall", worktree).trim()).toBe("?? .claude/agents.md");
	});

	it("adds nothing when the repo tracks the file", async () => {
		const tracked = join(root, "tracked");
		mkdirSync(tracked);
		sh("git init -q -b main", tracked);
		writeTaskSettings(tracked);
		sh("git add .claude/settings.local.json && git commit -q -m settings", tracked);

		await excludeTaskClaudeSettings(tracked);

		expect(readFileSync(join(tracked, ".git", "info", "exclude"), "utf-8")).not.toContain("settings.local.json");
	});
});

describe("git calls that share a repo or get no answer", () => {
	it("never reads a killed git as 'not tracked': the check throws and no rule is written", async () => {
		writeTaskSettings(repo);
		const before = readFileSync(join(repo, ".git", "info", "exclude"), "utf-8");
		git.killedBy = "SIGKILL";
		try {
			await expect(isGitTracked(join(repo, ".claude", "settings.local.json"))).rejects.toThrow("SIGKILL");
			await expect(excludeTaskClaudeSettings(repo)).resolves.toBeUndefined();
		} finally {
			git.killedBy = null;
		}
		expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf-8")).toBe(before);

		// Not remembered as done: the next launch writes it.
		await excludeTaskClaudeSettings(repo);
		expect(sh("git status --porcelain", repo)).toBe("");
	});
});
