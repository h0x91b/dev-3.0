import { sendRequest } from "../socket-client";
import { exitError, exitUsage } from "../output";
import type { ParsedArgs } from "../args";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { formatWatchSnapshot, type TaskWatchSnapshot } from "../../shared/task-watch";
import { countObligations, formatObligationCounts } from "../../shared/task-watch-obligations";
import { WATCH_MEMORY_SUBCOMMANDS } from "./task-watch-memory";
import { WATCH_NOTIFY_SUBCOMMANDS } from "./task-watch-notify";

export type TaskWatchSubcommand = (args: ParsedArgs, socketPath: string, context: CliContext | null) => Promise<void>;

const LIST_USAGE = "Usage: dev3 task watch list [--parent <id|seq:N>] [--project <id>] [--all] [--limit <N>] [--json]";
/** Quiet items shown before the list folds the rest into one line; actionable ones are never folded. */
export const TASK_WATCH_DEFAULT_LIMIT = 20;

/**
 * `dev3 task watch list`: what needs the parent's attention among the tasks it created,
 * actionable first. Read-only; the parent is the current task unless --parent names one.
 */
async function listWatched(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["parent", "project", "all", "limit", "json"]);
	if (args.positional.length > 0) exitUsage(`Unexpected argument: ${args.positional[0]}\n${LIST_USAGE}`);
	const rawParent = args.flags.parent?.trim() || context?.taskId;
	if (!rawParent || rawParent === "true") {
		exitUsage(`No task in context — pass --parent <id|seq:N>.\n${LIST_USAGE}`);
		return;
	}
	let limit = TASK_WATCH_DEFAULT_LIMIT;
	if (args.flags.limit !== undefined) {
		limit = Number(args.flags.limit);
		if (!Number.isInteger(limit) || limit < 0) exitUsage(`--limit must be a whole number (0 = no limit).\n${LIST_USAGE}`);
	}
	const params: Record<string, unknown> = { parentTaskId: expandShortId(rawParent, context), includeClosed: "all" in args.flags };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;

	const resp = await sendRequest(socketPath, "taskWatch.snapshot", params);
	if (!resp.ok) exitError(resp.error || "Failed to read the watch snapshot");
	const snapshot = resp.data as TaskWatchSnapshot;
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify(snapshot, null, 2)}\n`);
		return;
	}
	process.stdout.write(`${formatWatchSnapshot(snapshot, { limit })}\n`);
	const counts = countObligations(snapshot.items, Date.parse(snapshot.observedAt));
	if (counts.open + counts.snoozed > 0) process.stdout.write(`  outstanding, acknowledged or not: ${formatObligationCounts(counts)}\n`);
}

/** Every `dev3 task watch <sub>`; other lanes spread their subcommands into this map. */
export const TASK_WATCH_SUBCOMMANDS: Record<string, TaskWatchSubcommand> = {
	list: listWatched,
	...WATCH_MEMORY_SUBCOMMANDS,
	...WATCH_NOTIFY_SUBCOMMANDS,
};

export async function handleTaskWatch(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	const [sub, ...rest] = args.positional;
	const run = TASK_WATCH_SUBCOMMANDS[sub ?? "list"];
	if (!run) {
		exitUsage(`Unknown subcommand: task watch ${sub}\nAvailable: ${Object.keys(TASK_WATCH_SUBCOMMANDS).map((name) => `task watch ${name}`).join(", ")}`);
		return;
	}
	return run({ ...args, positional: rest }, socketPath, context);
}
