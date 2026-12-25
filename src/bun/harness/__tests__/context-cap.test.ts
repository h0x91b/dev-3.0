import { describe, expect, it } from "vitest";
import { refusedWindow } from "../context-cap";

describe("refusedWindow", () => {
	const sizes = { window: 600_000, refused: 300_000, accepted: 250_000 };

	it("takes the number the provider names, when it is below the window", () => {
		const named = (tokens: string) => refusedWindow(`This model's maximum context length is ${tokens} tokens. However, your messages resulted in 300000 tokens.`, sizes);
		expect(named("272000")).toBe(272_000);
		expect(named("400,000")).toBe(400_000);
		expect(named("600000")).toBeNull();
		expect(named("12")).toBeNull();
	});

	it("without a number falls back to the suggested 272k, but not under what a reply already used", () => {
		const unnamed = (over: object) => refusedWindow("Your input exceeds the context window of this model.", { ...sizes, ...over });
		expect(unnamed({})).toBe(272_000);
		expect(unnamed({ refused: 420_000, accepted: 390_000 })).toBe(390_000);
		// Refused below 272k: it proves nothing about a larger window.
		expect(unnamed({ refused: 150_000, accepted: 100_000 })).toBeNull();
		expect(unnamed({ window: 272_000 })).toBeNull();
	});
});

