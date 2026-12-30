import type { PosixShellResolution, ShellFlavor } from "../posix-shell";
import type { TaskType } from "./task-type";
import type { ColumnAgentConfig } from "./column-agents";
import { BOARD_CLEANUP_PROMPT, COORDINATOR_PROMPT, DEFAULT_PR_REVIEW_PROMPT, GITLESS_COORDINATOR_PROMPT } from "./prompts";
import type { GlobalSettings } from "./global-settings";
import type { CustomColumn, Label } from "./labels-columns";
import type { Task } from "./task";
import { CONFIG_KEYS, type ConfigFieldValues } from "../config-schema";

/** Extract repository name from a git URL (HTTPS or SSH). */
export function extractRepoName(url: string): string {
	const cleaned = url.replace(/\/+$/, "").replace(/\.git$/, "");
	const lastSlash = cleaned.lastIndexOf("/");
	const lastColon = cleaned.lastIndexOf(":");
	const pos = Math.max(lastSlash, lastColon);
	const name = pos >= 0 ? cleaned.slice(pos + 1) : cleaned;
	return name || "cloned-repo";
}

// ---- Repo-local config (.dev3/config.json) ----

export type CompareRefMode = "remote" | "local";
export type SetupScriptLaunchMode = "parallel" | "blocking";
export type GitHubCliAuthStatus = "authenticated" | "not_authenticated" | "not_installed";

export interface GitHubAccount {
	login: string;
	host: string;
	active: boolean;
	/**
	 * Where gh keeps this account's token, verbatim from `gh auth status --json`:
	 * an env var name (`GH_TOKEN`/`GITHUB_TOKEN`/`GH_ENTERPRISE_TOKEN`/
	 * `GITHUB_ENTERPRISE_TOKEN`), `keyring`, or a `hosts.yml` path. Undefined for
	 * old gh (plain-text status parsing). Env-backed accounts have no stored
	 * credential, so their token must be read from the environment — never via
	 * `gh auth token --user`, which errors "no oauth token found …" (decision 157).
	 */
	tokenSource?: string;
}

export interface GitHubCliStatus {
	authStatus: GitHubCliAuthStatus;
	binaryPath: string | null;
	accounts: GitHubAccount[];
}

/** A prompt style rendered by real zsh, as ANSI lines — or why it could not be. */
export type ShellPromptPreview =
	| { ok: true; afterSlowCommand: string[]; afterFailedCommand: string[] }
	| { ok: false; reason: "no-zsh" }
	| { ok: false; reason: "invalid"; error: string };

/** What the Settings screen needs to explain the `terminalShell` choice. */
export interface ShellAvailability {
	/** The shell dev3 runs right now; null on Windows, which has no POSIX shell. */
	resolved: PosixShellResolution | null;
	/** Path of each installed flavor. A missing key means it is not on this machine. */
	installed: Partial<Record<ShellFlavor, string>>;
}

/**
 * One dev server a project declares by name. `devScript` declares the server
 * named `dev` and is NOT written here — see `src/shared/dev-servers.ts`.
 */
export interface DevServerConfig {
	/** The command to run, verbatim, exactly like `devScript`. */
	script: string;
	/**
	 * Ports this server listens on, by name. Each becomes one pool port of the
	 * task, delivered to EVERY server of that task as `DEV3_PORT_<NAME>` so the
	 * front end knows where the API is.
	 */
	ports?: string[];
	/** Extra environment for this server only. Layers between the project env and the caller's. */
	env?: Record<string, string>;
	/** Worktree-relative working directory (a monorepo package). Absent = the worktree root. */
	cwd?: string;
	/** Display label for the pane and the UI. Absent = the server's name. */
	title?: string;
}

/**
 * Fields that can be stored in `.dev3/config.json` / `.dev3/config.local.json`.
 * Derived from the schema in `src/shared/config-schema.ts`: add a field there.
 */
export type Dev3RepoConfig = ConfigFieldValues;

/** Keys of Dev3RepoConfig, in schema order — used for merge logic. */
export const DEV3_REPO_CONFIG_KEYS: readonly (keyof Dev3RepoConfig)[] = CONFIG_KEYS;

