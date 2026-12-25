import { describe, expect, it } from "vitest";
import type { ChatPayment } from "../../../shared/harness-accounts";
import { chosenPayment } from "../chat-payment";
import type { LedgerRecord } from "../ledger";

const route = { accountId: "acc-1", provider: "anthropic" };
const at = (minute: number) => `2026-12-01T00:0${minute}:00.000Z`;

/** One finished run from before dev3 recorded who paid: only its cost can tell. */
function run(minute: number, costUsd: number | null, { modelCalls = 1, subagentTokens = 0, provider = "anthropic" as string | null, payment = undefined as ChatPayment["kind"] | undefined } = {}): LedgerRecord[] {
	const runId = `run-${minute}`;
	return [
		{ type: "run-start", runId, at: at(minute), pid: 1, instance: "i", route: { accountId: "acc-1", model: provider ? { provider, id: "m" } : null, thinkingLevel: null }, ...(payment ? { payment } : {}) },
		{ type: "run-end", runId, at: at(minute), outcome: "settled", piVersion: "1", stats: { elapsedMs: 1, waitedMs: 0, modelCalls, toolCalls: 0, failedToolCalls: 0, tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, subagentTokens, costUsd } },
	] as LedgerRecord[];
}

describe("what paid for the user's choice", () => {
	it("reads an older chat's payment from the cost of its last turn, and says unknown where that cannot tell", () => {
		expect(chosenPayment(undefined, [], route).kind).toBeNull();
		expect(chosenPayment(undefined, run(1, null), route).kind).toBe("subscription");
		expect(chosenPayment(undefined, run(1, 0.02), route).kind).toBe("api");
		expect(chosenPayment(undefined, [...run(1, 0.02), ...run(2, null)], route).kind).toBe("subscription");
		expect(chosenPayment(undefined, run(1, null, { modelCalls: 0 }), route).kind).toBe("unknown");
		// A subagent's key may have made that cost; a turn with no model named may have run on another provider's key.
		expect(chosenPayment(undefined, run(1, 0.02, { subagentTokens: 5 }), route).kind).toBe("unknown");
		expect(chosenPayment(undefined, run(1, 0.02, { provider: null }), route).kind).toBe("unknown");
		expect(chosenPayment(undefined, run(1, null, { provider: "openai" }), route).kind).toBeNull();
	});
});

