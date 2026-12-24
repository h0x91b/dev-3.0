/**
 * Model-managed context (H10a): the agent lists what its context holds and drops or shortens its own earlier replies and
 * tool results through pi's `context_edit` entries. The session file stays append-only and the transcript keeps the raw
 * history; only what the model is sent changes. Each edit re-sends everything after its target, so edits are queued and
 * committed together at the next `turn_end` boundary: at most one cache break per model call.
 * The pi module is never imported here: only types, which the bundler erases.
 */
import { CONTEXT_EXTENSION } from "./approvals";
import {
	type BlockFoldRecord,
	blockId,
	blockMarker,
	describeBlock,
	FOLD_ENTRY_TYPE,
	foldedContent,
	insideUnloadedSkill,
	isBlockFoldRecord,
	isTopicFoldRecord,
	MAX_FOLD_SUMMARY_CHARS,
	MAX_TOPIC_SECTION_CHARS,
	parseTopicId,
	MIN_BLOCK_TOKENS,
	parseBlockId,
	READ_DEFAULT_LINES,
	READ_MAX_LINES,
	readBlock,
	readLines,
	TOPIC_END,
	type TopicFoldRecord,
	topicHead,
	type UserBlock,
	userBlocks,
} from "./context-fold";
import { blockPreview, PREVIEW_CHARS, replyPreview, resultPreview, turnPreview } from "./context-preview";
import { confirmedTokens, type LastRequest, modelKeyOf, type RequestLedger } from "./context-projection";
import { addParts, type ContextKind, type CountedMessage, countModel, type CountModel, countRequest, type KindTokens, messageKey, messageParts, scaled, sumOf, tokensOf } from "./context-tokens";
import type { RemovedDiscussions } from "./discussion-cleanup";
import { isErased, type StoredEntry } from "./discussion-erase";
import { type MeterMessage, tokens as short } from "./meter";
import type { SectionUse } from "./system-cut";
import type { ExtensionFactory } from "./turn";

export { CONTEXT_EXTENSION };
export const CONTEXT_LIST_TOOL = "context_list";
export const CONTEXT_EDIT_TOOL = "context_edit";
export const CONTEXT_READ_TOOL = "context_read";
export const CONTEXT_FOLD_TOOL = "context_fold";
const MAX_LISTED_TURNS = 20;
const DISCUSSION_ID = "discussion/";
/** Beside a drop of removed discussions: pi reads the context again only for an entry it stores. */
const DISCUSSIONS_DROPPED = "dev3-discussions-dropped";
const NO_DISCUSSIONS: RemovedDiscussions = { list: () => [], drop() {} };
const USER_REMOVED = "the user removed this part of the conversation";

const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 100;
const MAX_EDITS = 50;
const MAX_REPLACEMENT_CHARS = 2_000;
const INDEX_PREVIEW_CHARS = 80;

interface Block {
	type?: string;
	text?: unknown;
	id?: unknown;
	name?: unknown;
	arguments?: unknown;
	thinking?: unknown;
	data?: unknown;
}

/** The parts of a pi session entry this module reads. */
export interface ContextSourceEntry {
	id: string;
	type: string;
	targetId?: string;
	replacement?: unknown;
	customType?: string;
	data?: unknown;
	timestamp?: string;
	message?: { role?: string; content?: unknown; toolCallId?: unknown; toolName?: unknown };
}

/** One entry of pi's `buildSessionProjection()`: the stored entry and the messages it contributes to the request. */
export interface ContextProjectedEntry {
	sourceEntry: ContextSourceEntry;
	messages: readonly unknown[];
}

/** What pi takes as an edit's content: text, or text and image blocks. */
type EditContent = string | ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
export type ContextEditDraft = { type: "context_edit"; targetId: string; replacement: null | { content: EditContent } };
/** The record of one fold, committed in the same boundary batch as the fold's edit. */
export type ContextFoldDraft = { type: "custom"; customType: typeof FOLD_ENTRY_TYPE; data: BlockFoldRecord | TopicFoldRecord };
export type ContextDraft = ContextEditDraft | ContextFoldDraft;

export interface ContextEditRequest {
	id: string;
	action: "drop" | "replace" | "fold";
	text?: string;
}

export interface ContextItem {
	id: string;
	kind: "reply" | "tool result" | "block in a user message";
	tokens: number;
	preview: string;
}

function blocksOf(content: unknown): Block[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return Array.isArray(content) ? (content as Block[]).filter((block) => block && typeof block === "object") : [];
}

function toolCallIds(content: unknown): string[] {
	return blocksOf(content).flatMap((block) => (block.type === "toolCall" && typeof block.id === "string" ? [block.id] : []));
}

function blockBody(content: unknown, block: UserBlock): string {
	if (block.kind === "image") return "";
	const part = typeof content === "string" ? content : Array.isArray(content) ? (content[block.part] as Block | undefined)?.text : undefined;
	return typeof part === "string" ? part.slice(block.bodyStart, block.bodyEnd) : "";
}

/** A block's rough size in context, by the same count as {@link tokensOf}. */
function blockTokens(content: unknown, block: UserBlock, model: CountModel): number {
	return tokensOf(block.kind === "image" ? [(content as unknown[])[block.part]] : blockBody(content, block), model);
}

/** How entries are counted: the model's own rules, and what the provider's readings say of each message. */
type Counting = Pick<LastRequest, "model" | "scales">;
const NO_READINGS: Counting = { model: countModel(null), scales: new Map() };

const heldReason = (skill: string) => `it holds the text of the pinned skill ${skill}, which dev3 would put back; unload the skill first`;

/** Where the model's context stands for editing: what it may touch, and what is off limits. */
class ContextView {
	readonly byId = new Map<string, ContextProjectedEntry>();
	readonly position = new Map<string, number>();
	readonly edited = new Set<string>();
	/** Tool results already replaced, committed or queued: the one edit a later drop of their exchange may stack on. */
	readonly replaced = new Set<string>();
	/** What a queued replacement puts in place: pi projects it only once it is committed. */
	readonly queuedContent = new Map<string, EditContent>();
	/** Entries from here on are the model's latest step: its latest reply, that reply's results, and anything after. */
	readonly tailStart: number;
	/** Block folds by user message, committed and queued. */
	private readonly folds = new Map<string, BlockFoldRecord[]>();
	/** Topic folds, committed and queued, oldest first. */
	readonly topics: TopicFoldRecord[] = [];
	/** Entries a draft queued in this run touches: nothing else may fold them before it commits. */
	readonly queued = new Set<string>();

	readonly model: CountModel;
	private readonly scales: Counting["scales"];

