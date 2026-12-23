// ---- System requirements ----

export interface RequirementCheckResult {
	id: string;
	name: string;
	installed: boolean;
	installHint: string; // i18n key
	/** Copy-pasteable install command; absent when the tool cannot be installed
	 *  on this platform (e.g. tmux on Windows). */
	installCommand?: string;
	resolvedPath?: string; // full path to the binary (if found)
	brewInstallable: boolean;
	customPathError?: boolean; // true if custom path was set but file doesn't exist
	optional?: boolean; // optional requirements don't block the app
}

// ---- Runtime versions (About dialog) ----

/** Versions of the runtime pieces the server process runs; a piece it lacks is absent. */
export interface RuntimeVersions {
	bun: string;
	electrobun?: string;
	tmux?: string;
}

// ---- Rosetta warning ----

/**
 * Reinstall info for an Intel (x64) build running translated under Rosetta 2
 * on an Apple Silicon Mac; null when the process is not translated. `command`
 * is a copy-pasteable terminal command to reinstall the native arm64 build;
 * `kind` says which reinstall path it uses (affects the instruction copy).
 */
export type RosettaWarningInfo = { command: string; kind: "brew" | "dmg" } | null;

/**
 * macOS: dev3 is running from a place it can never update itself — App Translocation,
 * a mounted installer disk image, or another read-only location. Null when it is fine.
 * `destination` is where "Move to Applications" will put it; `reason` is the updater's
 * own explanation, for the log and the failure state.
 */
export type LaunchLocationIssue = {
	kind: "translocated" | "disk-image" | "read-only";
	bundlePath: string;
	volumePath: string | null;
	destination: string;
	reason: string;
} | null;

/** The live tmux server runs another tmux version than the binary dev3 drives it with now. */
export type TmuxServerVersionSkew = { serverVersion: string; clientVersion: string };

/**
 * What the header's "Restart terminals" pill shows. Only a tmux version change asks for a restart;
 * a replaced, moved or deleted tmux file never does (decisions/2026/12/18/restart-terminals-only-on-tmux-version-change.md).
 */
export type TmuxServerNotice = { versionSkew: TmuxServerVersionSkew | null };

/** What restarting the default tmux server would end, so its confirm can name it. */
export type TmuxRestartImpact = {
	/** Main agent sessions of tasks (`dev3-<short>`). */
	taskTerminals: number;
	/** Every other session on the server: project terminals, dev servers, cleanup scripts. */
	otherSessions: number;
	/** Tasks with a live terminal whose agent is mid-turn right now. */
	working: Array<{ taskId: string; seqLabel: string; title: string; projectName: string }>;
};

// ---- Agent availability ----

export interface AgentCheckResult {
	agentId: string;
	name: string;
	baseCommand: string;
	installed: boolean;
	resolvedPath?: string;
	installCommand?: string;
	/** Another install route for this host, shown beside `installCommand`. */
	alternativeInstallCommand?: string;
	installUrl?: string;
	customPathError?: boolean;
	/** The custom path was saved before custom paths became strict and is gone: launches use PATH. */
	customPathStale?: boolean;
	/** The custom executable stored for this agent, if any. */
	customPath?: string;
}

/**
 * Evidence that an installed agent CLI has credentials. Three-valued on purpose:
 * `unknown` means dev3 has no probe for that CLI, and must never be treated as
 * "logged out". See `bun/harness-readiness.ts`.
 */
export type HarnessSignIn = "signed-in" | "not-signed-in" | "unknown";

export interface HarnessReadiness {
	agentId: string;
	name: string;
	baseCommand: string;
	installed: boolean;
	signIn: HarnessSignIn;
}

export interface HarnessReadinessReport {
	harnesses: HarnessReadiness[];
	/** Agent ids that are installed and not provably signed out — what the UI gates on. */
	usable: string[];
	/** No agent CLI is installed at all: a different, more basic problem. */
	noneInstalled: boolean;
}


// ---- Agent skills catalog ----

/** A skill discovered in a project-local or global agent skill directory. */
export interface AgentSkillInfo {
	/** Skill name from SKILL.md frontmatter (falls back to the directory name). */
	name: string;
	/** First-line description from SKILL.md frontmatter; empty when absent. */
	description: string;
	/** Which skill directory kind the skill was found in. */
	source: "agents" | "claude" | "codex";
}

/** Where a skill of a dev3 Agent comes from: dev3 itself, the task's worktree, or the user's `~/.agents/skills`. */
export type HarnessSkillSource = "dev3" | "project" | "global";

/** One row of the composer's skill list. `name` and `source` together are unique. */
export interface HarnessSkillInfo {
	name: string;
	description: string;
	source: HarnessSkillSource;
	/** A global skill the project's own replaces: offered only once `global:` is typed. */
	shadowed?: true;
}

export interface HarnessSkillList {
	/** Whose skills these are and under what trust; opaque. A list kept from another scope must not be shown. */
	scope: string;
	/** Null when a read failed for now: the last good list of the same scope still stands. */
	skills: HarnessSkillInfo[] | null;
	/** Why it failed: an errno code, never a path. */
	error?: string;
}
