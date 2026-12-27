import { AGENT_PROMPT_CLAUDE_MOD, AGENT_PROMPT_HELD_BEHIND_PROMPT, AGENT_PROMPT_QUEUED_FOR_HARNESS, AGENT_PROMPT_QUEUED_IN_CLAUDE } from "../../shared/agent-prompt-delivery";
import { requireMessageSubject } from "../../shared/agent-message-subject";
import { cancelScheduledMessageByRef, scheduleMessage as scheduleMessageCore, sendMessageImmediately } from "../scheduled-message-scheduler";
import {
	AGENT_IDENTITY_UNSUPPORTED_DETAIL,
	captureScheduledMessageAuthor,
	resolveScheduledMessageAuthorPane,
} from "../scheduled-message-author";
import { senderEvidenceOf } from "../sender-evidence";
import { requireExternalSender } from "../external-senders";
import { toReplyReminderListing, toScheduledMessageListing } from "../../shared/scheduled-message-listing";
import { LEGACY_AGENT_HANDLE_PREFIX, chatAgentHandle, chatIdFromHandle, decodeAgentHandle } from "../../shared/agent-handle";
import { hasChat, provenDev3Agent, senderIdentity, sendingChatId } from "../harness-sender";
import { UNPROVEN_NOTE_ERROR, coordinatorReminderRequiredError, readReplyReminderParams, readResolveId } from "../../shared/reply-reminder";
import { type ReplyReminderRequest, boundToItsAgent, ownNotes, replySenderOf } from "../reply-reminders";
import type { AgentMessageSource, ReplySender, ScheduledMessageAuthor, ScheduledMessageTarget, Task } from "../../shared/types";
import { restartGate } from "../restart-gate";
import { type Handler, log, withSenderVariant } from "./shared";
import { isFinished, keepReportForUser, reportRecipients, reportSender, reroutedText } from "./report-routing";
import { formatTaskRefFor } from "../../shared/task-refs";
import { getTaskTitle, isCoordinatorTask } from "../../shared/types";
import { messageVariantIndex, resolveAgentMessageSource, resolveTaskAcrossProjects, resolveTaskFromParams, withSenderAgent } from "./task-resolution";
import { absolutizeSenderPaths } from "../path-refs-agent";

/**
 * The agent `--agent <handle>` names, or null when the message is task-addressed.
 * Refused outright, with nothing sent, when the handle is malformed or this
 * platform cannot verify an agent: an explicit address never degrades to the task.
 */
function addressedAgent(task: Task, params: Record<string, unknown>): { author: ScheduledMessageAuthor | null; target?: ScheduledMessageTarget } {
	if (params.agentHandle == null) return { author: null };
	const chatId = typeof params.agentHandle === "string" ? chatIdFromHandle(params.agentHandle.trim()) : undefined;
	if (chatId) {
		if (!hasChat(task, chatId)) throw new Error("--agent: this dev3 conversation is unavailable on this task. Nothing was sent.");
		return { author: null, target: { kind: "pane", paneId: chatAgentHandle(chatId) } };
	}
	if (process.platform === "win32") throw new Error(`--agent: ${AGENT_IDENTITY_UNSUPPORTED_DETAIL}. Nothing was sent.`);
	if (typeof params.agentHandle === "string" && params.agentHandle.trim().startsWith(LEGACY_AGENT_HANDLE_PREFIX)) {
		throw new Error("--agent: that handle was written by an older dev3 and is no longer accepted. Copy the agent's current handle from `dev3 pane list --task <id>`. Nothing was sent.");
	}
	const author = typeof params.agentHandle === "string" ? decodeAgentHandle(params.agentHandle) : null;
	if (!author) throw new Error("--agent: not an agent handle. Copy one from `dev3 pane list --task <id>`. Nothing was sent.");
	return { author };
}

