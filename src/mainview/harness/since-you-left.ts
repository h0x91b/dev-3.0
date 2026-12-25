import { SUBAGENT_TOOL, type HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";

const FILE_TOOLS = new Set(["edit", "write"]);
const FENCE = /^(```|~~~)/;
const THEMATIC_BREAK = /^([-*_])(\s*\1){2,}$/;
const HEADING = /^#{1,6}\s+/;
const LINE_MARKUP = /^(>\s*|[-*+]\s+|\d+[.)]\s+)/;

/** What the agent did while the user was away: its replies, the files it changed, the subagents it ran and how it last spoke. */
export interface SinceYouLeft {
	/** Assistant messages that said something; steps that only called tools are not replies. */
	replies: number;
	files: string[];
	subagents: string[];
	lastReply: string | null;
	/** Where the user left is older than the loaded messages, so the counts cover only those. */
	partial: boolean;
}

/** A reply's first line of prose, a heading only when nothing else is: code fences skipped, markers and inline emphasis dropped. */
export function firstProseLine(text: string): string | null {
	let fenced = false;
	let heading: string | null = null;
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (FENCE.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced || THEMATIC_BREAK.test(line)) continue;
		const isHeading = HEADING.test(line);
		const plain = line.replace(HEADING, "").replace(LINE_MARKUP, "").replace(/\*\*|__|`/g, "").trim();
		if (!plain) continue;
		if (!isHeading) return plain;
		heading ??= plain;
	}
	return heading;
}

/**
 * What reached the conversation after the message the user left on (`from`, null: an empty conversation) and
 * up to the newest one when they came back (`until`). A `from` the messages no longer hold counts all of them.
 * Null when nothing came. Every string is safe to show on one line.
 */
export function sinceYouLeft(
	conversation: { messages: readonly HarnessTranscriptMessage[]; truncated: boolean },
	from: string | null,
	until: string | null,
): SinceYouLeft | null {
	const { messages, truncated } = conversation;
	const end = until === null ? -1 : messages.findIndex((message) => message.id === until);
	if (end < 0) return null;
	const left = from === null ? -1 : messages.findIndex((message) => message.id === from);
	const files: string[] = [];
	const subagents: string[] = [];
	// Started and finished meanwhile: named once.
	const named = new Set<string>();
	const ran = (id: string | undefined, label: string) => {
		if (id !== undefined && named.has(id)) return;
		if (id !== undefined) named.add(id);
		subagents.push(visibleApprovalText(label));
	};
	let replies = 0;
	let lastReply: string | null = null;
	for (const message of messages.slice(left + 1, end + 1)) {
		if (message.role === "user") for (const part of message.parts ?? []) if (part.kind === "subagent") ran(part.subagent.subagentId, part.subagent.label);
		if (message.role !== "assistant") continue;
		let said = false;
		for (const block of message.blocks) {
			if (block.kind === "text") {
				const line = firstProseLine(block.text);
				if (line) lastReply = visibleApprovalText(line);
				said ||= block.text.trim() !== "";
			}
			if (block.kind !== "tool") continue;
			const path = typeof block.args.path === "string" ? block.args.path : "";
			if (FILE_TOOLS.has(block.name) && path && !block.result?.isError) {
				const shown = visibleApprovalText(path);
				if (!files.includes(shown)) files.push(shown);
			}
			if (block.name === SUBAGENT_TOOL) {
				const label = block.result?.subagent?.label ?? block.result?.subagentStarted?.label ?? (typeof block.args.label === "string" ? block.args.label : "");
				if (label && !block.result?.subagentStarted?.act) ran(block.result?.subagentStarted?.subagentId, label);
			}
		}
		if (said) replies++;
	}
	if (replies === 0 && files.length === 0 && subagents.length === 0) return null;
	return { replies, files, subagents, lastReply, partial: from !== null && left < 0 && truncated };
}

/** How long the user was away, in the locale's short units, never rounded up: minutes, then hours, then days. */
export function formatAway(ms: number, locale: string): string {
	const minutes = Math.max(1, Math.floor(ms / 60_000));
	const [value, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 48 * 60 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
	return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}
