/**
 * What the user changed in one dev3 Agent chat's context, from its Context tab: skills taken off the agent's list, skill
 * texts loaded or taken out, MCP servers loaded or taken out, tools of extensions and MCP servers switched off. It never touches a
 * skill's file, the shared MCP list, an extension's own state or another chat (`decisions/2026/12/22/harness-context-choices.md`,
 * `decisions/2026/12/29/per-chat-tool-switches.md`).
 */

export interface HarnessSkillChoice {
	/** One click's id: the session records it, so a retry or a restart never applies it twice. */
	id: string;
	text?: "loaded" | "unloaded";
	pinned?: boolean;
}

export interface HarnessContextChoices {
	hiddenSkills: string[];
	/** On in every chat, but not in this one. */
	serversOff: string[];
	/** Loaded in this chat alone: the server's name to the approval it was loaded under, which must still stand. */
	serversOn: Record<string, string>;
	/** By the skill's catalog name: the newest click on each. */
	skills: Record<string, HarnessSkillChoice>;
	/** Single tools: an MCP tool by its full name (`mcp__server__tool`), an extension's by {@link extensionToolKey}. */
	toolsOff: string[];
	/** Extensions, by id, whose tools are all off, later ones included. Their other code goes on running. */
	extensionsOff: string[];
}

/** An extension's id has no colon, so the first one ends it. */
export const extensionToolKey = (extension: string, tool: string): string => `${extension}:${tool}`;

/** `chosen` is what the tab shows; `applied` is what the newest message went out with. A difference waits for the next one. */
export interface HarnessContextChoicesState {
	chosen: HarnessContextChoices;
	applied: HarnessContextChoices;
}

export type HarnessContextChange =
	| { kind: "skill-listed"; skill: string; listed: boolean }
	/** `text: null` takes a waiting click back. */
	| { kind: "skill-text"; skill: string; text: "loaded" | "unloaded" | null }
	| { kind: "skill-pin"; skill: string; pinned: boolean }
	/** `shared`: it is on in every chat, so off here has to be remembered. Loading any other goes through its consent. */
	| { kind: "server"; server: string; on: boolean; shared: boolean }
	/** `extension`: the id of the extension it comes from; without one it is an MCP tool. */
	| { kind: "tool"; tool: string; extension?: string; on: boolean }
	| { kind: "extension-tools"; extension: string; on: boolean }
	/** Everything that waits for the next message, taken back. */
	| { kind: "undo" }
	/** The chat follows the shared settings again: every skill listed, every approved server and every tool on. What is loaded stays. */
	| { kind: "inherit" };

export const NO_CONTEXT_CHOICES: HarnessContextChoices = { hiddenSkills: [], serversOff: [], serversOn: {}, skills: {}, toolsOff: [], extensionsOff: [] };

const MAX_NAME_CHARS = 300;
const MAX_ENTRIES = 1_000;

const isName = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= MAX_NAME_CHARS;
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const names = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.filter(isName))].slice(0, MAX_ENTRIES) : []);

function entries<T>(value: unknown, parse: (entry: Record<string, unknown>) => T | null): Record<string, T> {
	const out: [string, T][] = [];
	for (const [name, entry] of isRecord(value) ? Object.entries(value).slice(0, MAX_ENTRIES) : []) {
		const parsed = isName(name) && isRecord(entry) && isName(entry.id) ? parse(entry) : null;
		if (parsed) out.push([name, parsed]);
	}
	return Object.fromEntries(out);
}

/** A stored set with every field checked; anything unreadable counts as not chosen. */
export function parseContextChoices(value: unknown): HarnessContextChoices {
	const raw = isRecord(value) ? value : {};
	return {
		hiddenSkills: names(raw.hiddenSkills),
		serversOff: names(raw.serversOff),
		serversOn: Object.fromEntries(isRecord(raw.serversOn) ? Object.entries(raw.serversOn).slice(0, MAX_ENTRIES).filter((entry): entry is [string, string] => isName(entry[0]) && isName(entry[1])) : []),
		skills: entries(raw.skills, (entry): HarnessSkillChoice | null => {
			const text = entry.text === "loaded" || entry.text === "unloaded" ? entry.text : undefined;
			const pinned = typeof entry.pinned === "boolean" ? entry.pinned : undefined;
			return text === undefined && pinned === undefined ? null : { id: entry.id as string, ...(text ? { text } : {}), ...(pinned !== undefined ? { pinned } : {}) };
		}),
		toolsOff: names(raw.toolsOff),
		extensionsOff: names(raw.extensionsOff),
	};
}

const toggled = (list: readonly string[], name: string, present: boolean): string[] => (present ? [...new Set([...list, name])] : list.filter((each) => each !== name));

function without<T>(record: Record<string, T>, name: string): Record<string, T> {
	const { [name]: _gone, ...rest } = record;
	return rest;
}

