/**
 * Error strings are the one telemetry channel that carries free-form text, and an
 * app wrapping git and worktrees puts absolute paths in them constantly. A path is
 * the customer's repo name and the user's own name — exactly what the README says
 * never leaves the machine.
 */
import { describe, it, expect } from "vitest";
import { redactPaths } from "../../shared/redact-paths";

describe("redactPaths", () => {
	it("keeps the basename and drops the directory tree above it", () => {
		expect(redactPaths("ENOENT, open '/Users/arseny/Desktop/src/acme-nda/config.ts'"))
			.toBe("ENOENT, open '…/config.ts'");
	});

	it("redacts Windows paths too", () => {
		expect(redactPaths("cannot read C:\\Users\\arseny\\projects\\acme\\index.ts"))
			.toBe("cannot read …/index.ts");
	});

	it.each([
		["ENOENT '/Users/arseny'", "ENOENT '…'"],
		["cwd /home/arseny/ gone", "cwd … gone"],
		["cwd C:\\Users\\arseny", "cwd …"],
		["log ~/src/acme/run.log", "log …/run.log"],
		["at /Volumes/work/acme/x.ts", "at …/x.ts"],
	])("keeps no home folder name: %s", (text, expected) => {
		expect(redactPaths(text)).toBe(expected);
	});

	it("redacts the URL forms a webview error uses", () => {
		expect(redactPaths("at file:///Users/arseny/secret-client/app.js:1:2"))
			.toBe("at …/app.js:1:2");
		expect(redactPaths("views://mainview/assets/index-abc123.js"))
			.toBe("…/index-abc123.js");
	});

	it.each([
		["https://media.test/acme/clip.mp4?sig=SECRET#frag", "…"],
		["https://media.test/clip.mp4?next=/a/SECRET", "…"],
		["https://media.test/it's(SECRET)?sig=SECRET", "…"],
		["wss://host.test/rpc?token=SECRET", "…"],
		["load 'https://media.test/SECRET.js'", "load '…'"],
		["blob:https://media.test/SECRET", "blob:…"],
	])("keeps nothing of a web address: %s", (text, expected) => {
		expect(redactPaths(text)).toBe(expected);
	});

	it("keeps the file name of our own script in a stack line, without its query", () => {
		const { origin } = window.location;
		expect(redactPaths(`at x (${origin}/assets/index-abc.js:1:2)`)).toBe("at x (…/index-abc.js:1:2)");
		expect(redactPaths(`${origin}/assets/index-abc.js?token=SECRET`)).toBe("…/index-abc.js");
		expect(redactPaths(`${origin}/file/SECRET/notes.txt`)).toBe("…");
	});

	it("redacts every path in one string, not just the first", () => {
		const redacted = redactPaths("copy /Users/a/nda-client/x.ts -> /Users/a/other-client/y.ts");
		expect(redacted).not.toContain("nda-client");
		expect(redacted).not.toContain("other-client");
		expect(redacted).toContain("x.ts");
		expect(redacted).toContain("y.ts");
	});

	it("stays fast on a long text without a break", () => {
		const text = "c".repeat(100_000);
		const started = performance.now();
		expect(redactPaths(text)).toBe(text);
		expect(performance.now() - started).toBeLessThan(2_000);
	});

	it("leaves an ordinary message alone", () => {
		expect(redactPaths("Cannot read properties of undefined (reading 'id')"))
			.toBe("Cannot read properties of undefined (reading 'id')");
	});

	it("does not mangle a relative path, which carries no identity", () => {
		expect(redactPaths("failed at src/bun/git.ts:42")).toBe("failed at src/bun/git.ts:42");
	});
});
