/**
 * Reply reminders (`dev3 message --remind-me-in`). A reminder is an entry in its SENDER's
 * scheduled queue, so the scheduled-message tick fires it, `--list`/`--cancel` reach it and
 * a restart keeps it. Two things remove it before its time: a message back from the
 * recipient agent, or a manual cancel.
 * Why: decisions/2026/12/22/reply-reminders-live-on-the-sender.md.
 */

import type {
	Project,
	ReplyReminder,
	ReplyReminderRecipient,
	ReplySender,
	ScheduledMessage,
	ScheduledMessageAuthor,
	ScheduledMessageTarget,
	Task,
} from "../shared/types";
import { chatIdFromHandle } from "../shared/agent-handle";
import { isDev3Variant } from "../shared/dev3-agent";
import { MAX_REPLY_REMINDERS_PER_TASK, replyReminderSubject, replyReminderText } from "../shared/reply-reminder";
import * as data from "./data";
import { agentPaneRoles } from "./agent-message-target";
import { hasChat, primaryChat, speaksForTask, targetChatId } from "./harness-sender";
import { createLogger } from "./logger";
import { getPushMessage } from "./rpc-handlers";
import { readPaneAgentIdentity, resolveScheduledMessageAuthorPane } from "./scheduled-message-author";

const log = createLogger("reply-reminders");

/** One reminder a send asks for, with the agent it must come back to. */
export interface ReplyReminderRequest {
	project: Project;
	task: Task;
	delayMs: number;
	note?: string;
	/** The sending agent, exactly as a self-reminder is bound to its author. */
	author?: ScheduledMessageAuthor | null;
	target?: ScheduledMessageTarget;
}

export interface ReplyReminderReceipt {
	id: string;
	at: string;
}

/** Where a message ended up: what tells one agent of a task from another. */
export interface MessageDestination {
	target: ScheduledMessageTarget;
	paneId?: string;
	agentRole?: string;
}

const tails = new Map<string, Promise<unknown>>();

/**
 * Run `work` alone among everything touching these senders' reminders. It orders a send
 * that sets a reminder before the reply to it, and a reply in progress before the deadline.
 */
export async function withReminderLock<T>(taskIds: readonly string[], work: () => Promise<T>): Promise<T> {
	const [first, ...rest] = [...new Set(taskIds)].sort();
	if (first === undefined) return work();
	const previous = tails.get(first) ?? Promise.resolve();
	const run = previous.then(() => withReminderLock(rest, work));
	const tail = run.catch(() => undefined);
	tails.set(first, tail);
	try {
		return await run;
	} finally {
		if (tails.get(first) === tail) tails.delete(first);
	}
}

function pushTask(project: Project, task: Task): void {
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
}

/** Take these entries out of the queue; returns the ones that were still there. */
export async function takeQueued(project: Project, taskId: string, matches: (message: ScheduledMessage) => boolean): Promise<ScheduledMessage[]> {
	const { task, result } = await data.updateTaskWith<ScheduledMessage[]>(project, taskId, (current) => {
		const queue = current.scheduledMessages ?? [];
		const taken = queue.filter(matches);
		return taken.length === 0
			? { updates: {}, result: [] }
			: { updates: { scheduledMessages: queue.filter((m) => !taken.includes(m)) }, result: taken };
	});
	if (result.length > 0) pushTask(project, task);
	return result;
}

function reminderCount(task: Task): number {
	return (task.scheduledMessages ?? []).filter((m) => m.replyReminder).length;
}

/** Asked before anything is sent, so a full queue never costs a reminder after the fact. */
export async function requireReminderRoom(request: ReplyReminderRequest): Promise<void> {
	const sender = await data.getTask(request.project, request.task.id);
	if (sender.status === "completed" || sender.status === "cancelled") throw new Error("A finished task cannot be reminded. Nothing was sent.");
	assertRoom(sender);
}

function assertRoom(sender: Task): void {
	if (reminderCount(sender) < MAX_REPLY_REMINDERS_PER_TASK) return;
	throw new Error(`Too many pending reply reminders (max ${MAX_REPLY_REMINDERS_PER_TASK}). Nothing was sent. Cancel some first: dev3 message --list`);
}

