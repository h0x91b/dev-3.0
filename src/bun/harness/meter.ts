/**
 * The model's meter (design note §7, "give the model a meter"): before every model call the agent sees where it
 * stands, as one line that is never stored in the session. Only what cannot be read back later, the clock and the
 * user's presence, is: a stamp entry the model never sees keeps those words for that call.
 *
 * The request stays append-only, which a provider's prompt cache needs (review 2662 B1): each past call's meter is
 * re-created at its own place with the same bytes, a pure function of what came before it, and the fresh one goes
 * last. Only a context edit, which re-sends what follows it anyway, takes the old lines after it out (`meter-cut.ts`).
 * `meterAt` is the seam anything that later manages the context for the model reads its numbers from.
 */

import type { ContextEditDraft, ContextProjectedEntry } from "./context-edit";
import { planOldResults } from "./old-results";
import { isSubscriptionSignIn } from "../../shared/harness-accounts";
/** The soft limit the meter names, and where pi compacts; null when the account's own pi settings decide that (review 2690 N2). */
export interface SoftLimit {
	soft: number;
	compactsAt: number | null;
	/** Where the cleanup ends, as a fraction of the window; absent: half the soft limit. */
	target?: number;
	/** The window these are fractions of, for limits set in tokens: the usage panel shows those. */
	window?: number;
	/** The same in tokens, as lines of words 8 and later name and compare them; absent while the window is unknown. */
	points?: TokenPoints;
}

/** What the agent is told of its context's size, in tokens alone: a percentage only makes it ask "of what". */
export interface TokenPoints {
	/** What counts as full, as in the user's own gauges: where the chat compacts, or the window where it never does. */
	full: number;
	soft: number;
	target: number;
	/** Where pi compacts; null when it does not. */
	compactsAt: number | null;
}
import { branchFacts, firstFrom } from "./branch-facts";
import { type Fold, folded } from "./branch-fold";
import { type CleanupEvent, type CleanupLimits, type CleanupState, cleanupAfter, cleanupUnder, MAX_BATCHES, MAX_IDLE_REPLIES, MAX_SMALL_BATCHES, NO_CLEANUP } from "./cleanup";
import { contextRewritten } from "./context-rewrite";
import { type CallCount, confirmedTokens, type ContextNow, countCall, failedReply, type LinesOut, modelKeyOf, type RequestLedger, standsTo } from "./context-projection";
import { type CountedMessage, type CountModel, countModel, messageKey, messageParts, sumOf } from "./context-tokens";
import { type CutEntry, cutReplies, editedSinceRequest } from "./meter-cut";
import { SUBAGENT_EXTENSION } from "./subagents";
import { appendsSystemText, asOnePrompt, nextSystemCut, type PlacedCut, sectionUse, systemTokens, withoutSuperseded } from "./system-cut";
import { asChanges, sectionStatements } from "./system-changes";
import { SUBAGENT_TOOL } from "./protocol";
import type { ExtensionFactory } from "./turn";

export const METER_CUSTOM_TYPE = "dev3-meter";
/** A custom entry with the soft limit the meter used from there on; the model never sees it. */
export const LIMITS_ENTRY_TYPE = "dev3-context-limits";

/** A custom entry with the reminders the meter carries from there on (response style, user profile check); the model never sees the entry. */
export const STYLE_ENTRY_TYPE = "dev3-meter-style";

/** A custom entry per model call with the time words of its line; the model never sees the entry. */
export const STAMP_ENTRY_TYPE = "dev3-meter-stamp";

export interface Meter {
	/** The user's messages so far in the session, compacted ones included. */
	message: number;
	/** Model calls since the latest user message, this one included. */
	call: number;
	/** Tokens the context held at the last reply before this call; null when there is none in view. */
	contextTokens: number | null;
	/** What the line measures it against: words 8 and later name the full point, older ones the window. */
	contextWindow: number | null;
	/** What the session cost the user so far, in USD; null when nothing shown was priced. */
	costUsd: number | null;
}

interface Usage {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	totalTokens?: unknown;
	cost?: { total?: unknown };
}

/** The fields of pi's agent messages the meter reads. */
export interface MeterMessage {
	role: string;
	timestamp?: number;
	stopReason?: string;
	/** A reply's provider: whether its spend is the user's bill depends on that sign-in (review 2671 W1). */
	provider?: string;
	/** A reply's usage; on a tool result, what the tool spent on models itself (codemode's `models.*`). */
	usage?: Usage;
	/** A tool result's tool. */
	toolName?: string;
	/** A tool result's details: a subagent puts its own run's usage here (H9). */
	details?: unknown;
}

/** Which spend the meter shows. */
export interface MeterPricing {
	/**
	 * Providers the account reaches through a subscription: their list prices are not what the user pays (review 2662
	 * W3). Each spend is judged by its own provider, so a model switch changes no past line (review 2671 W1).
	 */
	subscriptions: ReadonlySet<string>;
	/** The name of dev3's own subagent tool in this session; null when another extension holds the name (review 2665 D7). */
	subagentTool: string | null;
}

interface BranchEntry {
	id?: string;
	type: string;
	/** What a `context_edit` changes. */
	targetId?: string;
	message?: MeterMessage;
	/** What a compaction, branch summary or `usage` entry spent on its own model call. */
	usage?: Usage;
	/** A `usage` entry's own provider; a compaction or branch summary names none and takes the reply's before it. */
	provider?: string;
	customType?: string;
	data?: unknown;
}

/**
 * What a limits entry stores; the first one on a branch also keeps what the lines before it were written with.
 * `repeat` marks lines that name the soft limit on every line at or above it; an entry without it, from an older
 * build, keeps its lines naming the limit only where it was crossed, as they were sent. `words` is the version of the
 * soft-limit words its lines carry; an entry without it wrote version 1. `shown`: the window its lines name, kept once a
 * user's own ceiling moved it, with `shownBefore` for every line before; without it lines name the model's current window.
 */
export interface LimitsRecord extends SoftLimit {
	before?: SoftLimit;
	repeat?: true;
	words?: MeterWords;
	shown?: number;
	shownBefore?: number;
}

/**
 * The soft-limit words new lines are written with; 2 names context_fold, 3 a one-pass cleanup target at 3/7 of the soft
 * limit, 4 the same words aiming at half of it, 5 a cleanup that stays on below the soft limit until a reading at that
 * target (`cleanup.ts`), 6 the same without naming compact, a tool the agent no longer has, 7 the distance to the target
 * from the projection after an edit, outside a cleanup too, 8 tokens alone, measured against {@link TokenPoints.full}
 * rather than the window. Lines already sent keep their version, so the prompt cache
 * holds: pi appends the tool's removal and leaves the sent prefix alone.
 */
export type MeterWords = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export const METER_WORDS: MeterWords = 8;

/** The limits one meter line was written with, whether it repeats the soft-limit words, and which words. */
export interface LineLimits extends SoftLimit {
	repeat: boolean;
	words: MeterWords;
	/** The window the line names, where it is pinned. */
	shown?: number;
	/** Where the conversation's cleanup stood at that line; words 5 and later say nothing without it. */
	cleanup?: CleanupState;
}

function limitsRecordOf(entry: BranchEntry): LimitsRecord | null {
	if (entry.type !== "custom" || entry.customType !== LIMITS_ENTRY_TYPE) return null;
	const data = entry.data as Partial<LimitsRecord> | undefined;
	return typeof data?.soft === "number" ? (data as LimitsRecord) : null;
}

