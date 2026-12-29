import { OWN_AGENT_FULL_NAME } from "./own-agent-name";

/** What choosing a task's main agent did: the pane now owns the role, or why it may not. */
export type MainAgentOutcome =
	| { outcome: "made-main"; taskId: string; seq: number; paneId: string; previousPaneId: string | null; agent: string; already: boolean }
	| { outcome: "declined"; taskId: string; seq: number; stale?: boolean }
	| { outcome: "refused"; message: string };

export const MAIN_AGENT_NATIVE_REFUSAL =
	"Choosing the main agent needs a tmux task terminal: the native terminal backend keeps its main agent in its first pane.";

export const DEV3_STAYS_PRIMARY_REFUSAL =
	`${OWN_AGENT_FULL_NAME.en}, stays this task's primary agent: a terminal agent that joined it cannot take over. Hand the work to it with \`dev3 message\` instead.`;
