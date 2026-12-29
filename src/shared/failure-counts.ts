/**
 * What dev3 counts of its own failures, as counter keys built from fixed words only. A name that is not in a list here
 * (or, for a CLI command, in the CLI's own registry) becomes a bucket, so no argument, path, title or error text can
 * reach the file. decisions/2026/12/26/dev3-counts-its-own-failures.md
 */
import type { VentAgentFamily } from "./vents";

/** pi's own tools: a failed call is usually the agent's own command or edit, so only what dev3 or pi refused counts. */
export const PI_TOOLS = ["bash", "read", "edit", "write", "grep", "find", "ls"] as const;

/** The tools dev3 adds. */
export const DEV3_TOOLS = [
	"ask_user", "withdraw_question", "subagent", "background_command", "reply_in_discussion", "manage_topic", "settle_question", "report_decision", "report_news", "answer_task_question", "describe_task", "start_job", "offer_task_message", "show_permission_requests",
	"image_gen", "read_terminal", "task_watch", "context_list", "context_edit", "context_fold", "context_read", "skill_load", "skill_unload", "skill_status",
	"tool_search", "tool_load", "tool_unload",
] as const;

/** Every extension and MCP tool together. */
export const OTHER_TOOL = "extension-or-mcp";

export type CountedTool = (typeof PI_TOOLS)[number] | (typeof DEV3_TOOLS)[number] | typeof OTHER_TOOL;

export const TOOL_FAILURES = ["refused", "partly-refused", "invalid-arguments", "no-answer", "timed-out", "went-silent", "lost", "not-run", "failed"] as const;
export type ToolFailure = (typeof TOOL_FAILURES)[number];

/** The kinds of text dev3 puts into a chat by itself. */
export const ADDED_TEXTS = [
	"meter", "response-style", "level-note", "question-note", "subagent-kinds", "watch-digest", "skills", "tools-gone", "approval", "images-left-out",
	"go-on", "handoff", "discussion-removed", "peer-message", "notice", "vent-reminder", "rules-on-time",
	"section-addendum", "section-rules", "section-tools", "section-skills", "section-project-context", "section-progress", "section-profile", "section-notes", "section-other",
] as const;
export type AddedText = (typeof ADDED_TEXTS)[number];

const within = <T extends string>(list: readonly T[], value: string): value is T => (list as readonly string[]).includes(value);

export const isDev3Tool = (name: string): boolean => within(DEV3_TOOLS, name);
export const isPiTool = (name: string): boolean => within(PI_TOOLS, name);
export const countedTool = (name: string): CountedTool => (within(PI_TOOLS, name) || within(DEV3_TOOLS, name) ? name : OTHER_TOOL);

export const toolKey = (tool: string, failure: ToolFailure): string => `tool|${countedTool(tool)}|${failure}`;
export const textKey = (kind: AddedText): string => `text|${kind}`;
/** `command` comes from the CLI's own registry (`countedCommand`), never from what was typed. */
export const cliKey = (command: string, code: number, family: VentAgentFamily): string => `cli|${command}|${code}|${family}`;

/** The name of a failure in a vent (`dev3 vents … --kind`): `context_fold:refused`, `pr-create:1`. */
export function ventKindOf(key: string): string | null {
	const [source, name, what] = key.split("|");
	return source === "tool" || source === "cli" ? `${name.replaceAll(" ", "-")}:${what}` : null;
}

export const isVentKind = (value: unknown): value is string => typeof value === "string" && value.length <= 60 && /^[a-z_-]+:[a-z0-9-]+$/.test(value);