/** The sender, stamped with its agent, plus why replies cannot reach that agent when they cannot. */
async function stampedSource(params: Record<string, unknown>, targetTaskId: string, mode: "immediate" | "scheduled"): Promise<AgentMessageSource | null> {
	const source = await resolveAgentMessageSource(params, targetTaskId, mode);
	return source ? withSenderAgent(source, params) : null;
}

/** Agents that read the full "queued" receipt in this run of dev3; the short one that follows says all they must do. */
const toldAboutQueue = new Set<string>();

function queueReceipt(source: AgentMessageSource | null): { queuedForHarness: true; receiptKnown?: true; restartPending?: true } {
	// Said every time: the short receipt would leave the sender expecting an answer now.
	if (restartGate.refusesTurns()) return { queuedForHarness: true, restartPending: true };
	const agent = source?.chatId ?? source?.agent?.agentProcess ?? (source?.dev3Agent ? "dev3" : null);
	if (!source || !agent) return { queuedForHarness: true };
	const key = `${source.taskId}:${agent}`;
	const known = toldAboutQueue.has(key);
	toldAboutQueue.add(key);
	return { queuedForHarness: true, ...(known ? { receiptKnown: true } : {}) };
}

function replyNotice(source: AgentMessageSource | null): { replyUnavailable?: string } {
	return source && !source.agent && source.agentUnavailable ? { replyUnavailable: source.agentUnavailable } : {};
}

/** The reminder this message ends (`--resolve`), checked before anything is sent. */
function requestedResolution(params: Record<string, unknown>): string | null {
	const { id, error } = readResolveId(params.resolves);
	if (error) throw new Error(error);
	if (id && !params.sourceTaskId) throw new Error("--resolve only works from inside a task: it is the answer of the agent that got the request. Nothing was sent.");
	return id ?? null;
}

/** The proven agent behind a `--resolve`. Inside one task there is no `source`, so siblings are identified here. */
async function resolvingAgent(params: Record<string, unknown>, task: Task, source: AgentMessageSource | null): Promise<ReplySender | null> {
	if (source) return replySenderOf({ source });
	if (params.sourceTaskId !== task.id) return null;
	const { agentUnavailable: _why, ...identity } = await senderIdentity(task, params);
	return { taskId: task.id, ...identity };
}

/**
 * The reminder this message asks for, or null. A verified coordinator writing to another
 * task has to choose; everyone else may. Throws before anything is sent or stored.
 */
async function requestedReminder(
	params: Record<string, unknown>,
	task: Task,
	source: AgentMessageSource | null,
): Promise<Omit<ReplyReminderRequest, "author" | "target"> | null> {
	const choice = readReplyReminderParams(params);
	if (!choice && source?.role === "coordinator" && source.taskId !== task.id) throw new Error(coordinatorReminderRequiredError());
	if (!choice || choice.never) return null;
	const sourceTaskId = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
	const found = sourceTaskId ? await resolveTaskAcrossProjects(sourceTaskId) : null;
	if (!found) throw new Error("--remind-me-in only works from inside a task: the reminder goes to the agent that sends the message. Nothing was sent.");
	if (found.task.id === task.id && params.agentHandle == null) {
		throw new Error("--remind-me-in needs another agent to wait for. To wake yourself use --in or --at. Nothing was sent.");
	}
	return { ...found, delayMs: choice.delayMs, ...(choice.note ? { note: choice.note } : {}) };
}

