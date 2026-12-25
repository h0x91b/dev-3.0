import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchClaudeConfigLocation } from "../../shared/claude-config-dir";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { createSpawnMock } from "./git-test-helpers";

describe("launchClaudeConfigLocation", () => {
	it("lets the launch env win over the server's own env (its unset sentinel meaning the default dir), inheriting the server's dir otherwise", () => {
		expect(launchClaudeConfigLocation({ CLAUDE_CONFIG_DIR: "/proj" }, { CLAUDE_CONFIG_DIR: "/server" }, "/h").dir).toBe("/proj");
		expect(launchClaudeConfigLocation({}, { CLAUDE_CONFIG_DIR: "/server" }, "/h").dir).toBe("/server");
		expect(launchClaudeConfigLocation(undefined, {}, "/h").dir).toBe("/h/.claude");
		{
		const location = launchClaudeConfigLocation({ CLAUDE_CONFIG_DIR: ENV_UNSET }, { CLAUDE_CONFIG_DIR: "/server" }, "/h");
		expect(location).toEqual({ dir: "/h/.claude", claudeJson: "/h/.claude.json", pinned: false });
		}
	});
});

const pushCliToast = vi.fn();

describe("ensureClaudeTrust / ensureClaudeConfigDir with a pinned dir", () => {
	let home = "";
	let worktree = "";
	const remember = vi.fn();
	let accountDirs: string[] = [];

	beforeEach(() => {
		accountDirs = [];
		home = mkdtempSync(join(tmpdir(), "dev3-claude-dir-"));
		worktree = join(home, "wt");
		mkdirSync(worktree);
		vi.resetModules();
		vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
		remember.mockReset();
		vi.doMock("node:os", async (importOriginal) => ({ ...(await importOriginal<typeof import("node:os")>()), homedir: () => home }));
		vi.doMock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
		// The suite stubs Bun.spawn; these tests need real git answers.
		vi.doMock("../spawn", async (importOriginal) => ({
			...(await importOriginal<typeof import("../spawn")>()),
			spawn: createSpawnMock().spawn,
		}));
		vi.doMock("../claude-config-dirs", () => ({ rememberPinnedClaudeConfigDir: remember }));
		pushCliToast.mockReset();
		vi.doMock("../rpc-handlers/shared", () => ({ pushCliToast }));
		vi.doMock("../agent-accounts", async (importOriginal) => ({
			...(await importOriginal<typeof import("../agent-accounts")>()),
			getActiveClaudeConfigDir: vi.fn(async () => null),
			listClaudeAccountDirs: vi.fn(() => accountDirs),
		}));
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllEnvs();
		vi.doUnmock("node:os");
		vi.doUnmock("../spawn");
		vi.doUnmock("../rpc-handlers/shared");
		rmSync(home, { recursive: true, force: true });
	});

	it("writes trust into the pinned dir's .claude.json, and into ~/.claude.json only when nothing pins", async () => {
		const pinned = join(home, "pinned");
		const { ensureClaudeTrust } = await import("../agents");
		await ensureClaudeTrust(worktree, undefined, undefined, { CLAUDE_CONFIG_DIR: pinned });

		const data = JSON.parse(readFileSync(join(pinned, ".claude.json"), "utf-8"));
		expect(data.projects[realpathSync(worktree)].hasTrustDialogAccepted).toBe(true);
		expect(existsSync(join(home, ".claude.json"))).toBe(false);
		expect(remember).toHaveBeenCalledWith(pinned);

		// Nothing pins a dir: ~/.claude.json is used and nothing is remembered.
		remember.mockReset();
		await ensureClaudeTrust(worktree, undefined, undefined, {});
		expect(existsSync(join(home, ".claude.json"))).toBe(true);
		expect(remember).not.toHaveBeenCalled();
	});

	it("leaves a committed settings.json alone, patches the task's local settings and hides runtime state from git", async () => {
		const project = join(home, "project");
		const pinned = join(project, ".claude");
		mkdirSync(pinned, { recursive: true });
		const committed = `${JSON.stringify({ permissions: { allow: ["Bash(ls *)"] } }, null, 2)}\n`;
		writeFileSync(join(pinned, "settings.json"), committed);
		const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: project });
		git("init", "-q");
		git("add", ".claude/settings.json");
		git("commit", "-qm", "init");
		vi.stubEnv("DEV3_HOME", join(home, ".dev3.0"));
		const taskDir = join(home, ".dev3.0", "worktrees", "p", "wt");
		mkdirSync(taskDir, { recursive: true });

		const { ensureClaudeConfigDir } = await import("../agents");
		await ensureClaudeConfigDir({ CLAUDE_CONFIG_DIR: pinned }, taskDir);

		expect(readFileSync(join(pinned, "settings.json"), "utf-8")).toBe(committed);
		const local = JSON.parse(readFileSync(join(taskDir, ".claude/settings.local.json"), "utf-8"));
		expect(local.sandbox.network.allowUnixSockets).toContain(`${home}/.dev3.0/sockets`);
		expect(existsSync(join(pinned, "skills/dev3/SKILL.md"))).toBe(true);
		writeFileSync(join(pinned, ".claude.json"), "{}");
		expect(git("status", "--porcelain").toString()).toBe("");
	});

	describe("off macOS, a pin whose login git would not ignore after provisioning", () => {
		let project = "";
		let pinned = "";
		const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: project });

		beforeEach(() => {
			project = join(home, "project");
			pinned = join(project, ".claude");
			mkdirSync(project);
			git("init", "-q");
			vi.stubEnv("DEV3_HOME", join(home, ".dev3.0"));
		});

		it("clears the pin when a .gitignore negation keeps the login visible, but not on macOS", async () => {
			writeFileSync(join(project, ".gitignore"), "!.claude/.credentials.json\n");
			const { ensureClaudeConfigDir } = await import("../agents");
			const linux = { CLAUDE_CONFIG_DIR: pinned };
			await ensureClaudeConfigDir(linux, project, "linux");
			const darwin = { CLAUDE_CONFIG_DIR: pinned };
			await ensureClaudeConfigDir(darwin, project, "darwin");

			expect(linux.CLAUDE_CONFIG_DIR).toBe(ENV_UNSET);
			expect(darwin.CLAUDE_CONFIG_DIR).toBe(pinned);
		});
	});
});

