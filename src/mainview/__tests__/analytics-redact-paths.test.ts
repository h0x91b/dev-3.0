/**
 * Error strings are the one telemetry channel that carries free-form text, and an
 * app wrapping git and worktrees puts absolute paths in them constantly. A path is
 * the customer's repo name and the user's own name — exactly what the README says
 * never leaves the machine.
 */
import { describe, it, expect } from "vitest";
import { redactPaths, splitAbsolutePaths } from "../../shared/redact-paths";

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
		["cwd C:\\Users\\arseny", "cwd …"],
		["log ~/src/acme/run.log", "log …/run.log"],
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
		["wss://host.test/rpc?token=SECRET", "…"],
		["blob:https://media.test/SECRET", "blob:…"],
	])("keeps nothing of a web address: %s", (text, expected) => {
		expect(redactPaths(text)).toBe(expected);
	});

	it("redacts every path in one string, not just the first", () => {
		const redacted = redactPaths("copy /Users/a/nda-client/x.ts -> /Users/a/other-client/y.ts");
		expect(redacted).not.toContain("nda-client");
		expect(redacted).not.toContain("other-client");
		expect(redacted).toContain("x.ts");
		expect(redacted).toContain("y.ts");
	});
});

describe("splitAbsolutePaths", () => {
	it.each([
		['<image src="C:\\Users\\Jane Doe\\shot.png"/>', ["C:\\Users\\Jane Doe\\shot.png"]],
		['<reply>"/Users/Jane Doe/a.png" and /tmp/run.log</reply><reply>C:/Users/b/c.ts -I"/Users/J D/e"</reply>', ["/Users/Jane Doe/a.png", "/tmp/run.log", "C:/Users/b/c.ts", "/Users/J D/e"]],
		['see https://media.test/acme/clip.mp4, src/app.ts and <A b="c"/> <D e="f"/>', []],
	])("marks only the absolute paths: %s", (text, paths) => {
		const parts = splitAbsolutePaths(text);
		expect(parts.filter((part) => part.path).map((part) => part.text)).toEqual(paths);
		expect(parts.map((part) => part.text).join("")).toBe(text);
	});
});
