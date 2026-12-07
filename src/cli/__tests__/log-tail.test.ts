import { closeSync, fstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLogTail, type LogTailIo } from "../log-tail";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function logFile(content: string): string {
	const dir = mkdtempSync(join(tmpdir(), "dev3-log-tail-"));
	dirs.push(dir);
	const path = join(dir, "remote.log");
	writeFileSync(path, content);
	return path;
}

/** Real fs, counting how many bytes the tail actually pulled off disk. */
function countingIo(): LogTailIo & { bytesRead: number } {
	const io = {
		bytesRead: 0,
		openSync,
		fstatSync,
		closeSync,
		readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number {
			const read = readSync(fd, buffer, offset, length, position);
			io.bytesRead += read;
			return read;
		},
	};
	return io;
}

describe("readLogTail", () => {
	// Review of <pr:2505>: remote.log is append-only and never trimmed.
	it("reads only a window at the end of a large log", () => {
		const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i} ${"x".repeat(40)}`);
		const path = logFile(`${lines.join("\n")}\n`);
		const io = countingIo();

		expect(readLogTail(path, 3, 4096, io)).toBe(lines.slice(-3).join("\n"));
		expect(io.bytesRead).toBeLessThanOrEqual(4096);
	});

	it("keeps multi-byte characters intact across window edges", () => {
		const lines = Array.from({ length: 50 }, (_, i) => `ошибка ${i} — ñandú ✓`);
		const path = logFile(lines.join("\n"));

		for (const chunk of [1, 3, 7, 64]) {
			expect(readLogTail(path, 4, chunk), `chunk ${chunk}`).toBe(lines.slice(-4).join("\n"));
		}
	});

	it("returns the whole file when it has fewer lines than asked, and nothing for an empty one", () => {
		expect(readLogTail(logFile("a\nb\n"), 10, 1)).toBe("a\nb");
		expect(readLogTail(logFile(""), 10)).toBe("");
	});
});
