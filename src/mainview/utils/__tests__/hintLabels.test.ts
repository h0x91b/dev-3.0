import { describe, expect, it } from "vitest";
import { generateHintStrings } from "../hintLabels";

function isPrefixFree(hints: string[]): boolean {
	for (const a of hints) {
		for (const b of hints) {
			if (a !== b && b.startsWith(a)) return false;
		}
	}
	return true;
}

describe("generateHintStrings", () => {
	it("produces exactly `count` unique hints", () => {
		for (const count of [1, 5, 14, 26, 27, 100, 700]) {
			const hints = generateHintStrings(count);
			expect(hints).toHaveLength(count);
			expect(new Set(hints).size).toBe(count);
		}
	});

	it("never makes one hint a prefix of another", () => {
		for (const count of [1, 10, 26, 27, 53, 200]) {
			expect(isPrefixFree(generateHintStrings(count)), `count=${count}`).toBe(true);
		}
	});
});