const sameLimits = (a: SoftLimit, b: SoftLimit) => a.soft === b.soft && a.compactsAt === b.compactsAt && a.target === b.target && a.window === b.window && samePoints(a.points, b.points);
const samePoints = (a: TokenPoints | undefined, b: TokenPoints | undefined) => a?.full === b?.full && a?.soft === b?.soft && a?.target === b?.target && a?.compactsAt === b?.compactsAt;

/** A record as its lines read it: one with points as fractions of what counts as full, which then stands for the window. */
function onFull(record: LimitsRecord): LimitsRecord {
	const { points } = record;
	if ((record.words ?? 1) < 8 || !points) return record;
	const share = (value: number) => value / points.full;
	return { ...record, soft: share(points.soft), target: share(points.target), compactsAt: points.compactsAt === null ? null : share(points.compactsAt), shown: points.full };
}

/**
 * Pins the limits this turn's meter lines use, so a changed setting or default never rewrites a line already sent and the
 * prompt cache holds: only lines after the entry change. Appends nothing while they still match the newest entry.
 * `windows`: the one the turn runs on and the one it would without the user's own ceiling; the first difference pins it.
 */
export function recordMeterLimits(
	manager: { getBranch(): unknown[]; appendCustomEntry(customType: string, data?: unknown): string },
	current: SoftLimit,
	before: SoftLimit,
	windows?: { now: number; standard: number },
): boolean {
	const records = (manager.getBranch() as BranchEntry[]).flatMap((entry) => limitsRecordOf(entry) ?? []);
	const latest = records[records.length - 1];
	const pinned = records.some((record) => record.shown !== undefined);
	const shown = windows && (pinned || windows.now !== windows.standard) ? windows.now : undefined;
	if (latest?.repeat && (latest.words ?? 1) === METER_WORDS && sameLimits(latest, current) && latest.shown === shown) return false;
	const tokenBased = { ...(current.target !== undefined ? { target: current.target } : {}), ...(current.window !== undefined ? { window: current.window } : {}), ...(current.points ? { points: current.points } : {}) };
	const record: LimitsRecord = { soft: current.soft, compactsAt: current.compactsAt, ...tokenBased, repeat: true, words: METER_WORDS, ...(shown !== undefined ? { shown } : {}), ...(shown !== undefined && !pinned ? { shownBefore: windows?.standard } : {}) };
	manager.appendCustomEntry(LIMITS_ENTRY_TYPE, latest ? record : { ...record, before: { soft: before.soft, compactsAt: before.compactsAt } });
	return true;
}

const styleOf = (entry: BranchEntry): string | null => {
	if (entry.type !== "custom" || entry.customType !== STYLE_ENTRY_TYPE) return null;
	const text = (entry.data as { text?: unknown } | undefined)?.text;
	return typeof text === "string" ? text : null;
};

/** The reminder texts pinned on this branch so far, oldest first. */
export const pinnedMeterStyles = (manager: { getBranch(): unknown[] }): string[] => (manager.getBranch() as BranchEntry[]).flatMap((entry) => styleOf(entry) ?? []);

/**
 * Pins the reminders (the style, and the user profile check while a profile has something to check) for the lines from
 * here on, as their exact text: a changed setting, or new words in a later build, never rewrites a line already sent.
 * Its own entry, because a limits entry restarts a running cleanup.
 */
export function recordMeterStyle(manager: { getBranch(): unknown[]; appendCustomEntry(customType: string, data?: unknown): string }, text: string): boolean {
	const pinned = pinnedMeterStyles(manager);
	if (pinned[pinned.length - 1] === text) return false;
	manager.appendCustomEntry(STYLE_ENTRY_TYPE, { text });
	return true;
}

/**
 * What one call's line cannot re-create later, fixed as the call is made: no later timezone, clock or wording changes
 * it. `size` and `now` are dev3's count of that request ({@link CallCount}); an older build stored neither.
 */
export interface MeterStamp extends Partial<CallCount> {
	text: string;
	/** The local day it was made on, `YYYY-MM-DD`. */
	day: string;
	/** When the turn began, epoch ms: a turn resumed by a new worker counts on from it. */
	turnAt: number;
	/** The reminder to update the user this call's line ends with, word for word (`progress.ts`). */
	progress?: string;
	/** The hint to hand the digging to a subagent, word for word (`delegation.ts`). */
	delegate?: string;
	/** What a turn in a large chat starts with, word for word (`delegation.ts`). */
	largeChat?: string;
	/** A later call of a turn: its line holds the context's size, the time and what needs acting on, no reminder of the style. */
	brief?: true;
}

export function stampOf(entry: { type: string; customType?: string; data?: unknown }): MeterStamp | null {
	if (entry.type !== "custom" || entry.customType !== STAMP_ENTRY_TYPE) return null;
	const data = entry.data as Partial<MeterStamp> | undefined;
	return typeof data?.text === "string" && typeof data.day === "string" && typeof data.turnAt === "number" ? (data as MeterStamp) : null;
}

const two = (value: number) => String(value).padStart(2, "0");

