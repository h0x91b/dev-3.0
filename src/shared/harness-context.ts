/**
 * What a dev3 Agent turn put into the model's context, recorded by the worker once the session is built and shown in
 * the task's Context tab. Names, paths and sizes only: never the text itself, so the file stays small and private.
 */

/** Sections in the order the tab shows them. `memory` stays listed when empty, so its absence is visible too. */
export const HARNESS_CONTEXT_SECTIONS = ["system", "instructions", "skills", "tools", "mcp", "extensions", "agents", "memory"] as const;
export type HarnessContextSection = (typeof HARNESS_CONTEXT_SECTIONS)[number];

/** Parts dev3 itself adds or knows by role; the tab translates them. Anything else carries its own `name`. */
export const HARNESS_CONTEXT_PARTS = ["pi-base", "protocol", "progress", "profile", "notes", "user-global", "subagent-preamble", "response-style", "subagent-kinds", "handoff"] as const;
export type HarnessContextPart = (typeof HARNESS_CONTEXT_PARTS)[number];

/** Files the loader leaves out on purpose; the tab explains these and shows any other reason (an I/O error) raw. */
export const HARNESS_CONTEXT_SKIPS = ["foreign-code", "duplicate", "outside-checkout", "user-global-link", "dev3-block-only"] as const;
export type HarnessContextSkip = (typeof HARNESS_CONTEXT_SKIPS)[number];
/** Lists older versions saved hold a row for each of the Claude app's own skills; they are dropped on read. */
const CLAUDE_APP_SKILL_ROW = "claude-app-only";

/** Whose an instruction file is: the user's own (every project), this project's, or a folder's above the task folder. */
export type HarnessContextScope = "user" | "project" | "parent";

/** Where a skill comes from; `extension` when an extension of dev3 Agent added it. */
export type HarnessContextSkillSource = "dev3" | "project" | "global" | "extension";

/** One skill in this chat, replayed from its session: what its text costs now, and what changing it would. */
export interface HarnessContextSkill {
	source: HarnessContextSkillSource;
	/** `none`: not in the context, or let go of. `older`: in it, but the file has changed since. */
	text: "none" | "loaded" | "older";
	/** Tokens of its text in the context, whatever `text` says: the agent's own unload leaves it there for a while. */
	present?: number;
	/** Tokens after the first copy: taking the text out makes the provider read them again. */
	after?: number;
	/** Tokens loading its file adds. */
	load?: number;
	pinned?: true;
	/** dev3 keeps its text here while the response style uses inline UI, until the user takes it out. */
	always?: true;
	/** Off this chat's list by the user's choice. */
	hidden?: true;
	/** Its own file keeps it from the agent: only `/skill:` or the user's Load brings it in. */
	userOnly?: true;
	/** Its file is gone, or the project no longer offers it. */
	gone?: true;
	/** Why its file cannot be loaded, or why the user's last click on it did nothing. */
	problem?: string;
}

export interface HarnessContextItem {
	section: HarnessContextSection;
	/** A file's, skill's, tool's or role's own name; for a dev3 part, its id. */
	name: string;
	part?: HarnessContextPart;
	/** Absolute path when the item is a file. */
	path?: string;
	/** A skill's or tool's own description, clipped. */
	detail?: string;
	/** Characters this item puts in the context on every request. */
	chars: number;
	/** Listed only: the body loads when the agent uses it (a skill's file, a deferred tool). */
	onDemand?: true;
	/** Characters that load on use, when known. */
	onDemandChars?: number;
	/** The MCP server an MCP tool belongs to. */
	group?: string;
	/** The extension a tool comes from, or an extension itself; none on dev3's own. */
	extension?: { id: string; name: string };
	/** When a tool of an extension or a known MCP server first came into a chat that already ran without it. */
	addedAt?: string;
	/** A tool the user switched off in this chat: not declared, and a call is refused. Its size stands in `onDemandChars`. */
	off?: true;
	/** Why this item was left out of the context: a {@link HarnessContextSkip}, or a read error. */
	skipped?: string;
	/** An instruction file's owner. */
	scope?: HarnessContextScope;
	/** A skipped file whose path is a link: where it leads. The tab never opens it, so a link is not shown under its name. */
	linkTarget?: string;
	/** dev3's own terminal-agent block was cut from this file; the rest loaded. */
	cutDev3Block?: true;
	/** An MCP server that offered no tool when the run started: it failed (`detail` says why) or was still connecting. */
	mcpState?: "failed" | "pending";
	/** Only on a skill. */
	skill?: HarnessContextSkill;
}

export interface HarnessContextManifest {
	runId: string;
	at: string;
	/** `provider/id` of the model the turn used, when it named one. */
	model?: string;
	/** Someone else's code: its project instruction files and MCP servers were left out on purpose. */
	foreignCode?: true;
	items: HarnessContextItem[];
}

export const HARNESS_CONTEXT_DETAIL_CHARS = 240;
/** A manifest past this many items is cut: no real turn comes close, and the file stays bounded. */
export const HARNESS_CONTEXT_MAX_ITEMS = 2_000;

/** A rough token count for text of `chars` characters: about four per token for English and code. */
export function approxTokens(chars: number): number {
	return Math.ceil(Math.max(0, chars) / 4);
}

function clipText(value: unknown, max: number): string | undefined {
	if (typeof value !== "string" || value === "") return undefined;
	return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
}