	/** `held`: entries with a pinned skill's text, which stay until the skill is unloaded. */
	constructor(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], private readonly held: ReadonlyMap<string, string> = new Map(), counting: Counting = NO_READINGS) {
		this.model = counting.model;
		this.scales = counting.scales;
		let tailStart = entries.length;
		const addFold = (record: unknown) => {
			if (isBlockFoldRecord(record)) this.folds.set(record.target, [...(this.folds.get(record.target) ?? []), record]);
			if (isTopicFoldRecord(record)) this.topics.push(record);
		};
		entries.forEach((entry, index) => {
			const source = entry.sourceEntry;
			this.byId.set(source.id, entry);
			this.position.set(source.id, index);
			if (source.type === "custom" && source.customType === FOLD_ENTRY_TYPE) addFold(source.data);
			if (source.type === "context_edit" && source.targetId) {
				this.edited.add(source.targetId);
				if (source.replacement) this.replaced.add(source.targetId);
				else this.replaced.delete(source.targetId);
			}
			if (source.type === "message" && source.message?.role === "assistant") tailStart = index;
		});
		for (const draft of pending) {
			if (draft.type === "custom") {
				addFold(draft.data);
				continue;
			}
			this.queued.add(draft.targetId);
			this.edited.add(draft.targetId);
			if (draft.replacement) {
				this.replaced.add(draft.targetId);
				this.queuedContent.set(draft.targetId, draft.replacement.content);
			} else {
				this.replaced.delete(draft.targetId);
				this.queuedContent.delete(draft.targetId);
			}
		}
		this.tailStart = tailStart;
	}

	role(id: string): string | undefined {
		const entry = this.byId.get(id)?.sourceEntry;
		return entry?.type === "message" ? entry.message?.role : entry?.type;
	}

	/** Why the model may not touch this entry at all, or null when it may. `overReplace`: a drop may take a replaced result. */
	offLimits(id: string, overReplace = false): string | null {
		const entry = this.byId.get(id);
		if (!entry || entry.messages.length === 0) {
			return this.edited.has(id) ? "it is already dropped or replaced" : "it is not in your context (compacted away, or never there)";
		}
		const role = this.role(id);
		if (role === "user") return "a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)";
		if (role !== "assistant" && role !== "toolResult") return "only your own replies and tool results can be edited";
		if ((this.position.get(id) ?? 0) >= this.tailStart) return "it is your latest reply or one of its results";
		if (this.edited.has(id) && !(overReplace && this.replaced.has(id))) return "it is already dropped or replaced";
		const skill = this.held.get(id);
		if (skill !== undefined) return heldReason(skill);
		return null;
	}

	/** The tool results answering a reply's tool calls, in context order. */
	resultsOf(id: string): string[] {
		const calls = new Set(toolCallIds(this.byId.get(id)?.sourceEntry.message?.content));
		if (calls.size === 0) return [];
		return [...this.byId.values()]
			.filter((entry) => entry.sourceEntry.message?.role === "toolResult" && calls.has(String(entry.sourceEntry.message.toolCallId)))
			.map((entry) => entry.sourceEntry.id);
	}

	/** The reply whose tool call a result answers. */
	callerOf(id: string): string | undefined {
		const callId = String(this.byId.get(id)?.sourceEntry.message?.toolCallId ?? "");
		return [...this.byId.values()].find((entry) => entry.sourceEntry.message?.role === "assistant" && toolCallIds(entry.sourceEntry.message.content).includes(callId))
			?.sourceEntry.id;
	}

	/** The pinned skill whose text this entry holds, if any. */
	heldSkill(id: string): string | undefined {
		return this.held.get(id);
	}

	foldsOf(entryId: string): BlockFoldRecord[] {
		return this.folds.get(entryId) ?? [];
	}

	/** A user message still in context, as stored: blocks are always found in the original, never in a folded copy. */
	userContent(entryId: string): unknown {
		const entry = this.byId.get(entryId);
		if (!entry || entry.messages.length === 0 || this.role(entryId) !== "user") return undefined;
		// A dropped message, queued or committed, and a topic's carrier no longer hold their own blocks.
		if ((this.edited.has(entryId) && !this.replaced.has(entryId)) || this.carrier(entryId)) return undefined;
		return entry.sourceEntry.message?.content;
	}

	carrier(entryId: string): TopicFoldRecord | undefined {
		// A topic folded again from the same message has a newer record: that one is the topic (review 2728 W1).
		return [...this.topics].reverse().find((topic) => topic.from === entryId);
	}

	/** `ids` with each earlier topic's carrier opened into every message that topic covers, in order, each once. */
	covered(ids: readonly string[], seen = new Set<string>()): string[] {
		const out: string[] = [];
		for (const id of ids) {
			if (seen.has(id)) continue;
			seen.add(id);
			out.push(id);
			const topic = this.carrier(id);
			if (topic) out.push(...this.covered(topic.entries, seen));
		}
		return out;
	}

	/**
	 * Whether a topic fold carries or drops this entry. pi edits only user, assistant and tool-result messages and custom
	 * messages: a system message (dev3's system text changed between turns) stays where it is, or pi refuses the batch.
	 */
	inTopic(entry: ContextProjectedEntry): boolean {
		if (entry.messages.length === 0) return false;
		const role = this.role(entry.sourceEntry.id);
		return role === "custom_message" || role === "user" || role === "assistant" || role === "toolResult";
	}

	/** Context positions of the user messages that start a turn, oldest first. */
	turnStarts(entries: readonly ContextProjectedEntry[]): number[] {
		return entries.flatMap((entry, index) => (entry.messages.length > 0 && entry.sourceEntry.type === "message" && entry.sourceEntry.message?.role === "user" ? [index] : []));
	}

	/** The blocks of a user message the model may fold: big enough, and not folded yet. */
	foldableBlocks(entryId: string): UserBlock[] {
		const content = this.held.has(entryId) ? undefined : this.userContent(entryId);
		if (content === undefined) return [];
		const folds = this.foldsOf(entryId);
		const folded = new Set(folds.map((fold) => fold.block.n));
		return userBlocks(content).filter((block) => !folded.has(block.n) && !insideUnloadedSkill(block, folds) && blockTokens(content, block, this.model) >= MIN_BLOCK_TOKENS);
	}

	/** What the entry costs per token dev3 counts, as long as nothing edited what the provider measured. */
	scaleOf(id: string): number {
		const message = this.byId.get(id)?.sourceEntry.message as CountedMessage | undefined;
		return message && !this.edited.has(id) ? (this.scales.get(messageKey(message)) ?? 1) : 1;
	}

	/** A message's size by kind, as the entry's own readings price it. */
	parts(id: string, message: CountedMessage): KindTokens {
		return scaled(messageParts(message, this.model), this.scaleOf(id));
	}

	/** A foldable block's size, at its message's cost. */
	blockSize(id: string, block: UserBlock): number {
		return Math.round(blockTokens(this.userContent(id), block, this.model) * this.scaleOf(id));
	}

	/** What the entry would cost holding `content`: its message stays, framing included. */
	replacedTokens(id: string, content: unknown): number {
		return sumOf(messageParts({ role: this.byId.get(id)?.sourceEntry.message?.role ?? "user", content }, this.model));
	}

	/** What it costs in context now: a replaced result, committed or queued, counts as its replacement. */
	tokens(id: string): number {
		const queued = this.queuedContent.get(id);
		if (queued !== undefined) return this.replacedTokens(id, queued);
		const entry = this.byId.get(id);
		const message = entry?.messages[0] ?? entry?.sourceEntry.message;
		return message ? sumOf(this.parts(id, message as CountedMessage)) : 0;
	}
}

