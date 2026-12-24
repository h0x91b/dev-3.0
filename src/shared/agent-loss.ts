/** Why many agents ended at once, as far as dev3 can tell. */
export type AgentLossCause =
	/** At least one of them, or the model proxy, was ended by a signal: a kill by name or pattern reaches everything. */
	| "signal"
	/** Every terminal went with its agent. */
	| "terminals"
	| "unknown";

export interface LostAgent {
	taskId: string;
	projectId: string;
	seqLabel: string;
}

/** Many agents ended at once. One per incident; gone once resumed, dismissed, or every task runs again. */
export interface AgentLossNotice {
	id: string;
	cause: AgentLossCause;
	agents: LostAgent[];
	resuming: boolean;
}
