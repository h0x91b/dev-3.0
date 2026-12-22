/**
 * Native skill lifecycle: `skill_load`, `skill_unload` and `skill_status` over the skills this turn's catalog already
 * lists. A body enters the context once, as the load's own result, so the request stays append-only and the provider's
 * prompt cache holds. State is replayed from the chat's own branch and checked against the projection pi sends: a skill
 * counts as loaded only while its exact current body is there, never because a receipt or a summary says so
 * (decisions/2026/12/22/harness-skill-lifecycle.md).
 * The pi module is never imported here: only types, which the bundler erases.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { SKILLS_EXTENSION } from "./approvals";
import { type ContextDraft, type ContextProjectedEntry, type ContextSourceEntry } from "./context-edit";
import { tokensOf } from "./context-tokens";
import { runAsksAgain } from "./response-style";
import { resolveSkill } from "./skill-catalog";
import type { ExtensionFactory } from "./turn";

export { SKILLS_EXTENSION };
export const SKILL_LOAD_TOOL = "skill_load";
export const SKILL_UNLOAD_TOOL = "skill_unload";
export const SKILL_STATUS_TOOL = "skill_status";
/** The hidden message that puts pinned skills back and names what a compaction took. */
export const SKILL_RESTORE_TYPE = "dev3.skills";

/** The longest skill file one load may add, about 25k tokens; a longer one is read in parts. */
export const MAX_SKILL_CHARS = 100_000;
/** All pinned bodies together: at most this many tokens, and at most this share of the model's window. */
export const MAX_PINNED_TOKENS = 16_000;
export const MAX_PINNED_SHARE = 0.1;
/** Below this a body could occur in unrelated text by chance, so only a marked copy counts. */
const MIN_RECOGNIZED_CHARS = 200;
/** An unloaded copy smaller than this is not worth an edit. */
const MIN_EVICTED_TOKENS = 100;

