/**
 * Which versions of the system text a request leaves out. pi stores a changed section of the system prompt as a new
 * system message, and a provider that takes those mid-conversation is sent every version again on each call. Only the
 * newest version of a section counts, so a superseded one goes where the provider re-reads that part of the request
 * anyway: after a context edit, on a model switch, and once superseded text alone passes a share of the window. Like the
 * meter's cut (`meter-cut.ts`), it is pinned in the stamp of the call that made it: later requests, a retry and a restart leave out
 * the same. The session file keeps every version; free text in a system message is never left out.
 */
import { type CountedMessage, type CountModel, messageKey, messageParts, sumOf, textTokens } from "./context-tokens";
import { branchFacts, firstFrom } from "./branch-facts";
import type { CutEntry } from "./meter-cut";
import { holdsProfileRecords } from "../../shared/user-profile";

/** dev3's own pi sections. */
export const PROFILE_SECTION = "dev3_profile";
export const NOTES_SECTION = "dev3_notes";
export const PROGRESS_SECTION = "dev3_progress";

/** Superseded text past this share of the window goes at once, at the cost of one full read of the conversation. */
export const MAX_SUPERSEDED_SHARE = 0.1;
/** The same where the window is unknown. */
const MAX_SUPERSEDED_TOKENS = 20_000;
/** Less than this is never worth that read, however small the window. */
const MIN_SUPERSEDED_TOKENS = 2_000;

/** What a call's stamp keeps of its cut. */
export interface SystemCut {
	/** The edited entry superseded versions are out after; null: all of them, and the current text leads the request. */
	from: string | null;
	/** What this call was the first to leave out, by dev3's count. */
	tokens: number;
}

export interface PlacedCut {
	/** How many of the branch's entries came before the call. */
	end: number;
	from: string | null;
}

/** One section as a request carries it. Sizes only, never its text. */
export interface SectionUse {
	section: string;
	active: number;
	superseded: number;
	/** How many superseded versions are still in the request. */
	versions: number;
}

/** A superseded version still in the request, by the message that carries it. */
export interface SupersededText {
	section: string;
	key: string;
	tokens: number;
}

interface SystemModel {
	api?: string;
	compat?: unknown;
}

/** APIs pi always hands one system prompt, whatever the model says. */
const ONE_PROMPT_APIS = new Set(["bedrock-converse-stream", "google-generative-ai", "google-vertex"]);

/** Whether pi sends this model later system messages where they stand; otherwise it sends the current text alone, first. */
export function appendsSystemText(model: SystemModel | null | undefined): boolean {
	const compat = model?.compat as { supportsMidConvoSystemMessages?: unknown } | undefined;
	return compat?.supportsMidConvoSystemMessages === true && !ONE_PROMPT_APIS.has(model?.api ?? "");
}

const isSystem = (message: CountedMessage) => message.role === "system";
const hasText = ({ content }: CountedMessage) => (typeof content === "string" ? content.length > 0 : Array.isArray(content) && content.length > 0);

/** `messages` with the text and tools in force after `keys` in the leading message; what is left of those is free text, in place. */
function led<M extends CountedMessage>(messages: readonly M[], keys: ReadonlySet<string>): M[] {
	const [head] = messages;
	if (!head || !isSystem(head)) return [...messages];
	const sections = new Map(Object.entries(head.sections ?? {}));
	const tools = new Map((head.toolsAdded ?? []).map((tool) => [tool.name, tool]));
	const rest = messages.slice(1).flatMap((message) => {
		if (!isSystem(message) || !keys.has(messageKey(message))) return [message];
		for (const [name, text] of Object.entries(message.sections ?? {})) {
			if (text === null) sections.delete(name);
			else sections.set(name, text);
		}
		for (const { name } of message.toolsRemoved ?? []) tools.delete(name);
		for (const tool of message.toolsAdded ?? []) tools.set(tool.name, tool);
		const { sections: _sections, toolsAdded: _added, toolsRemoved: _removed, ...text } = message;
		return hasText(message) ? [text as M] : [];
	});
	const { sections: _sections, toolsAdded: _added, ...base } = head;
	return [{ ...base, ...(sections.size > 0 ? { sections: Object.fromEntries(sections) } : {}), ...(tools.size > 0 ? { toolsAdded: [...tools.values()] } : {}) } as M, ...rest];
}

/** `messages` without the sections of `keys` that a later one of `keys` states again; a removal is a statement too. */
function trimmed<M extends CountedMessage>(messages: readonly M[], keys: ReadonlySet<string>): M[] {
	const newest = new Map<string, number>();
	const cut = (message: CountedMessage, index: number) => index > 0 && isSystem(message) && keys.has(messageKey(message));
	messages.forEach((message, index) => {
		if (cut(message, index)) for (const name of Object.keys(message.sections ?? {})) newest.set(name, index);
	});
	return messages.flatMap((message, index) => {
		if (!message.sections || !cut(message, index)) return [message];
		const sections = Object.entries(message.sections).filter(([name]) => newest.get(name) === index);
		if (sections.length === Object.keys(message.sections).length) return [message];
		const { sections: _sections, ...left } = message;
		if (sections.length > 0) return [{ ...left, sections: Object.fromEntries(sections) } as M];
		return hasText(message) || message.toolsAdded?.length || message.toolsRemoved?.length ? [left as M] : [];
	});
}

