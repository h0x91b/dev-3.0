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
	READ_MAX_CHARS,
	READ_MAX_LINES,
	readBlock,
	readLines,
	TOPIC_END,
	type TopicFoldRecord,
	topicHead,
	type UserBlock,
	userBlocks,
} from "./context-fold";
import { blockPreview, clip, PREVIEW_CHARS, replyPreview, resultPreview, turnPreview } from "./context-preview";
import { confirmedTokens, type LastRequest, modelKeyOf, type RequestLedger } from "./context-projection";
import { addParts, type ContextKind, type CountedMessage, countModel, type CountModel, countRequest, type KindTokens, messageKey, messageParts, scaled, sumOf, tokensOf } from "./context-tokens";
import type { RemovedDiscussions } from "./discussion-cleanup";
import { isErased, type StoredEntry } from "./discussion-erase";
import { type MeterMessage, tokens as short } from "./meter";
import { RESPONSE_STYLE_MESSAGE_TYPE } from "../../shared/harness-response-style";
import { isOldResultStub } from "./old-results";
import type { SectionUse } from "./system-cut";
import type { ExtensionFactory } from "./turn";

export { CONTEXT_EXTENSION };
export const CONTEXT_LIST_TOOL = "context_list";
export const CONTEXT_EDIT_TOOL = "context_edit";
export const CONTEXT_READ_TOOL = "context_read";
export const CONTEXT_FOLD_TOOL = "context_fold";
const DEFAULT_LISTED_TURNS = 8;
const MAX_LISTED_TURNS = 20;
const DISCUSSION_ID = "discussion/";
/** Beside a drop of removed discussions: pi reads the context again only for an entry it stores. */
const DISCUSSIONS_DROPPED = "dev3-discussions-dropped";
const NO_DISCUSSIONS: RemovedDiscussions = { list: () => [], drop() {} };
const USER_REMOVED = "the user removed this part of the conversation";

const DEFAULT_LIST_LIMIT = 12;
const MAX_LIST_LIMIT = 50;
/** What the previews of one list may take in all, shared by its rows. */
const LIST_PREVIEW_CHARS = 2_500;
/** A cleared list smaller than this is not worth an edit. */
const MIN_STALE_LIST_TOKENS = 100;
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

const ALREADY_OUT = "it is already dropped or replaced, or queued to be: nothing is left to do";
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
			return this.edited.has(id) ? ALREADY_OUT : "it is not in your context (compacted away, or never there); take ids from a new context_list";
		}
		const role = this.role(id);
		if (role === "user") return "a user message is never dropped or replaced; fold a block inside it instead (an id like <entry>/b1, from context_list)";
		if (role !== "assistant" && role !== "toolResult") return "only your own replies and tool results can be edited; context_fold takes it with its whole turn";
		if ((this.position.get(id) ?? 0) >= this.tailStart) return "it is your latest reply or one of its results; edit it from your next call";
		if (this.edited.has(id) && !(overReplace && this.replaced.has(id))) return ALREADY_OUT;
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

	/** A user message's own words with its block folds, whatever a topic fold put in its place. */
	ownContent(entryId: string): unknown {
		const content = this.byId.get(entryId)?.sourceEntry.message?.content;
		return foldedContent(entryId, content, this.foldsOf(entryId)) ?? content;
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
	/** What counts as full, as the meter line has it. */
	full: number | null;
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
	return { confirmed: measured, full: last?.full ?? null, target: last?.target ?? null, rows, estimated, unassigned: measured === null ? null : measured - estimated, whole: last !== null, sections: last?.sections ?? [] };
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

/** Select before rendering: about 4k characters by default. The agent's own lists are no candidates, they clear themselves ({@link staleLists}). */
export function listContext(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], limit?: number, order: Order = "time", held?: ReadonlyMap<string, string>, last: LastRequest | null = null, removed: ReadonlySet<string> = new Set()) {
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
		if (view.offLimits(id) !== null || message.role !== view.role(id) || isList(entry)) return [];
		const result = message.role === "toolResult";
		return [{
			id,
			kind: result ? "tool result" : "reply",
			tokens: sizes.get(id) ?? 0,
			preview: () => result ? resultPreview(message.toolName, message.content, calls.get(message.toolCallId ?? "")) : replyPreview(message.content),
		}];
	});
	const selected = largest(editable, clamp(limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT), order);
	if (order === "type") selected.sort((a, b) => a.kind.localeCompare(b.kind));
	const finished = finishedTurns(entries, view, order, sizes, clamp(limit ?? DEFAULT_LISTED_TURNS, MAX_LISTED_TURNS), removed);
	const room = Math.min(PREVIEW_CHARS, Math.floor(LIST_PREVIEW_CHARS / (selected.length + finished.turns.length || 1)));
	const items = selected.map(({ preview, ...item }) => ({ ...item, preview: clip(preview(), room) }));
	for (const turn of finished.turns) turn.preview = clip(turn.preview, room + TURN_EXTRA_CHARS);
	return {
		items, order, ...finished,
		editable: editable.length,
		editableTokens: editable.reduce((sum, item) => sum + item.tokens, 0),
		use: contextUse(entries, view, last),
		queued: view.queued.size,
	};
}

