import { encodeAgentHandle, chatAgentHandle } from "./agent-handle";
import type { AgentMessageOrigin } from "./agent-message-log";
import { replyReminderDeliveryTime, replyReminderRecipientRef } from "./reply-reminder";
import type { ScheduledMessage } from "./types";

const PREVIEW_CHARS = 160;

/** One pending scheduled message as `dev3 message --list [--json]` shows it. Additive only. */
export interface ScheduledMessageListing {
	kind: "scheduled-message";
	id: string;
	/** ISO instant, UTC. */
	at: string;
	subject: string | null;
	target: "agent" | "pane";
	/** The sending task's seq, or null when no other task sent it. */
	fromSeq: number | null;
	fromTaskId: string | null;
	/** What was recorded about who queued it; null means nothing was, which is not "the user". */
	origin: AgentMessageOrigin | null;
	/** Start of the body — the full text can be large and is not needed to pick one. */
	preview: string;
}

/** One pending reply reminder of the listed task (`--remind-me-in`), whoever it waits for. */
export interface ReplyReminderListing {
	kind: "reply-reminder";
	id: string;
	/** `counting`: due at {@link at}. `not-started`: the scheduled message it follows was not delivered yet. */
	state: "counting" | "not-started";
	/** The exact deadline, an ISO instant in UTC; null until it is counting. */
	at: string | null;
	/** When dev3 delivers it: {@link at} rounded up to the shared five-minute mark. */
	deliveredAt: string | null;
	delayMs: number;
	recipient: {
		/** As `<seq:N>`, plus the variant or the addressed agent. */
		ref: string;
		taskId: string;
		projectId: string;
		seq: number;
		variantIndex: number | null;
		/** Set when the message was addressed with `--agent`. */
		agentHandle: string | null;
	};
	/** The original message's subject. */
	subject: string;
	sentAt: string | null;
	/** The scheduled message whose delivery starts it. */
	startsWithMessageId: string | null;
	/** The private note, shown to the agent that wrote it and to nobody else. */
	note: string | null;
	/** A note exists, whether or not it is shown. */
	hasNote: boolean;
}

export function toScheduledMessageListing(messages: ScheduledMessage[]): ScheduledMessageListing[] {
	return messages
		.filter((m) => !m.replyReminder)
		.sort((a, b) => a.at.localeCompare(b.at))
		.map((m) => {
			const flat = m.text.replace(/\s+/g, " ").trim();
			return {
				kind: "scheduled-message",
				id: m.id,
				at: m.at,
				subject: m.subject ?? null,
				target: m.target?.kind === "pane" ? "pane" : "agent",
				fromSeq: m.source?.seq ?? null,
				fromTaskId: m.source?.taskId ?? null,
				origin: m.origin ?? null,
				preview: flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat,
			};
		});
}

export function toReplyReminderListing(
	messages: ScheduledMessage[],
	viewer: { projectId: string; /** Reminders whose note the viewer wrote. */ notes: ReadonlySet<string> },
): { reminders: ReplyReminderListing[]; reminderCount: number } {
	const reminders = messages
		.flatMap((m) => (m.replyReminder ? [{ id: m.id, at: m.at, reminder: m.replyReminder }] : []))
		.sort((a, b) => a.at.localeCompare(b.at))
		.map(({ id, at, reminder }): ReplyReminderListing => {
			const { recipient } = reminder;
			const waiting = !!reminder.awaitingMessageId;
			const handle = recipient.agent ? encodeAgentHandle(recipient.agent) : recipient.chatId ? chatAgentHandle(recipient.chatId) : null;
			return {
				kind: "reply-reminder",
				id,
				state: waiting ? "not-started" : "counting",
				at: waiting ? null : at,
				deliveredAt: waiting ? null : new Date(replyReminderDeliveryTime(new Date(at).getTime())).toISOString(),
				delayMs: reminder.delayMs,
				recipient: {
					ref: replyReminderRecipientRef(recipient, viewer.projectId),
					taskId: recipient.taskId,
					projectId: recipient.projectId,
					seq: recipient.seq,
					variantIndex: recipient.variantIndex ?? null,
					agentHandle: recipient.addressed ? handle : null,
				},
				subject: reminder.subject,
				sentAt: reminder.sentAt ?? null,
				startsWithMessageId: reminder.awaitingMessageId ?? null,
				note: viewer.notes.has(id) ? reminder.note ?? null : null,
				hasNote: !!reminder.note,
			};
		});
	return { reminders, reminderCount: reminders.length };
}
