import { sendRequest } from "../socket-client";
import { senderAgentParams } from "../sender-agent";
import { formatTaskRef } from "../../shared/task-refs";
import { formatCountdown } from "../../shared/duration";
import { exitError, exitUsage, printTable } from "../output";
import type { ParsedArgs } from "../args";
import { expandShortId, resolveProjectId, type CliContext } from "../context";
import { rejectUnknownFlags, rejectWordsWith } from "../flag-validation";
import { describeScheduledTime } from "../../shared/schedule-at";
import { replyReminderDeliveryTime } from "../../shared/reply-reminder";
import type { ReplyReminderListing, ScheduledMessageListing } from "../../shared/scheduled-message-listing";

/** `--list` or `--cancel` present: the queue verbs, which take no message text. */
export function isScheduledQueueCommand(args: ParsedArgs): boolean {
	return "list" in args.flags || "cancel" in args.flags;
}

/**
 * `dev3 message --list [--json]` and `dev3 message --cancel <id>`. Both act on
 * the TARGET task's queue — the worktree's own task unless `--task` names
 * another — because that is where a scheduled message waits until it fires.
 * A reply reminder waits on the task that SET it, so listing your own task shows all of
 * yours, whoever they wait for.
 */
export async function handleScheduledQueue(
	args: ParsedArgs,
	socketPath: string,
	context: CliContext | null,
	nowMs: number = Date.now(),
): Promise<void> {
	rejectUnknownFlags(args, ["task", "task-id", "project", "variant", "list", "cancel", "json"]);
	rejectWordsWith(args, "list");
	const listing = "list" in args.flags;
	const cancel = args.flags.cancel;
	if (listing && cancel !== undefined) exitUsage("Use either --list or --cancel <id>, not both.");
	if (!listing && (cancel === "true" || !cancel?.trim())) {
		exitUsage("--cancel needs the message id (8-char prefix works). Find it with: dev3 message --list");
	}
	if (listing && args.flags.list !== "true") {
		exitUsage(`--list takes no value (got "${args.flags.list}"). Target another task with --task <id>.`);
	}

	const rawTaskId = args.flags.task || args.flags["task-id"] || context?.taskId;
	if (!rawTaskId) exitUsage("No task in context. Run inside a worktree or pass --task <id>.");
	const params: Record<string, unknown> = { taskId: expandShortId(rawTaskId, context) };
	const projectId = resolveProjectId(args.flags.project, context);
	if (projectId) params.projectId = projectId;
	// Who asks: a private note is shown to its own agent only, a reminder is cancelled by its own task only.
	if (context?.taskId) Object.assign(params, { sourceTaskId: context.taskId }, senderAgentParams(context));
	if (args.flags.variant !== undefined) {
		if (!/^\d+$/.test(args.flags.variant)) exitUsage("--variant needs an index, e.g. --variant 1.");
		params.variantIndex = Number(args.flags.variant);
	}

	if (!listing) {
		params.messageId = cancel!.trim();
		const resp = await sendRequest(socketPath, "message.scheduled.cancel", params);
		if (!resp.ok) exitError(resp.error || "Failed to cancel the scheduled message");
		const data = resp.data as { taskId: string; cancelled: ScheduledMessageListing | ReplyReminderListing };
		if (data.cancelled.kind === "reply-reminder") {
			process.stdout.write(`Cancelled reply reminder ${data.cancelled.id.slice(0, 8)} for ${data.cancelled.recipient.ref}. You will not be reminded about that message.\n`);
			return;
		}
		process.stdout.write(
			`Cancelled scheduled message ${data.cancelled.id.slice(0, 8)} on task ${data.taskId.slice(0, 8)} ` +
				`(was due ${describeScheduledTime(new Date(data.cancelled.at), nowMs)}). It will not be delivered.\n`,
		);
		return;
	}

	const resp = await sendRequest(socketPath, "message.scheduled.list", params);
	if (!resp.ok) exitError(resp.error || "Failed to list scheduled messages");
	const data = resp.data as { taskId: string; seq: number; messages: ScheduledMessageListing[]; reminders?: ReplyReminderListing[] };
	const reminders = data.reminders ?? [];
	if ("json" in args.flags) {
		process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
		return;
	}
	const where = `task ${data.taskId.slice(0, 8)} (${formatTaskRef(data.seq)})`;
	if (data.messages.length === 0) {
		process.stdout.write(`No scheduled messages pending on ${where}.\n`);
	} else {
		process.stdout.write(`Scheduled messages for ${where}: ${data.messages.length}\n`);
		printTable(
			["ID", "DUE", "FROM", "SUBJECT"],
			data.messages.map((m) => [m.id.slice(0, 8), describeScheduledTime(new Date(m.at), nowMs), describeAuthor(m), m.subject ?? m.preview]),
		);
	}
	if (reminders.length > 0) {
		process.stdout.write(`\nReply reminders set by ${where}: ${reminders.length}\n`);
		printTable(
			["ID", "DEADLINE", "DELIVERED AT", "WAITING FOR", "SUBJECT", "PRIVATE NOTE"],
			reminders.map((r) => [
				r.id.slice(0, 8),
				r.at === null ? `${formatCountdown(r.delayMs)} after message ${r.startsWithMessageId?.slice(0, 8)} is sent` : describeScheduledTime(new Date(r.at), nowMs),
				r.at === null ? "-" : describeScheduledTime(new Date(replyReminderDeliveryTime(new Date(r.at).getTime())), nowMs),
				r.recipient.ref,
				r.subject,
				r.note?.replace(/\s+/g, " ") ?? (r.hasNote ? "(hidden: another agent's)" : "-"),
			]),
		);
	}
	if (data.messages.length + reminders.length === 0) return;
	process.stdout.write(`Cancel one with: dev3 message --cancel <id>${args.flags.task ? ` --task ${args.flags.task}` : ""}\n`);
}

/** Only what was recorded: an unrecorded author is never presented as the user. */
function describeAuthor(message: ScheduledMessageListing): string {
	if (message.fromSeq !== null) return `seq:${message.fromSeq}`;
	return message.origin === "user" ? "user" : message.origin === "dev3" ? "dev3" : "not recorded";
}
