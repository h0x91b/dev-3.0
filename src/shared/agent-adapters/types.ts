/**
 * AgentAdapter — the single seam for every per-agent launch/trust/hooks/skill
 * difference (decision 124). One implementation per coding agent, plus an
 * explicit GenericAdapter fallback for unknown/custom commands.
 *
 * Adapters are PURE descriptors: their members return *data* (arg tokens, trust
 * kinds, hook specs, capability flags) and never touch fs/spawn. A thin executor
 * in src/bun applies that data to disk. This mirrors the existing
 * build*Hooks (pure) / write*Hooks (I/O) split and keeps the core in src/shared
 * (which must not import src/bun), so each adapter is unit-testable without a PTY.
 */

import type { PaneInputStage } from "../pane-input";
import type { AgentConfiguration, OpenCodeProtocol, PermissionMode, TaskStatus } from "../types";
import type { TemplateContext } from "./template";
import type { SkillFamily } from "../agent-skill-content";

export type { TemplateContext } from "./template";

/** Agent-native trust routine a launch needs, in apply order (executor maps each
 *  to its ensure* function). Current dev3 applies Claude trust to *every* agent
 *  (harmless superset + MCP pre-approval), so most adapters include "claude". */
export type TrustKind = "claude" | "codex" | "gemini" | "copilot";

/** Declarative description of the agent-native lifecycle hooks to install. The
 *  backend executor dispatches on `kind`; the hook *content* is the pure
 *  build*Hooks data in src/shared/agent-hooks.ts. */
export type HooksSpec =
	| { kind: "claude"; stopTarget?: TaskStatus; permissionMode?: PermissionMode }
	| { kind: "codex" }
	| { kind: "copilot" }
	| { kind: "cursor" }
	| { kind: "omp" }
	| { kind: "pi" }
	| { kind: "agy" };

/** Codex-only launch runtime resolved by the backend (theme state + a
 *  `codex --help` probe are impure) and threaded into the pure CodexAdapter. */
export interface CodexLaunchRuntime {
	/** Themed profile name substituted for a bare `dev3` profile (e.g. "dev3-dark"). */
	themedProfile: string;
	/** tui.theme value appended as a `-c` override (e.g. "dracula"). */
	theme: string;
	/** Flag the installed codex accepts to select a profile file (see issue #611). */
	profileLaunchFlag: "--profile" | "--profile-v2";
	/** Print into the terminal's scrollback instead of taking the full screen (global `codexFullScreen: false`). */
	keepScrollback?: boolean;
}

/** agy-only launch inputs resolved by the backend. */
export interface AgyLaunchRuntime {
	/** The worktree's realpath: agy trusts a workspace only by its resolved path
	 *  (`/private/tmp`, not `/tmp`). Absent means the path as given. */
	worktreeRealPath?: string;
	/** The account's home directory. agy expands `~` against a launcher's HOME, so its
	 *  statusLine command spells the CLI as `<accountHome>/.dev3.0/bin/dev3`. */
	accountHome?: string;
	/** Whether the statusLine hook may dump quota (the global rate-limit tracking setting). Absent means on. */
	trackRateLimits?: boolean;
	/** Leave workspace trust to agy when the branch configuration could not be verified. */
	requireTrustPrompt?: boolean;
}

/** Pure inputs to `launchArgs`. The backend maps its public CommandOptions
 *  (plus the resolved provider / codex runtime) into this shape. */
export interface AdapterLaunchOptions {
	/** OpenCode CLI protocol selected for the whole agent. Unset means legacy v1. */
	opencodeProtocol?: OpenCodeProtocol;
	/** Resume the previous session instead of starting fresh (ignored if the
	 *  adapter does not support resume). */
	resume?: boolean;
	/** Session id to resume or pre-assign. */
	sessionId?: string;
	/** Skip out-of-band dev3 protocol injection (Claude --append-system-prompt,
	 *  Codex -c developer_instructions). */
	skipSystemPrompt?: boolean;
	/** statusLine-wrapper settings file (Claude only). */
	statuslineSettingsFile?: string;
	/** Path the dev3 protocol was written to, when this platform cannot carry it
	 *  on the command line (Windows caps one at 32 767 characters and the protocol
	 *  is ~34 000). Set by the backend; adapters that have a file-taking flag use
	 *  it instead of the inline argument. */
	systemPromptFile?: string;
	/** The protocol text to inject instead of `skillBody`: the body rendered for the
	 *  task's mode. Set by the backend; adapters that inject inline use it when present. */
	protocolBody?: string;
	/** True when a third-party backend delivers the model via env → omit --model. */
	skipModelForProvider?: boolean;
	/** Raw (unescaped) CLI args the active third-party backend adds to the launch
	 *  (e.g. Codex's `-c model_provider="amazon-bedrock-runtime"`). Adapters shell-escape
	 *  them and push them before the config's additionalArgs, so user args win. */
	providerArgs?: string[];
	/** Codex-only runtime (theme/profile/launch-flag); present only for codex. */
	codex?: CodexLaunchRuntime;
	/** agy-only facts the pure adapter cannot resolve itself. */
	agy?: AgyLaunchRuntime;
}