async function recipientOf(recipient: Task, to: MessageDestination, author: ScheduledMessageAuthor | null | undefined): Promise<ReplyReminderRecipient> {
	const chatId = targetChatId(recipient, to.target);
	let agent = author ?? undefined;
	if (!agent && !chatId && to.paneId) {
		// Unproven is fine: the reply is then matched against the task's main agent.
		const identity = await readPaneAgentIdentity(recipient, to.paneId, { generation: true }).catch(() => null);
		if (identity?.ok) agent = identity.author;
	}
	return {
		taskId: recipient.id,
		projectId: recipient.projectId,
		seq: recipient.seq,
		...(recipient.variantIndex != null ? { variantIndex: recipient.variantIndex } : {}),
		...(author || to.target.kind === "pane" ? { addressed: true } : {}),
		...(agent ? { agent } : {}),
		...(chatId ? { chatId } : {}),
	};
}

/**
 * Store the reminder on its sender. `waitsFor` is a scheduled message: the timer starts
 * when that one is delivered, and `at` is only an estimate until then.
 */
export async function addReplyReminder(
	request: ReplyReminderRequest,
	message: { recipient: Task; subject: string; to: MessageDestination; author?: ScheduledMessageAuthor | null; waitsFor?: { id: string; messageId: string; at: string } },
): Promise<ReplyReminderReceipt> {
	const { waitsFor } = message;
	const recipient = await recipientOf(message.recipient, message.to, message.author);
	const now = Date.now();
	const at = new Date((waitsFor ? new Date(waitsFor.at).getTime() : now) + request.delayMs).toISOString();
	const reminder: ReplyReminder = {
		recipient,
		subject: message.subject,
		...(request.note ? { note: request.note } : {}),
		delayMs: request.delayMs,
		...(waitsFor ? { awaitingMessageId: waitsFor.messageId } : { sentAt: new Date(now).toISOString() }),
	};
	const item: ScheduledMessage = {
		id: waitsFor?.id ?? crypto.randomUUID(),
		// Without the note: this text is what an older dev3 delivers and what listings preview.
		text: replyReminderText(reminder, request.delayMs, request.task.projectId),
		subject: replyReminderSubject(reminder, request.task.projectId),
		at,
		target: request.target ?? { kind: "agent" },
		origin: "dev3",
		...(request.author ? { author: request.author } : {}),
		replyReminder: reminder,
	};
	const { task } = await data.updateTaskWith<void>(request.project, request.task.id, (current) => {
		assertRoom(current);
		return { updates: { scheduledMessages: [...(current.scheduledMessages ?? []), item] }, result: undefined };
	});
	pushTask(request.project, task);
	log.info("Reply reminder set", { taskId: request.task.id.slice(0, 8), recipient: recipient.taskId.slice(0, 8), at, waiting: String(!!waitsFor) });
	return { id: item.id, at };
}

/** The scheduled message went out: its reminder counts from now. A reminder cancelled meanwhile stays cancelled. */
export async function startReplyReminder(link: NonNullable<ScheduledMessage["startsReminder"]>, recipient: Task, to: MessageDestination, author?: ScheduledMessageAuthor | null): Promise<void> {
	const project = await data.getProject(link.projectId);
	const address = await recipientOf(recipient, to, author);
	const now = Date.now();
	const { task } = await data.updateTaskWith<void>(project, link.taskId, (current) => ({
		updates: {
			scheduledMessages: (current.scheduledMessages ?? []).map((m) => {
				if (m.id !== link.messageId || !m.replyReminder?.awaitingMessageId) return m;
				const { awaitingMessageId: _started, ...reminder } = m.replyReminder;
				return { ...m, at: new Date(now + reminder.delayMs).toISOString(), replyReminder: { ...reminder, recipient: address, sentAt: new Date(now).toISOString() } };
			}),
		},
		result: undefined,
	}));
	pushTask(project, task);
}

