/**
 * What the renderer sees of a harness task's conversation (design D4, H2b, H3a): user messages,
 * assistant messages as text, thinking and tool blocks, the composer's account and model, and the
 * live turn's push events.
 */

/** A tool's result, clipped for the wire: what a card shows, not what the model saw. */
export interface HarnessToolResult {
	text: string;
	isError: boolean;
	/** The unified patch an edit made (pi's `details.patch`). */
	patch?: string;
}

export type HarnessBlock =
	/** Markdown from the agent. */
	| { kind: "text"; text: string }
	| { kind: "thinking"; text: string; redacted?: true; shortened?: true }
	/** A tool call; `result` is absent until the tool has ended. */
	| { kind: "tool"; id: string; name: string; args: Record<string, unknown>; result?: HarnessToolResult; shortened?: true };

/** The blocks a message streams before pi stores it: text and thinking (tools arrive as their own events). */
export type HarnessStreamBlock = Extract<HarnessBlock, { kind: "text" | "thinking" }>;

interface HarnessMessageBase {
	/** pi's session entry id. */
	id: string;
	/** ISO time of the session entry. */
	at: string;
}

export type HarnessTranscriptMessage = HarnessMessageBase &
	(
		| {
				role: "user";
				/** As typed. */
				text: string;
		  }
		| {
				role: "assistant";
				blocks: HarnessBlock[];
				/** `provider/model` that wrote it. */
				model?: string;
				/** Set when it ended in an error. */
				error?: string;
				/** Set when the user stopped it: whatever it has is all it wrote. */
				stopped?: true;
		  }
	);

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
	/** The running turn's unstored assistant message as streamed so far; later pushes continue it. Null with no turn. */
	runningMessage: HarnessStreamBlock[] | null;
	/** The last turn started and never ended, and no dev3 runs it now: it died with the dev3 that ran it. */
	interrupted: boolean;
	/** A newer dev3 continued this conversation: this one refuses its turns, so the composer is disabled. */
	newerVersion: boolean;
	/** Messages dev3 queued for the agent (`dev3 message`, the description) that no turn has taken yet. */
	queued: number;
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
		| { kind: "thinking-delta"; delta: string }
		/** One assistant message finished; the next delta starts a new one. */
		| { kind: "assistant-done" }
		/** `args` are clipped like a stored tool block's. */
		| { kind: "tool-started"; toolCallId: string; name: string; args: Record<string, unknown> }
		/** The end of the tool's output so far; each one replaces the last. */
		| { kind: "tool-progress"; toolCallId: string; tail: string }
		| { kind: "tool-ended"; toolCallId: string; result: HarnessToolResult }
		| { kind: "turn-ended"; outcome: string; error?: string }
		/** The inbox changed; `runId` is the running turn's, or empty. */
		| { kind: "queued"; count: number }
	);
