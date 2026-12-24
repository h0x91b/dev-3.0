/**
 * Discussions beside a dev3 Agent reply: the user selects part of a reply, asks about it, and the agent answers in that
 * thread. The host derives them from the ledger (`src/bun/harness/discussions.ts`); the view only paints them.
 * decisions/2026/12/22/margin-discussions.md
 */
import type { HarnessProviderFailure } from "./harness-provider-failure";
import { REVIEW_CHAT_EXCERPT_LIMIT } from "./review";

/** The tool the agent answers a thread with: its call never shows as a step of the main conversation. */
export const DISCUSSION_TOOL = "reply_in_discussion";
export const MAX_DISCUSSION_QUOTE_CHARS = REVIEW_CHAT_EXCERPT_LIMIT;
export const MAX_DISCUSSION_TEXT_CHARS = 20_000;
export const MAX_DISCUSSIONS = 200;
export const MAX_DISCUSSION_MESSAGES = 200;
/** How much text around the quote tells equal phrases of one reply apart. */
export const DISCUSSION_CONTEXT_CHARS = 60;

/** Which text of which stored reply a thread hangs on, as the reader saw it (no Markdown marks). */
export interface HarnessDiscussionAnchor {
	entryId: string;
	quote: string;
	/** The reply's text right before and after the quote, without its whitespace. */
	before: string;
	after: string;
	/** Which occurrence of the quote in the reply, from 0. */
	nth: number;
}

/**
 * Where the user's message is. `sending`: on its way; `approval`: held until the user decides on the agent's calls;
 * `answering`: the agent has it. `stopped`, `failed` and `silent`: its turn ended without an answer.
 */
export type HarnessDiscussionState = "sending" | "approval" | "answering" | "stopped" | "failed" | "silent";

export interface HarnessDiscussionMessage {
	id: string;
	at: string;
	from: "user" | "agent";
	text: string;
	/** Only the user's, until the agent answered it. */
	state?: HarnessDiscussionState;
	/** Why its turn failed, when the turn said. */
	error?: string;
	/** What the provider refused, when that is why. */
	failure?: HarnessProviderFailure;
}

export interface HarnessDiscussion {
	id: string;
	anchor: HarnessDiscussionAnchor;
	messages: HarnessDiscussionMessage[];
	/** When the user resolved it; a late answer still arrives, and it stays resolved. */
	resolvedAt?: string;
	/** The agent has a message of it in hand, or work it began with one: it cannot be removed yet. */
	busy?: true;
}

/** A thread's message as the agent read it: only the host makes this part, from its own record. */
export interface HarnessDiscussionPart {
	kind: "discussion";
	/** The thread and the user's message in it. */
	id: string;
	messageId: string;
	entryId: string;
	quote: string;
	text: string;
	/** The user removed the thread: the part says only that a message of one was here. */
	removed?: true;
}

export const removedDiscussionPart = (id: string): HarnessDiscussionPart => ({ kind: "discussion", id, messageId: "", entryId: "", quote: "", text: "", removed: true });

export const discussionNeedsRetry = (message: HarnessDiscussionMessage): boolean => message.state === "stopped" || message.state === "failed" || message.state === "silent";
export const discussionWaits = (message: HarnessDiscussionMessage): boolean => message.state === "sending" || message.state === "approval" || message.state === "answering";
