import { computeTokenCostUsd, type TokenCounts } from "../../shared/agent-pricing";

describe("computeTokenCostUsd", () => {
	it("computes cost at API or caller-supplied rates, and zero unpriced for an unknown model", () => {
		// uses refreshed model and cache rates supplied by the caller
		const { costUsd, priced } = computeTokenCostUsd("new-model", {
			inputTokens: 1_000_000, outputTokens: 1_000_000,
			cacheCreationInputTokens: 2_000_000, cacheReadInputTokens: 1_000_000,
			cacheCreation5mInputTokens: 1_000_000, cacheCreation1hInputTokens: 1_000_000,
		}, () => ({ input: 2, output: 5, cacheRead: 0.25, cacheWrite5m: 3, cacheWrite1h: 4 }));
		expect(priced, "uses refreshed model and cache rates supplied by the caller").toBe(true);
		expect(costUsd, "uses refreshed model and cache rates supplied by the caller").toBe(14.25);

		// computes cost from input/output tokens at API rates
		const tokens: TokenCounts = {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			cacheCreationInputTokens: 0,
			cacheReadInputTokens: 0,
		};
		const { costUsd: costUsd2, priced: priced2 } = computeTokenCostUsd("claude-opus-4-8", tokens);
		expect(priced2, "computes cost from input/output tokens at API rates").toBe(true);
		expect(costUsd2, "computes cost from input/output tokens at API rates").toBeCloseTo(30, 6); // $5 in + $25 out

		// returns priced=false and zero cost for an unknown model
		const { costUsd: costUsd3, priced: priced3 } = computeTokenCostUsd("mystery-model", {
			inputTokens: 1_000_000,
			outputTokens: 0,
			cacheCreationInputTokens: 0,
			cacheReadInputTokens: 0,
		});
		expect(priced3, "returns priced=false and zero cost for an unknown model").toBe(false);
		expect(costUsd3, "returns priced=false and zero cost for an unknown model").toBe(0);
	});

	it("charges a Haiku 5.5 request over 100k prompt tokens five times as much, never a sum of requests", () => {
		const cost = (cacheReadInputTokens: number, oneRequest: boolean) => computeTokenCostUsd("claude-haiku-5-5", {
			inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens,
		}, undefined, oneRequest).costUsd;
		expect(cost(100_000, true)).toBeCloseTo(0.001, 9);
		expect(cost(200_000, true)).toBeCloseTo(0.01, 9);
		expect(cost(200_000, false)).toBeCloseTo(0.002, 9);
	});
});