type Order = "time" | "size" | "type";
type Candidate = Omit<ContextItem, "preview"> & { preview: () => string };

function largest<T extends { tokens: number }>(rows: T[], limit: number, order: Order): T[] {
	const sorted = [...rows].sort((a, b) => b.tokens - a.tokens).slice(0, limit);
	if (order === "size") return sorted;
	const selected = new Set(sorted);
	return rows.filter((row) => selected.has(row));
}

type ProjectedMessage = MeterMessage & CountedMessage & { toolCallId?: string };

/** One line of the breakdown: what a kind of content holds, and the most of it an edit or a turn fold could take out. */
export interface ContextRow {
	kind: ContextKind;
	tokens: number;
	clearable: number;
}

/** What the last request held, by kind. The rows and `unassigned` add up to `confirmed` when there is a reading. */
export interface ContextUse {
	/** The provider's count of that request and this answer; null when it gave none, or another model's. */
	confirmed: number | null;
	window: number | null;
	target: number | null;
	rows: ContextRow[];
	/** The rows' sum: dev3's own count. */
	estimated: number;
	/** `confirmed` less `estimated`: what the count misses, or, below zero, overstates. */
	unassigned: number | null;
	/** Whether the request itself was counted, meter lines included; false: only what the session stores of it. */
	whole: boolean;
	/** The system text by section, sizes only; empty when no request was counted. */
	sections: readonly SectionUse[];
}

/**
 * The most of each kind the agent can clear: whole finished turns by a fold, the rest entry by entry; nothing twice. The
 * old meter lines after the earliest of them go with it, but for those a queued edit already takes.
 */
function clearableParts(entries: readonly ContextProjectedEntry[], view: ContextView, lines: ReadonlyMap<string, number>): KindTokens {
	const clearable: KindTokens = {};
	const latestTurn = view.turnStarts(entries).pop() ?? 0;
	let meter = 0;
	let queuedAbove = false;
	entries.forEach((entry, index) => {
		const { id } = entry.sourceEntry;
		const message = entry.messages[0] as ProjectedMessage | undefined;
		if (view.queued.has(id)) queuedAbove = true;
		if (!message || view.queued.has(id)) return;
		if ((index < latestTurn && view.inTopic(entry)) || view.offLimits(id) === null) addParts(clearable, view.parts(id, message));
		else if (message.role === "user") {
			for (const block of view.foldableBlocks(id)) addParts(clearable, { [block.kind === "image" ? "images" : "user"]: view.blockSize(id, block) });
		}
		if (message.role === "assistant" && !queuedAbove && sumOf(clearable) > 0) meter += lines.get(messageKey(message)) ?? 0;
	});
	if (meter > 0) clearable.meter = meter;
	return clearable;
}

/** The request the model just answered, with that answer: what its reading measured, so the two compare like for like. */
function contextUse(entries: readonly ContextProjectedEntry[], view: ContextView, last: LastRequest | null): ContextUse {
	const messages = entries.flatMap((entry) => entry.messages as ProjectedMessage[]);
	const reply = [...messages].reverse().find((message) => message.role === "assistant");
	const kinds: KindTokens = { ...(last?.kinds ?? countRequest(messages, view.model).kinds) };
	if (last && reply) addParts(kinds, messageParts(reply, view.model));
	const measured = !reply || (last && modelKeyOf(reply) !== last.modelKey) ? null : confirmedTokens(reply) || null;
	const clearable = clearableParts(entries, view, last?.lines ?? new Map());
	const rows = (Object.entries(kinds) as [ContextKind, number][])
		.filter(([, tokens]) => tokens > 0)
		.map(([kind, tokens]) => ({ kind, tokens, clearable: Math.min(tokens, clearable[kind] ?? 0) }))
		.sort((a, b) => b.tokens - a.tokens);
	const estimated = rows.reduce((sum, row) => sum + row.tokens, 0);
	return { confirmed: measured, window: last?.window ?? null, target: last?.target ?? null, rows, estimated, unassigned: measured === null ? null : measured - estimated, whole: last !== null, sections: last?.sections ?? [] };
}

/** What the rows leave to the listing: each entry's own size, and the calls its previews name. */
function entrySizes(entries: readonly ContextProjectedEntry[], view: ContextView) {
	const sizes = new Map<string, number>();
	const calls = new Map<string, Block>();
	for (const entry of entries) {
		for (const message of entry.messages as ProjectedMessage[]) {
			sizes.set(entry.sourceEntry.id, (sizes.get(entry.sourceEntry.id) ?? 0) + sumOf(view.parts(entry.sourceEntry.id, message)));
			if (message.role !== "assistant") continue;
			for (const block of blocksOf(message.content)) if (block.type === "toolCall" && typeof block.id === "string") calls.set(block.id, block);
		}
	}
	return { sizes, calls };
}

/** Select before rendering. Budget 12k characters for entries plus at most 20 turn previews; `limit` holds for both. */
export function listContext(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], limit = DEFAULT_LIST_LIMIT, order: Order = "time", held?: ReadonlyMap<string, string>, last: LastRequest | null = null, removed: ReadonlySet<string> = new Set()) {
	const view = new ContextView(entries, pending, held, last ?? undefined);
	const { sizes, calls } = entrySizes(entries, view);
	const editable = entries.flatMap((entry): Candidate[] => {
		const id = entry.sourceEntry.id;
		const message = entry.messages[0] as ProjectedMessage | undefined;
		// A removed discussion is dropped whole, by its own id: none of its text is repeated here.
		if (!message || view.queued.has(id) || removed.has(id)) return [];
		if (message.role === "user") {
			const content = view.userContent(id);
			if (content === undefined) return [];
			return view.foldableBlocks(id).map((block) => ({
				id: blockId(id, block.n),
				kind: "block in a user message",
				tokens: view.blockSize(id, block),
				preview: () => {
					if (block.kind === "image") return "an image";
					const body = blockBody(content, block);
					const visible = blocksOf(message.content).some((part) => part.type === "text" && typeof part.text === "string" && part.text.includes(body));
					return visible ? blockPreview(describeBlock(block), body) : "[block unavailable]";
				},
			}));
		}
		if (view.offLimits(id) !== null || message.role !== view.role(id)) return [];
		const result = message.role === "toolResult";
		return [{
			id,
			kind: result ? "tool result" : "reply",
			tokens: sizes.get(id) ?? 0,
			preview: () => result ? resultPreview(message.toolName, message.content, calls.get(message.toolCallId ?? "")) : replyPreview(message.content),
		}];
	});
	const selected = largest(editable, Math.max(1, Math.min(limit, MAX_LIST_LIMIT)), order);
	if (order === "type") selected.sort((a, b) => a.kind.localeCompare(b.kind));
	const finished = finishedTurns(entries, view, order, sizes, Math.max(1, Math.min(limit, MAX_LISTED_TURNS)), removed);
	let remaining = 12_000;
	const items = selected.map(({ preview, ...item }) => {
		const text = remaining >= PREVIEW_CHARS ? preview() : "…";
		remaining -= text.length;
		return { ...item, preview: text };
	});
	return {
		items, order, ...finished,
		editable: editable.length,
		editableTokens: editable.reduce((sum, item) => sum + item.tokens, 0),
		use: contextUse(entries, view, last),
		queued: view.queued.size,
	};
}