/** The `.dev3` keys Add Project's auto-configure can write. */
export type AutoConfigureKey = "setupScript" | "devScript";

/** What Add Project's auto-configure did: the keys it wrote, that the project was already configured, or that it failed. */
export interface AutoConfigureResult {
	written: AutoConfigureKey[];
	existingConfig?: true;
	failed?: true;
}

export type ConfigSource = "repo" | "local";

export interface ConfigSourceEntry {
	field: string;
	source: ConfigSource;
}

/**
 * Full provenance of a resolved config field, for `dev3 config show`.
 * Wider than ConfigSource (repo/local, used for the UI badge): it attributes
 * EVERY key to exactly one origin so the CLI never falls back to a blanket
 * label that hides where a value actually came from.
 *   local      → .dev3/config.local.json of the checkout being resolved
 *   repo       → .dev3/config.json of the checkout being resolved
 *   main-local → the project root's .dev3/config.local.json, seen from a worktree
 *   main-repo  → the project root's .dev3/config.json, seen from a worktree
 *   project    → projects.json Project object (Project Settings → Project tab)
 *   default → built-in DEFAULTS or a derived value (e.g. defaultCompareRef)
 *   unset   → no value at any layer (rendered "(not set)")
 */
export type ResolvedConfigSource = "local" | "repo" | "main-local" | "main-repo" | "project" | "default" | "unset";

export interface ProjectSettingsUpdate extends Dev3RepoConfig {
	/** Display name only — the project's path (and every slug derived from it) never moves. */
	name?: string;
	githubAuthHost?: string | null;
	githubAuthLogin?: string | null;
	sensitive?: boolean;
	/** Replaces the whole exclusion list; an empty array clears it. */
	autoAccountExclusions?: string[];
	/** Turns reading of this project's `.dev3/` config files on or off. */
	useRepoConfig?: boolean;
	/** Turns worktrees, branches, diffs, PRs and review columns on or off. */
	gitWorkflow?: boolean;
	/** `"project"` moves board data into the project folder, `"home"` back to `~/.dev3.0` (copies, never deletes). */
	storageRoot?: "project" | "home";
	/** Blank string clears the project override and falls back to global. */
	reviewModePrompt?: string;
	/** Blank string clears the project override and falls back to global. */
	coordinatorPrompt?: string;
	/** `"inherit"` clears the project override and falls back to global. */
	artifactTemplate?: ArtifactTemplateMode | "inherit";
	/** Blank string clears the project folder and falls back to the global one. */
	artifactTemplatePath?: string;
	/** Turns the board copy in `.dev3/board/` on or off; turning it on writes the copy within seconds. */
	boardCopy?: boolean;
	boardCopyMessages?: boolean;
}

/**
 * What dev3 would do to make a folder a usable project in place. `init` runs
 * `git init`; `first-commit` finishes a repo that has no commit yet. The first
 * commit carries only dev3's `.dev3/README.md` placeholder (`create` / `reuse`)
 * or nothing (`keep`: a `.dev3/README.md` of the user's own is left alone).
 */
export interface GitInitOffer {
	path: string;
	mode: "init" | "first-commit";
	placeholder: "create" | "reuse" | "keep";
	/** Items already in the folder. */
	existingEntries: number;
}

export type LeftOutReason = "secret" | "large" | "dependencies" | "ignored" | "repository" | "unreadable";

/** The files a first commit of a plain folder would hold, shown to the user before anything is saved. */
export interface FirstVersionPlan {
	/** Changes with the content of the plan, so only a list the user saw can be committed. */
	id: string;
	path: string;
	/** Paths are relative to the folder, with `/`. */
	files: { path: string; size: number }[];
	/** `copied`: not in the commit, yet every task's copy gets it (a detected clone path). */
	leftOut: { path: string; reason: LeftOutReason; copied?: true }[];
	totalBytes: number;
}

export type FirstVersionPlanResult =
	| { ok: true; plan: FirstVersionPlan }
	| { ok: false; reason: "too-big" | "failed"; error?: string };

