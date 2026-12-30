/**
 * What the host's restart gate tells every window: whether an app restart, or a quit, waits for dev3 Agent work to finish,
 * how many conversations it waits for, and the last deferred restart that failed.
 */

import { harnessChatId, harnessOwnerTaskId } from "./harness-chats";

/** The refusal of work that starts nothing until the restart is over: agents and logs read it as it is, a window in its own words. */
export const RESTART_HELD_ERROR = "dev3 is about to restart or quit, so nothing new starts. Try again once it is back, or cancel it.";

/** Whether an RPC failed only because a restart is pending; the transport may wrap the text. */
export const isRestartHeld = (error: unknown): boolean => String((error as Error | null)?.message ?? error).includes(RESTART_HELD_ERROR);

/** Who asked. Every value ends the dev3 process; all but `quit` start it again. */
export type RestartSource = "quit" | "update" | "update-auto" | "update-cli" | "update-silent" | "move-to-applications";

/** `waiting`: work holds it. `restarting`: it runs, or runs in a moment after the user agreed to lose their drafts. */
export type RestartPhase = "idle" | "waiting" | "restarting";

/** A dev3 Agent conversation a restart waits for. Ids only: no title or text goes out with the gate's state. */
export interface RestartChat {
	projectId: string;
	taskId: string;
	/** A chat added to the task; null for a dev3 Agent task's own conversation. */
	chatId: string | null;
}

const CHAT_WORK = /^harness:(.+):([^:]+)$/;

/** The gate's key for one conversation's work. Any other key is dev3's own work: it holds a restart but names no chat. */
export function chatWorkKey(projectId: string, conversationKey: string): string {
	return `harness:${projectId}:${conversationKey}`;
}

/** The conversation behind a work key, or null for dev3's own work (a message being delivered, say). */
export function chatOfWorkKey(key: string): RestartChat | null {
	const match = CHAT_WORK.exec(key);
	if (!match) return null;
	return { projectId: match[1], taskId: harnessOwnerTaskId(match[2]), chatId: harnessChatId(match[2]) ?? null };
}

/** The gate's key for a task start being prepared: dev3's own work, so it names no chat. */
export function startWorkKey(projectId: string, taskId: string): string {
	return `start:${projectId}:${taskId}`;
}

/** A task start being prepared. */
export interface StartingTask {
	projectId: string;
	taskId: string;
}

export function startOfWorkKey(key: string): StartingTask | null {
	const [kind, projectId, taskId] = key.split(":");
	return kind === "start" && projectId && taskId ? { projectId, taskId } : null;
}

export interface RestartWaitState {
	phase: RestartPhase;
	/** dev3 Agent conversations working right now, in every project; a background chat counts as its own. */
	working: number;
	/** Those conversations, longest at work first; as many as `working`. */
	chats: RestartChat[];
	/** Jobs of dev3's own that hold the restart too: a message being delivered, a task start being prepared. */
	other: number;
	/** The task starts among `other`. */
	starting: number;
	/** Conversations stopped in the middle of a turn for the restart: they go on by themselves after it. */
	paused: RestartChat[];
	/** No new turn starts: messages queue until the restart is over. */
	turnsWait: boolean;
	/** Nobody asked for it: a person can still take it over. */
	automatic: boolean;
	/** Background commands hold the restart and the chats work on meanwhile; an automatic one waits ten minutes at most. */
	forCommands: boolean;
	/** How many background commands hold it. */
	commands: number;
	/** What kept an automatic restart from happening for so long that the chats work on until it tries again; null otherwise. */
	gaveWay: "typing" | "drafts" | "work" | null;
	/** No dev3 Agent work is left, and the restart now waits for the user to stop typing for 30 seconds. */
	typing: boolean;
	/** No work is left and nobody types, and unsent text that is not on disk in this many windows or tabs holds the restart. */
	drafts: number;
	source: RestartSource | null;
	/** Epoch ms the pending restart was first asked for. */
	since: number | null;
	/** The last restart that ran after a wait and failed; `at` tells a new failure from one already shown. */
	failure: { message: string; at: number } | null;
}

export const IDLE_RESTART_WAIT: RestartWaitState = { phase: "idle", working: 0, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts: 0, source: null, since: null, failure: null };

/** A background command that ends with dev3, of a chat or of one of its subagents. */
export interface RestartCommand extends RestartChat {
	id: string;
	/** The agent's title for it, or what it runs. */
	name: string;
	elapsedMs: number;
	/** It ends within this long by its own time limit. */
	leftMs?: number;
	/** The agent called it no service, but it has been silent or running so long that it may be one. */
	maybeServer?: { silentMs: number };
}

/** `commands`: real work, lost when cut off, longest running first. `services` never end by themselves and lose nothing. */
export interface RestartCommands {
	commands: RestartCommand[];
	services: RestartCommand[];
}

/** A chat at work when the user quits, with what it started beside itself. */
export interface QuitChat extends RestartChat {
	subagents: number;
}

/** What a quit asks about. `terminalAgents` run in sessions of their own and live on. */
export interface QuitWork extends RestartCommands {
	chats: QuitChat[];
	/** Task starts being prepared: one cut off goes on at the next start of dev3. */
	starts: StartingTask[];
	terminalAgents: number;
}

/** The user agreed, at `at`, to lose the unsent drafts there were; `by` is the page that agreed (its heartbeat client id). */
export interface RestartConsent {
	at: number;
	by: string | null;
}
