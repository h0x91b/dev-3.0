/**
 * What a dev3 Agent conversation spent and holds, summed from its session file. The file only grows, so what each line
 * says about usage is kept in memory and the next read takes the new lines alone: a long chat's file is tens of
 * megabytes, and it is asked for at the end of every turn.
 */
import { type FileHandle, open } from "node:fs/promises";
import type { HarnessUsageLimits } from "../../shared/harness-conversation";
import { tokensOf } from "./context-tokens";
import { LIMITS_ENTRY_TYPE, STAMP_ENTRY_TYPE } from "./meter";
import { SUBAGENT_TOOL } from "./protocol";
import { ContextEdits, findHarnessSessionFile, headOf, Line, parseLine } from "./transcript";

/** A conversation's totals as the session file holds them, with cost per provider so a subscription can be left out. */
export interface SessionUsage {
	tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextTokens: number | null;
	model: { provider: string; id: string } | null;
	costByProvider: Record<string, number>;
	/** What subagents billed to an API key spent: real money, whichever sign-in the session's own replies use (H9). */
	apiCost: number;
	/** A subagent ran on a subscription, so its list-price cost is left out. */
	subagentOnSubscription: boolean;
	replies: number;
	/** What the agent's context edits took out, by the same rough count its tools report. */
	freedTokens: number;
	/** The part of `contextTokens` the agent's edits committed after that reply took out, old meter lines included, by the same rough count; 0 without a context. */
	contextFreed: number;
	/** The newest limits recorded with the window they belong to (`recordMeterLimits`). */
	limits?: HarnessUsageLimits;
}

/** The token points of a limits entry that names its window; undefined for any other. */
function usageLimits(data: unknown): HarnessUsageLimits | undefined {
	const { soft, compactsAt, window } = (data ?? {}) as { soft?: unknown; compactsAt?: unknown; window?: unknown };
	if (typeof soft !== "number" || typeof window !== "number") return undefined;
	return { window, cleanupAt: Math.round(soft * window), compactAt: typeof compactsAt === "number" ? Math.round(compactsAt * window) : null };
}

type UsageRecord = { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; totalTokens?: unknown; cost?: unknown };
type SubagentUsageRecord = UsageRecord & { priced?: unknown; billing?: unknown };

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/** pi stores a reply's cost as `{total}`; a subagent's tool result carries its run's cost as a plain number. */
function costOf(cost: unknown): number {
	return typeof cost === "number" ? count(cost) : cost && typeof cost === "object" ? count((cost as { total?: unknown }).total) : 0;
}

function addTokens(usage: SessionUsage, record: UsageRecord): void {
	usage.tokens.input += count(record.input);
	usage.tokens.output += count(record.output);
	usage.tokens.cacheRead += count(record.cacheRead);
	usage.tokens.cacheWrite += count(record.cacheWrite);
}

/** Entries that record a model call of their own: summaries (review 2669 S1) and pi's `usage` entries, as the meter counts them. */
const SPENDING_ENTRIES = new Set(["compaction", "branch_summary", "usage"]);

