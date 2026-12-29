import {
	type AgentMessageSource,
	type ReplySender,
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
	parentTaskIdOf,
} from "../shared/types";
import * as data from "./data";
import { AGENT_PROMPT_CLAUDE_MOD, AGENT_PROMPT_HARNESS_FULL, AGENT_PROMPT_HELD_BY_PEER, AGENT_PROMPT_QUEUED_FOR_HARNESS, AGENT_PROMPT_QUEUED_IN_CLAUDE, type AgentPromptDelivery } from "../shared/agent-prompt-delivery";
import type { AgentMessageOrigin } from "../shared/agent-message-log";
import { type AgentPromptEpilogue, announceHeldBehindPrompt, deliverAgentPrompt, handoffPaneBehindPrompt, type AgentPromptReleaseCheck, withEpilogue } from "./agent-prompt-delivery";
import { agentPromptLedger } from "./agent-prompt-ledger";
import { boardRecipientKey, forgetBoardBaseline, forgetObligationsShown } from "./coordinator-board-baselines";
import { coordinatorTrailer } from "./coordinator-obligations";
import { harnessConversationKey } from "../shared/harness-chats";
import { chatAgentHandle } from "../shared/agent-handle";
import { formatTaskRefFor } from "../shared/task-refs";
import { agentMessageView, type ExternalSenderStamp, wrapAgentMessage, wrapExternalSenderMessage, wrapReminderMessage } from "../shared/agent-message-envelope";
import type { HarnessInboxOrigin } from "../shared/harness-conversation";
import { primaryChat, routesToHarness, speaksForTask, targetChatId } from "./harness-sender";
import type { ExternalSender } from "../shared/external-senders";
import { type AgentMessageEnvelope, discardMessageBody, pointerSource, saveMessageBody, spillOversizedAgentMessage } from "./agent-message-spill";
import { deliverClaudeNotice, deliverClaudePeerMessage, replyMayStillArrive, resolveClaudePeerRoute, settleEndedClaudeSessions, takePeerTurn } from "./claude-peer-delivery";
import { appendAgentMessageLog, appendAgentMessageLogReceipt } from "./agent-message-log";
import { heldCopyFate } from "./held-copies";
import { AGENT_MESSAGE_HOOK_MAX_CHARS, HELD_MESSAGE_WITHDRAWN, type HeldMessageFate } from "./agent-message-hold";
import { readFile } from "node:fs/promises";
import { resolveScheduledMessageAuthorPane } from "./scheduled-message-author";
import { type AgentPaneRole, agentPaneRoles, isSoleMainAgent, resolveMainAgentTarget } from "./agent-message-target";
import { type ReminderResolution, replyReminderDeliveryTime, replyReminderDigestSubject, replyReminderDigestText } from "../shared/reply-reminder";
import {
	boundToItsAgent,
	type MessageDestination,
	type ReplyReminderReceipt,
	type ReplyReminderRequest,
	addReplyReminder,
	claimWholeDigest,
	dropOrphanedReminder,
	dropUnsentReminder,
	type ReplyLanding,
	dropFinishedRecipients,
	reminderAddressee,
	reminderStillWaits,
	replySenderOf,
	requireReminderRoom,
	resolveReminder,
	returnQueued,
	settleResolvedReminders,
	startReplyReminder,
	takeQueued,
	withReminderLock,
} from "./reply-reminders";
// Import push via the barrel (not ./rpc-handlers/shared) so tests that mock
// `../rpc-handlers` — e.g. the cli-socket lost-update race suites, which reach
// this module through cli-socket-server — don't load the real Electrobun-backed
// shared module. Used lazily (inside functions), so the git-operations ↔ this
// module ↔ barrel import cycle is resolved safely at call time.
import { getPushMessage, pushAgentMessage, pushCliAttention, pushCliToast } from "./rpc-handlers";
import { createLogger } from "./logger";
import { traceJob } from "./stall-breadcrumbs";
import { restartGate } from "./restart-gate";
import { withdrawCompletionRequest } from "./agent-requests";
import { noteLastWord } from "./task-last-word";
import { recipientTurnRunning } from "./agent-turn-running";
import { onAgentTurnEnded } from "./turn-end-feed";
import { type AfterTurn, fileTurnEndNotice, keepsTurnEndNotices } from "./turn-end-notices";
import { countUserMessage } from "./attention-counts";
import { OWN_AGENT_NAME } from "../shared/own-agent-name";

const log = createLogger("scheduled-message-scheduler");

/** How often the scheduler wakes up to check for due scheduled messages. */
const TICK_INTERVAL_MS = 30_000;

let timer: ReturnType<typeof setTimeout> | null = null;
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

/** The task's own agent set it: a proven self-reminder, or dev3's one nudge about a missing reply. */
const isOwnReminder = (message: ScheduledMessage): boolean => !message.source && (!!message.selfReminder || !!message.replyReminder);