export interface AddProjectFailure {
	ok: false;
	error: string;
	/** The folder could be made a repo in place; needs the user's confirmation. */
	gitInit?: GitInitOffer;
	/** Git keeps none of this folder's files: `gitWorkflow: false` would lift the refusal. */
	notGitRepo?: true;
	/** With `notGitRepo`: the bigger repository the folder sits in. */
	insideRepo?: string;
	/** With `notGitRepo`: Git is not installed, so nothing is known about the folder's repository. */
	gitMissing?: true;
	/** The folder changed after the user saw the first-version list. */
	planChanged?: true;
}

export interface Project {
	id: string;
	name: string;
	path: string;
	setupScript: string;
	setupScriptLaunchMode?: SetupScriptLaunchMode;
	devScript: string;
	/** Dev servers beyond the one `devScript` declares, by name. Additive: absent = just `devScript`. */
	devServers?: Record<string, DevServerConfig>;
	cleanupScript: string;
	defaultBaseBranch: string;
	defaultCompareRef?: string;
	defaultCompareRefMode?: CompareRefMode;
	// Optional project-scoped gh account selection. Empty = use the current active gh account.
	githubAuthHost?: string | null;
	githubAuthLogin?: string | null;
	clonePaths?: string[];
	/** Personal paths copied on top of `clonePaths`; joined across config layers. */
	extraClonePaths?: string[];
	env?: Record<string, string>;
	createdAt: string;
	deleted?: boolean;
	labels?: Label[];
	customColumns?: CustomColumn[];
	// Ordered list of TaskStatus strings and custom column IDs; absent = default order
	columnOrder?: string[];
	// When true, completed work first moves through "AI Review" before "Your Review"
	autoReviewEnabled?: boolean;
	// When false, the "PR Review" column is hidden (default: true)
	peerReviewEnabled?: boolean;
	// Worktree File Filter: when enabled, worktrees get everything but `Exclude`, or only `Paths` when that is empty
	sparseCheckoutEnabled?: boolean;
	sparseCheckoutPaths?: string[];
	sparseCheckoutExclude?: string[];
	/** Folders outside the project shown beside it; see `extraFolders` in the config schema. */
	extraFolders?: string[];
	// Column agent configs for built-in columns (keyed by TaskStatus)
	builtinColumnAgents?: Record<string, ColumnAgentConfig>;
	// User-defined display names for built-in columns (keyed by TaskStatus)
	customStatusLabels?: Record<string, string>;
	// Number of ports to allocate per task/worktree (injected as DEV3_PORT0..N)
	portCount?: number;
	/**
	 * dev3's own throwaway repo, created by `createSandboxProject`. The guided tour
	 * recognises its board by this flag, so a tour cut short by a restart resumes
	 * instead of dropping the user back onto an empty board. Additive and ignored
	 * by older versions.
	 */
	sandbox?: boolean;
	/**
	 * Project kind. `"git"` (default when absent) is a normal repo-backed project
	 * with worktrees. `"virtual"` is an "Operations" board: tasks run in a managed
	 * temp dir (or a chosen folder) with NO git worktree, branch, diff, PR, or
	 * review columns. Virtual projects are stored in a separate
	 * `~/.dev3.0/virtual-projects.json` so older app versions stay forward-compatible.
	 */
	kind?: "git" | "virtual";
	/**
	 * Marks the single built-in "Operations" board. Pinned first, owns the ⌘0
	 * shortcut, and renders its name from a localized `t()` key while it still
	 * carries {@link BUILTIN_OPS_BOARD_NAME} — see {@link projectDisplayName}.
	 * Only ever set on virtual projects.
	 */
	builtin?: boolean;
	/**
	 * Marks a project the user must not show on camera. Inert on its own: every
	 * effect (masked name and tasks, blocked entry, silenced notifications) is
	 * gated on streamer mode being on. See PRODUCT_UX_BIBLE §10 + decision 197.
	 */
	sensitive?: boolean;
	/**
	 * Logins the usage-balanced "Auto" account choice must never pick for this
	 * project: managed account ids, or `system:<kind>` for a harness's own login.
	 * Machine-local (projects.json only) — account ids mean nothing on another box.
	 */
	autoAccountExclusions?: string[];
	/**
	 * Project-level override of the PR review preset's prompt. Absent/blank ⇒ the
	 * global setting, then the localized built-in. See resolvePresetPrompt.
	 */
	reviewModePrompt?: string;
	/**
	 * Project-level override of the Coordinator preset's prompt. Absent/blank ⇒
	 * the global setting, then the built-in. See resolvePresetPrompt.
	 */
	coordinatorPrompt?: string;
	/** Project override of {@link GlobalSettings.artifactTemplate}. Absent = follow the global setting. */
	artifactTemplate?: ArtifactTemplateMode;
	/** This project's own starter folder when its mode is `"custom"`. Absent = the global folder. */
	artifactTemplatePath?: string;
	/**
	 * When dev3 offered to import this project's outside-dev3 agent conversations
	 * on its own. Set once, whatever the answer was — the unprompted offer is
	 * spent, and every later import is one the user asked for. Absent means a
	 * project added before this existed, which is exactly who the offer is for.
	 */
	conversationImportOfferedAt?: string;
	/**
	 * When `false`, dev3 never reads `.dev3/config.json` or
	 * `.dev3/config.local.json` for this project — not from the checkout and not
	 * from a task worktree. Settings resolve from this record plus built-in
	 * defaults, and Project Settings saves land here instead of in a repo file.
	 *
	 * Deliberately NOT part of {@link Dev3RepoConfig}: a repository must not be
	 * able to grant itself back the trust the user withdrew. Absent means ON, so
	 * every existing project keeps today's behaviour. See {@link repoConfigEnabled}.
	 */
	useRepoConfig?: boolean;
	/**
	 * Keep a one-way copy of this board in `<path>/.dev3/board/` (see
	 * `src/shared/board-copy.ts`). Absent means off. Machine-local, like every
	 * field here: a repository cannot turn it on for itself.
	 */
	boardCopy?: boolean;
	/** Also copy the messages this board's agents received. Off unless set; only read while {@link boardCopy} is on. */
	boardCopyMessages?: boolean;
	/**
	 * `false` runs every task of this project directly in its folder: no worktree,
	 * branch, diff, PR or review columns, no setup or cleanup script. The folder
	 * need not be a git repository. Absent means ON. See {@link hasGitWorkflow}.
	 */
	gitWorkflow?: boolean;
	/**
	 * `"project"` keeps this project's board data and NEW task dirs under
	 * `<path>/.dev3/` instead of `~/.dev3.0` (see `src/shared/project-storage.ts`).
	 * Absent means `~/.dev3.0`. Machine-local; never set on a virtual board.
	 */
	storageRoot?: "project";
}

