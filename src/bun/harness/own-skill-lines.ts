/**
 * How dev3's own skills read in a dev3 Agent's skill list, which every request carries: when to load each one, and no
 * more. Their files keep a longer description for the terminal agents. The user's and the project's skills are never touched.
 */
import { DEV3_SKILL_NAMES } from "../../shared/dev3-skill-names";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

const LINES: Readonly<Record<string, string>> = {
	"dev3-ui-blocks": "The catalog of the fenced dev3 block (inline UI, pictures, video, audio). Load it before your first block if its text is not in this conversation.",
	"dev3-charts": "Charts in your reply: a mermaid fence for structure, an echarts fence with one Apache ECharts option as JSON, no functions, for quantities. A plain line or bar chart needs only title, xAxis, yAxis and series; load this for anything else, again if its text has left the conversation.",
	"ask-dev3": `How something is done in dev3 itself: 'how do I…', 'can dev3…' about any of its features (tasks, variants, review, PRs, dev servers, remote access, notifications, coordinators, ${OWN_AGENT_NAME} chats), or a wish to change how it looks or works when it is not clear whether a setting or an extension does it.`,
	"dev3-artifact": "Make, publish or revise a dev3 HTML artifact, when your rules call for one. Not for Claude Artifacts, CI/build artifacts or package outputs.",
	"dev3-bug-hunter": "A focused bug hunt that changes nothing. Use when the user wants a bug-hunting pass.",
	"dev3-coordinator": "Turn THIS task into a coordinator, keeping its work and history. ONLY when the user explicitly asks (/dev3-coordinator, 'make this task a coordinator'); never on your own initiative and never for another task.",
	"dev3-extensions": `Write, run, check or debug a dev3 extension (plugin): a board view, palette command, chat card or panel, or tool for ${OWN_AGENT_NAME}. Also for what a plugin can change, and for one that fails to load, is not trusted or falls back to Kanban.`,
	"dev3-project-config": "Load it FIRST for anything about project configuration: setup, dev and cleanup scripts, clone paths, base branch, sparse checkout, .dev3/config*.json. Never edit that JSON by hand: dev3 config schema|show|get|set.",
	"dev3-share-artifact": "Publish a local HTML report or dev3 artifact as a checked link outside the app (a GitHub gist): 'share this report', 'give me a link', 'open it on my phone', a new version of a shared one, also when nobody says gist.",
};

/** `skill` with dev3's short line, when it is one dev3 installed. */
export function withOwnLine<T extends { name: string; description?: string; source?: string }>(skill: T): T {
	const line = skill.source !== "project" && DEV3_SKILL_NAMES.has(skill.name) ? LINES[skill.name] : undefined;
	return line ? { ...skill, description: line } : skill;
}
