import { useEffect, useSyncExternalStore } from "react";
import { DEV3_AGENT_ID, hasDev3Terminal, isDev3Variant } from "../../shared/dev3-agent";
import { harnessConversationKey } from "../../shared/harness-chats";
import { ACTIVE_STATUSES, type Task } from "../../shared/types";
import { useAgents } from "../hooks/useAgents";

/** A chat id, null for the terminal; a task with no entry follows its primary. */
const selection = new Map<string, string | null>();
/** The terminal tabs once a chat took over, recorded against that primary so another one starts fresh. */
type TerminalView = { state: "ended" | "reopened"; primary: string };
const terminalViews = new Map<string, TerminalView>();
/** A dev3 task's terminal the view saw end, by what held it: a later agent or shell opens a new one. */
const endedDev3Terminals = new Map<string, string>();
const pendingInstructions = new Map<string, string>();
const listeners = new Set<() => void>();
const key = (taskId: string) => `dev3-chat-tab:${taskId}`;

function selected(taskId: string): string | null | undefined {
	if (selection.has(taskId)) return selection.get(taskId);
	try {
		const stored = sessionStorage.getItem(key(taskId));
		return stored === null ? undefined : stored || null;
	} catch { return undefined; }
}

function terminalView(taskId: string, primary: string): TerminalView["state"] | undefined {
	const view = terminalViews.get(taskId);
	return view?.primary === primary ? view.state : undefined;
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

function forgetChoice(taskId: string) {
	selection.delete(taskId);
	try { sessionStorage.removeItem(key(taskId)); } catch { /* Keep the choice in this window. */ }
}

function setTerminalView(taskId: string, view: TerminalView) {
	terminalViews.set(taskId, view);
	notify();
}

/** Forgets an explicit terminal choice: a reload or a session that comes back must not jump to the terminal. */
export function markTaskTerminalEnded(taskId: string, primary: string): void {
	if (selected(taskId) === null) forgetChoice(taskId);
	setTerminalView(taskId, { state: "ended", primary });
}

/** The user asked for the terminal back: it may restore or offer to resume its session again. */
export function reopenTaskTerminal(taskId: string, primary: string): void {
	setTerminalView(taskId, { state: "reopened", primary });
	focusHarnessChat(taskId, null);
}

/** An ended terminal's session is back on its own: offer it again. The chat on screen stays. */
export function clearTaskTerminalEnded(taskId: string): void {
	terminalViews.delete(taskId);
	notify();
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
	terminal: "shown" | "ended";
	reopened: boolean;
}

export function useWorkspaceChats(task: Task | undefined): WorkspaceChats {
	const available = !!task?.harnessChats?.length && !isDev3Variant(task);
	const agents = useAgents(available);
	const chats = available && agents.some((agent) => agent.id === DEV3_AGENT_ID) ? task.harnessChats : undefined;
	const choice = useSyncExternalStore(subscribe, () => task && selected(task.id));
	const primary = chats?.find((chat) => chat.id === task?.primaryChatId);
	const view = useSyncExternalStore(subscribe, () => task && primary ? terminalView(task.id, primary.id) : undefined);
	const terminal = view === "ended" ? view : "shown";
	const chosen = choice ? chats?.find((chat) => chat.id === choice) : undefined;
	const chat = chosen ?? (choice === null && terminal === "shown" ? undefined : primary);
	return { chats, chat, primary, terminal, reopened: view === "reopened" };
}

/** Who holds a dev3 task's terminal (its agent panes, the user's opening of it), as one comparable value. */
function dev3TerminalHolders(task: Task): string {
	const panes = (task.sessionState?.panes ?? []).flatMap((pane) => (pane.paneId && !pane.parked ? [pane.paneId] : []));
	return [...panes, task.userTerminal?.openedAt ?? ""].join(",");
}

/** The view saw a dev3 task's terminal end: back to its conversation until an agent or the user opens it again. */
export function markDev3TerminalEnded(task: Task): void {
	endedDev3Terminals.set(task.id, dev3TerminalHolders(task));
	forgetChoice(task.id);
	notify();
}

export interface Dev3TaskTerminal {
	/** A terminal agent joined this dev3 task, or the user opened a shell in it: its terminal tabs are offered. */
	shown: boolean;
	/** The Terminal tab is the one on screen; otherwise the conversation is. */
	selected: boolean;
}

/**
 * A dev3 task's Terminal tab, beside its conversation: offered only while a joined agent or the user's shell runs.
 * The conversation stays on screen unless this window picked the terminal (`focusHarnessChat(id, null)`).
 */
export function useDev3TaskTerminal(task: Task | undefined): Dev3TaskTerminal {
	const live = !!task && hasDev3Terminal(task) && !task.hibernated && !task.preparing && !task.shuttingDown && ACTIVE_STATUSES.includes(task.status);
	const holders = live ? dev3TerminalHolders(task) : "";
	const ended = useSyncExternalStore(subscribe, () => (task ? endedDev3Terminals.get(task.id) : undefined));
	const choice = useSyncExternalStore(subscribe, () => task && selected(task.id));
	const shown = live && ended !== holders;
	// The record caught up with the end. A restarted tmux hands out the same pane ids again, so the mark must not outlive it.
	const taskId = task?.id;
	useEffect(() => {
		if (taskId && !live) endedDev3Terminals.delete(taskId);
	}, [taskId, live]);
	return { shown, selected: shown && choice === null };
}