/**
 * Whether this project's tasks get the git workflow: a worktree, a branch, the
 * diff and PR tooling, and the review columns. Off for every virtual board, and
 * for a project whose user turned it off.
 */
export function hasGitWorkflow(project: Pick<Project, "kind" | "gitWorkflow">): boolean {
	return project.kind !== "virtual" && project.gitWorkflow !== false;
}

/**
 * Whether this task runs in a git worktree of its own. Every task of a project
 * with the git workflow does; in a git project with the workflow off, only a
 * task created with {@link Task.ownWorktree}. Board-level surfaces (columns,
 * review, variants) keep asking {@link hasGitWorkflow}.
 */
export function taskUsesWorktree(
	project: Pick<Project, "kind" | "gitWorkflow">,
	task: Pick<Task, "ownWorktree">,
): boolean {
	return hasGitWorkflow(project) || (project.kind !== "virtual" && task.ownWorktree === true);
}

/** It works in a folder of the user's own, so ending it deletes nothing. A managed folder goes with its task. */
export const inUsersFolder = (project: Pick<Project, "kind" | "gitWorkflow">, task: Pick<Task, "ownWorktree">): boolean =>
	project.kind !== "virtual" && !taskUsesWorktree(project, task);

/** Which lifecycle protocol a task's agent gets: its own worktree, or a project folder other tasks share. */
export type ProtocolMode = "worktree" | "shared-folder";

