/**
 * What a caller learns after handing a prompt to a task's agent. Four answers, never
 * fewer: collapsing "cannot prove" into either neighbour is the defect the pane-input
 * seam exists to remove (decision 201), and collapsing "not typed yet, on purpose"
 * into "sent" would tell a sender its message is being read while it still sits in
 * dev3's memory.
 */

import type { PaneInputOutcome } from "./pane-input";

/**
 * - `delivered` — the backend accepted every step. Only tmux can say this; the native
 *   host cannot acknowledge input yet, so it never does (decision 201).
 * - `held` — accepted by dev3 and NOTHING was typed: a `dev3 message` waits for the
 *   pane to go quiet before it lands (`src/bun/agent-message-hold.ts`). Not a failure
 *   and never re-send it — it is queued, and a second copy would arrive as well.
 * - `unconfirmed` — input may or may not have landed. NOT a failure: re-sending is a
 *   double submit into a live agent, which is worse than either answer alone.
 * - `not-delivered` — nothing was sent, proven. Safe to report as a failure and safe
 *   to send again.
 */
export type AgentPromptDeliveryStatus = "delivered" | "held" | "unconfirmed" | "not-delivered";

export interface AgentPromptDelivery {
	readonly status: AgentPromptDeliveryStatus;
	/**
	 * The pane-input reason behind the status, where one exists. Carried verbatim so
	 * `pane-absent` and `pane-dead` stay distinguishable in logs even though both are
	 * `not-delivered` to every caller today.
	 */
	readonly reason?: string;
	readonly detail?: string;
	/** The pane the input went to (or waits for), where the arm knows it. */
	readonly paneId?: string;
}

/**
 * Map one pane-input verdict onto the caller vocabulary.
 *
 * `partial` joins `indeterminate` rather than `not-delivered`: a clean stop after the
 * text stage leaves that text sitting in the agent's input box, so a caller that
 * re-sent would submit it twice.
 */
export function agentPromptDeliveryFromPaneInput(outcome: PaneInputOutcome): AgentPromptDelivery {
	if (outcome.status === "delivered") return { status: "delivered" };
	const detail = outcome.detail;
	return {
		status: outcome.status === "not-started" ? "not-delivered" : "unconfirmed",
		reason: outcome.reason,
		...(detail === undefined ? {} : { detail }),
	};
}

/**
 * The verdict of a message dev3 accepted but has not typed yet: it lands when the pane
 * goes quiet. `delayMs` is the wait promised at that moment, so the prose quotes the
 * clock the hold is actually running rather than a restated constant.
 */
export function agentPromptHeld(delayMs: number, behindPrompt = false): AgentPromptDelivery {
	if (behindPrompt) {
		return {
			status: "held",
			reason: AGENT_PROMPT_HELD_BEHIND_PROMPT,
			detail: "held: the agent is showing a prompt; delivered after it is answered",
		};
	}
	return {
		status: "held",
		detail: `held until the pane goes quiet (about ${Math.round(delayMs / 1000)}s, longer while the user types)`,
	};
}

/**
 * The `reason` of a `held` verdict whose pane shows a permission menu or question
 * picker: nothing is typed until the prompt is answered, however long that takes (#2342).
 */
export const AGENT_PROMPT_HELD_BEHIND_PROMPT = "behind-prompt";

/** The `reason` of a `held` verdict whose pane another dev3 process owns: it types the text there and never tells us. */
export const AGENT_PROMPT_HELD_BY_PEER = "peer-process";

/** The `reason` of a `held` verdict for a harness task: the text is in its inbox, for the running turn's next step or a turn of its own. */
export const AGENT_PROMPT_QUEUED_FOR_HARNESS = "harness-inbox";

/** The conversation's inbox is full: nothing was filed, and the same message may be offered again under its id. */
export const AGENT_PROMPT_HARNESS_FULL = "harness-inbox-full";

/** The `reason` of every other verdict on a message handed to a Claude session through dev3's mod. Never typed. */
export const AGENT_PROMPT_CLAUDE_MOD = "claude-mod";

/** The `reason` of a `held` verdict for that session: Claude has it and gets it into its conversation after the current tool call, or when its turn ends. */
export const AGENT_PROMPT_QUEUED_IN_CLAUDE = "claude-queue";

/** The `reason` of a `held` verdict for a notice that waits on disk for the end of the agent's turn (`turn-end-notices.ts`). */
export const AGENT_PROMPT_AFTER_TURN = "after-turn";

/** A `held` message that no longer needs this app process: it is on disk, or in the agent's own queue. */
export function heldOutsideDev3(delivery: { reason?: string }): boolean {
	return delivery.reason === AGENT_PROMPT_AFTER_TURN || delivery.reason === AGENT_PROMPT_QUEUED_FOR_HARNESS || delivery.reason === AGENT_PROMPT_QUEUED_IN_CLAUDE;
}

/**
 * Whether the input may reach the agent without another send — the test a caller must
 * use before re-sending. `held` counts: it has not landed YET, but it will, and a
 * second copy would arrive too.
 */
export function agentPromptMayHaveLanded(delivery: AgentPromptDelivery): boolean {
	return delivery.status !== "not-delivered";
}

/** Whether a verdict waits behind the agent's open prompt: say so instead of "sent". */
export function heldBehindPrompt(delivery: { status?: string; reason?: string } | null | undefined): boolean {
	return delivery?.status === "held" && delivery.reason === AGENT_PROMPT_HELD_BEHIND_PROMPT;
}

/** What a click that typed into the agent learns: the file a long text went to, and the verdict. */
export interface SentAgentMessage {
	spilledPath: string | null;
	status: AgentPromptDeliveryStatus;
	reason?: string;
}

/** Narrow a delivery down to what goes back to the renderer. */
export function sentAgentMessage(delivery: { spilledPath: string | null; status: AgentPromptDeliveryStatus; reason?: string }): SentAgentMessage {
	return { spilledPath: delivery.spilledPath, status: delivery.status, ...(delivery.reason ? { reason: delivery.reason } : {}) };
}
