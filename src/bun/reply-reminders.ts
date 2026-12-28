/**
 * Reply reminders (`dev3 message --remind-me-in`). A reminder is an entry in its SENDER's
 * scheduled queue, so the scheduled-message tick fires it, `--list`/`--cancel` reach it and
 * a restart keeps it. Two things remove it before its time: the recipient agent's delivered
 * final reply naming it (`--resolve <id>`), or a manual cancel. No other message touches it.
 * Why: decisions/2026/12/22/reply-reminders-live-on-the-sender.md and
 * decisions/2026/12/23/reply-reminders-end-by-explicit-resolution.md.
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
import { MAX_REPLY_REMINDERS_PER_TASK, RESOLUTION_NOT_PENDING, RESOLUTION_UNPROVEN, type ReminderResolution, replyReminderSubject, replyReminderText } from "../shared/reply-reminder";
import * as data from "./data";
import { primaryChat, speaksForTask, targetChatId } from "./harness-sender";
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
}

const tails = new Map<string, Promise<unknown>>();

/**
 * Run `work` alone among everything touching these senders' reminders. It orders a send
 * that sets a reminder before the final reply to it, and that reply before the deadline.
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

/** Put back what {@link takeQueued} took and nobody received. A task finished meanwhile has nobody left to remind. */
export async function returnQueued(project: Project, taskId: string, messages: readonly ScheduledMessage[]): Promise<void> {
	const { task } = await data.updateTaskWith<void>(project, taskId, (current) => ({
		updates: current.status === "completed" || current.status === "cancelled" ? {} : { scheduledMessages: [...(current.scheduledMessages ?? []), ...messages] },
		result: undefined,
	}));
	pushTask(project, task);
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

/**
 * Claim these reminders all together or not at all: one of them resolved or cancelled meanwhile means
 * the text that names them is out of date. Answers the ids that are still pending when nothing was taken.
 */
export async function claimWholeDigest(project: Project, taskId: string, ids: ReadonlySet<string>): Promise<{ claimed: boolean; left: string[] }> {
	const { task, result } = await data.updateTaskWith<{ claimed: boolean; left: string[] }>(project, taskId, (current) => {
		const queue = current.scheduledMessages ?? [];
		const left = queue.filter((m) => m.replyReminder && ids.has(m.id)).map((m) => m.id);
		return left.length < ids.size
			? { updates: {}, result: { claimed: false, left } }
			: { updates: { scheduledMessages: queue.filter((m) => !ids.has(m.id)) }, result: { claimed: true, left: [] } };
	});
	if (result.claimed) pushTask(project, task);
	return result;
}

/**
 * Take the reminders whose recipient is completed or cancelled out of the queue: no reply can come, so
 * nobody is told of its absence. A board that cannot be read ends nothing.
 */
export async function dropFinishedRecipients(project: Project, taskId: string, due: ReadonlySet<string>): Promise<void> {
	const sender = await data.getTask(project, taskId);
	const finished = new Set<string>();
	for (const { id, replyReminder } of sender.scheduledMessages ?? []) {
		if (!replyReminder || !due.has(id)) continue;
		try {
			const recipient = await data.getTask(await data.getProject(replyReminder.recipient.projectId), replyReminder.recipient.taskId);
			if (recipient.status === "completed" || recipient.status === "cancelled") finished.add(id);
		} catch (err) {
			log.warn("Could not read the recipient of a reply reminder", { taskId: taskId.slice(0, 8), error: String(err) });
		}
	}
	if (finished.size === 0) return;
	await takeQueued(project, taskId, (m) => finished.has(m.id));
	log.info("Reply reminders dropped: their recipients are finished", { taskId: taskId.slice(0, 8), count: String(finished.size) });
}

/**
 * The agent a reminder goes to, as a key: reminders with one key share a message. An agent bound by its
 * process is looked up, so its resumed session shares a key with it and nobody else does.
 */
export async function reminderAddressee(task: Task, message: ScheduledMessage): Promise<string> {
	if (message.author) {
		const live = await resolveScheduledMessageAuthorPane(task, message.author);
		return live.ok ? `pane:${live.paneId}` : `gone:${message.author.agentProcess}`;
	}
	return message.target.kind === "pane" ? `target:${message.target.paneId}` : "main";
}

function assertRoom(sender: Task): void {
	if (reminderCount(sender) < MAX_REPLY_REMINDERS_PER_TASK) return;
	throw new Error(`Too many pending reply reminders (max ${MAX_REPLY_REMINDERS_PER_TASK}). Nothing was sent. Cancel some first: dev3 message --list`);
}

async function recipientOf(recipient: Task, to: MessageDestination, author: ScheduledMessageAuthor | null | undefined): Promise<ReplyReminderRecipient> {
	const chatId = targetChatId(recipient, to.target);
	let agent = author ?? undefined;
	if (!agent && !chatId && to.paneId) {
		// Unproven, nobody can resolve it: it fires or its sender cancels it.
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
	message: { recipient: Task; subject: string; to: MessageDestination; author?: ScheduledMessageAuthor | null; /** The id the message already carries to its recipient. */ id: string; waitsFor?: { messageId: string; at: string } },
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
		id: message.id,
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

/** Is the reminder a scheduled message starts still wanted? Cancelled meanwhile, the message goes out without its id. */
export async function reminderStillWaits(link: NonNullable<ScheduledMessage["startsReminder"]>): Promise<boolean> {
	try {
		const sender = await data.getTask(await data.getProject(link.projectId), link.taskId);
		return !!sender.scheduledMessages?.some((m) => m.id === link.messageId && m.replyReminder);
	} catch {
		return false;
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

/** Which panes two proven agents live in now: the same pane is the same agent, moved or resumed. */
async function samePane(task: Task, one: ScheduledMessageAuthor, other: ScheduledMessageAuthor): Promise<boolean> {
	const [a, b] = await Promise.all([resolveScheduledMessageAuthorPane(task, one), resolveScheduledMessageAuthorPane(task, other)]);
	return a.ok && b.ok && a.paneId === b.paneId;
}

/**
 * Is `from` provably the agent this reminder waits for: its process, its conversation resumed
 * elsewhere, its chat, or the dev3 task's own conversation? Nobody inherits the request, the
 * task's main agent included: that the addressee is gone says nothing about who took over.
 */
export async function isAwaitedAgent(recipientTask: Task, recipient: ReplyReminderRecipient, from: ReplySender): Promise<boolean> {
	if (from.taskId !== recipient.taskId) return false;
	if (recipient.chatId) return from.chatId === recipient.chatId;
	if (recipient.agent) {
		if (!from.agent) return false;
		return from.agent.agentProcess === recipient.agent.agentProcess || samePane(recipientTask, recipient.agent, from.agent);
	}
	return !recipient.addressed && isDev3Variant(recipientTask) && speaksForTask(recipientTask, from);
}

/** Did a message to the sender's task go to the agent that set this reminder, not to a sibling or a successor? */
async function reachedSender(sender: Task, message: ScheduledMessage, to: MessageDestination): Promise<boolean> {
	const ownChat = chatOf(message);
	if (ownChat) return targetChatId(sender, to.target) === ownChat;
	if (message.author) {
		const own = await resolveScheduledMessageAuthorPane(sender, message.author);
		return own.ok && to.paneId === own.paneId;
	}
	return boundToItsAgent(sender, message) && to.target.kind === "agent";
}

/** How sure dev3 is that a final reply reached the agent it was sent to. */
export type ReplyLanding =
	| "landed"
	/** Not yet; {@link settleResolvedReminders} hears about it if it does. */
	| "pending"
	/** Nothing will ever tell. */
	| "unproven";

/**
 * A message with `--resolve <id>` was accepted for `target`. Only the reminder with exactly that id
 * can end, and only when the sender, the agent the message went to and its delivery all check out.
 * Never throws: the message is already on its way, so the caller is told what became of the reminder.
 */
export async function resolveReminder(
	reply: { id: string; messageId: string; from: ReplySender | null; landing: ReplyLanding },
	target: Task,
	to: MessageDestination,
): Promise<ReminderResolution> {
	const { id, messageId, from, landing } = reply;
	const kept = (why: string): ReminderResolution => {
		log.info("Reply reminder not resolved", { taskId: target.id.slice(0, 8), reminder: id.slice(0, 8), why });
		return { id, state: "kept", why };
	};
	try {
		if (!from || (!from.agent && !from.chatId && !from.dev3Agent)) return kept(RESOLUTION_UNPROVEN);
		const project = await data.getProject(target.projectId);
		const sender = await data.getTask(project, target.id);
		const matches = (sender.scheduledMessages ?? []).filter((m) => m.replyReminder && m.id === id);
		if (matches.length > 1) return kept("more than one reminder there has that id");
		const [message] = matches;
		if (!message) return kept(RESOLUTION_NOT_PENDING);
		const { recipient, awaitingMessageId } = message.replyReminder!;
		if (awaitingMessageId) return kept("the message it belongs to was not delivered yet");
		if (from.taskId !== recipient.taskId) return kept("it waits for another task's agent");
		const recipientTask = await data.getTask(await data.getProject(recipient.projectId), recipient.taskId);
		if (!await isAwaitedAgent(recipientTask, recipient, from)) return kept("it waits for another agent of your task, and dev3 cannot prove you are the one that got the request");
		if (!await reachedSender(sender, message, to)) return kept("your message went to another agent than the one that set it");
		if (landing === "unproven") return kept("dev3 could not confirm that your message was delivered");
		if (landing === "pending") {
			await data.updateTaskWith<void>(project, target.id, (current) => ({
				updates: {
					scheduledMessages: (current.scheduledMessages ?? []).map((m) => (m.id === id && m.replyReminder
						? { ...m, replyReminder: { ...m.replyReminder, resolvingMessageIds: [...(m.replyReminder.resolvingMessageIds ?? []), messageId] } }
						: m)),
				},
				result: undefined,
			}));
			return { id, state: "on-delivery" };
		}
		const ended = await takeQueued(project, target.id, (m) => m.id === id && !!m.replyReminder);
		if (ended.length === 0) return kept(RESOLUTION_NOT_PENDING);
		log.info("Reply reminder resolved", { taskId: target.id.slice(0, 8), reminder: id.slice(0, 8), recipient: from.taskId.slice(0, 8) });
		return { id, state: "resolved" };
	} catch (err) {
		log.warn("Could not resolve a reply reminder", { taskId: target.id.slice(0, 8), reminder: id.slice(0, 8), error: String(err) });
		return { id, state: "kept", why: `dev3 could not read or save it (${err instanceof Error ? err.message : String(err)})` };
	}
}

/** A final reply that was still on its way has landed: the reminder it was accepted for ends, unless it fired meanwhile. */
export async function settleResolvedReminders(projectId: string, taskId: string, messageId: string): Promise<void> {
	await withReminderLock([taskId], async () => {
		const project = await data.getProject(projectId);
		const resolved = (m: ScheduledMessage) => !!m.replyReminder?.resolvingMessageIds?.includes(messageId);
		if (!(await data.getTask(project, taskId)).scheduledMessages?.some(resolved)) return;
		await takeQueued(project, taskId, resolved);
	});
}
