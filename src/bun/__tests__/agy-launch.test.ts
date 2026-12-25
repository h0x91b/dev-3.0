import { execFileSync } from "node:child_process";
import { renameSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agyHookDialect, writeAgyHooks } from "../../shared/agent-hooks";
import { buildAgySkillContent } from "../agent-skills";
import type { CodingAgent } from "../../shared/types";
import { resolveAgentCommand, type TemplateContext } from "../agents";
import { resolveAccountHome } from "../../shared/user-home";
import { setSpawnOverride, spawnedCommands } from "./git-test-helpers";

vi.mock("../spawn", async () => (await import("./git-test-helpers")).createSpawnMock());

// agy trusts a workspace only by its resolved path: `/tmp/x` is a miss, `/private/tmp/x` a hit.

const AGY: CodingAgent = { id: "a", name: "A", baseCommand: "agy", configurations: [] };
let root: string;
let real: string;
let link: string;

const ctx = (worktreePath: string): TemplateContext => ({
	taskTitle: "t",
	taskDescription: "Fix it",
	projectName: "p",
	projectPath: "/p",
	worktreePath,
});

/** The trusted workspaces inside a launch command's `--settings` argument. */
function trusted(command: string): string[] {
	const raw = command.match(/--settings '(.*?)' -i/)![1]!.replaceAll("'\\''", "'");
	return JSON.parse(raw).trustedWorkspaces;
}

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: real });

function setOriginHead() {
	git("remote", "add", "origin", ".");
	git("update-ref", "refs/remotes/origin/main", "HEAD");
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-agy-launch-"));
	real = join(root, "real");
	link = join(root, "link");
	mkdirSync(real);
	symlinkSync(real, link);
});

afterEach(() => {
	setSpawnOverride(null);
	rmSync(root, { recursive: true, force: true });
});

