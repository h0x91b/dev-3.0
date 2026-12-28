/**
 * What a dev3 Agent conversation spent and holds, summed from its session file. The file only grows, so its totals are
 * kept in memory and the next read adds the new lines alone: a long chat's file is tens of megabytes, and it is asked
 * for at the end of every turn (`decisions/2026/12/24/session-usage-running-totals.md`).
 */
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";
import type { HarnessTokens, HarnessUsageLimits } from "../../shared/harness-conversation";
import { traceJob } from "../stall-breadcrumbs";
import { tokensOf } from "./context-tokens";
import { LIMITS_ENTRY_TYPE, STAMP_ENTRY_TYPE } from "./meter";
import { SUBAGENT_TOOL } from "./protocol";
import { findHarnessSessionFile, findHarnessSessionFileLater, headOf, Line, parseLine } from "./transcript";
import { costOf, count, type SubagentUsageRecord, type UsageLine, type UsageRecord, UsageTotals } from "./usage-totals";

/** A conversation's totals as the session file holds them, with cost per provider so a subscription can be left out. */
export interface SessionUsage {
	tokens: HarnessTokens;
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

/** Entries that record a model call of their own: summaries (review 2669 S1) and pi's `usage` entries, as the meter counts them. */
const SPENDING_ENTRIES = new Set(["compaction", "branch_summary", "usage"]);

/** The numbers of a record alone, so its line's text can be let go. */
const numbersOf = ({ input, output, cacheRead, cacheWrite, cacheWrite1h, totalTokens, cost }: UsageRecord): UsageRecord => ({ input: count(input), output: count(output), cacheRead: count(cacheRead), cacheWrite: count(cacheWrite), ...(count(cacheWrite1h) ? { cacheWrite1h: count(cacheWrite1h) } : {}), totalTokens: count(totalTokens), cost: costOf(cost) });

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
	const { head, parsed } = headOf(line);
	if (!head || head.type === "session") return null;
	const out: UsageLine = { type: sharedText(head.type), id: ownText(head.id), parentId: head.parentId && ownText(head.parentId), ...(head.role ? { role: sharedText(head.role) } : {}) };
	if (head.type === "custom") {
		if (bytes.includes(`"${LIMITS_ENTRY_TYPE}"`)) {
			const entry = (parsed ?? parseLine(line)) as { customType?: unknown; data?: unknown } | null;
			if (entry?.customType === LIMITS_ENTRY_TYPE) out.limits = { value: usageLimits(entry.data) };
		}
		if (bytes.includes(`"${STAMP_ENTRY_TYPE}"`)) {
			const stamp = ((parsed ?? parseLine(line)) as { data?: { cut?: { tokens?: unknown }; system?: { tokens?: unknown } } } | null)?.data;
			out.cutTokens = count(stamp?.cut?.tokens) + count(stamp?.system?.tokens);
		}
	} else if (head.type === "context_edit") {
		const entry = parsed ?? parseLine(line, true);
		const replacement = entry?.replacement ? entry.replacement.content : null;
		if (typeof entry?.targetId === "string") out.edit = { targetId: entry.targetId, tokens: replacement === null ? null : tokensOf(replacement) };
	} else if (SPENDING_ENTRIES.has(head.type)) {
		if (!bytes.includes('"usage"')) return out;
		const entry = (parsed ?? parseLine(line)) as { type: string; usage?: UsageRecord; provider?: unknown } | null;
		// A `usage` entry (pi's cache warm) names its provider; a summary takes the reply's before it.
		if (entry?.usage) out.spent = { usage: numbersOf(entry.usage), ...(entry.type === "usage" && typeof entry.provider === "string" ? { provider: entry.provider } : {}) };
	} else if (head.type === "message") {
		// Image bytes are cut: the count sizes an image by its block, and a message may carry megabytes of them.
		const message = (parsed ?? parseLine(line, true))?.message as { role?: string; content?: unknown; usage?: UsageRecord; toolName?: string; details?: unknown; provider?: string; model?: string } | undefined;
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
	/** The file these totals came from: one put in its place has another. */
	inode: number;
	/** Bytes read, up to the end of the last whole line. */
	size: number;
	/** The last bytes read: other bytes there mean the file was written anew. */
	tail: Buffer;
	totals: UsageTotals;
}

const READ_BYTES = 1024 * 1024;
const TAIL_BYTES = 256;
/** Chats whose totals are kept, a few kilobytes each; the one read longest ago goes first. */
const MAX_KEPT_CHATS = 10_000;
/** What all chats keep to count an edit of an earlier entry, 12 bytes an entry; past it a chat keeps its totals alone. */
const MAX_HISTORY_BYTES = 64 * 1024 * 1024;
const sessions = new Map<string, Promise<{ read: ReadSession; usage: SessionUsage }>>();
/** Chats that keep their history, the one read longest ago first. */
const histories = new Map<string, { totals: UsageTotals; bytes: number }>();
let historyBytes = 0;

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

/** The file's lines from `from` on; `open` is the last one while it has no line break yet: read again next time. */
async function linesFrom(file: FileHandle, from: number, size: number): Promise<{ lines: UsageLine[]; open: UsageLine | null; end: number }> {
	const lines: UsageLine[] = [];
	let end = from;
	let position = from;
	let unfinished: Buffer[] = [];
	while (position < size) {
		const chunk = await bytesAt(file, position, Math.min(READ_BYTES, size - position));
		if (chunk.length === 0) break;
		position += chunk.length;
		let start = 0;
		for (let at = chunk.indexOf(0x0a); at >= 0; at = chunk.indexOf(0x0a, start)) {
			const piece = chunk.subarray(start, at);
			const bytes = unfinished.length > 0 ? Buffer.concat([...unfinished, piece]) : piece;
			unfinished = [];
			const line = bytes.length > 0 ? usageLineOf(bytes) : null;
			if (line) lines.push(line);
			end += bytes.length + 1;
			start = at + 1;
		}
		if (start < chunk.length) unfinished.push(chunk.subarray(start));
	}
	return { lines, open: unfinished.length > 0 ? usageLineOf(Buffer.concat(unfinished)) : null, end };
}

/** The lines the branch of the last one adds after `leaf`, oldest first; null when it does not go on from `leaf`. */
function branchOf(lines: readonly UsageLine[], leaf: string | null): UsageLine[] | null {
	const branch: UsageLine[] = [];
	let wanted: string | null | undefined;
	for (let at = lines.length - 1; at >= 0 && wanted !== null; at--) {
		if (wanted !== undefined && lines[at].id !== wanted) continue;
		branch.push(lines[at]);
		wanted = lines[at].parentId;
	}
	if (leaf !== null && wanted !== undefined && wanted !== leaf) return null; // `undefined`: no new line at all.
	return branch.reverse();
}

/** `totals` with the branch these lines are on; false when only the whole file can tell. */
function addLines(totals: UsageTotals, lines: readonly UsageLine[]): boolean {
	const branch = branchOf(lines, totals.leaf);
	return branch !== null && branch.every((line) => totals.add(line));
}

/** `known` with the lines written since, or the whole file when it is not the one `known` came from. */
async function readOn(file: FileHandle, known: ReadSession | null): Promise<{ read: ReadSession; usage: SessionUsage }> {
	const { ino, size } = await file.stat();
	const same = known !== null && known.inode === ino && known.size <= size && known.tail.equals(await bytesAt(file, known.size - known.tail.length, known.tail.length));
	if (same && known.size === size) return { read: known, usage: known.totals.usage() };
	const from = same ? known.size : 0;
	const { lines, open, end } = await linesFrom(file, from, size);
	const tail = await bytesAt(file, Math.max(0, end - TAIL_BYTES), Math.min(TAIL_BYTES, end));
	const totals = same ? known.totals : new UsageTotals();
	// Another branch, or an edit after the history was let go: once more from the start.
	if (!addLines(totals, lines)) return readOn(file, null);
	const read = { inode: ino, size: end, tail, totals };
	if (!open) return { read, usage: totals.usage() };
	// The write in progress counts now, on a copy: its line comes again, whole.
	let now = totals.copy();
	if (!addLines(now, [open])) {
		const all = from === 0 ? lines : (await linesFrom(file, 0, end)).lines;
		addLines((now = new UsageTotals()), [...all, open]);
	}
	return { read, usage: now.usage() };
}

function forget(path: string): void {
	sessions.delete(path);
	historyBytes -= histories.get(path)?.bytes ?? 0;
	histories.delete(path);
}

/** Holds what is kept to its limits, the chat just read last in line. */
function keep(path: string, totals: UsageTotals): void {
	historyBytes -= histories.get(path)?.bytes ?? 0;
	histories.delete(path);
	const bytes = totals.historyBytes;
	if (bytes > 0) {
		histories.set(path, { totals, bytes });
		historyBytes += bytes;
	}
	for (const [oldest, history] of histories) {
		if (historyBytes <= MAX_HISTORY_BYTES) break;
		history.totals.dropHistory();
		historyBytes -= history.bytes;
		histories.delete(oldest);
	}
	for (const oldest of sessions.keys()) {
		if (sessions.size <= MAX_KEPT_CHATS) break;
		forget(oldest);
	}
}

/** The chat's totals, the new lines added to what an earlier read kept. One read of a file at a time. */
async function sessionUsage(path: string, file: FileHandle): Promise<SessionUsage> {
	const before = sessions.get(path) ?? Promise.resolve(null);
	const reading = before.catch(() => null).then((known) => readOn(file, known?.read ?? null));
	sessions.delete(path);
	sessions.set(path, reading);
	try {
		const { read, usage } = await reading;
		if (sessions.has(path)) keep(path, read.totals);
		return usage;
	} catch (error) {
		if (sessions.get(path) === reading) forget(path);
		throw error;
	}
}

/** Sessions whose file was found once. */
const sessionsSeen = new Set<string>();
const MAX_SESSIONS_SEEN = 1_000;

/**
 * Sums every reply on the active branch, compacted ones included. What a codemode call, a compaction or a branch
 * summary spent goes to the reply before it, on that reply's provider; a subagent's follows its own `billing`.
 * The context is the newest answered reply's request, unknown when a compaction is newer than it.
 */
export async function readHarnessUsage(dir: string, sessionId: string): Promise<SessionUsage> {
	// A chat that has begun is read on every reply: its folder is then listed off this thread, as the file is read.
	const key = join(dir, sessionId);
	const begun = sessionsSeen.has(key);
	const path = begun ? await findHarnessSessionFileLater(dir, sessionId) : findHarnessSessionFile(dir, sessionId);
	if (path && !begun) {
		if (sessionsSeen.size >= MAX_SESSIONS_SEEN) sessionsSeen.clear();
		sessionsSeen.add(key);
	}
	if (!path) return new UsageTotals().usage();
	const file = await open(path, "r");
	try {
		return await traceJob("harness usage", () => sessionUsage(path, file));
	} finally {
		await file.close();
	}
}