describe("projectClaudeConfigDirAllowed", () => {
	let root = "";
	let project = "";
	const spawned = vi.fn();
	let gitCannotRun = false;
	const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: project });

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-claude-allowed-"));
		project = join(root, "project");
		mkdirSync(project);
		spawned.mockReset();
		pushCliToast.mockReset();
		gitCannotRun = false;
		vi.resetModules();
		vi.doMock("../rpc-handlers/shared", () => ({ pushCliToast }));
		vi.doMock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }) }));
		// The suite stubs Bun.spawn; these tests need real git answers. One mock per module:
		// a second doMock of the same path races the first one's async factory, so tests flip a flag.
		vi.doMock("../spawn", async (importOriginal) => ({
			...(await importOriginal<typeof import("../spawn")>()),
			spawn: (cmd: string[], opts?: Record<string, unknown>) => {
				spawned(cmd);
				if (gitCannotRun) throw new Error('Executable not found in $PATH: "git"');
				return createSpawnMock().spawn(cmd, opts);
			},
		}));
	});

	afterEach(() => {
		vi.doUnmock("../spawn");
		vi.doUnmock("../logger");
		vi.doUnmock("../rpc-handlers/shared");
		rmSync(root, { recursive: true, force: true });
	});

	async function allowed(value: string, platform: string, kind?: "git" | "virtual") {
		const { projectClaudeConfigDirAllowed } = await import("../claude-config-git");
		return projectClaudeConfigDirAllowed({ path: project, kind }, value, platform);
	}

	it("refuses it on Linux and Windows when the login file is tracked or un-ignored", async () => {
		mkdirSync(join(project, ".claude"));
		writeFileSync(join(project, ".claude", ".credentials.json"), "{}");
		git("init", "-q");
		git("add", ".claude/.credentials.json");
		git("commit", "-qm", "init");
		expect(await allowed(join(project, ".claude"), "linux")).toBe(false);
		expect(await allowed(join(project, ".claude"), "win32")).toBe(false);
		expect(await allowed(join(project, ".claude"), "darwin")).toBe(true);

		git("rm", "-q", "--cached", ".claude/.credentials.json");
		writeFileSync(join(project, ".gitignore"), "!.claude/.credentials.json\n");
		expect(await allowed(join(project, ".claude"), "linux")).toBe(false);
	});

	it("refuses instead of throwing when git cannot run", async () => {
		gitCannotRun = true;
		expect(await allowed(join(project, ".claude"), "linux")).toBe(false);
		expect(spawned).toHaveBeenCalled();
	});
});
