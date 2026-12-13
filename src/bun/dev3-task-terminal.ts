import { isDev3Variant } from "../shared/dev3-agent";
import type { Task } from "../shared/types";

/**
 * Refuses a terminal-only action on a dev3 task in plain words, before it can
 * fail later on a missing pane or a "resume it first" that resume cannot fix.
 */
export function assertTaskHasTerminal(task: Task, refusal: string): void {
	if (isDev3Variant(task)) throw new Error(`Task ${task.id.slice(0, 8)} runs in dev3's own harness and has no terminal: ${refusal}`);
}

export const NO_EXTRA_AGENT_REFUSAL = "no other agent can join it. Reach its agent with `dev3 message` instead.";
export const NO_PANE_REFUSAL = "it has no panes. Run the command directly instead.";
export const NO_RESUME_REFUSAL = "there is no terminal session to resume. Reach its agent with `dev3 message`, or `dev3 task wake` it if it is hibernated.";
