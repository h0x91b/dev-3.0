/**
 * What a chat's branch spent and holds as running totals: each new line is added once, so asking again costs the new
 * lines alone, however long the chat is. Only an edit of an earlier entry looks back, into a few bytes kept per entry
 * (`UsageHistory`); a chat whose history was let go still counts everything else.
 */
import type { HarnessTokens, HarnessUsageLimits } from "../../shared/harness-conversation";
import { tokensOf } from "./context-tokens";
import type { SessionUsage } from "./session-usage";

export type UsageRecord = { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; cacheWrite1h?: unknown; totalTokens?: unknown; cost?: unknown };
export type SubagentUsageRecord = UsageRecord & { priced?: unknown; billing?: unknown };

export const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** pi stores a reply's cost as `{total}`; a subagent's tool result carries its run's cost as a plain number. */
export function costOf(cost: unknown): number {
	return typeof cost === "number" ? count(cost) : cost && typeof cost === "object" ? count((cost as { total?: unknown }).total) : 0;
}

/** What one stored line says about usage; the rest of it stays in the file. */
export interface UsageLine {
	type: string;
	id: string;
	parentId: string | null;
	role?: string;
	/** Rough tokens of a message's content: a later edit may take it out. */
	contentTokens?: number;
	/** A context edit; `tokens`: what it left in place, null when it dropped the entry. */
	edit?: { targetId: string; tokens: number | null };
	/** A limits entry; `value` is undefined for one that names no window. */
	limits?: { value?: HarnessUsageLimits };
	/** Tokens of the meter lines and system text a stamp says it cut. */
	cutTokens?: number;
	spent?: { usage: UsageRecord; provider?: string };
	result?: { cost: number; child?: SubagentUsageRecord };
	reply?: { usage: UsageRecord; provider: string; model?: string };
}

const NO_CONTENT_TOKENS = tokensOf(undefined);
/** pi's ids; all zeros stands for an entry with another kind of id. */
const PI_ID = /^(?!0{8})[0-9a-f]{8}$/;
const COLUMNS = 3;
const FIRST_ENTRIES = 64;
/** A rough size of one kept edit with its target's id. */
const EDIT_BYTES = 200;

/** Every entry of the branch in 12 bytes (id, content tokens, replies up to it), and the newest edit of each edited one. */
class UsageHistory {
	private rows = new Uint32Array(FIRST_ENTRIES * COLUMNS);
	/** Entries whose id is not pi's eight hex digits, by id. */
	private readonly named = new Map<string, number>();
	length = 0;
	readonly edits = new Map<string, { tokens: number; freed: number }>();
	/** Entries edited after the measured reply: their size in it (null: not in it) and now. */
	readonly sinceReply = new Map<string, { before: number | null; after: number }>();

	get bytes(): number {
		return this.rows.byteLength + (this.named.size + this.edits.size + this.sinceReply.size) * EDIT_BYTES;
	}

	add(id: string, tokens: number, replies: number): void {
		const at = this.length * COLUMNS;
		if (at === this.rows.length) {
			const grown = new Uint32Array(this.rows.length * 2);
			grown.set(this.rows);
			this.rows = grown;
		}
		const short = PI_ID.test(id);
		if (!short) this.named.set(id, this.length);
		this.rows[at] = short ? Number.parseInt(id, 16) : 0;
		this.rows[at + 1] = tokens;
		this.rows[at + 2] = replies;
		this.length++;
	}

	copy(): UsageHistory {
		const copy = new UsageHistory();
		copy.rows = this.rows.slice();
		copy.length = this.length;
		for (const [id, at] of this.named) copy.named.set(id, at);
		for (const [id, edit] of this.edits) copy.edits.set(id, { ...edit });
		for (const [id, since] of this.sinceReply) copy.sinceReply.set(id, { ...since });
		return copy;
	}

	find(id: string): { at: number; tokens: number; replies: number } | null {
		let at = this.named.get(id) ?? -1;
		if (PI_ID.test(id)) {
			const key = Number.parseInt(id, 16);
			for (at = this.length - 1; at >= 0 && this.rows[at * COLUMNS] !== key; at--);
		}
		return at < 0 ? null : { at, tokens: this.rows[at * COLUMNS + 1], replies: this.rows[at * COLUMNS + 2] };
	}
}

export class UsageTotals {
	/** The newest line counted. */
	leaf: string | null = null;
	private tokens: HarnessTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	private costs = new Map<string, number>();
	/** The newest reply's provider: what a tool call, a summary or a subagent spends after it goes there. */
	private provider: string | null = null;
	private model: SessionUsage["model"] = null;
	private contextTokens: number | null = null;
	private apiCost = 0;
	private subagentOnSubscription = false;
	private replies = 0;
	private limits: HarnessUsageLimits | undefined;
	private freedTokens = 0;
	/** Taken out since the measured reply: by edits, and by cut meter lines and system text. */
	private editedSince = 0;
	private cutSince = 0;
	/** Assistant messages, those with no usage too, and the entries up to the measured reply. */
	private answers = 0;
	private measured = 0;
	/** Null once it was let go: then an edit cannot be counted. */
	private history: UsageHistory | null = new UsageHistory();

