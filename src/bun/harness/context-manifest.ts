/**
 * Builds a turn's {@link HarnessContextManifest} from what pi resolved for its session. Pure, and free of pi values,
 * so the host can test it and the import boundary holds; `turn.ts` feeds it the loader's and session's lists.
 */
import { basename } from "node:path";
import { HARNESS_CONTEXT_DETAIL_CHARS, HARNESS_CONTEXT_MAX_ITEMS, type HarnessContextItem, type HarnessContextManifest, type HarnessContextScope, type HarnessContextSkill } from "../../shared/harness-context";
import { type HarnessMcpProblem, harnessMcpNamespace } from "../../shared/harness-mcp";
import { isInsideDir } from "./instruction-files";
import { redactSecrets } from "./mcp-servers";
import type { HarnessSystemPart } from "./protocol";

export interface ContextSkillInput {
	name: string;
	description: string;
	filePath: string;
	listed: boolean;
	state?: HarnessContextSkill;
}

export interface ContextManifestInput {
	runId: string;
	at: string;
	model?: string;
	foreignCode?: boolean;
	/** Instruction files left out, and why; `scope` defaults as for a loaded file. */
	skippedFiles?: readonly { path: string; reason: string; scope?: HarnessContextScope; linkTarget?: string }[];
	/** The files in the `user-global` part, each listed on its own; the part's wrapper text counts as pi's base. */
	userFiles?: readonly { path: string; content: string; cutDev3Block?: boolean }[];
	/** Folders whose instruction files are the user's own (the account dir, `~/.agents`). */
	userDirs?: readonly string[];
	/** The task's folder: a file outside it and the user's folders comes from a folder above it (`parent`), not the project. */
	taskDir?: string;
	/** The session's whole system prompt, as pi sends it. */
	systemPrompt: string;
	/** dev3's sections pi appends to it, in order. */
	appended: readonly HarnessSystemPart[];
	contextFiles: readonly { path: string; content: string }[];
	/** Every skill of the chat; `listed` is false for one the prompt does not name. */
	skills: readonly ContextSkillInput[];
	tools: readonly { name: string; description?: string; parameters?: unknown; promptGuidelines?: unknown; exposure?: string; extension?: { id: string; name: string }; off?: true }[];
	activeTools: readonly string[];
	mcpServers: readonly string[];
	/** Servers that had offered no tool when the run started: failed, with why, or still connecting. */
	mcpProblems?: readonly HarnessMcpProblem[];
	/** The turn's MCP secrets, redacted from tool descriptions before they are clipped and stored. */
	mcpSecrets?: readonly string[];
	subagentRoles: readonly string[];
	extensions: readonly { id: string; name: string; path?: string }[];
	/** Text dev3 sends as a conversation message beside the prompt. */
	messages: readonly HarnessSystemPart[];
	/** A file's size in bytes, for what loads on use; undefined when it cannot be read. */
	fileSize?: (path: string) => number | undefined;
}

/** pi's per-skill listing: a `<skill>` block with its name, description and location. */
const SKILL_LISTING_OVERHEAD = 60;
/** Exposures pi keeps out of the request until the agent searches for the tool or calls it from code. */
const ON_DEMAND_EXPOSURES = new Set(["deferred", "codemode"]);

function clip(text: string | undefined): string | undefined {
	const flat = text?.replace(/\s+/g, " ").trim();
	if (!flat) return undefined;
	return flat.length > HARNESS_CONTEXT_DETAIL_CHARS ? `${flat.slice(0, HARNESS_CONTEXT_DETAIL_CHARS - 1)}…` : flat;
}

function json(value: unknown): number {
	if (value === undefined) return 0;
	try {
		return JSON.stringify(value)?.length ?? 0;
	} catch {
		return 0;
	}
}

/** A file pi loads as instructions that is really a memory store; none ships today, but one shows here once added. */
export function isMemoryFile(path: string): boolean {
	return /^memory\b/i.test(basename(path)) || /[\\/]memor(y|ies)[\\/]/i.test(path);
}

/** The skills section on its own: a turn sends it again when a skill's state changed. */
export function contextSkillItems(skills: readonly ContextSkillInput[], fileSize?: (path: string) => number | undefined): HarnessContextItem[] {
	return skills.flatMap((skill): HarnessContextItem[] => {
		// Nothing of it is here and nobody can act on it.
		if (!skill.listed && !skill.state) return [];
		const chars = skill.listed ? skill.name.length + skill.description.length + skill.filePath.length + SKILL_LISTING_OVERHEAD : 0;
		const body = skill.filePath ? fileSize?.(skill.filePath) : undefined;
		return [{ section: "skills", name: skill.name, ...(skill.filePath ? { path: skill.filePath } : {}), detail: clip(skill.description), chars, onDemand: true, ...(body ? { onDemandChars: body } : {}), ...(skill.state ? { skill: skill.state } : {}) }];
	});
}