const clamp = (value: number, most: number) => Math.max(1, Math.min(Math.floor(value), most));
const isList = (entry: ContextProjectedEntry) => entry.sourceEntry.message?.role === "toolResult" && entry.sourceEntry.message.toolName === CONTEXT_LIST_TOOL;
/** A turn's preview says what was asked and what came of it. */
const TURN_EXTRA_CHARS = 40;

/**
 * Earlier `context_list` results the queued batch may take along at no cache cost: only after its oldest target, never
 * the newest list, whose ids the agent may still be working from.
 */
export function staleLists(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[]): ContextEditDraft[] {
	const view = new ContextView(entries, pending);
	const oldest = Math.min(...[...view.queued].map((id) => view.position.get(id) ?? Number.POSITIVE_INFINITY));
	return entries
		.filter((entry) => entry.messages.length > 0 && isList(entry))
		.slice(0, -1)
		.map((entry) => entry.sourceEntry.id)
		.filter((id) => (view.position.get(id) ?? -1) > oldest && view.offLimits(id) === null && view.tokens(id) >= MIN_STALE_LIST_TOKENS)
		.map((id) => ({ type: "context_edit", targetId: id, replacement: { content: "[dev3: an earlier context_list was here; a newer one replaced it.]" } }));
}

export interface TurnItem {
	id: string;
	/** When its last message was written: what the rule of the last two hours is read from. */
	endedAt?: string;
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
	// Its first and last turn bound the widest topic there is, whatever their size.
	const ends = new Set([turns[0]?.id, turns[turns.length - 1]?.id]);
	const picked = new Set([...turns.filter(({ id }) => ends.has(id)), ...largest(turns.filter(({ id }) => !ends.has(id)), Math.max(0, limit - ends.size), order)]);
	const listed = largest(turns.filter((turn) => picked.has(turn)), picked.size, order).map(({ id, range, tokens }) => {
		const first = range[0].messages[0] as ProjectedMessage;
		const last = range.reverse().find((entry) => view.role(entry.sourceEntry.id) === "assistant")?.messages[0] as ProjectedMessage | undefined;
		const endedAt = view.covered(range.map((entry) => entry.sourceEntry.id)).flatMap((each) => view.byId.get(each)?.sourceEntry.timestamp ?? []).sort().pop();
		return { id, ...(endedAt ? { endedAt } : {}), entries: range.length, tokens, preview: range.some((entry) => removed.has(entry.sourceEntry.id)) ? "holds a discussion the user removed: drop that first" : turnPreview(first.role === "user" ? first.content : undefined, last?.role === "assistant" ? last.content : undefined) };
	});
	return { turns: listed, finishedTurns: turns.length, finishedTokens: turns.reduce((sum, turn) => sum + turn.tokens, 0) };
}

const KIND_NAMES: Record<ContextKind, string> = {
	system: "system instructions",
	tools: "tool schemas",
	notes: "dev3 notes and skills",
	meter: "meter lines",
	board: "board snapshots",
	user: "user messages",
	folded: "folded topics",
	summary: "compaction summaries",
	reply: "replies and tool calls",
	reasoning: "thinking",
	results: "tool results",
	images: "images",
};

/** The totals, then what holds them. Only sizes: no text of the context is ever in them. */
function useLines(use: ContextUse): string[] {
	const held = use.confirmed ?? use.estimated;
	const about = use.confirmed === null ? "~" : "";
	const free = use.full === null ? "" : ` of ${short(use.full)}, ${about}${short(Math.max(0, use.full - held))} free`;
	const target = use.target === null ? "" : ` Cleanup target ${short(use.target)}: ${held > use.target ? `${about}${short(held - use.target)} to go` : "reached"}.`;
	const clearable = use.rows.reduce((sum, row) => sum + row.clearable, 0);
	const off = use.unassigned ?? 0;
	return [
		`Your context, ${use.confirmed === null ? "estimated without a provider reading" : "as the provider counted it"}: ${about}${short(held)} tokens${free}.${target}`,
		`By dev3's own count, with the most you could clear in brackets: ${use.rows.map((row) => `${KIND_NAMES[row.kind]} ~${short(row.tokens)}${row.clearable > 0 ? ` (~${short(row.clearable)})` : ""}`).join(" · ")}. In all ~${short(use.estimated)} (~${short(clearable)})${use.unassigned === null || off === 0 ? "" : off > 0 ? `; ${short(off)} more only the provider counts` : `; ${short(-off)} above the provider's count`}.${use.whole ? "" : " Meter lines are not counted here."}`,
		...sectionLines(use),
	];
}

const LISTED_SECTIONS = 4;