/** The scheduled message will never go out, so there is nothing to be reminded of. */
export async function dropUnsentReminder(message: ScheduledMessage): Promise<void> {
	const link = message.startsReminder;
	if (!link) return;
	try {
		await takeQueued(await data.getProject(link.projectId), link.taskId, (m) => m.id === link.messageId && !!m.replyReminder?.awaitingMessageId);
	} catch (err) {
		log.warn("Could not drop the reminder of an undelivered message", { taskId: link.taskId.slice(0, 8), error: String(err) });
	}
}

/**
 * Tick housekeeping: is the scheduled message this reminder waits for gone without being
 * delivered (its task finished, was reset or deleted)? Unreadable is not gone.
 */
export async function dropOrphanedReminder(project: Project, task: Task, message: ScheduledMessage): Promise<void> {
	const reminder = message.replyReminder;
	const awaited = reminder?.awaitingMessageId;
	if (!reminder || !awaited) return;
	await withReminderLock([task.id], async () => {
		const home = await data.getProject(reminder.recipient.projectId);
		const board = await data.loadTasksUnfiltered(home);
		if (board.find((t) => t.id === reminder.recipient.taskId)?.scheduledMessages?.some((m) => m.id === awaited)) return;
		await takeQueued(project, task.id, (m) => m.id === message.id && m.replyReminder?.awaitingMessageId === awaited);
	});
}

/**
 * Is the reminder bound to one agent dev3 can check: a process, a conversation, or a dev3 task's
 * own conversation? A task-addressed one goes to whoever is the main agent by then.
 */
export function boundToItsAgent(task: Task, message: Pick<ScheduledMessage, "author" | "target">): boolean {
	return !!message.author || !!chatOf(message) || (isDev3Variant(task) && !primaryChat(task));
}

const chatOf = (message: Pick<ScheduledMessage, "target">) => (message.target.kind === "pane" ? chatIdFromHandle(message.target.paneId) : undefined);

/** The reminders whose private note `viewer`, an agent of `task`, wrote itself: the same agent they are delivered to. */
export async function ownNotes(task: Task, viewer: Pick<ReplySender, "agent" | "chatId" | "dev3Agent">): Promise<ReadonlySet<string>> {
	const own = new Set<string>();
	for (const message of task.scheduledMessages ?? []) {
		if (!message.replyReminder?.note) continue;
		const chat = chatOf(message);
		if (chat) {
			if (viewer.chatId === chat) own.add(message.id);
		} else if (message.author) {
			if (!viewer.agent) continue;
			const home = await resolveScheduledMessageAuthorPane(task, message.author);
			if (viewer.agent.agentProcess === message.author.agentProcess || (home.ok && home.paneId === viewer.agent.paneId)) own.add(message.id);
		} else if (viewer.dev3Agent && boundToItsAgent(task, message)) own.add(message.id);
	}
	return own;
}

/** What dev3 knows about the sender of `message`, or null when no agent wrote it. */
export function replySenderOf(message: Pick<ScheduledMessage, "source" | "from">): ReplySender | null {
	if (message.from) return message.from;
	const { source } = message;
	if (!source) return null;
	return {
		taskId: source.taskId,
		...(source.agent ? { agent: source.agent } : {}),
		...(source.chatId ? { chatId: source.chatId } : {}),
		...(source.dev3Agent ? { dev3Agent: true as const } : {}),
	};
}

/** Is `from` the agent this reminder waits for? */
export async function isAwaitedAgent(recipientTask: Task, recipient: ReplyReminderRecipient, from: ReplySender): Promise<boolean> {
	if (from.taskId !== recipient.taskId) return false;
	if (recipient.chatId) {
		if (from.chatId === recipient.chatId) return true;
		if (recipient.addressed || hasChat(recipientTask, recipient.chatId)) return false;
		return speaksForTask(recipientTask, from);
	}
	const pane = from.agent?.paneId ?? from.paneId;
	if (recipient.agent) {
		if (from.agent?.agentProcess === recipient.agent.agentProcess) return true;
		const live = await resolveScheduledMessageAuthorPane(recipientTask, recipient.agent);
		if (live.ok && pane) return live.paneId === pane;
		if (recipient.addressed) return false;
		if (live.ok) return !from.chatId && !from.dev3Agent && (await agentPaneRoles(recipientTask)).size <= 1;
	}
	// The agent it went to is gone or was never proven: the task's main agent answers for the task.
	if (from.chatId || from.dev3Agent) return speaksForTask(recipientTask, from);
	const roles = await agentPaneRoles(recipientTask);
	if (!pane) return roles.size <= 1;
	const role = roles.get(pane);
	return role === "main" || (role === undefined && ![...roles.values()].includes("main"));
}