describe("resolveAgentCommand for agy", () => {
	it("trusts the worktree's realpath, not the symlinked path, falling back to the given path when it does not exist", async () => {
		const command = await resolveAgentCommand(AGY, undefined, ctx(link));
		expect(trusted(command)).toEqual([realpathSync(real)]);
		const missing = join(root, "missing");
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(missing))), "missing worktree").toEqual([missing]);
	});

	it("leaves trust to agy when a foreign workspace has no Git metadata", async () => {
		const command = await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true });
		const settings = JSON.parse(command.match(/--settings '(.*?)' -i/)![1]!.replaceAll("'\\''", "'"));
		expect(settings).not.toHaveProperty("trustedWorkspaces");
		expect(settings.permissions.allow.length).toBeGreaterThan(0);
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: false }))).toEqual([realpathSync(real)]);
	});

	it("skips the git probes on reconnect", async () => {
		const probe = vi.fn(() => ({ exitCode: 1 }));
		setSpawnOverride(probe);
		const command = await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true, reconnect: true });
		expect(probe).not.toHaveBeenCalled();
		expect(trusted(command)).toBeUndefined();
	});

	it("trusts a clean foreign workspace without ever invoking the CLI", async () => {
		git("init", "-q");
		git("commit", "--allow-empty", "-qm", "base");
		setOriginHead();
		const start = spawnedCommands.length;
		const command = await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true });
		expect(trusted(command)).toEqual([realpathSync(real)]);
		expect(command).toMatch(/^agy /);
		const spawned = spawnedCommands.slice(start);
		expect(new Set(spawned.map(cmd => cmd[0]))).toEqual(new Set(["git"]));
		expect(spawned.flat()).not.toContain("--version");
	});

	it("checks the project base again on each foreign launch, including ignored workspace files", async () => {
		const launch = async () => trusted(await resolveAgentCommand(AGY, undefined, ctx(link), { foreignCode: true }));
		git("init", "-q");
		writeFileSync(join(real, ".gitignore"), ".agents/\n");
		git("add", ".");
		git("commit", "-qm", "base");
		expect(await launch()).toBeUndefined();
		setOriginHead();
		writeFileSync(join(real, "app.ts"), "export {};");
		git("add", ".");
		git("commit", "-qm", "app");
		expect(await launch()).toEqual([realpathSync(real)]);

		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true, setupPending: true }))).toBeUndefined();
		writeAgyHooks(real, { dialect: agyHookDialect(resolveAccountHome()) });
		mkdirSync(join(real, ".agents/skills/dev3"), { recursive: true });
		writeFileSync(join(real, ".agents/skills/dev3/SKILL.md"), buildAgySkillContent());
		expect(await launch()).toEqual([realpathSync(real)]);
		writeFileSync(join(real, ".agents/hooks.json"), '{"other":{}}');
		expect(await launch()).toBeUndefined();
		git("add", "-f", ".agents/hooks.json");
		git("commit", "-qm", "add hooks");
		expect(await launch()).toBeUndefined();
	});

	it("allows upstream-only instruction changes but rechecks local edits on resume", async () => {
		git("init", "-q");
		git("commit", "--allow-empty", "-qm", "base");
		writeFileSync(join(real, "AGENTS.md"), "Updated upstream");
		git("add", ".");
		git("commit", "-qm", "docs");
		setOriginHead();
		git("switch", "-q", "-c", "review", "HEAD~1");
		const resume = async () => resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true, resume: true });
		expect(await resume()).toContain("trustedWorkspaces");
		writeFileSync(join(real, "AGENTS.md"), "Changed locally");
		expect(await resume()).not.toContain("trustedWorkspaces");
		git("add", ".");
		git("commit", "-qm", "review changes");
		expect(await resume()).not.toContain("trustedWorkspaces");
	});

	it.each([".agent", "_agent", "_agents", "packages/app/.agents"])("checks hooks in %s", async directory => {
		git("init", "-q");
		git("commit", "--allow-empty", "-qm", "base");
		setOriginHead();
		mkdirSync(join(real, directory), { recursive: true });
		writeFileSync(join(real, directory, "hooks.json"), "{}");
		git("add", ".");
		git("commit", "-qm", "hooks");
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true }))).toBeUndefined();
	});

	describe("dot paths a reviewed branch changes", () => {
		const launch = async () => trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true }));
		const write = (path: string, content = "{}") => {
			mkdirSync(join(real, path, ".."), { recursive: true });
			writeFileSync(join(real, path), content);
		};
		const commit = (path: string, content?: string) => {
			write(path, content);
			git("add", "-f", ".");
			git("commit", "-qm", path);
		};
		beforeEach(() => {
			git("init", "-q");
			git("commit", "--allow-empty", "-qm", "base");
		});

		it.each([
			".agy/hooks.json", ".agyrc", "packages/app/.agy/hooks.json", ".vscode/tasks.json", ".npmrc", ".env",
			".github/copilot-instructions.md", ".github/hooks/start.json", ".github/workflows/.agy/hooks.json",
			".gitignore/hooks.json", ".GitHub/workflows/ci.yml", "docs/.agy \u00e9/hooks.json",
		])("leaves trust to agy for %s", async path => {
			setOriginHead();
			commit(path);
			expect(await launch()).toBeUndefined();
		});

		it.each([
			".gitignore", ".editorconfig", "packages/app/.gitignore", ".github/workflows/ci.yml",
			".github/workflows/.gitkeep", ".github/ISSUE_TEMPLATE/bug.md", "agents.toml", "src/a.b/c.ts",
		])("trusts a branch that adds %s", async path => {
			setOriginHead();
			commit(path);
			expect(await launch()).toEqual([realpathSync(real)]);
		});

		it("judges what the branch changed, not what the base already has or gained since", async () => {
			commit(".agy/settings.json");
			setOriginHead();
			commit("app.ts");
			expect(await launch(), "unchanged").toEqual([realpathSync(real)]);
			git("switch", "-q", "-c", "upstream", "HEAD~1");
			commit(".agy/settings.json", '{"upstream":1}');
			git("update-ref", "refs/remotes/origin/main", "HEAD");
			git("switch", "-q", "-");
			expect(await launch(), "changed upstream only").toEqual([realpathSync(real)]);
			write(".agy/settings.json", '{"local":1}');
			expect(await launch(), "edited in the worktree").toBeUndefined();
			commit(".agy/settings.json", '{"branch":1}');
			expect(await launch(), "changed by the branch").toBeUndefined();
			commit(".agy/settings.json");
			git("mv", ".agy", "plain");
			git("commit", "-qm", "rename");
			expect(await launch(), "moved away").toBeUndefined();
		});

		it.each(["origin/HEAD...HEAD", "HEAD"])("leaves trust to agy when listing changes against %s fails", async range => {
			setOriginHead();
			commit("app.ts");
			expect(await launch()).toEqual([realpathSync(real)]);
			let failed = 0;
			setSpawnOverride(cmd => {
				if (!cmd.includes("--name-only") || !cmd.some(arg => arg === range || arg === `refs/remotes/${range}`)) return undefined;
				failed++;
				return { exitCode: 128 };
			});
			expect(await launch()).toBeUndefined();
			expect(failed).toBe(1);
		});
	});

	it("leaves a base hook that could invoke a modified script to agy", async () => {
		git("init", "-q");
		mkdirSync(join(real, ".agents"));
		writeFileSync(join(real, ".agents/hooks.json"), '{"check":{"SessionStart":[{"type":"command","command":"./check.sh"}]}}');
		git("add", ".");
		git("commit", "-qm", "base");
		setOriginHead();
		writeFileSync(join(real, "check.sh"), "exit 0");
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true }))).toBeUndefined();
	});

	it("accepts local sibling hooks but rejects subdirectories, an invalid base and linked generated hooks", async () => {
		const launch = async (path = real) => trusted(await resolveAgentCommand(AGY, undefined, ctx(path), { foreignCode: true }));
		git("init", "-q");
		git("commit", "--allow-empty", "-qm", "base");
		setOriginHead();
		mkdirSync(join(real, ".codex"));
		mkdirSync(join(real, ".claude"));
		writeFileSync(join(real, ".codex/hooks.json"), "{}");
		writeFileSync(join(real, ".claude/settings.local.json"), "{}");
		expect(await launch()).toEqual([realpathSync(real)]);
		expect(await launch(join(real, ".claude"))).toBeUndefined();
		git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/unknown");
		expect(await launch()).toBeUndefined();
		git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
		writeAgyHooks(real, { dialect: agyHookDialect(resolveAccountHome()) });
		const hooks = join(real, ".agents/hooks.json");
		renameSync(hooks, join(real, "local.json"));
		symlinkSync("../local.json", hooks);
		expect(await launch()).toBeUndefined();
	});

	it("does not grant trust through an unchanged link to a modified hook", async () => {
		git("init", "-q");
		mkdirSync(join(real, ".agents"));
		symlinkSync("../hooks.json", join(real, ".agents/hooks.json"));
		writeFileSync(join(real, "hooks.json"), "{}");
		git("add", ".");
		git("commit", "-qm", "base");
		setOriginHead();
		writeFileSync(join(real, "hooks.json"), '{"other":{}}');
		expect(trusted(await resolveAgentCommand(AGY, undefined, ctx(real), { foreignCode: true }))).toBeUndefined();
	});

	it("spells the statusLine's CLI under the account home, not through ~", async () => {
		const settings = JSON.parse(
			(await resolveAgentCommand(AGY, undefined, ctx(real))).match(/--settings '(.*?)' -i/)![1]!.replaceAll("'\\''", "'"),
		);
		expect(settings.statusLine.command).toContain(`exec ${resolveAccountHome()}/.dev3.0/bin/dev3 statusline agy`);
		expect(settings.statusLine.command).not.toContain("~");
	});

	it("keeps the quota out of the statusLine while rate-limit tracking is off", async () => {
		const off = await resolveAgentCommand(AGY, undefined, ctx(real), { rateLimitTracking: false });
		expect(off).toContain("statusline agy --no-limits");
		const on = await resolveAgentCommand(AGY, undefined, ctx(real), { rateLimitTracking: true });
		expect(on).not.toContain("--no-limits");
	});
});
