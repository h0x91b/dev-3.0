import { DEV3_AUTO_APPROVED_SUBCOMMANDS } from "../shared/agent-hooks";

/** Codex sets it for commands it runs inside its sandbox, and not under danger-full-access. */
const CODEX_SANDBOX_ENV = "CODEX_SANDBOX";

/** Entry points the harness itself runs; they only report status. */
const HARNESS_COMMANDS = new Set(["hook", "statusline"]);

export function isAutoApprovedCommand(command: string | undefined, subcommand: string | undefined): boolean {
	if (command === undefined) return false;
	return DEV3_AUTO_APPROVED_SUBCOMMANDS.some((entry) => (entry.includes(" ") ? entry === `${command} ${subcommand}` : entry === command));
}

/**
 * The refusal text when this command would start a process outside the Codex
 * sandbox and Codex has not asked the user, or null when it may run.
 */
export function codexSandboxRefusal(env: NodeJS.ProcessEnv, command: string | undefined, subcommand: string | undefined): string | null {
	if (!env[CODEX_SANDBOX_ENV]) return null;
	if ((command !== undefined && HARNESS_COMMANDS.has(command)) || isAutoApprovedCommand(command, subcommand)) return null;
	const shown = ["dev3", command, subcommand].filter((word) => word !== undefined).join(" ");
	return `${shown} starts a process outside the Codex sandbox, so it needs the user's approval. Nothing was run. Re-run the same command with escalated permissions (sandbox_permissions="require_escalated") so Codex asks the user.`;
}
