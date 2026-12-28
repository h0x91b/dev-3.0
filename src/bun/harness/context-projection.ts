/**
 * What the context holds right now, for a request the provider has not counted yet. The newest reply's usage is exact
 * but describes the request before it, so an edit made since shows only a reply later. A projection starts from that
 * confirmed reading and adds only what changed since, counted by dev3; the next reply's usage replaces it.
 */
import { branchFacts } from "./branch-facts";
import { type Fold, folded } from "./branch-fold";
import { isOldResultStub } from "./old-results";
import type { CountedMessage, CountModel, RequestCount } from "./context-tokens";
import type { MeterCut } from "./meter-cut";
import type { SectionUse, SystemCut } from "./system-cut";
import { countRequest, messageKey, messageParts, sumOf } from "./context-tokens";

/** An estimate of the context as the request being made carries it, and how far off it may be either way. */
export interface ContextNow {
	tokens: number;
	margin: number;
	/** Only superseded system text left since the reading, no edit: the line says so. */
	system?: true;
	/** Only old results left, which dev3 took out itself. */
	old?: true;
}

/** What one call's stamp keeps of its request: dev3's count of it, and the projection when edits made one necessary. */
export interface CallCount {
	size: number;
	now?: ContextNow;
	/** The old meter lines this request is the first to leave out. */
	cut?: MeterCut;
	/** The superseded system text this request is the first to leave out. */
	system?: SystemCut;
	/** The call sends a changed section by its parts; system text an earlier call sent whole stays so, cached as it is. */
	changes?: true;
	/** Later system text stands where it was added, in a chat with rewritten messages too (`context-rewrite.ts`). */
	placed?: true;
	/** The system text in force and the tool schemas, where they alone reach the cleanup's target. */
	fixed?: number;
}

/** The request just made, as `context_list` breaks it down: the meter writes it on every call, in this process only. */
export interface LastRequest extends RequestCount {
	model: CountModel;
	/** `provider/id`; a reading of another model does not measure this one. */
	modelKey: string | null;
	/** What counts as full, in tokens: what the meter line measures against. */
	full: number | null;
	/** Where a cleanup aims, in tokens; null for a chat without limits. */
	target: number | null;
	/** What the provider's own readings say a message costs per token dev3 counts ({@link measuredScales}). */
	scales: MeasuredScales;
	/** The size of each meter line in it, by the key of the reply it stands before; the fresh line is not among them. */
	lines: ReadonlyMap<string, number>;
	/** The system text by pi section, as sent: what is in force, and older versions still in the request. */
	sections: readonly SectionUse[];
}

/** Shared by the meter, which fills it, and the context tools, which read it. */
export interface RequestLedger {
	last: LastRequest | null;
}

/** Counting error of what changed and no reading measured, beside what the last reading itself shows. */
const COUNT_ERROR = 0.08;
/** The same for a message whose cost two readings measured: they also hold what came in beside it. */
const MEASURED_ERROR = 0.04;
/** The error of a count no reading of this model corrects: a first call after a compaction or a model switch. */
const UNANCHORED_ERROR = 0.2;
/** How far a reading may correct the count: beyond it, something other than token density differs. */
const CORRECTION = { least: 0.7, most: 1.6 };
const MEASURED_CORRECTION = { least: 0.3, most: 3 };
/** Below this, a meter line and the framing around a message weigh too much in the difference of two readings. */
const MIN_MEASURED_TOKENS = 1_000;
/** The meter line each call adds, which no session entry holds. */
const METER_LINE_TOKENS = 50;
const MIN_MARGIN = 500;

type Usage = { input?: unknown; output?: unknown; cacheRead?: unknown; cacheWrite?: unknown; totalTokens?: unknown };
type ReplyMessage = CountedMessage & { stopReason?: string; usage?: Usage & { reasoning?: unknown } };

