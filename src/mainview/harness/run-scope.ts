import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";

/**
 * Which stored messages one run wrote. The transcript carries no run id, so a run owns the assistant messages
 * stored at or after it started and before the next run started. Starts come from the host's ledger
 * (`run-start.at`, written before pi sees the prompt) and pi's entries from the same clock; a clock stepped back
 * between two runs would blur them. A run with no known start owns nothing.
 */
export type RunStarts = ReadonlyMap<string, string>;

/** The newest message of the run holding each call id. */
export function runCallMessages(messages: readonly HarnessTranscriptMessage[], runId: string, starts: RunStarts): Map<string, string> {
	const from = starts.get(runId);
	const byCall = new Map<string, string>();
	if (from === undefined) return byCall;
	let until: string | null = null;
	for (const at of starts.values()) if (at > from && (until === null || at < until)) until = at;
	for (const message of messages) {
		if (message.role !== "assistant" || message.at < from || (until !== null && message.at >= until)) continue;
		for (const block of message.blocks) if (block.kind === "tool") byCall.set(block.id, message.id);
	}
	return byCall;
}
