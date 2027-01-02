/**
 * Discussions beside a dev3 Agent reply: the user selects part of a reply, asks about it, and the agent answers in that
 * thread. In a coordinator's chat a thread may also stand on its own: a topic, in the Topics panel.
 * The host derives them from the ledger (`src/bun/harness/discussions.ts`); the view only paints them.
 * decisions/2026/12/22/margin-discussions.md, decisions/2026/12/27/topics-by-meaning.md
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
	/** An agent's bare status: it does not count as unread. */
	quiet?: true;
	/** Only the user's, until the agent answered it. */
	state?: HarnessDiscussionState;
	/** Why its turn failed, when the turn said. */
	error?: string;
	/** What the provider refused, when that is why. */
	failure?: HarnessProviderFailure;
}

/**
 * An answer still being written: the text so far of the call `toolCallId`. Shown in its thread and nowhere stored; the
 * call can still fail, and only a message of the thread is an answer.
 */
export interface HarnessDiscussionPreview {
	toolCallId: string;
	discussionId: string;
	text: string;
}

/** The id of the message a call's answer becomes: a preview shows under it, so the two are one row. */
export const discussionAnswerId = (runId: string, toolCallId: string): string => `${runId}:${toolCallId}`;

/**
 * Whose turn it is in a coordinator's thread. `user`: the agent asked or left them an action, or its turn ended without
 * an answer. `agent`: the user wrote or decided, or the agent said it goes on. `none`: nobody owes anything.
 */
export type TopicTurn = "user" | "agent" | "none";

/** Why a topic is on the agent: a run is on the user's message, their answer is in its hands, or only its own word says so. */
export type TopicWork = "message" | "answer" | "said";

export const MAX_TOPIC_TITLE_CHARS = 120;
export const MAX_TOPIC_ACTION_CHARS = 300;
/** Finished topics a page of the history holds, and the newest ones the live list carries. */
export const FINISHED_TOPICS_PAGE = 50;

/** Where the next page of finished topics goes on: after this one, newest first. */
export interface FinishedTopicsCursor {
	at: string;
	id: string;
}

export interface HarnessDiscussion {
	id: string;
	/** The text it hangs on; a topic has none. */
	anchor?: HarnessDiscussionAnchor;
	/** A topic's origin: the user's message in the chat, or the agent. Absent with an `anchor`. */
	startedBy?: "chat" | "agent";
	at: string;
	/** What the agent named it; without one it goes by its first message. */
	title?: string;
	/** The task it is about, by its number on this board. */
	taskSeq?: number;
	messages: HarnessDiscussionMessage[];
	/** When it was resolved; a late answer still arrives, and it stays resolved. */
	resolvedAt?: string;
	/** The agent has a message of it in hand, or work it began with one: it cannot be removed yet. */
	busy?: true;
	/** The agent or dev3 closed it, not the user: what was still unread in it stays marked. */
	resolvedBy?: "agent" | "dev3";
	/**
	 * What only the user can do. `linked`: dev3 watches the request and closes the topic once it is over, so no reply of
	 * the user's moves it. `over`: the topic is finished, and this is kept only to be read.
	 */
	action?: { reason: string; where: string; todo: string; linked?: true; over?: true };
	/** Whose turn it is; only in a coordinator's chat, the host's word. */
	turn?: TopicTurn;
	/** Since when the topic is on `turn`'s side, set with it. With `none` it dates its place in the Archive. */
	turnAt?: string;
	/** Only with turn `agent`; absent while a message of the user's is there and no run is on it. */
	work?: TopicWork;
	/** The ids of the topics merged into this one: what a view kept under them is now this one's. */
	absorbed?: string[];
	/** The `at` of the newest message the user has seen: an agent message after it is unread. */
	readTo?: string;
}

/** A thread's message as the agent read it: only the host makes this part, from its own record. */
export interface HarnessDiscussionPart {
	kind: "discussion";
	/** The thread and the user's message in it. */
	id: string;
	messageId: string;
	/** The reply it hangs on; a topic has none, and `quote` is then its title. */
	entryId?: string;
	quote: string;
	text: string;
	/** The user removed the thread: the part says only that a message of one was here. */
	removed?: true;
}

export const removedDiscussionPart = (id: string): HarnessDiscussionPart => ({ kind: "discussion", id, messageId: "", entryId: "", quote: "", text: "", removed: true });

export const discussionNeedsRetry = (message: HarnessDiscussionMessage): boolean => message.state === "stopped" || message.state === "failed" || message.state === "silent";
export const discussionWaits = (message: HarnessDiscussionMessage): boolean => message.state === "sending" || message.state === "approval" || message.state === "answering";
