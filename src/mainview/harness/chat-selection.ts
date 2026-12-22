import { useSyncExternalStore } from "react";
import { DEV3_AGENT_ID, hasExternalAgents, isDev3Variant } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
import { ACTIVE_STATUSES, type Task } from "../../shared/types";
import { useAgents } from "../hooks/useAgents";

/** A chat id, null for the terminal; a task with no entry follows its primary. */
const selection = new Map<string, string | null>();
/** The terminal tab once a chat took over, recorded against that primary so another one starts fresh. */
type TerminalView = { state: "hidden" | "ended" | "reopened"; primary: string };
const terminalViews = new Map<string, TerminalView>();
/** A dev3 task's terminal the view saw end, by the agent panes it held: a later agent opens a new one. */
const endedDev3Terminals = new Map<string, string>();
const pendingInstructions = new Map<string, string>();
const listeners = new Set<() => void>();
const key = (taskId: string) => `dev3-chat-tab:${taskId}`;
const hiddenKey = (taskId: string) => `dev3-terminal-hidden:${taskId}`;

function selected(taskId: string): string | null | undefined {
	if (selection.has(taskId)) return selection.get(taskId);
	try {
		const stored = sessionStorage.getItem(key(taskId));
		return stored === null ? undefined : stored || null;
	} catch { return undefined; }
}

function terminalView(taskId: string, primary: string): TerminalView["state"] | undefined {
	const view = terminalViews.get(taskId);
	if (view) return view.primary === primary ? view.state : undefined;
	try { return sessionStorage.getItem(hiddenKey(taskId)) === primary ? "hidden" : undefined; } catch { return undefined; }
}

function notify() {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
}

/** A local view choice, even when the agent was created by another window. Null shows the whole terminal. */
export function focusHarnessChat(taskId: string, chatId: string | null, instruction?: string): void {
	if (chatId && instruction) pendingInstructions.set(harnessConversationKey(taskId, chatId), instruction);
	selection.set(taskId, chatId);
	try { sessionStorage.setItem(key(taskId), chatId ?? ""); } catch { /* Keep the choice in this window. */ }
	notify();
}

function setTerminalView(taskId: string, view: TerminalView) {
	terminalViews.set(taskId, view);
	try {
		if (view.state === "hidden") sessionStorage.setItem(hiddenKey(taskId), view.primary);
		else sessionStorage.removeItem(hiddenKey(taskId));
	} catch { /* Keep it in this window. */ }
	notify();
}

/** Only a view choice: the terminal's processes keep running. */
export function hideTaskTerminal(taskId: string, primary: string): void {
	setTerminalView(taskId, { state: "hidden", primary });
}

export function markTaskTerminalEnded(taskId: string, primary: string): void {
	setTerminalView(taskId, { state: "ended", primary });
}

/** The user asked for the terminal back: it may restore or offer to resume its session again. */
export function reopenTaskTerminal(taskId: string, primary: string): void {
	setTerminalView(taskId, { state: "reopened", primary });
	focusHarnessChat(taskId, null);
}

/** Keep an optional follow-up only until the chat receives it or the handoff fails. */
export function takeHandoffInstruction(conversationKey: string): string | undefined {
	const instruction = pendingInstructions.get(conversationKey);
	pendingInstructions.delete(conversationKey);
	return instruction;
}

/** @internal Tests only. */
export function _resetHarnessChatSelectionForTests(): void {
	selection.clear();
	terminalViews.clear();
	endedDev3Terminals.clear();
	pendingInstructions.clear();
}

export interface WorkspaceChats {
	chats: Task["harnessChats"];
	/** The chat on screen; undefined shows the terminal. */
	chat: NonNullable<Task["harnessChats"]>[number] | undefined;
	/** The chat that took over from the terminal, while the harness is on. */
	primary: NonNullable<Task["harnessChats"]>[number] | undefined;
	/** "shown" once a chat is primary may still be the user's explicit reopen: see `reopened`. */
	terminal: "shown" | "hidden" | "ended";
	reopened: boolean;
}

export function useWorkspaceChats(task: Task | undefined): WorkspaceChats {
	const available = !!task?.harnessChats?.length && !isDev3Variant(task);
	const agents = useAgents(available);
	const chats = available && agents.some((agent) => agent.id === DEV3_AGENT_ID) ? task.harnessChats : undefined;
	const choice = useSyncExternalStore(subscribe, () => task && selected(task.id));
	const primary = chats?.find((chat) => chat.id === task?.primaryChatId);
	const view = useSyncExternalStore(subscribe, () => task && primary ? terminalView(task.id, primary.id) : undefined);
	const terminal = view === "hidden" || view === "ended" ? view : "shown";
	const chosen = choice ? chats?.find((chat) => chat.id === choice) : undefined;
	const chat = chosen ?? (choice === null && terminal === "shown" ? undefined : primary);
	return { chats, chat, primary, terminal, reopened: view === "reopened" };
}

/** The agent panes a dev3 task's terminal holds, as one comparable value. */
function dev3TerminalPanes(task: Task): string {
	return (task.sessionState?.panes ?? []).flatMap((pane) => (pane.paneId && !pane.parked ? [pane.paneId] : [])).join(",");
}

/** The view saw a dev3 task's terminal end: back to its conversation until another agent joins. */
export function markDev3TerminalEnded(task: Task): void {
	endedDev3Terminals.set(task.id, dev3TerminalPanes(task));
	selection.delete(task.id);
	try { sessionStorage.removeItem(key(task.id)); } catch { /* Keep the choice in this window. */ }
	notify();
}

export interface Dev3TaskTerminal {
	/** Terminal agents joined this dev3 task and its Terminal tab is offered. */
	shown: boolean;
	/** The Terminal tab is the one on screen; otherwise the conversation is. */
	selected: boolean;
}

/**
 * A dev3 task's Terminal tab, beside its conversation: offered only while agents that joined it run.
 * The conversation stays on screen unless this window picked the terminal (`focusHarnessChat(id, null)`).
 */
export function useDev3TaskTerminal(task: Task | undefined): Dev3TaskTerminal {
	const live = !!task && hasExternalAgents(task) && !task.hibernated && !task.preparing && !task.shuttingDown && ACTIVE_STATUSES.includes(task.status);
	const panes = live ? dev3TerminalPanes(task) : "";
	const ended = useSyncExternalStore(subscribe, () => (task ? endedDev3Terminals.get(task.id) : undefined));
	const choice = useSyncExternalStore(subscribe, () => task && selected(task.id));
	const shown = live && ended !== panes;
	return { shown, selected: shown && choice === null };
}