/** Bind the reminder to the agent asking for it, the way a self-reminder is bound to its author. */
async function boundReminder(
	params: Record<string, unknown>,
	wanted: Omit<ReplyReminderRequest, "author" | "target">,
	recipient: { author: ScheduledMessageAuthor | null; target?: ScheduledMessageTarget },
): Promise<ReplyReminderRequest> {
	const ownChat = sendingChatId(wanted.task, params);
	const author = ownChat ? null : await captureScheduledMessageAuthor(
		wanted.task,
		typeof params.sourcePaneId === "string" ? params.sourcePaneId : null,
		typeof params.sourcePid === "number" ? params.sourcePid : null,
		senderEvidenceOf(params),
	);
	const toItself = (author && recipient.author?.agentProcess === author.agentProcess)
		|| (ownChat && recipient.target?.kind === "pane" && recipient.target.paneId === chatAgentHandle(ownChat));
	if (toItself) throw new Error("--remind-me-in needs another agent to wait for: --agent names you. Nothing was sent.");
	if (wanted.note && !author && !ownChat && !(provenDev3Agent(wanted.task, params) && boundToItsAgent(wanted.task, { target: { kind: "agent" } }))) {
		throw new Error(UNPROVEN_NOTE_ERROR);
	}
	return { ...wanted, author, ...(ownChat ? { target: { kind: "pane", paneId: chatAgentHandle(ownChat) } } : {}) };
}

/** Did a dev3 conversation of this task prove it writes to itself? Without the proof nothing vouches that no one else did. */
function writesToItself(params: Record<string, unknown>, task: Task, source: AgentMessageSource | null): boolean {
	if (source || params.sourceTaskId !== task.id || params.agentHandle != null) return false;
	return provenDev3Agent(task, params) || !!sendingChatId(task, params);
}

/**
 * A message to a finished creator, passed on: to the first live task above it that takes it, else kept for the user.
 * Null when the target is no finished creator of the sender.
 */
async function passOnReport(params: Record<string, unknown>, target: Task, source: AgentMessageSource | null, report: { subject: string; text: string }): Promise<Record<string, unknown> | null> {
	const sender = isFinished(target) ? await reportSender(source) : null;
	const recipients = sender && await reportRecipients(sender, target);
	if (!sender || !recipients) return null;
	// The finished task's own reminders ended with it, so a final reply has nothing left to end.
	const resolves = requestedResolution(params);
	const resolution = resolves ? { resolution: { id: resolves, state: "resolved" } } : {};
	for (const { project, task } of recipients) {
		const wanted = await requestedReminder({ ...params, agentHandle: undefined }, task, source);
		const reminder = wanted ? await boundReminder(params, wanted, { author: null }) : null;
		try {
			const text = reroutedText(await absolutizeSenderPaths(report.text, source, project.id), target, project.id);
			const delivery = await sendMessageImmediately(task, text, null, source, { subject: report.subject, fromCli: true, ...(reminder ? { reminder } : {}) });
			return {
				...deliveryFields(delivery, source), ...replyNotice(source), ...resolution, taskId: task.id, projectId: project.id,
				routedTo: { ref: formatTaskRefFor(task.seq, project.id, sender.project.id), title: getTaskTitle(task), role: isCoordinatorTask(task) ? "coordinator" : "creator" },
			};
		} catch (error) {
			// A refused send typed nothing, so the next one up may have it.
			log.warn("A task above a finished creator could not take its report", { taskId: task.id.slice(0, 8), error: String(error) });
		}
	}
	const noteId = await keepReportForUser(sender, target, report);
	return { delivered: false, keptForUser: { noteId }, ...resolution, taskId: sender.task.id, projectId: sender.project.id };
}

function deliveryFields(delivery: Awaited<ReturnType<typeof sendMessageImmediately>>, source: AgentMessageSource | null): Record<string, unknown> {
	return {
		delivered: true,
		status: delivery.status,
		messageId: delivery.messageId,
		...(delivery.detail === undefined ? {} : { detail: delivery.detail }),
		...(delivery.reason === AGENT_PROMPT_HELD_BEHIND_PROMPT ? { heldBehindPrompt: true } : {}),
		...(delivery.reason === AGENT_PROMPT_QUEUED_FOR_HARNESS ? queueReceipt(source) : {}),
		...(delivery.reason === AGENT_PROMPT_QUEUED_IN_CLAUDE ? { queuedInClaude: true } : {}),
		...(delivery.reason === AGENT_PROMPT_CLAUDE_MOD && delivery.status === "delivered" ? { takenByClaude: true } : {}),
		...(delivery.paneId ? { paneId: delivery.paneId } : {}),
		...(delivery.agentRole ? { agentRole: delivery.agentRole } : {}),
		...(delivery.reminder ? { reminder: delivery.reminder } : {}),
		...(delivery.reminderError ? { reminderError: delivery.reminderError } : {}),
		...(delivery.resolution ? { resolution: delivery.resolution } : {}),
	};
}

