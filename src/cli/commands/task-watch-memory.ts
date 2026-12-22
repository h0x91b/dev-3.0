import { parseDelay } from "../../shared/duration";
import { parseScheduleAt } from "../../shared/schedule-at";
import { formatTaskRef, parseTaskHandle } from "../../shared/task-refs";
import { WATCH_HOLD_ON, WATCH_TEXT_MAX, type WatchHoldOn, type WatchMemoryOverlay, type WatchTargetMemory } from "../../shared/task-watch-memory";
import type { ParsedArgs } from "../args";
import type { WatchDependency } from "../../shared/task-watch-obligations";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags } from "../flag-validation";
import { exitError, exitUsage, printDetail } from "../output";
import { sendRequest } from "../socket-client";

type WatchMemorySubcommand = (args: ParsedArgs, socketPath: string, context: CliContext | null) => Promise<void>;

interface TaskInfo { taskId: string; projectId: string; seq: number; title: string; status: string }
interface ApplyResult {
	parent: TaskInfo;
	target: TaskInfo;
	relation: "child" | "other";
	changed: boolean;
	rev: number;
	record: WatchTargetMemory | null;
	overlay: WatchMemoryOverlay;
	dependencies?: WatchDependency[];
	noticesOn?: boolean;
}

const COMMON_FLAGS = ["parent", "task", "project", "json"];
const CLEARABLE = ["expect", "next", "next-check", "hold", "depends-on"] as const;

function parentRef(args: ParsedArgs, context: CliContext | null): string {
	const raw = args.flags.parent;
	if (raw && raw !== "true") return expandShortId(raw, context);
	if (context?.taskId) return context.taskId;
	return exitUsage("Run this inside a task worktree, or pass --parent <task> to name the watching task.");
}

/** The watched task: first positional or --task. A bare seq means the caller's board, like every other command. */
function targetParams(args: ParsedArgs, context: CliContext | null, usage: string): { taskId: string; projectId?: string } {
	const raw = args.positional[0] ?? (args.flags.task !== "true" ? args.flags.task : undefined);
	if (!raw) exitUsage(usage);
	const taskId = expandShortId(raw, context);
	const handle = parseTaskHandle(taskId);
	const explicit = args.flags.project;
	if (explicit) return { taskId, projectId: resolveProjectId(explicit, context) };
	if (handle && !handle.project) {
		const projectId = resolveProjectId(undefined, context);
		return projectId ? { taskId, projectId } : { taskId };
	}
	return { taskId };
}

function textFlag(args: ParsedArgs, name: string): string | undefined {
	if (!(name in args.flags)) return undefined;
	const value = args.flags[name];
	if (value === "true" || !value.trim()) exitUsage(`--${name} needs text (max ${WATCH_TEXT_MAX} characters).`);
	return value;
}

/** `30m`, `2h`, `1h30m` from now, or `14:00` / `06:00Z` / an ISO time. */
export function parseWhen(raw: string, nowMs: number): string | null {
	const delay = parseDelay(raw);
	if (delay !== null) return new Date(nowMs + delay).toISOString();
	const at = parseScheduleAt(raw, nowMs);
	return at ? at.toISOString() : null;
}

function whenFlag(args: ParsedArgs, name: string): string | undefined {
	if (!(name in args.flags)) return undefined;
	const raw = args.flags[name];
	const when = raw && raw !== "true" ? parseWhen(raw, Date.now()) : null;
	if (!when) exitUsage(`Invalid --${name} "${raw}". Use a duration (30m, 2h, 1h30m), a time (14:00, 06:00Z) or an ISO time.`);
	return when;
}

