import type { HarnessTranscriptMessage, HarnessUserPart } from "../../shared/harness-conversation";
import { DISCUSSION_TOOL, type HarnessDiscussionPart } from "../../shared/harness-discussions";

/**
 * What the main conversation shows of the agent's work on discussions: nothing, as long as it only answered in them.
 * A turn that did more keeps its rows, under a line that names the discussion it came from.
 */

export const onlyDiscussions = (parts: readonly HarnessUserPart[] | undefined): parts is HarnessDiscussionPart[] => !!parts?.length && parts.every((part) => part.kind === "discussion");

type Assistant = Extract<HarnessTranscriptMessage, { role: "assistant" }>;
type User = Extract<HarnessTranscriptMessage, { role: "user" }>;

const answers = (block: { kind: string; name?: string }) => block.kind === "tool" && block.name === DISCUSSION_TOOL;

/** The blocks without the calls that answered a discussion: the same array when it has none. */
export function withoutDiscussionCalls<Block extends { kind: string; name?: string }>(blocks: readonly Block[]): readonly Block[] {
	return blocks.some(answers) ? blocks.filter((block) => !answers(block)) : blocks;
}

/** Whether these blocks say or did something the thread does not show. Thinking alone is no news. */
export function saysMore(blocks: readonly { kind: string; name?: string; text?: string }[]): boolean {
	return blocks.some((block) => !answers(block) && block.kind !== "thinking" && (block.kind !== "text" || !!block.text?.trim()));
}

const trimmed = new WeakMap<Assistant, Assistant>();

export interface DiscussionTranscript {
	messages: HarnessTranscriptMessage[];
	/** Indexes of messages that show no row. */
	hidden: Set<number>;
	/** The newest turn was only about discussions and showed nothing here: neither do its status, end and recovery. */
	quietEnd: boolean;
}

/** `byMessage`, with what belongs to a hidden reply moved to the one shown before it in the same turn. */
export function onShownReply<Value>(byMessage: ReadonlyMap<number, Value>, messages: readonly HarnessTranscriptMessage[], hidden: ReadonlySet<number>): Map<number, Value> {
	const moved = new Map<number, Value>();
	for (const [index, value] of byMessage) {
		let at = index;
		while (at > 0 && hidden.has(at) && messages[at].role === "assistant") at--;
		if (at === index || (messages[at].role === "assistant" && !hidden.has(at))) moved.set(at, value);
	}
	return moved;
}

/** `messages` without the calls that answered discussions, and which of them the main conversation leaves out. `goesOn`: the running turn, stored here so far, says more in what it streams. */
export function discussionTranscript(messages: HarnessTranscriptMessage[], goesOn = false): DiscussionTranscript {
	const hidden = new Set<number>();
	let changed = false;
	const shown = messages.map((message) => {
		if (message.role !== "assistant") return message;
		const blocks = withoutDiscussionCalls(message.blocks);
		if (blocks === message.blocks) return message;
		changed = true;
		let own = trimmed.get(message);
		if (!own) trimmed.set(message, (own = { ...message, blocks: blocks as Assistant["blocks"] }));
		return own;
	});
	let turn: number[] | null = null;
	let quietEnd = false;
	const close = (more = false) => {
		quietEnd = !more && !!turn && turn.every((index) => messages[index].role !== "assistant" || !saysMore((messages[index] as Assistant).blocks));
		if (quietEnd) for (const index of turn as number[]) hidden.add(index);
		turn = null;
	};
	messages.forEach((message, index) => {
		if (message.role === "user" && !message.steered) {
			close();
			turn = onlyDiscussions(message.parts) ? [index] : null;
			return;
		}
		if (message.role === "user" && onlyDiscussions(message.parts)) hidden.add(index);
		// What stands between turns, such as a compaction, is not the turn's.
		else if (turn && message.role === "assistant") turn.push(index);
		if (message.role === "assistant" && message.blocks.length > 0 && (shown[index] as Assistant).blocks.length === 0 && !message.error && !message.stopped) hidden.add(index);
	});
	close(goesOn);
	return { messages: changed ? shown : messages, hidden, quietEnd };
}

/** The discussions a turn of several began with, one line each. */
export const discussionParts = (message: User | { parts?: readonly HarnessUserPart[] }): HarnessDiscussionPart[] => (message.parts ?? []).filter((part): part is HarnessDiscussionPart => part.kind === "discussion");
