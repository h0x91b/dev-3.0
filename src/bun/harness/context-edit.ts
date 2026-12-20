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
	isBlockFoldRecord,
	MAX_FOLD_SUMMARY_CHARS,
	MIN_BLOCK_TOKENS,
	parseBlockId,
	READ_DEFAULT_LINES,
	READ_MAX_LINES,
	readBlock,
	type UserBlock,
	userBlocks,
} from "./context-fold";
import type { ExtensionFactory } from "./turn";

export { CONTEXT_EXTENSION };
export const CONTEXT_LIST_TOOL = "context_list";
export const CONTEXT_EDIT_TOOL = "context_edit";
export const CONTEXT_READ_TOOL = "context_read";

const DEFAULT_LIST_LIMIT = 30;
const MAX_LIST_LIMIT = 100;
const MAX_EDITS = 50;
const MAX_REPLACEMENT_CHARS = 2_000;
const PREVIEW_CHARS = 80;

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
export type ContextFoldDraft = { type: "custom"; customType: typeof FOLD_ENTRY_TYPE; data: BlockFoldRecord };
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

/** A rough token count of message content, the one the tools and the Session usage both report. */
export function tokensOf(content: unknown): number {
	let chars = 0;
	for (const block of blocksOf(content)) {
		if (typeof block.text === "string") chars += block.text.length;
		else if (typeof block.thinking === "string") chars += block.thinking.length;
		else if (block.type === "toolCall") chars += String(block.name ?? "").length + JSON.stringify(block.arguments ?? {}).length;
		else if (block.type === "image") chars += 4_000;
	}
	return Math.max(1, Math.ceil(chars / 4));
}

function textOf(content: unknown): string {
	return blocksOf(content)
		.map((block) => (typeof block.text === "string" ? block.text : ""))
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}

function toolCallIds(content: unknown): string[] {
	return blocksOf(content).flatMap((block) => (block.type === "toolCall" && typeof block.id === "string" ? [block.id] : []));
}

function previewOf(entry: ContextSourceEntry): string {
	const message = entry.message;
	if (!message) return "";
	if (message.role === "toolResult") {
		const name = typeof message.toolName === "string" ? message.toolName : "tool";
		return `${name}: ${textOf(message.content)}`.slice(0, PREVIEW_CHARS);
	}
	const calls = blocksOf(message.content).flatMap((block) => (block.type === "toolCall" && typeof block.name === "string" ? [block.name] : []));
	const said = textOf(message.content);
	return [said, calls.length ? `calls ${calls.join(", ")}` : ""].filter(Boolean).join(" · ").slice(0, PREVIEW_CHARS);
}

function blockBody(content: unknown, block: UserBlock): string {
	if (block.kind === "image") return "";
	const part = typeof content === "string" ? content : Array.isArray(content) ? (content[block.part] as Block | undefined)?.text : undefined;
	return typeof part === "string" ? part.slice(block.bodyStart, block.bodyEnd) : "";
}

/** A block's rough size in context, by the same count as {@link tokensOf}. */
function blockTokens(content: unknown, block: UserBlock): number {
	return block.kind === "image" ? tokensOf([{ type: "image" }]) : tokensOf(blockBody(content, block));
}

