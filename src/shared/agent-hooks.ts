/**
 * Hook-building logic shared between the backend (bun/) and CLI.
 */

import { CODEX_PERMISSION_HOOK_TIMEOUT_S, PERMISSION_HOOK_TIMEOUT_S } from "./permission-requests";
import type { ClaudeToolStatusEvent } from "./claude-status-hook";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { isInProjectTaskPath, parseInProjectTaskPath } from "./project-storage";
import { join } from "node:path";
import type { PermissionMode, TaskStatus } from "./types";
import { CLI_EXIT_CODE_APP_NOT_RUNNING } from "./cli-exit-codes";
import { type HookCliDialect, hookCliDialect } from "./dev3-cli-path";
import { symlinkOnWritePath } from "./symlink-write-guard";
import { quoteIfUnsafe } from "./agent-adapters/shell";
import { resolveDev3Home } from "./dev3-home";

/** Dialect of the machine generating the hooks (the frozen POSIX string on macOS/Linux). */
const DEFAULT_DIALECT = hookCliDialect();

export const DEV3_CLI = DEFAULT_DIALECT.cli;
export const CODEX_STOP_HOOK_FLAG = "--codex-stop-hook";
/** Makes the CLI exit 0 instead of `CLI_EXIT_CODE_APP_NOT_RUNNING`, still warning on stderr. */
export const TOLERATE_APP_OFFLINE_FLAG = "--tolerate-app-offline";
export const CODEX_STOP_HOOK_SUCCESS_JSON = "{}";
/**
 * The env var that tells a Codex hook it is running inside a dev3 task. dev3
 * injects it into every task pane (`buildAgentEnv`), so a Codex session the user
 * started themselves never has it.
 */
export const CODEX_HOOK_SESSION_ENV = "DEV3_TASK_ID";

/**
 * The command dev3 declares for every Codex status hook.
 *
 * Codex only reads hooks from sources that are visible in *every* session — the
 * user's `config.toml`, a project checkout, or session flags — and a linked
 * worktree's own `.codex/` is deliberately not one of them. So these entries sit
 * in `~/.codex/config.toml` and Codex fires them in unrelated workspaces too
 * (h0x91b/dev-3.0#1527). The env guard is what keeps that free: no dev3 process
 * is spawned at all unless the session is a dev3 task.
 *
 * It must exit 0 when it skips — a non-zero hook exit is a failure Codex reports
 * to the user, and exit 2 would block the tool call outright.
 *
 * POSIX goes through an explicit `sh -c` rather than relying on the caller's
 * shell: Codex runs hook commands through the session's own shell, which may be
 * zsh, bash or fish. Windows deliberately keeps the bare command — there the
 * same runner may be `cmd.exe /c` OR `powershell -Command` (Codex derives it
 * from the session shell), and no one guard expression is valid in both. A
 * broken guard would cost every Windows dev3 task its status moves, which is
 * worse than the leak it would close.
 */
export function codexHookCommand(dialect: HookCliDialect = DEFAULT_DIALECT): string {
	const run = `${dialect.cli} hook codex`;
	if (!dialect.posixShell) return run;
	return `sh -c '[ -z "$${CODEX_HOOK_SESSION_ENV}" ] || exec ${run}'`;
}

export const CODEX_DEV3_HOOK_COMMAND = codexHookCommand();

/** The hook that waits for a click in a dev3 chat. `|| true`: an older dev3 CLI does not know it and exits non-zero. */
export function codexPermissionWaitCommand(dialect: HookCliDialect = DEFAULT_DIALECT): string {
	const run = `${dialect.cli} hook codex-permission-wait`;
	return dialect.posixShell ? `sh -c '[ -z "$${CODEX_HOOK_SESSION_ENV}" ] || ${run} || true'` : run;
}

/**
 * The GitHub Copilot CLI lifecycle events dev3 subscribes to, each paired with
 * the generic status event it stands for.
 *
 * `permissionRequest` is deliberately absent. Verified on copilot 1.0.83: it
 * fires on every permission evaluation, including the ones `--allow-all-tools`
 * approves without ever showing the user anything — so treating it as
 * "waiting for a human" would park a working task in Has Questions on its first
 * tool call. Asking the human is a *tool* in Copilot, not an event, so that
 * signal is read off `preToolUse` instead — see `copilotStatusEvent`.
 */
export const COPILOT_STATUS_HOOK_EVENTS = {
	sessionStart: "SessionStart",
	userPromptSubmitted: "UserPromptSubmit",
	preToolUse: "PreToolUse",
	postToolUse: "PostToolUse",
	agentStop: "Stop",
} as const satisfies Record<string, AgentStatusHookEvent>;

export type CopilotStatusHookEvent = keyof typeof COPILOT_STATUS_HOOK_EVENTS;

/**
 * The tool Copilot calls to put a question to the human and wait for the answer
 * — its `AskUserQuestion`. `--no-ask-user` turns it off by this exact name.
 */
export const COPILOT_ASK_USER_TOOL = "ask_user";

/**
 * The generic status event one Copilot hook delivery stands for.
 *
 * `preToolUse` normally means "working", but the tool about to run may be the
 * one that blocks on the human: `ask_user` does not return until they answer, so
 * that delivery is the task's only "waiting for you" signal. The matching
 * `postToolUse` carries the answer and moves it back to working on its own.
 */
export function copilotStatusEvent(
	event: string,
	toolName?: string,
): AgentStatusHookEvent | undefined {
	if (event === "preToolUse" && toolName === COPILOT_ASK_USER_TOOL) return "PermissionRequest";
	return COPILOT_STATUS_HOOK_EVENTS[event as CopilotStatusHookEvent];
}

/**
 * The Cursor Agent CLI hook events dev3 subscribes to, each paired with the
 * generic status event it stands for. Read from the installed CLI's hook runner.
 *
 * `preToolUse` is deliberately absent: Cursor treats an invalid answer there as
 * a denial, so a broken dev3 could block every tool. `postToolUse` says the same
 * thing ("working") one step later, with no permission semantics at all.
 */
export const CURSOR_STATUS_HOOK_EVENTS = {
	beforeSubmitPrompt: "UserPromptSubmit",
	postToolUse: "PostToolUse",
	stop: "Stop",
} as const satisfies Record<string, AgentStatusHookEvent>;

export type CursorStatusHookEvent = keyof typeof CURSOR_STATUS_HOOK_EVENTS;

/**
 * A shell call of `dev3 task move`. Cursor's protocol has the agent move its own
 * card at the end of a turn; the `postToolUse` of that very call is not "work".
 * A park in Has Questions is held app-side until the next prompt anyway.
 */
