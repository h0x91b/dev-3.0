import {
	type AgentMessageSource,
	type Project,
	type Task,
	type TaskStatus,
	type ScheduledMessage,
	type ScheduledMessageAuthor,
	type ScheduledMessageTarget,
	type TaskMessageDraft,
	getTaskTitle,
	isCoordinatorTask,
	MAX_SCHEDULED_MESSAGES_PER_TASK,
	MAX_SCHEDULED_MESSAGE_LENGTH,
	MESSAGE_DRAFT_CHANGED_ERROR,
} from "../shared/types";
import * as data from "./data";
import { AGENT_PROMPT_QUEUED_FOR_HARNESS, type AgentPromptDelivery } from "../shared/agent-prompt-delivery";
import type { AgentMessageOrigin } from "../shared/agent-message-log";
import { type AgentPromptEpilogue, announceHeldBehindPrompt, deliverAgentPrompt, handoffPaneBehindPrompt, type AgentPromptReleaseCheck } from "./agent-prompt-delivery";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { boardRecipientKey, forgetBoardBaseline, forgetObligationsShown } from "./coordinator-board-baselines";
import { coordinatorTrailer } from "./coordinator-obligations";
import { harnessConversationKey } from "../shared/harness-chats";
import { agentMessageView, type ExternalSenderStamp, wrapAgentMessage, wrapExternalSenderMessage } from "../shared/agent-message-envelope";
import type { HarnessInboxOrigin } from "../shared/harness-conversation";
import { primaryChat, routesToHarness, speaksForTask, targetChatId } from "./harness-sender";
import type { ExternalSender } from "../shared/external-senders";
import { type AgentMessageEnvelope, spillOversizedAgentMessage } from "./agent-message-spill";
import { appendAgentMessageLog, appendAgentMessageLogReceipt } from "./agent-message-log";
import { AGENT_MESSAGE_HOOK_MAX_CHARS } from "./agent-message-hold";
import { readFile, unlink } from "node:fs/promises";
import { resolveScheduledMessageAuthorPane } from "./scheduled-message-author";
import { type AgentPaneRole, agentPaneRoles, isSoleMainAgent } from "./agent-message-target";
// Import push via the barrel (not ./rpc-handlers/shared) so tests that mock
// `../rpc-handlers` — e.g. the cli-socket lost-update race suites, which reach
// this module through cli-socket-server — don't load the real Electrobun-backed
// shared module. Used lazily (inside functions), so the git-operations ↔ this
// module ↔ barrel import cycle is resolved safely at call time.
import { getPushMessage, pushAgentMessage, pushCliAttention, pushCliToast } from "./rpc-handlers";
import { createLogger } from "./logger";

const log = createLogger("scheduled-message-scheduler");

/** How often the scheduler wakes up to check for due scheduled messages. */
const TICK_INTERVAL_MS = 30_000;

let timer: ReturnType<typeof setInterval> | null = null;
let tickInFlight = false;
// The first tick after start is the offline catch-up: any already-due item fires
// "late" (the app was down while its time passed) and notifies. Later ticks fire
// items silently as they become due within the 30 s window.
let firstTick = true;

function isTerminal(status: TaskStatus): boolean {
	return status === "completed" || status === "cancelled";
}

/** Coerce/validate a target into a well-formed value; unknown shapes → agent. */
function normalizeTarget(target: ScheduledMessageTarget | undefined | null): ScheduledMessageTarget {
	if (target && target.kind === "pane" && typeof target.paneId === "string" && target.paneId.length > 0) {
		return { kind: "pane", paneId: target.paneId };
	}
	return { kind: "agent" };
}

/** One-line, length-clamped preview of a message for toast/attention text. */
function messagePreview(text: string): string {
	const oneLine = text.replace(/\s+/g, " ").trim();
	return oneLine.length > 60 ? `${oneLine.slice(0, 59)}…` : oneLine;
}

/**
 * Resolve the delivery target and type the text into it, then submit it.
 * `agent` resolves the live agent pane dynamically; `pane` targets a concrete
 * live pane. Backend-neutral — the tmux/native split lives behind
 * {@link deliverAgentPrompt}. Returns false when nothing usable is live: the
 * caller then takes the drop-with-notice path.
 *
 * The ONE seam shared by immediate `dev3 message` sends and queued
 * "Send later" fires, so the two can never drift apart again.
 *
 * `hold` is the caller's call, not this seam's. A message that travelled through a
 * CLI or a queue waits for the pane to go quiet; text the user just clicked "Send to
 * agent" on does not — see {@link sendMessageImmediately}.
 */
/** A delivery verdict plus which of the task's agents it went to, when the pane is one. */
export type MessageDelivery = AgentPromptDelivery & { agentRole?: AgentPaneRole };

async function recipientRole(task: Task, paneId: string | undefined): Promise<AgentPaneRole | undefined> {
	if (!paneId) return undefined;
	try {
		return (await agentPaneRoles(task)).get(paneId);
	} catch {
		return undefined;
	}
}

/**
 * Is the sending agent its task's only agent, and the main one? Then the reply
 * command needs no `--agent`. Asked at delivery, the latest moment before the
 * receiver reads it; an agent added after that still leaves the reply on the main
 * agent, which is the sender.
 */