export interface ProjectionEntry {
	id?: string;
	type: string;
	targetId?: string;
	replacement?: { content?: unknown } | null;
	/** A `custom_message` entry's own text. */
	content?: unknown;
	message?: ReplyMessage;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
export const failedReply = (message: ReplyMessage | undefined) => message?.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted");
const between = (value: number, { least, most }: { least: number; most: number }) => Math.min(most, Math.max(least, value));

/** What a reply's usage says its request and answer held together; 0 when it says nothing. */
export function confirmedTokens(message: ReplyMessage | undefined): number {
	if (message?.role !== "assistant" || failedReply(message)) return 0;
	const { usage } = message;
	return count(usage?.totalTokens) || count(usage?.input) + count(usage?.output) + count(usage?.cacheRead) + count(usage?.cacheWrite);
}

/** The request alone, as the provider counted it: its reading less the answer. */
function confirmedInput(reply: ReplyMessage, model: CountModel): number {
	return Math.max(0, confirmedTokens(reply) - (count(reply.usage?.output) || sumOf(messageParts(reply, model))));
}

export const modelKeyOf = (message: CountedMessage): string => `${message.provider ?? ""}/${message.model ?? ""}`;

/** What came in between two readings, and what they say it cost. */
interface Measured {
	since: ReplyMessage[];
	before: ReplyMessage;
	reply: ReplyMessage;
	/** Undefined until somebody asks; null for too little to measure. */
	scale?: number | null;
}

interface Readings {
	/** By a message's key, oldest first. */
	measured: Map<string, Measured[]>;
	before: ReplyMessage | null;
	since: ReplyMessage[];
	comparable: boolean;
}

const READINGS: Fold<ProjectionEntry, Readings, { model: CountModel; modelKey: string | null }> = {
	start: () => ({ measured: new Map(), before: null, since: [], comparable: false }),
	add(state, { type, message, content }, _index, _branch, { model, modelKey }) {
		if (type === "compaction") state.before = null;
		else if (type === "context_edit") state.comparable = false;
		else if (type === "custom_message") state.since.push({ role: "custom", content });
		if (type !== "message" || !message || failedReply(message)) return;
		if (message.role !== "assistant") {
			state.since.push(message);
			if (message.role === "system") state.comparable = false;
			return;
		}
		if (confirmedTokens(message) === 0 || modelKeyOf(message) !== modelKey) {
			state.before = null;
			return;
		}
		const { before, since } = state;
		// Thinking the next turn no longer carries would read as a smaller message.
		const lostThinking = !model.keepsReasoning && since.some(({ role }) => role === "user") && count(before?.usage?.reasoning) > 0;
		if (before && state.comparable && !lostThinking) {
			const measured: Measured = { since, before, reply: message };
			for (const each of since) {
				if (each.role === "custom") continue;
				const key = messageKey(each);
				const known = state.measured.get(key);
				if (known) known.push(measured);
				else state.measured.set(key, [measured]);
			}
		}
		state.before = message;
		state.since = [];
		state.comparable = true;
	},
};

function scaleOf(measured: Measured, model: CountModel): number | null {
	if (measured.scale === undefined) {
		const counted = measured.since.reduce((sum, each) => sum + sumOf(messageParts(each, model)), 0);
		measured.scale = counted < MIN_MEASURED_TOKENS ? null : between((confirmedInput(measured.reply, model) - confirmedTokens(measured.before) - METER_LINE_TOKENS) / counted, MEASURED_CORRECTION);
	}
	return measured.scale;
}

/** Costs per token dev3 counts, by {@link messageKey}. */
export interface MeasuredScales {
	get: (key: string) => number | undefined;
}

/**
 * What each large message really cost, from readings the session already has: between two replies with no edit in
 * between, the request grew by exactly what came in. The factor is that growth over dev3's count of it, so one
 * provider's token density, or an image, needs no guess. For the message as it came in. A message is
 * counted once its cost is asked for: a long chat holds far more than its context.
 */
export function measuredScales(branch: readonly ProjectionEntry[], model: CountModel, modelKey: string | null): MeasuredScales {
	const { measured } = folded(branch, READINGS, { model, modelKey });
	return {
		get(key) {
			const known = measured.get(key) ?? [];
			for (let index = known.length - 1; index >= 0; index--) {
				const scale = scaleOf(known[index], model);
				if (scale !== null) return scale;
			}
			return undefined;
		},
	};
}

interface UnseenEdits {
	/** Index of the newest reply with usage since the last compaction; -1 when there is none. */
	anchor: number;
	/** Entries changed since that reply, by index: edits the provider has not counted yet. */
	targets: number[];
}

/**
 * The edits committed since the last confirmed reading that changed something it counted. pi's own omission of a failed
 * attempt is none of them: it targets a reply newer than the reading, which never counted it.
 */
export function unseenEdits(branch: readonly ProjectionEntry[]): UnseenEdits {
	const { at, compaction } = branchFacts(branch);
	let anchor = branch.length - 1;
	while (anchor > compaction && !(branch[anchor].type === "message" && confirmedTokens(branch[anchor].message) > 0)) anchor--;
	if (anchor === compaction) anchor = -1;
	const targets = branch.slice(Math.max(anchor, compaction, 0)).flatMap((entry) => {
		if (entry.type !== "context_edit") return [];
		const target = at.get(entry.targetId ?? "") ?? -1;
		return target < 0 || (anchor < 0 ? failedReply(branch[target].message) : target > anchor) ? [] : [target];
	});
	return { anchor, targets: [...new Set(targets)] };
}

/** How big the chat is as its next call goes out: the provider's last reading, which dev3's own count may be well under, unless edits or a big new message made it old. */
export function chatTokens(branch: readonly ProjectionEntry[], call: CallCount | undefined): number {
	if (call?.now) return call.now.tokens;
	const { anchor } = unseenEdits(branch);
	return Math.max(call?.size ?? 0, anchor < 0 ? 0 : confirmedTokens(branch[anchor].message));
}

/** Where in the request the earliest unseen edit is: everything from there on is sent anew. */
function editedFrom(messages: readonly CountedMessage[], branch: readonly ProjectionEntry[], targets: readonly number[]): number {
	if (targets.length === 0) return Number.POSITIVE_INFINITY;
	const time = branch[Math.min(...targets)].message?.timestamp;
	if (time === undefined) return 0;
	const index = messages.findIndex((message) => message.role !== "system" && (message.timestamp ?? -1) >= time);
	return index < 0 ? Number.POSITIVE_INFINITY : index;
}

/** The meter lines the last reading counted and this request leaves out. */
export interface LinesOut {
	lines: readonly CountedMessage[];
	/** Whether the reading still counted the line before `reply`: a line cut earlier is not taken off again with its reply. */
	counted: (reply: CountedMessage) => boolean;
	/** Superseded system text cut since that reading, in dev3's count. */
	system: number;
}
const NO_LINES_OUT: LinesOut = { lines: [], counted: () => true, system: 0 };

export interface CallMade {
	request: RequestCount;
	scales: MeasuredScales;
	call: CallCount;
}

/**
 * The count of the request about to go out and, when edits the provider has not counted changed it, what the context
 * holds now. `messages`: the request but for its fresh meter line. `sizeBefore`: dev3's count of the request a reply
 * answered; null when no build stored it. `linesOut`: what was cut of the meter's lines and the system text since the
 * reading at an index. `headChanged`: the request's first message changed, so all of it is sent anew.
 */
export function countCall(
	messages: readonly CountedMessage[],
	branch: readonly ProjectionEntry[],
	model: CountModel,
	modelKey: string | null,
	sizeBefore: (reply: CountedMessage) => number | null,
	linesOut: (anchor: number) => LinesOut = () => NO_LINES_OUT,
	headChanged = false,
): CallMade {
	const unseen = unseenEdits(branch);
	const from = headChanged ? 0 : editedFrom(messages, branch, unseen.targets);
	const out = linesOut(unseen.anchor);
	const scales = measuredScales(branch, model, modelKey);
	const { edited, edits: made } = branchFacts(branch);
	const request = countRequest(messages, model, from, (message) => (edited.has(messageKey(message)) ? 1 : (scales.get(messageKey(message)) ?? 1)));
	// Unscaled, so the next reading corrects the count itself.
	const size = countRequest(messages, model, from).total;
	if (unseen.targets.length === 0 && out.system === 0) return { request, scales, call: { size } };
	const reply = unseen.anchor < 0 ? undefined : branch[unseen.anchor].message;
	const before = reply && modelKeyOf(reply) === modelKey ? sizeBefore(reply) : null;
	const now = reply && before ? anchored({ messages, branch, model, scales, reply, sizeBefore: before, unseen, linesOut: out }, request.unsureReasoning) : unanchored(request);
	return { request, scales, call: { size, now: unseen.targets.length === 0 ? { ...now, system: true } : unseen.targets.every((target) => isOldResultStub(made.get(branch[target].id ?? "")?.slice(-1)[0]?.edit.replacement?.content)) ? { ...now, old: true } : now } };
}

function unanchored(request: RequestCount): ContextNow {
	return { tokens: request.total, margin: Math.round(request.total * UNANCHORED_ERROR) + request.unsureReasoning };
}

interface Anchor {
	messages: readonly CountedMessage[];
	branch: readonly ProjectionEntry[];
	model: CountModel;
	scales: MeasuredScales;
	reply: ReplyMessage;
	sizeBefore: number;
	unseen: UnseenEdits;
	linesOut: LinesOut;
}

/**
 * The confirmed reading, plus what came in since, less what the edits took out. What a pair of readings measured counts
 * at that cost. For the rest, how far the last reading was from dev3's count of the same request is either denser text,
 * which scales the change too, or something fixed the count misses, which does not: the middle, with both in the margin.
 */
function anchored({ messages, branch, model, scales, reply, sizeBefore, unseen, linesOut }: Anchor, lostReasoning: number): ContextNow {
	const ratio = between(confirmedInput(reply, model) / sizeBefore, CORRECTION);
	const scale = (1 + ratio) / 2;
	const doubt = COUNT_ERROR + Math.abs(ratio - 1) / 2;
	let change = 0;
	let error = 0;
	const move = (tokens: number, measured: number | undefined, sign: 1 | -1) => {
		change += sign * tokens * (measured ?? scale);
		error += tokens * (measured === undefined ? doubt : measured * MEASURED_ERROR);
	};
	const at = messages.findIndex((message) => messageKey(message) === messageKey(reply));
	const since = messages.filter((message, index) => (at >= 0 ? index > at : (message.timestamp ?? 0) > (reply.timestamp ?? 0)));
	for (const message of since) move(sumOf(messageParts(message, model)), undefined, 1);
	for (const line of linesOut.lines) move(sumOf(messageParts(line, model)), undefined, -1);
	if (linesOut.system > 0) move(linesOut.system, undefined, -1);
	const lines = [...messages.filter((message) => message.customType === "dev3-meter"), ...linesOut.lines];
	const line = lines.length ? lines.reduce((sum, message) => sum + sumOf(messageParts(message, model)), 0) / lines.length : 0;
	const { edits: made } = branchFacts(branch);
	for (const target of unseen.targets) {
		const { id } = branch[target];
		const message = entryMessage(branch[target]);
		if (!message) continue;
		const edits = made.get(id ?? "") ?? [];
		const earlier = edits.filter(({ index }) => index < unseen.anchor).pop()?.edit;
		const measured = earlier ? undefined : scales.get(messageKey(message));
		const was = versionTokens(message, earlier, model);
		const is = versionTokens(message, edits[edits.length - 1].edit, model);
		// A folded user message keeps its own words around the fold, at their own cost; a result becomes new text.
		move(was, measured, -1);
		move(is, message.role === "user" ? measured : undefined, 1);
		if (message.role !== "assistant" || is > 0 || was === 0) continue;
		// A dropped reply takes its thinking along, and the meter line before it.
		if (linesOut.counted(message)) move(line, undefined, -1);
		if (model.keepsReasoning) move(messageParts(message, model).reasoning ?? 0, 1, -1);
	}
	return {
		tokens: Math.max(0, Math.round(confirmedTokens(reply) + change - lostReasoning)),
		margin: Math.max(MIN_MARGIN, Math.round(error)) + lostReasoning,
	};
}

/** An entry's content as `edit` leaves it, or as stored without one, in a form two of them compare by. */
export function contentAfter(entry: ProjectionEntry, edit: ProjectionEntry | undefined): string {
	if (edit && !edit.replacement) return "";
	const content = edit ? edit.replacement?.content : (entry.content ?? entry.message?.content);
	return JSON.stringify(typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []));
}

function entryMessage(entry: ProjectionEntry): CountedMessage | undefined {
	return entry.type === "custom_message" ? { role: "custom", content: entry.content } : entry.message;
}

/** A message's visible tokens as one edit left it, or as stored without one; its thinking is counted apart. */
function versionTokens(message: CountedMessage, edit: ProjectionEntry | undefined, model: CountModel): number {
	if (edit && !edit.replacement) return 0;
	const { reasoning: _reasoning, ...parts } = messageParts(edit ? { ...message, content: edit.replacement?.content } : message, model);
	return sumOf(parts);
}

/** Where an estimate stands to a target: past it only when its whole error is. */
export function standsTo(now: ContextNow, target: number): "above" | "near" | "reached" {
	if (now.tokens - now.margin > target) return "above";
	return now.tokens + now.margin <= target ? "reached" : "near";
}
