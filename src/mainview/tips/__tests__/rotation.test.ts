import { beforeEach, describe, it, expect } from "vitest";
import { selectTip as selectFrom, SNOOZE_MS } from "../rotation";
import { tipStateKey, type TipContext } from "../registry";
import { BUILTIN_TIPS } from "../builtins";
import { setAgentTrafficEnabledForTests } from "../../agent-traffic-flag";
import type { TipState } from "../../../shared/types";

// Keyed the way TipState stores them, so `seen[t.id]` reads like the persisted map.
const ALL_TIPS = BUILTIN_TIPS.map((t) => ({ ...t, id: tipStateKey(t) }));
const selectTip = (state: TipState, context?: TipContext) => selectFrom(ALL_TIPS, state, context);

function freshState(overrides: Partial<TipState> = {}): TipState {
	return { snoozedUntil: 0, seen: {}, rotationIndex: 0, ...overrides };
}

const MAX_SCORE = Math.max(...ALL_TIPS.map((t) => t.score));

describe("tips", () => {
	// Selection logic is the subject here, so every tip in the registry counts —
	// including the one gated behind the agent-traffic beta, whose own hiding is
	// asserted in agent-traffic-flag.test.tsx.
	beforeEach(() => setAgentTrafficEnabledForTests(true));

	it("always picks from the highest available tier first", () => {
		// Across many rotation indexes, a fresh state must always surface a top-tier tip.
		for (let i = 0; i < 50; i++) {
			const tip = selectTip(freshState({ rotationIndex: i }));
			expect(tip).not.toBeNull();
			expect(tip!.score).toBe(MAX_SCORE);
		}
	});

	it("skips tips that are on cooldown", () => {
		const now = Date.now();
		const topTier = ALL_TIPS.filter((t) => t.score === MAX_SCORE);
		const seen = { [topTier[0].id]: now };
		// The seen top-tier tip must never be returned while on cooldown.
		for (let i = 0; i < 20; i++) {
			const tip = selectTip(freshState({ seen, rotationIndex: i }));
			expect(tip!.id).not.toBe(topTier[0].id);
		}
	});

	it("returns null when snoozed", () => {
		const state = freshState({ snoozedUntil: Date.now() + SNOOZE_MS });
		expect(selectTip(state)).toBeNull();
	});

	// --- Context (surface) sorting -------------------------------------------
});