/** Whether this task shares its project folder: picks the launch protocol, the
 *  `dev3 current` Protocol line and the approval wording. Virtual boards keep worktree. */
export function taskProtocolMode(
	project: Pick<Project, "kind" | "gitWorkflow">,
	task: Pick<Task, "ownWorktree">,
): ProtocolMode {
	return project.kind !== "virtual" && !taskUsesWorktree(project, task) ? "shared-folder" : "worktree";
}

/** What every step that needs Git answers on a machine without it. */
export const GIT_MISSING_ERROR = "Git is not installed on this computer. Install it from https://git-scm.com, then try again";

/** The refusal task creation throws when an own worktree is asked of a folder that is not a repository. */
export const OWN_WORKTREE_NOT_A_REPO_ERROR = "The project folder is not a git repository, so a task cannot get its own worktree";

/** The refusal `mergeTask` throws for a local squash in a project with the git workflow off. */
export const LOCAL_MERGE_SHARED_FOLDER_ERROR = "Merge would commit in the project folder, which other tasks share - merge through a pull request instead";

/** The refusal `updateProjectSettings` throws when the folder cannot take the git workflow. */
export const GIT_WORKFLOW_NOT_A_REPO_ERROR = "The project folder is not a git repository, so the git workflow cannot be switched on";

/**
 * Why the git workflow cannot be switched right now, or null when it can. A task
 * holding a worktree or the project folder would be torn down by the other mode's
 * rules, so the switch waits until every such task is finished or back in To Do.
 */
export function gitWorkflowSwitchBlocker(
	project: Pick<Project, "kind">,
	tasks: ReadonlyArray<Pick<Task, "status" | "worktreePath" | "preparing" | "runtimeState">>,
): { reason: "virtual" } | { reason: "live-tasks"; count: number } | null {
	if (project.kind === "virtual") return { reason: "virtual" };
	const count = tasks.filter((task) => (
		task.preparing === true
		|| (!!task.runtimeState && task.runtimeState.runtime !== "idle")
		|| (!!task.worktreePath && task.status !== "completed" && task.status !== "cancelled")
	)).length;
	return count > 0 ? { reason: "live-tasks", count } : null;
}

/** The refusal `updateProjectSettings` throws when the project's `.dev3/data` or `.dev3/worktrees` holds git-tracked files. */
export const STORAGE_TRACKED_CONFLICT_ERROR = "The project already tracks files under .dev3/data or .dev3/worktrees in git, so dev3 data cannot be kept there";

/**
 * Why per-project storage cannot be switched right now, or null when it can. A
 * task that is preparing or has a live runtime is reading and writing the board
 * and its task dir, so the switch waits until it is idle.
 */
export function storageSwitchBlocker(
	project: Pick<Project, "kind">,
	tasks: ReadonlyArray<Pick<Task, "preparing" | "runtimeState">>,
): { reason: "virtual" } | { reason: "live-tasks"; count: number } | null {
	if (project.kind === "virtual") return { reason: "virtual" };
	const count = tasks.filter((task) => task.preparing === true || (!!task.runtimeState && task.runtimeState.runtime !== "idle")).length;
	return count > 0 ? { reason: "live-tasks", count } : null;
}

/** Why a board-copy write failed, for the one warning a failure streak shows. */
export type BoardCopyFailureReason =
	| "missing-folder"
	| "not-writable"
	| "disk-full"
	/** The board is empty but the folder's copy holds tasks; the copy is kept so it can still be restored. */
	| "kept-copy"
	/** The copy was written by a newer dev3 format; this version never overwrites it. */
	| "unsupported-copy"
	| "other";

/** What a project folder's board copy holds, offered for restore when the board is empty. */
export type BoardCopyOffer =
	| { status: "ok"; taskCount: number; exportedAt: string }
	| { status: "unsupported-version"; version: string }
	| { status: "invalid" };

