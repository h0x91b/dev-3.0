import type { HarnessTranscriptMessage } from "../../shared/harness-conversation";

/** The assistant messages written on another model than the one before them, by index, with that model. */
export function modelDividers(messages: readonly HarnessTranscriptMessage[]): Map<number, string> {
	const dividers = new Map<number, string>();
	let previous: string | undefined;
	messages.forEach((message, index) => {
		if (message.role !== "assistant" || !message.model) return;
		if (previous && message.model !== previous) dividers.set(index, message.model);
		previous = message.model;
	});
	return dividers;
}
