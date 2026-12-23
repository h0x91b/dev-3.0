/**
 * `dev3 message --remind-me-in <duration|never>`: one reminder to the SENDER when the
 * recipient agent has not delivered its final reply (`--resolve <id>`) by the deadline. The
 * wording, the request shape and its validation, shared by the CLI and the app.
 * Why: decisions/2026/12/22/reply-reminders-live-on-the-sender.md and
 * decisions/2026/12/23/reply-reminders-end-by-explicit-resolution.md.
 */

import { formatCountdown, parseDelay } from "./duration";
import { formatTaskRefFor } from "./task-refs";
import type { ReplyReminder, ReplyReminderRecipient } from "./types/scheduled-messages";

/** Reminders one task may have pending. They do not count against its scheduled messages. */
export const MAX_REPLY_REMINDERS_PER_TASK = 200;

/** Characters of the private note: it is stored in tasks.json until the reminder ends. */
export const MAX_REPLY_REMINDER_NOTE_LENGTH = 2_000;

/** Longest accepted delay. Past it a date stops being representable long before it is useful. */
export const MAX_REPLY_REMINDER_DELAY_MS = 365 * 86_400_000;

/** What the sender asked for: a timer, or an explicit "no reminder for this message". */
export type ReplyReminderChoice = { never: true } | { never: false; delayMs: number; note?: string };

/** The socket params of one choice; absent on a message sent without the flag. */
export interface ReplyReminderParams {
	remindInMs?: number;
	remindNever?: true;
	remindText?: string;
}

const EXAMPLES =
	'  dev3 message --task seq:<N> --remind-me-in 1h --subject "…" "…"      one reminder to you if its final reply is not in within 1h\n' +
	'  dev3 message --task seq:<N> --remind-me-in never --subject "…" "…"   no reminder for this message';

/** Prefix the CLI keys on to exit as a usage error; the rest teaches the fix. */
export const COORDINATOR_REMINDER_REQUIRED = "A coordinator's message to another task needs --remind-me-in <duration|never>";

export function coordinatorReminderRequiredError(): string {
	return `${COORDINATOR_REMINDER_REQUIRED}. Nothing was sent or scheduled. Choose for this message:\n${EXAMPLES}`;
}

const REMINDER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A `--resolve` value: the whole id or an error, never a prefix that could name another reminder. Raised before anything is sent. */
export function readResolveId(raw: unknown): { id?: string; error?: string } {
	if (raw === undefined) return {};
	const id = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	return REMINDER_ID_RE.test(id)
		? { id }
		: { error: "--resolve needs the whole reminder id. Copy the <final-reply-with> command of the message you answer; for progress or an acknowledgement leave --resolve out. Nothing was sent." };
}

/** What a `--resolve` did to the reminder. The message itself went through in every case. */
export type ReminderResolution =
	| { id: string; state: "resolved" }
	/** Resolved the moment the message lands; until then the deadline stands. */
	| { id: string; state: "on-delivery" }
	| { id: string; state: "kept"; why: string };

export const RESOLUTION_UNPROVEN = "dev3 cannot prove which agent you are (terminal agents on Windows never can), so only the agent that set it can end it";
export const RESOLUTION_NOT_PENDING = "no such reminder is pending on that task: it already fired, was cancelled or was resolved, or the id is another task's";

/** The note goes to one agent only, so an agent dev3 cannot identify may not leave one. */
export const UNPROVEN_NOTE_ERROR = "--remind-me-text needs an agent dev3 can identify: it cannot prove which agent sends this, so the note could reach another one. Nothing was sent. Send it again without --remind-me-text.";

/** Typed in the note's place when dev3 cannot check who reads the terminal at that moment. */
export const WITHHELD_NOTE_LINE = "Your private note was left out: dev3 could not confirm that only you would read it.";

/** Read the two CLI flags; `error` is a usage error raised before anything is sent. */
export function readReplyReminderFlags(flags: Record<string, string | undefined>): { choice?: ReplyReminderChoice; error?: string } {
	const rawDelay = flags["remind-me-in"];
	const rawNote = flags["remind-me-text"];
	if (rawDelay === undefined) {
		return rawNote === undefined ? {} : { error: `--remind-me-text needs --remind-me-in <duration>. Nothing was sent.\n${EXAMPLES}` };
	}
	const value = rawDelay.trim().toLowerCase();
	if (value === "never") {
		return rawNote === undefined
			? { choice: { never: true } }
			: { error: "--remind-me-text cannot be combined with --remind-me-in never: there is no reminder to put it in. Nothing was sent." };
	}
	const delayMs = parseDelay(value);
	if (delayMs === null || delayMs > MAX_REPLY_REMINDER_DELAY_MS) {
		return { error: `--remind-me-in needs a duration such as 30m, 1h or 1h30m (365d at most), or never. Nothing was sent.\n${EXAMPLES}` };
	}
	if (rawNote === undefined) return { choice: { never: false, delayMs } };
	const note = rawNote === "true" ? "" : rawNote.trim();
	const problem = noteProblem(note);
	return problem ? { error: problem } : { choice: { never: false, delayMs, note } };
}

