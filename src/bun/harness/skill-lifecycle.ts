/**
 * Native skill lifecycle: `skill_load`, `skill_unload` and `skill_status` over the skills this turn's catalog already
 * lists. A body enters the context once, as the load's own result, so the request stays append-only and the provider's
 * prompt cache holds. State is replayed from the chat's own branch and checked against the projection pi sends: a skill
 * counts as loaded only while its exact current body is there, never because a receipt or a summary says so
 * (decisions/2026/12/22/harness-skill-lifecycle.md).
 * A standing skill (`always`) needs no load: dev3 puts its text in and back by itself, as it does a pinned one
 * (decisions/2026/12/24/ui-blocks-catalog-always-in-context.md).
 * The pi module is never imported here: only types, which the bundler erases.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { SKILLS_EXTENSION } from "./approvals";
import { type ContextDraft, type ContextProjectedEntry, type ContextSourceEntry } from "./context-edit";
import { FOLD_ENTRY_TYPE } from "./context-fold";
import { tokensOf } from "./context-tokens";
import { runAsksAgain } from "./response-style";
import { resolveSkill } from "./skill-catalog";
import { planSkillRemoval } from "./skill-removal";
import type { HarnessContextSkill, HarnessContextSkillSource } from "../../shared/harness-context";
import type { HarnessSkillChoice } from "../../shared/harness-context-choices";
import type { ExtensionFactory } from "./turn";

export { SKILLS_EXTENSION };
export const SKILL_LOAD_TOOL = "skill_load";
export const SKILL_UNLOAD_TOOL = "skill_unload";
export const SKILL_STATUS_TOOL = "skill_status";
/** The hidden message that puts pinned skills back and names what a compaction took. */
export const SKILL_RESTORE_TYPE = "dev3.skills";
/** The session's record of one click in the Context tab: never sent to the model, and why no click acts twice. */
export const SKILL_CHOICE_TYPE = "dev3.skill-choice";

/** The longest skill file one load may add, about 25k tokens; a longer one is read in parts. */
export const MAX_SKILL_CHARS = 100_000;
/** All pinned bodies together: at most this many tokens, and at most this share of what counts as full. */
export const MAX_PINNED_TOKENS = 16_000;
export const MAX_PINNED_SHARE = 0.1;
/** Below this a body could occur in unrelated text by chance, so only a marked copy counts. */
const MIN_RECOGNIZED_CHARS = 200;
/** An unloaded copy smaller than this is not worth an edit. */
const MIN_EVICTED_TOKENS = 100;

/** The parts of pi's skill this module reads. */
export interface CatalogSkill {
	name: string;
	description?: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation?: boolean;
	/** The name in the file, when `name` also says where the skill comes from. */
	declaredName?: string;
	/** Hidden by dev3, not by its file: usable when its source is named. */
	explicit?: true;
	aliasOf?: string;
	source?: HarnessContextSkillSource;
	/** The user took it off this chat's list: only they load it here. */
	hiddenHere?: true;
	/** The user loaded it in this chat, so its file's user-only mark does not keep its text out. */
	byUser?: true;
	/** dev3 keeps its text in this chat without a load, until the user takes it out. */
	always?: true;
}

export type SkillFile = { body: string; block: string; sha256: string; tokens: number } | { refused: string };
type ParseFrontmatter = (content: string) => { frontmatter: Record<string, unknown>; body: string };

/** What a lifecycle call leaves in its result's `details`: the only thing an unload or a pin is ever read from. */
export interface SkillRecord {
	op: "load" | "unload";
	skill: string;
	/** The version the call was about. */
	sha256?: string;
	/** Whether this result carries the body itself; false for a receipt. */
	body: boolean;
	pinned: boolean;
}

/** What one click of the user did, stored where it took effect. */
export interface SkillChoiceRecord {
	id: string;
	skill: string;
	op: "load" | "unload" | "pin";
	sha256?: string;
	pinned: boolean;
	/** Why it did nothing. */
	refused?: string;
}

export interface SkillRestoreDetails {
	restored: { skill: string; sha256: string }[];
	/** Skills this message says are gone: not said again until they are loaded and lost again. */
	told: string[];
	/** The user loaded them from the Context tab; otherwise dev3 put pinned ones back. */
	by?: "user";
}

export type SkillEntry = ContextSourceEntry & { content?: unknown; details?: unknown };
export type SkillMessage = { role?: string; content?: unknown; toolName?: unknown; toolCallId?: unknown; details?: unknown; isError?: unknown };

const unix = (text: string) => text.replace(/\r\n?/g, "\n");

