/**
 * The model's meter (design note §7, "give the model a meter"): before every model call the agent sees where it
 * stands, as one line that is never stored in the session.
 *
 * The request stays append-only, which a provider's prompt cache needs (review 2662 B1): each past call's meter is
 * re-created at its own place with the same bytes, a pure function of what came before it, and the fresh one goes
 * last. `meterAt` is the seam anything that later manages the context for the model reads its numbers from.
 */

import type { ExtensionFactory } from "./turn";

export const METER_CUSTOM_TYPE = "dev3-meter";

export interface Meter {
	/** The user's messages so far in the session, compacted ones included. */
	message: number;
	/** Model calls since the latest user message, this one included. */
	call: number;
	/** Tokens the context held at the last reply before this call; null when there is none in view. */
	contextTokens: number | null;
	contextWindow: number | null;
	/** What the session's replies cost so far, in USD; null when unpriced or on a subscription. */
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
	usage?: Usage;
	/** A tool result's details: a subagent puts its own spend in `usage.cost` (H9). */
	details?: unknown;
}

interface BranchEntry {
	type: string;
	message?: MeterMessage;
}

/** What the session holds that the context no longer shows (compacted away): constant between two compactions. */
export interface MeterBase {
	messages: number;
	costUsd: number;
	priced: boolean;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

function costOf(message: MeterMessage): number {
	if (message.role === "assistant") return count(message.usage?.cost?.total);
	if (message.role === "toolResult") {
		// A subagent's spend counts only where it is the user's bill: per token, at real prices (review 2665 W4).
		const usage = (message.details as { usage?: { cost?: unknown; priced?: unknown; billing?: unknown } } | undefined)?.usage;
		return usage?.billing === "subscription" || usage?.priced === false ? 0 : count(usage?.cost);
	}
	return 0;
}

/** Tokens a reply reports for its whole request, as pi counts context: 0 for a failed or aborted one. */
function contextOf(message: MeterMessage): number {
	if (message.role !== "assistant" || message.stopReason === "error" || message.stopReason === "aborted") return 0;
	const usage = message.usage;
	return count(usage?.totalTokens) || count(usage?.input) + count(usage?.output) + count(usage?.cacheRead) + count(usage?.cacheWrite);
}

const key = (message: MeterMessage) => `${message.role}:${message.timestamp ?? ""}`;

/** The branch's user messages and costs whose messages are not in `context`, summed in branch order. */
export function meterBase(branch: readonly BranchEntry[], context: readonly MeterMessage[]): MeterBase {
	const shown = new Set(context.map(key));
	const base: MeterBase = { messages: 0, costUsd: 0, priced: false };
	for (const entry of branch) {
		const message = entry.type === "message" ? entry.message : undefined;
		if (!message || shown.has(key(message))) continue;
		if (message.role === "user") base.messages += 1;
		const cost = costOf(message);
		if (cost > 0) {
			base.costUsd += cost;
			base.priced = true;
		}
	}
	return base;
}

/** The meter of the call whose request ends just before `context[end]`; it reads nothing at or after `end`. */
export function meterAt(context: readonly MeterMessage[], end: number, base: MeterBase, contextWindow: number | null, showCost: boolean): Meter {
	let message = base.messages;
	let cost = base.costUsd;
	let priced = base.priced;
	let call = 1;
	let contextTokens: number | null = null;
	for (let index = 0; index < end; index++) {
		const each = context[index];
		if (each.role === "user") {
			message += 1;
			call = 1;
		} else if (each.role === "assistant") {
			call += 1;
			contextTokens = contextOf(each) || contextTokens;
		}
		const spent = costOf(each);
		if (spent > 0) {
			cost += spent;
			priced = true;
		}
	}
	return { message, call, contextTokens, contextWindow, costUsd: showCost && priced ? cost : null };
}

function tokens(value: number): string {
	if (value < 1_000) return String(value);
	const thousands = value / 1_000;
	const k = thousands.toFixed(thousands >= 100 ? 0 : 1);
	if (Number(k) < 1_000) return `${k}k`;
	const millions = value / 1_000_000;
	return `${millions.toFixed(millions >= 10 ? 0 : 1)}M`;
}

/** One line, in the same words every time, so the model can rely on it. */
export function formatMeter(meter: Meter): string {
	const parts = [`message ${meter.message}`, `call ${meter.call}`];
	if (meter.contextWindow !== null) {
		parts.push(
			meter.contextTokens === null
				? `context unknown of ${tokens(meter.contextWindow)} tokens`
				: `context ${tokens(meter.contextTokens)} of ${tokens(meter.contextWindow)} tokens (${Math.round((meter.contextTokens / meter.contextWindow) * 100)}%)`,
		);
	}
	if (meter.costUsd !== null) parts.push(`cost so far $${meter.costUsd.toFixed(meter.costUsd < 1 ? 3 : 2)}`);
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
 * each line takes its timestamp from the message before it, and its numbers from what precedes it.
 */
export function withMeters<M extends MeterMessage>(context: readonly M[], base: MeterBase, contextWindow: number | null, showCost: boolean): (M | MeterLine)[] {
	const line = (end: number): MeterLine => ({
		role: "custom",
		customType: METER_CUSTOM_TYPE,
		content: formatMeter(meterAt(context, end, base, contextWindow, showCost)),
		display: false,
		timestamp: context[end - 1]?.timestamp ?? 0,
	});
	const out: (M | MeterLine)[] = [];
	context.forEach((message, index) => {
		if (message.role === "assistant" && index > 0) out.push(line(index));
		out.push(message);
	});
	out.push(line(context.length));
	return out;
}

export interface MeterOptions {
	/** False for a provider the account reaches through a subscription: its list prices are not what the user pays. */
	showCost: (provider: string | undefined) => boolean;
}

/**
 * Re-creates the meters on every call from `context_with_system`: it runs after every `context` handler (anything
 * that prunes the context runs first) and leaves pi's system messages where they are (review 2662 W2). Register it
 * last, so no later handler sees the meters as conversation.
 */
export function meterExtension(options: MeterOptions): ExtensionFactory {
	return (pi) => {
		pi.on("context_with_system", (event, ctx) => {
			const context = event.messages as unknown as MeterMessage[];
			const window = ctx.model && ctx.model.contextWindow > 0 ? ctx.model.contextWindow : null;
			const base = meterBase(ctx.sessionManager.getBranch() as unknown as BranchEntry[], context);
			return { messages: withMeters(context, base, window, options.showCost(ctx.model?.provider)) as unknown as typeof event.messages };
		});
	};
}