/** The system text by its largest sections, and what of it dev3 will leave out by itself. */
function sectionLines(use: ContextUse): string[] {
	if (use.sections.length === 0) return [];
	const old = use.sections.reduce((sum, each) => sum + each.superseded, 0);
	const active = use.sections.reduce((sum, each) => sum + each.active, 0);
	const fixed = active + (use.rows.find(({ kind }) => kind === "tools")?.tokens ?? 0);
	const top = [...use.sections].sort((a, b) => b.active - a.active).slice(0, LISTED_SECTIONS);
	const rest = active - top.reduce((sum, each) => sum + each.active, 0);
	return [
		`System instructions: ${[...top.map((each) => `${each.section} ~${short(each.active)}`), ...(rest > 0 ? [`others ~${short(rest)}`] : [])].join(" · ")}${old > 0 ? `, and ~${short(old)} outdated, which dev3 leaves out by itself` : ""}.`,
		...(use.target !== null && fixed >= use.target ? ["The cleanup target is out of reach: the system instructions and tools alone hold more. Clear only what you no longer need."] : []),
	];
}

/** ` · 5h old`, or nothing for a turn without a time. */
function ageOf(at: string | undefined, now: number): string {
	const minutes = Math.max(0, Math.floor((now - Date.parse(at ?? "")) / 60_000));
	if (Number.isNaN(minutes)) return "";
	return ` · ${minutes < 60 ? `${minutes}m` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`} old`;
}

export function formatContextList(list: ReturnType<typeof listContext>, now = Date.now()): string {
	const order = list.order === "size" ? "largest first" : list.order === "type" ? "by type, oldest first within type" : "oldest first";
	const head = `${list.editable} entries (~${short(list.editableTokens)} tokens) can be edited or folded. The ${list.items.length} largest, ${order}:`;
	const lines = list.items.map((item) => `[${item.id}] ${item.kind} · ~${item.tokens} tokens · ${item.preview}`);
	const turns = list.turns.length
		? [
				`Finished turns for context_fold, from one id to another${list.turns.length < list.finishedTurns ? `: the first, the last and the largest of ${list.finishedTurns}` : ""} (~${short(list.finishedTokens)} tokens in all):`,
				...list.turns.map((turn) => `[${turn.id}] turn${ageOf(turn.endedAt, now)} · ${turn.entries} entries · ~${turn.tokens} tokens · ${turn.preview}`),
			]
		: [];
	return [
		...(lines.length ? [head, ...lines] : ["No direct edits available."]),
		...turns,
		...useLines(list.use),
		...(list.queued ? [`${list.queued} edits are queued: not listed, still counted above, and out of the context from your next call.`] : []),
	].join("\n");
}

/** What a batch comes to: the valid edits as pi drafts, and each other one with its reason. */
export interface ContextEditPlan {
	drafts: ContextDraft[];
	freedTokens: number;
	refused: string[];
	/** What the agent should know of a batch that did go in. */
	notes: string[];
}

const nothingDone = (refused: string[]): ContextEditPlan => ({ drafts: [], freedTokens: 0, refused, notes: [] });

/** Checks a batch of edits against the model's current context. A refused edit never holds back the valid ones. */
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
	const replaced = new Set<string>();
	const dropped = new Set<string>();
	const replies = new Set(edits.slice(0, MAX_EDITS).flatMap((edit) => (edit.action === "drop" && view.role(edit.id) === "assistant" ? [edit.id] : [])));
	let freedTokens = 0;
	const refuse = (id: string, why: string) => void refused.push(`[${id}]: ${why}`);
	if (edits.length === 0) refused.push("no edits were given");
	for (const edit of edits.slice(0, MAX_EDITS)) {
		if (edit.action === "fold") {
			const fold = planFold(view, edit);
			if (typeof fold === "string") refuse(edit.id, fold);
			else if (newFolds.get(fold.target)?.some((each) => each.block.n === fold.block.n)) refuse(edit.id, "it is folded twice in this call; the first summary stands");
			else newFolds.set(fold.target, [...(newFolds.get(fold.target) ?? []), fold]);
			continue;
		}
		const role = view.role(edit.id);
		const caller = role === "toolResult" ? view.callerOf(edit.id) : undefined;
		// It goes with its reply, dropped in this same call: nothing is left to refuse.
		if (edit.action === "drop" && (dropped.has(edit.id) || (caller !== undefined && replies.has(caller)))) continue;
		const offLimits = view.offLimits(edit.id);
		if (offLimits) {
			refuse(edit.id, offLimits);
			continue;
		}
		if (edit.action === "replace") {
			if (role === "assistant") {
				refuse(edit.id, "a reply cannot be replaced; drop it, with its tool results");
				continue;
			}
			const text = (edit.text ?? "").trim();
			if (!text) {
				refuse(edit.id, "a replacement needs text");
				continue;
			}
			if (text.length > MAX_REPLACEMENT_CHARS) {
				refuse(edit.id, tooLong("a replacement", text, MAX_REPLACEMENT_CHARS));
				continue;
			}
			const before = view.tokens(edit.id);
			const after = view.replacedTokens(edit.id, text);
			if (after >= before) {
				refuse(edit.id, `a replacement must be shorter than what it replaces (~${before} tokens)`);
				continue;
			}
			if (replaced.has(edit.id) || dropped.has(edit.id)) {
				refuse(edit.id, "it is edited twice in this call; the first edit stands");
				continue;
			}
			replaced.add(edit.id);
			drafts.push({ type: "context_edit", targetId: edit.id, replacement: { content: text } });
			freedTokens += before - after;
			continue;
		}
		if (edit.action !== "drop") {
			refuse(edit.id, "the action is drop, replace or fold");
			continue;
		}
		if (role === "toolResult") {
			refuse(edit.id, `a tool result is dropped with the reply that called it${caller ? ` ([${caller}])` : ""}; or replace it`);
			continue;
		}
		const results = view.resultsOf(edit.id);
		const blocked = results.map((id) => [id, replaced.has(id) ? "it is replaced in this call; drop the reply from your next one" : view.offLimits(id, true)] as const).find(([, why]) => why !== null);
		if (blocked) {
			refuse(edit.id, `its tool result [${blocked[0]}] cannot go with it: ${blocked[1]}`);
			continue;
		}
		for (const id of [edit.id, ...results]) {
			dropped.add(id);
			drafts.push({ type: "context_edit", targetId: id, replacement: null });
			freedTokens += view.tokens(id);
		}
	}
	if (edits.length > MAX_EDITS) refused.push(`the last ${edits.length - MAX_EDITS} edits, from [${edits[MAX_EDITS].id}] on: one call takes ${MAX_EDITS}; send them from your next call`);
	for (const [target, folds] of newFolds) {
		const content = foldedContent(target, view.userContent(target), [...view.foldsOf(target), ...folds]);
		if (content === null) {
			refuse(target, "the stored message no longer matches its earlier folds, so its blocks stay as they are");
			continue;
		}
		drafts.push({ type: "context_edit", targetId: target, replacement: { content: content as EditContent } });
		for (const fold of folds) {
			drafts.push({ type: "custom", customType: FOLD_ENTRY_TYPE, data: fold });
			freedTokens += fold.freedTokens;
		}
	}
	return { drafts, freedTokens, refused, notes: [] };
}

const tooLong = (what: string, text: string, most: number) => `${what} is ${text.length} characters, at most ${most}: cut ${text.length - most} and send it again`;

/** One block fold checked against the context: its record, or why it is refused. */
function planFold(view: ContextView, edit: ContextEditRequest): BlockFoldRecord | string {
	const ref = parseBlockId(edit.id);
	if (!ref) return "a fold takes the id of a block in a user message, like <entry>/b1, from context_list";
	const content = view.userContent(ref.entryId);
	if (content === undefined) return "it is not a block of a user message in your context; take ids from a new context_list";
	const skill = view.heldSkill(ref.entryId);
	if (skill !== undefined) return heldReason(skill);
	const block = userBlocks(content).find((candidate) => candidate.n === ref.n);
	if (!block) return "that message has no such block; take ids from a new context_list";
	if (view.foldsOf(ref.entryId).some((fold) => fold.block.n === ref.n)) return "it is already folded: nothing is left to do";
	if (insideUnloadedSkill(block, view.foldsOf(ref.entryId))) return "it is part of a skill the user unloaded, which is out of your context already";
	const before = blockTokens(content, block, view.model);
	if (before < MIN_BLOCK_TOKENS) return `it is too small to fold (~${before} tokens, the floor is ${MIN_BLOCK_TOKENS})`;
	const summary = (edit.text ?? "").trim();
	if (!summary) return "a fold needs a summary in text";
	if (summary.length > MAX_FOLD_SUMMARY_CHARS) return tooLong("the summary", summary, MAX_FOLD_SUMMARY_CHARS);
	const after = tokensOf(blockMarker(ref.entryId, block, summary), view.model);
	if (after >= before) return `the folded block must be shorter than the block (~${before} tokens)`;
	return { kind: "block", target: ref.entryId, block, summary, freedTokens: Math.max(0, view.blockSize(ref.entryId, block) - after) };
}

/** `plan` with the drops of removed discussions added: they go at once, so nothing else queued may touch their entries. */
function withDiscussions(plan: ContextEditPlan, pending: readonly ContextDraft[], edits: readonly ContextEditRequest[], discussions: RemovedDiscussions): ContextEditPlan & { gone: string[] } {
	const refused = [...plan.refused];
	const gone: string[] = [];
	const listed = new Map(discussions.list().map((each) => [`${DISCUSSION_ID}${each.id}`, each]));
	const touched = [...pending, ...plan.drafts].flatMap((draft) => (draft.type === "context_edit" ? [draft.targetId] : []));
	let { freedTokens } = plan;
	for (const edit of new Map(edits.map((each) => [each.id, each])).values()) {
		const discussion = listed.get(edit.id);
		if (!discussion) refused.push(`[${edit.id}]: it is not a discussion the user removed, or it is out of your context already`);
		else if (edit.action !== "drop") refused.push(`[${edit.id}]: a removed discussion is only dropped, never summarized`);
		else if (touched.some((id) => discussion.entries.has(id))) refused.push(`[${edit.id}]: another edit of this step changes its messages; drop it from your next call`);
		else {
			gone.push(discussion.id);
			freedTokens += discussion.tokens;
		}
	}
	return { ...plan, freedTokens, refused, gone };
}

/** What a context tool answers: what went in, what did not and why. A call that changed nothing carries no `drafts`. */
function planResult(plan: ContextEditPlan, done: string | null, nothing: string) {
	const text = done === null ? [nothing, ...plan.refused] : [done, ...plan.notes, ...(plan.refused.length ? [`Not applied (${plan.refused.length}); everything else went in, so do not send that again:`, ...plan.refused] : [])];
	return { content: [{ type: "text" as const, text: text.join("\n") }], details: done === null ? { refused: plan.refused } : { drafts: plan.drafts, freedTokens: plan.freedTokens, ...(plan.refused.length ? { refused: plan.refused } : {}) } };
}

/** Where every edit has the provider read the chat anew, one that frees less than this costs more than it saves. */
export const MIN_FREED_TOKENS = 10_000;
/** The share of the hard limit from which any room counts. */
const NEAR_FULL = 0.9;

/** Why this call's edits are not worth it on this model; null: queue them. Beside an edit already queued they are free. */
export function tooSmallEdit(freed: number, pending: readonly unknown[], last: Pick<LastRequest, "model" | "total" | "full"> | null): string | null {
	if (!last?.model.dropsReasoningAfterEdit || freed >= MIN_FREED_TOKENS || pending.length > 0) return null;
	if (last.full !== null && last.total >= NEAR_FULL * last.full) return null;
	return `Not done: this frees only ~${short(freed)} tokens, and on this model any edit makes the provider read the chat anew, which costs more. Put at least ${short(MIN_FREED_TOKENS)} into one call; if there is not that much to clear, carry on with your work without a cleanup.`;
}

/** What the skill lifecycle knows of the entries the context tools touch, by entry id with the skills' names. */
export interface SkillTexts {
	/** Pinned: `context_edit` leaves them alone. */
	held: (ctx: ToolSessionContext) => ReadonlyMap<string, string>;
	/** The text the agent follows now, "" where only dev3 may take it out: a fold leaves it where it is. */
	inForce: (ctx: ToolSessionContext) => ReadonlyMap<string, string>;
}
const NO_SKILLS: SkillTexts = { held: () => new Map(), inForce: () => new Map() };

interface ToolSessionContext {
	sessionManager: { getBranch(): readonly unknown[]; buildSessionProjection(): { entries: readonly ContextProjectedEntry[] } };
}

/**
 * The standing context policy the meter's cleanup lines point back to, in the tool a cleanup starts from: one that
 * starts at the soft limit goes on until a meter reading at its target. The agent has no way to compact by itself.
 */
export const CLEANUP_POLICY =
	"Over the soft limit a cleanup is on, across turns, until the meter reads its target. Clean before more substantial work, but answer a waiting user first, and skip it if they are testing how the context fills. Start here, then context_fold each finished topic and context_edit the rest in few large batches, stale bulky tool output first. Of the talk with the user, the last two hours and everything unfinished or unanswered stay word for word; older, finished talk becomes a summary that keeps every active instruction. Keep exact facts, ids and paths, evidence you still need and the next step. " +
	"After a batch go by the meter's estimate and clear nothing more once it says reached or about there. Nothing more safe to clear: carry on, the meter pauses by itself. " +
	"Only the user can summarise the whole conversation, with /compact.";

/** The context tools, and the boundary that commits what `context_edit` queued before the next model call. */
export function contextExtension(skills: SkillTexts = NO_SKILLS, ledger: RequestLedger = { last: null }, discussions: RemovedDiscussions = NO_DISCUSSIONS): ExtensionFactory {
	return (pi) => {
		let pending: ContextDraft[] = [];
		let dropped: string[] = [];
		pi.on("agent_start", () => {
			pending = [];
			dropped = [];
		});
		pi.on("turn_end", (_event, ctx) => {
			if (pending.length === 0 && dropped.length === 0) return undefined;
			const lists = pending.length ? staleLists((ctx as unknown as ToolSessionContext).sessionManager.buildSessionProjection().entries, pending) : [];
			const entries = [...pending, ...lists, ...(dropped.length ? [{ type: "custom" as const, customType: DISCUSSIONS_DROPPED, data: { ids: dropped } }] : [])];
			pending = [];
			dropped = [];
			return { entries };
		});
		pi.registerTool({
			name: CONTEXT_LIST_TOOL,
			label: "List context",
			exposure: "model-only",
			description:
				"Show what your context holds and the largest things to clear, with ids and rough token counts: replies and tool results, blocks in user messages (pasted text, fences, images), finished turns. Old lists clear themselves with your next edit. " +
				CLEANUP_POLICY,
			promptSnippet: "List what your context holds, to free space with context_edit",
			parameters: {
				type: "object",
				properties: { order: { type: "string", enum: ["time", "size", "type"], description: "Oldest first (default), largest first or by type" }, limit: { type: "integer", description: `How many of the largest entries (default ${DEFAULT_LIST_LIMIT}, at most ${MAX_LIST_LIMIT}) and finished turns (default ${DEFAULT_LISTED_TURNS}, at most ${MAX_LISTED_TURNS}) to show` } },
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { limit?: number; order?: Order }, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const removed = discussions.list();
				const list = listContext(ctx.sessionManager.buildSessionProjection().entries, pending, params.limit, params.order, skills.held(ctx), ledger.last, new Set(removed.flatMap(({ entries }) => [...entries])));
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
				`Free context space: drop an earlier reply with its tool results, replace a tool result with a shorter text, or fold a block of a user message into your summary (the rest stays word for word; context_read reads the original back). A user message is never dropped or replaced, and your latest reply cannot be edited. A text is at most ${MAX_REPLACEMENT_CHARS} characters and shorter than what it stands for; a foldable block has ${MIN_BLOCK_TOKENS} tokens or more. Valid edits go in even when others are refused. They take effect from your next call; the user's history is kept. Use it only on entries you no longer need word for word, and send all your edits in one call: fold every block of a message you are done with together, since each fold re-sends that message.`,
			promptSnippet: "Drop or shorten earlier replies and tool results, or fold big blocks in user messages, to free context",
			parameters: {
				type: "object",
				properties: {
					edits: {
						type: "array",
						description: `At most ${MAX_EDITS}`,
						items: {
							type: "object",
							properties: {
								id: { type: "string", description: "The entry id, from context_list" },
								action: { type: "string", enum: ["drop", "replace", "fold"] },
								text: { type: "string", description: "For replace and fold: what you still need of it" },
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
				const entries = ctx.sessionManager.buildSessionProjection().entries;
				const planned = removed.length && !edits.length ? nothingDone([]) : planContextEdits(entries, pending, edits, skills.held(ctx), ledger.last ?? undefined);
				const plan = withDiscussions(planned, pending, removed, discussions);
				// A fold's edit is rebuilt from every fold of its message, so it supersedes one queued for the same message.
				const refolded = new Set(plan.drafts.flatMap((draft) => (draft.type === "custom" && draft.data.kind === "block" ? [draft.data.target] : [])));
				// A fold counts once, by its record: its message's edit is bookkeeping.
				const count = plan.gone.length + plan.drafts.filter((draft) => draft.type === "custom" || !refolded.has(draft.targetId)).length;
				if (count === 0) return planResult(plan, null, "Nothing was edited:");
				const small = tooSmallEdit(plan.freedTokens, pending, ledger.last);
				if (small) return planResult({ ...plan, refused: [] }, null, small);
				const inForce = skills.inForce(ctx);
				const lost = new Set(plan.drafts.flatMap((draft) => (draft.type === "context_edit" && !refolded.has(draft.targetId) ? (inForce.get(draft.targetId) || []) : [])));
				plan.notes.push(...[...lost].map(skillTaken));
				pending = [...pending.filter((draft) => !(draft.type === "context_edit" && refolded.has(draft.targetId))), ...plan.drafts];
				if (plan.gone.length) {
					discussions.drop(plan.gone);
					dropped = [...dropped, ...plan.gone];
				}
				return planResult(plan, `Queued ${count} edit${count === 1 ? "" : "s"} (~${short(plan.freedTokens)} tokens to free, estimated). They take effect from your next call: its meter line says what the context holds then, and how far the target is.`, "");
			},
		});
		pi.registerTool({
			name: CONTEXT_FOLD_TOOL,
			label: "Fold a finished topic",
			exposure: "model-only",
			description:
				`Fold a finished topic into one summary in your context: whole turns, from the user message \`from\` to the end of the turn \`to\` starts, both listed by context_list. Say what was done, decided and is still open, at least one of them, shorter than the topic. An active instruction, an unanswered request or an approval with its scope never gets lost or changes its meaning. An earlier folded topic folds again, alone or with later turns. Skills you loaded stay: skill_unload first what you no longer follow. context_read reads any folded message back. It re-sends everything after \`from\` once, so do it together with your other edits. Never redo what the summary says is done.`,
			promptSnippet: "Fold a finished topic into one summary of what was done, decided and still open",
			parameters: {
				type: "object",
				properties: {
					from: { type: "string", description: "The id of its first user message" },
					to: { type: "string", description: "The id of the user message that starts its last turn (may equal from)" },
					done: { type: "string", description: `At most ${MAX_TOPIC_SECTION_CHARS} characters` },
					decided: { type: "string", description: `With the why; the user's decisions and standing rules, in their words where wording matters; at most ${MAX_TOPIC_SECTION_CHARS}` },
					open: { type: "string", description: `At most ${MAX_TOPIC_SECTION_CHARS}` },
					keep: { type: "array", items: { type: "string" }, description: "Ids of its user messages to keep word for word: of the last two hours, or unfinished" },
				},
				required: ["from", "to"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: TopicFoldRequest, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const plan = planTopicFold(ctx.sessionManager.buildSessionProjection().entries, pending, params ?? { from: "", to: "" }, ledger.last ?? undefined, skills.inForce(ctx));
				if (plan.drafts.length === 0) return planResult(plan, null, "Nothing was folded:");
				const small = tooSmallEdit(plan.freedTokens, pending, ledger.last);
				if (small) return planResult({ ...plan, refused: [] }, null, small);
				pending = [...pending, ...plan.drafts];
				const folded = plan.drafts.filter((draft) => draft.type === "context_edit").length;
				return planResult(plan, `Queued the fold of ${folded} messages (~${short(plan.freedTokens)} tokens to free, estimated). It takes effect from your next call: its meter line says what the context holds then, and how far the target is.`, "");
			},
		});
		pi.registerTool({
			name: CONTEXT_READ_TOOL,
			label: "Read folded context",
			exposure: "model-only",
			description:
				`Read back what you folded, or an old result dev3 took out, word for word: a block (an image comes back as an image), a folded topic's list of messages, one of those messages, or the result; at most ${READ_MAX_CHARS} characters a call.`,
			promptSnippet: "Read back a folded block's original by lines",
			parameters: {
				type: "object",
				properties: {
					id: { type: "string", description: "An id a marker names: <entry>/b1, <from>/topic, a message id from a topic's list, or an old result's id" },
					offset: { type: "integer", minimum: 1, description: "The first line to read, from 1 (default 1)" },
					limit: { type: "integer", minimum: 1, description: `How many lines (default ${READ_DEFAULT_LINES}, at most ${READ_MAX_LINES})` },
				},
				required: ["id"],
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { id: string; offset?: number; limit?: number }, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const read = readFolded(ctx.sessionManager.buildSessionProjection().entries, pending, String(params.id ?? ""), params.offset, params.limit);
				if (read.kind === "image") {
					return { content: [{ type: "text" as const, text: `The original image of [${params.id}]:` }, { type: "image" as const, data: read.data, mimeType: read.mimeType }], details: { id: params.id } };
				}
				return { content: [{ type: "text" as const, text: read.text }], details: { id: params.id, ...(read.kind === "refused" ? { refused: true } : {}) } };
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
	const shortened = view.byId.get(id);
	if (shortened?.messages.length && isOldResultStub((shortened.messages[0] as { content?: unknown }).content)) return readLines(originalText(shortened.sourceEntry), offset, limit, "result");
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

const skillTaken = (skill: string) => `This takes the text of skill ${skill} out of your context: skill_load brings it back if you still follow it.`;

/** A tool call and its result on two sides of the topic's edge, with what to do about it; null when there is none. */
function splitCall(entries: readonly ContextProjectedEntry[], starts: readonly number[], fromAt: number, next: number): string | null {
	const callers = new Map<string, number>();
	const inside = (at: number) => at >= fromAt && at < next;
	for (const [at, { sourceEntry, messages }] of entries.entries()) {
		if (messages.length === 0 || sourceEntry.type !== "message") continue;
		if (sourceEntry.message?.role === "assistant") for (const call of toolCallIds(sourceEntry.message.content)) callers.set(call, at);
		if (sourceEntry.message?.role !== "toolResult") continue;
		// A call without a result, or the other way round, is closed: its turn was stopped, or the other half was compacted away.
		const caller = callers.get(String(sourceEntry.message.toolCallId));
		if (caller === undefined || inside(caller) === inside(at)) continue;
		const [mine, other] = inside(at) ? [at, caller] : [caller, at];
		const idAt = (index: number) => entries[index].sourceEntry.id;
		const turn = starts.filter((start) => start <= other).pop();
		const own = starts.filter((start) => start <= mine).pop() ?? fromAt;
		const before = starts.filter((start) => start < own && start >= fromAt).pop();
		const advice = turn !== undefined && other < fromAt ? `set from to [${idAt(turn)}]`
			: turn !== undefined && turn !== starts[starts.length - 1] ? `set to to [${idAt(turn)}]`
			: before !== undefined ? `its other half is in the turn you are in, so end the topic earlier: set to to [${idAt(before)}]`
			: `its other half is in the turn you are in, so leave the turn of [${idAt(own)}] out for now`;
		return `[${idAt(mine)}]: this ${mine === at ? "tool result's call" : "tool call's result"} is [${idAt(other)}], outside the topic; ${advice}`;
	}
	return null;
}

/**
 * Checks a topic fold against the context: whole finished turns from `from` to the end of `to`'s turn, no answered tool
 * call split by its edge. Its drafts put one summary in `from`'s place and drop the rest of the range, but for what the
 * chat follows from message to message: skills in force (`inForce`) and the response style stay where they are, so
 * nothing puts them in again.
 */
export function planTopicFold(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], request: TopicFoldRequest, counting?: Counting, inForce: ReadonlyMap<string, string> = new Map()): ContextEditPlan {
	const view = new ContextView(entries, pending, undefined, counting);
	const refuse = (...why: string[]) => nothingDone(why);
	const starts = view.turnStarts(entries);
	const fromAt = view.position.get(request.from);
	const toAt = view.position.get(request.to);
	if (fromAt === undefined || !starts.includes(fromAt)) return refuse(`[${request.from}]: from must be a user message in your context that starts a turn; context_list lists them`);
	if (toAt === undefined || !starts.includes(toAt)) return refuse(`[${request.to}]: to must be a user message in your context that starts a turn; context_list lists them`);
	if (toAt < fromAt) return refuse(`[${request.to}]: to comes before from; swap them`);
	const next = starts.find((start) => start > toAt);
	if (next === undefined) return refuse(`[${request.to}]: it starts the turn you are in; a topic ends with an earlier turn`);
	const projected = entries.slice(fromAt, next).filter((entry) => entry.messages.length > 0);
	const summary = projected.find((entry) => entry.sourceEntry.type !== "message" && entry.sourceEntry.type !== "custom_message");
	if (summary) return refuse(`[${summary.sourceEntry.id}]: a compaction or a branch summary lies inside the topic; end it before that, or start it after`);
	const range = projected.filter((entry) => view.inTopic(entry));
	const queued = range.find((entry) => view.queued.has(entry.sourceEntry.id));
	if (queued) return refuse(`[${queued.sourceEntry.id}]: an edit of it is queued in this step; fold the topic from your next call`);
	const split = splitCall(entries, starts, fromAt, next);
	if (split) return refuse(split);

	const notes: string[] = [];
	const keep = new Set<string>();
	const reach = new Set(view.covered(range.map((entry) => entry.sourceEntry.id)));
	for (const id of new Set(request.keep ?? [])) {
		const at = view.position.get(id);
		if (at === undefined || view.role(id) !== "user") return refuse(`[${id}]: keep takes ids of user messages; put what matters of anything else into done, decided or open`);
		// Also a message an earlier fold took: its original is copied, or its words would be lost without a word.
		if (reach.has(id)) keep.add(id);
		else if (at < fromAt || at >= next) notes.push(`[${id}] in keep is outside the topic: it stays as it is.`);
		else return refuse(`[${id}]: it is not in your context; take it out of keep`);
	}
	const sections = { done: (request.done ?? "").trim(), decided: (request.decided ?? "").trim(), open: (request.open ?? "").trim() };
	if (!sections.done && !sections.decided && !sections.open) return refuse("a topic fold needs a summary: done, decided or open");
	const long = Object.entries(sections).filter(([, text]) => text.length > MAX_TOPIC_SECTION_CHARS);
	if (long.length) return refuse(...long.map(([name, text]) => tooLong(name, text, MAX_TOPIC_SECTION_CHARS)));

	const stay = new Set<string>();
	for (const { sourceEntry: { id } } of range) {
		const skill = inForce.get(id);
		if (skill === undefined) continue;
		if (view.carrier(id)) {
			if (skill) notes.push(skillTaken(skill));
			continue;
		}
		const caller = view.role(id) === "toolResult" ? view.callerOf(id) : undefined;
		if (view.role(id) === "user") keep.add(id);
		else for (const each of caller === undefined ? [id] : [caller, ...view.resultsOf(caller)]) stay.add(each);
		if (skill) notes.push(`Skill ${skill} is loaded, so its text stays in your context; skill_unload it first if you are done with it.`);
	}
	const summarized = range.flatMap(({ sourceEntry }) => view.carrier(sourceEntry.id)?.keep ?? []).filter((id) => !keep.has(id));
	if (summarized.length) notes.push(`No longer word for word: ${summarized.map((id) => `[${id}]`).join(", ")}. If one still applies and your summary does not say so, context_read it.`);
	const style = [...entries].reverse().find((entry) => entry.messages.length > 0 && entry.sourceEntry.customType === RESPONSE_STYLE_MESSAGE_TYPE);
	if (style) stay.add(style.sourceEntry.id);

	const folded = range.filter((entry) => !stay.has(entry.sourceEntry.id));
	const ids = folded.map((entry) => entry.sourceEntry.id);
	// An earlier topic inside the range is covered whole, so this record alone lists every message it folds (review 2728 W1, N1).
	const covered = view.covered(ids);
	const record: TopicFoldRecord = {
		kind: "topic",
		from: request.from,
		entries: covered,
		keep: covered.filter((id) => keep.has(id)),
		...sections,
		userMessages: covered.filter((id) => view.role(id) === "user").length,
		freedTokens: 0,
	};
	const content = carrierContent(record, view);
	const before = ids.reduce((sum, id) => sum + view.tokens(id), 0);
	const after = view.replacedTokens(request.from, content);
	if (after >= before) return refuse(`the summary, with what it keeps, must be shorter than what it folds (~${before} tokens): shorten it or keep less`, ...notes);
	record.freedTokens = before - after;
	return {
		drafts: [
			{ type: "context_edit", targetId: request.from, replacement: { content } },
			...ids.filter((id) => id !== request.from).map((id): ContextEditDraft => ({ type: "context_edit", targetId: id, replacement: null })),
			{ type: "custom", customType: FOLD_ENTRY_TYPE, data: record },
		],
		freedTokens: record.freedTokens,
		refused: [],
		notes,
	};
}

/** The carrier: the head and summary, then each kept message as the model saw it before any topic fold, images included. */
function carrierContent(record: TopicFoldRecord, view: ContextView): EditContent {
	const parts: Block[] = [{ type: "text", text: topicHead(record) }];
	for (const id of record.keep) parts.push({ type: "text", text: `[User message ${id}:]` }, ...blocksOf(view.ownContent(id)));
	parts.push({ type: "text", text: TOPIC_END });
	if (parts.every((part) => part.type === "text")) return parts.map((part) => String(part.text)).join("\n");
	return parts.map((part) => (part.type === "text" ? { type: "text", text: String(part.text) } : (part as never)));
}
