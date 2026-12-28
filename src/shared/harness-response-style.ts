/**
 * How much dev3's own harness agent leans on inline UI blocks: the user's Response style (Settings → Agents).
 * The level reaches the agent as a conversation message, never as system-prompt text, so changing it appends one
 * message and leaves every byte the model already saw, and its prompt cache, untouched
 * (decisions/2026/12/20/harness-response-style-as-conversation-message.md).
 */

export const HARNESS_RESPONSE_STYLES = ["minimal", "balanced", "rich"] as const;
export type HarnessResponseStyle = (typeof HARNESS_RESPONSE_STYLES)[number];
export const DEFAULT_HARNESS_RESPONSE_STYLE: HarnessResponseStyle = "balanced";

/** Whether a level asks for inline UI on its own: its chats always hold the `dev3-ui-blocks` catalog. Minimal loads it when a block is due. */
export function responseStyleUsesBlocks(level: HarnessResponseStyle | undefined): boolean {
	return level === "balanced" || level === "rich";
}

/** The custom message type that carries the level; its `details.level` names which one. */
export const RESPONSE_STYLE_MESSAGE_TYPE = "dev3.response-style";

/** A stored value, or the default for anything that is not a known level. */
export function harnessResponseStyle(value: unknown): HarnessResponseStyle {
	return (HARNESS_RESPONSE_STYLES as readonly unknown[]).includes(value) ? (value as HarnessResponseStyle) : DEFAULT_HARNESS_RESPONSE_STYLE;
}

/** What a settings load keeps: a non-default level, else nothing. A Balanced pick is written once, then dropped on the next load. */
export function harnessResponseStyleSetting(value: unknown): HarnessResponseStyle | undefined {
	const level = harnessResponseStyle(value);
	return level === DEFAULT_HARNESS_RESPONSE_STYLE ? undefined : level;
}

const HEAD =
	"[dev3] Response style: {name}. The user picked it in dev3's settings; it replaces any earlier response style. This is a standing formatting preference, not a request: do not reply to it or acknowledge it, answer the user's own messages.\n\n";

const MINIMAL = `You are responding inside a graphical application, but the user prefers text. Answer in ordinary prose and Markdown by default.

Use a fenced \`dev3\` block only when it clearly communicates better than text: a completion summary, a set of metrics, or a comparison that would otherwise be a wide table. One block per reply at most; load the \`dev3-ui-blocks\` skill before your first. Never use UI for conversational replies, explanations, reasoning or code.

Draw an \`echarts\` chart or a \`mermaid\` diagram only when the user asks for one or the data cannot be read as text. Plot only values you have.`;

/** When a chart is due. Minimal never gets it: there the user asks. */
const CHART_CHECK = `Before you answer, check what the point is. The pattern in three or more comparable values you have (a trend, a comparison, a distribution, proportions, progress over time) is an \`echarts\` chart, not a table or list, without being asked: context size after each step of a cleanup is a line with the target marked. Dependencies, branching, a call sequence, states, a schema or a schedule are a \`mermaid\` diagram.`;

const CHART_LIMITS = `No chart for one or two numbers, a routine status or test tally, or values the user will look up exactly. Plot only values you have: never invent or fill in a point. The chart replaces the numbers: add one sentence with the takeaway.`;

const BALANCED = `You are in a graphical application, not a terminal. Use fenced \`dev3\` blocks proactively, without being asked, wherever visual structure helps: progress, status and completion summaries, one or two metrics, trade-offs in words, plans, checklists and verification steps, test results, findings and recommendations, and labelled facts that would otherwise be a Markdown table or list.

${CHART_CHECK} Draw one legible chart, not several.

${CHART_LIMITS}

Conversation, explanations, reasoning and code stay prose or Markdown. Never say the same in both, and force no UI into a trivial answer: one or two well-designed blocks are usually enough, more in a report. Secondary information goes in expandable details.`;

const RICH = `You are responding inside a graphical application, not a terminal, and the user wants a visual answer. Lead with native dev3 inline UI: use fenced \`dev3\` blocks proactively wherever visual structure helps, without waiting to be asked.

${CHART_CHECK} Let that chart lead the reply; add a second only for different data.

${CHART_LIMITS}

Use inline UI for progress and status updates, completion summaries, one or two metrics, trade-offs, plans, checklists and verification steps, test results, findings and recommendations, and any set of labelled facts.

Reach for cards, stats, pills, progress bars, callouts, checklists and comparison tables first; Markdown lists and tables are the fallback. Several blocks in one reply are fine when each carries different information.

Keep short conversational replies, reasoning and code in prose or Markdown, and never repeat the same information in both. Put secondary information in expandable details.`;

const BODIES: Record<HarnessResponseStyle, { name: string; body: string }> = {
	minimal: { name: "Minimal", body: MINIMAL },
	balanced: { name: "Balanced", body: BALANCED },
	rich: { name: "Rich", body: RICH },
};

/** One clause per level for the meter line of every model call: the full instruction is sent once and drifts out of focus. */
const REMINDERS: Record<HarnessResponseStyle, string> = {
	minimal: "reply style Minimal: prose and Markdown by default, inline UI only where it is clearly better than text",
	balanced: "reply style Balanced: dev3 inline UI for structured info, echarts when the point is a pattern in 3+ values, mermaid for branching, prose to explain",
	rich: "reply style Rich: lead with dev3 inline UI, echarts first when the point is a pattern in 3+ values, mermaid for branching",
};

/** The level's short reminder. New words reach new meter lines only: a line keeps the text pinned for it. */
export function responseStyleReminder(level: HarnessResponseStyle): string {
	return REMINDERS[level];
}

/** What the agent is told for one level: byte-stable, so a message already sent re-reads the same. */
export function responseStyleInstruction(level: HarnessResponseStyle): string {
	const { name, body } = BODIES[level];
	return HEAD.replace("{name}", name) + body;
}