const DEV3_TASK_MOVE = /(?:^|[\s/\\"'])dev3(?:\.exe)?["']?\s+task\s+move\b/;

/**
 * The generic status event one Cursor hook delivery stands for, or null to stay
 * silent. A `stop` the user aborted (Esc) is an `Interrupt`, like Codex's: it
 * moves nothing, so a half-done turn never lands in review.
 */
export function cursorStatusEvent(
	event: string,
	payload: { toolInput?: unknown; stopStatus?: string } = {},
): AgentStatusHookEvent | null {
	const mapped = CURSOR_STATUS_HOOK_EVENTS[event as CursorStatusHookEvent];
	if (!mapped) return null;
	if (mapped === "PostToolUse" && stringLeaves(payload.toolInput).some((text) => DEV3_TASK_MOVE.test(text))) return null;
	if (mapped === "Stop" && payload.stopStatus === "aborted") return "Interrupt";
	return mapped;
}

/**
 * Harnesses whose agent parks its own card at turn end (the manual protocol).
 * Their Has Questions holds until the user's next prompt: a tool call after the
 * park (an attention badge, an overview) or the turn's Stop must not undo it.
 */
export const SELF_PARKING_HARNESSES: ReadonlySet<string> = new Set(["cursor"]);

function stringLeaves(value: unknown): string[] {
	if (typeof value === "string") return [value];
	if (value === null || typeof value !== "object") return [];
	return Object.values(value).flatMap(stringLeaves);
}

/**
 * Where the Copilot CLI reads this machine's user-level hooks from. Verified
 * against copilot 1.0.83: a `<home>/hooks/*.json` file fires, while the
 * documented repository-level `.github/hooks/` was never even consulted in a
 * fresh checkout — so dev3 installs here and nowhere else.
 */
export const COPILOT_SETTINGS_FILE = "settings.json";

/**
 * Copilot's own state file, which is where folder trust actually lives.
 *
 * Verified on copilot 1.0.83 with one variable changed at a time: the same
 * worktree listed in `settings.json` still opens on "Confirm folder trust",
 * and listed in `config.json` opens straight into the session. It also holds
 * the signed-in account, so dev3 only ever merges into it — see
 * `updateCopilotConfig`.
 */
export const COPILOT_CONFIG_FILE = "config.json";

/**
 * The command dev3 declares for one Copilot status hook.
 *
 * Copilot has no worktree-scoped hook source either, so like Codex these live in
 * the user's own config dir and fire in unrelated repos too. The same
 * `DEV3_TASK_ID` guard keeps that free: outside a dev3 pane nothing is spawned.
 * The guard exits 0 and prints nothing, which Copilot reads as "no opinion" —
 * any other exit code on `preToolUse` is fail-closed and would block the tool.
 *
 * Copilot picks the `bash` or `powershell` entry by platform itself, so unlike
 * Codex there is no shell ambiguity to work around; this file is machine-local,
 * so only the local dialect is ever emitted.
 */
export function copilotHookCommand(
	event: CopilotStatusHookEvent,
	dialect: HookCliDialect = DEFAULT_DIALECT,
): { bash: string } | { powershell: string } {
	const run = `${dialect.cli} hook copilot ${event}`;
	if (dialect.posixShell) {
		return { bash: `[ -z "$${CODEX_HOOK_SESSION_ENV}" ] || exec ${run}` };
	}
	return { powershell: `if ($env:${CODEX_HOOK_SESSION_ENV}) { & ${run} }; exit 0` };
}

/** dev3's Copilot hook entries, keyed by event. */
export function buildCopilotHooks(
	dialect: HookCliDialect = DEFAULT_DIALECT,
): Record<string, unknown[]> {
	const hooks: Record<string, unknown[]> = {};
	for (const event of Object.keys(COPILOT_STATUS_HOOK_EVENTS) as CopilotStatusHookEvent[]) {
		hooks[event] = [{ type: "command", ...copilotHookCommand(event, dialect), timeoutSec: 5 }];
	}
	return hooks;
}

/** Whether a Copilot hook entry is one dev3 wrote (it names the dev3 CLI in
 *  whichever shell key this platform uses). */
function isDev3CopilotEntry(entry: unknown): boolean {
	const record = asRecord(entry);
	return mentionsDev3Cli(record.bash as string | undefined)
		|| mentionsDev3Cli(record.powershell as string | undefined);
}

/**
 * Merge dev3's hooks into a Copilot `settings.json` object, replacing whatever
 * dev3 wrote before and leaving every other entry — a colleague's, a plugin's —
 * exactly where it was. Idempotent.
 *
 * Inline in `settings.json` rather than a `hooks/dev3.json` of our own, even
 * though a private file would be tidier: `~/.copilot/hooks/` can belong to root.
 * A managed machine's MDM creates it to drop a policy hook in, and every later
 * write by the user's own processes fails with EACCES — which is exactly how
 * this shipped first, with the board silently never following a Copilot task.
 * `settings.json` sits in the Copilot home itself, which Copilot maintains as
 * the user, so it is writable wherever Copilot runs at all.
 */
export function mergeCopilotHooks(
	existing: Record<string, unknown>,
	dialect: HookCliDialect = DEFAULT_DIALECT,
): Record<string, unknown> {
	const settings = asRecord(existing);
	const merged: Record<string, unknown> = { ...asRecord(settings.hooks) };

	for (const [event, entries] of Object.entries(buildCopilotHooks(dialect))) {
		const current = merged[event];
		const kept = Array.isArray(current) ? current.filter((e) => !isDev3CopilotEntry(e)) : [];
		merged[event] = [...kept, ...entries];
	}

	return { ...settings, hooks: merged };
}

/**
 * Add a worktree to Copilot's `trustedFolders`, so the agent does not open on
 * "Confirm folder trust" in a pane nobody is watching. Idempotent; never removes
 * a folder the user trusted themselves.
 */
export function ensureCopilotTrustedFolder(
	existing: Record<string, unknown>,
	resolvedPath: string,
): Record<string, unknown> {
	const config = asRecord(existing);
	const current = Array.isArray(config.trustedFolders) ? config.trustedFolders : [];
	if (current.includes(resolvedPath)) return config;
	return { ...config, trustedFolders: [...current, resolvedPath] };
}

/**
 * Where Copilot remembers "Yes, and don't ask again for `<command>` in this
 * repo". Keyed by the repository's main working tree — dev3 worktrees of the
 * same project share one entry, which is what Copilot itself writes when the
 * user approves from inside a worktree.
 */
export const COPILOT_PERMISSIONS_FILE = "permissions-config.json";

/**
 * Pre-approve the dev3 CLI for one repository, so a task agent is not stopped by
 * "Do you want to run this command?" on the status move its own protocol told it
 * to make. Same intent as `dev3BashPermissions` for Claude. Idempotent, and it
 * only ever adds: an approval the user granted themselves is never dropped.
 */
export function ensureCopilotCommandApproval(
	existing: Record<string, unknown>,
	repoPath: string,
	command: string = DEV3_CLI,
): Record<string, unknown> {
	const config = asRecord(existing);
	const locations = asRecord(config.locations);
	const location = asRecord(locations[repoPath]);
	const approvals = Array.isArray(location.tool_approvals) ? location.tool_approvals : [];

	const commands = approvals.find(
		(entry) => asRecord(entry).kind === "commands",
	) as Record<string, unknown> | undefined;
	const identifiers = Array.isArray(commands?.commandIdentifiers) ? commands.commandIdentifiers : [];
	if (identifiers.includes(command)) return config;

	const updated = { kind: "commands", commandIdentifiers: [...identifiers, command] };
	return {
		...config,
		locations: {
			...locations,
			[repoPath]: {
				...location,
				tool_approvals: [...approvals.filter((e) => asRecord(e).kind !== "commands"), updated],
			},
		},
	};
}

/** `config.json` opens with `//` lines Copilot rewrites back every run; they are
 *  carried through verbatim so dev3's edit does not strip them. */
function splitConfigHeader(raw: string): { header: string; body: string } {
	const header = /^(?:[ \t]*\/\/[^\n]*\n)*/.exec(raw)?.[0] ?? "";
	return { header, body: raw.slice(header.length) };
}

/**
 * Read → merge → write Copilot's `config.json`, skipping an identical write.
 *
 * This file is Copilot's own, and it carries the signed-in account. An existing
 * file dev3 cannot parse is therefore left completely alone: a missing trust
 * entry costs one dialog, a clobbered `loggedInUsers` costs the login.
 */
export function updateCopilotConfig(
	copilotHome: string,
	update: (config: Record<string, unknown>) => Record<string, unknown>,
): boolean {
	const path = join(copilotHome, COPILOT_CONFIG_FILE);
	let header = "";
	let previous: Record<string, unknown> = {};
	if (existsSync(path)) {
		try {
			const split = splitConfigHeader(readFileSync(path, "utf-8").replace(/^﻿/, ""));
			header = split.header;
			previous = asRecord(JSON.parse(split.body));
		} catch {
			return false;
		}
	}
	const updated = update(previous);
	if (JSON.stringify(updated) === JSON.stringify(previous)) return false;
	mkdirSync(copilotHome, { recursive: true });
	writeFileSync(path, header + JSON.stringify(updated, null, 2) + "\n", "utf-8");
	return true;
}

/** Read → merge → write one of Copilot's plain-JSON files, skipping an identical
 *  write. `config.json` is not one of them — it has a comment header and the
 *  login, so it goes through `updateCopilotConfig`. */
function updateCopilotJsonFile(
	copilotHome: string,
	file: string,
	update: (contents: Record<string, unknown>) => Record<string, unknown>,
): boolean {
	mkdirSync(copilotHome, { recursive: true });
	const path = join(copilotHome, file);
	const previous = readSettingsFile(path);
	return writeIfChanged(path, update(previous), previous);
}

export function updateCopilotSettings(
	copilotHome: string,
	update: (settings: Record<string, unknown>) => Record<string, unknown>,
): boolean {
	return updateCopilotJsonFile(copilotHome, COPILOT_SETTINGS_FILE, update);
}

export function updateCopilotPermissions(
	copilotHome: string,
	update: (permissions: Record<string, unknown>) => Record<string, unknown>,
): boolean {
	return updateCopilotJsonFile(copilotHome, COPILOT_PERMISSIONS_FILE, update);
}

/** Install dev3's Copilot status hooks for this machine. */
export function writeCopilotHooks(copilotHome: string): boolean {
	return updateCopilotSettings(copilotHome, (settings) => mergeCopilotHooks(settings));
}
export const CLAUDE_STOP_FAILURE_HOOK_SUBCOMMAND = "hook claude-stop-failure";
// Serialize prompt recording, working status and native session observation so
// a late interruption event cannot overwrite the following prompt.
export const CLAUDE_PROMPT_HOOK_SUBCOMMAND = "hook claude-prompt";
/**
 * Answers Claude Code's `SessionStart` with the task's recent notes. Its own
 * entry and no status move: Claude's board status is driven by the prompt and
 * tool hooks, and a fresh session that only opened is not working yet.
 */
export const CLAUDE_SESSION_START_HOOK_SUBCOMMAND = "hook claude-session-start";
/**
 * Claude's PostToolUse: the working-status move plus the hook mailbox, which hands a
 * busy agent its held `dev3 message`s at its next tool call. Always exits 0.
 */
export const CLAUDE_POST_TOOL_HOOK_SUBCOMMAND = "hook claude-post-tool";

/** Claude's PostToolUseFailure: the failed call leaves the prompt ledger, nothing else (#2342). */
export const CLAUDE_POST_TOOL_FAILED_HOOK_SUBCOMMAND = "hook claude-post-tool-failed";
/**
 * Claude's PermissionRequest: the Has Questions move plus the prompt ledger, which keeps
 * every `dev3 message` out of the pane until the menu or picker is answered (#2342).
 * Always exits 0.
 */
export const CLAUDE_PERMISSION_HOOK_SUBCOMMAND = "hook claude-permission";
/** Claude's PermissionRequest again: waits beside the menu for the user's click in a dev3 chat. Prints only that answer. */
export const CLAUDE_PERMISSION_WAIT_HOOK_SUBCOMMAND = "hook claude-permission-wait";
/** `resume` is left out: the resumed transcript already holds the block it was given. */
export const CLAUDE_SESSION_START_MATCHER = "startup|clear|compact";
/**
 * Claims the file an edit tool is about to write, in a folder other tasks share
 * (`src/shared/file-leases.ts`). Its own entry: the deny it may print must not
 * ride on the status move, whose output Claude ignores.
 */
export const CLAUDE_CLAIM_HOOK_SUBCOMMAND = "hook claude-claim";
export const CLAUDE_CLAIM_MATCHER = "Edit|Write|MultiEdit|NotebookEdit";
/**
 * The lifecycle events dev3 turns into board status moves. Codex emits these
 * names verbatim; Copilot's adapter maps its own camelCase names onto them and
 * the omp status extension translates its events the same way
 * (`src/shared/omp-status-extension.ts`), so one status machine serves all three.
 */
export const AGENT_STATUS_HOOK_EVENTS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PermissionRequest",
	"PostToolUse",
	"Stop",
	"SubagentStart",
	"SubagentStop",
	"Interrupt",
	"SessionEnd",
] as const;
export type AgentStatusHookEvent = typeof AGENT_STATUS_HOOK_EVENTS[number];

export function getAgentHookTargetStatus(
	event: AgentStatusHookEvent,
	currentStatus: TaskStatus,
	stopTarget: TaskStatus,
	resumeStatus?: "in-progress" | "review-by-ai",
): TaskStatus | null {
	// A To Do task has no run for a hook to report on: an agent still alive there
	// (a reset in flight, a legacy card) must never start it again.
	if (currentStatus === "completed" || currentStatus === "cancelled" || currentStatus === "todo") return null;

	switch (event) {
		// Starting a session is not working: a scratch task launches parked in
		// user-questions with no prompt, and only a real prompt may claim it.
		case "SessionStart":
			if (currentStatus === "user-questions") return resumeStatus ?? null;
			return currentStatus === "review-by-ai" ? null : "in-progress";
		case "UserPromptSubmit":
		case "PreToolUse":
		case "PostToolUse":
			if (currentStatus === "user-questions" && resumeStatus) return resumeStatus;
			return currentStatus === "review-by-ai" ? null : "in-progress";
		case "PermissionRequest":
			return "user-questions";
		// A subagent's events go through `applyCodexSubagentEvent`, never through the parent's rules.
		case "SubagentStart":
		case "SubagentStop":
		case "Interrupt":
		case "SessionEnd":
			return null;
		case "Stop":
			if (currentStatus === "in-progress") return stopTarget;
			if (currentStatus === "review-by-ai") return "review-by-user";
			return null;
	}
}

/** A hook event that begins a turn: the card goes back to work, out of any custom column. */
export function hookEventStartsTurn(event: AgentStatusHookEvent | ClaudeToolStatusEvent): boolean {
	return event === "UserPromptSubmit" || event === "SessionStart";
}

/**
 * Whether a hook-driven move to `target` leaves the card in the custom column it sits in.
 * Work going on or ending keeps it; a new turn, a wait on the user and AI review (whose
 * reviewer launches only from the built-in column) take the card out, as a board move does.
 */
export function hookMoveKeepsCustomColumn(startsTurn: boolean, target: TaskStatus): boolean {
	return !startsTurn && (target === "in-progress" || target === "review-by-user");
}

export interface HookEntry {
	type: string;
	command: string;
	timeout?: number;
	timeoutSec?: number;
	statusMessage?: string;
}

/**
 * Build the Claude Code hooks object for a given task.
 *
 * Unified hooks that work for both the primary agent and the review agent
 * running in the same worktree (they share .claude/settings.local.json).
 *
 * - UserPromptSubmit/PreToolUse/PostToolUse: → in-progress (skipped when in review-by-ai)
 * - PermissionRequest: → user-questions
 * - Stop: primary agent → stopTarget; review agent → review-by-user
 * - StopFailure: → user-questions (fires INSTEAD of Stop on an API error)
 */
export interface MatcherGroup {
	matcher?: string;
	hooks: HookEntry[];
}

type HookMap = Record<string, MatcherGroup[]>;

// Status-move hooks must not hard-fail when the desktop app is down. The CLI
// exits `CLI_EXIT_CODE_APP_NOT_RUNNING` (2) in that case — but exit code 2 is
// ALSO how both Claude Code and Codex signal a *blocking* hook error (Claude:
// blocks the tool call / erases the prompt / blocks Stop; Codex: blocks prompt
// and tool execution). So a closed app would otherwise wedge the agent on every
// PreToolUse/PostToolUse/UserPromptSubmit/Stop. This guard collapses ONLY the app-offline
// exit code into success; any other failure still propagates. It is deliberately
// selective rather than `|| true`, which would mask real regressions (see
// decisions 032 and 089). The CLI still prints its "app not running" notice to
// stderr, so the warning survives — we just don't let it block the agent.
//
// Windows agents run hook commands without a POSIX shell, so there is no `$?`
// and no `||` to lean on. The same tolerance is requested from the CLI itself
// with `--tolerate-app-offline`, which exits 0 for that single condition and
// leaves every other failure code intact.
function withAppOfflineTolerance(command: string, dialect: HookCliDialect): string {
	if (!dialect.posixShell) return `${command} ${TOLERATE_APP_OFFLINE_FLAG}`;
	return `${command} || [ $? -eq ${CLI_EXIT_CODE_APP_NOT_RUNNING} ]`;
}

function buildStopGroups(
	stopTarget: TaskStatus,
	dialect: HookCliDialect,
): MatcherGroup[] {
	return [{
		hooks: [{
			type: "command",
			command: withAppOfflineTolerance(`${dialect.cli} hook claude-turn-ended --stop-target ${stopTarget}`, dialect),
			timeout: 5,
		}],
	}];
}

/**
 * A settings file is hand-edited and also rewritten by the agent itself, so any
 * slot can hold a shape we don't expect. Spreading a string or an array here
 * would inject numeric keys into the user's settings, and calling `.filter` on a
 * non-array would throw — and the caller swallows that, launching the agent with
 * no hooks at all. Anything that is not a plain object is treated as absent.
 */
function asRecord(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return value as Record<string, unknown>;
}

function mergeHookMaps(
	existing: Record<string, unknown>,
	newHooks: HookMap,
): Record<string, unknown> {
	const settings = asRecord(existing);
	const merged: HookMap = { ...asRecord(settings.hooks) } as HookMap;

	for (const [event, groups] of Object.entries(newHooks)) {
		const current = merged[event];
		const filtered = !Array.isArray(current) ? [] : current.flatMap((group) => {
			// A user can put their own decision beside our two handlers. A refresh must not delete it.
			if (event === "PermissionRequest" && Array.isArray(group?.hooks)) {
				const hooks = group.hooks.filter((hook) => !mentionsDev3Cli(hook?.command) || !/\bhook (?:claude-permission(?:-wait)?|codex(?:-permission-wait)?)\b/.test(hook.command));
				return hooks.length ? [{ ...group, hooks }] : [];
			}
			return isDev3Entry(group) ? [] : [group];
		});
		merged[event] = [...filtered, ...groups];
	}

	return { ...settings, hooks: merged };
}

/**
 * Skip the hook outside a dev3 pane. A plain `claude` session in a folder that
 * keeps these hooks has no task to move, and the CLI would print its usage error
 * on every event. Windows keeps the bare command: no POSIX shell to test the env.
 */
function withTaskEnvGuard(command: string, dialect: HookCliDialect): string {
	if (!dialect.posixShell) return command;
	return `[ -z "$${CODEX_HOOK_SESSION_ENV}" ] || ${command}`;
}

/**
 * `||` reaches the plain move only when the installed CLI predates the subcommand.
 * Windows has no shell for `||`, and its native panes need the gate too, so it calls
 * the subcommand alone, asking the CLI itself to tolerate an offline app.
 */
function claudePermissionCommand(questionsCmd: string, dialect: HookCliDialect): string {
	if (!dialect.posixShell) return withAppOfflineTolerance(`${dialect.cli} ${CLAUDE_PERMISSION_HOOK_SUBCOMMAND}`, dialect);
	return `${dialect.cli} ${CLAUDE_PERMISSION_HOOK_SUBCOMMAND} || ${questionsCmd}`;
}

/** Its own hook, so the board hears of the prompt at once. A CLI without the subcommand exits non-zero, and 2 would deny the call. */
function claudePermissionWaitCommand(dialect: HookCliDialect): string {
	const command = `${dialect.cli} ${CLAUDE_PERMISSION_WAIT_HOOK_SUBCOMMAND}`;
	return dialect.posixShell ? `${command} || true` : `${command} ${TOLERATE_APP_OFFLINE_FLAG}`;
}

/**
 * True when `folder` is a working directory dev3 created and removes with the
 * task: a worktree, harness or ops folder under the dev3 home, or an in-project task dir.
 */
export function isDev3OwnedFolder(folder: string, env: Record<string, string | undefined> = process.env): boolean {
	const normalize = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
	const target = normalize(folder);
	const home = normalize(resolveDev3Home(env));
	return [`${home}/worktrees/`, `${home}/harness-worktrees/`, `${home}/ops/`].some((root) => target.startsWith(root)) || isInProjectTaskPath(target);
}

export function buildClaudeHooks(
	options?: { stopTarget?: TaskStatus; dialect?: HookCliDialect; requireTaskEnv?: boolean; fileLeases?: boolean },
): HookMap {
	const hooks = buildUnguardedClaudeHooks(options);
	if (!options?.requireTaskEnv) return hooks;
	const dialect = options.dialect ?? DEFAULT_DIALECT;
	return Object.fromEntries(Object.entries(hooks).map(([event, groups]) => [
		event,
		groups.map((group) => ({
			...group,
			hooks: group.hooks.map((hook) => ({ ...hook, command: withTaskEnvGuard(hook.command, dialect) })),
		})),
	]));
}

function buildUnguardedClaudeHooks(
	options?: { stopTarget?: TaskStatus; dialect?: HookCliDialect; fileLeases?: boolean },
): HookMap {
	const stopTarget: TaskStatus = options?.stopTarget ?? "review-by-user";
	const dialect = options?.dialect ?? DEFAULT_DIALECT;

	// Older installed CLIs may exit 2 before dispatching an unknown hook while offline.
	const beforeTool = withAppOfflineTolerance(`${dialect.cli} hook claude-pre-tool`, dialect);

	return {
		SessionStart: [
			{
				matcher: CLAUDE_SESSION_START_MATCHER,
				hooks: [{
					type: "command",
					command: `${dialect.cli} ${CLAUDE_SESSION_START_HOOK_SUBCOMMAND}`,
					timeout: 5,
				}],
			},
		],
		UserPromptSubmit: [
			{
				hooks: [{
					type: "command",
					command: `${dialect.cli} ${CLAUDE_PROMPT_HOOK_SUBCOMMAND}`,
					timeout: 5,
				}],
			},
		],
		PreToolUse: [
			{ hooks: [{ type: "command", command: beforeTool, timeout: 5 }] },
			...(options?.fileLeases
				? [{
					matcher: CLAUDE_CLAIM_MATCHER,
					hooks: [{ type: "command", command: `${dialect.cli} ${CLAUDE_CLAIM_HOOK_SUBCOMMAND}`, timeout: 5 }],
				}]
				: []),
		],
		PostToolUse: [
			{ hooks: [{ type: "command", command: withAppOfflineTolerance(`${dialect.cli} ${CLAUDE_POST_TOOL_HOOK_SUBCOMMAND}`, dialect) }] },
		],
		// A failed call is over too: its prompt leaves the ledger and its owner's wait clears (#2342).
		PostToolUseFailure: [
			{ hooks: [{ type: "command", command: withAppOfflineTolerance(`${dialect.cli} ${CLAUDE_POST_TOOL_FAILED_HOOK_SUBCOMMAND}`, dialect), timeout: 5 }] },
		],
		SubagentStop: [{ hooks: [{ type: "command", command: beforeTool, timeout: 5 }] }],
		TeammateIdle: [{ hooks: [{ type: "command", command: beforeTool, timeout: 5 }] }],
		PermissionRequest: [
			{
				hooks: [
					{ type: "command", command: claudePermissionCommand(withAppOfflineTolerance(`${dialect.cli} task move --status user-questions`, dialect), dialect), timeout: 5 },
					{ type: "command", command: claudePermissionWaitCommand(dialect), timeout: PERMISSION_HOOK_TIMEOUT_S },
				],
			},
		],
		Notification: [{
			matcher: "permission_prompt|elicitation_dialog",
			hooks: [{ type: "command", command: beforeTool, timeout: 5 }],
		}],
		Stop: buildStopGroups(stopTarget, dialect),
		SessionEnd: [{ hooks: [{ type: "command", command: `${dialect.cli} hook claude-turn-ended`, timeout: 5 }] }],
		// No matcher: every API error that killed the turn leaves the agent idle at
		// its prompt, so all of them belong in front of the user. The handler owns
		// the app-offline case and always exits 0 — Claude ignores its exit code
		// anyway, StopFailure being fire-and-forget.
		StopFailure: [
			{ hooks: [{ type: "command", command: `${dialect.cli} ${CLAUDE_STOP_FAILURE_HOOK_SUBCOMMAND}`, timeout: 5 }] },
		],
	};
}

/**
 * The Antigravity CLI (`agy`) lifecycle events dev3 subscribes to. agy has no
 * hook for a tool-approval wait and none for a session end, so the board learns
 * only that a session started, that the model is being invoked, and that a turn
 * stopped.
 */
export const AGY_HOOK_EVENTS = ["SessionStart", "PreInvocation", "Stop"] as const;
export type AgyHookEvent = typeof AGY_HOOK_EVENTS[number];

/** The key of dev3's entry in agy's `hooks.json`; every other key belongs to the user. */
export const AGY_HOOK_NAME = "dev3";

/** agy reads `hooks.json` from a customization root; the worktree's own one is `.agents/`. */
export const AGY_CONFIG_DIR = ".agents";

/**
 * How agy's commands spell the dev3 CLI. agy expands `~` itself, and a launcher
 * that overrides HOME turns the frozen `~/.dev3.0/bin/dev3` into a path under the
 * launcher's private home, where dev3 never runs. So on POSIX the backend passes
 * the ACCOUNT home (not `$HOME`, not a redirected `DEV3_HOME`: the machine-wide CLI
 * lives only at `<account home>/.dev3.0/bin/dev3`) and the CLI is spelled as that
 * absolute path. Windows keeps its absolute exe path; `POSIX_DEV3_CLI` stays as it
 * is for every other agent.
 */
export function agyHookDialect(accountHome: string): HookCliDialect {
	if (!DEFAULT_DIALECT.posixShell) return DEFAULT_DIALECT;
	return { cli: quoteIfUnsafe(`${accountHome.replace(/\/+$/, "")}/.dev3.0/bin/dev3`), posixShell: true };
}

/** `sh -c '<script>'`, with a quote inside the script (a quoted CLI path) escaped. */
function posixShellC(script: string): string {
	return `sh -c '${script.replaceAll("'", "'\\''")}'`;
}

/**
 * The command dev3 declares for one agy hook.
 *
 * agy parses the hook's stdout as JSON, so the env guard answers `{}` instead of
 * printing nothing; without DEV3_TASK_ID (an agy the user started by hand in a
 * dev3 worktree) no dev3 process is spawned at all. agy runs the command with
 * `sh -c` (`cmd /c` on Windows, where a POSIX guard is not valid, so the bare
 * command stays: `dev3 hook agy` answers `{}` and exits 0 outside a task).
 */
export function agyHookCommand(event: AgyHookEvent, dialect: HookCliDialect = DEFAULT_DIALECT): string {
	const run = `${dialect.cli} hook agy ${event}`;
	if (!dialect.posixShell) return run;
	return posixShellC(`[ -z "$${CODEX_HOOK_SESSION_ENV}" ] && echo {} || exec ${run}`);
}

/**
 * The statusLine command agy runs on every refresh (passed through the per-session
 * `--settings`). It prints nothing, so agy's own line stays; `--no-limits` keeps the
 * quota out of the dump while rate-limit tracking is off. The guard keeps it inert
 * outside a dev3 task, like the hook commands.
 */
export function agyStatusLineCommand(options?: { trackLimits?: boolean; dialect?: HookCliDialect }): string {
	const dialect = options?.dialect ?? DEFAULT_DIALECT;
	const run = `${dialect.cli} statusline agy${options?.trackLimits === false ? " --no-limits" : ""}`;
	if (!dialect.posixShell) return run;
	return posixShellC(`[ -z "$${CODEX_HOOK_SESSION_ENV}" ] || exec ${run}`);
}

/** The value of dev3's named entry in agy's `hooks.json`. */
export function buildAgyHooks(options?: { dialect?: HookCliDialect }): Record<string, unknown> {
	const dialect = options?.dialect ?? DEFAULT_DIALECT;
	const handler = (event: AgyHookEvent, timeout: number) => ({
		type: "command",
		command: agyHookCommand(event, dialect),
		timeout,
	});
	return {
		SessionStart: [handler("SessionStart", 10)],
		PreInvocation: [handler("PreInvocation", 5)],
		Stop: [handler("Stop", 5)],
	};
}

/** Set dev3's named entry and keep every other hook the user has. */
export function mergeAgyHooks(
	existing: Record<string, unknown>,
	options?: { dialect?: HookCliDialect },
): Record<string, unknown> {
	return { ...asRecord(existing), [AGY_HOOK_NAME]: buildAgyHooks(options) };
}

/**
 * Build the Codex hooks object for a given task.
 *
 * All entries call one stable handler from a worktree-local hooks file. The
 * handler receives the event JSON on stdin and asks dev3 to perform the status
 * transition atomically.
 *
 * `dev3 hook codex` always exits 0 (it owns the app-offline case internally), so
 * these commands need neither a shell fallback nor `--tolerate-app-offline`.
 */
export function buildCodexHooks(options?: { dialect?: HookCliDialect }): HookMap {
	const dialect = options?.dialect ?? DEFAULT_DIALECT;
	const handler: HookEntry = {
		type: "command",
		command: codexHookCommand(dialect),
		timeout: 5,
	};
	const toolMatcher = "Bash|Edit|Write|^apply_patch$|^mcp__.*|^(functions\\.)?request_user_input(_async)?$";

	return {
		SessionStart: [
			{
				matcher: "startup|resume",
				hooks: [handler],
			},
		],
		UserPromptSubmit: [
			{ hooks: [handler] },
		],
		PreToolUse: [
			{
				matcher: toolMatcher,
				hooks: [handler],
			},
		],
		PermissionRequest: [
			{
				matcher: toolMatcher,
				hooks: [handler, { type: "command", command: codexPermissionWaitCommand(dialect), timeout: CODEX_PERMISSION_HOOK_TIMEOUT_S }],
			},
		],
		PostToolUse: [
			{
				matcher: toolMatcher,
				hooks: [handler],
			},
		],
		Stop: [{ hooks: [handler] }],
		SubagentStart: [{ hooks: [handler] }],
		SubagentStop: [{ hooks: [handler] }],
		Interrupt: [{ hooks: [{ ...handler, timeout: 3 }] }],
		SessionEnd: [{ hooks: [{ ...handler, timeout: 3 }] }],
	};
}

/**
 * Merge dev3 hooks into an existing settings.local.json object.
 * Preserves any existing hooks for other events, and any non-dev3 hooks
 * on the same events.  Idempotent: replaces previous dev3 hooks.
 */
/**
 * Recognize our own hook commands. A settings file can carry entries written by
 * a different platform's dev3 (a repo checked out on both), so the POSIX spelling
 * is always accepted alongside this platform's.
 */
export function mentionsDev3Cli(command?: string): boolean {
	if (typeof command !== "string" || !command) return false;
	// Trailing space so the last token gets the same boundary as the others.
	const normalized = `${normalizeCliMention(command)} `;
	return normalized.includes("/dev3 ") || normalized.includes("/dev3.exe ");
}

/**
 * Recognize the CLI however it was spelled when the entry was written: quoted or
 * bare, backslashes or forward slashes, `~/.dev3.0/bin/dev3`, a per-user
 * `dev3.exe`, or a bundle-relative one — a repo checked out on two platforms, or
 * an older build, leaves any of those behind. Matching only the current spelling
 * would stop replacing them, and the refreshed hooks would pile up next to the
 * broken ones.
 */
function normalizeCliMention(text: string): string {
	return text.replaceAll("\\", "/").replaceAll('"', "").toLowerCase();
}

/** Check if a matcher group (or legacy flat entry) contains a dev3 hook. */
function isDev3Entry(group: MatcherGroup | HookEntry): boolean {
	const entry = asRecord(group);
	// New format: matcher group with nested hooks array
	if (Array.isArray(entry.hooks)) {
		return entry.hooks.some((h) => mentionsDev3Cli(asRecord(h).command as string | undefined));
	}
	// Legacy flat format: { type, command } at top level
	return mentionsDev3Cli(entry.command as string | undefined);
}

/**
 * dev3 subcommands an agent runs with no approval: they read or edit board
 * metadata and never start a process of their own. Everything that executes a
 * command — `pane run`, `dev-server start`, `agent spawn`, `automations run`,
 * `remote`, `update`, the internal `__pane-run` runner — is deliberately absent,
 * so the harness's own check (auto-mode classifier, permission prompt) still
 * judges it. Codex asks about everything outside it: on macOS the CLI refuses it
 * in the sandbox (`src/cli/codex-sandbox-guard.ts`), elsewhere prompt rules do.
 * Issue #2043; see `decisions/2026/10/26/narrow-dev3-agent-permissions.md`.
 */
export const DEV3_AUTO_APPROVED_SUBCOMMANDS = [
	"current", "task", "tasks", "note", "overview", "label", "review", "spaces", "space",
	"projects list", "project list", "keep-alive", "events", "message", "notify", "attention",
	"peek", "show-image", "show-media", "show-artifact", "artifact-template", "conversations", "extension status", "extension types",
	"vents", "user-profile", "subagent propose", "pr", "config show", "config export", "automations list", "automations show",
	"automations templates", "agent list", "agent resume", "agent exit", "agent promote", "dev-server status", "dev-server logs",
	"dev-server stop", "pane list", "pane logs", "pane close", "ui state",
	"stats productivity", "stats usage", "stats limits", "stats memory", "stats prices", "stats failures", "approvals list",
] as const;

/**
 * One exact rule plus one ` *` rule per subcommand: the space before `*` is a word
 * boundary in Claude Code's matcher, so `dev3 pr *` can never reach `dev3 projects`.
 */
export function dev3SubcommandRules(cli: string): string[] {
	return DEV3_AUTO_APPROVED_SUBCOMMANDS.flatMap((sub) => [`Bash(${cli} ${sub})`, `Bash(${cli} ${sub} *)`]);
}

/**
 * Claude Code matches a Bash rule against the literal command text, so the rules
 * come once per spelling the agent may type. The bare `dev3` covers what the
 * protocol asks for; the dialect spelling covers the `~/.dev3.0/bin/dev3` (or
 * absolute `dev3.exe`) form our own generated skills and hooks put in front of
 * the agent.
 */
export function dev3BashPermissions(dialect: HookCliDialect = DEFAULT_DIALECT): string[] {
	const spellings = dialect.cli === "dev3" ? ["dev3"] : ["dev3", dialect.cli];
	return spellings.flatMap(dev3SubcommandRules);
}

/**
 * The whole-CLI rule an older dev3 wrote (`Bash(dev3:*)`, `Bash(~/.dev3.0/bin/dev3 *)`,
 * a quoted `dev3.exe`). It approves `dev3 pane run "<anything>"` too, so it is taken
 * back out however the CLI was spelled.
 */
export function isBroadDev3Rule(rule: unknown): boolean {
	if (typeof rule !== "string") return false;
	const match = /^Bash\((.+?)(?::\*| \*)\)$/.exec(rule);
	if (!match) return false;
	const cli = normalizeCliMention(match[1]).trim();
	return cli === "dev3" || cli.endsWith("/dev3") || cli.endsWith("/dev3.exe");
}

/**
 * Write `permissions.defaultMode` into a settings object. Idempotent.
 *
 * The `--permission-mode` CLI flag only governs the *lead* Claude session.
 * Teammates spawned via the experimental agent-teams feature
 * (CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 + the TeamCreate tool) take their
 * starting mode from the worktree's settings files, NOT from the lead's CLI
 * flag — so without a settings-file baseline they fall back to "default" and
 * prompt "Waiting for tool approval" on every tool call. Writing defaultMode
 * into .claude/settings.local.json gives the lead AND every teammate the same
 * auto-approve baseline. dev3's PermissionMode values map 1:1 to the modes
 * Claude Code accepts here, so we write them through verbatim. See
 * decision 085.
 */
export function ensureDefaultMode(
	settings: Record<string, unknown>,
	mode: PermissionMode,
): Record<string, unknown> {
	const base = asRecord(settings);
	return { ...base, permissions: { ...asRecord(base.permissions), defaultMode: mode } };
}

export function mergeClaudeHooks(
	existing: Record<string, unknown>,
	options?: { stopTarget?: TaskStatus; dialect?: HookCliDialect; requireTaskEnv?: boolean; fileLeases?: boolean },
): Record<string, unknown> {
	return mergeHookMaps(existing, buildClaudeHooks(options));
}

export function mergeCodexHooks(
	existing: Record<string, unknown>,
	options?: { dialect?: HookCliDialect },
): Record<string, unknown> {
	return mergeHookMaps(existing, buildCodexHooks(options));
}

/**
 * Add the dev3 CLI bash rules to permissions.allow in a settings object, dropping
 * the broad whole-CLI rule an older dev3 wrote. Idempotent.
 */
export function ensureDevPermission(
	settings: Record<string, unknown>,
	dialect: HookCliDialect = DEFAULT_DIALECT,
): Record<string, unknown> {
	const base = asRecord(settings);
	const permissions = asRecord(base.permissions);
	const allow = Array.isArray(permissions.allow) ? (permissions.allow as unknown[]).filter((rule) => !isBroadDev3Rule(rule)) as string[] : [];
	for (const rule of dev3BashPermissions(dialect)) {
		if (!allow.includes(rule)) allow.push(rule);
	}
	return { ...base, permissions: { ...permissions, allow } };
}

/**
 * Read a settings file, tolerating what editors and other tools leave behind: a
 * missing file, a UTF-8 byte-order mark, or content that parses but is not an
 * object. Unreadable content yields `{}`, which the callers then overwrite.
 */
function readSettingsFile(path: string): Record<string, unknown> {
	try {
		if (!existsSync(path)) return {};
		return asRecord(JSON.parse(readFileSync(path, "utf-8").replace(/^﻿/, "")));
	} catch {
		return {};
	}
}

/**
 * Whether the worktree's Claude settings carry dev3's `SessionStart` hook — the
 * only source of the "session started" receipt a launch handoff waits for.
 */
export function claudeSessionStartHookInstalled(worktreePath: string): boolean {
	const groups = asRecord(readSettingsFile(join(worktreePath, ".claude", "settings.local.json")).hooks).SessionStart;
	if (!Array.isArray(groups)) return false;
	return groups.some((group) => {
		const hooks = asRecord(group).hooks;
		return Array.isArray(hooks) && hooks.some((hook) => {
			const command = asRecord(hook).command;
			return typeof command === "string" && command.includes(CLAUDE_SESSION_START_HOOK_SUBCOMMAND);
		});
	});
}

/** What `writeClaudeHooks` did. `skippedSymlink` names the link that blocked the write. */
export interface ClaudeHooksWriteResult {
	written: boolean;
	skippedSymlink: string | null;
}

/**
 * Read .claude/settings.local.json, merge dev3 hooks, the dev3 Bash permission
 * and the permission mode, and write it back. Creates .claude/ if missing.
 *
 * Everything dev3 adds goes to settings.local.json, never a committed
 * settings.json, and nothing is written when the path crosses a symlink: a repo
 * that links its settings into a shared kit would otherwise have the kit edited.
 * Outside a dev3-owned folder every hook is env-guarded (`isDev3OwnedFolder`).
 *
 * `written` reports whether anything changed on disk. Callers that re-assert the
 * hooks periodically (see `agent-hooks-refresh.ts`) lean on the no-write path:
 * Claude Code holds this file open, so rewriting identical bytes would churn its
 * mtime on every prompt for nothing.
 */
export function writeClaudeHooks(
	worktreePath: string,
	options?: { stopTarget?: TaskStatus; permissionMode?: PermissionMode },
): ClaudeHooksWriteResult {
	const claudeDir = join(worktreePath, ".claude");
	const hooksPath = join(claudeDir, "settings.local.json");
	const skippedSymlink = symlinkOnWritePath(worktreePath, hooksPath);
	if (skippedSymlink) return { written: false, skippedSymlink };

	mkdirSync(claudeDir, { recursive: true });
	const previous = readSettingsFile(hooksPath);

	const requireTaskEnv = !isDev3OwnedFolder(worktreePath);
	let updated = ensureDevPermission(mergeClaudeHooks(previous, { ...options, requireTaskEnv, fileLeases: requireTaskEnv }));
	// "default" is Claude's baseline, so writing it would be a no-op.
	if (options?.permissionMode && options.permissionMode !== "default") {
		updated = ensureDefaultMode(updated, options.permissionMode);
	}
	const inProject = parseInProjectTaskPath(worktreePath);
	if (inProject?.inWorktree) {
		const parentIsClaudeHome = isClaudeConfigDir(join(inProject.projectPath, ".claude"));
		updated = ensureParentClaudeMdExcluded(updated, inProject.projectPath, { parentIsClaudeHome });
	}
	return { written: writeIfChanged(hooksPath, updated, previous), skippedSymlink: null };
}

/** Refresh inherited dev3 pre-tool hooks before Cursor imports Claude settings. */
export function refreshClaudePreToolHooks(worktreePath: string): ClaudeHooksWriteResult {
	const path = join(worktreePath, ".claude", "settings.local.json");
	const skippedSymlink = symlinkOnWritePath(worktreePath, path);
	if (skippedSymlink) return { written: false, skippedSymlink };
	if (!existsSync(path)) return { written: false, skippedSymlink: null };
	const previous = readSettingsFile(path);
	const hooks = asRecord(previous.hooks);
	if (!Array.isArray(hooks.PreToolUse)) return { written: false, skippedSymlink: null };
	const command = `${DEFAULT_DIALECT.cli} hook claude-pre-tool`;
	const updated = {
		...previous,
		hooks: {
			...hooks,
			PreToolUse: hooks.PreToolUse.map((group: unknown) => {
				const entry = asRecord(group);
				const refresh = (hook: unknown) => {
					const record = asRecord(hook);
					return mentionsDev3Cli(record.command as string | undefined) &&
						typeof record.command === "string" && record.command.includes("task move --status in-progress")
						? { ...record, command, timeout: 5 }
						: hook;
				};
				return Array.isArray(entry.hooks) ? { ...entry, hooks: entry.hooks.map(refresh) } : refresh(group);
			}),
		},
	};
	return { written: writeIfChanged(path, updated, previous), skippedSymlink: null };
}

/** Claude Code keeps its global state file inside the dir `CLAUDE_CONFIG_DIR` names; a repo's own `.claude/` never has one. */
function isClaudeConfigDir(dir: string): boolean {
	return existsSync(join(dir, ".claude.json"));
}

/**
 * A worktree nested in `<project>/.dev3/worktrees/` would make Claude Code also
 * load the main checkout's memory files as a parent directory's, duplicating the
 * worktree's own copy. `claudeMdExcludes` drops exactly those - except the
 * parent `.claude/CLAUDE.md` when that folder is the session's `CLAUDE_CONFIG_DIR`:
 * it is then the user-level memory file, which the worktree has no copy of.
 */
export function ensureParentClaudeMdExcluded(
	settings: Record<string, unknown>,
	projectPath: string,
	opts?: { parentIsClaudeHome?: boolean },
): Record<string, unknown> {
	const userMemory = `${projectPath}/.claude/CLAUDE.md`;
	const wanted = [`${projectPath}/CLAUDE.md`, `${projectPath}/CLAUDE.local.md`];
	if (!opts?.parentIsClaudeHome) wanted.push(userMemory);
	const current = Array.isArray(settings.claudeMdExcludes) ? settings.claudeMdExcludes.filter((v): v is string => typeof v === "string") : [];
	const kept = opts?.parentIsClaudeHome ? current.filter((path) => path !== userMemory) : current;
	const missing = wanted.filter((path) => !kept.includes(path));
	if (missing.length === 0 && kept.length === current.length) return settings;
	return { ...settings, claudeMdExcludes: [...kept, ...missing] };
}

/**
 * Claude settings for a task in a folder dev3 does not own: dev3's managed
 * `--settings` content plus its hooks, Bash rules and permission mode. Only a
 * dev3 launch loads this file (Claude relaunches teammates with the same flag),
 * so the hooks need no env guard and nothing is left in the user's folder.
 */
export function buildClaudeFlagSettings(
	managed: Record<string, unknown>,
	options?: { stopTarget?: TaskStatus; permissionMode?: PermissionMode; dialect?: HookCliDialect },
): Record<string, unknown> {
	const dialect = options?.dialect ?? DEFAULT_DIALECT;
	let settings = ensureDevPermission(
		{ ...asRecord(managed), hooks: buildClaudeHooks({ stopTarget: options?.stopTarget, dialect, fileLeases: true }) },
		dialect,
	);
	if (options?.permissionMode && options.permissionMode !== "default") {
		settings = ensureDefaultMode(settings, options.permissionMode);
	}
	return settings;
}

/**
 * Write `buildClaudeFlagSettings` next to the omp extension and return its path.
 * The name carries a hash of the content, so concurrent launches with different
 * stop targets or modes never overwrite a file another Claude is reading.
 */
export function writeClaudeFlagSettings(
	managedSettingsFile: string,
	options?: { stopTarget?: TaskStatus; permissionMode?: PermissionMode; dev3Home?: string },
): string {
	const body = JSON.stringify(buildClaudeFlagSettings(readSettingsFile(managedSettingsFile), options), null, 2) + "\n";
	const hash = createHash("sha256").update(body).digest("hex").slice(0, 12);
	const dir = join(options?.dev3Home ?? resolveDev3Home(), "data", "agent-hooks");
	const path = join(dir, `claude-folder-settings-${hash}.json`);
	if (existsSync(path)) return path;
	mkdirSync(dir, { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, body, "utf-8");
	renameSync(temp, path);
	return path;
}

/**
 * Serialize and write only when the result differs from what was read. The
 * comparison is on the parsed shapes, so reformatting alone never triggers a
 * write — but a file we could not parse always does, since `readSettingsFile`
 * reports it as `{}`.
 */
export function serializeHookSettings(settings: Record<string, unknown>): string {
	return JSON.stringify(settings, null, 2) + "\n";
}

function writeIfChanged(
	path: string,
	updated: Record<string, unknown>,
	previous: Record<string, unknown>,
): boolean {
	const serialized = serializeHookSettings(updated);
	if (existsSync(path) && JSON.stringify(previous) === JSON.stringify(updated)) return false;
	writeFileSync(path, serialized, "utf-8");
	return true;
}

/**
 * Read the generated worktree-local .codex/hooks.json, merge dev3 hooks, and
 * write it back. The file is gitignored and disappears with the worktree.
 * Returns the symlink that blocked the write, or null.
 */
export function writeCodexHooks(worktreePath: string): string | null {
	const codexDir = join(worktreePath, ".codex");
	const hooksPath = join(codexDir, "hooks.json");
	const skippedSymlink = symlinkOnWritePath(worktreePath, hooksPath);
	if (skippedSymlink) return skippedSymlink;
	mkdirSync(codexDir, { recursive: true });

	// This is generated, gitignored worktree state. Corruption is replaced rather
	// than blocking every future Codex launch in this task.
	const settings = readSettingsFile(hooksPath);

	const updated = mergeCodexHooks(settings);
	if (JSON.stringify(updated) === JSON.stringify(settings)) return null;
	writeFileSync(hooksPath, JSON.stringify(updated, null, 2) + "\n", "utf-8");
	return null;
}

export interface AgyHooksWriteResult {
	written: boolean;
	skippedSymlink: string | null;
	/** The worktree already has a `.agents/hooks.json` that is not a JSON object; it is left alone. */
	skippedUnreadable: boolean;
}

/**
 * Merge dev3's entry into the worktree's `.agents/hooks.json`: agy walks up from
 * its cwd, so this is the one hook source a launch under an overridden HOME still
 * sees. Every other hook in the file stays; a file that does not parse is never
 * replaced.
 */
export function writeAgyHooks(worktreePath: string, options?: { dialect?: HookCliDialect }): AgyHooksWriteResult {
	const dir = join(worktreePath, AGY_CONFIG_DIR);
	const hooksPath = join(dir, "hooks.json");
	const skippedSymlink = symlinkOnWritePath(worktreePath, hooksPath);
	if (skippedSymlink) return { written: false, skippedSymlink, skippedUnreadable: false };

	let previous: Record<string, unknown> = {};
	if (existsSync(hooksPath)) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(hooksPath, "utf-8").replace(/^﻿/, ""));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
			previous = parsed as Record<string, unknown>;
		} catch {
			return { written: false, skippedSymlink: null, skippedUnreadable: true };
		}
	}
	mkdirSync(dir, { recursive: true });
	return { written: writeIfChanged(hooksPath, mergeAgyHooks(previous, options), previous), skippedSymlink: null, skippedUnreadable: false };
}
