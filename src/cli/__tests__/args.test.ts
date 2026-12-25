import { describe, it, expect } from "vitest";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs, resolveFileArgs } from "../args";

describe("parseArgs", () => {
	it("parses positionals, --key value, --key=value (keeping later =) and valueless boolean flags", () => {
		expect(parseArgs([])).toMatchObject({ positional: [], flags: {} });
		expect(parseArgs(["show", "abc123"])).toMatchObject({ positional: ["show", "abc123"], flags: {} });
		expect(parseArgs(["--project", "abc", "--status=in-progress", "--title=foo=bar", "--help"])).toMatchObject({
			positional: [],
			flags: { project: "abc", status: "in-progress", title: "foo=bar", help: "true" },
		});
	});
});

describe("resolveFileArgs", () => {
	const testDir = join(tmpdir(), `dev3-args-test-${process.pid}`);

	function createFile(name: string, content: string): string {
		const filePath = join(testDir, name);
		writeFileSync(filePath, content);
		return filePath;
	}

	beforeAll(() => {
		mkdirSync(testDir, { recursive: true });
	});

	afterAll(() => {
		rmSync(testDir, { recursive: true, force: true });
	});

	it("reads file content for @ flag values and positionals, including empty files", () => {
		const titleFile = createFile("title.txt", "File-based title");
		const descFile = createFile("desc.md", "# My Plan\nDo stuff");
		const noteFile = createFile("note.txt", "Important note");
		const emptyFile = createFile("empty.txt", "");
		const result = resolveFileArgs({
			flags: { title: `@${titleFile}`, description: `@${descFile}`, body: `@${emptyFile}` },
			positional: [`@${noteFile}`],
		});
		expect(result.flags).toMatchObject({ title: "File-based title", description: "# My Plan\nDo stuff", body: "" });
		expect(result.positional[0]).toBe("Important note");
	});
});

describe("parseArgs passthrough", () => {
	it("takes everything after the first -- verbatim, without parsing it as flags", () => {
		const result = parseArgs(["start", "--", "--own-db", "a b", "--", "@file"]);
		expect(result.passthrough).toEqual(["--own-db", "a b", "--", "@file"]);
		expect(result.positional).toEqual(["start"]);
		expect(result.flags).toEqual({});
	});
});
