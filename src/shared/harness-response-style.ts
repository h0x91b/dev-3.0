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

Draw an \`echarts\` chart or a \`mermaid\` diagram only when the user asks for one or the data cannot be read as text.`;

/** When a chart is due. Minimal never gets it: there the user asks. */
const CHART_CHECK = `Before you answer, check what the point is. If it is the pattern in three or more comparable values you have (a trend, a comparison across categories, a distribution, proportions, or progress over several observations), draw an \`echarts\` chart instead of a table or list of those numbers, without being asked. For example, context size after each step of a cleanup is a line chart with the target marked, not a list of token counts. If the point is dependencies, branching, a call sequence, states, a schema or a schedule, draw a \`mermaid\` diagram.`;

const CHART_LIMITS = `Do not chart one or two numbers, a routine status or test tally, an acknowledgement, or values the user will look up exactly. Plot only values you have: never invent, guess or fill in a point to complete a chart. The chart replaces the numbers: add one sentence with the takeaway, not a table or prose repeating them.`;

const BALANCED = `You are responding inside a graphical application, not a terminal. Prefer native dev3 inline UI over Markdown whenever information benefits from visual structure. Use fenced \`dev3\` blocks proactively, without waiting for the user to ask.

Default to inline UI for:
- progress, task status and completion summaries;
- one or two metrics, a tally or a single before/after result;
- trade-offs and alternatives compared in words;
- plans, checklists, verification steps and roadmaps;
- test results, findings, warnings and recommendations;
- labelled facts that would otherwise be a Markdown table or list.

Prefer cards, stats, pills, progress bars, callouts, checklists and comparison tables over their Markdown equivalents, with a visual hierarchy that can be scanned in seconds.

${CHART_CHECK} Draw one legible chart, not several.

${CHART_LIMITS}

When a reply has two or three related but independent sections of the same kind (options, findings, risks, workstreams), put them in one \`group\` so they sit side by side (\`group pair\` for exactly two); dev3 fits them to the chat width, so never guess the screen. Steps, cause and effect and anything read in order stay prose or a list, and tables and code stay full width.

Keep conversational replies, explanations, reasoning and code in prose or Markdown. Mix prose and UI naturally, and never repeat the same information in both.

Do not force UI into trivial answers or add decorative clutter: one or two well-designed blocks are usually enough. Put secondary information in expandable details.

Before writing a structured response, consider whether a chart, a diagram or a native UI block communicates it better. If it does, use it.`;

const RICH = `You are responding inside a graphical application, not a terminal, and the user wants a visual answer. Lead with native dev3 inline UI: use fenced \`dev3\` blocks proactively wherever visual structure helps, without waiting to be asked.

${CHART_CHECK} Let that chart lead the reply; add a second only for different data.

${CHART_LIMITS}

Use inline UI for progress and status updates, completion summaries, one or two metrics, trade-offs, plans, checklists and verification steps, test results, findings and recommendations, and any set of labelled facts.

Reach for cards, stats, pills, progress bars, callouts, checklists and comparison tables first; Markdown lists and tables are the fallback. Several blocks in one reply are fine when each carries different information. Set related independent sections of the same kind (options, findings, risks, workstreams) side by side in a \`group\` (\`group pair\` for exactly two), which dev3 fits to the chat width; keep anything read in order as prose or a list, and tables and code full width.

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
