/**
 * Whom an inline task button names, and whether that recipient is still what the user was shown: a dev3 conversation,
 * or a task whose agent runs in a terminal and has it typed there.
 */
import { chatIdFromHandle, decodeAgentHandle } from "../../shared/agent-handle";
import { isDev3Variant } from "../../shared/dev3-agent";
import { harnessChatId, harnessChatNumbers, harnessConversationKey } from "../../shared/harness-chats";
import { mainPaneEntry } from "../../shared/main-pane-entry";
import type { OfferBlockReason, OfferChangeReason } from "../../shared/message-offers";
import { ACTIVE_STATUSES, type Task } from "../../shared/types";
import { agentPromptLedger } from "../agent-prompt-ledger";
import { claudeInboxTarget } from "../claude-inbox";
import { getAllAgents } from "../agents";
import { hasChat, primaryChat } from "../harness-sender";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { chatContextChange } from "../harness/offer-context";
import { harnessOfferTarget } from "../rpc-handlers/harness-conversation";
import type { OfferTarget, TerminalOfferContext } from "./store";
import { canTypeIntoTerminals, mainTerminalAgent } from "./terminal";
import { OWN_AGENT_NAME, OWN_AGENT_OFF } from "../../shared/own-agent-name";

export interface OfferCheck {
	verdict: { kind: "ready" } | { kind: "changed"; reason: OfferChangeReason } | { kind: "blocked"; reason: OfferBlockReason };
	/** Its waiting questions, newest context only. */
	questions: { id: string; text: string }[];
	working: boolean;
}

const blocked = (reason: OfferBlockReason): OfferCheck => ({ verdict: { kind: "blocked", reason }, questions: [], working: false });
const changed = (reason: OfferChangeReason): OfferCheck => ({ verdict: { kind: "changed", reason }, questions: [], working: false });

/** Why the task takes no message at all now. */
export function taskBlock(task: Task): OfferBlockReason | null {
	if (task.status === "todo") return "not-started";
	if (!ACTIVE_STATUSES.includes(task.status)) return "closed";
	if (task.hibernated) return "hibernated";
	if (task.runtimeState?.runtime === "tearing-down") return "stopping";
	if (task.runtimeState?.runtime === "preparing" || !task.worktreePath) return "not-started";
	return null;
}

/** The conversation a message to the task itself reaches, or null for its terminal agent. */
function mainConversation(task: Task): string | null {
	const chat = primaryChat(task);
	if (chat) return harnessConversationKey(task.id, chat);
	return isDev3Variant(task) ? task.id : null;
}

/** Binds an offer to its recipient as it is now. Throws a sentence for the model when it cannot. */
export async function bindTarget(projectId: string, task: Task, handle: string | undefined): Promise<OfferTarget> {
	const common = { projectId, taskId: task.id, pinned: handle !== undefined };
	const chatId = handle === undefined ? undefined : chatIdFromHandle(handle);
	if (chatId && !hasChat(task, chatId)) throw new Error("That dev3 conversation is not on this task");
	const conversationId = chatId ? harnessConversationKey(task.id, chatId) : handle === undefined ? mainConversation(task) : null;
	if (conversationId) {
		if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}, so that task takes no messages`);
		const { context } = await harnessOfferTarget({ projectId, taskId: conversationId });
		return { ...common, kind: "chat", conversationId, context };
	}
	if (handle !== undefined) {
		throw new Error(decodeAgentHandle(handle) ? "A terminal agent cannot be named: omit `agent` for the task's main one" : "`agent` is not a handle from `dev3 pane list`");
	}
	const agent = canTypeIntoTerminals() ? await mainTerminalAgent(task) : null;
	return { ...common, kind: "terminal", agent: await terminalAgent(task), context: { ...terminalContext(task), ...(agent ? { agent } : {}) } };
}

export async function checkTarget(task: Task, target: OfferTarget): Promise<OfferCheck> {
	const block = taskBlock(task);
	if (block) return blocked(block);
	if (!target.pinned && mainConversation(task) !== (target.kind === "chat" ? target.conversationId : null)) {
		return target.kind === "chat" && !isOwnHarnessEnabled() ? blocked("harness-off") : changed("agent");
	}
	return target.kind === "chat" ? checkChat(task, target) : checkTerminal(task, target);
}

async function checkChat(task: Task, target: Extract<OfferTarget, { kind: "chat" }>): Promise<OfferCheck> {
	if (!isOwnHarnessEnabled()) return blocked("harness-off");
	const chatId = harnessChatId(target.conversationId);
	if (chatId && !hasChat(task, chatId)) return blocked("chat-gone");
	if (chatId && task.harnessChats?.find((chat) => chat.id === chatId)?.handoff?.state === "preparing") return blocked("not-started");
	const now = await harnessOfferTarget({ projectId: target.projectId, taskId: target.conversationId });
	const facts = { questions: now.questions, working: now.working };
	const reason = chatContextChange(target.context, now.context);
	if (reason) return { ...facts, verdict: { kind: "changed", reason } };
	return { ...facts, verdict: now.approvalOpen ? { kind: "blocked", reason: "approval-open" } : { kind: "ready" } };
}

/** How the user's click gets into the task's terminal agent now. Typed wherever dev3 can: only that counts as his words. */
export function terminalRoute(task: Task): "direct" | "typed" | "manual" {
	return canTypeIntoTerminals() ? "typed" : claudeInboxTarget(task) ? "direct" : "manual";
}

/** Where nothing is sent, what the terminal shows does not matter: only whether the task moved on. */
function checkTerminal(task: Task, target: Extract<OfferTarget, { kind: "terminal" }>): OfferCheck {
	const now = terminalContext(task);
	if (now.agentId !== target.context.agentId) return changed("agent");
	if ((now.sessionId ?? null) !== (target.context.sessionId ?? null)) return changed("conversation");
	if (now.status !== target.context.status || now.since !== target.context.since) return changed("status");
	const sends = terminalRoute(task) !== "manual";
	if (sends && promptShown(task, target.context.agent?.paneId)) return blocked("approval-open");
	return { verdict: { kind: "ready" }, questions: [], working: sends && task.status === "in-progress" };
}

/** With no pane known for the main agent, any prompt of the task may be its own. */
function promptShown(task: Task, boundPane: string | undefined): boolean {
	const paneId = claudeInboxTarget(task)?.paneId ?? boundPane ?? mainPaneEntry(task.sessionState?.panes ?? [])?.paneId;
	return paneId ? agentPromptLedger.isPromptOpen(task.id, paneId) : agentPromptLedger.promptPanes(task.id).size > 0;
}

function terminalContext(task: Task): TerminalOfferContext {
	return { status: task.status, since: task.statusEnteredAt ?? task.movedAt ?? null, agentId: task.agentId ?? null, sessionId: mainPaneEntry(task.sessionState?.panes ?? [])?.sessionId ?? null };
}

async function terminalAgent(task: Task): Promise<string | null> {
	return (await getAllAgents()).find((agent) => agent.id === task.agentId)?.name ?? null;
}

/** The recipient's agent as the card names it: for a terminal when dev3 knows it, a dev3 conversation only among several. */
export function agentName(task: Task, target: OfferTarget): string | null {
	if (target.kind === "terminal") return target.agent;
	const chats = task.harnessChats ?? [];
	if (chats.length === 0) return null;
	const chatId = harnessChatId(target.conversationId);
	return chatId ? `${OWN_AGENT_NAME} ${harnessChatNumbers(chats).get(chatId)}` : OWN_AGENT_NAME;
}
