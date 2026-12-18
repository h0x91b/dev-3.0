/**
 * The model's meter (design note §7, "give the model a meter"): before every model call the agent sees where it
 * stands, as one trailing line that is never stored in the session.
 *
 * `readMeter` is the seam: anything that later manages the context for the model (`context_edit` entries) reads
 * the same numbers from it; `meterExtension` only shows them.
 */

import type { ExtensionFactory } from "./turn";

export const METER_CUSTOM_TYPE = "dev3-meter";

export interface Meter {
	/** User messages on the session's active branch, the current one included. */
	turn: number;
	/** Tokens in the context now; null when pi cannot tell yet (right after a compaction). */
	contextTokens: number | null;
	contextWindow: number | null;
	/** What the branch's replies cost so far, in USD; null when the model has no price. */
	costUsd: number | null;
}

interface BranchEntry {
	type: string;
	message?: { role?: string; usage?: { cost?: { total?: unknown } } };
}

/** The slice of pi's extension context the meter reads. */
export interface MeterContext {
	sessionManager: { getBranch(): readonly BranchEntry[] };
	getContextUsage(): { tokens: number | null; contextWindow: number } | undefined;
}

export function readMeter(ctx: MeterContext): Meter {
	let turn = 0;
	let cost = 0;
	let priced = false;
	for (const entry of ctx.sessionManager.getBranch()) {
		if (entry.type !== "message" || !entry.message) continue;
		if (entry.message.role === "user") turn += 1;
		const total = entry.message.role === "assistant" ? entry.message.usage?.cost?.total : undefined;
		if (typeof total === "number" && Number.isFinite(total) && total > 0) {
			cost += total;
			priced = true;
		}
	}
	const usage = ctx.getContextUsage();
	return {
		turn,
		contextTokens: usage?.tokens ?? null,
		contextWindow: usage && usage.contextWindow > 0 ? usage.contextWindow : null,
		costUsd: priced ? cost : null,
	};
}

function tokens(count: number): string {
	if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`;
	if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k`;
	return String(count);
}

/** One line, in the same words every time, so the model can rely on it. */
export function formatMeter(meter: Meter): string {
	const parts = [`turn ${meter.turn}`];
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

/** Appends the meter to what each model call sends. pi's `context` result reaches only that call, never the session file. */
export function meterExtension(now: () => number = Date.now): ExtensionFactory {
	return (pi) => {
		pi.on("context", (event, ctx) => {
			const line = { role: "custom" as const, customType: METER_CUSTOM_TYPE, content: formatMeter(readMeter(ctx)), display: false, timestamp: now() };
			return { messages: [...event.messages, line] };
		});
	};
}
