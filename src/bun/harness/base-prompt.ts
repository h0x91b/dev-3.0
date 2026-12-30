/**
 * What dev3 leaves out of pi's own system text: only what the request says elsewhere (the tool list repeats `tools`, most
 * `edit` and `write` rules repeat those tools' descriptions) or what cannot apply. pi writes a section whether dev3 wants
 * it or not, so one of the same name replaces it. The same bytes on every turn: a change here re-sends the section.
 */
import { OWN_AGENT_FULL_NAME } from "../../shared/own-agent-name";
import { relative, sep } from "node:path";
import { isInsideDir } from "./instruction-files";
import type { ExtensionFactory, PiModule } from "./turn";
import { SKILL_LOAD_TOOL } from "./skill-lifecycle";

/**
 * In place of pi's "Use read to examine files instead of cat or sed", which GPT followed with one file per call: each
 * extra call reads the whole chat again (decisions/2026/12/28/calls-known-in-advance-go-together.md).
 */
const TOGETHER_RULE = "Send calls that do not wait for each other in one message: every file or range you already know you need, edits of different files.";
const SHELL_READS = " For large files, prefer rg with context or sed ranges over cat; read only the part you need. Batch quick reads in one bash command. Use mktemp under ${TMPDIR:-/tmp} for scratch files, never fixed names in shared /tmp.";
const PI_ENV_RULE = "You can inspect PI_* environment variables for current model and session details.";
const PI_READ_RULE = "Use read to examine files instead of cat or sed.";

const EDIT_RULE = "For local replacements prefer short `edit` calls over generating Python scripts. Group all changes to one file in one call. Scripts are fine for bulk mechanical edits. Use the `write` tool only for new files or complete rewrites. During implementation, run the smallest test that can disprove your current change. Keep broad verification and type checking for the final coherent change, unless an earlier failure requires them. Repeat only checks affected by subsequent edits. Never skip required verification.";

// Move pi's existing system breakpoint, not the one on the conversation or a fifth one.
function cacheSharedPrefix(payload: unknown) {
	const body = payload as { system?: unknown } | undefined;
	if (!Array.isArray(body?.system)) return;
	const block = body.system[body.system.length - 1];
	if (block?.type !== "text" || !block.cache_control || typeof block.text !== "string") return;
	const boundary = block.text.lastIndexOf("\n\n<cwd>\n");
	if (boundary <= 0 || !block.text.includes("\n\n<dev3_pi_readme>\n", boundary)) return;
	return { ...body, system: [
		...body.system.slice(0, -1),
		{ ...block, text: block.text.slice(0, boundary) },
		{ type: "text", text: block.text.slice(boundary) },
	] };
}

export function basePromptExtension(engine: Pick<PiModule, "createEditToolDefinition" | "createWriteToolDefinition" | "formatSkillsForPrompt" | "getReadmePath">, cwd: string): ExtensionFactory {
	const repeated = new Set([...(engine.createEditToolDefinition(cwd).promptGuidelines ?? []), ...(engine.createWriteToolDefinition(cwd).promptGuidelines ?? [])]);
	return (pi) => {
		pi.on("before_provider_request", (event, ctx) => {
			if (ctx.model?.provider === "anthropic" && ctx.model.api === "anthropic-messages" && URL.parse(ctx.model.baseUrl)?.hostname === "api.anthropic.com") return cacheSharedPrefix(event.payload);
		});
		pi.on("before_agent_start", (event) => {
			const { sections, toolGuidelines, selectedTools = [], skills = [] } = event.systemPromptOptions;
			sections.tools = "They are described in the request's own tool list.";
			sections.docs = `You are ${OWN_AGENT_FULL_NAME.en}. Only when asked about pi, your engine (SDK, extensions, themes, models), read the README at <dev3_pi_readme> and the docs/ and examples/ beside it.`;
			// pi appends custom sections after cwd. Keep checkout-specific paths out of the shared prefix.
			sections.dev3_pi_readme = engine.getReadmePath();
			for (const file of event.systemPromptOptions.contextFiles) {
				if (isInsideDir(file.path, cwd)) file.path = relative(cwd, file.path).split(sep).join("/");
			}
			for (const [name, rules] of Object.entries(toolGuidelines)) toolGuidelines[name] = rules.filter((rule) => !repeated.has(rule));
			if (toolGuidelines.bash) toolGuidelines.bash = toolGuidelines.bash.map((rule) => (rule === PI_ENV_RULE ? "PI_* environment variables name the current model and session." : rule));
			if (selectedTools.includes("read")) toolGuidelines.read = [TOGETHER_RULE + (selectedTools.includes("bash") ? SHELL_READS : ""), ...(toolGuidelines.read ?? []).filter((rule) => rule !== PI_READ_RULE)];
			if (selectedTools.includes("edit") && selectedTools.includes("write")) toolGuidelines.edit = [EDIT_RULE, ...(toolGuidelines.edit ?? [])];
			// skill_load takes a name and supplies the path on load. Others need pi's read instructions and paths.
			const list = selectedTools.includes(SKILL_LOAD_TOOL) ? engine.formatSkillsForPrompt(skills) : "";
			if (list) sections.skills = list.slice(list.indexOf("<available_skills>")).replace(/^    <location>[^<]*<\/location>\n/gm, "");
		});
	};
}