function noteProblem(note: string): string | null {
	if (!note) return '--remind-me-text needs the text to remind you with, e.g. --remind-me-text "then check the PR". Nothing was sent.';
	if (note.length > MAX_REPLY_REMINDER_NOTE_LENGTH) {
		return `--remind-me-text is too long: ${note.length} characters, and the limit is ${MAX_REPLY_REMINDER_NOTE_LENGTH}. Nothing was sent.`;
	}
	return null;
}

export function replyReminderParams(choice: ReplyReminderChoice | undefined): ReplyReminderParams {
	if (!choice) return {};
	if (choice.never) return { remindNever: true };
	return { remindInMs: choice.delayMs, ...(choice.note ? { remindText: choice.note } : {}) };
}

/** The app's half of the validation: other socket clients exist. Throws with nothing sent. */
export function readReplyReminderParams(params: Record<string, unknown>): ReplyReminderChoice | undefined {
	const { remindInMs, remindNever, remindText } = params;
	if (remindInMs === undefined) {
		if (remindText !== undefined) throw new Error("--remind-me-text needs --remind-me-in <duration>. Nothing was sent.");
		return remindNever === true ? { never: true } : undefined;
	}
	if (remindNever !== undefined) throw new Error("--remind-me-in takes a duration or never, not both. Nothing was sent.");
	if (typeof remindInMs !== "number" || !Number.isFinite(remindInMs) || remindInMs <= 0 || remindInMs > MAX_REPLY_REMINDER_DELAY_MS) {
		throw new Error("--remind-me-in needs a positive duration of 365d at most. Nothing was sent.");
	}
	if (remindText === undefined) return { never: false, delayMs: remindInMs };
	const note = typeof remindText === "string" ? remindText.trim() : "";
	const problem = noteProblem(note);
	if (problem) throw new Error(problem);
	return { never: false, delayMs: remindInMs, note };
}

/** How the sender reads the recipient's address; a variant shares its seq, so it carries its id too. */
export function replyReminderRecipientRef(recipient: ReplyReminderRecipient, readerProjectId: string): string {
	const ref = formatTaskRefFor(recipient.seq, recipient.projectId, readerProjectId);
	const variant = recipient.variantIndex != null ? `${ref} v${recipient.variantIndex} (${recipient.taskId.slice(0, 8)})` : ref;
	if (!recipient.addressed) return variant;
	return `${variant}, ${recipient.agent ? `agent in pane ${recipient.agent.paneId}` : "the addressed conversation"}`;
}

/** Expired reminders of one agent go out together, on the clock's next :00, :05, … :55. */
export const REPLY_REMINDER_WINDOW_MS = 5 * 60_000;

/** When a reminder due at `at` is delivered: its deadline rounded up, never down. */
export function replyReminderDeliveryTime(at: number): number {
	return Math.ceil(at / REPLY_REMINDER_WINDOW_MS) * REPLY_REMINDER_WINDOW_MS;
}

/** The one-liner of a reminder in the sender's own message log. */
export function replyReminderSubject(reminder: Pick<ReplyReminder, "recipient" | "subject">, readerProjectId: string): string {
	return `No final reply from ${replyReminderRecipientRef(reminder.recipient, readerProjectId)}: ${reminder.subject}`;
}

/**
 * What the sender is told. The private note is added only when the text is typed to the
 * sender: the stored text and the message log never hold it.
 */
export function replyReminderText(
	reminder: Pick<ReplyReminder, "recipient" | "subject">,
	elapsedMs: number,
	readerProjectId: string,
	note?: string | { withheld: true },
): string {
	const ref = replyReminderRecipientRef(reminder.recipient, readerProjectId);
	return [
		`[dev3 reply reminder] No final reply from ${ref} in ${formatCountdown(elapsedMs)}. Your message: "${reminder.subject}".`,
		"Progress messages do not count. This is the only reminder for that message; the recipient was not contacted, and its final reply still reaches you.",
		...(note ? [typeof note === "string" ? `Your private note: ${note}` : WITHHELD_NOTE_LINE] : []),
	].join("\n");
}

export interface ExpiredReminder {
	reminder: Pick<ReplyReminder, "recipient" | "subject">;
	elapsedMs: number;
	note?: string | { withheld: true };
}

/** One text for every reminder that goes to one agent together. A single one reads as {@link replyReminderText}. */
export function replyReminderDigestText(items: readonly ExpiredReminder[], readerProjectId: string): string {
	const [only] = items;
	if (only && items.length === 1) return replyReminderText(only.reminder, only.elapsedMs, readerProjectId, only.note);
	return [
		`[dev3 reply reminder] No final reply yet to ${items.length} of your messages:`,
		...items.flatMap(({ reminder, elapsedMs, note }, index) => [
			`${index + 1}. ${replyReminderRecipientRef(reminder.recipient, readerProjectId)} in ${formatCountdown(elapsedMs)}: "${reminder.subject}".`,
			...(note ? [`   ${typeof note === "string" ? `Your private note: ${note}` : WITHHELD_NOTE_LINE}`] : []),
		]),
		"Progress messages do not count. This is the only reminder for each of these messages; the recipients were not contacted, and their final replies still reach you.",
	].join("\n");
}

export function replyReminderDigestSubject(items: ReadonlyArray<Pick<ExpiredReminder, "reminder">>, readerProjectId: string): string {
	return items.length === 1 ? replyReminderSubject(items[0]!.reminder, readerProjectId) : `No final reply to ${items.length} messages`;
}