/**
 * How to ask this agent's CLI which models the signed-in account may actually
 * select, so the picker can flag presets the account cannot use. Pure data plus a
 * pure parser — the backend spawns the command and applies `parse`. Omitted on
 * agents whose CLI has no account-scoped model-list command (Claude, Gemini,
 * Copilot, OpenCode, omp today).
 */
export interface ModelListProbeSpec {
	/** Args appended to the base command (e.g. `["debug", "models"]`). Must be a
	 *  read-only "list and exit" subcommand — never one that mutates state. */
	readonly args: readonly string[];
	/** Kill the probe after this many ms; a picker never waits longer on it. */
	readonly timeoutMs: number;
	/** Parse stdout into the account's selectable model slugs, or null when the
	 *  output cannot be understood. Null (and, in the executor, an empty list) mean
	 *  "unknown" → the picker filters nothing rather than risk hiding a real model. */
	parse(stdout: string): string[] | null;
	/** Fold a raw slug to the identity a preset's `model` is compared against, and
	 *  applied to BOTH sides. Cursor bakes reasoning effort into the slug
	 *  (`gpt-5.6-sol-xhigh`) while `--list-models` enumerates only some effort tiers,
	 *  so both collapse to the base family. Omitted → exact match (Codex, whose
	 *  effort is a separate `-c` arg, so its `model` is already the base slug). */
	normalize?(slug: string): string;
}

export interface AgentAdapter {
	/** Registry key: the base command's last path segment (e.g. "claude"). */
	readonly command: string;
	/** Whether the CLI supports session resumption. */
	readonly supportsResume: boolean;
	/** Whether the CLI accepts a pre-assigned session id on a fresh launch. */
	readonly supportsPreAssignedSessionId: boolean;
	/** The dev3 skill / system-prompt body this agent delivers (data). */
	readonly skillBody: string;
	/** Which protocol family this agent injects at launch, or omitted when it injects none. */
	readonly skillFamily?: SkillFamily;
	/** Agent-native trust routines to run, in order. Empty when none. */
	readonly trustKinds: readonly TrustKind[];
	/** How to list the account's selectable models, or omitted when the CLI has no
	 *  such command (the picker then filters nothing for this agent). */
	readonly modelListProbe?: ModelListProbeSpec;

	/**
	 * The complete launch command as a token list (base command first), which the
	 * caller joins with " ". Each adapter owns its whole arg order — there is no
	 * shared flag sequence. Pure: no fs/spawn, no reads of ambient state.
	 */
	launchArgs(
		baseCmd: string,
		config: AgentConfiguration | undefined,
		ctx: TemplateContext,
		options?: AdapterLaunchOptions,
	): string[];

	/**
	 * Minimal resume command for tmux-death / restart recovery (no prompt, no
	 * system prompt), or null when the agent cannot resume.
	 */
	buildResumeCommand(baseCmd: string, sessionId?: string): string | null;

	/**
	 * Where this agent keeps one worktree's transcripts, when the resumable
	 * session id IS the file's basename — which lets dev3 verify a stored id
	 * before spending it on `--resume`. Pure: returns paths, never touches fs.
	 * Omitted by agents whose store is not filename-keyed (codex/gemini key on a
	 * cwd header inside the file), leaving their stored ids unverifiable.
	 *
	 * `configDirs` is every config directory this agent may have written under on
	 * this machine — the home store plus dev3's agent accounts, enumerated by the
	 * caller because this stays pure. Required rather than optional on purpose: a
	 * caller that cannot supply it would silently see one account's history.
	 */
	transcriptStore?(worktreePath: string, configDirs: readonly string[]): { dirs: string[]; ext: string };

	/** Whether its hooks move the task to user-questions on a tool-approval wait, so a BEL adds nothing. */
	readonly hooksReportPermissionWaits: boolean;

	/** Whether its prompt-submit hook hands dev3 the submitted text, which proves a typed message reached the agent. */
	readonly hooksReportPromptSubmissions?: boolean;

	/**
	 * What shows the agent has booted far enough to take typed input. Absent: the pane existing is enough.
	 * `session-capture`: the session id its own hook wrote onto the pane - for an agent that cannot
	 * pre-assign one, so the launch handoff waits for it instead of typing into a booting launcher.
	 */
	readonly readyEvidence?: "session-capture";

	/** Agent-native lifecycle hooks to install, or null when the agent has none. */
	hooksSpec(options?: { stopTarget?: TaskStatus; permissionMode?: PermissionMode }): HooksSpec | null;

	/**
	 * The keystrokes that ask this CLI to quit on its own terms — typed into its pane
	 * before dev3 tears the terminal down, so the agent's own session-end hooks get to
	 * run. Null when the CLI has no known quit command and only the kill remains.
	 */
	exitProgram(): readonly PaneInputStage[] | null;

	/**
	 * A prompt submitted while the agent is busy waits in a follow-up queue until the turn
	 * ends, and one more Enter on the empty input steers it into the running turn instead.
	 */
	readonly enterSteersQueuedPrompt?: boolean;
}
