/**
 * Agent-to-agent messages for a live Claude Code session that runs dev3's mod: handed over through the mod's inbox
 * (`claude-inbox.ts`), never typed. No keys means no quiet-pane wait, no paste limit, no draft to disturb and no
 * permission dialog to answer by accident.
 *
 * A session that has the mod gets peer messages this way or not at all. Whatever goes wrong (the mod is off, the session
 * is silent, Claude refuses) comes back as an answer and is never typed instead. A session without the mod, and every
 * other agent, keeps the terminal path. The model reads the text as sent by the dev3 plugin: never as its user's words
 * (`asUser`), never as consent.
 * See decisions/2026/12/22/peer-messages-through-the-claude-mod.md.
 */
import { agentKey } from "../shared/agent-adapters/families";
import { AGENT_MESSAGE_BURST_SEPARATOR } from "../shared/agent-message-envelope";
import { AGENT_PROMPT_CLAUDE_MOD, AGENT_PROMPT_QUEUED_IN_CLAUDE, type AgentPromptDelivery } from "../shared/agent-prompt-delivery";
import { type ClaudeInboxReceipt, type ClaudeInboxState, claudeInboxDir, dropClaudeInboxReceipt, isClaudeInboxId, readClaudeInboxLink, readClaudeInboxReceipt, writeClaudeInboxReceipt } from "../shared/claude-inbox";
import { NATIVE_FIRST_PANE_ID } from "../shared/split-tree";
import { readdirSync, statSync } from "node:fs";
import type { PaneSessionEntry, Project, ScheduledMessageAuthor, ScheduledMessageTarget, Task } from "../shared/types";
import { appendAgentMessageLogReceipt } from "./agent-message-log";
import { addressedAgentRefusal, resolveMainAgentTarget } from "./agent-message-target";
import { discardMessageBody } from "./agent-message-spill";
import { type AgentPromptReleaseCheck, composeReleaseVerify } from "./agent-prompt-delivery";
import { noteDev3TypedPrompt, retractDev3TypedPrompt } from "./agent-typed-prompt-claims";
import { type ClaudeInboxOwner, type ClaudeInboxTarget, claudeInboxTarget, deliverToClaude, recordClaudeInboxAcks } from "./claude-inbox";
import { type ClaudeModFailure, claudeModPresence, claudeSessionIdInCommand } from "./claude-mod-launch";
import * as data from "./data";
import { createLogger } from "./logger";
import { DEV3_HOME } from "./paths";
import { isSameAgentProcess, readAgentProcessSignature } from "./agent-process-signature";
import { settleResolvedReminders } from "./reply-reminders";
import { paneAgentProcess } from "./scheduled-message-author";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";

const log = createLogger("claude-peer-delivery");

/** A session says hello within two seconds of its start; the rest is a busy machine. Leaves room in the CLI's 30 s. */
export const CLAUDE_CONNECT_WAIT_MS = 8_000;
const CONNECT_POLL_MS = 500;

/** The `detail` when a check took the message back without a reason to tell. */
export const NO_LONGER_WANTED = "the message was no longer wanted";

const NOT_CONNECTED =
	"this Claude was started with dev3's message channel, but the channel is not connected: it is still starting, turned off, or blocked by a policy. " +
	"Nothing was sent or typed. Try again in a minute; if it repeats, ask the user to restart the agent in that task";

/** Why a Claude new enough for the mod runs without it. Such a session is refused, never typed into. */
const WITHOUT_MOD: Record<ClaudeModFailure, string> = {
	policy: "its organization's policy (disableSideloadFlags) keeps dev3's message channel out. Nothing was sent or typed. Ask the user to pass the message on",
	cli: "the dev3 command that its message channel calls (~/.dev3.0/bin/dev3) was missing or older than this dev3 when it started. Nothing was sent or typed. To restore it, ask the user to: 1) update the installed dev3 app and open it, which replaces that command (a `bun run dev` build never does); 2) restart the agent in that task",
	broken: "this Claude refused the code of dev3's message channel. Nothing was sent or typed. Tell the user: a dev3 update may be needed",
	unknown: "dev3 could not set up its message channel when this Claude started. Nothing was sent or typed. Ask the user to restart the agent in that task",
};

