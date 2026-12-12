import { existsSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { acquireRunLock, LOCK_FILE, type LockEnv } from "../lock";

let dir: string;
let clock: number;

const env = (over: Partial<LockEnv> = {}): Partial<LockEnv> => ({
	now: () => clock,
	isPidAlive: () => true,
	pid: 1000,
	instance: "me",
	staleMs: 60_000,
	...over,
});

function writeLock(owner: object | string, mtimeMs = clock): void {
	const path = join(dir, LOCK_FILE);
	writeFileSync(path, typeof owner === "string" ? owner : JSON.stringify(owner));
	utimesSync(path, new Date(mtimeMs), new Date(mtimeMs));
}

const other = { pid: 2000, instance: "them", runId: "r-them", startedAt: "2026-12-12T00:00:00.000Z" };

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "harness-lock-"));
	clock = Date.now();
});

describe("acquireRunLock", () => {
	it("takes a free lock, names its owner, and leaves no temp files", () => {
		const result = acquireRunLock(dir, "r1", env());
		expect(result.ok).toBe(true);
		expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), "utf8"))).toMatchObject({ pid: 1000, instance: "me", runId: "r1" });
		expect(readdirSync(dir)).toEqual([LOCK_FILE]);
	});

	it("refuses while a live, fresh holder has it — even a second turn of the same dev3", () => {
		expect(acquireRunLock(dir, "r1", env()).ok).toBe(true);
		const second = acquireRunLock(dir, "r2", env());
		expect(second).toEqual({ ok: false, holder: expect.objectContaining({ runId: "r1" }) });
		writeLock(other);
		expect(acquireRunLock(dir, "r3", env())).toEqual({ ok: false, holder: other });
	});

	it("takes over from a dead holder and reports who it was", () => {
		writeLock(other);
		const result = acquireRunLock(dir, "r1", env({ isPidAlive: (pid) => pid !== 2000 }));
		expect(result).toMatchObject({ ok: true, tookOver: other });
		expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), "utf8")).runId).toBe("r1");
	});

	it("takes over a lock nobody touched within the stale window, even if its pid is alive", () => {
		writeLock(other, clock - 61_000);
		expect(acquireRunLock(dir, "r1", env())).toMatchObject({ ok: true, tookOver: other });
	});

	it("treats its own pid under another instance id as a previous dev3 that pid belonged to", () => {
		writeLock({ ...other, pid: 1000 });
		expect(acquireRunLock(dir, "r1", env())).toMatchObject({ ok: true, tookOver: { instance: "them" } });
	});

	it("leaves an unreadable fresh lock alone, and takes an unreadable stale one", () => {
		writeLock("{half");
		expect(acquireRunLock(dir, "r1", env())).toEqual({ ok: false, holder: null });
		writeLock("{half", clock - 61_000);
		const result = acquireRunLock(dir, "r1", env());
		expect(result.ok).toBe(true);
		expect(result.ok && result.tookOver).toBeUndefined();
	});

	it("touch keeps a held lock fresh past the stale window", () => {
		const held = acquireRunLock(dir, "r1", env());
		if (!held.ok) throw new Error("not acquired");
		clock += 120_000;
		held.lock.touch();
		expect(acquireRunLock(dir, "r2", env({ instance: "them", pid: 2000 })).ok).toBe(false);
	});

	it("release removes only its own lock, never the one that took it over", () => {
		const held = acquireRunLock(dir, "r1", env());
		if (!held.ok) throw new Error("not acquired");
		writeLock(other);
		held.lock.release();
		expect(existsSync(join(dir, LOCK_FILE))).toBe(true);
		writeLock(held.lock.owner);
		held.lock.release();
		expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
	});
});