	get historyBytes(): number {
		return this.history?.bytes ?? 0;
	}

	dropHistory(): void {
		this.history = null;
	}

	/** A second one to add to, which leaves this one as it is. */
	copy(): UsageTotals {
		const copy = Object.assign(new UsageTotals(), this);
		copy.tokens = { ...this.tokens };
		copy.costs = new Map(this.costs);
		copy.history = this.history?.copy() ?? null;
		return copy;
	}

	/** Adds the branch's next line; false when that takes the history this chat no longer has, and the totals are void. */
	add(line: UsageLine): boolean {
		this.leaf = line.id;
		if (line.edit && !this.edit(line.edit.targetId, line.edit.tokens)) return false;
		if (line.type === "compaction") this.contextTokens = null;
		if (line.limits) this.limits = line.limits.value;
		this.cutSince += line.cutTokens ?? 0;
		if (line.type !== "context_edit") this.history?.add(line.id, line.contentTokens ?? NO_CONTENT_TOKENS, this.answers + (isAnswer(line) ? 1 : 0));
		if (isAnswer(line)) this.answers++;
		if (line.spent) {
			this.addTokens(line.spent.usage);
			this.charge(line.spent.provider ?? this.provider, costOf(line.spent.usage.cost));
		} else if (line.result) {
			this.charge(this.provider, line.result.cost);
			if (line.result.child) this.addSubagent(line.result.child);
		} else if (line.reply) this.addReply(line.reply);
		return true;
	}

	usage(): SessionUsage {
		return {
			tokens: { ...this.tokens },
			contextTokens: this.contextTokens,
			model: this.model && { ...this.model },
			costByProvider: Object.fromEntries(this.costs),
			apiCost: this.apiCost,
			subagentOnSubscription: this.subagentOnSubscription,
			replies: this.replies,
			freedTokens: this.freedTokens,
			contextFreed: this.contextTokens === null ? 0 : this.editedSince + this.cutSince,
			...(this.limits ? { limits: { ...this.limits } } : {}),
		};
	}

	private addTokens(record: UsageRecord): void {
		this.tokens.input += count(record.input);
		this.tokens.output += count(record.output);
		this.tokens.cacheRead += count(record.cacheRead);
		this.tokens.cacheWrite += count(record.cacheWrite);
		const hour = count(record.cacheWrite1h);
		if (hour) this.tokens.cacheWrite1h = (this.tokens.cacheWrite1h ?? 0) + hour;
	}

	/** With no reply before it there is no sign-in to put it on, and it is not shown. */
	private charge(provider: string | null, cost: number): void {
		if (provider !== null) this.costs.set(provider, (this.costs.get(provider) ?? 0) + cost);
	}

	private addSubagent(child: SubagentUsageRecord): void {
		this.addTokens(child);
		if (child.billing === "subscription") this.subagentOnSubscription = true;
		else if (child.priced === false) return; // No prices for its model: nothing to show.
		else if (child.billing === "api") this.apiCost += costOf(child.cost);
		else this.charge(this.provider, costOf(child.cost));
	}

	private addReply({ usage, provider, model }: NonNullable<UsageLine["reply"]>): void {
		this.addTokens(usage);
		this.provider = provider;
		this.charge(provider, costOf(usage.cost));
		this.model = provider && model ? { provider, id: model } : null;
		this.replies++;
		// A reply that failed before the model answered holds no tokens: the context is the one before it.
		const total = count(usage.totalTokens) || count(usage.input) + count(usage.output) + count(usage.cacheRead) + count(usage.cacheWrite);
		if (total === 0) return;
		this.contextTokens = total;
		this.editedSince = this.cutSince = 0;
		this.history?.sinceReply.clear();
		this.measured = this.history?.length ?? 0;
	}

	/**
	 * An edit counts as freed when it left something in place or came after a newer reply than its target: pi drops a
	 * failed attempt with the same null edit right after it. What it took out of the measured reply's context is the
	 * entry's size in that reply less its size now; an entry newer than that reply was never in it.
	 */
	private edit(targetId: string, left: number | null): boolean {
		const { history } = this;
		if (!history) return false;
		const target = history.find(targetId);
		const known = history.edits.get(targetId);
		const tokens = left ?? 0;
		const freed = target && (left !== null || this.answers > target.replies) ? Math.max(0, target.tokens - tokens) : 0;
		this.freedTokens += freed - (known?.freed ?? 0);
		const since = history.sinceReply.get(targetId);
		const before = since ? since.before : known ? known.tokens : target && target.at < this.measured ? target.tokens : null;
		const took = (after: number) => (before === null ? 0 : Math.max(0, before - after));
		this.editedSince += took(tokens) - (since ? took(since.after) : 0);
		history.sinceReply.set(targetId, { before, after: tokens });
		history.edits.set(targetId, { tokens, freed });
		return true;
	}
}

const isAnswer = (line: UsageLine): boolean => line.type === "message" && line.role === "assistant";