/** The parts of pi's skill this module reads. */
export interface CatalogSkill {
	name: string;
	filePath: string;
	baseDir: string;
	disableModelInvocation?: boolean;
	/** The name in the file, when `name` also says where the skill comes from. */
	declaredName?: string;
	/** Hidden by dev3, not by its file: usable when its source is named. */
	explicit?: true;
	aliasOf?: string;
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

export interface SkillRestoreDetails {
	restored: { skill: string; sha256: string }[];
	/** Skills this message says are gone: not said again until they are loaded and lost again. */
	told: string[];
}

type SkillEntry = ContextSourceEntry & { content?: unknown; details?: unknown };
type Message = { role?: string; content?: unknown; toolName?: unknown; toolCallId?: unknown; details?: unknown; isError?: unknown };

const unix = (text: string) => text.replace(/\r\n?/g, "\n");

function textOf(content: unknown): string {
	if (typeof content === "string") return unix(content);
	if (!Array.isArray(content)) return "";
	return unix(content.flatMap((part: { type?: string; text?: unknown }) => (part?.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n"));
}

/** A skill's file as it is on disk now, or why the agent may not have it. */
export function readSkillFile(skill: CatalogSkill, parse: ParseFrontmatter): SkillFile {
	if (skill.disableModelInvocation && !skill.explicit) return { refused: "only the user can invoke it" };
	try {
		const stat = statSync(skill.filePath);
		if (!stat.isFile()) return { refused: "its file is not a regular file" };
		if (stat.size > MAX_SKILL_CHARS * 4) return { refused: `its file is too long to load whole (over ${MAX_SKILL_CHARS} characters); read the parts you need` };
		const { frontmatter, body: raw } = parse(readFileSync(skill.filePath, "utf8"));
		// The catalog was read when the turn began: a file that has since become another skill, or the user's alone, is not it.
		if (frontmatter["disable-model-invocation"] === true) return { refused: "only the user can invoke it" };
		if (typeof frontmatter.name === "string" && frontmatter.name && frontmatter.name !== (skill.declaredName ?? skill.name)) return { refused: "its file now names another skill" };
		const body = unix(raw).trim();
		if (!body) return { refused: "its file has no instructions" };
		if (body.length > MAX_SKILL_CHARS) return { refused: `its file is too long to load whole (over ${MAX_SKILL_CHARS} characters); read the parts you need` };
		// pi's own form for `/skill:name`, so a skill reads the same however it came in.
		const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
		return { body, block, sha256: createHash("sha256").update(body).digest("hex"), tokens: tokensOf(block) };
	} catch {
		return { refused: "its file cannot be read" };
	}
}

type CopySource = "load" | "restore" | "read" | "invoked" | "other";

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

function recordOf(message: Message | undefined): SkillRecord | null {
	if (message?.role !== "toolResult" || message.isError || (message.toolName !== SKILL_LOAD_TOOL && message.toolName !== SKILL_UNLOAD_TOOL)) return null;
	const record = (message.details as { skill?: unknown } | undefined)?.skill as Partial<SkillRecord> | undefined;
	return record && typeof record.skill === "string" && (record.op === "load" || record.op === "unload") ? (record as SkillRecord) : null;
}

function restoreOf(entry: SkillEntry): SkillRestoreDetails | null {
	if (entry.type !== "custom_message" || entry.customType !== SKILL_RESTORE_TYPE) return null;
	const details = entry.details as Partial<SkillRestoreDetails> | undefined;
	return Array.isArray(details?.restored) && Array.isArray(details.told) ? (details as SkillRestoreDetails) : null;
}

function samePath(path: unknown, skill: CatalogSkill, cwd: string): boolean {
	if (typeof path !== "string" || !path) return false;
	const given = path.replace(/^@/, "").replace(/^~(?=[\\/]|$)/, process.env.HOME || homedir());
	const full = resolve(cwd, given);
	if (full === resolve(skill.filePath)) return true;
	try {
		return realpathSync(full) === realpathSync(skill.filePath);
	} catch {
		return false;
	}
}

/** The chat as the lifecycle reads it: the whole branch, and what of it the next request carries. */
export interface SkillView {
	branch: readonly SkillEntry[];
	projection: readonly ContextProjectedEntry[];
	cwd: string;
}

/** One skill's state, replayed from the branch. Only a record in a tool's `details` unloads or pins; no text does. */
export function skillHistory(view: SkillView, skill: CatalogSkill, file: SkillFile): SkillHistory {
	const projected = new Map(view.projection.map((entry) => [entry.sourceEntry.id, entry.messages as readonly Message[]]));
	const reads = new Map<string, { offset?: unknown; limit?: unknown }>();
	const edited = new Set<string>();
	const copies: SkillCopy[] = [];
	const body = "refused" in file ? null : file.body;
	const recognizable = body !== null && body.length >= MIN_RECOGNIZED_CHARS;
	let active = false;
	let pinned = false;
	let partial = false;
	let managed = false;
	let told = false;
	let sha256: string | undefined;
	for (const entry of view.branch) {
		if (entry.type === "context_edit" && entry.targetId) edited.add(entry.targetId);
		const message = (entry.type === "message" ? entry.message : undefined) as Message | undefined;
		if (message?.role === "assistant") {
			for (const block of Array.isArray(message.content) ? (message.content as { type?: string; id?: string; name?: string; arguments?: { path?: unknown; offset?: unknown; limit?: unknown } }[]) : []) {
				if (block?.type === "toolCall" && block.name === "read" && typeof block.id === "string" && samePath(block.arguments?.path, skill, view.cwd)) reads.set(block.id, block.arguments ?? {});
			}
			continue;
		}
		const custom = entry.type === "custom_message";
		if (!custom && message?.role !== "user" && message?.role !== "toolResult") continue;
		const add = (from: CopySource, known = false) => {
			const shown = projected.get(entry.id);
			const now = (shown ?? []).map((each) => textOf(each.content)).join("\n");
			const raw = textOf(custom ? entry.content : message?.content);
			const current = body !== null && (known || recognizable) && now.includes(body);
			if (from === "other" && !current) return;
			const state = current ? "current" : now !== "" && now === raw ? "older" : "gone";
			copies.push({ id: entry.id, from, state, tokens: tokensOf(now || raw), retained: shown !== undefined, edited: edited.has(entry.id) });
			active = true;
			told = false;
		};
		const record = recordOf(message);
		if (record) {
			if (record.skill !== skill.name) continue;
			managed = true;
			pinned = record.pinned;
			sha256 = record.sha256 ?? sha256;
			if (record.op === "unload") active = false;
			else if (record.body) add("load", true);
			else active = true;
			continue;
		}
		const restore = custom ? restoreOf(entry) : null;
		if (restore) {
			if (restore.restored.some((each) => each.skill === skill.name)) add("restore", true);
			if (restore.told.includes(skill.name)) told = true;
			continue;
		}
		const read = message?.role === "toolResult" && !message.isError ? reads.get(String(message.toolCallId)) : undefined;
		if (read) {
			const cut = (message?.details as { truncation?: { truncated?: unknown } } | undefined)?.truncation?.truncated === true;
			const whole = !cut && read.limit === undefined && (read.offset === undefined || read.offset === 1);
			if (whole || (recognizable && textOf(message?.content).includes(body as string))) add("read", true);
			else partial = true;
		} else if (message?.role === "user" && skill.filePath && /^<skill name="[^"\n]*" location="([^"\n]*)">/.exec(textOf(message.content))?.[1] === skill.filePath) add("invoked", true);
		else if (recognizable && projected.has(entry.id)) add("other");
	}
	// Whether a later edit is what removed a copy is known only once the whole branch is read.
	for (const copy of copies) copy.edited = edited.has(copy.id);
	const newest = copies.filter((copy) => copy.state !== "gone").pop();
	const status = !active ? "not loaded" : !newest ? "evicted" : newest.state === "current" ? "loaded" : "outdated";
	return { status, pinned: active && pinned, copies, sha256, partial, managed, told };
}

/** The tokens of a skill's text still in the context, current or not. */
const presentTokens = (history: SkillHistory) => history.copies.reduce((sum, copy) => sum + (copy.state === "gone" ? 0 : copy.tokens), 0);

export function pinnedBudget(contextWindow: number | null | undefined): number {
	return contextWindow && contextWindow > 0 ? Math.min(MAX_PINNED_TOKENS, Math.floor(contextWindow * MAX_PINNED_SHARE)) : MAX_PINNED_TOKENS;
}

const recordedNames = (view: SkillView) => new Set(view.branch.flatMap((entry) => recordOf(entry.message as Message | undefined)?.skill ?? []));

/**
 * The skill a name means. An explicit form is the skill itself, so it is never loaded twice; but one this branch already
 * recorded (`global:x`, until the project dropped its own `x`) keeps its name, or its pin could not be found or undone.
 */
function skillNamed(view: SkillView, catalog: readonly CatalogSkill[], name: string): CatalogSkill | undefined {
	const target = resolveSkill(catalog, name);
	return target && target.name !== name && recordedNames(view).has(name) ? { ...target, name, explicit: true, declaredName: target.declaredName ?? target.name } : target;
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
 * line for each skill that is gone and was not said to be. Null when nothing is missing, so an ordinary run adds nothing.
 */
export function planSkillRestore(view: SkillView, catalog: readonly CatalogSkill[], parse: ParseFrontmatter, contextWindow: number | null | undefined): SkillRestoreMessage | null {
	const restored: { skill: string; sha256: string; block: string }[] = [];
	const notes: { skill: string; text: string }[] = [];
	const lost: { skill: CatalogSkill; file: SkillFile; history: SkillHistory }[] = [];
	let left = pinnedBudget(contextWindow);
	const managed = [...managedSkills(view, catalog), ...vanishedSkills(view, catalog)];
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
	if (restored.length === 0 && notes.length === 0) return null;
	const content = [
		"[dev3] Skills after your context was cleaned up. This is not a request.",
		...notes.map((each) => `- ${each.text}`),
		...(restored.length ? ["Your pinned skills, put back in full:", ...restored.map((each) => each.block)] : []),
	].join("\n");
	return { customType: SKILL_RESTORE_TYPE, content, display: false, details: { restored: restored.map(({ skill, sha256 }) => ({ skill, sha256 })), told: notes.map((each) => each.skill) } };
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
	for (const skill of managedSkills(view, catalog)) {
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
	const how = { load: SKILL_LOAD_TOOL, restore: "restored by dev3 after a cleanup", read: "a read of its file", invoked: "the user's /skill command", other: "another message" };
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
	model?: { contextWindow?: number };
	sessionManager: { getBranch(): readonly unknown[]; buildSessionProjection(): { entries: readonly unknown[] } };
}

export interface SkillLifecycleOptions {
	/** The skills this turn's loader resolved, terminal-only ones already left out. */
	catalog: () => readonly CatalogSkill[];
	parse: ParseFrontmatter;
	cwd: string;
}

export interface SkillLifecycle {
	factory: ExtensionFactory;
	/** Entries holding a pinned skill's text, by id, with the skill's name: `context_edit` leaves them alone. */
	held: (ctx: ToolContext) => ReadonlyMap<string, string>;
}

export function skillLifecycle(options: SkillLifecycleOptions): SkillLifecycle {
	const { parse, cwd } = options;
	/** Results of this step pi has not stored yet: a second call in the same message must see the first. */
	let step: { toolCallId: string; name: string; text: string; record: SkillRecord }[] = [];
	/** A restore on its way into a running turn: not appended twice before pi delivers it. */
	let restoring = false;

	const viewOf = (ctx: ToolContext, projection = ctx.sessionManager.buildSessionProjection().entries): SkillView => {
		const branch = ctx.sessionManager.getBranch() as readonly SkillEntry[];
		const stored = new Set(branch.flatMap((entry) => (entry.message?.role === "toolResult" ? [String(entry.message.toolCallId)] : [])));
		const waiting = step.filter((each) => !stored.has(each.toolCallId)).map((each): ContextProjectedEntry => {
			const message = { role: "toolResult", toolName: each.name, toolCallId: each.toolCallId, content: [{ type: "text", text: each.text }], details: { skill: each.record } };
			return { sourceEntry: { id: `step:${each.toolCallId}`, type: "message", message }, messages: [message] };
		});
		return { branch: [...branch, ...waiting.map((each) => each.sourceEntry as SkillEntry)], projection: [...(projection as readonly ContextProjectedEntry[]), ...waiting], cwd };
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
	const restore = (ctx: ToolContext, projection?: readonly unknown[]) => planSkillRestore(viewOf(ctx, projection), options.catalog(), parse, ctx.model?.contextWindow);

	const load = (toolCallId: string, params: { name: string; pin?: boolean }, ctx: ToolContext) => {
		const view = viewOf(ctx);
		const skill = find(view, params.name);
		const file = readSkillFile(skill, parse);
		if ("refused" in file) throw new Error(`${skill.name} was not loaded: ${file.refused}.`);
		const history = skillHistory(view, skill, file);
		const budget = pinnedBudget(ctx.model?.contextWindow);
		let pinned = params.pin ?? history.pinned;
		let pinNote = "";
		if (pinned) {
			const others = managedSkills(view, options.catalog()).filter((each) => each.name !== skill.name).reduce((sum, each) => {
				const other = readSkillFile(each, parse);
				return "refused" in other || !skillHistory(view, each, other).pinned ? sum : sum + other.tokens;
			}, 0);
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
			...(pins ? [`Pinned: ~${pins} of ~${pinnedBudget(ctx.model?.contextWindow)} tokens.`] : []),
			"Token counts are estimates, about 4 characters each.",
		].join("\n");
	};

	const factory: ExtensionFactory = (pi) => {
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
			promptGuidelines: [`Load a skill from <available_skills> with ${SKILL_LOAD_TOOL} rather than read, and ${SKILL_UNLOAD_TOOL} it when its work is done. A summary or a receipt that names a skill is not its text: ${SKILL_STATUS_TOOL} says what you really hold.`],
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
				"Stop following a skill and unpin it. Nothing is erased at once, since that would re-send the conversation: its text stays, and counts, until your next context_edit or context_fold that starts before it, or a summary of the conversation, takes it out. Loading it again before that adds no second copy.",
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
			description: "Show which skills your context really holds: loaded, outdated (the file changed), evicted (a cleanup took the text) or not loaded, with pins and rough token counts.",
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
	return { factory, held };
}