/** Only an explicit user origin identifies a human. A missing sender also occurs on automated deliveries. */
function harnessMessageOrigin(task: Task, message: ScheduledMessage, sender: ExternalSenderStamp | undefined): HarnessInboxOrigin | undefined {
	if (sender) {
		return { kind: "agent-message", from: { kind: "external", id: sender.id, label: sender.label }, ...(message.subject ? { subject: message.subject } : {}), body: message.text };
	}
	if (isOwnReminder(message)) {
		return { kind: "agent-message", from: { kind: "reminder", label: "Own reminder" }, ...(message.subject ? { subject: message.subject } : {}), body: message.text };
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
 * inbox and a Claude session through dev3's mod, so a body a queued message keeps at rest is read back and handed over as text; a terminal can
 * only be typed one read at a time, so it gets the spill pointer. `stored` names a body file that the
 * conversation's inbox makes redundant once it took the text. Null: the stored body is unreadable.
 */
async function sizeForRecipient(
	task: Task,
	message: ScheduledMessage,
	takesWhole: boolean,
	envelope: AgentMessageEnvelope | null,
): Promise<{ message: ScheduledMessage; stored: string | null } | null> {
	if (!takesWhole) {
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

/**
 * Whether an agent or dev3 itself wrote this, not the user in the app. Only such traffic goes through dev3's mod, where
 * Claude reads it as a plugin's message. `fromCli`: a `dev3 message` whose sender nothing else identifies.
 */
function isPeerTraffic(message: ScheduledMessage, sender: ExternalSenderStamp | undefined, fromCli: boolean): boolean {
	if (message.origin === "user") return false;
	return fromCli || !!(sender || message.source || message.author || message.replyReminder || message.at || message.origin === "dev3");
}

/** Somebody's message is new work: it withdraws an open completion request. dev3's own notices and self-reminders are not. */
function noteNewWork(task: Task, message: ScheduledMessage, outside: boolean): void {
	const { source } = message;
	if (message.origin === "dev3" || message.selfReminder || (message.origin !== "user" && !source && !outside)) return;
	if (message.origin === "user") {
		noteLastWord(task.id, "user");
		countUserMessage(task, routesToHarness(task, message.target) ? "dev3" : "terminal");
	} else if (source && (source.role === "coordinator" || source.taskId === parentTaskIdOf(task))) noteLastWord(task.id, "coordinator");
	withdrawCompletionRequest(task.id);
}

/** How a delivery treats a running turn. Neither: it goes at once, whatever the agent is doing. */
interface TurnRule {
	/** It waits for the end of a running turn. */
	afterTurn?: AfterTurn;
	/** The turn is over and these are the notices that waited. Null: nobody hears what becomes of them. */
	released?: HeldMessageFate | null;
}

async function deliverToTarget(
	task: Task,
	message: ScheduledMessage,
	hold: boolean,
	sender?: ExternalSenderStamp,
	releaseCheck?: AgentPromptReleaseCheck,
	fromCli = false,
	fromPage = false,
	rule: TurnRule = {},
): Promise<TargetDelivery> {
	const arrivedAt = Date.now();
	const release = isPeerTraffic(message, sender, fromCli) ? await takePeerTurn(task.id) : null;
	try {
		const sent = await deliverInTurn(task, message, hold, sender, releaseCheck, release && { arrivedAt, release }, fromPage, rule);
		if (sent.delivery.status !== "not-delivered") noteNewWork(task, message, !!sender || fromCli);
		return sent;
	} finally {
		release?.();
	}
}

/** `turn`: set for peer traffic only; released as soon as nothing later can overtake this message. */
async function deliverInTurn(
	task: Task,
	message: ScheduledMessage,
	hold: boolean,
	sender: ExternalSenderStamp | undefined,
	releaseCheck: AgentPromptReleaseCheck | undefined,
	turn: { arrivedAt: number; release: () => void } | null,
	fromPage: boolean,
	{ afterTurn, released }: TurnRule,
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
	const route = !harness && turn ? await resolveClaudePeerRoute(task, target, message.author ?? null, turn.arrivedAt) : null;
	if (route?.kind !== "mod") turn?.release();
	if (route?.kind === "refused") return { delivery: route.delivery, sent: message };
	const mod = route?.kind === "mod" ? route : null;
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
	const reminderId = message.startsReminder?.messageId;
	const envelope: AgentMessageEnvelope | null = sender
		? { sender, subject: message.subject }
		: message.source ? { source: message.source, subject: message.subject, ...(reminderId ? { reminderId } : {}) } : null;
	const sized = await sizeForRecipient(task, message, harness || !!mod, envelope);
	if (!sized) return { delivery: { status: "not-delivered", reason: "backend-failure", detail: "the queued message's stored body could not be read" }, sent: message };
	const atRest = message;
	message = sized.message;
	const text = sender
		? wrapExternalSenderMessage(message.text, sender, message.subject)
		: message.source
			? wrapAgentMessage(message.text, message.spilledPath && reminderId ? pointerSource(message.source) : message.source, task.projectId, message.subject, alone, isCoordinatorTask(task), reminderId)
			: harness && isOwnReminder(message)
				? wrapReminderMessage(message.text, message.subject)
				: message.text;
	const notice = !!afterTurn || released !== undefined;
	// What another store can send again after a restart, or the user wrote, waits there instead.
	if (afterTurn && !harness && !releaseCheck && message.origin !== "user" && keepsTurnEndNotices()) {
		const main = target.kind === "agent" && !mod ? await resolveMainAgentTarget(task) : null;
		if (main && !main.ok) return { delivery: { status: "not-delivered", reason: "pane-absent", detail: main.detail }, sent: message };
		const delivery = fileTurnEndNotice(task, { ...message, text, target }, afterTurn);
		if (sized.stored) await discardMessageBody(sized.stored);
		if (message.source) announceAgentMessage(task, message, delivery);
		return { delivery, sent: message };
	}
	// Held message: nothing is typed until the pane goes quiet. Bursts (one agent
	// writing three in a row, or several peers reporting at once) then become one
	// agent turn, and no text lands in the middle of the user's own line. See
	// agent-message-hold.ts. A conversation has no pane hook to drain into.
	const hook = hold && !harness && !mod && !sender && !notice && message.source
		? {
			text: await hookText(task, message, message.source, alone, text),
			notice: hookNotice(message.source, message.subject),
			delivered: () => recordHookDelivery(task, message),
		}
		: undefined;
	const settle = message.resolves
		? () => {
			// Taken while the turn still holds the restart, so none slips in before the reminder ends on disk.
			const lease = restartGate.hold(`reply-reminder:${message.id}`);
			void settleResolvedReminders(task.projectId, task.id, message.id)
				.catch((err) => log.warn("Could not end the reminder a message resolves", { taskId: task.id.slice(0, 8), error: String(err) }))
				.finally(() => lease.release());
		}
		: undefined;
	const outcome: HeldMessageFate | undefined = released ?? (settle ? { landed: settle } : message.origin === "user" ? heldCopyFate(task, atRest.text) : undefined);
	const fate: HeldMessageFate | undefined = notice && !harness ? { ...outcome, afterTurn: true } : outcome;
	const harnessOrigin = harness ? fromPage ? "user" : harnessMessageOrigin(task, message, sender) : undefined;
	const bodyPath = mod ? sized.stored ?? await saveMessageBody(task, message.text) : sized.stored;
	const answer = mod
		? await (notice ? deliverClaudeNotice : deliverClaudePeerMessage)(task, mod, { id: message.id, text: await withEpilogue(text, epilogue), bodyPath }, releaseCheck, turn?.release)
		: await deliverAgentPrompt(task, text, target, { hold, epilogue, author: message.author ?? null, hook, harnessOrigin, harness, releaseCheck, ...(fate ? { fate } : {}), ...(harness ? { messageId: message.id } : {}), ...(message.composed ? { composed: true as const } : {}), ...(harness && afterTurn ? { afterTurn: afterTurn.about ? { about: afterTurn.about } : {} } : {}) });
	// Until Claude confirms it, the saved text is the only whole copy, so the log row has to name it.
	const kept = mod && bodyPath && answer.status !== "delivered";
	const delivery = kept ? { ...answer, detail: `${answer.detail ?? "not confirmed"}. Its full text is in ${bodyPath}` } : answer;
	// Refused, the stored body is still the only whole copy: the log row keeps pointing at it.
	const refused = delivery.status === "not-delivered";
	if (refused) epilogue.lost?.();
	if (bodyPath && !refused && !kept) await discardMessageBody(bodyPath);
	if (message.source) announceAgentMessage(task, message, delivery);
	const chatId = targetChatId(task, target);
	const agentRole = chatId ? (primaryChat(task) === chatId ? "main" : "agent") : await recipientRole(task, delivery.paneId);
	return { delivery: agentRole ? { ...delivery, agentRole } : delivery, sent: sized.stored && refused ? atRest : message };
}

/** The notices that waited for this pane's turn to end, as one message (`turn-end-notices.ts`). */
export function deliverReleasedNotices(task: Task, message: ScheduledMessage, releaseCheck?: AgentPromptReleaseCheck, fate: HeldMessageFate | null = null): Promise<TargetDelivery> {
	return deliverToTarget(task, message, true, undefined, releaseCheck, false, false, { released: fate });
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
	const inline = wrapAgentMessage(body, source, task.projectId, message.subject, alone, isCoordinatorTask(task), message.startsReminder?.messageId);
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
	/** `clock`: its time came by itself, so it waits for the end of a running turn. */
	opts: { late: boolean; hold?: boolean; clock?: true },
): Promise<{ delivery: AgentPromptDelivery; task: Task }> {
	if (message.replyReminder) return withReminderLock([task.id], async () => fireReminderDigest(project, task, await reminderAddressee(task, message), new Set([message.id]), !!opts.clock));
	const link = message.startsReminder;
	if (!message.resolves && !link) return fireQueuedMessage(project, task, message, opts);
	return withReminderLock([task.id, ...(link ? [link.taskId] : [])], async () => {
		if (!link || await reminderStillWaits(link)) return fireQueuedMessage(project, task, message, opts);
		const { startsReminder: _cancelled, ...plain } = message;
		return fireQueuedMessage(project, task, plain, opts);
	});
}

/** The recipient's own words for a refusal, written to be shown; other failures get the caller's wording. */
const namedRefusal = (delivery: AgentPromptDelivery): string | undefined =>
	delivery.reason === AGENT_PROMPT_CLAUDE_MOD || delivery.reason === "harness-refused" || delivery.reason === AGENT_PROMPT_HARNESS_FULL ? delivery.detail : undefined;

/** Long enough for a night with nobody at the machine. */
const FULL_INBOX_RETRY_MS = 24 * 60 * 60_000;

/** When each due message first met a full inbox. In memory: a restart starts the wait over, and never loses the message. */
const waitingForRoom = new Map<string, number>();

/** True while a message refused by a full inbox stays queued for the next tick. The inbox files a message id once, so offering it again never sends it twice. */
function waitsForRoom(message: ScheduledMessage, delivery: MessageDelivery): boolean {
	if (delivery.reason !== AGENT_PROMPT_HARNESS_FULL) {
		waitingForRoom.delete(message.id);
		return false;
	}
	// Sent ahead of its time by a click: its own time is still to come.
	if (new Date(message.at).getTime() > Date.now()) return true;
	const since = waitingForRoom.get(message.id) ?? Date.now();
	waitingForRoom.set(message.id, since);
	if (Date.now() - since < FULL_INBOX_RETRY_MS) return true;
	waitingForRoom.delete(message.id);
	return false;
}

/** The agent that scheduled a dropped message hears of it, with the text: a toast alone is lost on a user who is away. */
async function tellSenderDropped(project: Project, task: Task, message: ScheduledMessage, why: string): Promise<void> {
	const { source } = message;
	if (!source) return;
	try {
		const { resolveTaskAcrossProjects } = await import("./cli-socket/task-resolution");
		const sender = (await resolveTaskAcrossProjects(source.taskId))?.task;
		if (!sender || isTerminal(sender.status)) return;
		const ref = formatTaskRefFor(task.seq, project.id, sender.projectId);
		await sendMessageImmediately(sender, `[dev3] Your scheduled message to ${ref} was not delivered and dev3 no longer tries: ${why}\n\nIts text:\n${message.text}`, source.chatId ? { kind: "pane", paneId: chatAgentHandle(source.chatId) } : null, null, {
			subject: `Scheduled message to ${ref} dropped`, origin: "dev3", afterTurn: {}, ...(source.agent && !source.chatId ? { author: source.agent } : {}),
		});
	} catch (err) {
		log.warn("Could not tell a sender that its scheduled message was dropped", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

const destinationOf = (message: ScheduledMessage, delivery: MessageDelivery): MessageDestination => ({
	target: message.target,
	...(delivery.paneId ? { paneId: delivery.paneId } : {}),
});

/**
 * The digest each agent has waiting for a quiet pane, by task and addressee. Its reminders stay
 * on disk until it is typed, so a restart fires them again; this only stops the next ticks from
 * doing so. A hold can die without a word, hence the expiry. A newer digest replaces the older
 * one, which then withdraws at its release.
 */
const heldDigests = new Map<string, { ids: ReadonlySet<string>; at: number }>();
const HELD_REMINDER_RETRY_MS = 30 * 60_000;

/** Every expired reminder of `task`, in one message per agent that set them. */
async function fireReplyReminders(project: Project, task: Task, expired: readonly ScheduledMessage[]): Promise<void> {
	await withReminderLock([task.id], async () => {
		const groups = new Map<string, ScheduledMessage[]>();
		for (const message of expired) {
			const addressee = await reminderAddressee(task, message);
			groups.set(addressee, [...(groups.get(addressee) ?? []), message]);
		}
		for (const [addressee, group] of groups) {
			try {
				await fireReminderDigest(project, task, addressee, new Set(group.map((m) => m.id)), true);
			} catch (err) {
				// A permanently-failing digest must not retry every tick forever.
				log.error("Reply reminders could not be sent; dropping", { taskId: task.id.slice(0, 8), error: String(err) });
				await takeQueued(project, task.id, (m) => group.some((g) => g.id === m.id));
			}
		}
	});
}

/**
 * The deadlines passed with no final reply delivered; one still on its way does not hold them
 * back, since it may never land. The records are claimed under the tasks-file lock at the
 * moment of typing: a final reply that lands or a cancel during the hold takes its own line
 * out, two processes cannot both type one, and nothing retries it afterwards.
 */
async function fireReminderDigest(...args: Parameters<typeof fireReminderDigestNow>): ReturnType<typeof fireReminderDigestNow> {
	const lease = restartGate.admit(`reply-reminders:${args[1].id}`);
	// Nothing is claimed yet, so the reminders wait on disk for the next start.
	if (!lease) return { delivery: { status: "not-delivered", detail: "dev3 is restarting" }, task: args[1] };
	try {
		return await fireReminderDigestNow(...args);
	} finally {
		lease.release();
	}
}

async function fireReminderDigestNow(project: Project, before: Task, addressee: string, due: ReadonlySet<string>, clock: boolean, logged: ReadonlySet<string> = new Set()): Promise<{ delivery: AgentPromptDelivery; task: Task }> {
	await dropFinishedRecipients(project, before.id, due);
	// Read again: a tick's own copy is as old as everything it delivered before this.
	const task = await data.getTask(project, before.id);
	const nothing = (detail: string) => ({ delivery: { status: "not-delivered", detail } as AgentPromptDelivery, task });
	const pending = (task.scheduledMessages ?? []).filter((m) => due.has(m.id) && m.replyReminder && !m.replyReminder.awaitingMessageId);
	if (pending.length === 0) return nothing("resolved or cancelled");
	const key = `${task.id}:${addressee}`;
	const held = heldDigests.get(key);
	if (held && Date.now() - held.at < HELD_REMINDER_RETRY_MS && pending.every((m) => held.ids.has(m.id))) return nothing("already waiting for a quiet pane");

	const take = () => takeQueued(project, task.id, (m) => due.has(m.id) && !!m.replyReminder && !m.replyReminder.awaitingMessageId);
	if (isTerminal(task.status)) {
		await take();
		return nothing("the task is finished");
	}
	const reportUndelivered = (delivery: AgentPromptDelivery, text: string) => {
		const why = namedRefusal(delivery) ?? "the agent that set it is gone";
		notifyOutcome(project, task, {
			toast: `Reply reminder not delivered — ${why}: "${messagePreview(text)}"`,
			level: "error",
			reason: `Reply reminder dropped (${why}): "${messagePreview(text)}"`,
		});
	};
	/** `notes`: as each agent may read them, all left out, or not mentioned at all (the log can be copied to a folder others read). */
	const compose = (group: readonly ScheduledMessage[], notes: "own" | "withheld" | "none"): ScheduledMessage => {
		const [first] = group;
		const items = group.map((m) => {
			const { note, sentAt } = m.replyReminder!;
			const shown = !note || notes === "none" ? undefined : notes === "own" && boundToItsAgent(task, m) ? note : { withheld: true as const };
			return { reminder: m.replyReminder!, elapsedMs: Date.now() - new Date(sentAt ?? m.at).getTime(), ...(shown ? { note: shown } : {}) };
		});
		return {
			...first!,
			// Several share no record, so they get an id of their own.
			...(group.length > 1 ? { id: crypto.randomUUID() } : {}),
			text: replyReminderDigestText(items, task.projectId),
			subject: replyReminderDigestSubject(items, task.projectId),
		};
	};
	const deliver = async (outgoing: ScheduledMessage, releaseCheck?: AgentPromptReleaseCheck): Promise<MessageDelivery> => {
		try {
			return (await deliverToTarget(task, outgoing, true, undefined, releaseCheck, false, false, clock ? { afterTurn: {} } : {})).delivery;
		} catch (err) {
			return { status: "not-delivered", reason: "backend-failure", detail: String(err) };
		}
	};
	/** Claim first, then name exactly what was claimed: for a hand-over nobody can check again. */
	const claimAndDeliver = async (notes: "own" | "withheld"): Promise<{ delivery: MessageDelivery; group: ScheduledMessage[] } | null> => {
		const group = await take();
		if (group.length === 0) return null;
		const delivery = await deliver(compose(group, notes));
		// A full inbox filed nothing: they go back on disk and the next tick offers them again.
		const waiting = group.filter((m) => waitsForRoom(m, delivery));
		if (waiting.length > 0) await returnQueued(project, task.id, waiting);
		const settledNow = group.filter((m) => !waiting.includes(m));
		return settledNow.length > 0 ? { delivery, group: settledNow } : null;
	};
	const finish = async (group: readonly ScheduledMessage[], delivery: MessageDelivery) => {
		const plain = compose(group, "none");
		if (group.some((m) => !logged.has(m.id) && !held?.ids.has(m.id))) await recordMessageAttempt(task, plain, delivery);
		if (delivery.status === "not-delivered") reportUndelivered(delivery, plain.text);
		return { delivery, task };
	};
	// A conversation's inbox takes it at once: there is no release to claim it at.
	// An author is a terminal agent, whatever conversation speaks for the task by now.
	if (!pending[0]!.author && routesToHarness(task, pending[0]!.target)) {
		const sent = await claimAndDeliver("own");
		return sent ? finish(sent.group, sent.delivery) : nothing("resolved, cancelled or waiting for room");
	}
	const digest = { ids: new Set(pending.map((m) => m.id)), at: Date.now() };
	const settled = () => { if (heldDigests.get(key) === digest) heldDigests.delete(key); };
	let claimed = false;
	heldDigests.set(key, digest);
	const delivery = await deliver(compose(pending, "own"), {
		verify: async () => {
			if (claimed) return null;
			if (heldDigests.get(key) !== digest) return HELD_MESSAGE_WITHDRAWN;
			// The restart is under way and may cut this short: the next start sends it.
			if (restartGate.isSealed()) {
				settled();
				return HELD_MESSAGE_WITHDRAWN;
			}
			// A turn began meanwhile: they are still on disk, and a tick after its end sends them.
			if (clock && await recipientTurnRunning(task, pending[0]!.target, pending[0]!.author)) {
				settled();
				waitingForTurn = true;
				return HELD_MESSAGE_WITHDRAWN;
			}
			await dropFinishedRecipients(project, task.id, digest.ids);
			const claim = await claimWholeDigest(project, task.id, digest.ids);
			claimed = claim.claimed;
			settled();
			// Part of it was resolved or cancelled during the hold: the rest goes out in a fresh text.
			if (claim.left.length > 0) {
				void withReminderLock([task.id], () => fireReminderDigest(project, task, addressee, new Set(claim.left), clock, digest.ids))
					.catch((err) => log.warn("Could not renew a reply reminder", { taskId: task.id.slice(0, 8), error: String(err) }));
			}
			return claimed ? null : HELD_MESSAGE_WITHDRAWN;
		},
		onRefused: (why) => {
			if (why === HELD_MESSAGE_WITHDRAWN) return;
			// A replaced digest gives nothing up: the newer one still carries its reminders.
			if (heldDigests.get(key) !== digest) return;
			settled();
			void takeQueued(project, task.id, (m) => digest.ids.has(m.id)).catch((err) => log.warn("Could not drop an undeliverable reply reminder", { taskId: task.id.slice(0, 8), error: String(err) }));
		},
	});
	// Another dev3 process owns this native pane and cannot run our checks at release: claim it
	// now, and leave the notes out, since another agent may be in that pane by the time it is typed.
	if (delivery.status === "not-delivered" && delivery.reason === "read-only") {
		settled();
		const sent = await claimAndDeliver("withheld");
		return sent ? finish(sent.group, sent.delivery) : nothing("resolved or cancelled");
	}
	if (delivery.status === "held" && !claimed) return finish(pending, delivery);
	settled();
	if (!claimed && (await take()).length === 0) return nothing("resolved or cancelled");
	return finish(pending, delivery);
}

/** What a final reply's own delivery proves. A dev3 conversation's inbox is on disk, so filing it there is delivery. */
function landingOf(messageId: string, delivery: { status: string; reason?: string }): ReplyLanding {
	if (delivery.status === "delivered" || delivery.reason === AGENT_PROMPT_QUEUED_FOR_HARNESS) return "landed";
	if (delivery.status === "held") return delivery.reason === AGENT_PROMPT_HELD_BY_PEER ? "unproven" : "pending";
	return delivery.reason === AGENT_PROMPT_CLAUDE_MOD && replyMayStillArrive(messageId) ? "pending" : "unproven";
}

async function fireQueuedMessage(
	project: Project,
	task: Task,
	message: ScheduledMessage,
	opts: { late: boolean; hold?: boolean; clock?: true },
): Promise<{ delivery: AgentPromptDelivery; task: Task }> {
	let delivery: MessageDelivery = { status: "not-delivered", reason: "pane-absent", detail: "the task is finished" };
	let sent = message;
	if (!isTerminal(task.status)) {
		try {
			// A fire on the clock is message traffic and waits for a quiet pane. The chip's
			// "Send now" is a click, and a click has to do something visible: it opts out.
			({ delivery, sent } = await deliverToTarget(task, message, opts.hold !== false, undefined, undefined, false, false, opts.clock ? { afterTurn: {} } : {}));
		} catch (err) {
			delivery = { status: "not-delivered", reason: "backend-failure", detail: String(err) };
			log.warn("Scheduled message delivery threw", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	}
	if (waitsForRoom(message, delivery)) {
		// A click has to do something visible; the clock's own retries are silent, and the card keeps showing the message.
		if (opts.hold === false) {
			notifyOutcome(project, task, {
				toast: `Message not sent yet: the agent's queue is full. dev3 keeps it and sends it once there is room: "${messagePreview(message.text)}"`,
				level: "info",
				reason: `Scheduled message still waits, the agent's queue is full: "${messagePreview(message.text)}"`,
			});
		}
		return { delivery, task };
	}
	await recordMessageAttempt(task, sent, delivery);
	if (delivery.status === "not-delivered") await dropUnsentReminder(message);
	else {
		if (message.resolves) await resolveReminder({ id: message.resolves, messageId: message.id, from: replySenderOf(message), landing: landingOf(message.id, delivery) }, task, destinationOf(message, delivery));
		if (message.startsReminder) {
			await startReplyReminder(message.startsReminder, task, destinationOf(message, delivery), message.author)
				.catch((err) => log.warn("Could not start the reply reminder of a delivered message", { taskId: task.id.slice(0, 8), error: String(err) }));
		}
	}
	const updated = await removeFromQueue(project, task, message.id);
	// Older versions can leave queues on finished tasks. Ending the recipient's
	// run cancels its reminders; this is cleanup, not a delivery failure.
	if (isTerminal(task.status)) {
		log.info("Scheduled message discarded for finished task", { taskId: task.id.slice(0, 8), messageId: message.id, status: task.status });
		return { delivery, task: updated };
	}
	const preview = messagePreview(sent.text);
	if (delivery.status === "not-delivered") {
		const who = namedRefusal(delivery) ?? (!message.author ? "no live agent" : message.source ? "the addressed agent is gone" : "the agent that scheduled it is gone");
		notifyOutcome(project, task, {
			toast: `Scheduled message not delivered — ${who}: "${preview}"`,
			level: "error",
			reason: `Scheduled message dropped (${who}): "${preview}"`,
		});
		await tellSenderDropped(project, task, message, who ?? "it was refused");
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
					? `fired late, handed to ${OWN_AGENT_NAME}`
					: delivery.reason === AGENT_PROMPT_QUEUED_IN_CLAUDE
						? "fired late, waiting for Claude's current tool call or turn to end"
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
		/** The sending agent when {@link source} cannot name it: it sits in this same task. */
		from?: ReplySender | null;
		/** The reply reminder this message ends when it is delivered. */
		resolves?: string;
		/** The caller proved it is the dev3 conversation this comes back to. */
		selfReminder?: boolean;
		/** Set the sender's reminder too; its timer starts when this message is delivered. */
		reminder?: ReplyReminderRequest | null;
	},
): Promise<Task> {
	const { reminder } = input;
	if (!reminder) return queueMessage(project, task, input);
	return withReminderLock([reminder.task.id], async () => {
		await requireReminderRoom(reminder);
		const link = { taskId: reminder.task.id, projectId: reminder.project.id, messageId: crypto.randomUUID() };
		// Message first: a reminder whose message is missing is an orphan and gets dropped.
		const updated = await queueMessage(project, task, input, link);
		const queue = updated.scheduledMessages ?? [];
		const item = queue[queue.length - 1]!;
		try {
			await addReplyReminder(reminder, {
				recipient: task,
				subject: input.subject ?? "",
				to: { target: item.target },
				author: item.author,
				id: link.messageId,
				waitsFor: { messageId: item.id, at: item.at },
			});
		} catch (err) {
			await takeQueued(project, task.id, (m) => m.id === item.id);
			throw new Error(`The reminder could not be saved, so the message was not scheduled either: ${err instanceof Error ? err.message : String(err)}`);
		}
		return updated;
	});
}

async function queueMessage(
	project: Project,
	task: Task,
	input: Omit<Parameters<typeof scheduleMessage>[2], "reminder">,
	startsReminder?: ScheduledMessage["startsReminder"],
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
		input.source ? { source: input.source, subject: input.subject, ...(startsReminder ? { reminderId: startsReminder.messageId } : {}) } : null,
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
		...(input.from && !input.source ? { from: input.from } : {}),
		...(input.resolves ? { resolves: input.resolves } : {}),
		...(startsReminder ? { startsReminder } : {}),
		...(input.selfReminder && !input.source ? { selfReminder: true as const } : {}),
	};
	const { task: updated } = await data.updateTaskWith<void>(project, task.id, (current) => {
		const queue = current.scheduledMessages ?? [];
		if (queue.filter((m) => !m.replyReminder).length >= MAX_SCHEDULED_MESSAGES_PER_TASK) {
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
	const updated = await removeFromQueue(project, task, messageId);
	const cancelled = task.scheduledMessages?.find((m) => m.id === messageId);
	if (cancelled) await dropUnsentReminder(cancelled);
	return updated;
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
	/** The task whose agent asked; a reply reminder is its own sender's to cancel. */
	requestedBy?: string,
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
		if (message.replyReminder && requestedBy && requestedBy !== taskId) {
			throw new Error(`${ref} is another task's reply reminder: only the agent that set it can cancel it.`);
		}
		return { updates: { scheduledMessages: queue.filter((m) => m.id !== message.id) }, result: message };
	});
	getPushMessage()?.("taskUpdated", { projectId: project.id, task });
	await dropUnsentReminder(result);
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
		/** The final reply to a request: end that reminder of the recipient's, if it is `from`'s to end. */
		resolves?: { id: string; from: ReplySender | null };
		/** The caller proved it is the dev3 conversation this goes to. */
		selfReminder?: boolean;
		/** Remind the sender once if no final reply is delivered in time. */
		reminder?: ReplyReminderRequest | null;
		/** Sent with `dev3 message`: agent traffic even when no sender could be identified. */
		fromCli?: boolean;
		/** Sent from a live page in a browser tab: a conversation takes it like the user's Enter, no record calls it theirs. */
		fromPage?: boolean;
		/** dev3 wrote the text; the user only sent it. */
		composed?: true;
		/** dev3's own notice, which no running turn needs: it waits for the turn's end and goes with what else waited. */
		afterTurn?: AfterTurn;
	} = {},
): Promise<SentMessage> {
	const { resolves, reminder } = opts;
	if (!resolves && !reminder) return sendNow(task, text, target, source, opts);
	return withReminderLock([task.id, ...(reminder ? [reminder.task.id] : [])], async () => {
		if (reminder) await requireReminderRoom(reminder);
		const reminderId = crypto.randomUUID();
		const accepted = await sendNow(task, text, target, source, opts, reminder ? { taskId: reminder.task.id, projectId: reminder.project.id, messageId: reminderId } : undefined);
		const to: MessageDestination = {
			target: normalizeTarget(target),
			...(accepted.paneId ? { paneId: accepted.paneId } : {}),
		};
		const sent: SentMessage = resolves
			? { ...accepted, resolution: await resolveReminder({ ...resolves, messageId: accepted.messageId, landing: landingOf(accepted.messageId, accepted) }, task, to) }
			: accepted;
		if (!reminder) return sent;
		try {
			return { ...sent, reminder: await addReplyReminder(reminder, { recipient: task, subject: opts.subject ?? "", to, author: opts.author, id: reminderId }) };
		} catch (err) {
			// The message is gone already: an error here would make the caller send it again.
			log.error("Message sent, but its reply reminder could not be saved", { taskId: reminder.task.id.slice(0, 8), error: String(err) });
			return { ...sent, reminderError: err instanceof Error ? err.message : String(err) };
		}
	});
}

export type SentMessage = MessageDelivery & {
	spilledPath: string | null;
	messageId: string;
	reminder?: ReplyReminderReceipt;
	/** The message went out and its reminder did not. */
	reminderError?: string;
	/** What the message's `--resolve` did. */
	resolution?: ReminderResolution;
};

async function sendNow(
	task: Task,
	text: string,
	target: ScheduledMessageTarget | null | undefined,
	source: AgentMessageSource | null | undefined,
	opts: NonNullable<Parameters<typeof sendMessageImmediately>[4]>,
	startsReminder?: ScheduledMessage["startsReminder"],
): Promise<SentMessage> {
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
		...(opts.selfReminder && !source && !external ? { selfReminder: true as const } : {}),
		...(origin ? { origin } : {}),
		...(opts.composed ? { composed: true as const } : {}),
		...(opts.author ? { author: opts.author } : {}),
		...(startsReminder ? { startsReminder } : {}),
		...(opts.resolves ? { resolves: opts.resolves.id } : {}),
	};
	const { delivery, sent } = await deliverToTarget(task, message, opts.hold !== false, stamp, opts.releaseCheck, opts.fromCli, opts.fromPage, opts.afterTurn ? { afterTurn: opts.afterTurn } : {});
	await recordMessageAttempt(task, sent, delivery, external ?? undefined);
	if (delivery.status === "not-delivered") {
		// A bound message says which agent is gone; a bare refusal keeps the old wording.
		const why = message.author || delivery.reason === "pane-absent" ? delivery.detail : namedRefusal(delivery);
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
 * being lost. A busy terminal agent leaves its due items in the queue, where the card shows
 * them, until its turn ends; a conversation's inbox takes them and waits itself.
 */
export function startScheduledMessageScheduler(): void {
	if (timer) return;
	log.info("Scheduled-message scheduler started", { tickMs: TICK_INTERVAL_MS });
	// First tick runs immediately: it is also the offline late-fire catch-up.
	void runScheduledMessageTick();
	scheduleNextTick();
	stopListening = onAgentTurnEnded(() => {
		if (!waitingForTurn || turnEndTick) return;
		turnEndTick = setTimeout(() => {
			turnEndTick = null;
			void runScheduledMessageTick();
		}, TURN_END_TICK_MS);
	});
}

/** Lets the Stop settle, and is over before the notices of that turn go out, so both make one message. */
const TURN_END_TICK_MS = 1_000;
/** Something due waits for the end of a turn. */
let waitingForTurn = false;
let turnEndTick: ReturnType<typeof setTimeout> | null = null;
let stopListening: (() => void) | null = null;

/** A timer may fire a moment early, and a tick at 4:59.999 would miss the mark. */
const TICK_MARGIN_MS = 50;

/** Ticks fall on :00 and :30 of the clock, so expired reply reminders go out on their five-minute mark, not up to a tick after it. */
function scheduleNextTick(): void {
	timer = setTimeout(() => {
		scheduleNextTick();
		void traceJob("message tick", runScheduledMessageTick);
	}, TICK_INTERVAL_MS - ((Date.now() - TICK_MARGIN_MS) % TICK_INTERVAL_MS));
}

export function stopScheduledMessageScheduler(): void {
	if (timer) {
		clearTimeout(timer);
		timer = null;
	}
	if (turnEndTick) clearTimeout(turnEndTick);
	turnEndTick = null;
	stopListening?.();
	stopListening = null;
	firstTick = true;
}

/** Looks again at what was due during a turn, if anything was: its agent may be idle by now. */
export async function releaseDueAfterTurn(): Promise<void> {
	if (waitingForTurn) await runScheduledMessageTick();
}

/** One pass over every queue. Exported so tests can wait for it to finish. */
export async function runScheduledMessageTick(): Promise<void> {
	if (tickInFlight) return; // never overlap ticks — the double-fire guard
	tickInFlight = true;
	const late = firstTick;
	firstTick = false;
	waitingForTurn = false;
	try {
		await settleEndedClaudeSessions();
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
		const expired: ScheduledMessage[] = [];
		for (const message of queue) {
			const at = new Date(message.at).getTime();
			if (!Number.isFinite(at)) {
				log.error("Scheduled message has an unparseable time; dropping it", { taskId: task.id.slice(0, 8), at: message.at });
				await removeFromQueue(project, task, message.id);
				continue;
			}
			if (message.replyReminder?.awaitingMessageId && !isTerminal(task.status)) {
				await dropOrphanedReminder(project, task, message)
					.catch((err) => log.warn("Could not check a waiting reply reminder", { taskId: task.id.slice(0, 8), error: String(err) }));
				continue;
			}
			const due = (message.replyReminder ? replyReminderDeliveryTime(at) : at) <= now;
			if (!due && !isTerminal(task.status)) continue;
			if (!isTerminal(task.status) && await recipientTurnRunning(task, message.target, message.author)) {
				waitingForTurn = true;
				continue;
			}
			if (message.replyReminder) {
				expired.push(message);
				continue;
			}
			try {
				await fireScheduledMessage(project, task, message, { late, clock: true });
			} catch (err) {
				// A permanently-failing item must not retry every tick forever.
				log.error("Scheduled message fire failed; dropping", { taskId: task.id.slice(0, 8), error: String(err) });
				await removeFromQueue(project, task, message.id);
			}
		}
		if (expired.length === 0) continue;
		await fireReplyReminders(project, task, expired)
			.catch((err) => log.error("Could not fire the expired reply reminders of a task", { taskId: task.id.slice(0, 8), error: String(err) }));
	}
}
