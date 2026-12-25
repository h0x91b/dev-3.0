import { describe, expect, it } from "vitest";
import { fuzzyRank, fuzzyScore } from "../fuzzyMatch";

describe("fuzzyScore", () => {
	it("does not match when query is not a subsequence", () => {
		expect(fuzzyScore("xyz", "Users").matched).toBe(false);
	});

	it("scores a prefix match higher than a scattered one", () => {
		const prefix = fuzzyScore("use", "Users").score;
		const scattered = fuzzyScore("urs", "Users").score;
		expect(prefix).toBeGreaterThan(scattered);
	});
});

describe("fuzzyRank", () => {
	it("is stable for equal scores", () => {
		const same = [
			{ id: "a", name: "abc" },
			{ id: "b", name: "abc" },
		];
		const ranked = fuzzyRank("abc", same, (p) => p.name);
		expect(ranked.map((r) => r.item.id)).toEqual(["a", "b"]);
	});
});