/** What one stored line says about usage; the rest of it stays in the file. */
interface UsageLine {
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

/** The numbers of a record alone, so its line's text can be let go. */
const numbersOf = ({ input, output, cacheRead, cacheWrite, totalTokens, cost }: UsageRecord): UsageRecord => ({ input: count(input), output: count(output), cacheRead: count(cacheRead), cacheWrite: count(cacheWrite), totalTokens: count(totalTokens), cost: costOf(cost) });

/** A copy: text cut from a line's head would keep that head in memory. */
const ownText = (text: string): string => Buffer.from(text).toString();

/** The few types and roles there are, one copy each. */
const sharedTexts = new Map<string, string>();
function sharedText(text: string): string {
	let own = sharedTexts.get(text);
	if (own === undefined) sharedTexts.set((own = ownText(text)), own);
	return own;
}

function usageLineOf(bytes: Buffer): UsageLine | null {
	const line = new Line([bytes]);
	const { head } = headOf(line);
	if (!head || head.type === "session") return null;
	const out: UsageLine = { type: sharedText(head.type), id: ownText(head.id), parentId: head.parentId && ownText(head.parentId), ...(head.role ? { role: sharedText(head.role) } : {}) };
	if (head.type === "custom") {
		if (bytes.includes(`"${LIMITS_ENTRY_TYPE}"`)) {
			const entry = parseLine(line) as { customType?: unknown; data?: unknown } | null;
			if (entry?.customType === LIMITS_ENTRY_TYPE) out.limits = { value: usageLimits(entry.data) };
		}
		if (bytes.includes(`"${STAMP_ENTRY_TYPE}"`)) {
			const stamp = (parseLine(line) as { data?: { cut?: { tokens?: unknown }; system?: { tokens?: unknown } } } | null)?.data;
			out.cutTokens = count(stamp?.cut?.tokens) + count(stamp?.system?.tokens);
		}
	} else if (head.type === "context_edit") {
		const entry = parseLine(line, true);
		const replacement = entry?.replacement ? entry.replacement.content : null;
		if (typeof entry?.targetId === "string") out.edit = { targetId: entry.targetId, tokens: replacement === null ? null : tokensOf(replacement) };
	} else if (SPENDING_ENTRIES.has(head.type)) {
		if (!bytes.includes('"usage"')) return out;
		const entry = parseLine(line) as { type: string; usage?: UsageRecord; provider?: unknown } | null;
		// A `usage` entry (pi's cache warm) names its provider; a summary takes the reply's before it.
		if (entry?.usage) out.spent = { usage: numbersOf(entry.usage), ...(entry.type === "usage" && typeof entry.provider === "string" ? { provider: entry.provider } : {}) };
	} else if (head.type === "message") {
		// Image bytes are cut: the count sizes an image by its block, and a message may carry megabytes of them.
		const message = parseLine(line, true)?.message as { role?: string; content?: unknown; usage?: UsageRecord; toolName?: string; details?: unknown; provider?: string; model?: string } | undefined;
		out.contentTokens = tokensOf(message?.content);
		if (head.role === "toolResult") {
			// A subagent stores its run's in `details`; only dev3's subagent tool is read (review 2665 D7).
			const child = message?.toolName === SUBAGENT_TOOL ? (message.details as { usage?: SubagentUsageRecord } | undefined)?.usage : undefined;
			// A codemode call stores its model's usage on the result, on the session's own sign-in.
			const cost = costOf(message?.usage?.cost);
			if (child || cost) out.result = { cost, ...(child ? { child: { ...numbersOf(child), priced: child.priced, billing: child.billing } } : {}) };
		} else if (message?.role === "assistant" && message.usage) out.reply = { usage: numbersOf(message.usage), provider: message.provider ?? "", ...(message.model ? { model: message.model } : {}) };
	}
	return out;
}

/** A session file as far as it was read. */
interface ReadSession {
	/** The file these lines came from: one put in its place has another. */
	inode: number;
	/** Bytes read, up to the end of the last whole line. */
	size: number;
	/** The last bytes read: other bytes there mean the file was written anew. */
	tail: Buffer;
	lines: UsageLine[];
	/** The last line while it has no line break yet: read again next time. */
	open: UsageLine | null;
}

const READ_BYTES = 1024 * 1024;
const TAIL_BYTES = 256;
/** Lines kept over all chats, a few hundred bytes each; the chat read longest ago goes first. */
const MAX_KEPT_LINES = 150_000;
const sessions = new Map<string, Promise<ReadSession>>();
const keptLines = new Map<string, number>();

async function bytesAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
	const bytes = Buffer.alloc(length);
	let filled = 0;
	while (filled < length) {
		const { bytesRead } = await file.read(bytes, filled, length - filled, position + filled);
		if (bytesRead === 0) break;
		filled += bytesRead;
	}
	return bytes.subarray(0, filled);
}

