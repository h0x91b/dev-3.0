import { describe, it, expect } from "vitest";
import { extractImagePaths, extractFilePaths, removeImagePath } from "../imageAttachments";

const UPLOADS = "/Users/me/.dev3.0/worktrees/me-proj/uploads";

function timed<T>(run: () => T): { result: T; ms: number } {
	const start = performance.now();
	const result = run();
	return { result, ms: performance.now() - start };
}

// One line, tens of thousands of slashes, no extension: the regexes these
// scanners replaced took seconds here (#2476).
const SLASH_HEAVY_LINE = Array.from({ length: 20_000 }, (_, i) => `/d${i}`).join("");
"/uploads/upload-1-abcd-".repeat(600);

describe("extractImagePaths", () => {
	it("keeps spaces inside an inline path", () => {
		expect(extractImagePaths("see /Users/a/Screenshot 2026-03-04.png here")).toEqual([
			"/Users/a/Screenshot 2026-03-04.png",
		]);
	});

	describe("long lines with many slashes", () => {
		const words = "Check the build result and describe the problems found in a note for the next agent";
		const longLine = Array.from({ length: 30 }, (_, i) => `${words.slice(i % 20, 20 + (i % 20))}/`)
			.join(" ")
			.repeat(2)
			.slice(0, 850);

		it("finishes quickly when there is no image extension", () => {
			expect(longLine.length).toBeGreaterThan(800);
			expect(longLine.split("/").length).toBeGreaterThan(28);
			const start = performance.now();
			expect(extractImagePaths(longLine)).toEqual([]);
			expect(performance.now() - start).toBeLessThan(200);
		});
	});

	it("stays linear on a long slash-heavy line", () => {
		const { result, ms } = timed(() => extractImagePaths(SLASH_HEAVY_LINE));
		expect(result).toEqual([]);
		expect(ms).toBeLessThan(250);
	});

	it("still finds the image at the end of a long slash-heavy line", () => {
		const text = `${SLASH_HEAVY_LINE}/x.png`;
		const { result, ms } = timed(() => extractImagePaths(text));
		expect(result).toEqual([text]);
		expect(ms).toBeLessThan(250);
	});
});

describe("extractFilePaths", () => {
	it("extracts an uploaded .txt attachment path", () => {
		const text = `${UPLOADS}/upload-1781612040314-24b3-pasted-text.txt\n`;
		expect(extractFilePaths(text)).toEqual([`${UPLOADS}/upload-1781612040314-24b3-pasted-text.txt`]);
	});

	it("does not match plain file paths mentioned in prose", () => {
		const text = "Please edit /Users/me/src/components/Foo.tsx and /etc/hosts.conf";
		expect(extractFilePaths(text)).toEqual([]);
	});

	it("stays linear on a long slash-heavy line", () => {
		const { result, ms } = timed(() => extractFilePaths(`${SLASH_HEAVY_LINE}/uploads`));
		expect(result).toEqual([]);
		expect(ms).toBeLessThan(250);
	});
});

describe("removeImagePath removes file attachments too", () => {
	it("removes an attachment path line, leaving the rest intact", () => {
		const p = `${UPLOADS}/upload-3-cafe-pasted-text.txt`;
		const text = `Look at this:\n${p}\nthanks`;
		expect(removeImagePath(text, p)).toBe("Look at this:\nthanks");
	});
});