export type ClaudePeerRoute =
	/** No mod in that session, or not Claude: the terminal path, as always. */
	| { kind: "terminal" }
	| { kind: "mod"; target: ClaudeInboxTarget; paneId: string; author: ScheduledMessageAuthor | null; process?: string }
	| { kind: "refused"; delivery: AgentPromptDelivery };

/** The recorded entry of a pane. A native main agent is recorded without a pane id until its first hook. */
function paneEntry(task: Task, paneId: string): PaneSessionEntry | undefined {
	const panes = task.sessionState?.panes ?? [];
	const exact = panes.find((pane) => pane.paneId === paneId);
	if (exact || taskTerminalBackendIdentity(task) !== "native" || paneId !== NATIVE_FIRST_PANE_ID) return exact;
	return panes[0]?.paneId ? undefined : panes[0];
}

const isClaude = (pane: PaneSessionEntry): boolean => agentKey(pane.agentCmd, pane.agentFamily ?? undefined) === "claude";

async function reload(task: Task): Promise<Task> {
	try {
		return await data.getTask(await data.getProject(task.projectId), task.id);
	} catch {
		return task;
	}
}

/** The session that last said hello from this pane. */
function linkedSession(taskId: string, paneId: string): string | null {
	const dir = claudeInboxDir(DEV3_HOME);
	let newest: { id: string; at: number } | null = null;
	for (const id of inboxFileIds(".json")) {
		const link = readClaudeInboxLink(id, DEV3_HOME);
		if (link?.taskId !== taskId || link.paneId !== paneId) continue;
		const at = statSync(`${dir}/${id}.json`, { throwIfNoEntry: false })?.mtimeMs ?? 0;
		if (!newest || at > newest.at) newest = { id, at };
	}
	return newest?.id ?? null;
}

function inboxFileIds(extension: string): string[] {
	try {
		return readdirSync(claudeInboxDir(DEV3_HOME)).filter((name) => name.endsWith(extension)).map((name) => name.slice(0, -extension.length)).filter(isClaudeInboxId);
	} catch {
		return [];
	}
}

const lines = new Map<string, Promise<void>>();

/**
 * Peer messages for one task line up from here until each is put up for its session, so a later one never overtakes an
 * earlier one that is still waiting for the session to connect. The caller must call the returned release.
 */
export async function takePeerTurn(taskId: string): Promise<() => void> {
	const before = lines.get(taskId);
	let release!: () => void;
	const mine = new Promise<void>((resolve) => { release = resolve; });
	lines.set(taskId, mine);
	void mine.then(() => { if (lines.get(taskId) === mine) lines.delete(taskId); });
	await before;
	return release;
}

/**
 * Which way a peer message for `target` goes. `author`: the one agent it is bound to, already resolved to that pane.
 * `arrivedAt`: the wait for a connection counts from here, so a burst waits once, not once per message.
 */
