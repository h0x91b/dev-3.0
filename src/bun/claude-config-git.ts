/**
 * A Claude config dir pinned inside a git repo - typically a project's own
 * `.claude`, set through CLAUDE_CONFIG_DIR - also holds Claude's runtime state
 * and the skills dev3 installs. Keep both out of `git status` through the repo's
 * own `info/exclude`, which is never committed, the way auto-configure does.
 */
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { CliToastMessageKey, Project } from "../shared/types";
import { gitInstalled, hasGitEntryAbove } from "./git-binary";
import { expandAgentEnvDefault } from "../shared/agent-env-defaults";
import { normalizeClaudeConfigDir } from "../shared/claude-config-dir";
import { resolveDev3Home } from "../shared/dev3-home";
import { createLogger } from "./logger";
import { spawn } from "./spawn";

const log = createLogger("claude-config-git");

/** What Claude Code writes into its config dir at runtime, relative to that dir. */
export const CLAUDE_RUNTIME_STATE = [
	".claude.json",
	".claude.json.*",
	".credentials.json",
	".last-cleanup",
	".last-update-result.json",
	"history.jsonl",
	"stats-cache.json",
	"rate_tracking.json",
	"mcp-needs-auth-cache.json",
	"policy-limits.json",
	"policy-limits.json.*",
	"remote-settings.json",
	"remote-settings.json.*",
	"daemon.log",
	"projects/",
	"sessions/",
	"session-env/",
	"file-history/",
	"shell-snapshots/",
	"paste-cache/",
	"image-cache/",
	"cache/",
	"downloads/",
	"backups/",
	"todos/",
	"tasks/",
	"teams/",
	"statsig/",
	"ide/",
	"state/",
	"daemon/",
	"jobs/",
	"chrome/",
	"worktrees/",
] as const;

/** A repo-relative path prefix with gitignore glob characters escaped. */
function escapeExcludePrefix(prefix: string): string {
	return prefix.replace(/[\\*?[]/g, "\\$&");
}

/** `info/exclude` rules for one config dir, anchored at the repo root via `prefix` (e.g. `.claude/`). */
export function claudeRuntimeExcludeRules(prefix: string, skillNames: readonly string[]): string[] {
	const base = `/${escapeExcludePrefix(prefix)}`;
	return [...CLAUDE_RUNTIME_STATE, ...skillNames.map((name) => `skills/${name}/`)].map((entry) => `${base}${entry}`);
}

/** Never synchronous: on a busy machine one git call here held the whole app for 6 s. A killed git throws, since it gave no answer. */
async function git(args: string[], cwd: string): Promise<{ ok: boolean; exitCode: number; stdout: string; stderr: string }> {
	// Without Git and without a repository the answer is known; with a repository nobody can say, so spawn throws.
	if (!gitInstalled() && !hasGitEntryAbove(cwd)) return { ok: false, exitCode: 128, stdout: "", stderr: "not a git repository" };
	const proc = spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { LC_ALL: "C" } });
	const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
	if (proc.signalCode) throw new Error(`git ${args[0]} was killed by ${proc.signalCode}`);
	return { ok: exitCode === 0, exitCode, stdout, stderr };
}

/** True when `file` is tracked by the git repo it sits in. */
export async function isGitTracked(file: string): Promise<boolean> {
	if (!existsSync(file)) return false;
	return (await git(["ls-files", "--error-unmatch", "--", basename(file)], dirname(file))).ok;
}

/**
 * True when the repo's index lists `file`, whether or not it is still on disk: a tracked file the
 * user deleted is a pending change they made on purpose, and dev3 must not bring it back.
 */
export async function isGitIndexed(file: string): Promise<boolean> {
	let dir = dirname(file);
	while (!existsSync(dir)) {
		const parent = dirname(dir);
		if (parent === dir) return false;
		dir = parent;
	}
	return (await git(["ls-files", "--error-unmatch", "--", relative(dir, file)], dir)).ok;
}

const excluded = new Set<string>();

/**
 * Append the rules `rulesFor(prefix)` builds to the `info/exclude` of the repo `dir`
 * sits in (never committed), skipping rules already there. `prefix` is `dir` relative
 * to the repo root; null means nothing to exclude now, so the next launch asks again.
 * Once per key per process once written; never throws.
 */
