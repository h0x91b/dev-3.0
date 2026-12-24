import { DEV3_AUTO_APPROVED_SUBCOMMANDS } from "../shared/agent-hooks";
import { OWNS_HELP } from "./help";

/** Entry points the harness runs; they only report status. */
const PASS_THROUGH_COMMANDS = new Set(["statusline"]);

/** The `dev3 hook` subcommands that exist; they only update board and approval state and start no process. */
export const PASS_THROUGH_HOOKS = new Set([
	"cursor-usage", "codex", "codex-permission-wait", "agy", "copilot", "cursor", "omp", "pi", "agent-exited",
	"claude-session-start", "claude-prompt", "claude-pre-tool", "claude-permission", "claude-permission-wait", "claude-post-tool",
	"claude-post-tool-failed", "claude-turn-ended", "claude-claim", "claude-stop-failure", "claude-inbox",
]);

export interface CodexSandboxCall {
	command: string;
	subcommand: string | undefined;
	/** The parsed `--instance` selector, or null when none was given. */
	instance: string | null;
	/** `--help` was passed literally (`-h` does not count). */
	helpFlag: boolean;
}

function isAutoApproved({ command, subcommand }: CodexSandboxCall): boolean {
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
		if (PASS_THROUGH_COMMANDS.has(command)) return null;
		if (command === "hook" && subcommand !== undefined && PASS_THROUGH_HOOKS.has(subcommand)) return null;
		if (OWNS_HELP.has(command) && helpFlag) return null;
		if (isAutoApproved(call)) return null;
	}
	const rerun = `Nothing was run. Re-run the same command with escalated permissions (sandbox_permissions="require_escalated") so Codex asks the user.`;
	if (instance !== null) return `\`--instance\` always needs the user's approval inside the Codex sandbox. ${rerun}`;
	const shown = ["dev3", command, subcommand].filter((word) => word !== undefined).join(" ");
	return `${shown} is not on the list of dev3 commands allowed inside the Codex sandbox; it may start a process outside it, so it needs the user's approval. ${rerun}`;
}