function blockPreview(content: unknown, block: UserBlock): string {
	const body = block.kind === "image" ? block.mimeType : blockBody(content, block).replace(/\s+/g, " ").trim();
	return `${describeBlock(block)} · ${body}`.slice(0, PREVIEW_CHARS);
}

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

	constructor(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[]) {
		let tailStart = entries.length;
		const addFold = (record: unknown) => {
			if (isBlockFoldRecord(record)) this.folds.set(record.target, [...(this.folds.get(record.target) ?? []), record]);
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

	foldsOf(entryId: string): BlockFoldRecord[] {
		return this.folds.get(entryId) ?? [];
	}

	/** A user message still in context, as stored: blocks are always found in the original, never in a folded copy. */
	userContent(entryId: string): unknown {
		const entry = this.byId.get(entryId);
		if (!entry || entry.messages.length === 0 || this.role(entryId) !== "user") return undefined;
		return entry.sourceEntry.message?.content;
	}

	/** The blocks of a user message the model may fold: big enough, and not folded yet. */
	foldableBlocks(entryId: string): UserBlock[] {
		const content = this.userContent(entryId);
		if (content === undefined) return [];
		const folded = new Set(this.foldsOf(entryId).map((fold) => fold.block.n));
		return userBlocks(content).filter((block) => !folded.has(block.n) && blockTokens(content, block) >= MIN_BLOCK_TOKENS);
	}

	/** What it costs in context now: a replaced result, committed or queued, counts as its replacement. */
	tokens(id: string): number {
		const queued = this.queuedContent.get(id);
		if (queued !== undefined) return tokensOf(queued);
		const entry = this.byId.get(id);
		const projected = entry?.messages[0] as { content?: unknown } | undefined;
		return tokensOf(projected?.content ?? entry?.sourceEntry.message?.content);
	}
}

/** What the model may edit, largest first up to `limit`, then shown oldest first. */
export function listContext(entries: readonly ContextProjectedEntry[], pending: readonly ContextDraft[], limit = DEFAULT_LIST_LIMIT): { items: ContextItem[]; editable: number; editableTokens: number } {
	const view = new ContextView(entries, pending);
	const editable = entries.flatMap(({ sourceEntry: source }): ContextItem[] => {
		const content = view.userContent(source.id);
		if (content !== undefined) {
			return view.foldableBlocks(source.id).map((block) => ({
				id: blockId(source.id, block.n),
				kind: "block in a user message",
				tokens: blockTokens(content, block),
				preview: blockPreview(content, block),
			}));
		}
		if (view.offLimits(source.id) !== null) return [];
		return [{ id: source.id, kind: source.message?.role === "toolResult" ? "tool result" : "reply", tokens: view.tokens(source.id), preview: previewOf(source) }];
	});
	const shown = new Set(
		[...editable]
			.sort((a, b) => b.tokens - a.tokens)
			.slice(0, Math.max(1, Math.min(limit, MAX_LIST_LIMIT)))
			.map((item) => item.id),
	);
	return {
		items: editable.filter((item) => shown.has(item.id)),
		editable: editable.length,
		editableTokens: editable.reduce((sum, item) => sum + item.tokens, 0),
	};
}

export function formatContextList(list: ReturnType<typeof listContext>): string {
	if (list.editable === 0)
		return "Nothing in your context can be edited yet: only replies and tool results before your latest reply, and large delimited blocks in user messages, can.";
	const head = `${list.editable} entries (~${list.editableTokens} tokens) can be edited or folded; the ${list.items.length} largest, oldest first:`;
	const lines = list.items.map((item) => `[${item.id}] ${item.kind} · ~${item.tokens} tokens · ${item.preview}`);
	const tail =
		"An edit re-sends everything after the oldest entry it touches, so prefer old, large entries and send all your edits in one context_edit call. Fold a block in a user message once you no longer need it word for word: context_read reads it back.";
	return [head, ...lines, tail].join("\n");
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
): ContextEditPlan {
	const view = new ContextView(entries, pending);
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
			const after = tokensOf(text);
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
	const block = userBlocks(content).find((candidate) => candidate.n === ref.n);
	if (!block) return "that message has no such block";
	if (view.foldsOf(ref.entryId).some((fold) => fold.block.n === ref.n)) return "it is already folded";
	const before = blockTokens(content, block);
	if (before < MIN_BLOCK_TOKENS) return `it is too small to fold (~${before} tokens, the floor is ${MIN_BLOCK_TOKENS})`;
	const summary = (edit.text ?? "").trim();
	if (!summary) return "a fold needs a summary in text";
	if (summary.length > MAX_FOLD_SUMMARY_CHARS) return `a fold's summary is at most ${MAX_FOLD_SUMMARY_CHARS} characters`;
	const after = tokensOf(blockMarker(ref.entryId, block, summary));
	if (after >= before) return `the folded block must be shorter than the block (~${before} tokens)`;
	return { kind: "block", target: ref.entryId, block, summary, freedTokens: before - after };
}

interface ToolSessionContext {
	sessionManager: { buildSessionProjection(): { entries: readonly ContextProjectedEntry[] } };
}

/** The context tools, and the boundary that commits what `context_edit` queued before the next model call. */
export function contextExtension(): ExtensionFactory {
	return (pi) => {
		let pending: ContextDraft[] = [];
		pi.on("agent_start", () => {
			pending = [];
		});
		pi.on("turn_end", () => {
			if (pending.length === 0) return undefined;
			const entries = pending;
			pending = [];
			return { entries };
		});
		pi.registerTool({
			name: CONTEXT_LIST_TOOL,
			label: "List context",
			exposure: "model-only",
			description:
				"List what context_edit can change in your context, largest first, with ids and rough token counts: earlier replies and tool results to drop or shorten, and large delimited blocks in user messages (pasted text, fenced blocks, images) to fold.",
			promptSnippet: "List what your context holds, to free space with context_edit",
			parameters: {
				type: "object",
				properties: { limit: { type: "integer", minimum: 1, maximum: MAX_LIST_LIMIT, description: `How many of the largest entries to show (default ${DEFAULT_LIST_LIMIT})` } },
				additionalProperties: false,
			} as never,
			async execute(_toolCallId: string, params: { limit?: number }, _signal: unknown, _onUpdate: unknown, ctx: ToolSessionContext) {
				const list = listContext(ctx.sessionManager.buildSessionProjection().entries, pending, params.limit);
				return { content: [{ type: "text" as const, text: formatContextList(list) }], details: list };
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
				const plan: ContextEditPlan = planContextEdits(ctx.sessionManager.buildSessionProjection().entries, pending, params.edits ?? []);
				if ("refused" in plan) {
					return { content: [{ type: "text" as const, text: `Nothing was edited:\n${plan.refused.join("\n")}` }], details: plan as ContextEditPlan };
				}
				// A fold's edit is rebuilt from every fold of its message, so it supersedes one queued for the same message.
				const refolded = new Set(plan.drafts.flatMap((draft) => (draft.type === "custom" ? [draft.data.target] : [])));
				pending = [...pending.filter((draft) => !(draft.type === "context_edit" && refolded.has(draft.targetId))), ...plan.drafts];
				// A fold counts once, by its record: its message's edit is bookkeeping.
				const count = plan.drafts.filter((draft) => draft.type === "custom" || !refolded.has(draft.targetId)).length;
				const text = `Queued ${count} edit${count === 1 ? "" : "s"} (~${plan.freedTokens} tokens freed). They take effect from your next call.`;
				return { content: [{ type: "text" as const, text }], details: plan as ContextEditPlan };
			},
		});
		pi.registerTool({
			name: CONTEXT_READ_TOOL,
			label: "Read folded context",
			exposure: "model-only",
			description:
				"Read the original of a block you folded with context_edit, by line ranges: the user's history keeps it word for word. An image comes back as an image.",
			promptSnippet: "Read back a folded block's original by lines",
			parameters: {
				type: "object",
				properties: {
					id: { type: "string", description: "The folded block's id, like <entry>/b1, as its marker names it" },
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
	const ref = parseBlockId(id);
	const fold = ref && view.foldsOf(ref.entryId).find((candidate) => candidate.block.n === ref.n);
	if (!ref || !fold) return { kind: "refused", text: `Only a folded block can be read, by the id its marker names: [${id}] is not one.` };
	// Its record outlives a compaction that took the message itself (review 2711 N3).
	const source = view.byId.get(ref.entryId);
	if (!source) return { kind: "refused", text: `[${id}]: its message was compacted away, so the original is no longer in your context's reach.` };
	return readBlock(source.sourceEntry.message?.content, fold.block, offset, limit);
}
