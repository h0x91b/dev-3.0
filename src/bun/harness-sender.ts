import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chatIdFromHandle } from "../shared/agent-handle";
import { mainPaneEntry } from "../shared/main-pane-entry";
import { hasExternalAgents, isDev3Variant } from "../shared/dev3-agent";
import type { AgentMessageSource, ScheduledMessageTarget, Task } from "../shared/types";
import { senderEvidenceOf } from "./sender-evidence";
import { isOwnHarnessEnabled } from "./harness-visibility";

// A public chat handle is an address, never evidence of who ran a command.
const senderKey = randomBytes(32);

export function harnessSenderEnv(taskId: string, chatId?: string | null): Record<string, string> {
	if (!chatId) return {};
	return {
		DEV3_CHAT_ID: chatId,
		DEV3_CHAT_PROOF: createHmac("sha256", senderKey).update(JSON.stringify([taskId, chatId])).digest("hex"),
	};
}

const DEV3_OWN_AGENT = "dev3-own-agent";

function dev3AgentProof(taskId: string): string {
	return createHmac("sha256", senderKey).update(JSON.stringify([taskId, DEV3_OWN_AGENT])).digest("hex");
}

/** Handed only to a dev3 task's own conversation: the one positive proof that a caller speaks for that task. */
export function dev3AgentProofEnv(taskId: string): Record<string, string> {
	return { DEV3_AGENT_PROOF: dev3AgentProof(taskId) };
}

export function provenDev3Agent(task: Task, params: Record<string, unknown>): boolean {
	const proof = params.sourceDev3Proof;
	if (!isDev3Variant(task) || typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return false;
	return timingSafeEqual(Buffer.from(proof), Buffer.from(dev3AgentProof(task.id)));
}

export function hasChat(task: Task, chatId: string): boolean {
	return isOwnHarnessEnabled() && !!task.harnessChats?.some((chat) => chat.id === chatId);
}

/** Resolve a verified chat sender independently of whichever conversation is primary now. */
export function sendingChatId(task: Task, params: Record<string, unknown>): string | undefined {
	const id = params.sourceChatId;
	if (typeof id !== "string" || !id || !hasChat(task, id)) return;
	const proof = params.sourceChatProof;
	if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return;
	if (timingSafeEqual(Buffer.from(proof), Buffer.from(harnessSenderEnv(task.id, id).DEV3_CHAT_PROOF))) return id;
}

export function primaryChat(task: Task): string | undefined {
	return task.primaryChatId && isOwnHarnessEnabled() ? task.primaryChatId : undefined;
}

/**
 * The task's terminal agents only assist: dev3's own conversation or a primary chat speaks for it. Their hooks,
 * bells and exits never move its card, and nothing revives them.
 */
export function terminalIsSecondary(task: Task): boolean {
	return isDev3Variant(task) || !!primaryChat(task);
}

/** Reserve a non-terminal address in the existing pinned target shape so older hosts fail closed. */
export function targetChatId(task: Task, target: ScheduledMessageTarget): string | undefined {
	return target.kind === "agent" ? primaryChat(task) : chatIdFromHandle(target.paneId);
}

/**
 * Whether a prompt for `target` joins a dev3 conversation's inbox rather than a terminal. The
 * inbox takes the whole text, so only a terminal recipient needs a long body spilled to a file.
 */
export function routesToHarness(task: Task, target: ScheduledMessageTarget): boolean {
	// A dev3 task's panes exist only while terminal agents joined it; until then its inbox refuses any pane.
	return !!targetChatId(task, target) || (isDev3Variant(task) && (target.kind === "agent" || !hasExternalAgents(task)));
}

export function speaksForTask(task: Task, source: Pick<AgentMessageSource, "chatId" | "agent" | "dev3Agent">): boolean {
	// Positive proof only: a terminal agent that joined a dev3 task may hide its pane, so its absence proves nothing.
	if (isDev3Variant(task)) return source.dev3Agent === true && !source.agent && !source.chatId;
	const primary = primaryChat(task);
	if (primary || source.chatId) return !!primary && primary === source.chatId && hasChat(task, primary);
	if (!task.harnessChats?.length || !isOwnHarnessEnabled()) return true;
	const main = mainPaneEntry(task.sessionState?.panes ?? []);
	return !!main?.paneId && !main.parked && source.agent?.paneId === main.paneId;
}

type AgentIdentity = Pick<AgentMessageSource, "agent" | "chatId" | "agentUnavailable" | "dev3Agent">;

export async function senderIdentity(task: Task, params: Record<string, unknown>): Promise<AgentIdentity> {
	if (provenDev3Agent(task, params)) return { dev3Agent: true };
	const chatId = sendingChatId(task, params);
	if (chatId) return { chatId };
	const { captureSenderAgent } = await import("./scheduled-message-author");
	const identity = await captureSenderAgent(
		task,
		typeof params.sourcePaneId === "string" ? params.sourcePaneId : null,
		typeof params.sourcePid === "number" ? params.sourcePid : null,
		senderEvidenceOf(params),
	);
	return identity.ok ? { agent: identity.author } : { agentUnavailable: identity.detail };
}

/** Multi-agent coordinators grant their task's authority only to the verified primary. */
export async function primarySender(task: Task, params: Record<string, unknown>): Promise<boolean> {
	if (primaryChat(task)) return speaksForTask(task, { chatId: sendingChatId(task, params) });
	if (isDev3Variant(task)) return provenDev3Agent(task, params);
	if (!task.harnessChats?.length || !isOwnHarnessEnabled()) return true;
	return speaksForTask(task, await senderIdentity(task, params));
}