export async function resolveClaudePeerRoute(
	task: Task,
	target: ScheduledMessageTarget,
	author: ScheduledMessageAuthor | null,
	arrivedAt: number = Date.now(),
): Promise<ClaudePeerRoute> {
	const recordedPanes = task.sessionState?.panes ?? [];
	if (target.kind === "agent" && recordedPanes.length > 0 && !recordedPanes.some(isClaude)) return { kind: "terminal" };
	const bound = target.kind === "pane" ? { ok: true as const, paneId: target.paneId, author } : await resolveMainAgentTarget(task);
	if (!bound.ok) return { kind: "refused", delivery: { status: "not-delivered", reason: "pane-absent", detail: bound.detail } };
	const { paneId } = bound;
	const recorded = paneEntry(task, paneId);
	if (recorded && (recorded.parked || !isClaude(recorded))) return { kind: "terminal" };

	const running = await paneAgentProcess(task, paneId);
	const namedSession = running ? claudeSessionIdInCommand(running.command) : null;
	const presence = claudeModPresence(running?.command ?? null, recorded?.sessionId ?? namedSession);
	if (presence === "none") return { kind: "terminal" };
	if (presence !== "loaded") return { kind: "refused", delivery: { status: "not-delivered", reason: AGENT_PROMPT_CLAUDE_MOD, detail: WITHOUT_MOD[presence], paneId } };
	const signature = running ? await readAgentProcessSignature(running.pid) : "";

	// A reviewer or a native extra agent has no entry: its launch flags name its session, else its own hello does.
	const launched = () => (recorded || !running ? undefined : { paneId, agentCmd: "claude", sessionId: namedSession ?? linkedSession(task.id, paneId), agentId: null, configId: null });
	let current = task;
	for (;;) {
		const entry = paneEntry(current, paneId) ?? launched();
		const connected = entry && claudeInboxTarget(current, entry);
		if (connected) return { kind: "mod", target: connected, paneId, author: bound.author, ...(signature ? { process: signature } : {}) };
		if (Date.now() - arrivedAt >= CLAUDE_CONNECT_WAIT_MS) break;
		await new Promise((resolve) => setTimeout(resolve, CONNECT_POLL_MS));
		current = await reload(task);
	}
	log.warn("Peer message refused: the session's mod is not connected", { taskId: task.id.slice(0, 8), paneId });
	return { kind: "refused", delivery: { status: "not-delivered", reason: AGENT_PROMPT_CLAUDE_MOD, detail: NOT_CONNECTED, paneId } };
}

/** Kept on disk with a message on its way, so its outcome finds the log row even after an app restart. */
interface PeerOwner extends ClaudeInboxOwner {
	kind: "peer";
	projectId: string;
	taskId: string;
	messageId: string;
	/** Signature of the Claude process that took it: once that is gone, no further word can come. */
	process?: string;
	/** Nobody can tell whether that Claude still runs, so the row already says unconfirmed. A late word still counts. */
	gaveUp?: true;
	/** The whole text, when the log row cannot hold it. */
	bodyPath?: string;
}

interface Pending {
	first?: { state: ClaudeInboxState; detail?: string };
	onRefused?: (why: string) => void;
	/** The sender was already told "unconfirmed". */
	gaveUp?: true;
}

/** Messages this process handed over and has no final word on yet. */
const pending = new Map<string, Pending>();

const STOPPED_HINT = "If the user pressed Esc there, Claude takes no messages from dev3 until they type something";

function why(state: ClaudeInboxState, detail: string | undefined): string {
	const raw = detail ? ` (${detail})` : "";
	switch (state) {
		case "dropped": return `Claude did not take the message${raw}. ${STOPPED_HINT}`;
		case "refused": return `the conversation it was for ended or changed first${raw}`;
		case "altered": return `another mod in that session changed the message on its way${raw}`;
		case "failed": return `Claude did not confirm that it read the message${raw}`;
		case "queued": return "Claude is working or shows a prompt: it gets the message after its current tool call, or when its turn ends";
		case "started": return "Claude has the message in its conversation";
	}
}

function verdict(state: ClaudeInboxState, detail: string | undefined): AgentPromptDelivery {
	const explained = why(state, detail);
	switch (state) {
		case "started": return { status: "delivered", reason: AGENT_PROMPT_CLAUDE_MOD };
		case "queued": return { status: "held", reason: AGENT_PROMPT_QUEUED_IN_CLAUDE, detail: explained };
		case "dropped":
		case "refused": return { status: "not-delivered", reason: AGENT_PROMPT_CLAUDE_MOD, detail: explained };
		case "altered":
		case "failed": return { status: "unconfirmed", reason: AGENT_PROMPT_CLAUDE_MOD, detail: explained };
	}
}

