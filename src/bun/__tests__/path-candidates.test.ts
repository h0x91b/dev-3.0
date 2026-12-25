import { describe, expect, it } from "vitest";
import { findPathCandidates } from "../../shared/path-candidates";

const paths = (text: string) => findPathCandidates(text).map((c) => c.cleanPath);

describe("findPathCandidates on every platform's spelling", () => {
	it("finds Windows drive paths with either separator", () => {
		expect(paths("saved to C:\\Users\\me\\proj\\notes.md today")).toEqual(["C:\\Users\\me\\proj\\notes.md"]);
		expect(paths("saved to C:/Users/me/proj/notes.md")).toEqual(["C:/Users/me/proj/notes.md"]);
	});

	it("stays fast on blobs with no separator, under and over the window size", () => {
		const started = performance.now();
		findPathCandidates(`${"a".repeat(4000)}\n${"a".repeat(200_000)}\n${"b/".repeat(3000)}`);
		expect(performance.now() - started).toBeLessThan(300);
	});
});

