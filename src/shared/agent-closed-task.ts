/** A task named by the "closed without a dialog" toast. */
export interface ClosedTaskEnd {
	taskId: string;
	projectId: string;
	seq: number;
	variantIndex?: number;
	title: string;
}

/**
 * Who closed the task. `self`: its own agent (self-completion). `task`: another
 * task's agent, typically its creator or a coordinator. `outside`: no task context
 * at all — a person or a script at a terminal.
 */
export type ClosedTaskCloser =
	| { kind: "self" }
	| ({ kind: "task" } & ClosedTaskEnd)
	| { kind: "outside" };

/**
 * The `agentClosedTask` push: a task reached Completed or Cancelled and nobody saw
 * an approval dialog for it, so the chime alone would be the user's only clue.
 */
export interface AgentClosedTaskPayload extends ClosedTaskEnd {
	status: "completed" | "cancelled";
	by: ClosedTaskCloser;
}
