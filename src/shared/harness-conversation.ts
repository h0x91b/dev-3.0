/**
 * What the renderer sees of a harness task's conversation (design D4, H2b): text-only user and
 * assistant messages, the composer's account and model, and the live turn's push events.
 */

export interface HarnessTranscriptMessage {
	/** pi's session entry id. */
	id: string;
	role: "user" | "assistant";
	/** Markdown from the agent; the user's text as typed. */
	text: string;
	/** ISO time of the session entry. */
	at: string;
	/** `provider/model` that wrote an assistant message. */
	model?: string;
	/** Set when an assistant message ended in an error. */
	error?: string;
	/** Set when the user stopped it: whatever text it has is all it wrote. */
	stopped?: true;
}

export interface HarnessModelRef {
	provider: string;
	id: string;
}

export interface HarnessModelOption extends HarnessModelRef {
	name: string;
}

export interface HarnessComposerAccount {
	id: string;
	label: string;
	/** False when its last verification found no provider sign-in: it cannot run a turn. */
	signedIn: boolean;
}

export interface HarnessComposerChoice {
	accountId: string;
	/** Null: pi starts on the account's own default. */
	model: HarnessModelRef | null;
}

export interface HarnessComposerState {
	accounts: HarnessComposerAccount[];
	/** Null when no pi account can run a turn: the composer is disabled. */
	choice: HarnessComposerChoice | null;
}

export interface HarnessConversation {
	/** The newest messages only, oldest first. */
	messages: HarnessTranscriptMessage[];
	/** Older messages exist that `messages` leaves out. */
	truncated: boolean;
	/** The turn running in this dev3, if any. */
	runningRunId: string | null;
	/** The running turn's assistant message as streamed so far; later pushes continue it. Null with no turn. */
	runningReply: string | null;
	composer: HarnessComposerState;
}

interface HarnessConversationEventBase {
	projectId: string;
	taskId: string;
	runId: string;
}

export type HarnessConversationEvent = HarnessConversationEventBase &
	(
		| { kind: "turn-started"; prompt: string; at: string }
		| { kind: "assistant-delta"; delta: string }
		/** One assistant message finished; the next delta starts a new one. */
		| { kind: "assistant-done" }
		| { kind: "turn-ended"; outcome: string; error?: string }
	);