/** A span as the meter writes it: 14s, 2m14s, 1h05m. */
export function span(ms: number): string {
	const seconds = Math.max(0, Math.floor(ms / 1_000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	return minutes < 60 ? `${minutes}m${two(seconds % 60)}s` : `${Math.floor(minutes / 60)}h${two(minutes % 60)}m`;
}

/** Below this the user counts as here, and the line says nothing of them. */
const AWAY_AFTER_SECONDS = 10 * 60;

/** That the user has been away from the machine for more than ten minutes, or "": here, or not known. */
export function awayWords(idleSeconds: number | null | undefined): string {
	if (idleSeconds === null || idleSeconds === undefined || idleSeconds <= AWAY_AFTER_SECONDS) return "";
	const minutes = Math.floor(idleSeconds / 60);
	if (minutes < 60) return `user away ${minutes}m`;
	return minutes < 48 * 60 ? `user away ${Math.floor(minutes / 60)}h ${minutes % 60}m` : `user away ${Math.floor(minutes / 1_440)}d`;
}

const cutOf = (entry: CutEntry) => stampOf(entry as BranchEntry)?.cut ?? null;

interface BranchMarks {
	/** The system cuts the branch's calls made, in order. */
	systemCuts: PlacedCut[];
	/** The newest call that sent every changed section whole, as builds before {@link CallCount.changes} did. */
	wholeUntil: number;
	/** Each reply's stamp, by the reply's key. */
	stamps: Map<string, MeterStamp>;
	/** The stamp written since the newest reply: the call being made. */
	pending: MeterStamp | null;
	/** The newest stamp, answered or not. */
	sent: MeterStamp | null;
	/** The turn whose whole line the model still has before it: null again with a message of the user's own or a compaction. */
	told: number | null;
	/** The replies whose line named the day it was sent on. */
	dated: { index: number; key: string; id?: string; day: string }[];
	limits: { index: number; value: LimitsRecord }[];
	styles: { index: number; value: string }[];
}

/** What dev3 or another agent sent into a turn. An answer and a discussion bring the user's own words. */
const DEV3_TRAFFIC = /^(?:<dev3-|\[dev3 |\[dev3\] (?!The user answered |Discussion ))/;

function messageWords(message: MeterMessage): string {
	const { content } = message as { content?: unknown };
	if (typeof content === "string") return content;
	const first = Array.isArray(content) ? (content as { type?: string; text?: string }[]).find(({ type }) => type === "text") : undefined;
	return first?.text ?? "";
}

const MARKS: Fold<BranchEntry, BranchMarks> = {
	start: () => ({ systemCuts: [], wholeUntil: -1, stamps: new Map(), pending: null, sent: null, told: null, dated: [], limits: [], styles: [] }),
	add(marks, entry, index) {
		if (entry.type === "custom") {
			const stamp = stampOf(entry);
			if (stamp) {
				marks.pending = marks.sent = stamp;
				if (!stamp.changes) marks.wholeUntil = index;
				if (stamp.system) marks.systemCuts.push({ from: stamp.system.from, end: index });
			}
			const limits = limitsRecordOf(entry);
			if (limits) marks.limits.push({ index, value: limits });
			const style = styleOf(entry);
			if (style !== null) marks.styles.push({ index, value: style });
			return;
		}
		if (entry.type === "compaction" || (entry.message?.role === "user" && !DEV3_TRAFFIC.test(messageWords(entry.message)))) marks.told = null;
		if (entry.type !== "message" || entry.message?.role !== "assistant") return;
		// A failed call's line left the context with it: the next one says everything again.
		if (!failedReply(entry.message) && marks.sent) marks.told = marks.sent.turnAt;
		const reply = key(entry.message);
		if (marks.pending && !marks.stamps.has(reply)) marks.stamps.set(reply, marks.pending);
		marks.pending = null;
		const { sent } = marks;
		if (entry.message.stopReason !== "error" && sent?.text.startsWith(`time ${sent.day} `)) marks.dated.push({ index, key: reply, id: entry.id, day: sent.day });
	},
};

const marksOf = (branch: readonly BranchEntry[]): BranchMarks => folded(branch, MARKS);

/** The local day the newest line still in the context names: a failed call's line is gone, and so is a cut one or a dropped reply's. */
function toldDay(branch: readonly BranchEntry[], cutFrom: string | null): string | null {
	const cut = cutReplies(branch as readonly CutEntry[], cutOf, cutFrom);
	const { edits } = branchFacts(branch as readonly CutEntry[]);
	const { dated } = marksOf(branch);
	for (let index = dated.length - 1; index >= 0; index--) {
		const reply = dated[index];
		if (!cut.has(reply.key) && !edits.get(reply.id ?? "")?.some(({ edit }) => !edit.replacement)) return reply.day;
	}
	return null;
}

/**
 * Whether the line of the call being made is the short one: the turn's whole line, with the reminder of the style, was
 * answered and still stands. A turn's start, the user's own message in it, a compaction and a cut of lines ask for it anew.
 */
export const briefLine = (branch: readonly unknown[], turnAt: number, call?: CallCount): boolean => marksOf(branch as readonly BranchEntry[]).told === turnAt && !call?.cut;

/** The stamp of a call made at `now`. The turn's time is news from its second call on. `idleSeconds`: a coordinator's user, null when unknown. */
export function meterStamp(branch: readonly unknown[], now: number, turnAt: number, idleSeconds?: number | null, call?: CallCount): MeterStamp {
	const at = new Date(now);
	const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
	const clock = `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
	const date = toldDay(branch as readonly BranchEntry[], call?.cut?.from ?? null) === day ? "" : `${day} `;
	if (briefLine(branch, turnAt, call)) return { text: `time ${date}${clock.slice(0, 5)}`, day, turnAt, brief: true, ...call };
	const goesOn = marksOf(branch as readonly BranchEntry[]).sent?.turnAt === turnAt;
	const text = [`time ${date}${clock}`, goesOn ? `turn ${span(now - turnAt)}` : "", awayWords(idleSeconds)].filter(Boolean).join(" · ");
	return { text, day, turnAt, ...call };
}

/**
 * When a turn that goes on without a new prompt began: a planned restart, a retry, a crash continuation. `entryId`: the
 * user message it answers; without it the newest stamp is this turn's own.
 */
export function resumedTurnStart(branch: readonly unknown[], entryId: string | undefined, now: number): number {
	const entries = branch as readonly (BranchEntry & { id?: string })[];
	const from = entryId === undefined ? 0 : entries.findIndex((entry) => entry.id === entryId);
	const turn = entries.slice(Math.max(0, from));
	const stamp = turn.flatMap((entry) => stampOf(entry) ?? []).pop();
	const prompt = entryId === undefined ? turn.filter((entry) => entry.message?.role === "user").pop() : turn[0];
	return stamp?.turnAt ?? prompt?.message?.timestamp ?? now;
}

/** The stamp of the line that ends just before `context[end]`: the one written before the reply there, or for the call being made. */
export function stampAtLines(branch: readonly BranchEntry[], context: readonly MeterMessage[]): (end: number) => MeterStamp | null {
	const { stamps, pending } = marksOf(branch);
	return (end) => (end < context.length ? (stamps.get(key(context[end])) ?? null) : pending);
}

const cleanupLimits = (limits: SoftLimit, words: MeterWords, window: number): CleanupLimits => ({ window, soft: limits.soft, target: cleanupTargetTokens(limits.soft, window, words, limits.target) });

/** What a branch entry means for the cleanup; null for one that means nothing to it. */
function cleanupEvent(entry: BranchEntry): CleanupEvent | null {
	if (entry.type === "compaction") return { kind: "compaction" };
	const stamp = stampOf(entry);
	if (stamp) return { kind: "fixed", tokens: count(stamp.fixed) };
	const message = entry.type === "message" ? entry.message : undefined;
	if (!message) return null;
	if (message.role === "user") return { kind: "user" };
	if (message.role === "assistant") return message.stopReason === "error" || message.stopReason === "aborted" ? null : { kind: "reply", tokens: confirmedTokens(message) || null };
	if (message.role !== "toolResult") return null;
	const details = message.details as { drafts?: unknown; freedTokens?: unknown; editableTokens?: unknown; finishedTokens?: unknown; turns?: { tokens?: unknown }[] } | undefined;
	if ((message.toolName === "context_edit" || message.toolName === "context_fold") && Array.isArray(details?.drafts)) return { kind: "edit", freed: count(details.freedTokens) };
	if (message.toolName === "context_list" && typeof details?.editableTokens === "number") {
		const turns = typeof details.finishedTokens === "number" ? details.finishedTokens : (details.turns ?? []).reduce((sum, turn) => sum + count(turn.tokens), 0);
		return { kind: "listed", clearable: details.editableTokens + turns };
	}
	return null;
}

interface CleanupPast {
	limits: CleanupLimits;
	state: CleanupState;
	/** By a reply's key: the state its call's line was written with. */
	before: Map<string, CleanupState>;
}

const CLEANUP: Fold<BranchEntry, CleanupPast, { legacy: SoftLimit; unpinned: number }> = {
	start: ({ legacy, unpinned }) => ({ limits: cleanupLimits(legacy, 1, unpinned), state: NO_CLEANUP, before: new Map() }),
	add(past, entry, _index, _branch, { unpinned }) {
		if (entry.type === "message" && entry.message?.role === "assistant" && !past.before.has(key(entry.message))) past.before.set(key(entry.message), past.state);
		const stored = limitsRecordOf(entry);
		if (stored) {
			const record = onFull(stored);
			past.limits = cleanupLimits(record, record.words ?? 1, record.shown ?? unpinned);
			past.state = cleanupUnder(past.state, past.limits);
			return;
		}
		const event = cleanupEvent(entry);
		if (event) past.state = cleanupAfter(past.state, event, past.limits);
	},
};

/**
 * The cleanup's state at each line, replayed over the whole branch rather than the request: a reply that crossed the
 * soft limit still counts once the agent dropped it from its context.
 */
function cleanupAtLines(branch: readonly BranchEntry[], context: readonly MeterMessage[], legacy: SoftLimit, window: number): (end: number) => CleanupState {
	const unpinned = marksOf(branch).limits.find(({ value }) => value.shown !== undefined)?.value.shownBefore ?? window;
	const { before, state } = folded(branch, CLEANUP, { legacy: { soft: legacy.soft, compactsAt: legacy.compactsAt, target: legacy.target }, unpinned });
	return (end) => (end < context.length ? (before.get(key(context[end])) ?? NO_CLEANUP) : state);
}

/** Where the branch's messages are that the request shows, by branch index; `at`: the first place in the request from there on. */
function shownPlaces(branch: readonly BranchEntry[], context: readonly MeterMessage[]): { index: number; at: number }[] {
	const { byKey } = branchFacts(branch as readonly CutEntry[]);
	const seen = new Set<string>();
	const places = context.flatMap((message, at) => {
		const shown = key(message);
		if (seen.has(shown)) return [];
		seen.add(shown);
		return (byKey.get(shown) ?? []).map((index) => ({ index, at }));
	});
	places.sort((a, b) => a.index - b.index);
	for (let each = places.length - 2; each >= 0; each--) places[each].at = Math.min(places[each].at, places[each + 1].at);
	return places;
}

/** Entries at the index of the first shown message after each: what they say holds for lines from there on. */
function placedEntries<T>(branch: readonly BranchEntry[], context: readonly MeterMessage[], entries: readonly { index: number; value: T }[]): { at: number; value: T }[] {
	if (entries.length === 0) return [];
	const places = shownPlaces(branch, context);
	return entries.map(({ index, value }) => ({ at: places[firstFrom(places, index)]?.at ?? context.length, value }));
}

/** The reminders of the line that ends just before `context[end]`; null for one sent before the first was pinned. */
export function styleAtLines(branch: readonly BranchEntry[], context: readonly MeterMessage[]): (end: number) => string | null {
	const placed = placedEntries(branch, context, marksOf(branch).styles);
	return (end) => {
		let style: string | null = null;
		for (const each of placed) if (each.at <= end) style = each.value;
		return style;
	};
}

/**
 * The limits of the line that ends just before `context[end]`: the newest limits entry before it, else `fallback`.
 * Lines before the first entry were written by an older build, so they name only the crossing.
 */
export function limitsAtLines(branch: readonly BranchEntry[], context: readonly MeterMessage[], fallback: SoftLimit, contextWindow: number | null): (end: number) => LineLimits {
	const records = placedEntries(branch, context, marksOf(branch).limits);
	const unpinned = records.find(({ value }) => value.shown !== undefined)?.value.shownBefore;
	const shownOn = (window = unpinned) => (window !== undefined ? { shown: window } : {});
	const placed = records.map(({ at, value: stored }) => ({ at, value: onFull(stored) })).map(({ at, value }) => ({ at, limits: { soft: value.soft, compactsAt: value.compactsAt, ...(typeof value.target === "number" ? { target: value.target } : {}), repeat: value.repeat === true, words: value.words ?? 1, ...shownOn(value.shown) } as LineLimits }));
	const legacy = records[0]?.value.before ?? fallback;
	const start: LineLimits = { soft: legacy.soft, compactsAt: legacy.compactsAt, repeat: false, words: 1, ...shownOn() };
	const cleanupAt = contextWindow === null ? null : cleanupAtLines(branch, context, legacy, contextWindow);
	return (end) => {
		let limits = start;
		for (const each of placed) if (each.at <= end) limits = each.limits;
		return limits.words >= 5 && cleanupAt ? { ...limits, cleanup: cleanupAt(end) } : limits;
	};
}

/**
 * What the session holds that the request does not show (compacted, or omitted by a `context_edit`), each placed
 * before the request's message it preceded on the branch: a meter counts it only from that place on, so an
 * omission changes no meter before it (review 2662 D1).
 */
export interface MeterHidden {
	/** Index in the context of the first shown message after it; the context's length when none follows. */
	at: number;
	user: boolean;
	costUsd: number;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

interface SubagentUsage {
	cost?: unknown;
	priced?: unknown;
	billing?: unknown;
}

/**
 * A subagent's spend, read only from dev3's own subagent tool (review 2665 D7). It counts where it is the user's bill:
 * per token at real prices (W4), and then even under a parent whose own cost is hidden, as the child's key pays it (D6).
 */
function subagentCost(message: MeterMessage, pricing: MeterPricing, billed: boolean): number {
	if (pricing.subagentTool === null || message.toolName !== pricing.subagentTool) return 0;
	const usage = (message.details as { usage?: SubagentUsage } | undefined)?.usage;
	if (!usage || usage.billing === "subscription" || usage.priced === false) return 0;
	return usage.billing === "api" || billed ? count(usage.cost) : 0;
}

/** Whether spend on `provider` is the user's bill; a spend that names none is. */
const billedOn = (pricing: MeterPricing, provider: string | undefined) => provider === undefined || !pricing.subscriptions.has(provider);

/**
 * What a message cost that the meter shows. A reply is judged by its own provider; a tool result by `before`, the
 * provider of the reply that called it, as `/usage` attributes it.
 */
function costOf(message: MeterMessage, pricing: MeterPricing, before: string | undefined): number {
	if (message.role === "assistant") return billedOn(pricing, message.provider) ? count(message.usage?.cost?.total) : 0;
	if (message.role !== "toolResult") return 0;
	const billed = billedOn(pricing, before);
	return (billed ? count(message.usage?.cost?.total) : 0) + subagentCost(message, pricing, billed);
}

/** A spending entry's cost the meter shows: a `usage` entry by its own provider, a summary by the reply's before it. */
function entryCost(entry: BranchEntry, pricing: MeterPricing, before: string | undefined): number {
	if (!SPENDING_ENTRIES.has(entry.type)) return 0;
	return billedOn(pricing, entry.type === "usage" ? entry.provider : before) ? count(entry.usage?.cost?.total) : 0;
}

/** Entries that are not messages but record a model call's spend: a compaction's summary, a branch summary, `usage`. */
const SPENDING_ENTRIES = new Set(["compaction", "branch_summary", "usage"]);

const key = messageKey;

interface Billed {
	/** The provider of the newest reply so far, for spend that names none of its own. */
	provider: string | undefined;
	/** The user's messages and everything that cost something. */
	entries: { index: number; user: boolean; costUsd: number }[];
}

const BILLED: Fold<BranchEntry, Billed, { subscriptions: string[]; subagentTool: string | null }> = {
	start: () => ({ provider: undefined, entries: [] }),
	add(billed, entry, index, _branch, { subscriptions, subagentTool }) {
		const pricing: MeterPricing = { subscriptions: new Set(subscriptions), subagentTool };
		const message = entry.type === "message" ? entry.message : undefined;
		const user = message?.role === "user";
		const costUsd = message ? costOf(message, pricing, billed.provider) : entryCost(entry, pricing, billed.provider);
		if (user || costUsd > 0) billed.entries.push({ index, user, costUsd });
		if (message?.role === "assistant") billed.provider = message.provider;
	},
};

/** The branch's user messages and spend that `context` does not show, each placed by its position on the branch. */
export function meterHidden(branch: readonly BranchEntry[], context: readonly MeterMessage[], pricing: MeterPricing): MeterHidden[] {
	const { entries } = folded(branch, BILLED, { subscriptions: [...pricing.subscriptions].sort(), subagentTool: pricing.subagentTool });
	const places = shownPlaces(branch, context);
	const hidden: MeterHidden[] = [];
	let next = 0;
	for (const { index, user, costUsd } of entries) {
		while (next < places.length && places[next].index < index) next++;
		if (places[next]?.index !== index) hidden.push({ at: places[next]?.at ?? context.length, user, costUsd });
	}
	return hidden;
}

interface HiddenSums {
	at: number;
	messages: number;
	cost: number;
	priced: boolean;
}

const hiddenSums = new WeakMap<readonly MeterHidden[], HiddenSums[]>();

/** What the hidden entries placed at or before `end` add up to; they stand in the order of their places. */
function hiddenUpTo(hidden: readonly MeterHidden[], end: number): HiddenSums {
	let sums = hiddenSums.get(hidden);
	if (!sums) {
		sums = [];
		let sum: HiddenSums = { at: -1, messages: 0, cost: 0, priced: false };
		for (const { at, user, costUsd } of hidden) {
			const paid = costUsd > 0;
			sum = { at, messages: sum.messages + (user ? 1 : 0), cost: paid ? sum.cost + costUsd : sum.cost, priced: sum.priced || paid };
			if (sums[sums.length - 1]?.at === at) sums[sums.length - 1] = sum;
			else sums.push(sum);
		}
		hiddenSums.set(hidden, sums);
	}
	let found: HiddenSums = { at: -1, messages: 0, cost: 0, priced: false };
	for (const sum of sums) {
		if (sum.at > end) break;
		found = sum;
	}
	return found;
}

/** The meter of the call whose request ends just before `context[end]`; it reads nothing at or after `end`. */
export function meterAt(context: readonly MeterMessage[], end: number, hidden: readonly MeterHidden[], contextWindow: number | null, pricing: MeterPricing): Meter {
	let { messages: message, cost, priced } = hiddenUpTo(hidden, end);
	let call = 1;
	let contextTokens: number | null = null;
	// Replies kept through a compaction measured the context before it: none counts until one newer than the summary.
	let summarizedAt = -Infinity;
	let replyProvider: string | undefined;
	for (let index = 0; index < end; index++) {
		const each = context[index];
		if (each.role === "user") {
			message += 1;
			call = 1;
		} else if (each.role === "compactionSummary") {
			contextTokens = null;
			summarizedAt = each.timestamp ?? Infinity;
		} else if (each.role === "assistant") {
			call += 1;
			if ((each.timestamp ?? -Infinity) > summarizedAt) contextTokens = confirmedTokens(each) || contextTokens;
			replyProvider = each.provider;
		}
		const spent = costOf(each, pricing, replyProvider);
		if (spent > 0) {
			cost += spent;
			priced = true;
		}
	}
	return { message, call, contextTokens, contextWindow, costUsd: priced ? cost : null };
}

/** A token count as the meter writes it: 950, 12.3k, 272k, 1.1M. */
export function tokens(value: number): string {
	if (value < 1_000) return String(value);
	const thousands = value / 1_000;
	const k = thousands.toFixed(thousands >= 100 ? 0 : 1);
	if (Number(k) < 1_000) return `${k}k`;
	const millions = value / 1_000_000;
	return `${millions.toFixed(millions >= 10 ? 0 : 1)}M`;
}

/** The ratio of the context to its window; null when either is unknown. */
const fullness = (meter: Meter) => (meter.contextTokens === null || meter.contextWindow === null ? null : meter.contextTokens / meter.contextWindow);
const percent = (fraction: number) => Math.round(fraction * 100);

/**
 * Where one cleanup pass aims to bring the context, in whole percents of the window: half the soft limit (40 for the
 * default 80), a token-based one included, so it always sits well below it. Version 3 lines keep their 3/7.
 */
export function cleanupTargetPercent(soft: number, words: MeterWords = METER_WORDS): number {
	return Math.max(1, Math.round(words === 3 ? (percent(soft) * 3) / 7 : percent(soft) / 2));
}

/** The target in tokens: a reading at or under it ends the cleanup. `target`: the limits' own, where they name one. */
export const cleanupTargetTokens = (soft: number, contextWindow: number, words: MeterWords = METER_WORDS, target?: number) =>
	target !== undefined ? Math.round(contextWindow * target) : Math.round((contextWindow * cleanupTargetPercent(soft, words)) / 100);

/** The most the agent is told its context may hold. `compactAt`: where the chat really compacts; null: never by itself. */
export const fullTokens = (contextWindow: number, compactAt: number | null): number => Math.min(contextWindow, compactAt ?? contextWindow);

/** The turn's limits on its window as the tokens its lines name. */
export function tokenPoints(limits: SoftLimit, contextWindow: number, compactAt: number | null): TokenPoints {
	return {
		full: fullTokens(contextWindow, compactAt),
		soft: Math.round(limits.soft * contextWindow),
		target: cleanupTargetTokens(limits.soft, contextWindow, METER_WORDS, limits.target),
		compactsAt: compactAt,
	};
}

/** Why a cleanup paused, for the one line that says so. */
const PAUSE_WORDS = {
	small: `the last ${MAX_SMALL_BATCHES} batches freed too little`,
	budget: `${MAX_BATCHES} batches did not reach it`,
	idle: `${MAX_IDLE_REPLIES} replies passed without an edit`,
	exhausted: "context_list shows too little left to clear",
	unread: "no usage reading came back",
	fixed: "which no edit can reach",
} as const;

/** A size as a line of these words names it: a share of the window with its tokens, or, since words 8, the tokens alone. */
const sizeWords = (words: MeterWords, contextWindow: number) => (value: number) => (words >= 8 ? tokens(value) : `${percent(value / contextWindow)}% (${tokens(value)})`);

/** Where the target is from a projection after an edit, as its error allows: the next reply's usage decides. */
function distanceWords(now: ContextNow, target: number): string {
	const stands = standsTo(now, target);
	if (stands === "above") return `~${tokens(now.tokens - target)} to go by this estimate`;
	return stands === "reached" ? "reached by this estimate, the next reply confirms it" : "this estimate is about there, within its error: the next reply tells";
}

/**
 * What a line of words 5 and later adds for where the cleanup stands: how much is left while it is on, below the soft
 * limit too, and once each why it paused or that it is done. Words 7: with a projection the distance is that of the
 * context after the edits, and it is said for an edit outside a cleanup too. Null: nothing to say.
 */
export function cleanupWords(limits: LineLimits, contextWindow: number | null, now?: ContextNow): string | null {
	if (limits.words < 7 || contextWindow === null || !now) return measuredCleanupWords(limits, contextWindow);
	const target = cleanupTargetTokens(limits.soft, contextWindow, limits.words, limits.target);
	const goal = sizeWords(limits.words, contextWindow)(target);
	const fixed = limits.cleanup?.fixed ?? 0;
	const distance = fixed > 0 && standsTo(now, target) !== "reached" ? fixedWords(fixed) : distanceWords(now, target);
	if (limits.cleanup?.phase !== "on") return [measuredCleanupWords(limits, contextWindow), `cleanup target ${goal}: ${distance}`].filter(Boolean).join(" · ");
	const over = now.tokens / contextWindow >= limits.soft ? `${overWords(limits, contextWindow)}: ` : "";
	const until = `${over}cleanup on until a reply reads ${goal} or less: ${distance}`;
	return standsTo(now, target) === "above" ? `${until}: before more work, ${batchWords(limits.words)}` : `${until}; clear nothing more before that, carry on`;
}

const fixedWords = (fixed: number) => `out of reach, the system instructions and tools alone hold ~${tokens(fixed)}`;

function overWords(limits: LineLimits, contextWindow: number): string {
	if (limits.words >= 8) {
		const at = (fraction: number) => tokens(Math.round(fraction * contextWindow));
		return `over the ${at(limits.soft)} soft limit${limits.compactsAt === null ? "" : `, pi compacts at ${at(limits.compactsAt)}`}`;
	}
	// Limits set in tokens are named in tokens too: a whole percent of the window would blur them.
	const at = (fraction: number, suffix = "") => `${percent(fraction)}%${suffix}${limits.target === undefined ? "" : ` (${tokens(Math.round(fraction * contextWindow))})`}`;
	return `over the ${at(limits.soft, " soft limit")}${limits.compactsAt === null ? "" : `, pi compacts at ${at(limits.compactsAt)}`}`;
}
const batchWords = (words: MeterWords) => `one large batch of context_edit/context_fold on stale bulky output and finished topics${words === 5 ? "; compact only as last resort" : ""}`;

/** {@link cleanupWords} from the last reading alone. */
function measuredCleanupWords(limits: LineLimits, contextWindow: number | null): string | null {
	const state = limits.cleanup;
	if (!state || state.reading === null || contextWindow === null) return null;
	const share = sizeWords(limits.words, contextWindow);
	const target = cleanupTargetTokens(limits.soft, contextWindow, limits.words, limits.target);
	const over = state.reading / contextWindow >= limits.soft;
	const limit = overWords(limits, contextWindow);
	const lead = over ? `${limit}: ` : "";
	if (state.phase === "off") return state.news === "done" ? `cleanup done, target ${share(target)} reached` : null;
	if (state.phase === "paused") {
		if (state.news !== "paused" || state.reason === null) return over ? `${limit}, cleanup paused` : null;
		if (state.reason === "fixed") {
			return `${lead}cleanup target ${share(target)} is ${fixedWords(state.fixed)}: clear only what you no longer need, carry on with the task, pi compacts by itself if the context fills`;
		}
		const early = limits.compactsAt !== null && state.resumeAt >= limits.compactsAt * contextWindow;
		const resumes = state.reason === "unread" ? "it resumes with the next reading" : state.resumeOnMessage ? "it resumes with the next user message" : early ? "pi compacts by itself if it fills" : `it resumes at ${share(state.resumeAt)}`;
		return `${lead}cleanup paused ${tokens(state.reading - target)} above its ${limits.words >= 8 ? tokens(target) : `${percent(target / contextWindow)}%`} target, ${PAUSE_WORDS[state.reason]}: carry on with the task, ${resumes}`;
	}
	const until = `${lead}cleanup on until the context reads ${share(target)} or less`;
	const batch = batchWords(limits.words);
	// Words 7 without a projection: what was edited since never reached the context, so the reading stands.
	if (state.edited === null || limits.words >= 7) return `${until}, ${tokens(state.reading - target)} to go: before more work, ${batch}`;
	const left = state.reading - state.edited - target;
	if (left <= 0) return `${until}: this reading predates your last edits, which may be enough: carry on, the next one tells`;
	return `${until}: this reading predates your last edits, ~${tokens(left)} to go by their estimate: before more work, ${batch}`;
}

/**
 * What a meter line at or above the soft limit adds: fixed words that say what to do, the same each time. A line an
 * older build pinned (`repeat: false`, or an older `words`) keeps the words it was sent with. Words 5 and later: {@link cleanupWords}.
 */
export function softLimitWords(limits: LineLimits, contextWindow: number | null = null): string {
	const soft = percent(limits.soft);
	if (!limits.repeat) {
		const words = `over the ${soft}% soft limit: free space with context_list and context_edit, or compact`;
		return limits.compactsAt === null ? words : `${words} (pi compacts at ${percent(limits.compactsAt)}%)`;
	}
	const over = limits.compactsAt === null ? `over the ${soft}% soft limit` : `over the ${soft}% soft limit, pi compacts at ${percent(limits.compactsAt)}%`;
	if (limits.words >= 3) {
		const target = cleanupTargetPercent(limits.soft, limits.words);
		const size = contextWindow === null ? "" : ` (${tokens(Math.round((contextWindow * target) / 100))})`;
		return `${over}: before more work, one batched context_edit/context_fold of stale bulky output and finished topics toward ${target}%${size}; compact only as last resort`;
	}
	const tools = limits.words === 1 ? "context_edit" : "context_edit or context_fold,";
	const keep = `free space with ${tools} or compact (keep goal, constraints, progress, next step)`;
	if (limits.compactsAt === null) return `${over}: before a large step, ${keep}`;
	const at = percent(limits.compactsAt);
	return `${over}: before a step that could reach ${at}%, ${keep}`;
}

/** The context after edits the provider has not counted yet: now, free, and the last confirmed reading, never mixed up. */
function projectionWords(now: ContextNow, confirmed: number | null, contextWindow: number, inTokens: boolean): string[] {
	const share = (value: number, about = "") => (inTokens ? "" : ` (${about}${percent(value / contextWindow)}%)`);
	return [
		`context now ~${tokens(now.tokens)} of ${tokens(contextWindow)} tokens${share(now.tokens, "~")}, estimated after ${now.system ? "dev3 took outdated system text out" : now.old ? "dev3 took old results out" : "your edits"} ±${tokens(Math.ceil(now.margin / 100) * 100)}`,
		`~${tokens(Math.max(0, contextWindow - now.tokens))} free`,
		confirmed === null ? "no confirmed reading yet" : `last confirmed, before ${now.system || now.old ? "that" : "them"}: ${tokens(confirmed)}${share(confirmed)}`,
	];
}

/**
 * One line, in the same words every time, so the model can rely on it. A stamped line says the time; one from an older
 * build has no stamp and keeps the cost it was sent with. `inTokens`: sizes without percentages, as words 8 write them.
 */
export function formatMeter(meter: Meter, softLimit: LineLimits | null = null, style: string | null = null, stamp: MeterStamp | null = null, inTokens = (softLimit?.words ?? METER_WORDS) >= 8): string {
	const brief = stamp?.brief === true;
	const parts = brief ? [] : [`message ${meter.message}`, `call ${meter.call}`];
	const now = stamp?.now;
	if (meter.contextWindow !== null && now) parts.push(...projectionWords(now, meter.contextTokens, meter.contextWindow, inTokens));
	else if (meter.contextWindow !== null && brief) parts.push(`context ${meter.contextTokens === null ? "unknown" : tokens(meter.contextTokens)} of ${tokens(meter.contextWindow)}`);
	else if (meter.contextWindow !== null) {
		parts.push(
			meter.contextTokens === null
				? `context unknown of ${tokens(meter.contextWindow)} tokens`
				: `context ${tokens(meter.contextTokens)} of ${tokens(meter.contextWindow)} tokens${inTokens ? "" : ` (${Math.round((meter.contextTokens / meter.contextWindow) * 100)}%)`}`,
		);
	}
	if (stamp) parts.push(stamp.text);
	else if (meter.costUsd !== null) parts.push(`cost so far $${meter.costUsd.toFixed(meter.costUsd < 1 ? 3 : 2)}`);
	const words = softLimit && (softLimit.repeat && softLimit.words >= 5 ? cleanupWords(softLimit, meter.contextWindow, now) : softLimitWords(softLimit, meter.contextWindow));
	if (words) parts.push(words);
	if (style && !brief) parts.push(style);
	if (stamp?.largeChat) parts.push(stamp.largeChat);
	if (stamp?.delegate) parts.push(stamp.delegate);
	if (stamp?.progress) parts.push(stamp.progress);
	return `[dev3 meter] ${parts.join(" · ")}`;
}

export interface MeterLine {
	role: "custom";
	customType: typeof METER_CUSTOM_TYPE;
	content: string;
	display: false;
	timestamp: number;
}

/**
 * `context` with a meter before every reply (the line that call saw) and a fresh one last. Same input, same bytes:
 * each line takes its timestamp from the message before it, and its numbers from what precedes it. With limits, every
 * line whose known fill is at or above the soft limit says so, with the limits pinned for that line, so the words too
 * depend only on what precedes them; a line of words 5 and later says it from the cleanup's state instead, on below that limit too. A line pinned by an older build (`repeat: false`) names only the crossing, read
 * from the line before; limits changed since that line count as crossed when the fill is already past (review 2697).
 * Each line carries the stamp and the style reminder pinned for it, if any. `isCut` leaves a past line out, by the reply
 * it stands before; the fresh one always stays.
 */
export function withMeters<M extends MeterMessage>(
	context: readonly M[],
	hidden: readonly MeterHidden[],
	contextWindow: number | null,
	pricing: MeterPricing,
	limitsAt: LineLimits | null | ((end: number) => LineLimits | null) = null,
	styleAt: (end: number) => string | null = () => null,
	stampAt: (end: number) => MeterStamp | null = () => null,
	isCut: (reply: M, line: MeterLine) => boolean = () => false,
): (M | MeterLine)[] {
	let before: number | null = null;
	let beforeLimits: SoftLimit | null = null;
	const line = (end: number): MeterLine => {
		const limits = typeof limitsAt === "function" ? limitsAt(end) : limitsAt;
		const meter = meterAt(context, end, hidden, limits?.shown ?? contextWindow, pricing);
		const now = fullness(meter);
		const past = limits !== null && now !== null && now >= limits.soft;
		const says = limits !== null && limits.repeat && limits.words >= 5 ? true : past && (limits.repeat || !(before !== null && before >= limits.soft && beforeLimits !== null && sameLimits(beforeLimits, limits)));
		before = now;
		beforeLimits = limits;
		return { role: "custom", customType: METER_CUSTOM_TYPE, content: formatMeter(meter, says ? limits : null, styleAt(end), stampAt(end), limits === null || limits.words >= 8), display: false, timestamp: context[end - 1]?.timestamp ?? 0 };
	};
	const out: (M | MeterLine)[] = [];
	context.forEach((message, index) => {
		if (message.role === "assistant" && index > 0 && !("dev3Fork" in message)) {
			// Built even when cut: an older build's line reads the one before it.
			const past = line(index);
			if (!isCut(message, past)) out.push(past);
		}
		out.push(message);
	});
	out.push(line(context.length));
	return out;
}

/**
 * The providers the account reaches through a subscription. Credentials that cannot be read never fail the turn over
 * a cost label (review 2662 N-b): none counts as a subscription, and the cost shows at list price.
 */
export async function subscriptionProviders(listCredentials: () => Promise<readonly { providerId: string; type: string }[]>): Promise<Set<string>> {
	let credentials: readonly { providerId: string; type: string }[] = [];
	try {
		credentials = await listCredentials();
	} catch {
		// Wrong only for a subscription, and only in the cost segment.
	}
	return new Set(credentials.filter((credential) => isSubscriptionSignIn(credential.providerId, credential.type)).map((credential) => credential.providerId));
}

/** Of the lines out now, those a request had sent and none had left out when the branch ended at `index`, and the system text cut since. */
function linesOutSince(branch: readonly BranchEntry[], index: number, out: ReadonlyMap<string, MeterLine>): LinesOut {
	const cut = cutReplies(branch as readonly CutEntry[], cutOf);
	const { byKey } = branchFacts(branch as readonly CutEntry[]);
	const sent = (reply: string) => (byKey.get(reply)?.[0] ?? Number.POSITIVE_INFINITY) <= index;
	const system = branch.slice(index + 1).reduce((sum, entry) => sum + count(stampOf(entry)?.system?.tokens), 0);
	return { system, lines: [...out].flatMap(([reply, line]) => (sent(reply) && !cut.hadAt(reply, index) ? [line] : [])), counted: (reply) => !cut.hadAt(messageKey(reply), index) };
}

/** Whether the newest finished reply came from another model: this one's cache holds nothing of the conversation. */
function answeredByAnother(branch: readonly BranchEntry[], modelKey: string | null): boolean {
	for (let index = branch.length - 1; index >= 0; index--) {
		const message = branch[index].message as CountedMessage | undefined;
		if (message && confirmedTokens(message) > 0) return modelKeyOf(message) !== modelKey;
	}
	return false;
}

/** How long a provider may keep a prompt it served: an hour on Anthropic at most, a day elsewhere. */
const CACHE_LIFE_MS: Readonly<Record<string, number>> = { "anthropic-messages": 60 * 60_000 };
const LONGEST_CACHE_LIFE_MS = 24 * 60 * 60_000;

/** Whether the provider holds this chat with all system text in front, as builds before {@link CallCount.placed} sent a chat with rewritten messages. */
function systemWasInFront(branch: readonly BranchEntry[], sessionManager: object): boolean {
	const { sent } = marksOf(branch);
	return sent !== null && !sent.placed && contextRewritten(sessionManager);
}

/** Whether the last call is so long ago that this one is read anew whatever it holds. */
function cacheRanOut(branch: readonly BranchEntry[], api: string | undefined, now: number): boolean {
	const { replies } = branchFacts(branch as readonly CutEntry[]);
	const reply = replies[replies.length - 1]?.index;
	if (reply === undefined) return false;
	let last = branch[reply].message?.timestamp;
	// pi may have kept the cache alive since, by a request of its own.
	for (const entry of branch.slice(reply + 1) as readonly { kind?: string; timestamp?: string }[]) if (entry.kind === "cache_warm" && entry.timestamp) last = Math.max(last ?? 0, Date.parse(entry.timestamp));
	return last !== undefined && now - last > (CACHE_LIFE_MS[api ?? ""] ?? LONGEST_CACHE_LIFE_MS);
}

/**
 * Whether changing old text costs nothing now: the cache ran out, so all of it is read anew. Not where the provider then
 * withholds earlier thinking.
 */
const changesForFree = (branch: readonly unknown[], api: string | undefined, model: CountModel, now: number): boolean => !model.dropsReasoningAfterEdit && cacheRanOut(branch as readonly BranchEntry[], api, now);

/** The old, large results to take out before a turn's first request: none while the provider may still hold the chat. */
export const oldResultsToTakeOut = (branch: readonly unknown[], entries: readonly ContextProjectedEntry[], given: { id?: string; api?: string } | undefined, now: number, kept?: ReadonlySet<string>): ContextEditDraft[] => {
	const model = countModel(given?.id);
	return changesForFree(branch, given?.api, model, now) ? planOldResults(entries, model, kept) : [];
};

/** Keys of the system messages an earlier call sent whole. */
function wholeSystems(branch: readonly BranchEntry[]): ReadonlySet<string> {
	const { wholeUntil } = marksOf(branch);
	return new Set(branchFacts(branch as readonly CutEntry[]).systems.flatMap(({ index, key: each }) => (index < wholeUntil ? [each] : [])));
}

export interface MeterOptions {
	/** The providers the account reaches through a subscription, read on each call. */
	subscriptions: () => ReadonlySet<string>;
	/** The soft limit for the model in use (`provider/id`); null: no words (a subagent has no context tools). */
	limits?: ((modelKey: string | null, contextWindow: number | null) => SoftLimit) | null;
	/** What lines before a session's first limits entry were written with ({@link PRE_RECORD_CONTEXT_LIMITS}). */
	before?: ((modelKey: string | null, contextWindow: number | null) => SoftLimit) | null;
	/** What counts as full for a session without limits, a subagent's: it compacts there too. */
	full?: (modelKey: string | null, contextWindow: number) => number;
	/** Writes the stamp of the call being made into the session, before its line is built from it. `cleaning`: that line has words about the context's size. */
	stamp?: (branch: readonly unknown[], call?: CallCount, cleaning?: boolean) => Promise<void>;
	/** Where the request just counted is left for `context_list`. */
	ledger?: RequestLedger;
	/** The size of each call's fresh line. */
	onLine?: (chars: number) => void;
}

/**
 * Re-creates the meters on every call from `context_with_system`: it runs after every `context` handler (anything
 * that prunes the context runs first) and leaves pi's system messages where they are (review 2662 W2). Register it
 * last, so no later handler sees the meters as conversation.
 */
export function meterExtension(options: MeterOptions): ExtensionFactory {
	return (pi) => {
		pi.on("context_with_system", async (event, ctx) => {
			const context = event.messages as unknown as MeterMessage[];
			const window = ctx.model && ctx.model.contextWindow > 0 ? ctx.model.contextWindow : null;
			const subagent = pi.getAllTools().find((tool) => tool.name === SUBAGENT_TOOL);
			const pricing: MeterPricing = {
				subscriptions: options.subscriptions(),
				subagentTool: subagent?.sourceInfo?.path === `<inline:${SUBAGENT_EXTENSION}>` ? SUBAGENT_TOOL : null,
			};
			const modelKey = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null;
			const current = options.limits?.(modelKey, window) ?? null;
			const before = current && (options.before?.(modelKey, window) ?? current);
			const appends = appendsSystemText(ctx.model);
			const full = window === null ? null : (options.full?.(modelKey, window) ?? window);
			const lines = (branch: readonly BranchEntry[], cutFrom: string | null = null) => {
				const limitsAt = before && limitsAtLines(branch, context, before, window);
				const cut = cutReplies(branch as readonly CutEntry[], cutOf, cutFrom);
				const shown = new Map<string, MeterLine>();
				const out = new Map<string, MeterLine>();
				const isCut = (reply: MeterMessage, line: MeterLine) => {
					(cut.has(key(reply)) ? out : shown).set(key(reply), line);
					return cut.has(key(reply));
				};
				// After the lines are built: a line takes its timestamp from the message before it, cut or not.
				const cutSystem = (messages: (MeterMessage | MeterLine)[]) => (appends ? withoutSuperseded(messages as CountedMessage[], branch as readonly CutEntry[], marksOf(branch).systemCuts) : (messages as CountedMessage[]));
				return { shown, out, whole: wholeSystems(branch), limits: limitsAt?.(context.length) ?? null, messages: cutSystem(withMeters(context, meterHidden(branch, context, pricing), before ? window : full, pricing, limitsAt, styleAtLines(branch, context), stampAtLines(branch, context), isCut)) };
			};
			// pi walks the whole session for a branch: one before the stamp and one with it.
			const branch = ctx.sessionManager.getBranch() as unknown as BranchEntry[];
			let call: CallCount | undefined;
			let cleaning = false;
			if (options.limits) {
				const model = countModel(ctx.model?.id);
				const ranOut = cacheRanOut(branch, ctx.model?.api, Date.now());
				const wholeCut = changesForFree(branch, ctx.model?.api, model, Date.now()) ? (branch.find((entry) => entry.id !== undefined)?.id ?? null) : null;
				// Only a chat that stamps its calls can pin a cut; one that cannot keeps every line.
				const cutFrom = options.stamp ? (wholeCut ?? editedSinceRequest(branch as readonly CutEntry[], (entry) => stampOf(entry as BranchEntry) !== null)) : null;
				const { limits, messages, shown, out, whole } = lines(branch, cutFrom);
				const wire = (each: readonly CountedMessage[]) => asChanges(each, whole);
				const size = limits?.shown ?? window;
				const { stamps } = marksOf(branch);
				// All but the fresh line: it depends on this count.
				const earlier = messages.slice(0, -1);
				const system = appends && options.stamp ? nextSystemCut(earlier, branch as readonly CutEntry[], model, window, cutFrom, answeredByAnother(branch, modelKey) || ranOut || systemWasInFront(branch, ctx.sessionManager), wire) : null;
				const stated = !appends ? asOnePrompt(earlier) : system ? withoutSuperseded(earlier, branch as readonly CutEntry[], [{ from: system.from, end: branch.length }]) : earlier;
				const sent = wire(stated);
				const outSince = (anchor: number): LinesOut => {
					const since = linesOutSince(branch, anchor, out);
					return { ...since, system: since.system + (system?.tokens ?? 0) };
				};
				const counted = countCall(sent, branch, model, modelKey, (reply) => stamps.get(key(reply))?.size ?? null, outSince, system?.from === null);
				const target = limits && size ? cleanupTargetTokens(limits.soft, size, limits.words, limits.target) : null;
				const fixed = systemTokens(asOnePrompt(stated), model) + (counted.request.kinds.tools ?? 0);
				// A count past the window itself does not describe this model: nothing is concluded from it.
				const unreachable = target !== null && window !== null && fixed >= target && fixed <= window;
				const lineSize = (line: MeterLine) => sumOf(messageParts(line, model));
				const newlyOut = cutFrom === null ? [] : linesOutSince(branch, branch.length - 1, out).lines;
				call = { ...counted.call, changes: true, placed: true, ...(system ? { system } : {}), ...(unreachable ? { fixed } : {}), ...(cutFrom === null ? {} : { cut: { from: cutFrom, tokens: newlyOut.reduce((sum, line) => sum + lineSize(line as MeterLine), 0) } }) };
				cleaning = limits !== null && cleanupWords(limits, size, call.now) !== null;
				if (options.ledger) options.ledger.last = { ...counted.request, scales: counted.scales, lines: new Map([...shown].map(([reply, line]) => [reply, lineSize(line)])), sections: sectionUse(stated, model, sectionStatements(stated, whole)), model, modelKey, full: size, target };
			}
			await options.stamp?.(branch, call, cleaning);
			const { messages, whole } = lines(options.stamp ? (ctx.sessionManager.getBranch() as unknown as BranchEntry[]) : branch);
			options.onLine?.((messages[messages.length - 1] as MeterLine).content.length);
			// A model that takes one prompt gets the newest whole version of each section from pi.
			return { messages: (appends ? asChanges(messages, whole) : messages) as unknown as typeof event.messages };
		});
	};
}