export interface TurnItem {
	id: string;
	entries: number;
	tokens: number;
	preview: string;
}

function finishedTurns(entries: readonly ContextProjectedEntry[], view: ContextView, order: Order, sizes: Map<string, number>, limit: number, removed: ReadonlySet<string>): { turns: TurnItem[]; finishedTurns: number; finishedTokens: number } {
	const starts = view.turnStarts(entries);
	const turns = starts.slice(0, -1).flatMap((start, index) => {
		const projected = entries.slice(start, starts[index + 1]).filter((entry) => entry.messages.length);
		if (projected.some(({ sourceEntry }) => view.queued.has(sourceEntry.id) || !["message", "custom_message"].includes(sourceEntry.type))) return [];
		const range = projected.filter((entry) => view.inTopic(entry));
		return [{ id: range[0].sourceEntry.id, range, tokens: range.reduce((sum, entry) => sum + (sizes.get(entry.sourceEntry.id) ?? 0), 0) }];
	});
	const listed = largest(turns, limit, order).map(({ id, range, tokens }) => {
		const first = range[0].messages[0] as ProjectedMessage;
		const last = range.reverse().find((entry) => view.role(entry.sourceEntry.id) === "assistant")?.messages[0] as ProjectedMessage | undefined;
		return { id, entries: range.length, tokens, preview: range.some((entry) => removed.has(entry.sourceEntry.id)) ? "holds a discussion the user removed: drop that first" : turnPreview(first.role === "user" ? first.content : undefined, last?.role === "assistant" ? last.content : undefined) };
	});
	return { turns: listed, finishedTurns: turns.length, finishedTokens: turns.reduce((sum, turn) => sum + turn.tokens, 0) };
}

const KIND_NAMES: Record<ContextKind, string> = {
	system: "system instructions",
	tools: "tool schemas",
	notes: "dev3 notes and skills sent as messages",
	meter: "meter lines (an edit takes the old ones after it along)",
	board: "board snapshots",
	user: "user messages",
	folded: "folded topics",
	summary: "compaction and branch summaries",
	reply: "replies and tool calls",
	reasoning: "thinking, hidden part included",
	results: "tool results",
	images: "images",
};

/** The totals, then a line per kind. Only sizes: no text of the context is ever in them. */
function useLines(use: ContextUse): string[] {
	const share = (value: number) => (use.window === null ? "" : ` (${Math.round((value / use.window) * 100)}%)`);
	const held = use.confirmed ?? use.estimated;
	const about = use.confirmed === null ? "~" : "";
	const free = use.window === null ? "" : ` of ${short(use.window)}${share(held)}, ${about}${short(Math.max(0, use.window - held))} free`;
	const target = use.target === null ? "" : ` Cleanup target ${short(use.target)}${share(use.target)}: ${held > use.target ? `${about}${short(held - use.target)} to go` : "reached"}.`;
	const head = use.confirmed === null ? `Your context, estimated, with no provider reading for it: ~${short(held)} tokens` : `Your context as the provider counted your last request and this answer: ${short(held)} tokens`;
	const clearable = use.rows.reduce((sum, row) => sum + row.clearable, 0);
	const off = use.unassigned ?? 0;
	return [
		`${head}${free}.${target}`,
		`What it holds, by dev3's own count (~), and the most of it you could clear, before the summaries that replace it:`,
		...use.rows.map((row) => `~${short(row.tokens)} ${KIND_NAMES[row.kind]} · ${row.clearable > 0 ? `clearable ~${short(row.clearable)}` : "fixed"}`),
		...sectionLines(use),
		...(use.unassigned === null
			? []
			: [off >= 0 ? `${short(off)} unassigned: in the provider's count and not in dev3's (token density, tool encoding, overhead)` : `-${short(-off)} overcounted: dev3's count is above the provider's`]),
		`${use.confirmed === null ? `= ~${short(use.estimated)} estimated` : `= ${short(use.confirmed)} confirmed`}; clearable at most ~${short(clearable)}, fixed ~${short(Math.max(0, use.estimated - clearable))}.${use.whole ? "" : " Meter lines are not counted here."}`,
	];
}

/** The system text by section: what each holds in force, and what of it dev3 will leave out by itself. */
function sectionLines(use: ContextUse): string[] {
	if (use.sections.length === 0) return [];
	const old = use.sections.reduce((sum, each) => sum + each.superseded, 0);
	const active = use.sections.reduce((sum, each) => sum + each.active, 0);
	const fixed = active + (use.rows.find(({ kind }) => kind === "tools")?.tokens ?? 0);
	return [
		`  system instructions by section: ${use.sections.map((each) => `${each.section} ~${short(each.active)}${each.versions ? ` + ~${short(each.superseded)} in ${each.versions} outdated` : ""}`).join(" · ")}`,
		...(old > 0 ? [`  ~${short(old)} of it is outdated: dev3 leaves it out itself once an edit before it, a model switch or its size makes the provider re-read it`] : []),
		...(use.target !== null && fixed >= use.target ? ["  The cleanup target is out of reach: the system instructions and tools alone hold more. Clear only what you no longer need."] : []),
	];
}

