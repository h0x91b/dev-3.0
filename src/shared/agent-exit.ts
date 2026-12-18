/**
 * What a scheduled exit waits on: `now` — it already began; `turn-end` — a turn is running
 * (the caller's own, or a prompt the target reported); `unknown` — the target reported no
 * turn, so only a reported turn end or the deadline can close it.
 */
export type ExtraAgentExitWait = "now" | "turn-end" | "unknown";

/** What `dev3 agent exit` is told: the extra agent is scheduled to close, or why it is not. */
export type CliAgentExitOutcome =
	| {
		outcome: "scheduled"; taskId: string; seq: number; paneId: string; agent: string; self: boolean; already: boolean;
		wait: ExtraAgentExitWait;
		/** Time left before the pane is closed hard. */
		deadlineSeconds: number;
	}
	| { outcome: "declined"; taskId: string; seq: number; stale?: boolean }
	/** `main-agent` maps to its own exit code, so an agent that picked the wrong target is pointed at task completion. */
	| { outcome: "refused"; reason: "main-agent" | "not-extra"; message: string };

export const MAIN_AGENT_EXIT_MESSAGE =
	"This is the task's main agent; dev3 agent exit only closes extra agents. To hand the role to another agent first, run dev3 agent promote --agent <handle>. To finish the task, request completion: dev3 task move --status completed";