/** `known` with the lines written since, or the whole file when it is not the one `known` came from. */
async function readOn(file: FileHandle, known: ReadSession | null): Promise<ReadSession> {
	const { ino, size } = await file.stat();
	const same = known && known.inode === ino && known.size <= size && known.tail.equals(await bytesAt(file, known.size - known.tail.length, known.tail.length));
	const read: ReadSession = same ? known : { inode: ino, size: 0, tail: Buffer.alloc(0), lines: [], open: null };
	let position = read.size;
	let unfinished: Buffer[] = [];
	while (position < size) {
		const chunk = await bytesAt(file, position, Math.min(READ_BYTES, size - position));
		if (chunk.length === 0) break;
		position += chunk.length;
		let start = 0;
		for (let end = chunk.indexOf(0x0a); end >= 0; end = chunk.indexOf(0x0a, start)) {
			const piece = chunk.subarray(start, end);
			const bytes = unfinished.length > 0 ? Buffer.concat([...unfinished, piece]) : piece;
			unfinished = [];
			const line = bytes.length > 0 ? usageLineOf(bytes) : null;
			if (line) read.lines.push(line);
			read.size += bytes.length + 1;
			start = end + 1;
		}
		if (start < chunk.length) unfinished.push(chunk.subarray(start));
	}
	read.open = unfinished.length > 0 ? usageLineOf(Buffer.concat(unfinished)) : null;
	read.tail = await bytesAt(file, Math.max(0, read.size - TAIL_BYTES), Math.min(TAIL_BYTES, read.size));
	return read;
}

/** The file's lines, the new ones added to what an earlier read kept. One read of a file at a time. */
function sessionLines(path: string, file: FileHandle): Promise<ReadSession> {
	const before = sessions.get(path);
	const reading = (before ?? Promise.resolve(null)).catch(() => null).then((known) => readOn(file, known));
	sessions.delete(path);
	sessions.set(path, reading);
	return reading.then((read) => {
		keptLines.delete(path);
		keptLines.set(path, read.lines.length);
		let kept = [...keptLines.values()].reduce((sum, lines) => sum + lines, 0);
		for (const [oldest, lines] of keptLines) {
			if (kept <= MAX_KEPT_LINES || oldest === path) break;
			kept -= lines;
			keptLines.delete(oldest);
			sessions.delete(oldest);
		}
		return read;
	}, (error) => {
		if (sessions.get(path) === reading) sessions.delete(path);
		throw error;
	});
}

/**
 * Sums every reply on the active branch, compacted ones included. What a codemode call, a compaction or a branch
 * summary spent goes to the reply before it, on that reply's provider; a subagent's follows its own `billing`.
 * The context is the newest answered reply's request, unknown when a compaction is newer than it.
 */
export async function readHarnessUsage(dir: string, sessionId: string): Promise<SessionUsage> {
	const path = findHarnessSessionFile(dir, sessionId);
	if (!path) return emptyUsage();
	const file = await open(path, "r");
	try {
		const { lines, open: last } = await sessionLines(path, file);
		return usageOf(last ? [...lines, last] : lines);
	} finally {
		await file.close();
	}
}

const emptyUsage = (): SessionUsage => ({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costByProvider: {}, apiCost: 0, subagentOnSubscription: false, replies: 0, freedTokens: 0, contextFreed: 0 });