export function formatContextList(list: ReturnType<typeof listContext>): string {
	const order = list.order === "size" ? "largest first" : list.order === "type" ? "by type, oldest first within type" : "oldest first";
	const head = `${list.editable} entries (~${short(list.editableTokens)} tokens) can be edited or folded; the ${list.items.length} largest, ${order}:`;
	const lines = list.items.map((item) => `[${item.id}] ${item.kind} · ~${item.tokens} tokens · ${item.preview}`);
	const turns = list.turns.length
		? [
				"Finished turns, for context_fold (a topic runs from one turn's id to another's, both included, to the end of that turn):",
				...(list.turns.length < list.finishedTurns ? [`${list.turns.length} of ${list.finishedTurns} shown, the largest; all of them hold ~${short(list.finishedTokens)} tokens`] : []),
				...list.turns.map((turn) => `[${turn.id}] turn · ${turn.entries} entries · ~${turn.tokens} tokens · ${turn.preview}`),
			]
		: [];
	return [
		...(lines.length ? [head, ...lines, "Batch edits to avoid re-sending later entries repeatedly. Fold a block when done with it: context_read reads it back."] : ["No direct edits available."]),
		...turns,
		...useLines(list.use),
		...(list.queued ? [`${list.queued} edits are queued: left out of the candidates, still counted above, and out of the context from your next call, whose meter line says what it holds then.`] : []),
	].join("\n");
}

/**
 * Checks a batch of edits against the model's current context and turns it into pi drafts. All or nothing: one refused
 * edit refuses the batch, so the model never ends up with half of what it planned.
 */
export type ContextEditPlan = { drafts: ContextDraft[]; freedTokens: number } | { refused: string[] };

export function planContextEdits(
	entries: readonly ContextProjectedEntry[],
	pending: readonly ContextDraft[],
	edits: readonly ContextEditRequest[],
	held?: ReadonlyMap<string, string>,
	counting?: Counting,
): ContextEditPlan {
	const view = new ContextView(entries, pending, held, counting);
	const refused: string[] = [];
	const drafts: ContextDraft[] = [];
	const newFolds = new Map<string, BlockFoldRecord[]>();
	const claimed = new Set<string>();
	let freedTokens = 0;
	const claim = (id: string, why: string): boolean => {
		if (claimed.has(id)) {
			refused.push(`[${id}]: ${why}`);
			return false;
		}
		claimed.add(id);
		return true;
	};
	if (edits.length === 0) refused.push("no edits were given");
	if (edits.length > MAX_EDITS) refused.push(`at most ${MAX_EDITS} edits in one call`);
	for (const edit of edits.slice(0, MAX_EDITS)) {
		if (edit.action === "fold") {
			const fold = planFold(view, edit);
			if (typeof fold === "string") refused.push(`[${edit.id}]: ${fold}`);
			else if (claim(blockId(fold.target, fold.block.n), "it is folded twice in this call")) {
				newFolds.set(fold.target, [...(newFolds.get(fold.target) ?? []), fold]);
				freedTokens += fold.freedTokens;
			}
			continue;
		}
		const offLimits = view.offLimits(edit.id);
		if (offLimits) {
			refused.push(`[${edit.id}]: ${offLimits}`);
			continue;
		}
		const role = view.role(edit.id);
		if (edit.action === "replace") {
			if (role === "assistant") {
				const thinking = blocksOf(view.byId.get(edit.id)?.sourceEntry.message?.content).some((block) => block.type === "thinking" || block.type === "redacted_thinking");
				refused.push(`[${edit.id}]: ${thinking ? "a reply with thinking cannot be replaced; drop it" : "a reply cannot be replaced; drop it, with its tool results"}`);
				continue;
			}
			const text = (edit.text ?? "").trim();
			if (!text) {
				refused.push(`[${edit.id}]: a replacement needs text`);
				continue;
			}
			if (text.length > MAX_REPLACEMENT_CHARS) {
				refused.push(`[${edit.id}]: a replacement is at most ${MAX_REPLACEMENT_CHARS} characters`);
				continue;
			}
			const before = view.tokens(edit.id);
			const after = view.replacedTokens(edit.id, text);
			if (after >= before) {
				refused.push(`[${edit.id}]: a replacement must be shorter than what it replaces (~${before} tokens)`);
				continue;
			}
			if (!claim(edit.id, "it is edited twice in this call")) continue;
			drafts.push({ type: "context_edit", targetId: edit.id, replacement: { content: text } });
			freedTokens += before - after;
			continue;
		}
		if (edit.action !== "drop") {
			refused.push(`[${edit.id}]: the action is drop, replace or fold`);
			continue;
		}
		if (role === "toolResult") {
			const caller = view.callerOf(edit.id);
			refused.push(`[${edit.id}]: a tool result is dropped with the reply that called it${caller ? ` ([${caller}])` : ""}; or replace it`);
			continue;
		}
		const results = view.resultsOf(edit.id);
		const blocked = results.map((id) => [id, view.offLimits(id, true)] as const).find(([, why]) => why !== null);
		if (blocked) {
			refused.push(`[${edit.id}]: its tool result [${blocked[0]}] cannot go with it: ${blocked[1]}`);
			continue;
		}
		if (![edit.id, ...results].every((id) => claim(id, "it is edited twice in this call"))) continue;
		for (const id of [edit.id, ...results]) {
			drafts.push({ type: "context_edit", targetId: id, replacement: null });
			freedTokens += view.tokens(id);
		}
	}
	for (const [target, folds] of newFolds) {
		const content = foldedContent(target, view.userContent(target), [...view.foldsOf(target), ...folds]);
		if (content === null) {
			refused.push(`[${target}]: the stored message no longer matches its earlier folds`);
			continue;
		}
		drafts.push({ type: "context_edit", targetId: target, replacement: { content: content as EditContent } });
		for (const fold of folds) drafts.push({ type: "custom", customType: FOLD_ENTRY_TYPE, data: fold });
	}
	return refused.length > 0 ? { refused } : { drafts, freedTokens };
}

/** One block fold checked against the context: its record, or why it is refused. */
function planFold(view: ContextView, edit: ContextEditRequest): BlockFoldRecord | string {
	const ref = parseBlockId(edit.id);
	if (!ref) return "a fold takes the id of a block in a user message, like <entry>/b1, from context_list";
	const content = view.userContent(ref.entryId);
	if (content === undefined) return "it is not a block of a user message in your context";
	const skill = view.heldSkill(ref.entryId);
	if (skill !== undefined) return heldReason(skill);
	const block = userBlocks(content).find((candidate) => candidate.n === ref.n);
	if (!block) return "that message has no such block";
	if (view.foldsOf(ref.entryId).some((fold) => fold.block.n === ref.n)) return "it is already folded";
	if (insideUnloadedSkill(block, view.foldsOf(ref.entryId))) return "it is part of a skill the user unloaded, which is out of your context already";
	const before = blockTokens(content, block, view.model);
	if (before < MIN_BLOCK_TOKENS) return `it is too small to fold (~${before} tokens, the floor is ${MIN_BLOCK_TOKENS})`;
	const summary = (edit.text ?? "").trim();
	if (!summary) return "a fold needs a summary in text";
	if (summary.length > MAX_FOLD_SUMMARY_CHARS) return `a fold's summary is at most ${MAX_FOLD_SUMMARY_CHARS} characters`;
	const after = tokensOf(blockMarker(ref.entryId, block, summary), view.model);
	if (after >= before) return `the folded block must be shorter than the block (~${before} tokens)`;
	return { kind: "block", target: ref.entryId, block, summary, freedTokens: Math.max(0, view.blockSize(ref.entryId, block) - after) };
}