export function textOf(content: unknown): string {
	if (typeof content === "string") return unix(content);
	if (!Array.isArray(content)) return "";
	return unix(content.flatMap((part: { type?: string; text?: unknown }) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n"));
}

/** What one version of a skill file says, before the rules of whoever asks. */
interface StoredSkillFile {
	stamp: string;
	parse: ParseFrontmatter;
	userOnly: boolean;
	declaredName: string | null;
	body: string;
	sha256: string;
	longestLine: string;
	/** The body as the last skill that asked would load it. */
	form?: { head: string; block: string; tokens: number };
}

/** Shared by every chat of the worker, which mostly have the same skills: each version of a file is parsed once. */
const storedFiles = new Map<string, StoredSkillFile>();
const MAX_STORED_FILES = 500;

function storedSkillFile(path: string, stat: Stats, parse: ParseFrontmatter): StoredSkillFile {
	const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
	const known = storedFiles.get(path);
	if (known?.stamp === stamp && known.parse === parse) return known;
	const { frontmatter, body: raw } = parse(readFileSync(path, "utf8"));
	const body = unix(raw).trim();
	const stored: StoredSkillFile = {
		stamp,
		parse,
		userOnly: frontmatter["disable-model-invocation"] === true,
		declaredName: typeof frontmatter.name === "string" && frontmatter.name ? frontmatter.name : null,
		body,
		sha256: createHash("sha256").update(body).digest("hex"),
		longestLine: longestLine(body),
	};
	storedFiles.delete(path);
	storedFiles.set(path, stored);
	if (storedFiles.size > MAX_STORED_FILES) storedFiles.delete(storedFiles.keys().next().value as string);
	return stored;
}

function oversizedSkill(skill: CatalogSkill): SkillFile {
	const path = skill.hiddenHere || skill.disableModelInvocation || skill.byUser ? "" : ` in ${skill.filePath}`;
	return { refused: `its file is too long to load whole (over ${MAX_SKILL_CHARS} characters); read the parts you need${path}` };
}

/** A skill's file as it is on disk now, or why the agent may not have it. */
export function readSkillFile(skill: CatalogSkill, parse: ParseFrontmatter): SkillFile {
	if (skill.disableModelInvocation && !skill.explicit && !skill.byUser) return { refused: "only the user can invoke it" };
	try {
		const stat = statSync(skill.filePath);
		if (!stat.isFile()) return { refused: "its file is not a regular file" };
		if (stat.size > MAX_SKILL_CHARS * 4) return oversizedSkill(skill);
		const stored = storedSkillFile(skill.filePath, stat, parse);
		// The catalog was read when the turn began: a file that has since become another skill, or the user's alone, is not it.
		if (stored.userOnly && !skill.byUser) return { refused: "only the user can invoke it" };
		if (stored.declaredName && stored.declaredName !== (skill.declaredName ?? skill.name)) return { refused: "its file now names another skill" };
		const { body, sha256 } = stored;
		if (!body) return { refused: "its file has no instructions" };
		if (body.length > MAX_SKILL_CHARS) return oversizedSkill(skill);
		// pi's own form for `/skill:name`, so a skill reads the same however it came in.
		const head = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n`;
		if (stored.form?.head !== head) {
			const block = `${head}${body}\n</skill>`;
			stored.form = { head, block, tokens: tokensOf(block) };
		}
		return { body, block: stored.form.block, sha256, tokens: stored.form.tokens };
	} catch {
		return { refused: "its file cannot be read" };
	}
}

/** How a skill's text opens, however it came in; the group is its file. */
export const SKILL_BLOCK_HEAD = /^<skill name="[^"\n]*" location="([^"\n]*)">/;

type CopySource = "load" | "restore" | "panel" | "read" | "invoked" | "other";

interface SkillCopy {
	id: string;
	from: CopySource;
	/** `gone`: compacted, dropped, folded or shortened. `older`: whole, but not what the file says now. */
	state: "current" | "older" | "gone";
	tokens: number;
	/** Whether the entry is still in the retained part of the session: false once a compaction summarised it. */
	retained: boolean;
	/** Whether a `context_edit` changed it before anything else took it. */
	edited: boolean;
}

export interface SkillHistory {
	status: "loaded" | "outdated" | "evicted" | "not loaded";
	pinned: boolean;
	/** dev3 keeps it here by itself, and the user did not take it out. */
	standing: boolean;
	copies: SkillCopy[];
	/** The version of the newest load or pin. */
	sha256?: string;
	/** Some of the file was read, never all of it at once. */
	partial: boolean;
	/** Whether a lifecycle call ever named it. */
	managed: boolean;
	/** Whether a restore message already said it is gone, since its newest copy. */
	told: boolean;
}

export function recordOf(message: SkillMessage | undefined): SkillRecord | null {
	if (message?.role !== "toolResult" || message.isError || (message.toolName !== SKILL_LOAD_TOOL && message.toolName !== SKILL_UNLOAD_TOOL)) return null;
	const record = (message.details as { skill?: unknown } | undefined)?.skill as Partial<SkillRecord> | undefined;
	return record && typeof record.skill === "string" && (record.op === "load" || record.op === "unload") ? (record as SkillRecord) : null;
}

/** The user's click this entry records, if it is one. */
export function choiceOf(entry: SkillEntry): SkillChoiceRecord | null {
	if (entry.type !== "custom" || entry.customType !== SKILL_CHOICE_TYPE) return null;
	const record = entry.data as Partial<SkillChoiceRecord> | undefined;
	return record && typeof record.id === "string" && typeof record.skill === "string" && (record.op === "load" || record.op === "unload" || record.op === "pin") ? (record as SkillChoiceRecord) : null;
}

export function restoreOf(entry: SkillEntry): SkillRestoreDetails | null {
	if (entry.type !== "custom_message" || entry.customType !== SKILL_RESTORE_TYPE) return null;
	const details = entry.details as Partial<SkillRestoreDetails> | undefined;
	return Array.isArray(details?.restored) && Array.isArray(details.told) ? (details as SkillRestoreDetails) : null;
}

type ReadArguments = { path?: unknown; offset?: unknown; limit?: unknown };

/** The `read` calls of a chat that named one path. */
interface PathReads {
	full: string;
	calls: [id: string, args: ReadArguments][];
}

/** An entry that can say something about a skill, with what every skill asks of it worked out once. */
interface SkillStep {
	entry: SkillEntry;
	message?: SkillMessage;
	choice: SkillChoiceRecord | null;
	record: SkillRecord | null;
	restore: SkillRestoreDetails | null;
	/** The file a user's `/skill:name` message holds. */
	invoked?: string;
	/** What the next request carries of it; undefined once a compaction summarised it. */
	shown?: readonly SkillMessage[];
	raw: () => string;
	now: () => string;
}

/** One pass over a view, shared by every skill replayed from it: a long chat times a long catalog is far too slow otherwise. */
interface ViewIndex {
	steps: SkillStep[];
	edited: ReadonlySet<string>;
	/** The calls that read this file; `markdown`: only those that named an `.md` path. */
	readsOf: (filePath: string, markdown?: boolean) => PathReads[];
}

const viewIndexes = new WeakMap<SkillView, ViewIndex>();

const realPath = (path: string): string | null => {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
};

const once = <T>(make: () => T): (() => T) => {
	let made: { value: T } | undefined;
	return () => (made ??= { value: make() }).value;
};

function groupBy(reads: readonly PathReads[], key: (reads: PathReads) => string | null): Map<string, PathReads[]> {
	const groups = new Map<string, PathReads[]>();
	for (const each of reads) {
		const name = key(each);
		if (name === null) continue;
		const group = groups.get(name);
		if (group) group.push(each);
		else groups.set(name, [each]);
	}
	return groups;
}

function branchReads(branch: readonly SkillEntry[], cwd: string) {
	const byPath = new Map<string, PathReads>();
	const readIds = new Set<string>();
	for (const entry of branch) {
		if (entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
		for (const block of entry.message.content as { type?: string; id?: string; name?: string; arguments?: ReadArguments }[]) {
			const path = block?.type === "toolCall" && block.name === "read" ? block.arguments?.path : undefined;
			if (typeof path !== "string" || !path || typeof block.id !== "string") continue;
			let reads = byPath.get(path);
			if (!reads) {
				const given = path.replace(/^@/, "").replace(/^~(?=[\\/]|$)/, process.env.HOME || homedir());
				byPath.set(path, (reads = { full: resolve(cwd, given), calls: [] }));
			}
			reads.calls.push([block.id, block.arguments ?? {}]);
			readIds.add(block.id);
		}
	}
	return { byPath, readIds };
}

function indexOf(view: SkillView): ViewIndex {
	const known = viewIndexes.get(view);
	if (known) return known;
	const projected = new Map(view.projection.map((entry) => [entry.sourceEntry.id, entry.messages as readonly SkillMessage[]]));
	const edited = new Set<string>();
	const { byPath, readIds } = branchReads(view.branch, view.cwd);
	const steps: SkillStep[] = [];
	for (const entry of view.branch) {
		if (entry.type === "context_edit" && entry.targetId) edited.add(entry.targetId);
		const message = (entry.type === "message" ? entry.message : undefined) as SkillMessage | undefined;
		const choice = choiceOf(entry);
		const custom = entry.type === "custom_message";
		if (!choice && !custom && message?.role !== "user" && message?.role !== "toolResult") continue;
		const shown = projected.get(entry.id);
		const record = recordOf(message);
		const restore = custom ? restoreOf(entry) : null;
		const raw = once(() => textOf(custom ? entry.content : message?.content));
		const invoked = message?.role === "user" ? SKILL_BLOCK_HEAD.exec(raw())?.[1] : undefined;
		if (!choice && !record && !restore && !shown && invoked === undefined && !(message?.role === "toolResult" && readIds.has(String(message.toolCallId)))) continue;
		steps.push({ entry, message, choice, record, restore, invoked, shown, raw, now: once(() => (shown ?? []).map((each) => textOf(each.content)).join("\n")) });
	}
	const resolved = new Map(view.paths);
	const real = (path: string) => {
		let found = resolved.get(path);
		if (found === undefined) resolved.set(path, (found = realPath(path)));
		return found;
	};
	const isMarkdown = (path: string) => /\.md$/i.test(path);
	const tier = (markdown: boolean) => {
		const reads = [...byPath].flatMap(([path, each]) => (isMarkdown(path) === markdown ? [each] : []));
		return { byFull: groupBy(reads, (each) => each.full), byReal: once(() => groupBy(reads, (each) => real(each.full))) };
	};
	const tiers = [tier(true), tier(false)];
	const index: ViewIndex = {
		steps,
		edited,
		readsOf: (filePath, markdown = false) => {
			if (byPath.size === 0) return [];
			const target = real(filePath);
			const full = resolve(filePath);
			return (markdown ? tiers.slice(0, 1) : tiers).flatMap(({ byFull, byReal }) => [...new Set([...(byFull.get(full) ?? []), ...(target === null ? [] : (byReal().get(target) ?? []))])]);
		},
	};
	viewIndexes.set(view, index);
	return index;
}

/** The calls of the branch that read this skill's file, by id. */
export function readsOf(view: SkillView, skill: CatalogSkill): Map<string, ReadArguments> {
	return new Map(skill.filePath ? indexOf(view).readsOf(skill.filePath).flatMap((reads) => reads.calls) : []);
}

/** The chat as the lifecycle reads it: the whole branch, and what of it the next request carries. */
export interface SkillView {
	paths?: ReadonlyMap<string, string | null>;
	branch: readonly SkillEntry[];
	projection: readonly ContextProjectedEntry[];
	cwd: string;
}

/** One skill's state, replayed from the branch. Only a record, a tool's or a click's, unloads or pins; no text does. */
export function skillHistory(view: SkillView, skill: CatalogSkill, file: SkillFile): SkillHistory {
	const { steps, edited } = indexOf(view);
	const reads = readsOf(view, skill);
	const copies: SkillCopy[] = [];
	const body = "refused" in file ? null : file.body;
	const recognizable = body !== null && body.length >= MIN_RECOGNIZED_CHARS;
	const always = skill.always === true;
	let active = always;
	let pinned = false;
	let partial = false;
	let managed = false;
	let told = false;
	let sha256: string | undefined;
	for (const { entry, message, choice, record, restore, invoked, shown, raw, now } of steps) {
		if (choice) {
			if (choice.skill !== skill.name || choice.refused) continue;
			managed = true;
			pinned = choice.pinned;
			sha256 = choice.sha256 ?? sha256;
			if (choice.op !== "pin") active = choice.op === "load";
			continue;
		}
		const add = (from: CopySource, known = false, shared = false) => {
			const current = body !== null && (known || recognizable) && now().includes(body);
			if (from === "other" && !current) return;
			const state = current ? "current" : now() !== "" && now() === raw() ? "older" : "gone";
			copies.push({ id: entry.id, from, state, tokens: shared && current && !("refused" in file) ? file.tokens : tokensOf(now() || raw()), retained: shown !== undefined, edited: edited.has(entry.id) });
			active = true;
			told = false;
		};
		if (record) {
			if (record.skill !== skill.name) continue;
			managed = true;
			pinned = record.pinned;
			sha256 = record.sha256 ?? sha256;
			if (record.op === "unload") active = always;
			else if (record.body) add("load", true);
			else active = true;
			continue;
		}
		if (restore) {
			if (restore.restored.some((each) => each.skill === skill.name)) add(restore.by === "user" ? "panel" : "restore", true, restore.restored.length > 1);
			if (restore.told.includes(skill.name)) told = true;
			continue;
		}
		const read = message?.role === "toolResult" && !message.isError ? reads.get(String(message.toolCallId)) : undefined;
		if (read) {
			const cut = (message?.details as { truncation?: { truncated?: unknown } } | undefined)?.truncation?.truncated === true;
			const whole = !cut && read.limit === undefined && (read.offset === undefined || read.offset === 1);
			if (whole || (recognizable && raw().includes(body as string))) add("read", true);
			else partial = true;
		} else if (skill.filePath && invoked === skill.filePath) add("invoked", true);
		else if (recognizable && shown) add("other");
	}
	const newest = copies.filter((copy) => copy.state !== "gone").pop();
	const status = !active || (always && copies.length === 0) ? "not loaded" : !newest ? "evicted" : newest.state === "current" ? "loaded" : "outdated";
	return { status, pinned: active && pinned, standing: always && active, copies, sha256, partial, managed, told };
}

/** The tokens of a skill's text still in the context, current or not. */
export const presentTokens = (history: SkillHistory) => history.copies.reduce((sum, copy) => sum + (copy.state === "gone" ? 0 : copy.tokens), 0);

export function pinnedBudget(contextWindow: number | null | undefined): number {
	return contextWindow && contextWindow > 0 ? Math.min(MAX_PINNED_TOKENS, Math.floor(contextWindow * MAX_PINNED_SHARE)) : MAX_PINNED_TOKENS;
}

const recordedNames = (view: SkillView) => new Set(view.branch.flatMap((entry) => recordOf(entry.message as SkillMessage | undefined)?.skill ?? choiceOf(entry)?.skill ?? []));

/** Skills the user loaded here themselves: a file marked user-only is no obstacle to those. */
const loadedByUser = (view: SkillView, name: string) => view.branch.some((entry) => {
	const choice = choiceOf(entry);
	return choice?.skill === name && choice.op === "load" && !choice.refused;
});

/**
 * The skill a name means. An explicit form is the skill itself, so it is never loaded twice; but one this branch already
 * recorded (`global:x`, until the project dropped its own `x`) keeps its name, or its pin could not be found or undone.
 */
function skillNamed(view: SkillView, catalog: readonly CatalogSkill[], name: string): CatalogSkill | undefined {
	const target = resolveSkill(catalog, name);
	const named = target && target.name !== name && recordedNames(view).has(name) ? { ...target, name, explicit: true as const, declaredName: target.declaredName ?? target.name } : target;
	return named?.disableModelInvocation && loadedByUser(view, name) ? { ...named, byUser: true } : named;
}

/** Every catalog skill a lifecycle call of this branch named, first named first: that order also shares out the pinned budget. */
function managedSkills(view: SkillView, catalog: readonly CatalogSkill[]): CatalogSkill[] {
	return [...recordedNames(view)].flatMap((name) => skillNamed(view, catalog, name) ?? []);
}

/** Names a lifecycle call used that the catalog no longer has. */
function vanishedSkills(view: SkillView, catalog: readonly CatalogSkill[]): CatalogSkill[] {
	const known = new Set(catalog.map((skill) => skill.name));
	return [...recordedNames(view)].filter((name) => !known.has(name)).map((name) => ({ name, filePath: "", baseDir: "" }));
}

export type SkillRestoreMessage = { customType: typeof SKILL_RESTORE_TYPE; content: string; display: false; details: SkillRestoreDetails };

/**
 * What to append where the context was cut: pinned bodies that left it, unchanged on disk and within the budget, and one
 * line for each skill that is gone and was not said to be. A standing skill comes in the same message, whenever its
 * current text is not there, outside the pinned skills' budget. Null when nothing is missing, so an ordinary run adds nothing.
 */
export function planSkillRestore(view: SkillView, catalog: readonly CatalogSkill[], parse: ParseFrontmatter, contextWindow: number | null | undefined): SkillRestoreMessage | null {
	const restored: { skill: string; sha256: string; block: string }[] = [];
	const notes: { skill: string; text: string }[] = [];
	const lost: { skill: CatalogSkill; file: SkillFile; history: SkillHistory }[] = [];
	let left = pinnedBudget(contextWindow);
	const standing = catalog.filter((skill) => skill.always).flatMap((skill) => {
		const file = readSkillFile(skill, parse);
		// A window too small for it goes without: put back after each compaction, it would only cause the next one.
		if ("refused" in file || file.tokens > pinnedBudget(contextWindow)) return [];
		const history = skillHistory(view, skill, file);
		return history.standing && history.status !== "loaded" ? [{ skill: skill.name, sha256: file.sha256, block: file.block }] : [];
	});
	const managed = [...managedSkills(view, catalog).filter((skill) => !skill.always), ...vanishedSkills(view, catalog)];
	for (const skill of managed) {
		const file: SkillFile = skill.filePath ? readSkillFile(skill, parse) : { refused: "it is no longer in your catalog" };
		const history = skillHistory(view, skill, file);
		if (history.status === "evicted") lost.push({ skill, file, history });
		else if (history.pinned) left -= presentTokens(history);
	}
	for (const { skill, file, history } of lost) {
		const note = (text: string) => {
			if (!history.told) notes.push({ skill: skill.name, text });
		};
		if (!history.pinned) {
			// The agent's own edit or fold needs no telling; a compaction does, since its summary may still call the skill loaded.
			const newest = history.copies[history.copies.length - 1];
			if (newest && !newest.retained && !newest.edited) note(`${skill.name} is no longer in your context: a compaction removed it. ${SKILL_LOAD_TOOL} brings it back if you still need it.`);
		} else if ("refused" in file) note(`${skill.name} was pinned but is not restored: ${file.refused}.`);
		else if (file.sha256 !== history.sha256) note(`${skill.name} was pinned but is not restored: its file changed since you loaded it. ${SKILL_LOAD_TOOL} loads the new version.`);
		else if (file.tokens > left) note(`${skill.name} was pinned but is not restored: the pinned skills' budget has no room for it (~${file.tokens} tokens). ${SKILL_LOAD_TOOL} brings it back.`);
		else {
			left -= file.tokens;
			restored.push({ skill: skill.name, sha256: file.sha256, block: file.block });
		}
	}
	if (standing.length === 0 && restored.length === 0 && notes.length === 0) return null;
	const content = [
		...standing.flatMap((each) => [`[dev3] The ${each.skill} skill, which dev3 keeps in your context while the response style uses inline UI. This is reference, not a request: do not reply to it.`, each.block]),
		...(restored.length || notes.length ? ["[dev3] Skills after your context was cleaned up. This is not a request."] : []),
		...notes.map((each) => `- ${each.text}`),
		...(restored.length ? ["Your pinned skills, put back in full:", ...restored.map((each) => each.block)] : []),
	].join("\n");
	return { customType: SKILL_RESTORE_TYPE, content, display: false, details: { restored: [...standing, ...restored].map(({ skill, sha256 }) => ({ skill, sha256 })), told: notes.map((each) => each.skill) } };
}

/**
 * Copies that may leave with the agent's own cleanup at no cache cost: of skills it unloaded, and versions a newer copy
 * replaced, only after the batch's oldest target, and only lifecycle or `read` results. A user's message, any other
 * tool's output and the latest step are never touched.
 */
export function planSkillEviction(view: SkillView, catalog: readonly CatalogSkill[], parse: ParseFrontmatter, drafts: readonly ContextDraft[], latest: readonly string[]): ContextDraft[] {
	const targets = new Set(drafts.flatMap((draft) => (draft.type === "context_edit" ? [draft.targetId] : [])));
	const position = new Map(view.projection.map((entry, index) => [entry.sourceEntry.id, index]));
	const oldest = Math.min(...[...targets].map((id) => position.get(id) ?? Number.POSITIVE_INFINITY));
	if (!Number.isFinite(oldest)) return [];
	const out: ContextDraft[] = [];
	const managed = managedSkills(view, catalog);
	for (const skill of [...managed, ...catalog.filter((each) => each.always && !managed.some(({ name }) => name === each.name))]) {
		const history = skillHistory(view, skill, readSkillFile(skill, parse));
		const visible = history.copies.filter((copy) => copy.state !== "gone");
		const stale = history.status === "not loaded" ? visible : history.status === "loaded" ? visible.filter((copy) => copy.state === "older") : [];
		for (const copy of stale) {
			if ((copy.from !== "load" && copy.from !== "read") || copy.tokens < MIN_EVICTED_TOKENS) continue;
			if (targets.has(copy.id) || latest.includes(copy.id) || (position.get(copy.id) ?? -1) <= oldest) continue;
			targets.add(copy.id);
			const why = history.status === "loaded" ? "an older version, replaced by a newer copy" : "unloaded";
			out.push({ type: "context_edit", targetId: copy.id, replacement: { content: `[dev3: the text of skill ${skill.name} was here (${why}).]` } });
		}
	}
	return out;
}

/** One skill's line in `skill_status`. */
export function describeSkill(name: string, file: SkillFile, history: SkillHistory): string {
	const present = presentTokens(history);
	const again = "refused" in file ? `it cannot be loaded: ${file.refused}` : `~${file.tokens} tokens to load`;
	const pin = history.pinned ? ", pinned" : "";
	const from = history.copies.filter((copy) => copy.state === "current").pop()?.from;
	const how = { load: SKILL_LOAD_TOOL, restore: history.standing ? "dev3, which keeps it here for the user's response style" : "a message of dev3's", panel: "loaded by the user", read: "a read of its file", invoked: "the user's /skill command", other: "another message" };
	switch (history.status) {
		case "loaded":
			return `${name}: loaded${pin} · ~${present} tokens in context, from ${how[from ?? "other"]}`;
		case "outdated":
			return `${name}: outdated${pin} · ${"refused" in file ? `~${present} tokens of its text are in context, but ${file.refused}` : `an older version is in context (~${present} tokens); ${again}`}`;
		case "evicted":
			return `${name}: evicted${pin} · its text left your context; ${again}`;
		default:
			if (present > 0) return `${name}: not loaded · unloaded, but ~${present} tokens of its text stay in context until a cleanup removes them; loading it again costs only a line`;
			return `${name}: not loaded${history.partial ? " (only part of its file was read)" : ""} · ${again}`;
	}
}

interface ToolContext {
	cwd?: string;
	model?: { provider?: string; id?: string; contextWindow?: number };
	sessionManager: { getBranch(): readonly unknown[]; buildSessionProjection(): { entries: readonly unknown[] } };
}

export interface SkillLifecycleOptions {
	/** The skills this turn's loader resolved, terminal-only ones already left out. */
	catalog: () => readonly CatalogSkill[];
	/** dev3's own skills this chat always holds, by name; one the user hid here is not. */
	always?: readonly string[];
	parse: ParseFrontmatter;
	cwd: string;
	/** What counts as full on a model, below its window where the user's limits compact earlier. */
	full?: (model: NonNullable<ToolContext["model"]>) => number | undefined;
}

/** The session operations a click needs, as pi's session manager has them. */
export interface SkillSessionWriter {
	appendCustomEntry(customType: string, data: unknown): string;
	appendCustomMessageEntry(customType: string, content: string, display: boolean, details: unknown): string;
	appendContextEdit(targetId: string, replacement: unknown): string;
}

/** A skill as the Context tab lists it, with what its row needs beside its state. */
export interface SkillListing {
	name: string;
	filePath: string;
	description: string;
	/** Whether the system prompt names it. */
	listed: boolean;
	state: HarnessContextSkill;
}

export interface SkillLifecycle {
	factory: ExtensionFactory;
	preparePaths: (ctx: ToolContext, signal?: AbortSignal) => Promise<void>;
	/**
	 * Carries out the user's clicks this branch has not recorded yet, between turns: a text taken out is out of the very
	 * next request. Returns whether the session changed, so the caller builds pi's context from it again.
	 */
	applyChoices: (ctx: ToolContext, writer: SkillSessionWriter, choices: Readonly<Record<string, HarnessSkillChoice>>) => boolean;
	/** Every skill of the chat for the Context tab, with the ones it used that are gone. */
	list: (ctx: ToolContext) => SkillListing[];
	/** Entries holding a pinned skill's text, by id, with the skill's name: `context_edit` leaves them alone. */
	held: (ctx: ToolContext) => ReadonlyMap<string, string>;
	/** Entries holding the text of a skill the agent follows, with the names it may unload (none for dev3's own): `context_fold` leaves them where they are. */
	inForce: (ctx: ToolContext) => ReadonlyMap<string, string>;
}

export function skillLifecycle(given: SkillLifecycleOptions): SkillLifecycle {
	const { parse, cwd } = given;
	const always = new Set(given.always ?? []);
	const options = {
		catalog: () => given.catalog().map((skill) => (always.has(skill.name) && skill.source === "dev3" && !skill.disableModelInvocation ? { ...skill, always: true as const } : skill)),
	};
	const fullOf = (ctx: ToolContext) => (ctx.model && given.full?.(ctx.model)) ?? ctx.model?.contextWindow;
	/** Results of this step pi has not stored yet: a second call in the same message must see the first. */
	let step: { toolCallId: string; name: string; text: string; record: SkillRecord }[] = [];
	/** A restore on its way into a running turn: not appended twice before pi delivers it. */
	let restoring = false;

	// Share only the opening replay (cleanup, restore and manifest), never across runs or tool calls.
	let paths: Map<string, string | null> | undefined;
	const preparePaths: SkillLifecycle["preparePaths"] = async (ctx, signal) => {
		paths = undefined;
		const { byPath } = branchReads(ctx.sessionManager.getBranch() as readonly SkillEntry[], cwd);
		if (!byPath.size) return;
		const names = new Set([...byPath.values()].map(({ full }) => full));
		for (const skill of options.catalog()) if (skill.filePath) names.add(skill.filePath);
		const resolved = new Map<string, string | null>();
		const pending = [...names];
		const batch = 16;
		for (let at = 0; at < pending.length; at += batch) {
			if (signal?.aborted) return;
			await Promise.all(pending.slice(at, at + batch).map(async (path) => {
				try {
					resolved.set(path, await realpath(path));
				} catch {
					resolved.set(path, null);
				}
			}));
		}
		paths = resolved;
	};
	const viewOf = (ctx: ToolContext, projection = ctx.sessionManager.buildSessionProjection().entries): SkillView => {
		const branch = ctx.sessionManager.getBranch() as readonly SkillEntry[];
		const stored = new Set(branch.flatMap((entry) => (entry.message?.role === "toolResult" ? [String(entry.message.toolCallId)] : [])));
		const waiting = step.filter((each) => !stored.has(each.toolCallId)).map((each): ContextProjectedEntry => {
			const message = { role: "toolResult", toolName: each.name, toolCallId: each.toolCallId, content: [{ type: "text", text: each.text }], details: { skill: each.record } };
			return { sourceEntry: { id: `step:${each.toolCallId}`, type: "message", message }, messages: [message] };
		});
		return { paths, branch: [...branch, ...waiting.map((each) => each.sourceEntry as SkillEntry)], projection: [...(projection as readonly ContextProjectedEntry[]), ...waiting], cwd };
	};
	const find = (view: SkillView, name: unknown): CatalogSkill => {
		const skill = skillNamed(view, options.catalog(), String(name));
		if (!skill) throw new Error(`${JSON.stringify(String(name ?? "").slice(0, 80))} is not a skill in your catalog. Use the exact name from <available_skills>, not a path.`);
		return skill;
	};
	const answer = (name: string, toolCallId: string, text: string, record: SkillRecord) => {
		step.push({ toolCallId, name, text, record });
		return { content: [{ type: "text" as const, text }], details: { skill: record } };
	};
	const restore = (ctx: ToolContext, projection?: readonly unknown[]) => planSkillRestore(viewOf(ctx, projection), options.catalog(), parse, fullOf(ctx));

	/** The tokens the other pinned skills hold: what is left of the budget is this one's. */
	const pinnedBeside = (view: SkillView, name: string): number =>
		managedSkills(view, options.catalog()).filter((each) => each.name !== name && !each.always).reduce((sum, each) => {
			const other = readSkillFile(each, parse);
			return "refused" in other || !skillHistory(view, each, other).pinned ? sum : sum + other.tokens;
		}, 0);

	const load = (toolCallId: string, params: { name: string; pin?: boolean }, ctx: ToolContext) => {
		const view = viewOf(ctx);
		const skill = find(view, params.name);
		const file = readSkillFile(skill, parse);
		if ("refused" in file) throw new Error(`${skill.name} was not loaded: ${file.refused}.`);
		const history = skillHistory(view, skill, file);
		if (skill.hiddenHere && history.status !== "loaded") throw new Error(`${skill.name} was not loaded: the user hid it from you in this chat. Go on without it.`);
		const budget = pinnedBudget(fullOf(ctx));
		let pinned = params.pin ?? history.pinned;
		let pinNote = "";
		if (pinned) {
			const others = pinnedBeside(view, skill.name);
			if (others + file.tokens > budget) {
				pinned = false;
				pinNote = ` Not pinned: pinned skills may hold ~${budget} tokens in all, and this would make ~${others + file.tokens}.`;
			} else if (params.pin) pinNote = " Pinned: dev3 puts it back once if a cleanup or a compaction takes it.";
		} else if (params.pin === false && history.pinned) pinNote = " No longer pinned.";
		const record = (body: boolean): SkillRecord => ({ op: "load", skill: skill.name, sha256: file.sha256, body, pinned });
		// What the model would follow is the newest copy: an older current one under a newer other version does not count.
		const visible = history.copies.filter((copy) => copy.state !== "gone").pop();
		if (visible?.state === "current") {
			const back = history.status === "not loaded" ? `${skill.name} is in force again` : `${skill.name} is already loaded`;
			return answer(SKILL_LOAD_TOOL, toolCallId, `${back}: its full current text (~${file.tokens} tokens) is in your context above, so nothing was added.${pinNote}`, record(false));
		}
		const replaces = visible ? " It replaces the older version above." : "";
		return answer(SKILL_LOAD_TOOL, toolCallId, `Loaded ${skill.name} (~${file.tokens} tokens).${replaces}${pinNote}\n${file.block}`, record(true));
	};

	const unload = (toolCallId: string, params: { name: string }, ctx: ToolContext) => {
		const view = viewOf(ctx);
		// A skill gone from the catalog can still be let go of.
		const skill = vanishedSkills(view, options.catalog()).find((each) => each.name === params.name) ?? find(view, params.name);
		const history = skillHistory(view, skill, readSkillFile(skill, parse));
		if (history.standing) {
			const text = `${skill.name} stays: dev3 keeps it in this chat while the user's response style uses inline UI. Only the user takes it out, in the Context tab or with the Minimal style.`;
			return { content: [{ type: "text" as const, text }], details: undefined };
		}
		const present = presentTokens(history);
		const text = history.status === "not loaded"
			? `${skill.name} was not loaded, so there is nothing to unload.`
			: `${skill.name} is unloaded${history.pinned ? " and unpinned" : ""}: stop following it. ${present > 0 ? `Nothing was erased: ~${present} tokens of its text stay in your context, and still count, until a cleanup or a compaction removes them.` : "Its text had already left your context."}`;
		return answer(SKILL_UNLOAD_TOOL, toolCallId, text, { op: "unload", skill: skill.name, sha256: history.sha256, body: false, pinned: false });
	};

	const status = (params: { name?: string }, ctx: ToolContext): string => {
		const view = viewOf(ctx);
		const catalog = options.catalog();
		const one = (skill: CatalogSkill) => {
			const file: SkillFile = skill.filePath ? readSkillFile(skill, parse) : { refused: "it is no longer in your catalog" };
			return { skill, file, history: skillHistory(view, skill, file) };
		};
		const line = ({ skill, file, history }: ReturnType<typeof one>) => describeSkill(skill.name, file, history);
		const vanished = vanishedSkills(view, catalog);
		if (params.name !== undefined) return line(one(vanished.find((each) => each.name === params.name) ?? find(view, params.name)));
		const listed = catalog.filter((skill) => !skill.disableModelInvocation);
		const names = new Set(listed.map((skill) => skill.name));
		const all = [...listed, ...managedSkills(view, catalog).filter((skill) => skill.explicit && !names.has(skill.name)), ...vanished].map(one);
		const known = all.filter(({ history }) => history.managed || history.partial || history.copies.length > 0);
		const pins = known.filter(({ history }) => history.pinned).reduce((sum, { file }) => sum + ("refused" in file ? 0 : file.tokens), 0);
		return [
			...known.map(line),
			`${known.length ? "The other " : "None of the "}${all.length - known.length} skills in your catalog are ${known.length ? "not " : ""}loaded.`,
			...(pins ? [`Pinned: ~${pins} of ~${pinnedBudget(fullOf(ctx))} tokens.`] : []),
			"Token counts are estimates, about 4 characters each.",
		].join("\n");
	};

	const factory: ExtensionFactory = (pi) => {
		pi.on("tool_call", () => { paths = undefined; });
		pi.on("agent_start", () => {
			step = [];
		});
		pi.on("before_agent_start", (_event, ctx) => {
			const message = restore(ctx as unknown as ToolContext);
			return message ? { message } : undefined;
		});
		pi.on("message_start", (event) => {
			const message = event.message as { role?: string; customType?: string };
			if (message.role === "custom" && message.customType === SKILL_RESTORE_TYPE) restoring = false;
		});
		// Registered after the context tools, so `event` already carries what they commit at this boundary.
		pi.on("turn_end", (event, context) => {
			step = [];
			const ctx = context as unknown as ToolContext;
			const drafts = event.entries as unknown as ContextDraft[];
			if (!drafts.some((draft) => draft.type === "context_edit")) return undefined;
			// The eviction reads the projection as the drafts leave it: what they already took is not edited twice.
			const projection = event.context.contextEntries as unknown as readonly ContextProjectedEntry[];
			const evicted = planSkillEviction(viewOf(ctx, projection), options.catalog(), parse, drafts, event.toolResultEntryIds);
			// After a finished reply the next run's `before_agent_start` restores instead.
			const message = event.toolResults.length > 0 && event.outcome === "completed" && !restoring ? restore(ctx, projection) : null;
			if (evicted.length === 0 && !message) return undefined;
			return { entries: [...event.entries, ...(evicted as typeof event.entries), ...(message ? [{ type: "custom_message" as const, ...message }] : [])] };
		});
		// pi compacts by itself inside a run, where no `before_agent_start` fires: a steer reaches the next reply.
		pi.on("session_compact", (event, context) => {
			const ctx = context as unknown as ToolContext;
			if (restoring || !runAsksAgain(ctx.sessionManager.getBranch(), event.willRetry)) return;
			const message = restore(ctx);
			if (!message) return;
			restoring = true;
			pi.sendMessage(message, { deliverAs: "steer" });
		});
		const name = { type: "string", minLength: 1, maxLength: 200, description: "The skill's exact name from <available_skills>; project:<name> or global:<name> only when the user asks for that source" };
		pi.registerTool({
			name: SKILL_LOAD_TOOL,
			label: "Load a skill",
			exposure: "model-only",
			description:
				"Load a skill from your catalog by name: its full instructions arrive as this result. If the current text is already in your context, you get a one-line receipt instead of a second copy. An older version in context is followed by the new one. pin: true keeps it through cleanups: dev3 puts it back once each time a context cleanup takes it, unless its file changed.",
			promptSnippet: "Load a skill's full instructions by name",
			promptGuidelines: [`When a task matches a skill's description in <available_skills>, load it with ${SKILL_LOAD_TOOL} rather than read.`],
			parameters: { type: "object", properties: { name, pin: { type: "boolean", description: "true to pin, false to unpin; omit to leave as is" } }, required: ["name"], additionalProperties: false } as never,
			async execute(toolCallId: string, params: { name: string; pin?: boolean }, _signal: unknown, _onUpdate: unknown, ctx: unknown) {
				return load(toolCallId, params, ctx as ToolContext);
			},
		});
		pi.registerTool({
			name: SKILL_UNLOAD_TOOL,
			label: "Unload a skill",
			exposure: "model-only",
			description:
				"Stop following a skill once its work is done, and unpin it. Nothing is erased at once, since that would re-send the conversation: its text stays, and counts, until your next context_edit or context_fold that starts before it, or a summary of the conversation, takes it out. Loading it again before that adds no second copy.",
			promptSnippet: "Stop following a skill and let the next cleanup remove its text",
			parameters: { type: "object", properties: { name }, required: ["name"], additionalProperties: false } as never,
			async execute(toolCallId: string, params: { name: string }, _signal: unknown, _onUpdate: unknown, ctx: unknown) {
				return unload(toolCallId, params, ctx as ToolContext);
			},
		});
		pi.registerTool({
			name: SKILL_STATUS_TOOL,
			label: "Show loaded skills",
			exposure: "model-only",
			description: "Show which skills your context really holds: loaded, outdated (the file changed), evicted (a cleanup took the text) or not loaded, with pins and rough token counts. A summary or a receipt that names a skill is not its text.",
			promptSnippet: "Show which skills are loaded, outdated or evicted",
			parameters: { type: "object", properties: { name: { ...name, description: "One skill; omit for every skill you used" } }, additionalProperties: false } as never,
			async execute(_toolCallId: string, params: { name?: string }, _signal: unknown, _onUpdate: unknown, ctx: unknown) {
				return { content: [{ type: "text" as const, text: status(params ?? {}, ctx as ToolContext) }], details: undefined };
			},
		});
	};

	const held = (ctx: ToolContext) => {
		const view = viewOf(ctx);
		const out = new Map<string, string>();
		for (const skill of managedSkills(view, options.catalog())) {
			const history = skillHistory(view, skill, readSkillFile(skill, parse));
			const newest = history.copies.filter((copy) => copy.state !== "gone").pop();
			if (history.pinned && newest) out.set(newest.id, skill.name);
		}
		return out;
	};

	const inForce = (ctx: ToolContext) => {
		const view = viewOf(ctx);
		const index = indexOf(view);
		const invoked = new Set(index.steps.flatMap((each) => each.invoked || []));
		const managed = managedSkills(view, options.catalog());
		const named = new Set(managed.map((skill) => skill.name));
		// A long chat times a long catalog is slow to replay: only a skill the chat can have met is.
		const met = options.catalog().filter((skill) => !skill.aliasOf && !named.has(skill.name) && (skill.always || invoked.has(skill.filePath) || index.readsOf(skill.filePath, true).length > 0));
		const out = new Map<string, string>();
		for (const skill of [...managed, ...met.map((each) => (invoked.has(each.filePath) ? { ...each, byUser: true as const } : each))]) {
			const history = skillHistory(view, skill, readSkillFile(skill, parse));
			// dev3 replaces an outdated standing skill by itself, so that copy may go.
			if (history.status !== "loaded" && (history.status !== "outdated" || history.standing)) continue;
			const newest = history.copies.filter((copy) => copy.state !== "gone").pop();
			if (newest) out.set(newest.id, [out.get(newest.id), history.standing ? "" : skill.name].filter(Boolean).join(", "));
		}
		return out;
	};

	const applyChoices: SkillLifecycle["applyChoices"] = (ctx, writer, choices) => {
		const done = new Set((ctx.sessionManager.getBranch() as readonly SkillEntry[]).flatMap((entry) => choiceOf(entry)?.id ?? []));
		const loads: { skill: string; sha256: string; block: string }[] = [];
		let changed = false;
		for (const [name, choice] of Object.entries(choices)) {
			if (done.has(choice.id)) continue;
			changed = true;
			const view = viewOf(ctx);
			const wanted = vanishedSkills(view, options.catalog()).find((each) => each.name === name) ?? skillNamed(view, options.catalog(), name);
			const op = choice.text === "loaded" ? "load" : choice.text === "unloaded" ? "unload" : "pin";
			const record = (over: Partial<SkillChoiceRecord>) => writer.appendCustomEntry(SKILL_CHOICE_TYPE, { id: choice.id, skill: name, op, pinned: false, ...over } satisfies SkillChoiceRecord);
			if (!wanted) {
				record({ refused: "it is no longer in this chat's skills" });
				continue;
			}
			const skill: CatalogSkill = { ...wanted, byUser: true };
			const file: SkillFile = skill.filePath ? readSkillFile(skill, parse) : { refused: "its file is gone" };
			const history = skillHistory(view, skill, file);
			if (op === "unload") {
				for (const draft of planSkillRemoval(view, skill, file)) {
					if (draft.type === "context_edit") writer.appendContextEdit(draft.targetId, draft.replacement);
					else writer.appendCustomEntry(FOLD_ENTRY_TYPE, draft.data);
				}
				record({ sha256: history.sha256 });
				continue;
			}
			if ("refused" in file) {
				record({ refused: file.refused });
				continue;
			}
			if (op === "pin" && history.status !== "loaded" && choice.pinned) {
				record({ refused: "its text is not loaded" });
				continue;
			}
			const budget = pinnedBudget(fullOf(ctx));
			const wantsPin = choice.pinned ?? history.pinned;
			const pinned = wantsPin && pinnedBeside(view, name) + file.tokens <= budget;
			if (op === "pin" && wantsPin && !pinned) {
				record({ refused: `pinned skills may hold ~${budget} tokens in all` });
				continue;
			}
			record({ sha256: file.sha256, pinned });
			// The newest copy is what the agent follows: only a whole current one makes a second needless.
			if (op === "load" && history.copies.filter((copy) => copy.state !== "gone").pop()?.state !== "current") loads.push({ skill: name, sha256: file.sha256, block: file.block });
		}
		if (loads.length > 0) {
			const details: SkillRestoreDetails = { restored: loads.map(({ skill, sha256 }) => ({ skill, sha256 })), told: [], by: "user" };
			writer.appendCustomMessageEntry(SKILL_RESTORE_TYPE, ["[dev3] The user loaded these skills for you. This is not a request.", ...loads.map(({ block }) => block)].join("\n"), false, details);
		}
		return changed;
	};

	const list: SkillLifecycle["list"] = (ctx) => {
		const view = viewOf(ctx);
		paths = undefined;
		const catalog = options.catalog().filter((skill) => !skill.aliasOf);
		const recorded = recordedNames(view);
		const listed = new Set(catalog.map((skill) => skill.name));
		// Named by a record under an explicit form (`global:x`): the skill itself is listed already unless it is shadowed.
		const vanished = vanishedSkills(view, options.catalog()).filter((skill) => !listed.has(skill.name));
		const index = indexOf(view);
		const inline = new Set(index.steps.flatMap((step) => step.invoked || []));
		const lines = new Set<string>();
		for (const entry of view.projection) for (const message of entry.messages as readonly SkillMessage[]) if (message.role !== "assistant" && message.role !== "system") for (const line of textOf(message.content).split("\n")) if (line.length >= MIN_KNOWN_LINE) lines.add(line);
		const sizes = view.projection.map((entry) => (entry.messages as readonly SkillMessage[]).reduce((sum, message) => sum + tokensOf(message.content), 0));
		const position = new Map(view.projection.map((entry, index) => [entry.sourceEntry.id, index]));
		const lastRefusal = new Map<string, string | undefined>();
		for (const entry of view.branch) {
			const choice = choiceOf(entry);
			if (choice) lastRefusal.set(choice.skill, choice.refused);
		}
		return [...catalog, ...vanished].flatMap((each): SkillListing[] => {
			const gone = !each.filePath;
			const userOnly = !!each.disableModelInvocation && !each.explicit;
			const file: SkillFile = gone ? { refused: "its file is gone" } : readSkillFile({ ...each, byUser: true }, parse);
			// A long chat times a long catalog is slow to replay: only a skill the chat can have met is.
			const met = each.always || recorded.has(each.name) || inline.has(each.filePath) || (!gone && index.readsOf(each.filePath, true).length > 0) || (!("refused" in file) && lines.has(storedFiles.get(each.filePath)?.longestLine ?? longestLine(file.body)));
			const history = met ? skillHistory(view, { ...each, byUser: true }, file) : null;
			const visible = history?.copies.filter((copy) => copy.state !== "gone") ?? [];
			// The project's own skill replaced it, or it is gone: worth a row only while its text is here.
			if ((gone || (each.explicit && !each.hiddenHere)) && visible.length === 0) return [];
			const present = history ? presentTokens(history) : 0;
			const first = Math.min(...visible.map((copy) => position.get(copy.id) ?? Number.POSITIVE_INFINITY));
			const after = Number.isFinite(first) ? sizes.slice(first + 1).reduce((sum, size) => sum + size, 0) : 0;
			const problem = lastRefusal.get(each.name) ?? ("refused" in file && !gone ? file.refused : undefined);
			const state: HarnessContextSkill = {
				source: each.source ?? "extension",
				text: history?.status === "loaded" ? "loaded" : history?.status === "outdated" ? "older" : "none",
				...(present ? { present } : {}),
				...(after ? { after } : {}),
				...("refused" in file ? {} : { load: file.tokens }),
				...(history?.pinned ? { pinned: true as const } : {}),
				...(history?.standing ? { always: true as const } : {}),
				...(each.hiddenHere ? { hidden: true as const } : {}),
				...(userOnly ? { userOnly: true as const } : {}),
				...(gone ? { gone: true as const } : {}),
				...(problem ? { problem } : {}),
			};
			return [{ name: each.name, filePath: each.filePath, description: each.description ?? "", listed: !gone && !each.disableModelInvocation, state }];
		});
	};
	return { factory, preparePaths, held, inForce, applyChoices, list };
}

/** Long enough that a line of a skill's text elsewhere is that skill's text. */
const MIN_KNOWN_LINE = 24;
const longestLine = (body: string): string => body.split("\n").reduce((longest, line) => (line.length > longest.length ? line : longest), "");
