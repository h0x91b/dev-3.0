import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";

/**
 * Which stored messages one run wrote. The transcript carries no run id, so a run owns the assistant messages
 * stored at or after it started and before the next run the view saw start. Both times come from the host's
 * clock: `turn-started.at` and pi's entry timestamps. A run the view never saw start (it opened mid-run)
 * starts at its prompt, the newest user message.
 */
export type RunStarts = ReadonlyMap<string, string>;

function lastUserAt(messages: readonly HarnessTranscriptMessage[]): string {
	for (let index = messages.length - 1; index >= 0; index--) if (messages[index].role === "user") return messages[index].at;
	return "";
}

/** The newest message of the run holding each call id. */
export function runCallMessages(messages: readonly HarnessTranscriptMessage[], runId: string, starts: RunStarts): Map<string, string> {
	const from = starts.get(runId) ?? lastUserAt(messages);
	let until: string | null = null;
	for (const at of starts.values()) if (at > from && (until === null || at < until)) until = at;
	const byCall = new Map<string, string>();
	for (const message of messages) {
		if (message.role !== "assistant" || message.at < from || (until !== null && message.at >= until)) continue;
		for (const block of message.blocks) if (block.kind === "tool") byCall.set(block.id, message.id);
	}
	return byCall;
}