function refuseSenderReminder(params: Record<string, unknown>): void {
	if (params.remindInMs !== undefined || params.remindNever !== undefined || params.remindText !== undefined) {
		throw new Error("--as-sender cannot be combined with --remind-me-in: a reminder goes to an agent inside dev3. Nothing was sent.");
	}
	if (params.resolves !== undefined) throw new Error("--as-sender cannot be combined with --resolve: a reminder waits for an agent inside dev3. Nothing was sent.");
}

export const messageHandlers: Record<string, Handler> = {
	// `dev3 message "text"` (no time flag): deliver a message into the task's live
	// agent immediately. Throws only when nothing was sent; an unconfirmed send
	// travels back as its own status so the CLI reports it as neither.
	...withSenderVariant("message.send", async (params) => {
		const { project, task } = await resolveTaskFromParams(params, { variantIndex: messageVariantIndex(params) });
		const text = ((params.text as string) ?? "").toString();
		// The app's half of the subject gate. The CLI checks it first and reports it
		// better, so reaching this means an older `dev3` binary that never learned
		// the flag — it gets the same explanation instead of writing a mute row.
		const subject = requireMessageSubject(params.subject, text);
		// `--as-sender`: a registered outside agent. The CLI refuses it inside a task,
		// so a request carrying both is not one this handler should guess about. It
		// always lands on the main agent: `--agent` addresses are for agents inside dev3.
		const externalSender = params.asSender === undefined ? null : requireExternalSender(params.asSender);
		if (externalSender && params.sourceTaskId) throw new Error("--as-sender cannot be used from inside a task worktree.");
		if (externalSender && params.agentHandle != null) throw new Error("--as-sender cannot be combined with --agent: a sender's message goes to the task's main agent.");
		if (externalSender) refuseSenderReminder(params);
		const resolves = requestedResolution(params);
		const source = externalSender ? null : await stampedSource(params, task.id, "immediate");
		// Before the address is read: a finished task's agent is gone, its live successor has another one.
		const passedOn = await passOnReport(params, task, source, { subject, text });
		if (passedOn) return passedOn;
		const { author, target } = addressedAgent(task, params);
		const wanted = externalSender ? null : await requestedReminder(params, task, source);
		const reminder = wanted ? await boundReminder(params, wanted, { author, target }) : null;
		const resolution = resolves ? { id: resolves, from: await resolvingAgent(params, task, source) } : null;
		const delivery = await sendMessageImmediately(task, await absolutizeSenderPaths(text, source, project.id), target ?? null, source, {
			subject,
			author,
			externalSender,
			fromCli: true,
			...(resolution ? { resolves: resolution } : {}),
			...(reminder ? { reminder } : {}),
			...(!externalSender && writesToItself(params, task, source) ? { selfReminder: true } : {}),
		});
		return {
			...deliveryFields(delivery, source),
			...replyNotice(source),
			taskId: task.id,
			projectId: project.id,
		};
	}),

	// `dev3 message --in <dur> | --at <hh:mm> "text"`: queue a scheduled message on
	// the task's live agent (validation + cap live in the scheduler core).
	"message.schedule": async (params) => {
		const { project, task } = await resolveTaskFromParams(params, { variantIndex: messageVariantIndex(params) });
		const text = ((params.text as string) ?? "").toString();
		const at = (params.at as string) ?? "";
		// Same gate as the immediate send: a delay changes nothing about the subject.
		const subject = requireMessageSubject(params.subject, text);
		if (params.asSender !== undefined) throw new Error("--as-sender cannot be combined with --in or --at.");
		const resolves = requestedResolution(params);
		const { author: addressed, target } = addressedAgent(task, params);
		if (addressed) {
			// Refused now, while the sender is listening, not hours later at fire time.
			const live = await resolveScheduledMessageAuthorPane(task, addressed);
			if (!live.ok) throw new Error(`Could not schedule the message — ${live.detail}.`);
		}
		const source = await stampedSource(params, task.id, "scheduled");
		const wanted = await requestedReminder(params, task, source);
		const reminder = wanted ? await boundReminder(params, wanted, { author: addressed, target }) : null;
		// Across tasks the message's `source` already names the agent.
		const from = resolves && !source ? await resolvingAgent(params, task, source) : null;
		// An explicit `--agent` wins; otherwise only a self-reminder is bound to its
		// author, since a message for another task is addressed to its main agent.
		const ownChat = params.sourceTaskId === task.id ? sendingChatId(task, params) : undefined;
		const pinned = target ?? (!addressed && ownChat ? { kind: "pane" as const, paneId: chatAgentHandle(ownChat) } : undefined);
		const author = addressed ?? (!pinned && params.sourceTaskId === task.id
			? await captureScheduledMessageAuthor(
				task,
				typeof params.sourcePaneId === "string" ? params.sourcePaneId : null,
				typeof params.sourcePid === "number" ? params.sourcePid : null,
				senderEvidenceOf(params),
			)
			: null);
		const updated = await scheduleMessageCore(project, task, { text: await absolutizeSenderPaths(text, source, project.id), at, source, subject, author, ...(pinned ? { target: pinned } : {}), ...(from ? { from } : {}), ...(resolves ? { resolves } : {}), ...(reminder ? { reminder } : {}), ...(writesToItself(params, task, source) ? { selfReminder: true } : {}) });
		const queue = updated.scheduledMessages ?? [];
		// Appended under the tasks-file lock, so the returned queue ends with ours.
		const queued = queue[queue.length - 1];
		return {
			taskId: task.id,
			projectId: project.id,
			at,
			pending: queue.filter((m) => !m.replyReminder).length,
			messageId: queued?.id,
			...(reminder && queued?.startsReminder ? { reminder: { id: queued.startsReminder.messageId, startsOnDelivery: true } } : {}),
			...(resolves ? { resolution: { id: resolves, state: "on-delivery" } } : {}),
			...replyNotice(source),
		};
	},

	// `dev3 message --list`: the target task's pending scheduled messages, earliest first, and
	// apart from them the reply reminders it set. A private note is shown to the agent that wrote it only.
	"message.scheduled.list": async (params) => {
		const { project, task } = await resolveTaskFromParams(params, { variantIndex: messageVariantIndex(params) });
		const asksForNotes = params.sourceTaskId === task.id && task.scheduledMessages?.some((m) => m.replyReminder?.note);
		const notes = asksForNotes ? await ownNotes(task, await senderIdentity(task, params)) : new Set<string>();
		return {
			taskId: task.id,
			projectId: project.id,
			seq: task.seq,
			messages: toScheduledMessageListing(task.scheduledMessages ?? []),
			...toReplyReminderListing(task.scheduledMessages ?? [], { projectId: task.projectId, notes }),
		};
	},

	// `dev3 message --cancel <id>`: drop one pending message without delivering it.
	"message.scheduled.cancel": async (params) => {
		const { project, task } = await resolveTaskFromParams(params, { variantIndex: messageVariantIndex(params) });
		const requestedBy = typeof params.sourceTaskId === "string" ? params.sourceTaskId : undefined;
		const { message } = await cancelScheduledMessageByRef(project, task.id, String(params.messageId ?? ""), ...(requestedBy ? [requestedBy] : []));
		const cancelled = message.replyReminder
			? toReplyReminderListing([message], { projectId: task.projectId, notes: new Set() }).reminders[0]
			: toScheduledMessageListing([message])[0];
		return { taskId: task.id, projectId: project.id, cancelled };
	},
};