async function addExcludeRules(key: string, dir: string, rulesFor: (prefix: string) => Promise<string[] | null> | string[], label: string): Promise<void> {
	if (excluded.has(key) || !existsSync(dir)) return;
	try {
		const res = await git(["rev-parse", "--git-path", "info/exclude", "--show-prefix"], dir);
		if (!res.ok) return;
		const [gitPath, prefix = "", ...rest] = res.stdout.split("\n");
		if (!gitPath || rest.some((line) => line.length > 0)) return;
		const rules = await rulesFor(prefix);
		if (!rules) return;
		// No await from here to the write: launches of one repo share this file.
		const excludePath = isAbsolute(gitPath) ? gitPath : join(dir, gitPath);
		const content = existsSync(excludePath) ? readFileSync(excludePath, "utf-8") : "";
		const present = new Set(content.split("\n").map((line) => line.trimEnd()));
		const missing = rules.filter((rule) => !present.has(rule));
		if (missing.length === 0) {
			excluded.add(key);
			return;
		}
		mkdirSync(dirname(excludePath), { recursive: true });
		const separator = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
		writeFileSync(excludePath, `${content}${separator}# dev3: ${label} in ${prefix}\n${missing.join("\n")}\n`);
		// Marked only once written, so a failed write is retried by the next launch.
		excluded.add(key);
		log.info("Excluded from git", { dir, label, rules: missing.length });
	} catch (err) {
		log.warn("Failed to write git exclude rules (non-fatal)", { dir, label, error: String(err) });
	}
}

/** Add the runtime-state rules for `configDir` to its repo's `info/exclude`. Once per dir per process once written; never throws. */
export function excludeClaudeRuntimeState(configDir: string, skillNames: readonly string[]): Promise<void> {
	return addExcludeRules(`runtime:${configDir}`, configDir, (prefix) => claudeRuntimeExcludeRules(prefix, skillNames), "Claude runtime state");
}

/** Exclude one existing file (`path` relative to `dir`, forward slashes) unless the repo tracks it. Never throws. */
async function excludeUntrackedFile(key: string, dir: string, path: string, label: string): Promise<void> {
	const file = join(dir, path);
	if (!existsSync(file)) return;
	await addExcludeRules(key, dir, async (prefix) => ((await isGitTracked(file)) ? null : [`/${escapeExcludePrefix(prefix)}${path}`]), label);
}

/**
 * A pinned config dir's `settings.json` that dev3 itself created (none existed before the launch).
 * Untracked, it reads as uncommitted work in the project. Excluded only while the repo does not track it. Never throws.
 */
export function excludeDev3CreatedClaudeSettings(configDir: string): Promise<void> {
	return excludeUntrackedFile(`config-settings:${configDir}`, configDir, "settings.json", "dev3-created Claude settings");
}

/**
 * dev3 writes Claude's hooks and approvals into the task folder's
 * `.claude/settings.local.json`. Untracked, it reads as uncommitted work: it holds
 * back the merge-completion offer and warns on Complete. Exclude it unless the
 * repo tracks it. Never throws.
 */
export function excludeTaskClaudeSettings(taskDir: string): Promise<void> {
	return excludeUntrackedFile(`task-settings:${taskDir}`, taskDir, ".claude/settings.local.json", "dev3 task settings");
}

/**
 * Same as `excludeTaskClaudeSettings`, for the `.codex/hooks.json` dev3 writes. Only that file, never `.codex/`.
 * `info/exclude` is shared by the whole repo, so the rule also hides an untracked one in the main checkout.
 */
export function excludeTaskCodexHooks(taskDir: string): Promise<void> {
	return excludeUntrackedFile(`task-codex-hooks:${taskDir}`, taskDir, ".codex/hooks.json", "dev3 Codex hooks");
}

/**
 * Same as `excludeTaskCodexHooks`, for what dev3 writes into an agy worktree: `.agents/hooks.json`
 * (unless the repo tracks it) and the `.agents/skills/dev3/` skill. Never the whole `.agents/`.
 * `written` names what this launch really wrote, so a file dev3 left alone is never excluded.
 */