/**
 * Whether dev3 may read this project's `.dev3/` config files at all.
 * Absent `useRepoConfig` means yes — the default that preserves the behaviour
 * every project had before the setting existed.
 */
export function repoConfigEnabled(project: Pick<Project, "useRepoConfig">): boolean {
	return project.useRepoConfig !== false;
}

/**
 * `on` = the bundled dev3 template, `off` = free-form HTML, `custom` = the user's own starter folder,
 * `disabled` = agents are not told about dev3 artifacts at all. `off` predates `disabled`, hence the name.
 */
export type ArtifactTemplateMode = "on" | "off" | "custom" | "disabled";

export interface ResolvedArtifactTemplate {
	mode: ArtifactTemplateMode;
	/** Only for `custom`: the configured folder, or undefined for the default one. */
	path?: string;
}

/**
 * The artifact template in effect for a project: its override, then the global
 * setting, then on. A custom project without its own folder uses the global one.
 */
export function resolveArtifactTemplate(
	project: Pick<Project, "artifactTemplate" | "artifactTemplatePath">,
	settings: Pick<GlobalSettings, "artifactTemplate" | "artifactTemplatePath"> | null | undefined,
): ResolvedArtifactTemplate {
	const mode = project.artifactTemplate ?? settings?.artifactTemplate ?? "on";
	if (mode !== "custom") return { mode };
	const path = (project.artifactTemplate === "custom" ? project.artifactTemplatePath?.trim() : "") || settings?.artifactTemplatePath?.trim();
	return { mode, path: path || undefined };
}

/** Whether agents in this project work as if dev3 had no artifacts. `dev3 show-artifact` still publishes one the user asks for. */
export function artifactsDisabled(
	project: Pick<Project, "artifactTemplate">,
	settings: Pick<GlobalSettings, "artifactTemplate"> | null | undefined,
): boolean {
	return resolveArtifactTemplate(project, settings).mode === "disabled";
}

/**
 * A task-type preset's prompt in effect: project override, then the global custom
 * one, then the built-in text. Blank at a layer means "not set", so a cleared
 * field falls through instead of injecting an empty prompt.
 */
export function resolvePresetPrompt(
	projectValue: string | undefined,
	globalValue: string | undefined,
	builtinDefault: string,
): string {
	const set = (value: string | undefined) => (value && value.trim() ? value : undefined);
	return set(projectValue) ?? set(globalValue) ?? builtinDefault;
}

/**
 * The preamble a task type puts above the user's own text: project override,
 * then app-wide setting, then the built-in default. One function so the create
 * flow and `dev3 task update --type` can never disagree about what a type means.
 */
export function presetPromptForTaskType(
	type: TaskType,
	project: Pick<Project, "coordinatorPrompt" | "reviewModePrompt" | "kind" | "gitWorkflow">,
	settings: Pick<GlobalSettings, "coordinatorPrompt" | "reviewModePrompt"> | null | undefined,
): string {
	if (type === "board-cleanup") return BOARD_CLEANUP_PROMPT;
	return type === "coordinator"
		? resolvePresetPrompt(project.coordinatorPrompt, settings?.coordinatorPrompt, builtinCoordinatorPrompt(project))
		: resolvePresetPrompt(project.reviewModePrompt, settings?.reviewModePrompt, DEFAULT_PR_REVIEW_PROMPT);
}

/** The built-in coordinator brief for this project: the gitless one when it has no git workflow. */
export function builtinCoordinatorPrompt(project: Pick<Project, "kind" | "gitWorkflow">): string {
	return hasGitWorkflow(project) ? COORDINATOR_PROMPT : GITLESS_COORDINATOR_PROMPT;
}

/** Where {@link presetPromptForTaskType} took its text from, so a reader can tell an override from the default. */
export type PresetPromptSource = "project" | "settings" | "built-in";

export function presetPromptSourceForTaskType(
	type: TaskType,
	project: Pick<Project, "coordinatorPrompt" | "reviewModePrompt">,
	settings: Pick<GlobalSettings, "coordinatorPrompt" | "reviewModePrompt"> | null | undefined,
): PresetPromptSource {
	if (type === "board-cleanup") return "built-in";
	const field = type === "coordinator" ? "coordinatorPrompt" : "reviewModePrompt";
	if (project[field]?.trim()) return "project";
	if (settings?.[field]?.trim()) return "settings";
	return "built-in";
}

