import { useSyncExternalStore } from "react";
import { DEV3_AGENT_ID, isDev3Variant } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
import type { Task } from "../../shared/types";
import { useAgents } from "../hooks/useAgents";

const selection = new Map<string, string | null>();
const pendingInstructions = new Map<string, string>();
const listeners = new Set<() => void>();
const key = (taskId: string) => `dev3-chat-tab:${taskId}`;

function selected(taskId: string): string | null {
	if (selection.has(taskId)) return selection.get(taskId) ?? null;
	try { return sessionStorage.getItem(key(taskId)); } catch { return null; }
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** A local view choice, even when the agent was created by another window. Null shows the whole terminal. */
export function focusHarnessChat(taskId: string, chatId: string | null, instruction?: string): void {
	if (chatId && instruction) pendingInstructions.set(harnessConversationKey(taskId, chatId), instruction);
	selection.set(taskId, chatId);
	try {
		if (chatId) sessionStorage.setItem(key(taskId), chatId);
		else sessionStorage.removeItem(key(taskId));
	} catch { /* Keep the choice in this window. */ }
	for (const listener of listeners) listener();
}

/** Keep an optional follow-up only until the chat receives it or the handoff fails. */
export function takeHandoffInstruction(conversationKey: string): string | undefined {
	const instruction = pendingInstructions.get(conversationKey);
	pendingInstructions.delete(conversationKey);
	return instruction;
}

export function useWorkspaceChats(task: Task | undefined) {
	const available = !!task?.harnessChats?.length && !isDev3Variant(task);
	const agents = useAgents(available);
	const chats = available && agents.some((agent) => agent.id === DEV3_AGENT_ID) ? task.harnessChats : undefined;
	const selectedId = useSyncExternalStore(subscribe, () => task && selected(task.id));
	return { chats, chat: chats?.find((chat) => chat.id === selectedId) };
}