export function excludeTaskAgyConfig(taskDir: string, written: { hooks: boolean; skill: boolean } = { hooks: true, skill: true }): Promise<void> {
	const hooks = join(taskDir, ".agents", "hooks.json");
	const skill = join(taskDir, ".agents", "skills", "dev3", "SKILL.md");
	return addExcludeRules(`task-agy-config:${taskDir}:${written.hooks}:${written.skill}`, taskDir, async (prefix) => {
		const base = `/${escapeExcludePrefix(prefix)}.agents/`;
		return [
			...(written.hooks && existsSync(hooks) && !(await isGitTracked(hooks)) ? [`${base}hooks.json`] : []),
			...(written.skill && existsSync(skill) && !(await isGitTracked(skill)) ? [`${base}skills/dev3/`] : []),
		];
	}, "dev3 agy config");
}

/** The nearest existing ancestor of `dir` (itself included), and the path from it down to `dir` with forward slashes. */
function nearestExisting(dir: string): { base: string; tail: string } | null {
	let base = dir;
	while (!existsSync(base)) {
		const parent = dirname(base);
		if (parent === base) return null;
		base = parent;
	}
	return { base, tail: relative(base, dir).split(sep).join("/") };
}

/**
 * A one-rule excludes file standing in for the `info/exclude` rule a launch writes, so the check
 * changes no repo. It lives in dev3's per-user home, not the shared tmpdir another user can pre-create.
 */
function loginRuleFile(): string {
	const dir = resolveDev3Home();
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "claude-login-exclude");
	if (!existsSync(file) || readFileSync(file, "utf-8") !== ".credentials.json\n") writeFileSync(file, ".credentials.json\n");
	return file;
}

/**
 * Whether the `.credentials.json` Claude Code would write into `configDir` stays out of git:
 * "out-of-git" when no work tree holds the dir or git ignores the file, "exposed" when the file
 * is tracked or un-ignored, "git-error" when git cannot answer (dubious ownership, git missing).
 * By default the launch's exclude rule is assumed present (supplied through `core.excludesFile`);
 * `assumeLaunchRule: false` asks git about the repo as it is. Read-only.
 */
export async function claudeLoginGitState(configDir: string, opts: { assumeLaunchRule?: boolean } = {}): Promise<ClaudeLoginGitState> {
	try {
		const located = nearestExisting(configDir);
		if (!located) return "git-error";
		const base = realpathSync(located.base);
		const workTree = await git(["rev-parse", "--is-inside-work-tree"], base);
		// Only a definite "no repo here" counts as out of git; dubious ownership and the like do not.
		if (!workTree.ok) return /not a git repository/i.test(workTree.stderr) ? "out-of-git" : "git-error";
		if (workTree.stdout.trim() !== "true") return "git-error";
		const file = located.tail ? `${located.tail}/.credentials.json` : ".credentials.json";
		const rule = opts.assumeLaunchRule === false ? [] : ["-c", `core.excludesFile=${loginRuleFile()}`];
		const ignored = await git([...rule, "check-ignore", "-q", "--", file], base);
		// check-ignore: 0 ignored, 1 not ignored, anything else is git failing.
		if (ignored.ok) return "out-of-git";
		return ignored.exitCode === 1 ? "exposed" : "git-error";
	} catch (err) {
		log.warn("Could not check whether git ignores the Claude login (non-fatal)", { configDir, error: String(err) });
		return "git-error";
	}
}

export type ClaudeLoginGitState = "out-of-git" | "exposed" | "git-error";

const fallbackNoticed = new Set<string>();
const refusalLogged = new Set<string>();

export function resetClaudeFolderFallbackNoticesForTests(): void {
	fallbackNoticed.clear();
	refusalLogged.clear();
}

const FALLBACK_TOASTS = {
	exposed: {
		messageKey: "kanban.claudeFolderLoginExposed",
		message:
			"This project's own Claude folder is not used: git would track its login file (.claude/.credentials.json), so agents run on ~/.claude. Untrack that file and remove any .gitignore line that un-ignores it.",
	},
	"git-error": {
		messageKey: "kanban.claudeFolderGitError",
		message:
			"This project's own Claude folder is not used: git could not check whether it ignores the login file, so agents run on ~/.claude. Run git status in the project to see why (on WSL often a safe.directory entry).",
	},
} as const satisfies Record<Exclude<ClaudeLoginGitState, "out-of-git">, { messageKey: CliToastMessageKey; message: string }>;

