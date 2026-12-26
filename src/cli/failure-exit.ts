import { writeSync } from "node:fs";
import * as codes from "../shared/cli-exit-codes";
import { cliKey, ventKindOf } from "../shared/failure-counts";
import type { VentAgentFamily } from "../shared/vents";
import { countAddedText, countCliExit, flushFailureCounts } from "../bun/failure-counts";
import { VENT_REMINDER_ENV, ventReminder } from "../bun/vent-reminder";
import { extractInstanceFlag } from "./args";
import { cliCommandSpecs } from "./help";
import { selfPaneId } from "./pane-env";

/** The user's own answers, and checks whose job is to report a problem: nothing of dev3's failed. */
const NOT_FAILURES: ReadonlySet<number> = new Set([
	codes.CLI_EXIT_CODE_SUCCESS,
	codes.CLI_EXIT_CODE_COMPLETION_DECLINED,
	codes.CLI_EXIT_CODE_CANCELLATION_DECLINED,
	codes.CLI_EXIT_CODE_LAUNCH_DECLINED,
	codes.CLI_EXIT_CODE_RESET_DECLINED,
	codes.CLI_EXIT_CODE_HIBERNATE_DECLINED,
	codes.CLI_EXIT_CODE_APPROVAL_STILL_PENDING,
	codes.CLI_EXIT_CODE_DOCTOR_PROBLEMS,
	codes.CLI_EXIT_CODE_EXTENSION_PROBLEM,
	codes.CLI_EXIT_CODE_EXTENSION_WAIT_TIMEOUT,
]);

/** Failures dev3 may be at fault for. The others name the caller's mistake or a state it can act on. */
const REMINDED: ReadonlySet<number> = new Set([
	codes.CLI_EXIT_CODE_COMMAND_FAILED,
	codes.CLI_EXIT_CODE_INTERNAL_ERROR,
	codes.CLI_EXIT_CODE_DELIVERY_UNCONFIRMED,
	codes.CLI_EXIT_CODE_APPROVAL_OUTCOME_UNKNOWN,
	codes.CLI_EXIT_CODE_LAUNCH_PREPARATION_FAILED,
	codes.CLI_EXIT_CODE_WORKTREE_HALF_REMOVED,
]);

/** Run by a person, by a hook, or by dev3 itself; `vents` must not ask for a vent about itself. */
const NEVER_REMINDED: ReadonlySet<string> = new Set(["vents", "hook", "statusline", "remote", "local", "gui", "update"]);

/** Only dev3's own harness puts a proof in its agents' environment; which chat or task it names stays here. */
export function ventAgentFamily(env: NodeJS.ProcessEnv = process.env): VentAgentFamily {
	return env.DEV3_AGENT_PROOF || env.DEV3_CHAT_PROOF ? "dev3 Agent" : "terminal";
}

/** The command as the CLI's registry spells it, never as it was typed. */
export function countedCommand(argv: readonly string[]): string {
	const [name, sub] = extractInstanceFlag([...argv]).rest;
	const spec = cliCommandSpecs().find((each) => each.name === name);
	if (!spec) return "unknown";
	return sub !== undefined && spec.subcommands.includes(sub) ? `${name} ${sub}` : spec.name;
}

/** `write` puts the reminder on stderr; null where a person reads it. */
export function recordExit(argv: readonly string[], code: number, env: NodeJS.ProcessEnv = process.env, write: ((text: string) => void) | null = process.stderr.isTTY ? null : (text) => void writeSync(2, text)): void {
	try {
		if (NOT_FAILURES.has(code)) return;
		const command = countedCommand(argv);
		if (command.startsWith("__")) return;
		const family = ventAgentFamily(env);
		countCliExit(command, code, family);
		const text = write && REMINDED.has(code) && !NEVER_REMINDED.has(command.split(" ")[0]) ? reminder(command, cliKey(command, code, family), env) : null;
		if (text) {
			countAddedText("vent-reminder", text.length, false);
			write?.(`${text}\n`);
		}
		flushFailureCounts();
	} catch {
		// The command's own exit code stands, whatever happens here.
	}
}

function reminder(command: string, key: string, env: NodeJS.ProcessEnv): string | null {
	if (!env.DEV3_TASK_ID || env[VENT_REMINDER_ENV] === "off") return null;
	const chat = env.DEV3_CHAT_ID || env.CLAUDE_CODE_SESSION_ID || env.CODEX_THREAD_ID || `${env.DEV3_TASK_ID} ${selfPaneId(env) ?? ""}`;
	return ventReminder(ventKindOf(key) as string, [command.includes(" ") ? command : `dev3 ${command}`], chat);
}