async function currentSender(source: AgentMessageSource): Promise<{ source: AgentMessageSource; alone: boolean }> {
	if (!source.agent && source.role !== "coordinator") return { source, alone: false };
	const coordinator = source.role === "coordinator";
	try {
		const { resolveTaskAcrossProjects } = await import("./cli-socket/task-resolution");
		const sender = (await resolveTaskAcrossProjects(source.taskId))?.task;
		// A scheduled message can outlive the sender's authority. Never upgrade a peer's old message.
		if (coordinator && (!sender || !speaksForTask(sender, source))) return { source: { ...source, role: undefined }, alone: false };
		return { source, alone: sender && source.agent ? await isSoleMainAgent(sender, source.agent) : false };
	} catch {
		return { source: coordinator ? { ...source, role: undefined } : source, alone: false };
	}
}

/** Only an explicit user origin identifies a human. A missing sender also occurs on automated deliveries. */
function harnessMessageOrigin(task: Task, message: ScheduledMessage, sender: ExternalSenderStamp | undefined): HarnessInboxOrigin | undefined {
	if (sender) {
		return { kind: "agent-message", from: { kind: "external", id: sender.id, label: sender.label }, ...(message.subject ? { subject: message.subject } : {}), body: message.text };
	}
	if (!message.source) return message.origin === "user" && !message.author ? "user" : undefined;
	const { ref, body, subject } = agentMessageView(message.text, message.source, task.projectId, message.subject);
	const { title, role } = message.source;
	return { kind: "agent-message", from: { kind: "task", ref, ...(title ? { title } : {}), ...(role ? { role } : {}) }, ...(subject ? { subject } : {}), body };
}

/** A delivery verdict and the message as it was actually handed over: the whole body, or a spill pointer. */
interface TargetDelivery {
	delivery: MessageDelivery;
	sent: ScheduledMessage;
}

/**
 * Size `message` for the recipient it resolved to. A dev3 conversation takes the whole body through its
 * inbox, so a body a queued message keeps at rest is read back and handed over as text; a terminal can
 * only be typed one read at a time, so it gets the spill pointer. `stored` names a body file that the
 * conversation's inbox makes redundant once it took the text. Null: the stored body is unreadable.
 */
async function sizeForRecipient(
	task: Task,
	message: ScheduledMessage,
	harness: boolean,
	envelope: AgentMessageEnvelope | null,
): Promise<{ message: ScheduledMessage; stored: string | null } | null> {
	if (!harness) {
		if (message.spilledPath) return { message, stored: null };
		const { text, spilledPath } = await spillOversizedAgentMessage(task, message.text, envelope);
		return { message: { ...message, text, ...(spilledPath ? { spilledPath } : {}) }, stored: null };
	}
	if (!message.spilledPath) return { message, stored: null };
	try {
		const body = await readFile(message.spilledPath, "utf8");
		const { spilledPath: _stored, ...inline } = message;
		return { message: { ...inline, text: body }, stored: message.spilledPath };
	} catch (err) {
		log.warn("A queued message's stored body could not be read", { taskId: task.id.slice(0, 8), error: String(err) });
		return null;
	}
}

