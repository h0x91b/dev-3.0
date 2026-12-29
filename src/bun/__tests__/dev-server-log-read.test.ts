import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DevServerLogFilter } from "../../shared/dev-server-log";
import { readDevServerLogFrom } from "../dev-server-log";

describe("reading a log from where the last read ended", () => {
	it("returns each byte once, never half a character, and says so when it skipped output", () => {
		const path = join(mkdtempSync(join(tmpdir(), "dev3-log-read-")), "dev-server.log");
		const arrow = Buffer.from("➜");
		writeFileSync(path, Buffer.concat([Buffer.from("one\n"), arrow.subarray(0, 2)]));
		const first = readDevServerLogFrom(path, null);
		expect(first).toEqual({ exists: true, text: "one\n", offset: 4, skipped: false });

		appendFileSync(path, Buffer.concat([arrow.subarray(2), Buffer.from(" two\n")]));
		const second = readDevServerLogFrom(path, first.offset);
		expect(second).toMatchObject({ text: "➜ two\n", skipped: false });
		expect(readDevServerLogFrom(path, second.offset).text).toBe("");

		// A flood: only the newest whole lines that fit.
		appendFileSync(path, "aaaaaaaa\nbbbb\ncccc\n");
		expect(readDevServerLogFrom(path, second.offset, 12)).toMatchObject({ text: "bbbb\ncccc\n", skipped: true });

		// The writer trimmed the file: the old offset is past its end.
		writeFileSync(path, "kept\n");
		expect(readDevServerLogFrom(path, 500)).toEqual({ exists: true, text: "kept\n", offset: 5, skipped: true });
	});
});

describe("the coloured copy of a log", () => {
	it("keeps colours and styles only, while the plain log keeps none", () => {
		const raw = "\u001b]0;title\u0007\u001b[2J\u001b[32mok\u001b[0m \u001b]8;;http://evil.test\u0007link\u001b]8;;\u0007\u001b[1A\u0007\n\u001b[33m10%\r20%\u001b[0m\n";
		expect(new DevServerLogFilter(true).push(raw)).toBe("\u001b[32mok\u001b[0m link\n\u001b[33m20%\u001b[0m\n");
		expect(new DevServerLogFilter().push(raw)).toBe("ok link\n20%\n");
	});
});
