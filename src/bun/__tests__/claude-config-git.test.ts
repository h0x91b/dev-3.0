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

import { excludeClaudeRuntimeState, excludeTaskAgyConfig, isGitIndexed, isGitTracked, excludeTaskClaudeSettings, excludeTaskCodexHooks } from "../claude-config-git";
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

function writeTaskCodexHooks(dir: string): void {
	mkdirSync(join(dir, ".codex"), { recursive: true });
	writeFileSync(join(dir, ".codex", "hooks.json"), "{\"hooks\":{}}\n");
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

	it("anchors the Claude and Codex rules at the task folder inside the repo", async () => {
		const sub = join(repo, "packages", "app");
		mkdirSync(sub, { recursive: true });
		writeTaskSettings(sub);

		await excludeTaskClaudeSettings(sub);

		writeTaskCodexHooks(sub);
		await excludeTaskCodexHooks(sub);

		const exclude = readFileSync(join(repo, ".git", "info", "exclude"), "utf-8");
		expect(exclude).toContain("/packages/app/.claude/settings.local.json");
		expect(exclude).toContain("/packages/app/.codex/hooks.json");
		expect(sh("git status --porcelain -uall", repo)).toBe("");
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

	it("does nothing outside a git repo, for every exclude helper", async () => {
		const plain = join(root, "plain");
		writeTaskSettings(plain);
		writeTaskCodexHooks(plain);
		await expect(excludeTaskClaudeSettings(plain)).resolves.toBeUndefined();
		await expect(excludeTaskCodexHooks(plain)).resolves.toBeUndefined();
		await expect(excludeTaskAgyConfig(plain)).resolves.toBeUndefined();
	});
});

describe("excludeTaskCodexHooks", () => {
	it("hides dev3's Codex hooks file in a task worktree, so the branch reads as clean", async () => {
		const worktree = join(root, "wt");
		sh(`git worktree add -q -b task "${worktree}"`, repo);
		writeTaskCodexHooks(worktree);
		expect(sh("git status --porcelain", worktree)).toContain(".codex/");

		await excludeTaskCodexHooks(worktree);

		expect(sh("git status --porcelain", worktree)).toBe("");
		expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf-8")).toContain("/.codex/hooks.json");
		// The user's other .codex files stay visible.
		writeFileSync(join(worktree, ".codex", "config.toml"), "model = \"x\"\n");
		expect(sh("git status --porcelain -uall", worktree).trim()).toBe("?? .codex/config.toml");

		// A second worktree of the same repo adds no duplicate rule.
		const second = join(root, "wt-b");
		sh(`git worktree add -q -b task-b "${second}"`, repo);
		writeTaskCodexHooks(second);
		await excludeTaskCodexHooks(second);

		const rules = readFileSync(join(repo, ".git", "info", "exclude"), "utf-8").split("\n").filter((line) => line === "/.codex/hooks.json");
		expect(rules).toHaveLength(1);
		expect(sh("git status --porcelain", second)).toBe("");
	});

	it("adds nothing when the repo tracks the file, which stays visible once modified", async () => {
		const tracked = join(root, "tracked");
		mkdirSync(tracked);
		sh("git init -q -b main", tracked);
		writeTaskCodexHooks(tracked);
		sh("git add .codex/hooks.json && git commit -q -m hooks", tracked);
		writeFileSync(join(tracked, ".codex", "hooks.json"), "{\"hooks\":{\"Stop\":[]}}\n");

		await excludeTaskCodexHooks(tracked);

		expect(readFileSync(join(tracked, ".git", "info", "exclude"), "utf-8")).not.toContain("hooks.json");
		expect(sh("git status --porcelain", tracked).trim()).toBe("M .codex/hooks.json");
	});
});

describe("excludeClaudeRuntimeState", () => {
	it("still excludes a pinned config dir's runtime state", async () => {
		const configDir = join(repo, ".claude");
		mkdirSync(join(configDir, "projects"), { recursive: true });
		writeFileSync(join(configDir, "history.jsonl"), "{}\n");
		writeFileSync(join(configDir, "projects", "x.jsonl"), "{}\n");

		await excludeClaudeRuntimeState(configDir, ["dev3"]);

		expect(sh("git status --porcelain -uall", repo)).toBe("");
		expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf-8")).toContain("/.claude/history.jsonl");
	});
});

describe("excludeTaskAgyConfig", () => {
	function writeAgyConfig(dir: string): void {
		mkdirSync(join(dir, ".agents", "skills", "dev3"), { recursive: true });
		writeFileSync(join(dir, ".agents", "hooks.json"), "{}\n");
		writeFileSync(join(dir, ".agents", "skills", "dev3", "SKILL.md"), "skill\n");
	}

	it("hides the hooks file and the dev3 skill, so the branch reads as clean", async () => {
		const worktree = join(root, "wt-agy");
		sh(`git worktree add -q -b task-agy "${worktree}"`, repo);
		writeAgyConfig(worktree);

		await excludeTaskAgyConfig(worktree);

		expect(sh("git status --porcelain", worktree)).toBe("");
		const exclude = readFileSync(join(repo, ".git", "info", "exclude"), "utf-8");
		expect(exclude).toContain("/.agents/hooks.json");
		expect(exclude).toContain("/.agents/skills/dev3/");

		// The user's other .agents files stay visible.
		mkdirSync(join(worktree, ".agents", "rules"), { recursive: true });
		writeFileSync(join(worktree, ".agents", "rules", "mine.md"), "rule\n");
		expect(sh("git status --porcelain -uall", worktree).trim()).toBe("?? .agents/rules/mine.md");
	});

	it("adds no rule for a tracked hooks file, and excludes only what the launch wrote", async () => {
		const tracked = join(root, "tracked-agy");
		mkdirSync(tracked);
		sh("git init -q -b main", tracked);
		writeAgyConfig(tracked);
		sh("git add .agents/hooks.json && git commit -q -m hooks", tracked);

		await excludeTaskAgyConfig(tracked);

		const exclude = readFileSync(join(tracked, ".git", "info", "exclude"), "utf-8");
		expect(exclude).not.toContain("hooks.json");
		expect(exclude).toContain("/.agents/skills/dev3/");

		// Only what the launch wrote is excluded.
		const only = join(root, "only-skill");
		mkdirSync(only);
		sh("git init -q -b main", only);
		writeAgyConfig(only);

		await excludeTaskAgyConfig(only, { hooks: false, skill: true });

		const onlyExclude = readFileSync(join(only, ".git", "info", "exclude"), "utf-8");
		expect(onlyExclude).not.toContain("hooks.json");
		expect(onlyExclude).toContain("/.agents/skills/dev3/");
	});
});

describe("isGitIndexed", () => {
	it("counts a tracked file whether or not it is still on disk, and nothing else", async () => {
		const dir = join(root, "indexed");
		mkdirSync(join(dir, ".agents"), { recursive: true });
		sh("git init -q -b main", dir);
		writeFileSync(join(dir, ".agents", "hooks.json"), "{}\n");
		writeFileSync(join(dir, "loose.txt"), "x\n");
		sh("git add .agents/hooks.json && git commit -q -m hooks", dir);

		expect(await isGitIndexed(join(dir, ".agents", "hooks.json"))).toBe(true);
		expect(await isGitIndexed(join(dir, "loose.txt"))).toBe(false);

		rmSync(join(dir, ".agents"), { recursive: true });
		expect(await isGitIndexed(join(dir, ".agents", "hooks.json"))).toBe(true);
		expect(await isGitIndexed(join(dir, ".agents", "skills", "dev3", "SKILL.md"))).toBe(false);
	});
});

describe("git calls that share a repo or get no answer", () => {
	it("keeps every rule when launches of one repo run at the same time", async () => {
		const trees = ["a", "b", "c", "d"].map((name) => {
			const dir = join(repo, "packages", name);
			mkdirSync(dir, { recursive: true });
			writeTaskSettings(dir);
			writeTaskCodexHooks(dir);
			return dir;
		});

		await Promise.all(trees.flatMap((dir) => [excludeTaskClaudeSettings(dir), excludeTaskCodexHooks(dir)]));

		expect(sh("git status --porcelain -uall", repo)).toBe("");
	});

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