/** Did a message to the sender's task reach the agent that set this reminder, not a sibling? */
async function reachedSender(sender: Task, message: ScheduledMessage, to: MessageDestination): Promise<boolean> {
	const ownChat = chatOf(message);
	if (ownChat && hasChat(sender, ownChat)) return targetChatId(sender, to.target) === ownChat;
	if (message.author) {
		const own = await resolveScheduledMessageAuthorPane(sender, message.author);
		if (own.ok) return to.paneId === own.paneId;
	}
	return to.agentRole !== "agent" && to.agentRole !== "review";
}

/**
 * A message from `from` was accepted for `target`: every running reminder of that exact
 * pair of agents ends. Never throws — the message is already on its way.
 * `unread`: the message's id while it waits in Claude's own queue, which may still drop it. The reminders are then only
 * marked, and {@link settleAnsweredReminders} ends or releases them.
 */
export async function endRemindersAnsweredBy(from: ReplySender, target: Task, to: MessageDestination, unread?: string): Promise<void> {
	try {
		const project = await data.getProject(target.projectId);
		const sender = await data.getTask(project, target.id);
		const waiting = (sender.scheduledMessages ?? []).filter((m) => m.replyReminder && !m.replyReminder.awaitingMessageId && m.replyReminder.recipient.taskId === from.taskId);
		if (waiting.length === 0) return;
		const recipientProject = await data.getProject(waiting[0]!.replyReminder!.recipient.projectId);
		const recipientTask = await data.getTask(recipientProject, from.taskId);
		const answered = new Set<string>();
		for (const message of waiting) {
			if (await isAwaitedAgent(recipientTask, message.replyReminder!.recipient, from) && await reachedSender(sender, message, to)) answered.add(message.id);
		}
		if (answered.size === 0) return;
		if (unread) return await markAnswered(project, target.id, (m) => answered.has(m.id), unread);
		const ended = await takeQueued(project, target.id, (m) => answered.has(m.id));
		log.info("Reply reminders ended by a message back", { taskId: target.id.slice(0, 8), recipient: from.taskId.slice(0, 8), ended: String(ended.length) });
	} catch (err) {
		log.warn("Could not match a message against reply reminders", { taskId: target.id.slice(0, 8), error: String(err) });
	}
}

async function markAnswered(project: Project, taskId: string, matches: (message: ScheduledMessage) => boolean, by: string | null): Promise<void> {
	await data.updateTaskWith<void>(project, taskId, (current) => ({
		updates: {
			scheduledMessages: (current.scheduledMessages ?? []).map((m) => {
				if (!m.replyReminder || !matches(m)) return m;
				const { answeredBy: _before, ...reminder } = m.replyReminder;
				return { ...m, replyReminder: { ...reminder, ...(by ? { answeredBy: by } : {}) } };
			}),
		},
		result: undefined,
	}));
}

/** What became of a reply that waited in Claude's queue: read, it ends the reminders it answered; lost, they count on. */
export async function settleAnsweredReminders(projectId: string, taskId: string, messageId: string, read: boolean): Promise<void> {
	await withReminderLock([taskId], async () => {
		const project = await data.getProject(projectId);
		const answered = (m: ScheduledMessage) => m.replyReminder?.answeredBy === messageId;
		if (!(await data.getTask(project, taskId)).scheduledMessages?.some(answered)) return;
		if (read) await takeQueued(project, taskId, answered);
		else await markAnswered(project, taskId, answered, null);
	});
}