/** The request as `cuts` leave it. A cut whose messages a compaction took changes nothing. */
export function withoutSuperseded<M extends CountedMessage>(messages: readonly M[], branch: readonly CutEntry[], cuts: readonly PlacedCut[]): M[] {
	let out = [...messages];
	const { at, systems } = branchFacts(branch);
	for (const { from, end } of cuts) {
		const start = from === null ? 0 : (at.get(from) ?? -1) + 1;
		if (from !== null && start === 0) continue;
		const keys = new Set(systems.slice(firstFrom(systems, start), firstFrom(systems, end)).map(({ key }) => key));
		if (keys.size > 0) out = from === null ? led(out, keys) : trimmed(out, keys);
	}
	return out;
}

/** What pi sends a model that takes one system prompt: the current text first, and no later system message. */
export function asOnePrompt<M extends CountedMessage>(messages: readonly M[]): M[] {
	// pi moves free text to the front as well; for a count its place does not matter.
	return led(messages, new Set(messages.filter(isSystem).map(messageKey)));
}

/** Every superseded version `messages` still carries. */
export function supersededText(messages: readonly CountedMessage[], model: CountModel): SupersededText[] {
	const newest = new Set<string>();
	const out: SupersededText[] = [];
	for (const message of [...messages].reverse()) {
		if (!isSystem(message)) continue;
		for (const [section, text] of Object.entries(message.sections ?? {})) {
			if (!newest.has(section)) newest.add(section);
			else if (text) out.push({ section, key: messageKey(message), tokens: textTokens(text, model.family) });
		}
	}
	return out.reverse();
}

/** The sections of `messages`: `stated` is what the request says of each, a changed one by its parts alone. */
export function sectionUse(messages: readonly CountedMessage[], model: CountModel, stated: readonly { section: string; text: string | null }[]): SectionUse[] {
	const active = new Map<string, string | null>();
	for (const message of messages) for (const [section, text] of Object.entries((isSystem(message) && message.sections) || {})) active.set(section, text);
	return [...active]
		.map(([section, text]) => {
			const said = stated.filter((each) => each.section === section && each.text);
			const tokens = text ? textTokens(text, model.family) : 0;
			return { section, active: tokens, superseded: Math.max(0, said.reduce((sum, each) => sum + textTokens(each.text ?? "", model.family), 0) - tokens), versions: Math.max(0, said.length - (text ? 1 : 0)) };
		})
		.filter((each) => each.active > 0 || each.superseded > 0)
		.sort((a, b) => b.active + b.superseded - a.active - a.superseded);
}

export const systemTokens = (messages: readonly CountedMessage[], model: CountModel): number => messages.reduce((sum, message) => sum + (isSystem(message) ? sumOf(messageParts(message, model)) : 0), 0);

/**
 * The cut the call being made adds, or null. `messages`: the request under the cuts so far, every version whole. `editedFrom`: the earliest entry
 * an edit changed since the last request. A profile turned off or erased goes at once, cache or not. `uncached`: the provider
 * holds nothing of the conversation, as another model answered last or its cache ran out. `wire`: `messages` as they go out.
 */
export function nextSystemCut(messages: readonly CountedMessage[], branch: readonly CutEntry[], model: CountModel, window: number | null, editedFrom: string | null, uncached: boolean, wire: (messages: readonly CountedMessage[]) => readonly CountedMessage[] = (each) => each): SystemCut | null {
	if (supersededText(messages, model).length === 0) return null;
	const sent = systemTokens(wire(messages), model);
	const saved = (from: string | null) => Math.max(0, sent - systemTokens(wire(withoutSuperseded(messages, branch, [{ from, end: branch.length }])), model));
	const total = saved(null);
	if (uncached || carriesWithdrawnProfile(messages) || total > (window === null ? MAX_SUPERSEDED_TOKENS : Math.max(MIN_SUPERSEDED_TOKENS, window * MAX_SUPERSEDED_SHARE))) return { from: null, tokens: total };
	if (editedFrom === null) return null;
	const tokens = saved(editedFrom);
	return tokens > 0 ? { from: editedFrom, tokens } : null;
}

/**
 * Whether an older section still tells the user's profile while the one in force records nothing: turned off, or erased.
 * Builds before {@link PROFILE_SECTION} kept it inside pi's `addendum`, so its heading is looked for there too.
 */
function carriesWithdrawnProfile(messages: readonly CountedMessage[]): boolean {
	const system = messages.filter(isSystem);
	const newest = [...system].reverse().find(({ sections }) => sections && PROFILE_SECTION in sections)?.sections?.[PROFILE_SECTION];
	if (newest && holdsProfileRecords(newest)) return false;
	return system.some(({ sections }, index) =>
		Object.entries(sections ?? {}).some(([name, text]) => (name === PROFILE_SECTION || name === "addendum") && text && holdsProfileRecords(text) && system.slice(index + 1).some((later) => later.sections && name in later.sections)),
	);
}
