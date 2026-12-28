/**
 * How dev3's own skills read in a dev3 Agent's skill list, which every request carries: when to load each one, and no
 * more. Their files keep a longer description for the terminal agents. The user's and the project's skills are never touched.
 */
import { DEV3_SKILL_NAMES } from "../../shared/dev3-skill-names";

const LINES: Readonly<Record<string, string>> = {
	"dev3-ui-blocks": "The catalog of dev3's inline UI blocks: the fenced dev3 block, with pictures, video and audio. Load it before your first block if its text is not in this conversation.",
	"dev3-charts": "Charts and diagrams drawn in your reply: a mermaid fence for structure (flowchart, sequence, state, ER, Gantt), an echarts fence with one Apache ECharts option as JSON, no functions, for quantities. A plain line or bar chart needs only title, xAxis, yAxis and series. Load this for anything else, again if its text has left the conversation.",
	"ask-dev3": "How something is done in dev3 itself. Use when the user asks 'how do I…' or 'can dev3…' about tasks, variants, worktrees, diffs and review, PRs, dev servers, remote or mobile access, notifications, coordinators or dev3 Agent chats, or wants to change how dev3 looks or works and it is not clear whether a setting or an extension does it.",
	"dev3-artifact": "Make, publish or revise a dev3 HTML artifact. Use when the user asks for an artifact or a page, wants something to share with other people, or needs filters, a form or live data; any other report is your reply. Not for Claude Artifacts, CI/build artifacts or package outputs.",
	"dev3-bug-hunter": "A focused bug hunt that changes nothing, seeded so that parallel variants search different parts of the code. Use when the user wants a bug-hunting pass.",
	"dev3-coordinator": "Turn THIS task into a coordinator, keeping its work and history. ONLY when the user explicitly asks (/dev3-coordinator, 'make this task a coordinator'); never on your own initiative and never for another task.",
	"dev3-extensions": "Write, run, check or debug a dev3 extension (plugin): a board view, a palette command, a card or side panel in a dev3 Agent chat, a new tool for dev3 Agent. Also for what a plugin can and cannot change, and for one that shows Failed to load, Not trusted, Incompatible or falls back to Kanban.",
	"dev3-project-config": "Load it FIRST for any question about project configuration: setup, dev and cleanup scripts, clone paths, base branch, sparse checkout, peer review, .dev3/config.json or .dev3/config.local.json. Never edit that JSON by hand: dev3 config schema|show|get|set.",
	"dev3-share-artifact": "Publish a local HTML report or dev3 artifact as a checked link outside the app (a GitHub gist). Use for 'share this report', 'give me a link', 'open it on my phone', 'put it online', to send it to someone, attach it to an issue or share a new version, also when nobody says gist.",
};

/** `skill` with dev3's short line, when it is one dev3 installed. */
export function withOwnLine<T extends { name: string; description?: string; source?: string }>(skill: T): T {
	const line = skill.source !== "project" && DEV3_SKILL_NAMES.has(skill.name) ? LINES[skill.name] : undefined;
	return line ? { ...skill, description: line } : skill;
}
