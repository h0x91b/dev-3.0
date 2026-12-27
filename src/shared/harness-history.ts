import type { HarnessAnswerTopic } from "./harness-answer-topics";
import type { HarnessMcpProblem } from "./harness-mcp";
import type { HarnessRunAccount, HarnessTranscriptMessage, HarnessTurnStats } from "./harness-conversation";

/**
 * Reading a dev3 Agent chat past its newest messages: pages in both directions and around one message, all named by
 * pi's session and entry ids, never by an index (`page-dev3-agent-chat-history` decision).
 */

/** One stored message of one conversation. A Restart changes `sessionId`; an edit can take `entryId` off the active branch. */
export interface ChatLocator {
	sessionId: string;
	/** `HarnessTranscriptMessage.id`. */
	entryId: string;
}

/** The most rows a chat view holds, the streaming reply included. A run of tool calls folded into one step is one row. */
export const MAX_WINDOW_ROWS = 100;
/** The most stored messages behind those rows: one folded step can stand for hundreds of tool calls. */
export const MAX_WINDOW_MESSAGES = 800;
/** The text those messages may hold together; the message being read stays however long it is. */
export const MAX_WINDOW_CHARS = 4_000_000;
/** Messages with words one page asks for: a reply of tool calls only folds away and does not count. */
export const HISTORY_PAGE_MESSAGES = 12;
/** The newest messages with words a view opens with. */
export const TAIL_MESSAGES = 40;
/** The most stored messages one page of them brings, those without words included. */
export const MAX_PAGE_MESSAGES = 200;

/** Whether a message shows words of its own, not only a folded step of tool calls. */
export const hasWords = (message: HarnessTranscriptMessage): boolean => message.role !== "assistant" || message.blocks.some((block) => block.kind === "text");

/** The text a message holds, tool bodies included: what the window's size is counted by. */
export function messageChars(message: HarnessTranscriptMessage): number {
	if (message.role === "user") return message.text.length + (message.parts ?? []).reduce((sum, part) => sum + (part.kind === "agent-message" ? part.body.length : 0), 0);
	if (message.role === "compaction") return 0;
	return message.blocks.reduce((sum, block) => {
		if (block.kind !== "tool") return sum + block.text.length;
		const args = Object.values(block.args).reduce<number>((size, value) => size + (typeof value === "string" ? value.length : 0), 0);
		return sum + args + (block.result ? block.result.text.length + (block.result.patch?.length ?? 0) : 0);
	}, 0);
}

/** `at`: around the shown message with this many before it, for a place in the history nothing is loaded from yet. */
export type HistoryAnchor = { before: string } | { after: string } | { around: string } | { at: number };

/** What the ledger holds about the runs that wrote a page, by run id: `getHarnessConversation` names only the newest ones. */
export interface HarnessRunFacts {
	starts: Record<string, string>;
	accounts?: Record<string, HarnessRunAccount>;
	stats: Record<string, HarnessTurnStats>;
	mcp?: Record<string, HarnessMcpProblem[]>;
	topics?: Record<string, HarnessAnswerTopic[]>;
}

export type HarnessHistoryPage =
	| {
			status: "ok";
			/** Oldest first; next to the anchor, and without it unless the page is `around` it. */
			messages: HarnessTranscriptMessage[];
			/** Stored messages remain past this page's ends. */
			hasOlder: boolean;
			hasNewer: boolean;
			/** How many of them, about: an entry that turns out to show nothing is counted. */
			older: number;
			newer: number;
			runs: HarnessRunFacts;
			/** `around` and `at` only: the shown message standing for the anchor, itself unless the anchor is never shown. */
			target?: string;
	  }
	/** The conversation restarted, or the anchor is no longer on its active branch. */
	| { status: "gone" };

/** The nearest message with the human's own words past a loaded one; `more`: another lies past it the same way. */
export type HarnessUserMessagePlace = { status: "ok"; target: string | null; more: boolean } | { status: "gone" };

/** `superseded`: a newer reveal or a jump replaced this one. `failed`: the read failed and can be tried again. */
export type RevealResult = "shown" | "gone" | "superseded" | "failed";

export interface RevealOptions {
	/** Called once the message's row is mounted: the place to centre, else the row itself. */
	target?: (row: HTMLElement) => Range | Element | null;
	/** Brings the place near the top of the view instead of its middle. */
	toTop?: boolean;
}

/** How another part of the chat moves it. The chat view owns every scroll. */
export interface ChatHistoryNav {
	reveal: (locator: ChatLocator, options?: RevealOptions) => Promise<RevealResult>;
}