/** Divider between a preset preamble and the user's own text in a description. */
export const PRESET_PROMPT_SEPARATOR = "\n\n---\n\n";

/** A description made of `prompt`, then the user's own text when there is any. */
/** Why a pull-request link could not be turned into a branch. */
export type PrResolveFailureReason =
	| "gh-missing"
	| "gh-auth"
	| "no-github-remote"
	/** No account dev3 may read with can see the repository; `error` names them. */
	| "no-access"
	| "foreign-repo"
	| "fork-fetch"
	| "origin-fetch"
	| "not-found";

export function withPresetPrompt(userText: string, prompt: string): string {
	const own = userText.trim();
	return own ? prompt + PRESET_PROMPT_SEPARATOR + own : prompt;
}

/**
 * Inverse of {@link withPresetPrompt}, and a no-op when the preamble is not
 * there. It runs over a description a human has been editing freely, so it is
 * written to never cost a character of their text:
 *
 * - The separator is matched at exactly `prompt.length`, never by first
 *   occurrence, so a user's own `---` line cannot be taken for the boundary.
 * - A preamble edited by hand no longer matches, so nothing is removed at all —
 *   a stale copy left in place is recoverable, deleted words are not.
 * - A missing separator returns everything after the preamble rather than
 *   nothing, so deleting the `---` line and typing on does not erase the text.
 */
export function withoutPresetPrompt(description: string, prompt: string): string {
	if (!description.startsWith(prompt)) return description;
	const rest = description.slice(prompt.length);
	return rest.startsWith(PRESET_PROMPT_SEPARATOR) ? rest.slice(PRESET_PROMPT_SEPARATOR.length) : rest;
}

/**
 * True for the single hardcoded "Operations" board — the special, pinned virtual
 * project. Distinct from user-created virtual boards (which have `kind: "virtual"`
 * but `builtin` unset). Used for pin-first ordering, the ⌘0 shortcut, and the
 * special `[ Operations ]` / SYSTEM identity treatment.
 */
export function isBuiltinOpsProject(p: Pick<Project, "kind" | "builtin">): boolean {
	return p.builtin === true && p.kind === "virtual";
}

/** The name the built-in Operations board is seeded with, in every locale. */
export const BUILTIN_OPS_BOARD_NAME = "Operations";

/** Longest project name accepted by a rename; long enough for any real name. */
export const PROJECT_NAME_MAX_LENGTH = 120;

/**
 * A user-supplied project name, trimmed — or `null` when it is blank or over
 * the length cap. The UI and the RPC boundary both go through this so they can
 * never disagree about what a valid rename is.
 */
export function normalizeProjectName(raw: string): string | null {
	const name = raw.trim();
	if (!name || name.length > PROJECT_NAME_MAX_LENGTH) return null;
	return name;
}

/**
 * What to render as a project's name. The built-in Operations board shows the
 * localized `[ Operations ]` chrome only while it still carries its seeded
 * name; once renamed, the user's own name wins and the board keeps its pin,
 * its ⌘0 shortcut and its SYSTEM identity.
 */
export function projectDisplayName(p: Pick<Project, "kind" | "builtin" | "name">, opsBoardName: string): string {
	return isBuiltinOpsProject(p) && p.name === BUILTIN_OPS_BOARD_NAME ? opsBoardName : p.name;
}

/**
 * Display order for any project list (dashboard tiles, switcher dropdown): the
 * built-in Operations board is pinned first; all other projects keep their
 * existing relative order. Pure + stable.
 */
export function orderProjectsForDisplay<T extends Pick<Project, "kind" | "builtin">>(projects: T[]): T[] {
	const builtin = projects.filter(isBuiltinOpsProject);
	if (builtin.length === 0) return projects;
	return [...builtin, ...projects.filter((p) => !isBuiltinOpsProject(p))];
}