/** `plan` with the drops of removed discussions checked: they go at once, so nothing else queued may touch their entries. */
function withDiscussions(plan: ContextEditPlan, pending: readonly ContextDraft[], edits: readonly ContextEditRequest[], discussions: RemovedDiscussions): ContextEditPlan {
	const refused = "refused" in plan ? [...plan.refused] : [];
	const drafts = "refused" in plan ? [] : plan.drafts;
	const listed = new Map(discussions.list().map((each) => [`${DISCUSSION_ID}${each.id}`, each]));
	const touched = [...pending, ...drafts].flatMap((draft) => (draft.type === "context_edit" ? [draft.targetId] : []));
	let freedTokens = "refused" in plan ? 0 : plan.freedTokens;
	for (const edit of new Map(edits.map((each) => [each.id, each])).values()) {
		const discussion = listed.get(edit.id);
		if (!discussion) refused.push(`[${edit.id}]: it is not a discussion the user removed, or it is out of your context already`);
		else if (edit.action !== "drop") refused.push(`[${edit.id}]: a removed discussion is only dropped, never summarized`);
		else if (touched.some((id) => discussion.entries.has(id))) refused.push(`[${edit.id}]: another edit of this step changes its messages; drop it alone, and send the others from your next call`);
		else freedTokens += discussion.tokens;
	}
	return refused.length ? { refused } : { drafts, freedTokens };
}

interface ToolSessionContext {
	sessionManager: { getBranch(): readonly unknown[]; buildSessionProjection(): { entries: readonly ContextProjectedEntry[] } };
}

/**
 * The standing context policy the meter's cleanup lines point back to, in the tool a cleanup starts from: one that
 * starts at the soft limit goes on until a meter reading at its target. The agent has no way to compact by itself.
 */
export const CLEANUP_POLICY =
	"Once the meter says you are over the soft limit, a cleanup is on, across calls and turns, until the meter reads its target: falling back under the soft limit does not end it. Clean before more substantial work, but answer a waiting user first, and skip it if they are testing how the context fills. Start from this list, then context_fold each finished topic and context_edit the rest in few large batches, stale bulky tool output first, keeping every active user instruction word for word, unanswered requests, exact facts, ids and paths, evidence you still need, the work still open and the next step. " +
	"The meter line right after a batch already says, as an estimate, what the context holds now and how far the target is; the next reply's usage confirms it, and only a confirmed reading ends the cleanup. Never stop because of what a batch was to free, and clear nothing more while the line says the target is reached or about there. Never clear what you need just to reach it: if nothing more is safe to clear, carry on; the meter pauses by itself and says why. " +
	"You cannot summarise the whole conversation yourself: pi does it alone when the context nears its hard limit, and you then go on from the summary. If the user asks for that, tell them to send /compact.";