export function contextManifest(input: ContextManifestInput): HarnessContextManifest {
	const items: HarnessContextItem[] = [];
	let known = 0;
	const scopeOf = (path: string): HarnessContextScope => {
		if ((input.userDirs ?? []).some((dir) => isInsideDir(path, dir))) return "user";
		return input.taskDir && !isInsideDir(path, input.taskDir) ? "parent" : "project";
	};
	const fileSection = (path: string): HarnessContextItem["section"] => (isMemoryFile(path) ? "memory" : "instructions");
	for (const { part, text } of input.appended) {
		if (part === "user-global" && input.userFiles) continue;
		known += text.length;
		items.push({ section: "system", name: part, part, chars: text.length });
	}
	for (const file of input.userFiles ?? []) {
		known += file.content.length;
		items.push({ section: fileSection(file.path), name: basename(file.path), path: file.path, scope: "user", chars: file.content.length, ...(file.cutDev3Block ? { cutDev3Block: true as const } : {}) });
	}
	for (const file of input.contextFiles) {
		known += file.content.length;
		items.push({ section: fileSection(file.path), name: basename(file.path), path: file.path, scope: scopeOf(file.path), chars: file.content.length });
	}
	for (const file of input.skippedFiles ?? []) {
		items.push({ section: fileSection(file.path), name: basename(file.path), path: file.path, scope: file.scope ?? scopeOf(file.path), chars: 0, skipped: file.reason, ...(file.linkTarget ? { linkTarget: file.linkTarget } : {}) });
	}
	for (const item of contextSkillItems(input.skills, input.fileSize)) {
		known += item.chars;
		items.push(item);
	}
	// What is left is pi's own text: its base instructions and the tool list it writes into the prompt.
	items.unshift({ section: "system", name: "pi-base", part: "pi-base", chars: Math.max(0, input.systemPrompt.length - known) });
	for (const { part, text } of input.messages) items.push({ section: "system", name: part, part, chars: text.length });
	for (const role of input.subagentRoles) items.push({ section: "agents", name: role, chars: 0, onDemand: true });

	const active = new Set(input.activeTools);
	const servers = input.mcpServers.map((name) => ({ name, prefix: `mcp__${harnessMcpNamespace(name)}__` }));
	// Longest first: a server's name can start with another's (`team`, `team__docs`).
	const byPrefix = [...servers].sort((a, b) => b.prefix.length - a.prefix.length);
	for (const tool of input.tools) {
		if (tool.exposure === "hidden" && !tool.off) continue;
		// A deferred tool the agent has loaded is in every request from then on: it counts in full.
		const onDemand = tool.off || (ON_DEMAND_EXPOSURES.has(tool.exposure ?? "") && !active.has(tool.name));
		if (!onDemand && !active.has(tool.name)) continue;
		const size = tool.name.length + (tool.description?.length ?? 0) + json(tool.parameters) + json(tool.promptGuidelines);
		const server = byPrefix.find((candidate) => tool.name.startsWith(candidate.prefix));
		items.push({
			section: server ? "mcp" : "tools",
			name: tool.name,
			detail: clip(tool.description === undefined ? undefined : redactSecrets(tool.description, input.mcpSecrets ?? [])),
			chars: onDemand ? 0 : size,
			...(onDemand ? { onDemand: true as const, onDemandChars: size } : {}),
			...(server ? { group: server.name } : {}),
			...(tool.extension ? { extension: tool.extension } : {}),
			...(tool.off ? { off: true as const } : {}),
		});
	}
	// A server that offered nothing is still listed, so its silence shows, with why when it failed or is still connecting.
	const problems = new Map((input.mcpProblems ?? []).map((problem) => [problem.name, problem]));
	for (const server of servers) {
		if (items.some((item) => item.group === server.name)) continue;
		const problem = problems.get(server.name);
		const detail = clip(problem?.error);
		items.push({ section: "mcp", name: server.name, group: server.name, chars: 0, ...(problem ? { mcpState: problem.state } : {}), ...(detail ? { detail } : {}) });
	}
	for (const extension of input.extensions) items.push({ section: "extensions", name: extension.name, extension: { id: extension.id, name: extension.name }, ...(extension.path ? { path: extension.path } : {}), chars: 0 });
	return { runId: input.runId, at: input.at, ...(input.model ? { model: input.model } : {}), ...(input.foreignCode ? { foreignCode: true as const } : {}), items: items.slice(0, HARNESS_CONTEXT_MAX_ITEMS) };
}
