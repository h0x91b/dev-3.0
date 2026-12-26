import type { HarnessRunAccount, HarnessTranscriptMessage } from "../../shared/harness-conversation";

/** A reply that failed before its first word is not drawn, and a line put on it would be lost. */
const drawn = (message: HarnessTranscriptMessage): message is Extract<HarnessTranscriptMessage, { role: "assistant" }> => message.role === "assistant" && message.blocks.length > 0;

/** The assistant messages written on another model than the one before them, by index, with that model. */
export function modelDividers(messages: readonly HarnessTranscriptMessage[]): Map<number, string> {
	const dividers = new Map<number, string>();
	let previous: string | undefined;
	messages.forEach((message, index) => {
		if (!drawn(message) || !message.model) return;
		if (previous && message.model !== previous) dividers.set(index, message.model);
		previous = message.model;
	});
	return dividers;
}

/**
 * The assistant messages written on another account than the one before them, by index, with that account.
 * A message belongs to the run that started last at or before it (`run-scope.ts`); a run with no account named
 * (from before accounts could change) neither starts nor ends a stretch.
 */
export function accountDividers(messages: readonly HarnessTranscriptMessage[], starts: ReadonlyMap<string, string>, accounts: Readonly<Record<string, HarnessRunAccount>> | undefined): Map<number, HarnessRunAccount> {
	const dividers = new Map<number, HarnessRunAccount>();
	if (!accounts || Object.keys(accounts).length === 0) return dividers;
	const ordered = [...starts.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
	let previous: string | undefined;
	messages.forEach((message, index) => {
		if (!drawn(message)) return;
		let runId: string | undefined;
		for (const [id, at] of ordered) if (at <= message.at) runId = id;
		const account = runId ? accounts[runId] : undefined;
		if (!account) return;
		if (previous && account.accountId !== previous) dividers.set(index, account);
		previous = account.accountId;
	});
	return dividers;
}