/** The conversation's inbox holds the body now; nothing points at its file any more. */
async function discardStoredBody(task: Task, path: string): Promise<void> {
	try {
		await unlink(path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn("Could not remove a delivered message's stored body", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

async function deliverToTarget(
	task: Task,
	message: ScheduledMessage,
	hold: boolean,
	sender?: ExternalSenderStamp,
	releaseCheck?: AgentPromptReleaseCheck,
): Promise<TargetDelivery> {
	// Agent-to-agent traffic is wrapped at delivery time, so the queue (and the
	// card chip that previews it) keeps the plain text the sender wrote.
	const current = !sender && message.source ? await currentSender(message.source) : undefined;
	if (current) message = { ...message, source: current.source };
	const alone = current?.alone ?? false;
	// A self-reminder goes back to the agent that wrote it, and an addressed message
	// to the agent it names, never to a sibling. The hold checks it again at release.
	let target = message.target;
	if (message.author) {
		const resolved = await resolveScheduledMessageAuthorPane(task, message.author);
		if (!resolved.ok) return { delivery: { status: "not-delivered", reason: "pane-absent", detail: resolved.detail }, sent: message };
		target = { kind: "pane", paneId: resolved.paneId };
	}
	// Sized only now that the recipient is known: the primary may have moved between a
	// conversation and a terminal since the message was queued. The spill measures the
	// envelope with `--agent`, the longest it gets, so a pointer fits one pty read.
	const harness = routesToHarness(task, target);
	// A coordinator's picture of the board goes stale between the messages it
	// receives, so a message reaching one ends on what moved meanwhile — once per
	// burst, built when the text is actually typed: the whole board the first time,
	// only the changed rows after, nothing when nothing changed. Empty for any other task.
	const recipient = harness
		? boardRecipientKey(task.id, { conversation: harnessConversationKey(task.id, targetChatId(task, target)) })
		: boardRecipientKey(task.id, target.kind === "pane" ? { pane: target.paneId } : {});
	// A terminal's main agent also gets what it still owes its tasks; a conversation has that in its own digest.
	const obligations = !harness && isCoordinatorTask(task)
		&& (target.kind === "agent" || (target.kind === "pane" && (await recipientRole(task, target.paneId)) === "main"));
	const epilogue: AgentPromptEpilogue = Object.assign(
		(budgetBytes?: number) => coordinatorTrailer(task, recipient, { obligations, budgetBytes }),
		{
			lost: () => {
				forgetBoardBaseline(recipient);
				if (obligations) forgetObligationsShown(boardRecipientKey(task.id));
			},
		},
	);
	const envelope: AgentMessageEnvelope | null = sender
		? { sender, subject: message.subject }
		: message.source ? { source: message.source, subject: message.subject } : null;
	const sized = await sizeForRecipient(task, message, harness, envelope);
	if (!sized) return { delivery: { status: "not-delivered", reason: "backend-failure", detail: "the queued message's stored body could not be read" }, sent: message };
	const atRest = message;
	message = sized.message;
	const text = sender
		? wrapExternalSenderMessage(message.text, sender, message.subject)
		: message.source
			? wrapAgentMessage(message.text, message.source, task.projectId, message.subject, alone)
			: message.text;
	// Held message: nothing is typed until the pane goes quiet. Bursts (one agent
	// writing three in a row, or several peers reporting at once) then become one
	// agent turn, and no text lands in the middle of the user's own line. See
	// agent-message-hold.ts. A conversation has no pane hook to drain into.
	const hook = hold && !harness && !sender && message.source
		? {
			text: await hookText(task, message, message.source, alone, text),
			notice: hookNotice(message.source, message.subject),
			delivered: () => recordHookDelivery(task, message),
		}
		: undefined;
	const harnessOrigin = harness ? harnessMessageOrigin(task, message, sender) : undefined;
	const delivery = await deliverAgentPrompt(task, text, target, { hold, epilogue, author: message.author ?? null, hook, harnessOrigin, harness, releaseCheck });
	// Refused, the stored body is still the only whole copy: the log row keeps pointing at it.
	const refused = delivery.status === "not-delivered";
	if (refused) epilogue.lost?.();
	if (sized.stored && !refused) await discardStoredBody(task, sized.stored);
	if (message.source) announceAgentMessage(task, message, delivery);
	const chatId = targetChatId(task, target);
	const agentRole = chatId ? (primaryChat(task) === chatId ? "main" : "agent") : await recipientRole(task, delivery.paneId);
	return { delivery: agentRole ? { ...delivery, agentRole } : delivery, sent: sized.stored && refused ? atRest : message };
}

/**
 * What a hook drain hands the agent: the whole envelope, body inline, when it fits
 * the hook cap (the pane's one-read limit does not apply to hook context), and
 * the typed envelope with its spill pointer otherwise. Agent traffic only: an
 * external sender's text must not gain the authority hook context reads with.
 */
async function hookText(task: Task, message: ScheduledMessage, source: AgentMessageSource, alone: boolean, typed: string): Promise<string> {
	if (!message.spilledPath) return typed;
	let body: string;
	try {
		body = await readFile(message.spilledPath, "utf8");
	} catch {
		return typed;
	}
	const inline = wrapAgentMessage(body, source, task.projectId, message.subject, alone);
	return inline.length <= AGENT_MESSAGE_HOOK_MAX_CHARS ? inline : typed;
}

/** What the user sees in the pane when the hook hands this message over. */
function hookNotice(source: AgentMessageSource, subject: string | undefined): string {
	const from = `dev3 message from #${source.seq}`;
	return subject ? `${from}: ${subject}` : from;
}

/**
 * The receipt for a message the agent's own tool hook took: proof it reached the
 * agent, which a typed delivery can never give. The reader folds it into the
 * message's own row (`receiptFor`), so the traffic view shows one message, delivered.
 */
function recordHookDelivery(task: Task, message: ScheduledMessage): void {
	void (async () => {
		try {
			const project = await data.getProject(task.projectId);
			appendAgentMessageLogReceipt(project, {
				at: new Date().toISOString(),
				receiptFor: message.id,
				status: "delivered",
				deliveredVia: "hook",
			});
		} catch (err) {
			log.warn("Could not record the hook delivery in the project log", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	})();
}

/**
 * Write the attempt to the project's append-only message log — the only durable
 * record that one task spoke to another.
 *
 * Called from the two OUTCOME points rather than from `deliverToTarget`, because a
 * message can end without ever reaching a pane: a finished task is dropped before
 * delivery is attempted, and "we tried and nothing landed" is exactly the state a
 * user reconstructing a silence needs to find. Every attempt is logged,
 * `not-delivered` included, and the row carries the real verdict, never an intent.
 */
async function recordMessageAttempt(
	task: Task,
	message: ScheduledMessage,
	delivery: MessageDelivery,
	sender?: ExternalSender,
): Promise<void> {
	try {
		const project = await data.getProject(task.projectId);
		const source = message.source;
		appendAgentMessageLog(project, {
			at: new Date().toISOString(),
			...(message.id ? { messageId: message.id } : {}),
			fromTaskId: source?.taskId ?? null,
			fromSeq: source?.seq ?? null,
			...(source?.title ? { fromTitle: source.title } : {}),
			...(sender ? { fromSender: sender.id, fromTitle: sender.label } : {}),
			...(source?.projectId ? { fromProjectId: source.projectId } : {}),
			toTaskId: task.id,
			toSeq: task.seq,
			toTitle: getTaskTitle(task),
			toProjectId: task.projectId,
			// A queued item carries the time it was queued for; an immediate send has none.
			kind: message.at ? "scheduled" : "immediate",
			// Carried from the call site, never inferred here: a null `source` is
			// four different things and only two of them are the user.
			...(message.origin ? { origin: message.origin } : {}),
			...(message.at ? { scheduledFor: message.at } : {}),
			...(message.subject ? { subject: message.subject } : {}),
			body: message.text,
			bodyKind: message.spilledPath ? "spill-pointer" : "text",
			...(message.spilledPath ? { spillPath: message.spilledPath } : {}),
			...(delivery.paneId ? { toPaneId: delivery.paneId } : {}),
			...(delivery.agentRole ? { toAgentRole: delivery.agentRole } : {}),
			status: delivery.status,
			...(delivery.reason ? { reason: delivery.reason } : {}),
			...(delivery.detail ? { detail: delivery.detail } : {}),
		});
	} catch (err) {
		// Logging is observability, never a delivery precondition.
		log.warn("Could not record the message in the project log", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/**
 * Tell the user that one agent wrote to another — the only channel where task
 * traffic happens with no human in the loop. Raised from the single delivery
 * seam, so the immediate `dev3 message` send and a queued "Send later" fire
 * announce identically. Silent for anything the human sent (no `source`) and for
 * a send that landed nowhere; `unconfirmed` still announces, because the text is
 * gone from the queue and the terminal is where it has to be checked, and so does
 * `held` — the traffic is real, it is simply waiting for a quiet pane.
 */
function announceAgentMessage(task: Task, message: ScheduledMessage, delivery: AgentPromptDelivery): void {
	const source = message.source;
	if (!source || delivery.status === "not-delivered") return;
	pushAgentMessage({
		taskId: task.id,
		projectId: task.projectId,
		toSeq: task.seq,
		toTitle: getTaskTitle(task),
		fromSeq: source.seq,
		...(source.title ? { fromTitle: source.title } : {}),
		...(source.projectId ? { fromProjectId: source.projectId } : {}),
		fromTaskId: source.taskId,
		...(source.variantIndex != null ? { fromVariantIndex: source.variantIndex } : {}),
		...(task.variantIndex != null ? { toVariantIndex: task.variantIndex } : {}),
		// The subject is the sender's own one-liner, which is exactly what a preview
		// wants to be. The clamped head of the body is the fallback for a message
		// that predates subjects.
		preview: message.subject ?? messagePreview(message.text),
	});
}

/** Toast + attention for a late-fire or drop. Silent path never calls this. */
function notifyOutcome(
	project: Project,
	task: Task,
	opts: { toast: string; level: "success" | "error" | "info"; reason: string },
): void {
	pushCliToast({
		taskId: task.id,
		projectId: project.id,
		message: opts.toast,
		level: opts.level,
		taskSeq: task.seq,
		taskTitle: getTaskTitle(task),
		projectName: project.name,
	});
	pushCliAttention({ taskId: task.id, projectId: task.projectId, reason: opts.reason });
}

/** Remove one queued message and broadcast the updated task. Returns the updated
 * task, or the input snapshot if the task was consumed mid-fire. */
async function removeFromQueue(project: Project, task: Task, messageId: string): Promise<Task> {
	try {
		const { task: updated } = await data.updateTaskWith<void>(project, task.id, (current) => {
			const queue = current.scheduledMessages ?? [];
			return { updates: { scheduledMessages: queue.filter((m) => m.id !== messageId) }, result: undefined };
		});
		getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
		return updated;
	} catch {
		return task; // task may have been consumed mid-failure; nothing left to update
	}
}

/**
 * Deliver one message (best-effort, even if the agent is mid-generation), then
 * remove it from the queue. A normal successful fire while the app is open is
 * silent; only a late fire (offline catch-up) or a drop (unresolvable target on an
 * active task) raises a toast + attention. Finished tasks are cleaned up silently.
 */
export async function fireScheduledMessage(
	project: Project,
	task: Task,
	message: ScheduledMessage,
	opts: { late: boolean; hold?: boolean },
): Promise<{ delivery: AgentPromptDelivery; task: Task }> {
	let delivery: MessageDelivery = { status: "not-delivered", reason: "pane-absent", detail: "the task is finished" };
	let sent = message;
	if (!isTerminal(task.status)) {
		try {
			// A fire on the clock is message traffic and waits for a quiet pane. The chip's
			// "Send now" is a click, and a click has to do something visible: it opts out.
			({ delivery, sent } = await deliverToTarget(task, message, opts.hold !== false));
		} catch (err) {
			delivery = { status: "not-delivered", reason: "backend-failure", detail: String(err) };
			log.warn("Scheduled message delivery threw", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	}
	await recordMessageAttempt(task, sent, delivery);
	const updated = await removeFromQueue(project, task, message.id);
	// Older versions can leave queues on finished tasks. Ending the recipient's
	// run cancels its reminders; this is cleanup, not a delivery failure.
	if (isTerminal(task.status)) {
		log.info("Scheduled message discarded for finished task", { taskId: task.id.slice(0, 8), messageId: message.id, status: task.status });
		return { delivery, task: updated };
	}
	const preview = messagePreview(sent.text);
	if (delivery.status === "not-delivered") {
		const who = !message.author ? "no live agent" : message.source ? "the addressed agent is gone" : "the agent that scheduled it is gone";
		notifyOutcome(project, task, {
			toast: `Scheduled message not delivered — ${who}: "${preview}"`,
			level: "error",
			reason: `Scheduled message dropped (${who}): "${preview}"`,
		});
	} else if (delivery.status === "unconfirmed") {
		// Never silent. The message is out of the queue whatever happened, so saying
		// nothing would read as "delivered" and the text would be unrecoverable.
		notifyOutcome(project, task, {
			toast: `Scheduled message sent but not confirmed — check the terminal: "${preview}"`,
			level: "info",
			reason: `Scheduled message sent without confirmation (removed from the queue): "${preview}"`,
		});
	} else if (opts.late) {
		// A held message has not been typed yet, so "delivered" would be a lie about
		// where it is — it is in dev3, waiting for the pane to go quiet.
		const what =
			delivery.status !== "held"
				? "delivered late"
				: delivery.reason === AGENT_PROMPT_QUEUED_FOR_HARNESS
					? "fired late, queued for the agent's next turn"
					: "fired late, landing once the terminal is quiet";
		notifyOutcome(project, task, {
			toast: `Scheduled message ${what}: "${preview}"`,
			level: "success",
			reason: `Scheduled message ${what}: "${preview}"`,
		});
	}
	return { delivery, task: updated };
}

/** Shared validation for a message's text; throws a usage-style error. */
function validateText(text: string): string {
	const trimmed = text.trim();
	if (!trimmed) throw new Error("Message text is required");
	if (trimmed.length > MAX_SCHEDULED_MESSAGE_LENGTH) {
		throw new Error(
			`Message too long: ${trimmed.length} chars, and the limit is ${MAX_SCHEDULED_MESSAGE_LENGTH}. ` +
				`Write it to a file and send that path instead.`,
		);
	}
	return trimmed;
}

/**
 * Queue a scheduled message on a task with a live agent. Validates the text, the
 * future time, and the per-task cap, appends the item, broadcasts, and returns
 * the updated task. Shared by the `scheduleMessage` RPC and the CLI socket.
 */
export async function scheduleMessage(
	project: Project,
	task: Task,
	input: {
		text: string;
		at: string;
		target?: ScheduledMessageTarget | null;
		source?: AgentMessageSource | null;
		/** The sender's one-liner; stored with the message and logged at fire time. */
		subject?: string | null;
		/** Set only by a caller that can prove a human queued this. */
		origin?: AgentMessageOrigin;
		/** The agent a self-reminder must return to; see {@link ScheduledMessage.author}. */
		author?: ScheduledMessageAuthor | null;
	},
): Promise<Task> {
	const validated = validateText(input.text);
	if (isTerminal(task.status)) {
		throw new Error("Cannot schedule a message for a completed or cancelled task");
	}
	// Stored at queue time: the queue lives in tasks.json, and 20 pending messages of
	// the full allowed length would put megabytes in there. A terminal recipient gets
	// the pointer; a dev3 conversation gets the body read back (`sizeForRecipient`).
	const { text, spilledPath } = await spillOversizedAgentMessage(
		task,
		validated,
		input.source ? { source: input.source, subject: input.subject } : null,
	);
	const at = new Date(input.at);
	if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) {
		throw new Error("Scheduled message time must be in the future");
	}
	const item: ScheduledMessage = {
		id: crypto.randomUUID(),
		text,
		...(input.subject ? { subject: input.subject } : {}),
		at: at.toISOString(),
		target: normalizeTarget(input.target),
		...(input.source ? { source: input.source } : {}),
		...(input.origin ? { origin: input.origin } : {}),
		...(spilledPath ? { spilledPath } : {}),
		...(input.author ? { author: input.author } : {}),
	};
	const { task: updated } = await data.updateTaskWith<void>(project, task.id, (current) => {
		const queue = current.scheduledMessages ?? [];
		if (queue.length >= MAX_SCHEDULED_MESSAGES_PER_TASK) {
			throw new Error(`Too many pending scheduled messages (max ${MAX_SCHEDULED_MESSAGES_PER_TASK}). Cancel one first.`);
		}
		return { updates: { scheduledMessages: [...queue, item] }, result: undefined };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	log.info("Scheduled message queued", {
		taskId: task.id.slice(0, 8),
		at: item.at,
		target: item.author ? `author ${item.author.paneId}` : item.target.kind,
	});
	return updated;
}

/** Remove one pending scheduled message without delivering it. */
export async function cancelScheduledMessage(project: Project, taskId: string, messageId: string): Promise<Task> {
	const task = await data.getTask(project, taskId);
	return removeFromQueue(project, task, messageId);
}

/**
 * `dev3 message --cancel <id>`: remove one pending message named by its id or a
 * unique prefix of it. Resolved inside the tasks-file lock, so "not found" is the
 * truth at removal time — a message that already fired reports not found instead
 * of a cancel that never happened. One that is mid-delivery cannot be recalled.
 */
export async function cancelScheduledMessageByRef(
	project: Project,
	taskId: string,
	ref: string,
): Promise<{ task: Task; message: ScheduledMessage }> {
	const needle = ref.trim().toLowerCase();
	if (!needle) throw new Error("A scheduled message id is required");
	const { task, result } = await data.updateTaskWith<ScheduledMessage>(project, taskId, (current) => {
		const queue = current.scheduledMessages ?? [];
		const matches = queue.filter((m) => m.id.toLowerCase().startsWith(needle));
		if (matches.length === 0) {
			throw new Error(`No pending scheduled message ${ref} on this task (it may have fired already). List them with: dev3 message --list`);
		}
		if (matches.length > 1) throw new Error(`Scheduled message id ${ref} is ambiguous — pass more characters.`);
		const [message] = matches;
		return { updates: { scheduledMessages: queue.filter((m) => m.id !== message.id) }, result: message };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	log.info("Scheduled message cancelled", { taskId: task.id.slice(0, 8), messageId: result.id.slice(0, 8) });
	return { task, message: result };
}

/**
 * Send now on a saved draft or a queued message, clicked while the pane it goes to shows
 * a prompt (#2342). The item stays on disk and is sent (held) once that pane's prompt
 * closes: holding it in memory instead would lose the user's text to a restart or a dead
 * pane. In memory itself, keyed per item so a re-click registers it once; a restart
 * forgets the intent, never the text.
 */
const sendsAfterPrompt = new Map<string, { taskId: string; paneId: string; send: () => Promise<void> }>();

agentPromptLedger.onPromptClosed((taskId, paneId) => {
	for (const [key, pending] of sendsAfterPrompt) {
		if (pending.taskId !== taskId || pending.paneId !== paneId) continue;
		sendsAfterPrompt.delete(key);
		void pending.send().catch((err) => log.warn("Send after prompt failed", { taskId: taskId.slice(0, 8), error: String(err) }));
	}
});

/** Leave the item where it is and send it when `paneId`'s prompt closes; true when that is what happened. */
async function deferBehindPrompt(task: Task, target: ScheduledMessageTarget, key: string, send: () => Promise<void>): Promise<boolean> {
	if (isTerminal(task.status)) return false;
	const paneId = await handoffPaneBehindPrompt(task, target);
	if (!paneId) return false;
	sendsAfterPrompt.set(key, { taskId: task.id, paneId, send });
	log.info("Send now waits behind the agent's prompt; the item stays saved", { taskId: task.id.slice(0, 8), key: key.split(":").pop() ?? "" });
	await announceHeldBehindPrompt(task);
	return true;
}

/** Test seam: how many items wait for a prompt to close. */
export function sendsAfterPromptCount(): number {
	return sendsAfterPrompt.size;
}

/** Deliver a pending scheduled message immediately and remove it (chip "Send now"). */
export async function sendScheduledMessageNow(project: Project, taskId: string, messageId: string): Promise<Task> {
	const task = await data.getTask(project, taskId);
	const message = (task.scheduledMessages ?? []).find((m) => m.id === messageId);
	if (!message) throw new Error("Scheduled message not found");
	if (await deferBehindPrompt(task, await scheduledMessagePaneTarget(task, message), `${taskId}:message:${messageId}`, () => sendQueuedAfterPrompt(project, taskId, messageId))) {
		return task;
	}
	const { task: updated } = await fireScheduledMessage(project, task, message, { late: false, hold: false });
	return updated;
}

/** Where a queued message would go: its author's own pane, else its target. */
async function scheduledMessagePaneTarget(task: Task, message: ScheduledMessage): Promise<ScheduledMessageTarget> {
	if (!message.author) return normalizeTarget(message.target);
	const resolved = await resolveScheduledMessageAuthorPane(task, message.author);
	return resolved.ok ? { kind: "pane", paneId: resolved.paneId } : normalizeTarget(message.target);
}

/** The prompt closed: fire the message if its own clock has not already. */
async function sendQueuedAfterPrompt(project: Project, taskId: string, messageId: string): Promise<void> {
	const task = await data.getTask(project, taskId);
	const message = (task.scheduledMessages ?? []).find((m) => m.id === messageId);
	if (message) await fireScheduledMessage(project, task, message, { late: false, hold: true });
}

/**
 * Send `text` to a task's agent/pane right now without queueing (the CLI bare
 * `dev3 message "text"` form).
 *
 * Throws ONLY when nothing was sent, because a caller that catches reports a failure
 * and re-sends — and a re-send into a live agent is a double submit. An unconfirmed
 * send is therefore returned, not thrown, and the caller must say so out loud.
 *
 * `hold` defaults to true — the CLI path, where a burst of peer messages must become
 * one turn and nothing may land in the middle of the user's line (issue #1495). A
 * caller acting on a click the user just made passes `hold: false`: the user is
 * watching that pane and expects to see their text go in, so a hold reads to them as
 * a button that did nothing.
 */
export async function sendMessageImmediately(
	task: Task,
	text: string,
	target?: ScheduledMessageTarget | null,
	source?: AgentMessageSource | null,
	opts: {
		hold?: boolean;
		subject?: string | null;
		origin?: AgentMessageOrigin;
		author?: ScheduledMessageAuthor | null;
		/** A registered external sender wrote it (`--as-sender`); wins over `source`. */
		externalSender?: ExternalSender | null;
		/** Re-asked when a held terminal message is released (`AgentPromptReleaseCheck`). */
		releaseCheck?: AgentPromptReleaseCheck;
	} = {},
): Promise<MessageDelivery & { spilledPath: string | null; messageId: string }> {
	const trimmed = validateText(text);
	if (isTerminal(task.status)) {
		throw new Error("Cannot send a message to a completed or cancelled task");
	}
	const id = crypto.randomUUID();
	const external = opts.externalSender ?? null;
	const stamp = external ? { id: external.id, label: external.label, messageId: id } : undefined;
	const origin: AgentMessageOrigin | undefined = external ? "external-sender" : opts.origin;
	// The whole body: `deliverToTarget` spills it only for a terminal recipient.
	const message: ScheduledMessage = {
		id,
		text: trimmed,
		...(opts.subject ? { subject: opts.subject } : {}),
		at: "",
		target: normalizeTarget(target),
		...(source && !external ? { source } : {}),
		...(origin ? { origin } : {}),
		...(opts.author ? { author: opts.author } : {}),
	};
	const { delivery, sent } = await deliverToTarget(task, message, opts.hold !== false, stamp, opts.releaseCheck);
	await recordMessageAttempt(task, sent, delivery, external ?? undefined);
	if (delivery.status === "not-delivered") {
		// A bound message says which agent is gone; a bare refusal keeps the old wording.
		const why = message.author || delivery.reason === "pane-absent" ? delivery.detail : undefined;
		throw new Error(`Could not deliver the message — ${why ?? "the task has no live agent session."}`);
	}
	return { ...delivery, spilledPath: sent.spilledPath ?? null, messageId: id };
}

/**
 * Save the task's message draft, or clear it when `text` is blank (#2281). A caller that
 * passes the `updatedAt` it last saw gets a compare-and-set. An autosave that finds the
 * draft moved on (a stop-send claimed it) keeps the text as a note, never re-armed; a
 * `strict` save (a button, Undo) refuses instead, so nothing is sent twice or overwritten.
 */
export async function saveMessageDraft(
	project: Project,
	taskId: string,
	input: { text: string; sendOnStop?: boolean; expectedUpdatedAt?: string | null; strict?: boolean },
): Promise<Task> {
	if (input.text.length > MAX_SCHEDULED_MESSAGE_LENGTH) {
		throw new Error(`Draft too long: ${input.text.length} chars, and the limit is ${MAX_SCHEDULED_MESSAGE_LENGTH}.`);
	}
	const { task: updated, result: refused } = await data.updateTaskWith<boolean>(project, taskId, (current) => {
		const stale = input.expectedUpdatedAt !== undefined && (current.messageDraft?.updatedAt ?? null) !== input.expectedUpdatedAt;
		if (stale && input.strict) return { updates: {}, result: true };
		// Clearing a draft that moved on would delete text this window never saw.
		if (stale && !input.text.trim()) return { updates: {}, result: false };
		if (stale && input.sendOnStop) log.info("Draft changed since the window read it; saving it disarmed", { taskId: taskId.slice(0, 8) });
		const armed = !!input.sendOnStop && !stale;
		const draft: TaskMessageDraft | null = input.text.trim()
			? { text: input.text, ...(armed ? { sendOnStop: true } : {}), updatedAt: new Date().toISOString() }
			: null;
		return { updates: { messageDraft: draft }, result: false };
	});
	if (refused) throw new Error(MESSAGE_DRAFT_CHANGED_ERROR);
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	return updated;
}

/**
 * Take the draft off the task under the tasks lock, so exactly one send path owns
 * it: a held stop-send and a click on Send now can never both deliver it.
 */
async function claimDraft(
	project: Project,
	taskId: string,
	accept: (draft: TaskMessageDraft, task: Task) => boolean,
): Promise<{ task: Task; draft: TaskMessageDraft | null }> {
	const { task, result } = await data.updateTaskWith<TaskMessageDraft | null>(project, taskId, (current) => {
		const draft = current.messageDraft;
		if (!draft?.text.trim() || !accept(draft, current)) return { updates: {}, result: null };
		return { updates: { messageDraft: null }, result: draft };
	});
	if (result) getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	return { task, draft: result };
}

/**
 * A send failed: put the text back, unless the user already wrote a new draft. A failed
 * stop-send comes back disarmed (it would only fail again); a failed Send now keeps its arming.
 */
async function restoreDraft(project: Project, taskId: string, draft: TaskMessageDraft, opts: { keepArmed: boolean }): Promise<void> {
	const armed = opts.keepArmed && draft.sendOnStop ? { sendOnStop: true } : {};
	const { task } = await data.updateTaskWith<void>(project, taskId, (current) => ({
		updates: current.messageDraft ? {} : { messageDraft: { text: draft.text, ...armed, updatedAt: draft.updatedAt } },
		result: undefined,
	}));
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
}

/**
 * Send the saved draft right now (a click: no hold). Throws when nothing was sent,
 * and the draft is then back on the task.
 */
export async function sendMessageDraft(project: Project, taskId: string): Promise<Task> {
	const current = await data.getTask(project, taskId);
	const saved = current.messageDraft;
	if (saved?.text.trim() && await deferBehindPrompt(current, { kind: "agent" }, `${taskId}:draft`, () => sendDraftAfterPrompt(project, taskId, saved.updatedAt))) {
		return current;
	}
	const { task, draft } = await claimDraft(project, taskId, () => true);
	if (!draft) throw new Error("There is no message draft to send");
	try {
		await sendMessageImmediately(task, draft.text, null, null, { hold: false, origin: "user" });
	} catch (err) {
		await restoreDraft(project, taskId, draft, { keepArmed: true });
		throw err;
	}
	return data.getTask(project, taskId);
}

/**
 * The prompt closed: send the draft the user clicked Send now on, through the hold. A
 * draft edited since is a new text the user has not sent, so it stays.
 */
async function sendDraftAfterPrompt(project: Project, taskId: string, updatedAt: string): Promise<void> {
	const { task, draft } = await claimDraft(project, taskId, (d, t) => d.updatedAt === updatedAt && !isTerminal(t.status));
	if (!draft) return;
	try {
		await sendMessageImmediately(task, draft.text, null, null, { hold: true, origin: "user" });
	} catch (err) {
		await restoreDraft(project, taskId, draft, { keepArmed: true });
		notifyOutcome(project, task, {
			toast: `Draft not sent, it is still saved — ${err instanceof Error ? err.message : String(err)}`,
			level: "error",
			reason: `Draft not sent after the prompt closed (still saved): ${err instanceof Error ? err.message : String(err)}`,
		});
	}
}

/**
 * The agent finished its turn (the card reached Your Review): send an armed draft. It
 * goes through the hold because the user may be typing in that pane. A failed send puts
 * the text back, disarmed.
 */
export async function fireArmedMessageDraft(project: Project, taskId: string): Promise<void> {
	const { task, draft: armed } = await claimDraft(project, taskId, (d, t) => !!d.sendOnStop && !isTerminal(t.status));
	if (!armed) return;
	try {
		await sendMessageImmediately(task, armed.text, null, null, { hold: true, origin: "user" });
		log.info("Armed message draft sent", { taskId: taskId.slice(0, 8) });
	} catch (err) {
		await restoreDraft(project, taskId, armed, { keepArmed: false });
		log.warn("Armed message draft not sent", { taskId: taskId.slice(0, 8), error: String(err) });
		notifyOutcome(project, task, {
			toast: `Draft not sent, it is still saved — ${err instanceof Error ? err.message : String(err)}`,
			level: "error",
			reason: `Draft not sent when the agent stopped: "${messagePreview(armed.text)}"`,
		});
	}
}

/**
 * Fires "Send later" scheduled messages (see {@link Task.scheduledMessages}).
 * One-shot like deferred launches: an item whose time passed while the app was
 * offline fires on the first tick after startup (late + notify) rather than
 * being lost. Best-effort delivery — a busy agent still receives the input.
 */
export function startScheduledMessageScheduler(): void {
	if (timer) return;
	log.info("Scheduled-message scheduler started", { tickMs: TICK_INTERVAL_MS });
	// First tick runs immediately: it is also the offline late-fire catch-up.
	void tick();
	timer = setInterval(() => void tick(), TICK_INTERVAL_MS);
}

export function stopScheduledMessageScheduler(): void {
	if (timer) {
		clearInterval(timer);
		timer = null;
	}
	firstTick = true;
}

async function tick(): Promise<void> {
	if (tickInFlight) return; // never overlap ticks — the double-fire guard
	tickInFlight = true;
	const late = firstTick;
	firstTick = false;
	try {
		const projects = [...await data.loadProjects(), ...await data.loadVirtualProjects()];
		for (const project of projects) {
			try {
				await tickProject(project, late);
			} catch (err) {
				log.error("Scheduled-message tick failed for project", { projectId: project.id, error: String(err) });
			}
		}
	} catch (err) {
		log.error("Scheduled-message tick failed", { error: String(err) });
	} finally {
		tickInFlight = false;
	}
}

async function tickProject(project: Project, late: boolean): Promise<void> {
	const tasks = await data.loadTasks(project);
	const now = Date.now();
	for (const task of tasks) {
		const queue = task.scheduledMessages;
		if (!queue || queue.length === 0) continue;
		for (const message of queue) {
			const at = new Date(message.at).getTime();
			if (!Number.isFinite(at)) {
				log.error("Scheduled message has an unparseable time; dropping it", { taskId: task.id.slice(0, 8), at: message.at });
				await removeFromQueue(project, task, message.id);
				continue;
			}
			if (at > now && !isTerminal(task.status)) continue;
			try {
				await fireScheduledMessage(project, task, message, { late });
			} catch (err) {
				// A permanently-failing item must not retry every tick forever.
				log.error("Scheduled message fire failed; dropping", { taskId: task.id.slice(0, 8), error: String(err) });
				await removeFromQueue(project, task, message.id);
			}
		}
	}
}
