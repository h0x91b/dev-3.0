import type { HarnessBlock, HarnessTranscriptMessage } from "../../shared/harness-conversation";
import type { HarnessLiveBlock } from "./useHarnessConversation";
import type { RunStarts } from "./run-scope";

/**
 * What "Copy as Markdown" puts on the clipboard for the agent's reply: the Markdown it wrote, never the rendered DOM.
 * Text blocks keep every character; thoughts and tool calls are left out, and the pieces they split are joined in
 * order by one blank line, so a list or a fence on either side stays a block of its own.
 */
export function replyMarkdown(blocks: readonly (HarnessBlock | HarnessLiveBlock)[]): string {
	const texts = blocks.flatMap((block) => (block.kind === "text" && block.text.trim() ? [block.text] : []));
	if (texts.length === 1) return texts[0];
	return texts.map((text, index) => (index === 0 ? text.replace(/\n+$/, "") : index === texts.length - 1 ? text.replace(/^\n+/, "") : text.replace(/^\n+|\n+$/g, ""))).join("\n\n");
}

type Assistant = Extract<HarnessTranscriptMessage, { role: "assistant" }>;

/**
 * The ended turns' replies, keyed by the index of each turn's last assistant message, each with the indices of the
 * messages whose text it copies. A turn is a ledger run when one covers the message (the rule `runLastMessages` foots
 * turns by); messages no run covers, as in an older history, group by the user's prompt before them. A steer does not
 * start a turn. The running turn has none: its answer is not written yet. A failed attempt that a later message of
 * the same turn retried is left out, as the conversation supersedes it.
 */
export function replyTurns(messages: readonly HarnessTranscriptMessage[], starts: RunStarts, running: string | null): Map<number, number[]> {
	const ordered = [...starts.entries()].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
	const runOf = (at: string): string | null => {
		let owner: string | null = null;
		for (const [runId, from] of ordered) if (at >= from) owner = runId;
		return owner;
	};
	const turns = new Map<number, number[]>();
	let members: number[] = [];
	let current: string | null = null;
	const close = () => {
		const kept = members.filter((index, position) => position === members.length - 1 || !(messages[index] as Assistant).error);
		if (members.length && current !== `run:${running}`) turns.set(members[members.length - 1], kept);
		members = [];
	};
	let prompt = -1;
	messages.forEach((message, index) => {
		if (message.role === "user" && !message.steered) prompt = index;
		if (message.role !== "assistant") return;
		const run = runOf(message.at);
		const key = run ? `run:${run}` : `prompt:${prompt}`;
		if (key !== current) close();
		current = key;
		members.push(index);
	});
	close();
	return turns;
}

/** The turn's reply as one Markdown text, in the order it was written. */
export function turnMarkdown(messages: readonly HarnessTranscriptMessage[], indices: readonly number[]): string {
	return replyMarkdown(indices.flatMap((index) => (messages[index] as Assistant).blocks));
}