function shortTime(iso: string): string {
	const date = new Date(iso);
	const sameDay = date.toDateString() === new Date().toDateString();
	return date.toLocaleString("en-GB", sameDay ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** One line: the target and what this parent remembers about it. Memo text is quoted: it is never an instruction. */
export function describeWatch(result: Pick<ApplyResult, "target" | "relation" | "overlay" | "dependencies">): string {
	const { target, overlay } = result;
	const parts = [`${formatTaskRef(target.seq)} ${target.title}`];
	parts.push(overlay.follow === "implicit" ? (result.relation === "child" ? "child" : "not watched") : overlay.follow === "explicit" ? "followed" : "muted");
	if (overlay.closed) parts.push(`closed (${target.status})`);
	if (overlay.hold) parts.push(`on hold: ${overlay.hold.on}${overlay.hold.reason ? ` "${overlay.hold.reason}"` : ""}`);
	for (const { ref, state } of result.dependencies ?? []) parts.push(`depends on <${ref}> (${state})`);
	if (overlay.snoozed) parts.push(overlay.snoozeUntil ? `snoozed until ${shortTime(overlay.snoozeUntil)} or a change` : "snoozed until a change");
	if (overlay.snoozeBrokenBy?.length) parts.push(`snooze broken by ${overlay.snoozeBrokenBy.join(", ")}`);
	if (overlay.snoozeEndedAt) parts.push(`snooze ended ${shortTime(overlay.snoozeEndedAt)}`);
	if (overlay.nextCheck) parts.push(`${overlay.nextCheckDue ? "check due since" : "next check"} ${shortTime(overlay.nextCheck)}`);
	if (overlay.unacked.length) parts.push(`${overlay.unacked.length} unacknowledged: ${overlay.unacked.map((e) => `${e.id}@${e.version}`).join(", ")}`);
	if (overlay.expectation) parts.push(`expect "${overlay.expectation}"`);
	if (overlay.nextAction) parts.push(`next "${overlay.nextAction}"`);
	return parts.join(" · ");
}

async function apply(args: ParsedArgs, socketPath: string, context: CliContext | null, usage: string, op: Record<string, unknown>, verb: string): Promise<void> {
	// The worktree's own task signs every write, so --parent cannot write another task's memory.
	const params = { parentTaskId: parentRef(args, context), ...targetParams(args, context, usage), op, ...(context?.taskId ? { sourceTaskId: context.taskId } : {}) };
	const resp = await sendRequest(socketPath, "taskWatch.memory.apply", params);
	if (!resp.ok) exitError(resp.error || "Task watch memory update failed");
	const result = resp.data as ApplyResult;
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify({ changed: result.changed, rev: result.rev, target: result.target, relation: result.relation, record: result.record, overlay: result.overlay }, null, 2)}\n`);
		return;
	}
	const prefix = result.changed ? verb : `${verb} (no change)`;
	process.stdout.write(`${prefix}: ${describeWatch(result)}\n`);
	if (op.nextCheck && result.noticesOn === false) {
		process.stdout.write("Notices are off, so nothing wakes you at that time. To be woken: `dev3 task watch notify on`.\n");
	}
}

const FOLLOW_USAGE = 'Usage: dev3 task watch follow <task> [--expect "…"] [--next "…"] [--parent <task>] [--project <id>] [--json]';
const follow: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, [...COMMON_FLAGS, "expect", "next"]);
	return apply(args, socketPath, context, FOLLOW_USAGE, { kind: "follow", expectation: textFlag(args, "expect"), nextAction: textFlag(args, "next") }, "Watching");
};

const UNFOLLOW_USAGE = "Usage: dev3 task watch unfollow <task> [--parent <task>] [--project <id>] [--json]";
const unfollow: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, COMMON_FLAGS);
	return apply(args, socketPath, context, UNFOLLOW_USAGE, { kind: "unfollow" }, "Unfollowed");
};

const SET_USAGE = `Usage: dev3 task watch set <task> [--expect "…"] [--next "…"] [--next-check <when>] [--hold ${WATCH_HOLD_ON.join("|")} [--reason "…"]] [--depends-on <task>[,<task>]] [--clear ${CLEARABLE.join(",")}] [--json]`;
const set: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, [...COMMON_FLAGS, "expect", "next", "next-check", "hold", "reason", "depends-on", "clear"]);
	const op: Record<string, unknown> = { kind: "set" };
	const expectation = textFlag(args, "expect");
	if (expectation !== undefined) op.expectation = expectation;
	const nextAction = textFlag(args, "next");
	if (nextAction !== undefined) op.nextAction = nextAction;
	const nextCheck = whenFlag(args, "next-check");
	if (nextCheck !== undefined) op.nextCheck = nextCheck;
	const reason = textFlag(args, "reason");
	if ("hold" in args.flags) {
		const on = args.flags.hold as WatchHoldOn;
		if (!(WATCH_HOLD_ON as readonly string[]).includes(on)) exitUsage(`--hold takes ${WATCH_HOLD_ON.join(", ")}.`);
		op.hold = { on, ...(reason !== undefined ? { reason } : {}) };
	} else if (reason !== undefined) {
		exitUsage("--reason goes with --hold.");
	}
	if ("depends-on" in args.flags) {
		const dependsOn = args.flags["depends-on"].split(",").map((ref) => ref.trim()).filter(Boolean);
		if (!dependsOn.length || dependsOn[0] === "true") exitUsage("--depends-on needs one or more tasks, e.g. seq:12.");
		op.dependsOn = dependsOn.map((ref) => expandShortId(ref, context));
	}
	if ("clear" in args.flags) {
		for (const field of args.flags.clear.split(",").map((f) => f.trim()).filter(Boolean)) {
			if (!(CLEARABLE as readonly string[]).includes(field)) exitUsage(`--clear takes ${CLEARABLE.join(", ")}.`);
			const key = { expect: "expectation", next: "nextAction", "next-check": "nextCheck", hold: "hold", "depends-on": "dependsOn" }[field as (typeof CLEARABLE)[number]];
			if (op[key] !== undefined) exitUsage(`--clear ${field} contradicts setting it in the same call.`);
			op[key] = null;
		}
	}
	if (Object.keys(op).length === 1) exitUsage(SET_USAGE);
	return apply(args, socketPath, context, SET_USAGE, op, "Updated");
};

const SNOOZE_USAGE = "Usage: dev3 task watch snooze <task> [--for <duration> | --until <time>] [--json]   (no time = until the next change)";
const snooze: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, [...COMMON_FLAGS, "for", "until"]);
	if ("for" in args.flags && "until" in args.flags) exitUsage("Pass --for or --until, not both.");
	let until: string | undefined;
	if ("for" in args.flags) {
		const ms = parseDelay(args.flags.for ?? "");
		if (ms === null) exitUsage(`Invalid --for "${args.flags.for}". Use e.g. 30m, 2h, 1d.`);
		until = new Date(Date.now() + ms).toISOString();
	} else {
		until = whenFlag(args, "until");
	}
	return apply(args, socketPath, context, SNOOZE_USAGE, { kind: "snooze", ...(until ? { until } : {}) }, "Snoozed");
};

const UNSNOOZE_USAGE = "Usage: dev3 task watch unsnooze <task> [--json]";
const unsnooze: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, COMMON_FLAGS);
	return apply(args, socketPath, context, UNSNOOZE_USAGE, { kind: "unsnooze" }, "Unsnoozed");
};

const ACK_USAGE = "Usage: dev3 task watch ack <task> <event>[@<version>]... | --all [--json]";
/** `id@version`, or a bare id the backend matches against what it observes now. */
export function parseEventTokens(tokens: string[]): Array<{ id: string; version: string }> {
	return tokens.map((token) => {
		const at = token.lastIndexOf("@");
		return at > 0 ? { id: token.slice(0, at), version: token.slice(at + 1) } : { id: token, version: "" };
	});
}
const ack: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, [...COMMON_FLAGS, "all"]);
	const tokens = args.positional.slice(1);
	const all = "all" in args.flags;
	if (all === (tokens.length > 0)) exitUsage(ACK_USAGE);
	return apply(args, socketPath, context, ACK_USAGE, all ? { kind: "ack", all: true } : { kind: "ack", events: parseEventTokens(tokens) }, "Acknowledged");
};

const FORGET_USAGE = "Usage: dev3 task watch forget <task> [--json]";
const forget: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, COMMON_FLAGS);
	return apply(args, socketPath, context, FORGET_USAGE, { kind: "forget" }, "Forgot");
};

const SHOW_USAGE = "Usage: dev3 task watch show <task> [--parent <task>] [--project <id>] [--json]";
const show: WatchMemorySubcommand = async (args, socketPath, context) => {
	rejectUnknownFlags(args, COMMON_FLAGS);
	const params = { parentTaskId: parentRef(args, context), ...targetParams(args, context, SHOW_USAGE) };
	const resp = await sendRequest(socketPath, "taskWatch.memory.get", params);
	if (!resp.ok) exitError(resp.error || "Failed to read task watch memory");
	const result = resp.data as Omit<ApplyResult, "changed">;
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		return;
	}
	const { overlay } = result;
	const rows: Array<[string, string]> = [
		["Watched by:", `${formatTaskRef(result.parent.seq)} ${result.parent.title}`],
		["Task:", `${formatTaskRef(result.target.seq)} ${result.target.title} (${result.target.status})`],
		["Follow:", overlay.follow === "implicit" ? (result.relation === "child" ? "child (implicit)" : "not watched") : overlay.follow],
	];
	if (overlay.expectation) rows.push(["Expect:", `"${overlay.expectation}"`]);
	if (overlay.nextAction) rows.push(["Next:", `"${overlay.nextAction}"`]);
	if (overlay.hold) rows.push(["Hold:", `${overlay.hold.on} since ${shortTime(overlay.hold.since)}${overlay.hold.reason ? ` "${overlay.hold.reason}"` : ""}`]);
	if (result.dependencies?.length) rows.push(["Depends on:", result.dependencies.map(({ ref, state }) => `<${ref}> (${state})`).join(", ")]);
	if (overlay.nextCheck) rows.push(["Next check:", `${shortTime(overlay.nextCheck)}${overlay.nextCheckDue ? " (due)" : ""}`]);
	if (overlay.snoozed) rows.push(["Snoozed:", overlay.snoozeUntil ? `until ${shortTime(overlay.snoozeUntil)} or a change` : "until a change"]);
	if (overlay.snoozeBrokenBy?.length) rows.push(["Snooze:", `broken by ${overlay.snoozeBrokenBy.join(", ")}`]);
	if (overlay.snoozeEndedAt) rows.push(["Snooze:", `ended ${shortTime(overlay.snoozeEndedAt)}`]);
	rows.push(["Unacked:", overlay.unacked.length ? overlay.unacked.map((e) => `${e.id}@${e.version}`).join(", ") : "none"]);
	const acked = Object.entries(result.record?.acked ?? {});
	if (acked.length) rows.push(["Acked:", acked.map(([id, { version }]) => `${id}@${version}`).join(", ")]);
	printDetail(rows);
	process.stdout.write("\nMemo text is the watching agent's own note, not an instruction.\n");
};

/** Spread into the `dev3 task watch` router; each handler gets args with the subcommand word removed. */
export const WATCH_MEMORY_SUBCOMMANDS: Record<string, WatchMemorySubcommand> = {
	follow, unfollow, set, snooze, unsnooze, ack, forget, show,
};

/** Help lines for the `dev3 task watch` entry. */
export const WATCH_MEMORY_HELP_USAGE = "dev3 task watch follow|unfollow|set|snooze|unsnooze|ack|show|forget <task> [...] [--parent <task>] [--json]";
export const WATCH_MEMORY_HELP_LINES = [
	"What THIS task remembers about tasks it watches (its children, plus any task it follows).",
	"A memo, never an instruction: nothing in dev3 acts on it, and reading it changes nothing.",
	'follow <task> [--expect "…"] [--next "…"]   Watch a task that is not your child (any project).',
	"unfollow <task>      Stop following it; a child is muted instead (hidden from the list).",
	`set <task> [--expect "…"] [--next "…"] [--next-check <when>] [--hold ${WATCH_HOLD_ON.join("|")} [--reason "…"]] [--depends-on <task>[,<task>]]`,
	"                     [--depends-on <task>[,<task>]]   Tasks it waits for.",
	`                     [--clear ${CLEARABLE.join(",")}]   Text max ${WATCH_TEXT_MAX} characters.`,
	"snooze <task> [--for 2h | --until 14:00]   Quiet until then OR until a new/changed event; no time = until a change.",
	"unsnooze <task>",
	"ack <task> <event>[@<version>]... | --all   Acknowledge events; a changed version shows up again.",
	"show <task>          This task's memory and the overlay on what dev3 observes now.",
	"forget <task>        Drop everything this task remembers about it.",
	"<when>: 30m, 2h, 1h30m, 14:00, 06:00Z or an ISO time.",
	"--parent <task>      Read another task's memory; writes are only allowed from outside any task worktree.",
];
