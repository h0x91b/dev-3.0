import type { ConversationFidelity, ConversationSource } from "./conversation-model";
import type { AgentPromptDelivery } from "./agent-prompt-delivery";

/**
 * What crosses the RPC boundary when one task's conversation is handed to a
 * different agent. The retelling itself never does — it is written to a file and
 * the new agent is pointed at it (`src/bun/conversation-handoff.ts`).
 */

/** The conversation a handoff would retell, as the picker needs to describe it. */
export interface HandoffPreview {
	source: ConversationSource;
	sessionId: string | null;
	turns: number;
	toolCalls: number;
	fidelity: ConversationFidelity["level"];
}

/** One agent pane whose own conversation a handoff can retell. */
export interface HandoffSourceOption {
	paneId: string;
	/** It is the task's main agent now. */
	main: boolean;
	/** The agent as the user knows it: name and preset. */
	agent: string;
	preview: HandoffPreview;
}

/** What the "+ Agent" dialog may hand over: the newest conversation, and each live agent's own. */
export interface TaskHandoffOptions {
	newest: HandoffPreview;
	/** Live agent panes with a retellable conversation, main first; empty on the native backend. */
	sources: HandoffSourceOption[];
}

/** What actually happened to the retelling after the new agent's pane opened. */
export interface HandoffOutcome {
	path: string;
	chars: number;
	source: ConversationSource;
	delivery: AgentPromptDelivery;
}

export interface SpawnAgentResult {
	paneId: string;
	backend: "tmux" | "native";
	agentId: string | null;
	configId: string | null;
	/** The tmux window ("tab") the agent opened in; absent for a split of the current window. */
	window?: string;
	/** Null when the spawn was an ordinary extra agent, with nothing handed over. */
	handoff: HandoffOutcome | null;
	/** The new agent took over as the task's main agent. */
	main: boolean;
	/** The agent the handoff came from, scheduled to close after its current turn. */
	closingSource: { paneId: string; agent: string } | null;
}
