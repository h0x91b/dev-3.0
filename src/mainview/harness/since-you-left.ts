import { SUBAGENT_TOOL, type HarnessTranscriptMessage } from "../../shared/harness-conversation";
import { visibleApprovalText } from "../../shared/visible-text";

const FILE_TOOLS = new Set(["edit", "write"]);

/** What the agent did after `since`: its replies, the files it changed, the subagents it ran and how it last spoke. */
export interface SinceYouLeft {
	replies: number;
	files: string[];
	subagents: string[];
	lastReply: string | null;
}

/** Null when nothing reached the conversation after `since`. Every string is safe to show on one line. */
export function sinceYouLeft(messages: readonly HarnessTranscriptMessage[], since: string): SinceYouLeft | null {
	const from = Date.parse(since);
	const after = messages.filter((message) => Date.parse(message.at) > from);
	if (after.length === 0) return null;
	const files: string[] = [];
	const subagents: string[] = [];
	let replies = 0;
	let lastReply: string | null = null;
	for (const message of after) {
		if (message.role !== "assistant") continue;
		replies++;
		for (const block of message.blocks) {
			if (block.kind === "text") {
				const line = block.text.split("\n").map((part) => part.trim()).find(Boolean);
				if (line) lastReply = visibleApprovalText(line);
			}
			if (block.kind !== "tool") continue;
			const path = typeof block.args.path === "string" ? block.args.path : "";
			if (FILE_TOOLS.has(block.name) && path && !block.result?.isError) {
				const shown = visibleApprovalText(path);
				if (!files.includes(shown)) files.push(shown);
			}
			if (block.name === SUBAGENT_TOOL) {
				const label = block.result?.subagent?.label ?? (typeof block.args.label === "string" ? block.args.label : "");
				if (label) subagents.push(visibleApprovalText(label));
			}
		}
	}
	return replies === 0 ? null : { replies, files, subagents, lastReply };
}

/** How long the user was away, in the locale's short units: minutes, then hours, then days. */
export function formatAway(ms: number, locale: string): string {
	const minutes = Math.max(1, Math.round(ms / 60_000));
	const [value, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 48 * 60 ? [Math.round(minutes / 60), "hour"] : [Math.round(minutes / 1440), "day"];
	return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}
