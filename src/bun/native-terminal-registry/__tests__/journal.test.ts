import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeJournalFrame, JournalWriter, parseJournal, pushFrameCapped } from "../journal";

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe("native-session journal frames", () => {
	it("caps the rolling buffer to maxBytes, keeping the newest frame even when it alone is over the cap", () => {
		let frames: string[] = [];
		let bytes = 0;
		for (let i = 0; i < 50; i++) {
			const line = encodeJournalFrame(i, "t", enc(`chunk-${i}-`.repeat(4)));
			({ frames, bytes } = pushFrameCapped(frames, bytes, line, 400));
		}
		expect(bytes).toBeLessThanOrEqual(400);
		expect(frames.length).toBeGreaterThanOrEqual(1);
		// Oldest frames were dropped; the most recent one is always retained.
		const parsed = parseJournal(frames.join(""));
		expect(parsed[parsed.length - 1]?.seq).toBe(49);
		{
			const huge = encodeJournalFrame(0, "t", enc("x".repeat(1000)));
			const { frames, bytes } = pushFrameCapped([], 0, huge, 100);
			expect(frames).toHaveLength(1);
			expect(bytes).toBeGreaterThan(100);
		}
	});

	it("keeps the last complete journal when publishing the next tail fails", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-native-journal-atomic-"));
		const path = join(dir, "journal.ndjson");
		const oldLine = encodeJournalFrame(0, "2026-07-20T00:00:00.000Z", enc("old\n"));
		try {
			writeFileSync(path, oldLine);
			mkdirSync(`${path}.${process.pid}.tmp`);
			const writer = new JournalWriter(path);
			writer.record(enc("new\n"), "2026-07-20T00:00:01.000Z");
			writer.stop();

			expect(readFileSync(path, "utf8")).toBe(oldLine);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