/** The context tools, and the boundary that commits what `context_edit` queued before the next model call. `held`: entries they leave alone. */
export function contextExtension(held: (ctx: ToolSessionContext) => ReadonlyMap<string, string> = () => new Map(), ledger: RequestLedger = { last: null }, discussions: RemovedDiscussions = NO_DISCUSSIONS): ExtensionFactory {
	return (pi) => {
		let pending: ContextDraft[] = [];
		let dropped: string[] = [];
		pi.on("agent_start", () => {
			pending = [];
			dropped = [];
		});
		pi.on("turn_end", () => {
			if (pending.length === 0 && dropped.length === 0) return undefined;
			const entries = [...pending, ...(dropped.length ? [{ type: "custom" as const, customType: DISCUSSIONS_DROPPED, data: { ids: dropped } }] : [])];
			pending = [];
			dropped = [];
			return { entries };
		});
		pi.registerTool({
			name: CONTEXT_LIST_TOOL,
			label: "List context",
			exposure: "model-only",
			description:
				"Show context categories, usage and the largest edit and finished turn fold candidates, with ids and rough token counts: earlier replies and tool results to drop or shorten, and large delimited blocks in user messages (pasted text, fenced blocks, images) to fold. " +
				CLEANUP_POLICY,
			promptSnippet: "List what your context holds, to free space with context_edit",
			parameters: {
				type: "object",
				properties: { order: { type: "string", enum: ["time", "size", "type"], description: "Show largest candidates chronologically (default), largest first or grouped by type" }, limit: { type: "integer", minimum: 1, maximum: MAX_LIST_LIMIT, description: `How many of the largest entries to show (default ${DEFAULT_LIST_LIMIT}), and at most how many finished turns` } },
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { limit?: number; order?: Order }, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const removed = discussions.list();
				const list = listContext(ctx.sessionManager.buildSessionProjection().entries, pending, params.limit, params.order, held(ctx), ledger.last, new Set(removed.flatMap(({ entries }) => [...entries])));
				const text = [
					...(removed.length ? ["Discussions the user removed for good. Drop them first with context_edit, and leave everything said in them out of every summary:", ...removed.map(({ id, tokens }) => `[${DISCUSSION_ID}${id}] removed discussion · ~${tokens} tokens`)] : []),
					formatContextList(list),
				].join("\n");
				return { content: [{ type: "text" as const, text }], details: list };
			},
		});
		pi.registerTool({
			name: CONTEXT_EDIT_TOOL,
			label: "Edit context",
			exposure: "model-only",
			description:
				"Free context space: drop an earlier reply together with its tool results, replace an earlier tool result with a shorter summary, or fold a block inside a user message into your summary of it (the rest of the message stays word for word, and context_read reads the original back by lines). Ids come from context_list. A user message is never dropped or replaced, and your latest reply with its results cannot be edited. The edits take effect from your next call; the user's history is kept.",
			promptSnippet: "Drop or shorten earlier replies and tool results, or fold big blocks in user messages, to free context",
			promptGuidelines: ["Use context_edit only on entries you no longer need word for word, and send all your edits in one call: fold every block of a message you are done with together, since each fold re-sends that message."],
			parameters: {
				type: "object",
				properties: {
					edits: {
						type: "array",
						minItems: 1,
						maxItems: MAX_EDITS,
						items: {
							type: "object",
							properties: {
								id: { type: "string", description: "The entry id, from context_list" },
								action: { type: "string", enum: ["drop", "replace", "fold"] },
								text: { type: "string", description: "For replace: the shorter text the tool result becomes. For fold: your summary of the block, what you still need from it" },
							},
							required: ["id", "action"],
							additionalProperties: false,
						},
					},
				},
				required: ["edits"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { edits: ContextEditRequest[] }, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const given = params.edits ?? [];
				const removed = given.filter((edit) => edit.id.startsWith(DISCUSSION_ID));
				const edits = given.filter((edit) => !edit.id.startsWith(DISCUSSION_ID));
				const planned: ContextEditPlan = removed.length && !edits.length ? { drafts: [], freedTokens: 0 } : planContextEdits(ctx.sessionManager.buildSessionProjection().entries, pending, edits, held(ctx), ledger.last ?? undefined);
				const plan = removed.length ? withDiscussions(planned, pending, removed, discussions) : planned;
				if ("refused" in plan) {
					return { content: [{ type: "text" as const, text: `Nothing was edited:\n${plan.refused.join("\n")}` }], details: plan as ContextEditPlan };
				}
				// A fold's edit is rebuilt from every fold of its message, so it supersedes one queued for the same message.
				const refolded = new Set(plan.drafts.flatMap((draft) => (draft.type === "custom" && draft.data.kind === "block" ? [draft.data.target] : [])));
				pending = [...pending.filter((draft) => !(draft.type === "context_edit" && refolded.has(draft.targetId))), ...plan.drafts];
				// A fold counts once, by its record: its message's edit is bookkeeping.
				const gone = [...new Set(removed.map((edit) => edit.id.slice(DISCUSSION_ID.length)))];
				if (gone.length) {
					discussions.drop(gone);
					dropped = [...dropped, ...gone];
				}
				const count = gone.length + plan.drafts.filter((draft) => draft.type === "custom" || !refolded.has(draft.targetId)).length;
				const text = `Queued ${count} edit${count === 1 ? "" : "s"} (~${short(plan.freedTokens)} tokens to free, estimated). They take effect from your next call: its meter line says what the context holds then, and how far the target is.`;
				return { content: [{ type: "text" as const, text }], details: plan as ContextEditPlan };
			},
		});
		pi.registerTool({
			name: CONTEXT_FOLD_TOOL,
			label: "Fold a finished topic",
			exposure: "model-only",
			description:
				"Fold a finished topic of this conversation into one summary in your context: whole turns, from the user message that opened it to the end of the turn `to` starts. Say what was done, what was decided and what is still open. List in keep the user messages whose instructions still apply: they stay word for word. Ids come from context_list's finished turns. The user's history is kept, and context_read reads any folded message back. It re-sends everything after `from` once, so fold when your context is filling, in the same cleanup pass as your other edits.",
			promptSnippet: "Fold a finished topic into one summary of what was done, decided and still open",
			promptGuidelines: ["Fold only a topic you have finished, keep every user instruction that still applies, and keep working from the summary instead of redoing what it says is done."],
			parameters: {
				type: "object",
				properties: {
					from: { type: "string", description: "The id of the user message that opens the topic" },
					to: { type: "string", description: "The id of the user message that starts the topic's last turn (the same as from for one turn)" },
					done: { type: "string", description: "What was done in it" },
					decided: { type: "string", description: "What was decided, and why when it matters later" },
					open: { type: "string", description: "What is still open from it" },
					keep: { type: "array", items: { type: "string" }, description: "Ids of user messages in the topic whose instructions still apply" },
				},
				required: ["from", "to"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: TopicFoldRequest, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const plan = planTopicFold(ctx.sessionManager.buildSessionProjection().entries, pending, params ?? { from: "", to: "" }, ledger.last ?? undefined);
				if ("refused" in plan) return { content: [{ type: "text" as const, text: `Nothing was folded:\n${plan.refused.join("\n")}` }], details: plan as ContextEditPlan };
				pending = [...pending, ...plan.drafts];
				const folded = plan.drafts.filter((draft) => draft.type === "context_edit").length;
				const text = `Queued the fold of ${folded} messages (~${short(plan.freedTokens)} tokens to free, estimated). It takes effect from your next call: its meter line says what the context holds then, and how far the target is.`;
				return { content: [{ type: "text" as const, text }], details: plan as ContextEditPlan };
			},
		});
		pi.registerTool({
			name: CONTEXT_READ_TOOL,
			label: "Read folded context",
			exposure: "model-only",
			description:
				"Read back what you folded, by line ranges: a block's original (an image comes back as an image), a folded topic's list of messages (id <from>/topic), or one of those messages. The user's history keeps them word for word.",
			promptSnippet: "Read back a folded block's original by lines",
			parameters: {
				type: "object",
				properties: {
					id: { type: "string", description: "An id a fold marker names: <entry>/b1, <from>/topic, or a message id from a topic's list" },
					offset: { type: "integer", minimum: 1, description: "The first line to read, from 1 (default 1)" },
					limit: { type: "integer", minimum: 1, maximum: READ_MAX_LINES, description: `How many lines (default ${READ_DEFAULT_LINES})` },
				},
				required: ["id"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { id: string; offset?: number; limit?: number }, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const read = readFolded(ctx.sessionManager.buildSessionProjection().entries, pending, String(params.id ?? ""), params.offset, params.limit);
				if (read.kind === "image") {
					return { content: [{ type: "text" as const, text: `The original image of [${params.id}]:` }, { type: "image" as const, data: read.data, mimeType: read.mimeType }], details: { id: params.id } };
				}
				return { content: [{ type: "text" as const, text: read.text }], details: { id: params.id } };
			},
		});
	};
}

/** `context_read`: a folded block's original, committed or queued in this run. */
export function readFolded(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], id: string, offset?: number, limit?: number): ReturnType<typeof readBlock> {
	const view = new ContextView(entries, pending);
	const topicFrom = parseTopicId(id);
	if (topicFrom !== null) {
		const topic = view.carrier(topicFrom);
		if (!topic) return { kind: "refused", text: `[${id}] is not a folded topic.` };
		const covered = view.covered(topic.entries);
		const index = covered.map((entryId) => {
			const source = view.byId.get(entryId)?.sourceEntry;
			if (!source) return `[${entryId}] compacted away`;
			if (isErased(source as StoredEntry)) return `[${entryId}] ${USER_REMOVED}`;
			return `[${entryId}] ${kindOf(source)} · ~${tokensOf(source.message?.content)} tokens · ${originalText(source).replace(/\s+/g, " ").trim().slice(0, INDEX_PREVIEW_CHARS)}`;
		});
		return readLines([`The ${covered.length} messages of the folded topic, in order:`, ...index].join("\n"), offset, limit, "topic");
	}
	if (view.topics.some((topic) => topic.entries.includes(id))) {
		const source = view.byId.get(id)?.sourceEntry;
		if (!source) return { kind: "refused", text: `[${id}]: it was compacted away, so the original is no longer in your context's reach.` };
		if (isErased(source as StoredEntry)) return { kind: "refused", text: `[${id}]: ${USER_REMOVED}.` };
		return readLines(originalText(source), offset, limit, "message");
	}
	const ref = parseBlockId(id);
	const fold = ref && view.foldsOf(ref.entryId).find((candidate) => candidate.block.n === ref.n);
	if (!ref || !fold) return { kind: "refused", text: `Only a folded block, a folded topic or one of its messages can be read, by an id a marker names: [${id}] is not one.` };
	// Its record outlives a compaction that took the message itself (review 2711 N3).
	const source = view.byId.get(ref.entryId);
	if (!source) return { kind: "refused", text: `[${id}]: its message was compacted away, so the original is no longer in your context's reach.` };
	return readBlock(source.sourceEntry.message?.content, fold.block, offset, limit);
}

function kindOf(source: ContextSourceEntry | undefined): string {
	if (source?.type === "custom_message") return "note";
	const role = source?.message?.role;
	return role === "user" ? "user" : role === "toolResult" ? "tool result" : "reply";
}

/** An entry's original, as text a model reads: its words, its tool calls with their arguments, its tool's output. */
function originalText(source: ContextSourceEntry | undefined): string {
	if (!source) return "";
	const content = source.type === "custom_message" ? (source as { content?: unknown }).content : source.message?.content;
	const parts = blocksOf(content).flatMap((block) => {
		if (typeof block.text === "string") return [block.text];
		if (block.type === "toolCall") return [`[calls ${String(block.name)} ${JSON.stringify(block.arguments ?? {})}]`];
		if (block.type === "image") return ["[an image]"];
		return [];
	});
	const text = parts.join("\n");
	return source.message?.role === "toolResult" ? `[${String(source.message.toolName ?? "tool")} result]\n${text}` : text;
}

export interface TopicFoldRequest {
	from: string;
	to: string;
	done?: string;
	decided?: string;
	open?: string;
	keep?: string[];
}

/**
 * Checks a topic fold against the context: whole finished turns from `from` to the end of `to`'s turn, every tool call
 * with its result inside. Its drafts put one summary in `from`'s place and drop every other entry of the range.
 */
export function planTopicFold(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], request: TopicFoldRequest, counting?: Counting): ContextEditPlan {
	const view = new ContextView(entries, pending, undefined, counting);
	const refuse = (why: string): ContextEditPlan => ({ refused: [why] });
	const starts = view.turnStarts(entries);
	const fromAt = view.position.get(request.from);
	const toAt = view.position.get(request.to);
	if (fromAt === undefined || !starts.includes(fromAt)) return refuse(`[${request.from}]: from must be a user message in your context that starts a turn; context_list lists them`);
	if (toAt === undefined || !starts.includes(toAt)) return refuse(`[${request.to}]: to must be a user message in your context that starts a turn; context_list lists them`);
	if (toAt < fromAt) return refuse(`[${request.to}]: to comes before from`);
	const next = starts.find((start) => start > toAt);
	if (next === undefined) return refuse(`[${request.to}]: a topic must be finished, so it cannot reach into the turn you are in`);
	const projected = entries.slice(fromAt, next).filter((entry) => entry.messages.length > 0);
	if (projected.some((entry) => entry.sourceEntry.type !== "message" && entry.sourceEntry.type !== "custom_message")) return refuse("a compaction or a branch summary lies inside it");
	const range = projected.filter((entry) => view.inTopic(entry));
	const ids = range.map((entry) => entry.sourceEntry.id);
	if (ids.some((id) => view.queued.has(id))) return refuse("it overlaps an edit queued in this run; fold it once that edit is in, from your next call");
	const calls = new Set(range.flatMap((entry) => (entry.sourceEntry.message?.role === "assistant" ? toolCallIds(entry.sourceEntry.message.content) : [])));
	const answered = range.flatMap((entry) => (entry.sourceEntry.message?.role === "toolResult" ? [String(entry.sourceEntry.message.toolCallId)] : []));
	if (answered.some((call) => !calls.has(call)) || [...calls].some((call) => !answered.includes(call))) return refuse("a tool call in it has its result outside it, or the other way round");
	const keep = [...new Set(request.keep ?? [])];
	for (const id of keep) {
		if (!ids.includes(id) || view.role(id) !== "user") return refuse(`[${id}]: keep takes user messages inside the topic`);
		if (view.carrier(id)) return refuse(`[${id}]: it is an earlier folded topic; carry what still applies into this summary instead`);
	}
	const sections = { done: (request.done ?? "").trim(), decided: (request.decided ?? "").trim(), open: (request.open ?? "").trim() };
	if (!sections.done && !sections.decided && !sections.open) return refuse("a topic fold needs a summary: done, decided or open");
	for (const [name, text] of Object.entries(sections)) if (text.length > MAX_TOPIC_SECTION_CHARS) return refuse(`${name} is at most ${MAX_TOPIC_SECTION_CHARS} characters`);
	// An earlier topic inside the range is covered whole, so this record alone lists every message it folds (review 2728 W1, N1).
	const covered = view.covered(ids);
	const record: TopicFoldRecord = {
		kind: "topic",
		from: request.from,
		entries: covered,
		keep: ids.filter((id) => keep.includes(id)),
		...sections,
		userMessages: covered.filter((id) => view.role(id) === "user").length,
		freedTokens: 0,
	};
	const content = carrierContent(record, range);
	const before = ids.reduce((sum, id) => sum + view.tokens(id), 0);
	const after = view.replacedTokens(request.from, content);
	if (after >= before) return refuse(`the summary, with what it keeps, must be shorter than the topic (~${before} tokens)`);
	record.freedTokens = before - after;
	return {
		drafts: [
			{ type: "context_edit", targetId: request.from, replacement: { content } },
			...ids.filter((id) => id !== request.from).map((id): ContextEditDraft => ({ type: "context_edit", targetId: id, replacement: null })),
			{ type: "custom", customType: FOLD_ENTRY_TYPE, data: record },
		],
		freedTokens: record.freedTokens,
	};
}

/** The carrier: the head and summary, then each kept message exactly as the model sees it now, images included. */
function carrierContent(record: TopicFoldRecord, range: readonly ContextProjectedEntry[]): EditContent {
	const parts: Block[] = [{ type: "text", text: topicHead(record) }];
	for (const entry of range) {
		if (!record.keep.includes(entry.sourceEntry.id)) continue;
		parts.push({ type: "text", text: `[User message ${entry.sourceEntry.id}:]` }, ...blocksOf((entry.messages[0] as { content?: unknown }).content));
	}
	parts.push({ type: "text", text: TOPIC_END });
	if (parts.every((part) => part.type === "text")) return parts.map((part) => String(part.text)).join("\n");
	return parts.map((part) => (part.type === "text" ? { type: "text", text: String(part.text) } : (part as never)));
}