/** The mod refuses a leading `/`, `!` or `#`, which Claude's own prompt box reads as a command. */
const submittable = (text: string): string => (/^\s*[/!#]/.test(text) ? `Message from dev3:\n\n${text}` : text);

export async function deliverClaudePeerMessage(
	task: Task,
	route: Extract<ClaudePeerRoute, { kind: "mod" }>,
	message: { id: string; text: string; bodyPath?: string | null },
	releaseCheck?: AgentPromptReleaseCheck,
	/** Called once the message has its place in the session's line. */
	onLinedUp?: () => void,
): Promise<AgentPromptDelivery> {
	const { author, paneId, target } = route;
	// A scheduled message keeps its id: this is a second attempt after the app died with the first one in Claude's hands.
	if (readClaudeInboxReceipt(message.id, DEV3_HOME)?.taken) {
		return { status: "unconfirmed", reason: AGENT_PROMPT_CLAUDE_MOD, detail: "Claude already got this message once, and dev3 closed before it heard the outcome", paneId };
	}
	const text = submittable(message.text);
	const verify = composeReleaseVerify(author ? () => addressedAgentRefusal(task, author, paneId) : undefined, releaseCheck);
	let withdrawn: string | null = null;
	const entry: Pending = releaseCheck?.onRefused ? { onRefused: releaseCheck.onRefused } : {};
	const owner: PeerOwner = { kind: "peer", projectId: task.projectId, taskId: task.id, messageId: message.id, ...(route.process ? { process: route.process } : {}), ...(message.bodyPath ? { bodyPath: message.bodyPath } : {}) };
	pending.set(message.id, entry);
	// Claude runs its prompt-submit hook for this text too: without the receipt it would be recorded as the user's own.
	noteDev3TypedPrompt(task.id, text);
	const settle = (delivery: AgentPromptDelivery): AgentPromptDelivery => {
		if (delivery.status === "not-delivered") retractDev3TypedPrompt(task.id, text);
		if (!entry.first && delivery.status === "unconfirmed") entry.gaveUp = true;
		else if (delivery.status !== "held") pending.delete(message.id);
		return { ...delivery, paneId };
	};
	try {
		const handedOver = deliverToClaude({
			id: message.id,
			target,
			origin: "peer",
			text,
			owner,
			stillWanted: async () => {
				withdrawn = verify ? await verify() : null;
				return withdrawn === null;
			},
		});
		onLinedUp?.();
		switch (await handedOver) {
			case "missed": return settle({ status: "not-delivered", reason: AGENT_PROMPT_CLAUDE_MOD, detail: NOT_CONNECTED });
			case "withdrawn": return settle({ status: "not-delivered", reason: AGENT_PROMPT_CLAUDE_MOD, detail: withdrawn || NO_LONGER_WANTED });
			case "silent": return settle({ status: "unconfirmed", reason: AGENT_PROMPT_CLAUDE_MOD, detail: "Claude got the message and did not say what became of it" });
			case "acked": return settle(entry.first ? verdict(entry.first.state, entry.first.detail) : { status: "unconfirmed", reason: AGENT_PROMPT_CLAUDE_MOD });
		}
	} catch (err) {
		// Thrown only while the message is being put up for the session, so it never left dev3.
		return settle({ status: "not-delivered", reason: "backend-failure", detail: String(err) });
	}
}

/** What waited for one turn's end comes from several stores within seconds. */
export const CLAUDE_NOTICE_GATHER_MS = 5_000;

type NoticeArgs = Parameters<typeof deliverClaudePeerMessage>;
interface GatheredNotice { message: NoticeArgs[2]; check: NoticeArgs[3]; answer: (delivery: AgentPromptDelivery) => void }
const gathering = new Map<string, GatheredNotice[]>();

/**
 * A notice that waited for this session's turn to end. Claude starts a turn on the first message it gets, and would read
 * the next one in the middle of it, so all that arrive within a few seconds go as one.
 */
export function deliverClaudeNotice(task: Task, route: NoticeArgs[1], message: NoticeArgs[2], check?: NoticeArgs[3], onLinedUp?: () => void): Promise<AgentPromptDelivery> {
	onLinedUp?.();
	const key = `${task.id}:${route.target.sessionId}`;
	return new Promise((answer) => {
		const open = gathering.get(key);
		if (open) {
			open.push({ message, check, answer });
			return;
		}
		const batch: GatheredNotice[] = [{ message, check, answer }];
		gathering.set(key, batch);
		setTimeout(() => {
			gathering.delete(key);
			void deliverGathered(task, route, batch).catch((err) => {
				for (const each of batch) each.answer({ status: "unconfirmed", reason: AGENT_PROMPT_CLAUDE_MOD, detail: String(err), paneId: route.paneId });
			});
		}, CLAUDE_NOTICE_GATHER_MS);
	});
}

async function deliverGathered(task: Task, route: NoticeArgs[1], batch: GatheredNotice[]): Promise<void> {
	if (batch.length === 1) {
		const [{ message, check, answer }] = batch;
		answer(await deliverClaudePeerMessage(task, route, message, check));
		return;
	}
	const wanted: GatheredNotice[] = [];
	for (const each of batch) {
		const why = await composeReleaseVerify(undefined, each.check)?.() ?? null;
		if (why === null) wanted.push(each);
		else each.answer({ status: "not-delivered", reason: AGENT_PROMPT_CLAUDE_MOD, detail: why || NO_LONGER_WANTED, paneId: route.paneId });
	}
	const [first] = wanted;
	if (!first) return;
	const text = wanted.map(({ message }) => message.text).join(AGENT_MESSAGE_BURST_SEPARATOR);
	const delivery = await deliverClaudePeerMessage(task, route, { id: first.message.id, text }, { onRefused: (why) => { for (const { check } of wanted) check?.onRefused?.(why); } });
	for (const { answer } of wanted) answer(delivery);
}

recordClaudeInboxAcks("peer", async (stored, state, detail) => {
	const owner = stored as PeerOwner;
	const entry = pending.get(owner.messageId);
	if (entry && !entry.first) {
		entry.first = { state, ...(detail ? { detail } : {}) };
		// Unread by `deliverClaudePeerMessage` when it already gave up waiting: then this is the late word.
		if (!entry.gaveUp) return;
	}
	if (state !== "queued") await recordLateOutcome(owner, state, detail, entry);
});

/** The final word on a message whose sender already has an answer: queued, or no answer in time. */
async function recordLateOutcome(owner: PeerOwner, state: ClaudeInboxState, detail: string | undefined, entry: Pending | undefined): Promise<void> {
	pending.delete(owner.messageId);
	const { status } = verdict(state, detail);
	if (status !== "held") await settleLate(owner, status, why(state, detail), entry);
}

function appendOutcome(project: Project, owner: PeerOwner, status: "delivered" | "unconfirmed" | "not-delivered", explained: string): void {
	appendAgentMessageLogReceipt(project, {
		at: new Date().toISOString(),
		receiptFor: owner.messageId,
		status,
		deliveredVia: "mod",
		...(status === "delivered" ? {} : { detail: explained }),
	});
}

async function settleLate(owner: PeerOwner, status: "delivered" | "unconfirmed" | "not-delivered", explained: string, entry?: Pending): Promise<void> {
	appendOutcome(await data.getProject(owner.projectId), owner, status, explained);
	if (status === "delivered") {
		await settleResolvedReminders(owner.projectId, owner.taskId, owner.messageId)
			.catch((err) => log.warn("Could not end the reminder a message resolves", { taskId: owner.taskId.slice(0, 8), error: String(err) }));
		if (owner.bodyPath) await discardMessageBody(owner.bodyPath);
		return;
	}
	log.warn("A peer message left Claude's queue unread", { taskId: owner.taskId.slice(0, 8), status });
	if (status === "not-delivered") entry?.onRefused?.(explained);
	const { pushCliAttention } = await import("./rpc-handlers/shared");
	const verb = status === "not-delivered" ? "was not delivered" : "may not have been delivered";
	pushCliAttention({ taskId: owner.taskId, projectId: owner.projectId, reason: `A peer message ${verb}: ${explained}.${owner.bodyPath ? ` Its text is in ${owner.bodyPath}.` : " Its text is in Agent traffic."}` });
}

/** Seen without its process once. The second look a tick later leaves time for a last word already on its way. */
const missing = new Set<string>();
/** How long a queued message may stay held when nobody can tell whether its Claude still runs (Windows, a failing `ps`). */
export const CLAUDE_UNSURE_AFTER_MS = 10 * 60_000;
/** How long a late word on such a message is still waited for. */
export const CLAUDE_LATE_WORD_MS = 24 * 60 * 60_000;

/**
 * No message stays held for good. Claude ended with it in its queue: nobody knows whether it was read, so the row becomes
 * unconfirmed. Whether Claude ended cannot be told: the same after a while, and a late word corrects it. Nothing is sent
 * again. Reads the receipts on disk, so it also covers messages sent before an app restart.
 */
export async function settleEndedClaudeSessions(now: number = Date.now()): Promise<void> {
	const ids = inboxFileIds(".receipt");
	if (ids.length === 0) return;
	// A failed `ps` looks like a dead process, so it first has to find this very one.
	const probeWorks = (await readAgentProcessSignature(process.pid)) !== "";
	for (const id of ids) {
		const receipt = readClaudeInboxReceipt(id, DEV3_HOME);
		const owner = receipt?.owner as PeerOwner | undefined;
		const entry = pending.get(id);
		if (!receipt?.taken || owner?.kind !== "peer" || (entry && !entry.first && !entry.gaveUp)) continue;
		const age = now - (statSync(`${claudeInboxDir(DEV3_HOME)}/${id}.receipt`, { throwIfNoEntry: false })?.mtimeMs ?? now);
		const runs = owner.process && probeWorks ? await isSameAgentProcess(owner.process) : null;
		if (runs) missing.delete(id);
		else if (runs === false && !missing.has(id)) missing.add(id);
		else if (runs === false || age >= (owner.gaveUp ? CLAUDE_LATE_WORD_MS : CLAUDE_UNSURE_AFTER_MS)) await giveUp(id, receipt, owner, runs === false);
	}
}

async function giveUp(id: string, receipt: ClaudeInboxReceipt, owner: PeerOwner, ended: boolean): Promise<void> {
	const entry = pending.get(id);
	const final = ended || !!owner.gaveUp;
	try {
		const task = await data.getTask(await data.getProject(owner.projectId), owner.taskId);
		// Still scheduled: the app died before it heard anything. That run needs the receipt to know it was taken.
		if (task.scheduledMessages?.some((m) => m.id === id)) return;
		// The last word may have come while the task was read.
		if (!readClaudeInboxReceipt(id, DEV3_HOME)) return;
		const told = owner.gaveUp || entry?.gaveUp;
		if (ended && !told) await settleLate(owner, "unconfirmed", "that Claude session ended with the message in its queue, so it may not have been read");
		// Most such sessions are merely busy, so this one raises no badge.
		else if (!final && !told) appendOutcome(await data.getProject(owner.projectId), owner, "unconfirmed", "Claude had the message in its queue and has not said that it read it");
	} catch (err) {
		log.warn("Could not record the outcome of a message Claude never reported on", { taskId: owner.taskId.slice(0, 8), error: String(err) });
		if (!final) return;
	}
	if (!final) return writeClaudeInboxReceipt(id, { sessionId: receipt.sessionId, taskId: receipt.taskId, taken: true, owner: { ...owner, gaveUp: true } }, DEV3_HOME);
	missing.delete(id);
	pending.delete(id);
	dropClaudeInboxReceipt(id, DEV3_HOME);
}

/** Claude has the message and may still say it read it: a final reply then resolves its reminder late. */
export function replyMayStillArrive(messageId: string): boolean {
	const receipt = readClaudeInboxReceipt(messageId, DEV3_HOME);
	return !!receipt && !(receipt.owner as PeerOwner).gaveUp;
}

export function resetClaudePeerDeliveryForTests(): void {
	pending.clear();
	missing.clear();
	lines.clear();
	gathering.clear();
}
