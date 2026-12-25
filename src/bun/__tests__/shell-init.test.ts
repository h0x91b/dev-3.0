import { describe, it, expect, afterAll, afterEach, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_BIN_DIR, installAgentKillGuard } from "../agent-kill-guard";
import { dev3ShellPromptEnv, PROMPT_FILE, SHELL_INIT_DIR, writeShellInit } from "../shell-init";
import { SHELL_PROMPT_STYLES } from "../../shared/shell-prompt-styles";

describe("dev3ShellPromptEnv", () => {
	const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
	const realEnv = process.env.ENV;
	const realRoot = process.env.DEV3_WORKTREE_ROOT;
	beforeEach(() => { delete process.env.DEV3_WORKTREE_ROOT; });
	afterEach(() => {
		if (realRoot === undefined) delete process.env.DEV3_WORKTREE_ROOT;
		else process.env.DEV3_WORKTREE_ROOT = realRoot;
		Object.defineProperty(process, "platform", realPlatform);
		if (realEnv === undefined) delete process.env.ENV;
		else process.env.ENV = realEnv;
	});
	const onPlatform = (platform: string) => Object.defineProperty(process, "platform", { value: platform, configurable: true });

	it("points zsh and sh at the dev3 init files and forwards the user's $ENV — never our own file", () => {
		onPlatform("darwin");
		process.env.ENV = "/home/me/.shrc";
		expect(dev3ShellPromptEnv("/wt/task")).toEqual({
			ZDOTDIR: SHELL_INIT_DIR,
			ENV: `${SHELL_INIT_DIR}/.shrc`,
			DEV3_USER_ENV: "/home/me/.shrc",
			DEV3_WORKTREE_ROOT: "/wt/task",
		});
		onPlatform("linux");
		process.env.ENV = `${SHELL_INIT_DIR}/.shrc`;
		expect(dev3ShellPromptEnv("/wt/task")).not.toHaveProperty("DEV3_USER_ENV");
	});
});

function hasShell(name: string): boolean {
	return process.platform !== "win32" && spawnSync(name, ["-c", "exit 0"]).status === 0;
}

/** A worktree with one staged, one modified and one untracked file. */
function dirtyWorktree(): string {
	const dir = mkdtempSync(join(tmpdir(), "dev3-prompt-"));
	const git = (...args: string[]) =>
		spawnSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=t", ...args], { cwd: dir });
	git("init", "-q", "-b", "feat/a-very-long-branch-name-nobody-wants-to-read");
	mkdirSync(join(dir, "src/bun"), { recursive: true });
	writeFileSync(join(dir, "a.txt"), "a");
	writeFileSync(join(dir, "b.txt"), "b");
	git("add", "-A");
	git("commit", "-qm", "init");
	writeFileSync(join(dir, "a.txt"), "a2");
	git("add", "a.txt");
	writeFileSync(join(dir, "b.txt"), "b2");
	writeFileSync(join(dir, "new.txt"), "n");
	return dir;
}

describe("dev3 prompt style choice", () => {
	const zsh = hasShell("zsh");
	const zshrc = () => readFileSync(`${SHELL_INIT_DIR}/.zshrc`, "utf8");

	afterAll(() => writeShellInit({}));

	it("writes the chosen style into the prompt file the zshrc sources, custom code verbatim, and the default style for empty custom code", () => {
		writeShellInit({ shellPrompt: "minimal" });
		expect(readFileSync(PROMPT_FILE, "utf8").trim()).toBe(SHELL_PROMPT_STYLES.find((s) => s.id === "minimal")!.source);
		expect(zshrc()).toContain(`source "${PROMPT_FILE}"`);
		writeShellInit({ shellPrompt: "custom", shellPromptCustom: "PROMPT='mine> '" });
		expect(readFileSync(PROMPT_FILE, "utf8").trim()).toBe("PROMPT='mine> '");
		writeShellInit({ shellPrompt: "custom", shellPromptCustom: "  " });
		expect(readFileSync(PROMPT_FILE, "utf8").trim()).toBe(SHELL_PROMPT_STYLES[0].source);
	});

	it.skipIf(!zsh)("falls back to the default prompt when custom code does not parse", () => {
		const worktree = dirtyWorktree();
		writeShellInit({ shellPrompt: "custom", shellPromptCustom: "PROMPT='unterminated" });
		const out = spawnSync("zsh", ["-f", "-c", `source ${SHELL_INIT_DIR}/.zshrc; print -r -- "$PROMPT"`], {
			cwd: worktree,
			env: { PATH: process.env.PATH, HOME: worktree, DEV3_WORKTREE_ROOT: worktree },
			encoding: "utf8",
		});
		expect(out.stderr, out.stderr).toContain("dev3: the custom prompt failed to load");
		expect(out.stdout).toContain("${dev3_segments}");
	});
});

describe("the kill guard in a login zsh", () => {
	const zsh = spawnSync("zsh", ["-c", "true"]).status === 0;
	const firstPkill = (env: Record<string, string>) => {
		writeShellInit({});
		const home = mkdtempSync(join(tmpdir(), "guard-login-"));
		return spawnSync("zsh", ["-lc", "command -v pkill"], { encoding: "utf8", env: { HOME: home, ZDOTDIR: SHELL_INIT_DIR, PATH: `${AGENT_BIN_DIR}:/usr/bin:/bin`, ...env } }).stdout.trim();
	};

	// macOS path_helper moves /usr/bin ahead of everything inherited, and Codex runs its commands in a login shell.
	it.skipIf(!zsh || process.platform === "win32")("stays ahead of the system pkill inside a task", () => {
		installAgentKillGuard();
		expect(firstPkill({ DEV3_TASK_ID: "t1" })).toBe(`${AGENT_BIN_DIR}/pkill`);
	});
});
