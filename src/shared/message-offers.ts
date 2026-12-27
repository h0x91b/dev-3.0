/**
 * An inline task button: a message the agent proposes for another task and only the user passes on, as the user. A click
 * sends it to a dev3 conversation, or types it into the task's terminal: typed text is what an agent takes as its user's own
 * words. Where dev3 cannot prove which program reads the terminal (Windows), it goes through dev3's Claude mod or is copied.
 * The host stores the offer; the card renders this view and nothing the model wrote beside `text`.
 * See decisions/2026/12/22/inline-task-message-button.md.
 */

/** dev3's own tool that makes one: the worker, the host and the renderer name it from here. */
export const OFFER_TOOL = "offer_task_message";

/** Short enough to be read whole on the card before it is sent. */
export const MAX_OFFER_CHARS = 2_000;
export const MAX_OFFER_LINES = 40;
export const MAX_OFFERS_PER_TURN = 5;
/** An older offer no longer sends: too much may have happened around it. */
export const OFFER_MAX_AGE_MS = 24 * 60 * 60 * 1_000;

/** The target's own state moved since the offer was made: this offer never sends again. */
export type OfferChangeReason = "input" | "question" | "approval" | "conversation" | "agent" | "status" | "old";
/** Why it cannot be sent now. */
export type OfferBlockReason =
	| "gone"
	| "closed"
	| "not-started"
	| "hibernated"
	| "stopping"
	| "harness-off"
	| "chat-gone"
	| "approval-open"
	| "source-closed";
/**
 * The recipient did not get it, proven: another click is safe. `unreached`: the terminal's Claude never asked for it.
 * `dropped`: it left Claude's queue unread. The rest are about typing: `no-agent`: the agent it was written for does not
 * run in that terminal; `restart`: dev3 itself was about to restart; `cancelled`: the user took back a click that waited for that; `prompt`, `draft`, `scrolled`: what the terminal showed; `terminal`: it could not be written to.
 */
export type OfferNotSentReason = "busy" | "restart" | "cancelled" | "refused" | "changed" | "blocked" | "unreached" | "dropped" | "no-agent" | "prompt" | "draft" | "scrolled" | "terminal";

/** What keeps a clicked message from being typed for now: it goes by itself once that is over. */
export type OfferWaitReason = Extract<OfferNotSentReason, "busy" | "prompt" | "draft" | "scrolled">;

export type OfferSentMode = "started" | "steered" | "answered";

export type MessageOfferState =
	| { kind: "ready" }
	| { kind: "changed"; reason: OfferChangeReason }
	| { kind: "blocked"; reason: OfferBlockReason }
	| { kind: "sending" }
	/** Clicked, and nothing typed yet. */
	| { kind: "waiting"; reason: OfferWaitReason }
	/** Clicked while dev3 waits to restart: it goes by itself once dev3 is back, or the restart is off. The user can cancel it. */
	| { kind: "held" }
	/** Claude works and has not read it: it goes in after the current step (`after`), else when the turn ends. May still be dropped. */
	| { kind: "queued"; at: string; after?: "step" }
	/** `read`: it had waited, and now the conversation holds it. */
	| { kind: "sent"; mode: OfferSentMode; at: string; read?: true }
	/** Typed into its terminal with an Enter; the agent has not reported it yet, and some never do. Never sent again. */
	| { kind: "typed"; at: string }
	/** dev3 cannot tell whether it arrived: never sent again. `unsubmitted`: the text was typed, the Enter was not. */
	| { kind: "unknown"; unsubmitted?: true };

export interface MessageOfferRecipient {
	projectId: string;
	projectName: string;
	taskId: string;
	/** The conversation or task its live events name. */
	conversationId: string;
	seq: number;
	variantIndex: number | null;
	title: string;
	/** Which agent of the task: a terminal agent when dev3 knows it, a dev3 conversation only when the task has several. */
	agent: string | null;
	/** Its agent runs in a terminal. `typed`: dev3 types it. `direct`: dev3 cannot, and its Claude mod takes it. `manual`: only the user can. */
	terminal?: "direct" | "typed" | "manual";
}

export interface MessageOfferView {
	id: string;
	text: string;
	at: string;
	recipient: MessageOfferRecipient;
	state: MessageOfferState;
	/** The target's waiting question: the one this answers, or one it leaves open. */
	question?: { text: string; answers: boolean };
	/** The target works now: the message reaches it at its next step. */
	working?: true;
	/** The last click sent nothing. */
	notSent?: { reason: OfferNotSentReason; detail?: string };
}