function parseSkill(value: unknown): HarnessContextSkill | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	const source = (["dev3", "project", "global", "extension"] as const).find((known) => known === raw.source);
	const text = (["none", "loaded", "older"] as const).find((known) => known === raw.text);
	if (!source || !text) return undefined;
	const problem = clipText(raw.problem, 200);
	const sizes = (["present", "after", "load"] as const).flatMap((key) => (count(raw[key]) ? [[key, count(raw[key])]] : []));
	const flags = (["pinned", "always", "hidden", "userOnly", "gone"] as const).flatMap((key) => (raw[key] === true ? [[key, true]] : []));
	return { source, text, ...Object.fromEntries([...sizes, ...flags]), ...(problem ? { problem } : {}) };
}

/** Items read from the wire or the disk, with every field checked. */
export function parseHarnessContextItems(value: unknown): HarnessContextItem[] {
	const items: HarnessContextItem[] = [];
	for (const entry of Array.isArray(value) ? value.slice(0, HARNESS_CONTEXT_MAX_ITEMS) : []) {
		if (!entry || typeof entry !== "object") continue;
		const item = entry as Record<string, unknown>;
		const section = HARNESS_CONTEXT_SECTIONS.find((known) => known === item.section);
		const name = clipText(item.name, 300);
		if (!section || !name || item.skipped === CLAUDE_APP_SKILL_ROW) continue;
		const part = HARNESS_CONTEXT_PARTS.find((known) => known === item.part);
		const path = clipText(item.path, 1_000);
		const detail = clipText(item.detail, HARNESS_CONTEXT_DETAIL_CHARS);
		const group = clipText(item.group, 200);
		const from = (section === "tools" || section === "extensions") && item.extension && typeof item.extension === "object" ? (item.extension as Record<string, unknown>) : undefined;
		const [extensionId, extensionName] = [clipText(from?.id, 100), clipText(from?.name, 200)];
		const onDemandChars = count(item.onDemandChars);
		const addedAt = clipText(item.addedAt, 64);
		const skipped = clipText(item.skipped, 200);
		const mcpState = item.mcpState === "failed" || item.mcpState === "pending" ? item.mcpState : undefined;
		const scope = item.scope === "user" || item.scope === "project" || item.scope === "parent" ? item.scope : undefined;
		const linkTarget = clipText(item.linkTarget, 1_000);
		const skill = section === "skills" ? parseSkill(item.skill) : undefined;
		items.push({
			section,
			name,
			...(part ? { part } : {}),
			...(path ? { path } : {}),
			...(detail ? { detail } : {}),
			chars: count(item.chars),
			...(item.onDemand === true ? { onDemand: true as const } : {}),
			...(onDemandChars ? { onDemandChars } : {}),
			...(group ? { group } : {}),
			...(extensionId ? { extension: { id: extensionId, name: extensionName ?? extensionId } } : {}),
			...(addedAt ? { addedAt } : {}),
			...(item.off === true ? { off: true as const } : {}),
			...(skipped ? { skipped } : {}),
			...(mcpState ? { mcpState } : {}),
			...(scope ? { scope } : {}),
			...(linkTarget ? { linkTarget } : {}),
			...(item.cutDev3Block === true ? { cutDev3Block: true as const } : {}),
			...(skill ? { skill } : {}),
		});
	}
	return items;
}

/** A manifest with its skills replaced by newer ones; everything else stays where it was. */
export function withContextSkills(manifest: HarnessContextManifest, skills: readonly HarnessContextItem[]): HarnessContextManifest {
	const first = manifest.items.findIndex((item) => item.section === "skills");
	const rest = manifest.items.filter((item) => item.section !== "skills");
	const at = first < 0 ? rest.length : first;
	return { ...manifest, items: [...rest.slice(0, at), ...skills.filter((item) => item.section === "skills"), ...rest.slice(at)].slice(0, HARNESS_CONTEXT_MAX_ITEMS) };
}

/**
 * The manifest with every tool dated that `before`, the chat's last list, did not have. A server that listed no tool
 * there may only have been connecting, or was just loaded by the user: its tools are no news.
 */
export function dateNewTools(manifest: HarnessContextManifest, before: HarnessContextManifest | null): HarnessContextManifest {
	if (!before) return manifest;
	const isTool = (item: HarnessContextItem) => item.section === "tools" || (item.section === "mcp" && item.name !== item.group);
	const known = new Map(before.items.filter(isTool).map((item) => [item.name, item]));
	const servers = new Set(before.items.filter((item) => item.section === "mcp" && isTool(item)).map((item) => item.group));
	return {
		...manifest,
		items: manifest.items.map((item) => {
			if (!isTool(item) || !(item.extension || servers.has(item.group))) return item;
			const addedAt = known.has(item.name) ? known.get(item.name)?.addedAt : manifest.at;
			return addedAt ? { ...item, addedAt } : item;
		}),
	};
}

/** A manifest read from the wire or the disk, with every field checked; null when it is not one. */
export function parseHarnessContextManifest(value: unknown): HarnessContextManifest | null {
	if (!value || typeof value !== "object") return null;
	const raw = value as Record<string, unknown>;
	if (typeof raw.runId !== "string" || typeof raw.at !== "string" || !Array.isArray(raw.items)) return null;
	const items = parseHarnessContextItems(raw.items);
	const model = clipText(raw.model, 300);
	return { runId: raw.runId.slice(0, 200), at: raw.at.slice(0, 64), ...(model ? { model } : {}), ...(raw.foreignCode === true ? { foreignCode: true as const } : {}), items };
}
