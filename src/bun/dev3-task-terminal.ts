import { isDev3Variant } from "../shared/dev3-agent";
import type { Task } from "../shared/types";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";

/**
 * Refuses a terminal-only action on a dev3 task in plain words, before it can
 * fail later on a missing pane or a "resume it first" that resume cannot fix.
 */
export function assertTaskHasTerminal(task: Task, refusal: string): void {
	if (isDev3Variant(task)) throw new Error(`Task ${task.id.slice(0, 8)} runs in dev3's own harness and has no terminal: ${refusal}`);
}

/**
 * A terminal agent may join a dev3 task only in a tmux session dev3 opens for it; the native
 * terminal backend (all of Windows) has no such session to open.
 */
export function assertCanAddTerminalAgent(task: Task, platform: NodeJS.Platform = process.platform): void {
	if (!isDev3Variant(task)) return;
	if (platform === "win32" || taskTerminalBackendIdentity(task) === "native") {
		throw new Error(`Task ${task.id.slice(0, 8)} runs in dev3's own harness: ${NO_EXTRA_AGENT_WITHOUT_TMUX}`);
	}
}

/** The user's own terminal in a dev3 task is a tmux session too. A terminal task already has one. */
export function assertCanOpenUserTerminal(task: Task, platform: NodeJS.Platform = process.platform): void {
	if (!isDev3Variant(task)) throw new Error(`Task ${task.id.slice(0, 8)} already runs in a terminal: open a new window in it instead.`);
	if (platform === "win32" || taskTerminalBackendIdentity(task) === "native") {
		throw new Error("A terminal beside dev3 Agent needs tmux, which this task's terminal backend does not use.");
	}
}

export const NO_EXTRA_AGENT_WITHOUT_TMUX = "a terminal agent can join it only through tmux, and this task uses the native terminal backend. Reach its agent with `dev3 message` instead.";
/** What a joining terminal agent cannot do in a dev3 task: dev3 keeps the conversation and the primary role. */
export const DEV3_JOIN_TAKEOVER_REFUSAL = "dev3 Agent stays this task's primary agent, so a joining terminal agent cannot take over, receive a handoff or open in a named tab.";
export const NO_PANE_REFUSAL = "it has no panes until a terminal agent joins it. Run the command directly instead.";
export const NO_RESUME_REFUSAL = "there is no terminal session to resume. Reach its agent with `dev3 message`, or `dev3 task wake` it if it is hibernated.";
