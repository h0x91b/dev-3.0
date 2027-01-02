import { flushSync } from "react-dom";
import { type HarnessNewsQuote, newsQuoteText } from "../../shared/harness-news-quote";
import { DEV3_CONVERSATION_TAB } from "../components/TaskTabs";
import { focusHarnessChat } from "./chat-selection";

/** The message box on screen of each chat: puts a quote into its draft and takes the focus. Nothing is sent. */
const boxes = new Map<string, (quote: string) => void>();

export function takesNewsQuotes(taskId: string, take: (quote: string) => void): () => void {
	boxes.set(taskId, take);
	return () => {
		if (boxes.get(taskId) === take) boxes.delete(taskId);
	};
}

/** From the Session panel the chat may be behind the task's terminal: then it comes in front first. */
export function askAboutNews(taskId: string, quote: HarnessNewsQuote): void {
	if (!boxes.has(taskId)) flushSync(() => focusHarnessChat(taskId, DEV3_CONVERSATION_TAB));
	boxes.get(taskId)?.(newsQuoteText(quote));
}
