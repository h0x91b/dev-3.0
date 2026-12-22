/**
 * An inline task button: a message the agent proposes for another task and only the user passes on, as the user. A click
 * sends it to a dev3 conversation; for a terminal agent it copies the text and opens the task, and nothing is sent.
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
/** Nothing was sent, proven: another click is safe. */
export type OfferNotSentReason = "busy" | "refused" | "changed" | "blocked";

export type OfferSentMode = "started" | "steered" | "answered";

export type MessageOfferState =
	| { kind: "ready" }
	| { kind: "changed"; reason: OfferChangeReason }
	| { kind: "blocked"; reason: OfferBlockReason }
	| { kind: "sending" }
	| { kind: "sent"; mode: OfferSentMode; at: string }
	/** dev3 cannot tell whether it arrived: never sent again. */
	| { kind: "unknown" };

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
	/** Its agent runs in a terminal: the user pastes the text there, and dev3 never calls it sent. */
	terminal?: true;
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
