import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

// We test the real file-lock module against the real filesystem (tmpdir).
// No mocking — this is an integration-level unit test.

let tmpDir: string;

beforeEach(() => {
	tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "file-lock-test-"));
});

afterEach(() => {
	fs.rmSync(tmpDir, { recursive: true, force: true });
});

import { withFileLock, FileLockTimeoutError } from "../file-lock";

describe("withFileLock — mutual exclusion", () => {
	it("serializes concurrent operations on the same file", async () => {
		const filePath = path.join(tmpDir, "counter.json");
		fs.writeFileSync(filePath, "0");

		// Simulate 10 concurrent increments
		const increment = () =>
			withFileLock(filePath, async () => {
				const current = parseInt(fs.readFileSync(filePath, "utf-8"), 10);
				// Small delay to increase chance of race condition without lock
				await new Promise((resolve) => setTimeout(resolve, 5));
				fs.writeFileSync(filePath, String(current + 1));
			});

		await Promise.all(Array.from({ length: 10 }, () => increment()));

		const final = parseInt(fs.readFileSync(filePath, "utf-8"), 10);
		expect(final).toBe(10);
	});
});

describe("withFileLock — stale lock recovery", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		// Suppress expected "Breaking stale lock" warnings from the logger
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	it("does not break a fresh lock from another process", async () => {
		const filePath = path.join(tmpDir, "test.json");
		const lockDir = filePath + ".lock";

		// Create a fresh lock
		fs.mkdirSync(lockDir);
		const now = new Date();
		fs.utimesSync(lockDir, now, now);

		// Should timeout, not break the lock
		await expect(
			withFileLock(filePath, async () => "never", { timeout: 200, staleThreshold: 60000 }),
		).rejects.toThrow(FileLockTimeoutError);

		// Lock should still exist (not broken)
		expect(fs.existsSync(lockDir)).toBe(true);

		// Clean up
		fs.rmdirSync(lockDir);
	});
});

describe("withFileLock — a live holder slower than the stale threshold", () => {
	it("keeps its lock fresh for every other process", async () => {
		const filePath = path.join(tmpDir, "test.json");
		await withFileLock(filePath, async () => {
			const taken = fs.statSync(filePath + ".lock").mtimeMs;
			await vi.waitFor(() => expect(fs.statSync(filePath + ".lock").mtimeMs).toBeGreaterThan(taken + 200), { timeout: 5_000 });
		}, { staleThreshold: 100 });
		expect(fs.existsSync(filePath + ".lock")).toBe(false);
	});
});

describe("withFileLock — lock dir shape (backward compatibility)", () => {
	it("lock dir is interoperable with an older version (plain mkdir/rmdir)", async () => {
		const filePath = path.join(tmpDir, "interop", "tasks.json");
		const lockDir = filePath + ".lock";

		// New code acquires + releases (parent did not exist beforehand).
		await withFileLock(filePath, async () => "ok");

		// An older version acquires the SAME lock with a plain, non-recursive
		// mkdir and releases it with rmdir — must work without error.
		expect(() => fs.mkdirSync(lockDir)).not.toThrow();
		expect(() => fs.rmdirSync(lockDir)).not.toThrow();
	});
});

describe("withFileLock — stale-break backward compatibility", () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	afterEach(() => {
		warnSpy.mockRestore();
	});

	it("(a) breaks and acquires a stale lock created the OLD way (plain mkdir)", async () => {
		const filePath = path.join(tmpDir, "tasks.json");
		const lockDir = filePath + ".lock";

		// Old version's lock: a plain empty directory with a stale mtime. No
		// payload, no extra files — exactly what a pre-fix version leaves behind.
		fs.mkdirSync(lockDir);
		const past = new Date(Date.now() - 30000);
		fs.utimesSync(lockDir, past, past);

		const result = await withFileLock(filePath, async () => "recovered", {
			staleThreshold: 5000,
		});

		expect(result).toBe("recovered");
		// Lock released; no graveyard litter left behind on the happy path.
		expect(fs.existsSync(lockDir)).toBe(false);
		const siblings = fs.readdirSync(tmpDir).filter((n) => n.includes(".lock"));
		expect(siblings).toEqual([]);
	});
});

