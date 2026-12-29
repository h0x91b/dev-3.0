/**
 * What dev3 leaves out of pi's own system text: only what the request says elsewhere (the tool list repeats `tools`, most
 * `edit` and `write` rules repeat those tools' descriptions) or what cannot apply. pi writes a section whether dev3 wants
 * it or not, so one of the same name replaces it. The same bytes on every turn: a change here re-sends the section.
 */
import type { ExtensionFactory, PiModule } from "./turn";
import { SKILL_LOAD_TOOL } from "./skill-lifecycle";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

/**
 * In place of pi's "Use read to examine files instead of cat or sed", which GPT followed with one file per call: each
 * extra call reads the whole chat again (decisions/2026/12/28/calls-known-in-advance-go-together.md).
 */
const TOGETHER_RULE = "Send calls that do not wait for each other in one message: every file or range you already know you need, edits of different files.";
const SHELL_READS = " Several quick reads may share one bash command.";
const PI_ENV_RULE = "You can inspect PI_* environment variables for current model and session details.";
const PI_READ_RULE = "Use read to examine files instead of cat or sed.";

/** All that pi's rules for these two add to their descriptions. */
const EDIT_RULE = "Use edit for targeted changes, with all changes to one file in one call. Use write only for new files or complete rewrites.";

export function basePromptExtension(engine: Pick<PiModule, "createEditToolDefinition" | "createWriteToolDefinition" | "formatSkillsForPrompt" | "getReadmePath">, cwd: string): ExtensionFactory {
	const repeated = new Set([...(engine.createEditToolDefinition(cwd).promptGuidelines ?? []), ...(engine.createWriteToolDefinition(cwd).promptGuidelines ?? [])]);
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			const { sections, toolGuidelines, selectedTools = [], skills = [] } = event.systemPromptOptions;
			sections.tools = "They are described in the request's own tool list.";
			sections.docs = `${OWN_AGENT_NAME} runs on the pi engine. Only when the user asks about pi itself (its SDK, extensions, themes, models), read ${engine.getReadmePath()} and the docs/ and examples/ beside it.`;
			for (const [name, rules] of Object.entries(toolGuidelines)) toolGuidelines[name] = rules.filter((rule) => !repeated.has(rule));
			if (toolGuidelines.bash) toolGuidelines.bash = toolGuidelines.bash.map((rule) => (rule === PI_ENV_RULE ? "PI_* environment variables name the current model and session." : rule));
			if (selectedTools.includes("read")) toolGuidelines.read = [TOGETHER_RULE + (selectedTools.includes("bash") ? SHELL_READS : ""), ...(toolGuidelines.read ?? []).filter((rule) => rule !== PI_READ_RULE)];
			if (selectedTools.includes("edit") && selectedTools.includes("write")) toolGuidelines.edit = [EDIT_RULE, ...(toolGuidelines.edit ?? [])];
			// pi's header says to `read` a skill's file; whoever has skill_load is told how by that tool's own rule.
			const list = selectedTools.includes(SKILL_LOAD_TOOL) ? engine.formatSkillsForPrompt(skills) : "";
			if (list) sections.skills = list.slice(list.indexOf("<available_skills>"));
		});
	};
}
