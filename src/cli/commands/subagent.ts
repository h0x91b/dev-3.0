import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CLI_EXIT_CODE_SUBAGENT_PROPOSAL_REFUSED } from "../../shared/cli-exit-codes";
import { KIND_PROPOSAL_REFUSED_PREFIX } from "../../shared/harness-subagent-kinds";
import type { ParsedArgs } from "../args";
import type { CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { exitError, exitUsage } from "../output";
import { senderAgentParams } from "../sender-agent";
import { sendRequest } from "../socket-client";
import { flagValue, isUnknownMethod, withBooleanFlags } from "./spaces";

const USAGE = 'Usage: dev3 subagent propose --name "<name>" --when "<one sentence>" [--access read|images|write] [--instructions "..." | --instructions-file <path>] [--this-project]';

function instructionsOf(args: ParsedArgs): string {
	const path = flagValue(args, "instructions-file");
	const text = flagValue(args, "instructions");
	if (path === undefined) return text ?? "";
	if (text !== undefined) exitUsage(`Give --instructions or --instructions-file, not both\n${USAGE}`);
	const file = resolve(path);
	if (!existsSync(file)) exitUsage(`--instructions-file: cannot read ${file}`);
	return readFileSync(file, "utf8");
}

async function propose(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	args = withBooleanFlags(args, ["this-project"]);
	rejectUnknownFlags(args, ["name", "when", "access", "instructions", "instructions-file", "this-project"]);
	const name = flagValue(args, "name");
	const when = flagValue(args, "when");
	const access = flagValue(args, "access");
	if (!name || !when || args.positional.length) exitUsage(USAGE);
	const resp = await sendRequest(socketPath, "subagentKind.propose", {
		name,
		when,
		...(access ? { access } : {}),
		instructions: instructionsOf(args),
		...("this-project" in args.flags ? { thisProject: true } : {}),
		...(context?.taskId ? { sourceTaskId: context.taskId } : {}),
		...(process.env.DEV3_SUBAGENT ? { sourceSubagent: true } : {}),
		...senderAgentParams(context),
	});
	if (!resp.ok) {
		const error = resp.error || "Failed to show the proposal";
		if (error.startsWith(KIND_PROPOSAL_REFUSED_PREFIX)) exitError(error.slice(KIND_PROPOSAL_REFUSED_PREFIX.length), undefined, CLI_EXIT_CODE_SUBAGENT_PROPOSAL_REFUSED);
		if (isUnknownMethod(resp)) exitError(error, "The running dev3 app is older than this CLI. Update or restart the app, then retry.");
		exitError(error);
	}
	const shown = resp.data as { name: string };
	process.stdout.write(`The user now sees a card with "${shown.name}". Nothing is saved yet: they add it, change it first or turn it down. You are not told which; once added, it is in your list of the user's subagents.\n`);
}

export async function handleSubagent(subcommand: string | undefined, args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	if (subcommand === "propose") return propose(args, socketPath, context);
	exitUsage(subcommand ? `Unknown subcommand: subagent ${subcommand}\n${USAGE}` : USAGE);
}