const keyOf = (change: HarnessContextChange): string | null =>
	change.kind === "server" ? change.server
	: change.kind === "extension-tools" ? change.extension
	: change.kind === "tool" ? (isName(change.tool) && change.extension !== undefined ? extensionToolKey(change.extension, change.tool) : change.tool)
	: "skill" in change ? change.skill
	: null;

/** The state after one click. `id` names that click. Throws on a change no Context tab sends. */
export function changeContextChoices(state: HarnessContextChoicesState, change: HarnessContextChange, id: string): HarnessContextChoicesState {
	const { chosen, applied } = state;
	if (change.kind === "undo") return { chosen: applied, applied };
	if (change.kind === "inherit") {
		return { applied, chosen: { ...chosen, hiddenSkills: [], serversOff: [], toolsOff: [], extensionsOff: [] } };
	}
	const name = keyOf(change);
	if (!isName(name)) throw new Error("This context change names nothing");
	const next = ((): HarnessContextChoices => {
		switch (change.kind) {
			case "skill-listed":
				return { ...chosen, hiddenSkills: toggled(chosen.hiddenSkills, name, !change.listed) };
			case "server":
				return { ...chosen, serversOff: toggled(chosen.serversOff, name, !change.on && change.shared), serversOn: change.on ? chosen.serversOn : without(chosen.serversOn, name) };
			case "skill-text": {
				const before = applied.skills[name];
				if (change.text === null) return { ...chosen, skills: before ? { ...chosen.skills, [name]: before } : without(chosen.skills, name) };
				// Taking a text out lets go of its pin too: a pinned text would come straight back.
				return { ...chosen, skills: { ...chosen.skills, [name]: { id, text: change.text, ...(change.text === "unloaded" ? { pinned: false } : {}) } } };
			}
			case "skill-pin": {
				const waiting = chosen.skills[name];
				const loads = waiting?.text === "loaded" && waiting.id !== applied.skills[name]?.id;
				return { ...chosen, skills: { ...chosen.skills, [name]: { id, ...(loads ? { text: "loaded" as const } : {}), pinned: change.pinned } } };
			}
			case "tool":
				return { ...chosen, toolsOff: toggled(chosen.toolsOff, name, !change.on) };
			case "extension-tools":
				return { ...chosen, extensionsOff: toggled(chosen.extensionsOff, name, !change.on) };
			default:
				throw new Error("Unknown context change");
		}
	})();
	return { chosen: next, applied };
}

/** One server loaded in this chat, under the approval the user's click just gave it. Only the host makes this change. */
export function loadContextServer({ chosen, applied }: HarnessContextChoicesState, server: string, approval: string): HarnessContextChoicesState {
	return { applied, chosen: { ...chosen, serversOff: toggled(chosen.serversOff, server, false), serversOn: { ...chosen.serversOn, [server]: approval } } };
}

export interface PendingContextChoices {
	/** Taken off the list, or put back on it. */
	skillsListed: { skill: string; listed: boolean }[];
	skills: { skill: string; text?: "loaded" | "unloaded"; pinned?: boolean }[];
	servers: { server: string; on: boolean }[];
	tools: { tool: string; extension?: string; on: boolean }[];
	extensions: { extension: string; on: boolean }[];
}

/** What the next message will change. */
export function pendingContextChoices({ chosen, applied }: HarnessContextChoicesState): PendingContextChoices {
	const flips = (now: readonly string[], before: readonly string[]) => [...now.filter((name) => !before.includes(name)).map((name) => ({ name, off: true })), ...before.filter((name) => !now.includes(name)).map((name) => ({ name, off: false }))];
	return {
		skillsListed: flips(chosen.hiddenSkills, applied.hiddenSkills).map(({ name, off }) => ({ skill: name, listed: !off })),
		skills: Object.entries(chosen.skills).filter(([name, choice]) => applied.skills[name]?.id !== choice.id).map(([skill, { text, pinned }]) => ({ skill, ...(text ? { text } : {}), ...(pinned !== undefined ? { pinned } : {}) })),
		servers: [
			...flips(chosen.serversOff, applied.serversOff).map(({ name, off }) => ({ server: name, on: !off })),
			...Object.keys({ ...applied.serversOn, ...chosen.serversOn }).filter((name) => applied.serversOn[name] !== chosen.serversOn[name]).map((name) => ({ server: name, on: name in chosen.serversOn })),
		],
		tools: flips(chosen.toolsOff, applied.toolsOff).map(({ name, off }) => {
			const at = name.indexOf(":");
			return { ...(at < 0 ? { tool: name } : { extension: name.slice(0, at), tool: name.slice(at + 1) }), on: !off };
		}),
		extensions: flips(chosen.extensionsOff, applied.extensionsOff).map(({ name, off }) => ({ extension: name, on: !off })),
	};
}

export const pendingCount = (pending: PendingContextChoices): number => pending.skillsListed.length + pending.skills.length + pending.servers.length + pending.tools.length + pending.extensions.length;
