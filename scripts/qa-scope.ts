/**
 * Scoped data root for a QA app instance (`bun run dev --qa`).
 *
 * WHY: an instance started for browser verification renders the developer's whole
 * real board, so another task's "Branch Merged — mark completed?" dialog is live
 * and clickable and another task's live terminal is one navigation away. Two vents
 * reported an agent aborting its verification rather than risk the click. Pointing
 * `$DEV3_HOME` at a throwaway root removes the reachability instead of gating it:
 * the other tasks are not in this instance's data at all.
 *
 * Two fixtures, because there are two jobs:
 *   - `seeded`  — one throwaway git project, no tasks. The QA default.
 *   - `virgin`  — nothing at all. The state a brand-new user is in, which nobody
 *                 could reach before without risking their real data.
 *
 * The redirect never touches the real `~/.dev3.0` — no rename, no move, no
 * delete, nothing read out of it. See
 * `decisions/2026/08/21/scoped-qa-app-instance.md`.
 *
 * The scope also owns HOME, TMPDIR and every agent's config folder, starts the app from a
 * clean environment, and refuses real agent programs. See
 * `decisions/2026/12/24/qa-scope-disposable-home.md`.
 */

import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { withoutUserCredentials } from "../src/bun/harness/privacy";
import { isBaseKey } from "../src/bun/pane-launch-env";
import { DEFAULT_TMUX_SOCKET } from "../src/bun/tmux/constants";
import {
	QA_AGENT_PROGRAMS, QA_AGENTS_BIN_ENV, QA_AGENTS_DIR_ENV, QA_REFUSAL_MARKER, qaAgentFile, qaRefusalMessage,
} from "../src/shared/qa-scope";
import type { Project } from "../src/shared/types";

export type QaScopeMode = "seeded" | "virgin";

function safeRealpath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

/**
 * Stable per worktree AND per mode, so a restart reuses the same scoped board
 * instead of handing back a fresh one, and the seeded fixture can never leak into
 * a virgin first-run. Deliberately NOT keyed by pid, unlike `test-isolation.ts`.
 */
export function qaScopeRoot(worktreeRoot: string, mode: QaScopeMode, tempRoot = tmpdir()): string {
	const id = createHash("sha256").update(safeRealpath(worktreeRoot)).digest("hex").slice(0, 12);
	return join(tempRoot, "dev3-qa", id, mode);
}

/**
 * Everything the app and its children resolve a user path through. `HOME` moves with the data root, so
 * skills, hooks, trust entries and agent logins land in the scope: `<root>/home` is the home, and
 * `DEV3_HOME` keeps its usual place in it. `CFFIXED_USER_HOME` is what macOS frameworks read instead of
 * HOME. `TMUX_TMPDIR` gives the instance its own tmux server and stays short, because a macOS socket
 * path stops at 104 bytes. `DEV3_TEST_ROOT` holds the scratch files that otherwise go to /tmp.
 * `DEV3_PI_AGENT_HOME` replaces `~/.pi/agent` as the source a pi account dir links from.
 */
export function qaScopeEnv(root: string): Record<string, string> {
	const at = (...parts: string[]) => join(root, ...parts).replaceAll("\\", "/");
	return {
		DEV3_HOME: at("home", ".dev3.0"),
		DEV3_LOG_DIR: at("logs"),
		TMUX_TMPDIR: at("t"),
		DEV3_PI_AGENT_HOME: at("pi-agent"),
		DEV3_TEST_ROOT: at("tmp"),
		HOME: at("home"),
		USERPROFILE: at("home"),
		CFFIXED_USER_HOME: at("home"),
		APPDATA: at("home", "AppData", "Roaming"),
		LOCALAPPDATA: at("home", "AppData", "Local"),
		XDG_CONFIG_HOME: at("home", ".config"),
		XDG_CACHE_HOME: at("home", ".cache"),
		XDG_DATA_HOME: at("home", ".local", "share"),
		XDG_STATE_HOME: at("home", ".local", "state"),
		TMPDIR: at("tmp"),
		TMP: at("tmp"),
		TEMP: at("tmp"),
		[QA_AGENTS_BIN_ENV]: at("agents"),
	};
}

/** What Windows needs to run anything; the POSIX list is `isBaseKey`. Matched without case. */
const WINDOWS_BASE_KEYS = new Set([
	"path", "pathext", "systemroot", "systemdrive", "windir", "comspec", "os", "number_of_processors", "processor_architecture",
	"programfiles", "programfiles(x86)", "programw6432", "programdata", "commonprogramfiles", "psmodulepath", "username", "public",
]);
/** Base keys that lead back to the user's keys, keyrings or package caches. */
const REAL_USER_KEY = /^(?:SSH_|DBUS_|XDG_|BUN_|DEV3_CLI_SOCKET$|DEV3_AGENT_PROOF$|DEV3_PI_AGENT_HOME$)/;

/**
 * What a scoped app may keep of the shell that starts it: an allowlist, because a login, a config folder
 * (`CLAUDE_CONFIG_DIR`) or an API key can sit in a variable of any name.
 */
