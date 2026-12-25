import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { archiveLogFile, readArchiveEntry } from "../log-archive";

let root: string;

function writeDay(day: string, content = `${day} 00:00:00.000 INFO  [1:test] line\n`.repeat(200)): string {
	const dir = join(root, day.slice(0, 4), day.slice(5, 7));
	mkdirSync(dir, { recursive: true });
	const file = join(dir, `${day}.log`);
	writeFileSync(file, content);
	return file;
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-log-archive-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("archiveLogFile verify-before-delete", () => {
	it("rewrites a corrupt archive instead of trusting it, keeping the log until the new one verifies", async () => {
		const file = writeDay("2026-11-01");
		writeFileSync(`${file}.tgz`, "not a gzip stream");

		expect(await archiveLogFile(join(root, "2026", "11"), "2026-11-01.log")).toBe("archived");
		expect(existsSync(file)).toBe(false);
		expect((await readArchiveEntry(`${file}.tgz`)).name).toBe("2026-11-01.log");
	});

	it("keeps the log when the archive was written from different content", async () => {
		const file = writeDay("2026-11-01");
		const dir = join(root, "2026", "11");
		await archiveLogFile(dir, "2026-11-01.log");
		// A late writer recreated the day file with new lines after it was packed.
		writeDay("2026-11-01", "late line\n");

		expect(await archiveLogFile(dir, "2026-11-01.log")).toBe("archived");
		expect(existsSync(file)).toBe(false);
		expect((await readArchiveEntry(`${file}.tgz`)).size).toBe("late line\n".length);
	});
});

