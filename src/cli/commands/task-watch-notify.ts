import type { ParsedArgs } from "../args";
import { exitError, exitUsage } from "../output";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { sendRequest } from "../socket-client";
import { OWN_AGENT_FULL_NAME } from "../../shared/own-agent-name";

export const WATCH_NOTIFY_USAGE = "Usage: dev3 task watch notify on|off|status [--task <id>] [--project <id>] [--json]";

interface NotifyStatus {
	seq: number;
	enabled: boolean;
	since: string | null;
	running: boolean;
	parent: string;
	lastDeliveryAt: string | null;
	delivered: number;
	blocked: string | null;
	pending: number;
	nextDueAt: string | null;
	lastError: string | null;
}

/** Said every time notices are turned on: each one costs the coordinator a model turn. */
export const NOTIFY_COST_WARNING =
	`Heads-up: a notice to an idle coordinator starts a turn, which uses model tokens; a running turn of ${OWN_AGENT_FULL_NAME.en}, takes it at its next step. dev3 sends one per new event, at most one a minute, and never on a timer alone.`;

const PARENT_STATE: Record<string, string> = {
	receivable: "can be told now",
	busy: "in the middle of a turn, notices wait for its end",
	"waiting-on-user": "waiting on the user, notices wait",
	hibernated: "hibernated, notices wait (nothing wakes it)",
	"no-live-agent": "no live agent, notices wait (nothing launches one)",
	closed: "closed",
	"not-coordinator": "not a coordinator, notices off",
	unknown: "state unknown, notices wait",
};

export function formatNotifyStatus(status: NotifyStatus): string {
	if (!status.enabled) return `Task Watch notices are off for <seq:${status.seq}>. Turn on: dev3 task watch notify on\n`;
	const lines = [`Task Watch notices are on for <seq:${status.seq}> since ${status.since ?? "unknown"}; this task ${PARENT_STATE[status.parent] ?? status.parent}.`];
	if (!status.running) lines.push("The wake engine is not running in this app yet; nothing is sent until it is.");
	lines.push(`Delivered events: ${status.delivered}${status.lastDeliveryAt ? `, last at ${status.lastDeliveryAt}` : ""}.`);
	if (status.pending > 0 && status.blocked) lines.push(`${status.pending} waiting (${status.blocked}).`);
	if (status.nextDueAt) lines.push(`Next look at ${status.nextDueAt}.`);
	if (status.lastError) lines.push(`Last attempt not delivered: ${status.lastError}`);
	return `${lines.join("\n")}\n`;
}

/**
 * `dev3 task watch notify on|off|status` — whether dev3 tells this coordinator, once per
 * event, when a task it watches needs it. Default off. Turning it on changes no task.
 */
export async function handleWatchNotify(args: ParsedArgs, socketPath: string, context: CliContext | null): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project", "json"]);
	const verbs = args.positional.filter((word) => word !== "watch" && word !== "notify");
	if (verbs.length > 1) exitUsage(WATCH_NOTIFY_USAGE);
	const verb = verbs[0] ?? "status";
	if (verb !== "on" && verb !== "off" && verb !== "status") exitUsage(`Unknown notify action "${verb}".\n${WATCH_NOTIFY_USAGE}`);
	const rawTaskId = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTaskId) exitUsage("No task in context. Run inside a worktree or pass --task <id>.");
	const params: Record<string, unknown> = { taskId: expandShortId(rawTaskId, context) };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	const resp = verb === "status"
		? await sendRequest(socketPath, "taskWatch.notify.get", params)
		: await sendRequest(socketPath, "taskWatch.notify.set", { ...params, enabled: verb === "on" });
	if (!resp.ok) exitError(resp.error || "Failed to reach the app");
	const status = resp.data as NotifyStatus;
	if (args.flags.json !== undefined) {
		process.stdout.write(`${JSON.stringify(status)}\n`);
		return;
	}
	if (verb === "on") process.stdout.write(`${NOTIFY_COST_WARNING}\n`);
	process.stdout.write(formatNotifyStatus(status));
}

/** Spread into `TASK_WATCH_SUBCOMMANDS` (<seq:3102>'s router). */
export const WATCH_NOTIFY_SUBCOMMANDS: Record<string, (args: ParsedArgs, socketPath: string, context: CliContext | null) => Promise<void>> = {
	notify: handleWatchNotify,
};

export const WATCH_NOTIFY_HELP_LINES = [
	"notify on|off|status   Whether dev3 tells THIS coordinator, once per event, when a watched task needs it:",
	"                     its agent exited or failed to launch while In Progress, it is in review without a",
	"                     report to you, its PR merged while it stays open, or a next check you set is due.",
	"                     Default off. Each notice starts one turn of your agent (model usage); at most one a",
	"                     minute, never on a timer alone, never to a hibernated or questioning coordinator.",
];
