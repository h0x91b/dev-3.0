import { describe, expect, it } from "vitest";
import { posix, win32 } from "node:path";
import { annotatePathRefs, findPathRefsInText, parsePathRefUri, qualifyPathsFor } from "../../shared/path-refs";
import { underRoot } from "../path-ref-resolve";

const WRITER = "a1c9fe4e-0000-4000-8000-000000000001";
const READER = "b2d0aa11-0000-4000-8000-000000000002";

describe("path token grammar", () => {
	it("reads the bracketed and bare forms, with and without a line", () => {
		const found = findPathRefsInText("see <path:a1c9fe4e/todo/x.md> and path:AI-Work/src/app.ts:12.");
		expect(found.map((m) => m.ref)).toEqual([
			{ project: "a1c9fe4e", path: "todo/x.md" },
			{ project: "AI-Work", path: "src/app.ts", line: 12 },
		]);
		expect(found[1]!.raw).toBe("path:AI-Work/src/app.ts:12");
	});

	it("refuses a token that climbs out of its project", () => {
		expect(parsePathRefUri("path:a1c9fe4e/../etc/passwd")).toBeNull();
		expect(parsePathRefUri("path:a1c9fe4e/a/./b")).toBeNull();
		expect(findPathRefsInText("path:a1c9fe4e/../../x")).toEqual([]);
	});
});

describe("qualifyPathsFor", () => {
	const exists = (p: string) => p === "todo/x.md" || p === "src/app.ts";

	it("leaves same-board text, absolute paths, URLs, refs, tokens and fenced code alone", () => {
		expect(qualifyPathsFor("todo/x.md", WRITER, WRITER, exists)).toBe("todo/x.md");
		const kept = "abs /r/todo/x.md, https://h/todo/x.md, seq:a1c9fe4e/4, path:a1c9fe4e/todo/x.md\n```\ncat todo/x.md\n```";
		expect(qualifyPathsFor(kept, WRITER, READER, exists)).toBe(kept);
	});
});

describe("annotatePathRefs", () => {
	it("leaves fenced code untouched, so a command in it still runs", () => {
		const text = "```\ncat path:a1c9fe4e/todo/x.md\n```";
		expect(annotatePathRefs(text, () => "/r/todo/x.md")).toBe(text);
	});
});

describe("resolving a token on Windows and POSIX hosts", () => {
	it("keeps the result inside the project root on both hosts", () => {
		expect(underRoot("C:\\p", "a/..\\..\\x", win32)).toBeNull();
		expect(underRoot("C:\\p", "a\\b.md", win32)).toBe("C:\\p\\a\\b.md");
		expect(underRoot("/p", "a/b.md", posix)).toBe("/p/a/b.md");
		expect(underRoot("/p-other", "x", posix)).toBe("/p-other/x");
		expect(underRoot("/p", "../p-other/x", posix)).toBeNull();
	});
});
