import type { HarnessDiscussionMessage } from "../../shared/harness-discussions";

const ANSWERS_SHOWN = 3;

/** Where a thread's card opens: the last three answers with the questions before them, and everything still unanswered. */
export function historyStart(messages: readonly HarnessDiscussionMessage[]): number {
	const answers = messages.flatMap((message, index) => (message.from === "agent" ? [index] : []));
	if (answers.length <= ANSWERS_SHOWN) return 0;
	let start = answers[answers.length - ANSWERS_SHOWN];
	while (start > 0 && messages[start].from !== "user") start--;
	while (start > 0 && messages[start - 1].from === "user") start--;
	const unsettled = messages.findIndex((message) => message.state);
	return unsettled < 0 ? start : Math.min(start, unsettled);
}
