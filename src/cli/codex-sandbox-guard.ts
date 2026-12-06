import { DEV3_AUTO_APPROVED_SUBCOMMANDS } from "../shared/agent-hooks";

/** Entry points the harness runs; they only report status. */
const PASS_THROUGH_COMMANDS = new Set(["hook", "statusline"]);

/** Commands whose handler prints its own `--help`; only the literal flag passes. */
const OWNS_HELP_COMMANDS = new Set(["remote", "gui", "update"]);

export interface CodexSandboxCall {
	command: string | undefined;
	subcommand: string | undefined;
	/** The parsed `--instance` selector, or null when none was given. */
	instance: string | null;
	/** `--help` was passed literally (`-h` does not count). */
	helpFlag: boolean;
}

function isAutoApproved({ command, subcommand }: CodexSandboxCall): boolean {
	if (command === undefined) return false;
	return DEV3_AUTO_APPROVED_SUBCOMMANDS.some((entry) => (entry.includes(" ") ? entry === `${command} ${subcommand}` : entry === command));
}

/**
 * The refusal text when a command outside the allowlist runs inside the Codex
 * sandbox, or null when it may run. Codex then asks the user to approve an
 * escalated re-run, which has no `CODEX_SANDBOX`.
 */
export function codexSandboxRefusal(env: NodeJS.ProcessEnv, call: CodexSandboxCall): string | null {
	if (!env.CODEX_SANDBOX) return null;
	const { command, subcommand, instance, helpFlag } = call;
	if (instance === null) {
		if (command !== undefined && PASS_THROUGH_COMMANDS.has(command)) return null;
		if (command !== undefined && OWNS_HELP_COMMANDS.has(command) && helpFlag) return null;
		if (isAutoApproved(call)) return null;
	}
	const shown = ["dev3", command, subcommand].filter((word) => word !== undefined).join(" ");
	return `${shown} is not on the list of dev3 commands allowed inside the Codex sandbox; it may start a process outside it, so it needs the user's approval. Nothing was run. Re-run the same command with escalated permissions (sandbox_permissions="require_escalated") so Codex asks the user.`;
}
