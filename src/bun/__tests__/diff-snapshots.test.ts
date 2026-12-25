import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { compressDiffSnapshots, readDiffSnapshot, writeDiffSnapshot } from "../diff-snapshots";

const DIFF = "diff --git a/ünïcode.ts b/ünïcode.ts\n+export const x = \"✓\";\n".repeat(200);
const OLD = new Date("2026-01-01T00:00:00Z");

let dir: string;

function writePlain(name: string, content: string, mtime: Date = OLD): void {
	writeFileSync(join(dir, name), content);
	utimesSync(join(dir, name), mtime, mtime);
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-diff-snapshots-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("diff snapshot files", () => {
	it("round-trips a diff through the gzip format and reads an old plain .patch as-is", () => {
		const name = writeDiffSnapshot(dir, "2026-10-28T10-00-00", DIFF);
		expect(name).toBe("2026-10-28T10-00-00.patch.gz");
		const raw = readFileSync(join(dir, name));
		expect(raw[0]).toBe(0x1f);
		expect(raw[1]).toBe(0x8b);
		expect(raw.length).toBeLessThan(Buffer.byteLength(DIFF) / 10);
		expect(readDiffSnapshot(join(dir, name))).toBe(DIFF);
		// An old uncompressed .patch reads as-is.
		writePlain("2026-03-10T19-23-18.patch", DIFF);
		expect(readDiffSnapshot(join(dir, "2026-03-10T19-23-18.patch"))).toBe(DIFF);
	});
});

describe("compressDiffSnapshots", () => {
	it("replaces each plain .patch with an identical .patch.gz keeping its mtime", () => {
		writePlain("2026-03-10T19-23-18.patch", DIFF);
		writePlain("2026-03-10T19-32-52.patch", `${DIFF}more\n`);

		const result = compressDiffSnapshots(dir, Date.now());

		expect(result.compressed).toBe(2);
		expect(result.skipped).toBe(0);
		expect(result.bytesAfter).toBeLessThan(result.bytesBefore);
		expect(readdirSync(dir).sort()).toEqual(["2026-03-10T19-23-18.patch.gz", "2026-03-10T19-32-52.patch.gz"]);
		expect(gunzipSync(readFileSync(join(dir, "2026-03-10T19-23-18.patch.gz"))).toString("utf-8")).toBe(DIFF);
		expect(statSync(join(dir, "2026-03-10T19-23-18.patch.gz")).mtimeMs).toBe(OLD.getTime());
		// A second pass is a no-op.
		expect(compressDiffSnapshots(dir, Date.now())).toMatchObject({ compressed: 0, skipped: 0 });
	});

	it("keeps the plain file when a same-stem .patch.gz holds different content", () => {
		writePlain("2026-03-10T19-23-18.patch", DIFF);
		writeFileSync(join(dir, "2026-03-10T19-23-18.patch.gz"), gzipSync("something else"));
		expect(compressDiffSnapshots(dir, Date.now())).toMatchObject({ compressed: 0, skipped: 1 });
		expect(readFileSync(join(dir, "2026-03-10T19-23-18.patch"), "utf-8")).toBe(DIFF);
	});
});

