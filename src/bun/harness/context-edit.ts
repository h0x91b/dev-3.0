/**
 * Model-managed context (H10a): the agent lists what its context holds and drops or shortens its own earlier replies and
 * tool results through pi's `context_edit` entries. The session file stays append-only and the transcript keeps the raw
 * history; only what the model is sent changes. Each edit re-sends everything after its target, so edits are queued and
 * committed together at the next `turn_end` boundary: at most one cache break per model call.
 * The pi module is never imported here: only types, which the bundler erases.
 */
import { CONTEXT_EXTENSION } from "./approvals";
import type { ExtensionFactory } from "./turn";

export { CONTEXT_EXTENSION };
export const CONTEXT_LIST_TOOL = "context_list";
export const CONTEXT_EDIT_TOOL = "context_edit";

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
	message?: { role?: string; content?: unknown; toolCallId?: unknown; toolName?: unknown };
}

/** One entry of pi's `buildSessionProjection()`: the stored entry and the messages it contributes to the request. */
export interface ContextProjectedEntry {
	sourceEntry: ContextSourceEntry;
	messages: readonly unknown[];
}

export type ContextEditDraft = { type: "context_edit"; targetId: string; replacement: null | { content: string } };

export interface ContextEditRequest {
	id: string;
	action: "drop" | "replace";
	text?: string;
}

export interface ContextItem {
	id: string;
	kind: "reply" | "tool result";
	tokens: number;
	preview: string;
}

function blocksOf(content: unknown): Block[] {
	if (typeof content === "string") return [{ type: "text", text: content }];
	return Array.isArray(content) ? (content as Block[]).filter((block) => block && typeof block === "object") : [];
}

/** A rough count, chars / 4: it ranks entries and sizes savings, and is never billed. */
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

/** Where the model's context stands for editing: what it may touch, and what is off limits. */
class ContextView {
	readonly byId = new Map<string, ContextProjectedEntry>();
	readonly position = new Map<string, number>();
	readonly edited = new Set<string>();
	/** Tool results already replaced, committed or queued: the one edit a later drop of their exchange may stack on. */
	readonly replaced = new Set<string>();
	/** What a queued replacement puts in place: pi projects it only once it is committed. */
	readonly queuedContent = new Map<string, string>();
	/** Entries from here on are the model's latest step: its latest reply, that reply's results, and anything after. */
	readonly tailStart: number;

	constructor(entries: readonly ContextProjectedEntry[], pending: readonly ContextEditDraft[]) {
		let tailStart = entries.length;
		entries.forEach((entry, index) => {
			const source = entry.sourceEntry;
			this.byId.set(source.id, entry);
			this.position.set(source.id, index);
			if (source.type === "context_edit" && source.targetId) {
				this.edited.add(source.targetId);
				if (source.replacement) this.replaced.add(source.targetId);
				else this.replaced.delete(source.targetId);
			}
			if (source.type === "message" && source.message?.role === "assistant") tailStart = index;
		});
		for (const draft of pending) {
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
		if (role === "user") return "user messages are never edited";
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
export function listContext(entries: readonly ContextProjectedEntry[], pending: readonly ContextEditDraft[], limit = DEFAULT_LIST_LIMIT): { items: ContextItem[]; editable: number; editableTokens: number } {
	const view = new ContextView(entries, pending);
	const editable = entries
		.map((entry) => entry.sourceEntry)
		.filter((source) => view.offLimits(source.id) === null)
		.map((source) => ({
			id: source.id,
			kind: source.message?.role === "toolResult" ? ("tool result" as const) : ("reply" as const),
			tokens: view.tokens(source.id),
			preview: previewOf(source),
		}));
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
	if (list.editable === 0) return "Nothing in your context can be edited yet: only replies and tool results before your latest reply can.";
	const head = `${list.editable} entries (~${list.editableTokens} tokens) can be edited; the ${list.items.length} largest, oldest first:`;
	const lines = list.items.map((item) => `[${item.id}] ${item.kind} · ~${item.tokens} tokens · ${item.preview}`);
	const tail =
		"An edit re-sends everything after the oldest entry it touches, so prefer old, large tool results and send all your edits in one context_edit call.";
	return [head, ...lines, tail].join("\n");
}

/**
 * Checks a batch of edits against the model's current context and turns it into pi drafts. All or nothing: one refused
 * edit refuses the batch, so the model never ends up with half of what it planned.
 */
export type ContextEditPlan = { drafts: ContextEditDraft[]; freedTokens: number } | { refused: string[] };

export function planContextEdits(
	entries: readonly ContextProjectedEntry[],
	pending: readonly ContextEditDraft[],
	edits: readonly ContextEditRequest[],
): ContextEditPlan {
	const view = new ContextView(entries, pending);
	const refused: string[] = [];
	const drafts: ContextEditDraft[] = [];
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
			refused.push(`[${edit.id}]: the action is drop or replace`);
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
	return refused.length > 0 ? { refused } : { drafts, freedTokens };
}

interface ToolSessionContext {
	sessionManager: { buildSessionProjection(): { entries: readonly ContextProjectedEntry[] } };
}

/** The two tools, and the boundary that commits what `context_edit` queued before the next model call. */
export function contextExtension(): ExtensionFactory {
	return (pi) => {
		let pending: ContextEditDraft[] = [];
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
				"List the earlier replies and tool results in your context that context_edit can drop or shorten, largest first, with their ids and rough token counts.",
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
				"Free context space: drop an earlier reply together with its tool results, or replace an earlier tool result with a shorter summary. Ids come from context_list. User messages, and your latest reply with its results, cannot be edited. The edits take effect from your next call; the user's history is kept.",
			promptSnippet: "Drop or shorten earlier replies and tool results to free context",
			promptGuidelines: ["Use context_edit only on entries you no longer need word for word, and send all your edits in one call."],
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
								action: { type: "string", enum: ["drop", "replace"] },
								text: { type: "string", description: "For replace: the shorter text the tool result becomes" },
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
				pending = [...pending, ...plan.drafts];
				const text = `Queued ${plan.drafts.length} edit${plan.drafts.length === 1 ? "" : "s"} (~${plan.freedTokens} tokens freed). They take effect from your next call.`;
				return { content: [{ type: "text" as const, text }], details: plan as ContextEditPlan };
			},
		});
	};
}