export function qaInheritedEnv(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): Record<string, string> {
	const kept: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined || REAL_USER_KEY.test(key)) continue;
		if (isBaseKey(key) || (platform === "win32" && WINDOWS_BASE_KEYS.has(key.toLowerCase()))) kept[key] = value;
	}
	return withoutUserCredentials(kept);
}

/** The whole environment of a scoped app and of the build steps before it. */
export function qaLaunchEnv(
	scope: Record<string, string>,
	parent: Record<string, string | undefined>,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	const env = { ...qaInheritedEnv(parent, platform), ...scope };
	const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
	env[pathKey] = [scope[QA_AGENTS_BIN_ENV], env[pathKey]].filter(Boolean).join(delimiter);
	return env;
}

function isExecutable(path: string): boolean {
	try {
		if (!statSync(path).isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** The caller's stand-ins by program name. Refuses a folder that would let an installed agent in. */
export function qaSyntheticAgents(dir: string | undefined, path: string | undefined): Map<string, string> {
	const agents = new Map<string, string>();
	if (!dir) return agents;
	if (!isAbsolute(dir) || !existsSync(dir)) throw new Error(`[qa-scope] ${QA_AGENTS_DIR_ENV} must be an existing absolute folder, got ${JSON.stringify(dir)}`);
	const real = realpathSync(dir);
	if ((path ?? "").split(delimiter).some((entry) => entry && safeRealpath(entry) === real)) {
		throw new Error(`[qa-scope] ${QA_AGENTS_DIR_ENV}=${dir} is on PATH, so it may hold real agent programs. Use a folder of its own.`);
	}
	for (const name of readdirSync(dir)) {
		const file = join(dir, name);
		if (!isExecutable(file)) continue;
		const inner = relative(real, realpathSync(file));
		if (inner.startsWith("..") || isAbsolute(inner)) throw new Error(`[qa-scope] ${file} is a link out of its folder, so it may be a real agent program`);
		agents.set(name.replace(/\.(exe|cmd|bat)$/i, ""), file);
	}
	return agents;
}

function agentFileContent(program: string, synthetic: string | undefined, platform: NodeJS.Platform): string {
	if (platform === "win32") {
		if (synthetic) return `@"${synthetic}" %*\r\n`;
		return `@rem ${QA_REFUSAL_MARKER}\r\n@echo ${qaRefusalMessage(program).replace(/[<>]/g, "")} 1>&2\r\n@exit /b 126\r\n`;
	}
	const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
	if (synthetic) return `#!/bin/sh\nexec ${quote(synthetic)} "$@"\n`;
	return `#!/bin/sh\n# ${QA_REFUSAL_MARKER}\necho ${quote(qaRefusalMessage(program))} >&2\nexit 126\n`;
}

/** Rewritten on every start, so a stand-in dropped from the folder is refused again. */
export function writeQaAgents(bin: string, synthetic: Map<string, string>, platform: NodeJS.Platform = process.platform): void {
	rmSync(bin, { recursive: true, force: true });
	mkdirSync(bin, { recursive: true });
	for (const program of new Set([...QA_AGENT_PROGRAMS, ...synthetic.keys()])) {
		writeFileSync(qaAgentFile(bin, program, platform), agentFileContent(program, synthetic.get(program), platform), { mode: 0o755 });
	}
	// Agent logins live in the macOS keychain, which no HOME redirects. 44 is its "item not found".
	if (platform === "darwin") writeFileSync(join(bin, "security"), `#!/bin/sh\n# ${QA_REFUSAL_MARKER}\nexit 44\n`, { mode: 0o755 });
}

/** The scope's own dotfiles. The login shell on macOS puts system folders before PATH, so each rc puts the stand-ins back in front. */
function writeQaHome(home: string, bin: string): void {
	const pathLine = `export PATH="${bin}:$PATH"\n`;
	for (const name of [".zshrc", ".bash_profile", ".bashrc", ".profile"]) writeIfMissing(join(home, name), pathLine);
	writeIfMissing(join(home, ".gitconfig"), "[user]\n\tname = dev3 QA fixture\n\temail = qa@dev3.invalid\n");
}

function writeIfMissing(path: string, content: string): void {
	if (!existsSync(path)) writeFileSync(path, content);
}

/**
 * The browser code of a scoped run on a machine that has none yet: kept in the scope, because
 * writing `~/.dev3.0/dev-web-access-code` would write to the real home.
 */
export function qaAccessCodeFile(worktreeRoot: string, scope: string): string {
	return join(qaScopeRoot(worktreeRoot, scope === "virgin" ? "virgin" : "seeded"), "web-access-code");
}

export function qaFixtureRepo(root: string): string {
	return join(root, "fixture-repo");
}

/**
 * One throwaway git project and NO tasks. A task the QA run needs is created
 * through the UI, which is both safe here and a real exercise of the flow —
 * hand-seeding `tasks.json` would only add a fixture whose shape can drift from
 * the `Task` type without anything noticing.
 */
export function qaFixtureProject(repoPath: string, createdAt: string): Project {
	return {
		id: "0da3f0a0-0000-4000-8000-000000000001",
		name: "QA Fixture",
		path: repoPath.replaceAll("\\", "/"),
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt,
		portCount: 0,
	};
}

export type QaScopeRunner = (command: string[], cwd: string, env: Record<string, string>) => void;

/** Injectable: vitest stubs the Bun runtime, so a real spawn is not available there. */
const bunRunner: QaScopeRunner = (command, cwd, env) => {
	const result = Bun.spawnSync(command, { cwd, stdout: "ignore", stderr: "pipe", env });
	if (result.exitCode !== 0) {
		const detail = result.stderr ? new TextDecoder().decode(result.stderr).trim() : "";
		throw new Error(`[qa-scope] ${command.join(" ")} failed (exit ${result.exitCode}) ${detail}`);
	}
};

/**
 * Idempotent, and non-destructive on purpose: an existing scoped root is reused
 * as-is, board state included. Re-virginising is a deliberate `rm -rf` of the
 * printed root, never a silent wipe on start — a mode that erases state every
 * boot cannot show what a returning first-run user sees.
 */
export function seedQaScope(
	root: string,
	mode: QaScopeMode,
	now = new Date().toISOString(),
	run: QaScopeRunner = bunRunner,
	parent: Record<string, string | undefined> = process.env,
): Record<string, string> {
	// Named in the app's env however the scope was asked for (`--qa` too): the harness keys its credential isolation on it.
	const env: Record<string, string> = { ...qaScopeEnv(root), DEV3_QA_SCOPE: mode };
	const syntheticDir = parent[QA_AGENTS_DIR_ENV]?.trim();
	const synthetic = qaSyntheticAgents(syntheticDir, parent.PATH);
	if (syntheticDir) env[QA_AGENTS_DIR_ENV] = syntheticDir;
	// The data root, log dir and tmux dir are created even for `virgin`: an absent parent is
	// not "a new user", it is a different failure, and the app creates this dir on
	// first run anyway.
	for (const dir of [env.DEV3_HOME, env.DEV3_LOG_DIR, env.TMUX_TMPDIR, env.TMPDIR]) mkdirSync(dir, { recursive: true });
	writeQaHome(env.HOME, env[QA_AGENTS_BIN_ENV]);
	writeQaAgents(env[QA_AGENTS_BIN_ENV], synthetic);
	if (mode === "virgin") return env;

	const repo = qaFixtureRepo(root);
	mkdirSync(repo, { recursive: true });
	if (!existsSync(join(repo, ".git"))) {
		const gitEnv = qaLaunchEnv(env, parent);
		run(["git", "init", "--initial-branch=main"], repo, gitEnv);
		writeFileSync(join(repo, "README.md"), "Throwaway repo for scoped dev3 QA. Safe to delete.\n");
		run(["git", "add", "README.md"], repo, gitEnv);
		run(["git", "commit", "-m", "QA fixture"], repo, gitEnv);
	}

	const projectsFile = join(env.DEV3_HOME, "projects.json");
	if (!existsSync(projectsFile)) {
		writeFileSync(projectsFile, `${JSON.stringify([qaFixtureProject(repo, now)], null, 2)}\n`);
	}
	return env;
}

export function qaTmuxSocketDir(env: Record<string, string>, uid = process.getuid?.() ?? 0): string {
	return join(env.TMUX_TMPDIR, `tmux-${uid}`);
}

/**
 * The scoped app's own tmux shim when it wrote one, so the client matches the
 * server's version; PATH `tmux` otherwise.
 */
export function qaTmuxBinary(env: Record<string, string>): string {
	const shim = join(env.DEV3_HOME, "bin", "tmux");
	return existsSync(shim) ? shim : "tmux";
}

/** What to run, before `rm -rf`, so a reset does not orphan the scoped server. */
export function qaScopeResetHint(root: string, env: Record<string, string>): string {
	const socket = join(qaTmuxSocketDir(env), DEFAULT_TMUX_SOCKET);
	return `${qaTmuxBinary(env)} -S ${socket} kill-server; rm -rf ${root}`;
}

export type QaTmuxKiller = (command: string[]) => void;

const bunKiller: QaTmuxKiller = (command) => {
	Bun.spawnSync(command, { stdout: "ignore", stderr: "ignore", env: process.env, timeout: 3_000 });
};

/**
 * Stop every tmux server in the scoped socket directory. The directory belongs
 * to this scope alone, so nothing in it can be the real app's server. Best
 * effort: a server that does not answer is left to the reset hint.
 */
export function stopQaScopeTmux(
	env: Record<string, string>,
	kill: QaTmuxKiller = bunKiller,
	platform: NodeJS.Platform = process.platform,
): string[] {
	if (platform === "win32") return [];
	const dir = qaTmuxSocketDir(env);
	let sockets: string[];
	try {
		sockets = readdirSync(dir);
	} catch {
		return [];
	}
	const binary = qaTmuxBinary(env);
	for (const socket of sockets) kill([binary, "-S", join(dir, socket), "kill-server"]);
	return sockets;
}