/** The launching task a fallback toast is about: its source line names the project, and a click opens the task. */
export interface ClaudeFolderFallbackTarget {
	taskId: string;
	taskSeq: number;
	taskTitle: string;
	projectId: string;
	projectName: string;
}

/**
 * Tell the user once per folder that a launch fell back to ~/.claude. Only a launch calls it, never a
 * read of the env (Settings, Stats), so the one notice is not spent before an agent starts.
 * Fire-and-forget: callers are synchronous and must never wait on the desktop shell.
 */
export function noticeClaudeFolderFallback(dir: string, state: Exclude<ClaudeLoginGitState, "out-of-git">, target: ClaudeFolderFallbackTarget): void {
	if (fallbackNoticed.has(dir)) return;
	fallbackNoticed.add(dir);
	log.warn("Per-project Claude folder not used, the agent falls back to ~/.claude", { dir, reason: state, taskId: target.taskId });
	const { taskId, taskSeq, taskTitle, projectId, projectName } = target;
	// Loaded on demand: ./rpc-handlers/shared pulls in the whole desktop shell, which this module must not.
	void import("./rpc-handlers/shared")
		.then(({ pushCliToast }) =>
			pushCliToast({ taskId, taskSeq, taskTitle, projectId, projectName, level: "info", durationMs: 15_000, ...FALLBACK_TOASTS[state] }),
		)
		.catch((err) => log.warn("Could not show the Claude folder fallback toast", { taskId, error: String(err) }));
}

type FolderProject = Pick<Project, "kind" | "path"> & { id?: string };

/** Why `{projectPath}`-based `value` cannot be `project`'s Claude folder, or null when it can. Read-only. */
async function projectClaudeFolderRefusal(project: FolderProject, value: string, platform: string): Promise<{ dir: string; state: Exclude<ClaudeLoginGitState, "out-of-git"> | "operations" } | null> {
	if (platform === "darwin") return null;
	const dir = normalizeClaudeConfigDir(value, homedir(), project.path);
	if (project.kind === "virtual") return { dir: dir ?? value, state: "operations" };
	if (!dir) return { dir: value, state: "git-error" };
	const state = await claudeLoginGitState(dir);
	return state === "out-of-git" ? null : { dir, state };
}

/**
 * Whether a global `CLAUDE_CONFIG_DIR` default naming a dir via `{projectPath}` applies to `project`.
 * Always on macOS (Keychain login), Operations boards included; elsewhere never on Operations boards,
 * and otherwise only when the login stays out of git (`decisions/2026/11/11/project-claude-folder-on-every-os.md`).
 * Logs a refusal once per folder and never toasts: every env read calls it, launch or not.
 */
export async function projectClaudeConfigDirAllowed(project: FolderProject, value: string, platform: string = process.platform): Promise<boolean> {
	const refusal = await projectClaudeFolderRefusal(project, value, platform);
	if (!refusal) return true;
	if (!refusalLogged.has(refusal.dir)) {
		refusalLogged.add(refusal.dir);
		log.info("Per-project Claude folder refused", { projectId: project.id, dir: refusal.dir, reason: refusal.state });
	}
	return false;
}

/**
 * At launch: the folder the global `CLAUDE_CONFIG_DIR` default would pin for `project` through
 * `{projectPath}` but the allow check refused, and why. Null when the default names no such folder,
 * the launch env or dev3's own env already decides the dir (project env, agent config, account, unset),
 * the folder is used, or the refusal is an Operations board (nothing for the user to fix). Read-only.
 */
export async function refusedProjectClaudeFolder(
	project: FolderProject & { name: string },
	defaults: Record<string, string> | undefined,
	launchEnv: Record<string, string>,
	platform: string = process.platform,
): Promise<{ dir: string; state: Exclude<ClaudeLoginGitState, "out-of-git"> } | null> {
	const value = defaults?.CLAUDE_CONFIG_DIR;
	if (!value?.includes("{projectPath}")) return null;
	if (launchEnv.CLAUDE_CONFIG_DIR !== undefined || process.env.CLAUDE_CONFIG_DIR) return null;
	const refusal = await projectClaudeFolderRefusal(project, expandAgentEnvDefault(value, project, homedir()), platform);
	if (!refusal || refusal.state === "operations") return null;
	return { dir: refusal.dir, state: refusal.state };
}
