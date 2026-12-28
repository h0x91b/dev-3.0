/**
 * What dev3 leaves out of pi's own system text: only what the request says elsewhere (the tool list repeats `tools`, most
 * `edit` and `write` rules repeat those tools' descriptions) or what cannot apply. pi writes a section whether dev3 wants
 * it or not, so one of the same name replaces it. The same bytes on every turn: a change here re-sends the section.
 */
import type { ExtensionFactory, PiModule } from "./turn";
import { SKILL_LOAD_TOOL } from "./skill-lifecycle";

/** All that pi's rules for these two add to their descriptions. */
const EDIT_RULE = "Use edit for targeted changes, with all changes to one file in one call. Use write only for new files or complete rewrites.";

export function basePromptExtension(engine: Pick<PiModule, "createEditToolDefinition" | "createWriteToolDefinition" | "formatSkillsForPrompt" | "getReadmePath">, cwd: string): ExtensionFactory {
	const repeated = new Set([...(engine.createEditToolDefinition(cwd).promptGuidelines ?? []), ...(engine.createWriteToolDefinition(cwd).promptGuidelines ?? [])]);
	return (pi) => {
		pi.on("before_agent_start", (event) => {
			const { sections, toolGuidelines, selectedTools = [], skills = [] } = event.systemPromptOptions;
			sections.tools = "They are described in the request's own tool list.";
			sections.docs = `dev3 Agent runs on the pi engine. Only when the user asks about pi itself (its SDK, extensions, themes, models), read ${engine.getReadmePath()} and the docs/ and examples/ beside it.`;
			for (const [name, rules] of Object.entries(toolGuidelines)) toolGuidelines[name] = rules.filter((rule) => !repeated.has(rule));
			if (selectedTools.includes("edit") && selectedTools.includes("write")) toolGuidelines.edit = [EDIT_RULE, ...(toolGuidelines.edit ?? [])];
			// pi's header says to `read` a skill's file; whoever has skill_load is told how by that tool's own rule.
			const list = selectedTools.includes(SKILL_LOAD_TOOL) ? engine.formatSkillsForPrompt(skills) : "";
			if (list) sections.skills = list.slice(list.indexOf("<available_skills>"));
		});
	};
}