function usageOf(lines: readonly UsageLine[]): SessionUsage {
	const usage = emptyUsage();
	let wanted: string | null | undefined;
	let compactedSince = false;
	let contextFound = false;
	let calledCost = 0;
	let limitsFound = false;
	let cutTokens = 0;
	// Context edits by target, newest first, as the transcript reads them: the target comes later in this walk.
	const contextEdits = new ContextEdits<number>();
	const sinceContext = new FreedSinceContext();
	for (let at = lines.length - 1; at >= 0; at--) {
		const line = lines[at];
		if (wanted !== undefined && line.id !== wanted) continue;
		wanted = line.parentId;
		if (line.type === "compaction" && !contextFound) compactedSince = true;
		if (line.limits && !limitsFound) {
			limitsFound = true;
			if (line.limits.value) usage.limits = line.limits.value;
		}
		if (!contextFound && !compactedSince) cutTokens += line.cutTokens ?? 0;
		let entryTokens: number | null = null;
		if (line.edit) {
			contextEdits.edit(line.edit.targetId, line.edit.tokens);
			sinceContext.edit(line.edit.targetId, line.edit.tokens ?? 0, !contextFound && !compactedSince);
		} else if (line.type !== "context_edit") {
			const edit = contextEdits.agentEdit(line.id);
			if (edit || sinceContext.targets(line.id)) entryTokens = line.contentTokens ?? tokensOf(undefined);
			if (edit) usage.freedTokens += Math.max(0, (entryTokens ?? 0) - (edit.replacement ?? 0));
			if (line.type === "message" && line.role === "assistant") contextEdits.passReply();
		}
		if (line.spent) {
			addTokens(usage, line.spent.usage);
			const { provider } = line.spent;
			if (provider !== undefined) usage.costByProvider[provider] = (usage.costByProvider[provider] ?? 0) + costOf(line.spent.usage.cost);
			else calledCost += costOf(line.spent.usage.cost);
		} else if (line.result) {
			calledCost += line.result.cost;
			const { child } = line.result;
			if (child) {
				addTokens(usage, child);
				if (child.billing === "subscription") usage.subagentOnSubscription = true;
				else if (child.priced === false) {
					// No prices for its model: nothing to show.
				} else if (child.billing === "api") usage.apiCost += costOf(child.cost);
				else calledCost += costOf(child.cost);
			}
		} else if (line.reply) {
			const { usage: spent, provider, model } = line.reply;
			addTokens(usage, spent);
			usage.costByProvider[provider] = (usage.costByProvider[provider] ?? 0) + costOf(spent.cost) + calledCost;
			calledCost = 0;
			if (usage.replies === 0 && provider && model) usage.model = { provider, id: model };
			// A reply that failed before the model answered holds no tokens: the context is the one before it.
			const total = count(spent.totalTokens) || count(spent.input) + count(spent.output) + count(spent.cacheRead) + count(spent.cacheWrite);
			if (!contextFound && total > 0) {
				contextFound = true;
				if (!compactedSince) usage.contextTokens = total;
			}
			usage.replies++;
		}
		// After the reply branch: the measured reply is itself part of the context it measured.
		if (entryTokens !== null) sinceContext.reach(line.id, entryTokens, contextFound);
		if (wanted === null) break;
	}
	usage.contextFreed = usage.contextTokens === null ? 0 : sinceContext.freed + cutTokens;
	return usage;
}

/**
 * What the agent's edits committed after the measured reply took out of that reply's context, read backwards: each
 * target's size then (its earlier edit, else its original) less its size after the newest edit. A target newer than
 * the measured reply was never counted in it, so it frees nothing here; neither does pi's omission of a failed attempt,
 * which always targets an entry newer than the last answered reply.
 */
class FreedSinceContext {
	private readonly after = new Map<string, number>();
	freed = 0;

	/** `fresh`: committed after the measured reply. An older edit of a fresh target is the size the reply saw. */
	edit(targetId: string, tokens: number, fresh: boolean): void {
		const after = this.after.get(targetId);
		if (fresh) {
			if (after === undefined) this.after.set(targetId, tokens);
		} else if (after !== undefined) this.settle(targetId, tokens, after);
	}

	targets(id: string): boolean {
		return this.after.has(id);
	}

	/** The target's own entry; `measured`: it is the measured reply or older. */
	reach(id: string, tokens: number, measured: boolean): void {
		const after = this.after.get(id);
		if (after === undefined) return;
		if (measured) this.settle(id, tokens, after);
		else this.after.delete(id);
	}

	private settle(id: string, before: number, after: number): void {
		this.freed += Math.max(0, before - after);
		this.after.delete(id);
	}
}
