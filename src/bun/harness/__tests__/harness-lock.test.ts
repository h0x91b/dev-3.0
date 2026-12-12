import { existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, renameSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acquireRunLock, LOCK_FILE, type LockEnv, markDev3HostThread } from "../lock";

// This test process stands in for the dev3 host, as `configureHarnessRuntime` makes the app at boot.
markDev3HostThread();

/** One-shot hooks, each run right after the lock module's next call of that kind on the lock file. */
let afterRename: (() => void) | null = null;
let afterLockRead: (() => void) | null = null;
let afterLockRemove: (() => void) | null = null;
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return {
		...fs,
		renameSync: (from: string, to: string) => {
			fs.renameSync(from, to);
			const hook = afterRename;
			afterRename = null;
			hook?.();
		},
		readFileSync: ((path: string, ...rest: unknown[]) => {
			const text = (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
			const hook = String(path).endsWith("/run.lock") ? afterLockRead : null;
			if (hook) {
				afterLockRead = null;
				hook();
			}
			return text;
		}) as typeof fs.readFileSync,
		rmSync: (path: string, options?: Parameters<typeof fs.rmSync>[1]) => {
			fs.rmSync(path, options);
			const hook = String(path).endsWith("/run.lock") ? afterLockRemove : null;
			if (hook) {
				afterLockRemove = null;
				hook();
			}
		},
	};
});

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
	it("is refused to a module instance its host never marked, such as a harness worker's own import", async () => {
		vi.resetModules();
		const fresh = await import("../lock");
		expect(() => fresh.acquireRunLock(dir, "run-unmarked")).toThrow("run.lock is taken only by the dev3 host");
		expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
		fresh.markDev3HostThread();
		const acquired = fresh.acquireRunLock(dir, "run-marked");
		expect(acquired.ok).toBe(true);
		if (acquired.ok) acquired.lock.release();
	});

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

	it("never evicts a fresh lock that appeared while it judged an unreadable stale one", () => {
		writeLock("{torn", clock - 61_000);
		let b: ReturnType<typeof acquireRunLock> | undefined;
		let calls = 0;
		// C judges the torn lock stale; in that moment B evicts it and links its own. C's late clock
		// stands for "C looked at the old mtime": it judges B's fresh lock by it, and moves it aside.
		const c = acquireRunLock(
			dir,
			"r-c",
			env({
				instance: "c",
				pid: 3000,
				// Call 1 stamps C's owner; call 2 is C judging the lock it found.
				now: () => {
					calls += 1;
					if (calls < 2) return clock;
					b ??= acquireRunLock(dir, "r-b", env({ instance: "b", pid: 2000 }));
					return clock + 120_000;
				},
			}),
		);
		expect(b?.ok).toBe(true);
		expect(c).toEqual({ ok: false, holder: expect.objectContaining({ instance: "b" }) });
		expect(JSON.parse(readFileSync(join(dir, LOCK_FILE), "utf8")).instance).toBe("b");
	});

	it("tries again, rather than evicting, when the holder releases while it looks", () => {
		writeLock(other);
		let calls = 0;
		const result = acquireRunLock(
			dir,
			"r1",
			env({
				// Call 2 is the judging of the holder's lock: the holder releases right then.
				now: () => {
					calls += 1;
					if (calls === 2) unlinkSync(join(dir, LOCK_FILE));
					return clock;
				},
			}),
		);
		expect(result.ok).toBe(true);
		expect(result.ok && result.tookOver).toBeUndefined();
	});

	it("touch reports a lock another dev3 has taken over", () => {
		const held = acquireRunLock(dir, "r1", env());
		if (!held.ok) throw new Error("not acquired");
		expect(held.lock.touch()).toBe(true);
		writeLock(other);
		expect(held.lock.touch()).toBe(false);
	});

	it("sweeps temp and evicted files a crash left behind, once they are stale", () => {
		for (const name of [`${LOCK_FILE}.x.r.tmp`, `${LOCK_FILE}.stale-x`, `${LOCK_FILE}.fresh.r.tmp`]) {
			writeFileSync(join(dir, name), "{}");
		}
		const old = new Date(clock - 61_000);
		utimesSync(join(dir, `${LOCK_FILE}.x.r.tmp`), old, old);
		utimesSync(join(dir, `${LOCK_FILE}.stale-x`), old, old);
		expect(acquireRunLock(dir, "r1", env()).ok).toBe(true);
		expect(readdirSync(dir).sort()).toEqual([LOCK_FILE, `${LOCK_FILE}.fresh.r.tmp`]);
	});
});

describe("run.lock across processes", () => {
	// Each contender is its own process; a crash abandons the lock (sometimes torn) for a stale takeover.
	it("survives another dev3 sweeping the lock it just moved aside, then reports that dev3 as the holder", () => {
		// A moved-aside lock keeps the stale mtime, so another acquire's sweep may delete it at once.
		writeLock(other, clock - 120_000);
		let theirs: ReturnType<typeof acquireRunLock> | undefined;
		afterRename = () => {
			theirs = acquireRunLock(dir, "r-b", env({ pid: 3000, instance: "b", isPidAlive: (pid) => pid !== other.pid }));
		};
		const mine = acquireRunLock(dir, "r-me", env({ isPidAlive: (pid) => pid !== other.pid }));
		expect(theirs?.ok).toBe(true);
		expect(mine).toEqual({ ok: false, holder: expect.objectContaining({ instance: "b" }) });
		expect(readdirSync(dir)).toEqual([LOCK_FILE]);
	});

	it("starts over when a sweep took the moved-aside lock and nobody holds the slot", () => {
		writeLock(other, clock - 120_000);
		afterRename = () => unlinkSync(join(dir, `${LOCK_FILE}.stale-me`));
		const mine = acquireRunLock(dir, "r-me", env({ isPidAlive: (pid) => pid !== other.pid }));
		expect(mine.ok).toBe(true);
		expect(readdirSync(dir)).toEqual([LOCK_FILE]);
	});

	it("releases cleanly when another dev3 moves its lock aside mid-release, and removes the copy it puts back", () => {
		const acquired = acquireRunLock(dir, "r-me", env());
		if (!acquired.ok) throw new Error("expected the lock");
		const lockPath = join(dir, LOCK_FILE);
		const aside = `${lockPath}.stale-them`;
		// The other dev3 judged our lock stale, moves it aside right after our read, finds it is ours, puts it back.
		afterLockRead = () => renameSync(lockPath, aside);
		afterLockRemove = () => {
			linkSync(aside, lockPath);
			unlinkSync(aside);
		};
		expect(() => acquired.lock.release()).not.toThrow();
		expect(readdirSync(dir)).toEqual([]);
	});

	it("leaves nothing a late put-back could restore when its lock was moved aside mid-release", () => {
		const acquired = acquireRunLock(dir, "r-me", env());
		if (!acquired.ok) throw new Error("expected the lock");
		const lockPath = join(dir, LOCK_FILE);
		const aside = `${lockPath}.stale-them`;
		afterLockRead = () => renameSync(lockPath, aside);
		acquired.lock.release();
		// The other dev3 now finds it moved our lock and puts it back: there is nothing left to link.
		expect(() => linkSync(aside, lockPath)).toThrow(/ENOENT/);
		expect(readdirSync(dir)).toEqual([]);
		expect(acquireRunLock(dir, "r-next", env()).ok).toBe(true);
	});

	it("never lets two live contenders hold it at once", async () => {
		const shared = mkdtempSync(join(tmpdir(), "harness-lock-procs-"));
		const contender = resolve(__dirname, "fixtures/lock-contender.ts");
		const runs = ["a", "b", "c", "d"].map(
			(id) =>
				new Promise<string>((done) => {
					const child = spawn("bun", [contender, shared, id, "4000"], { stdio: ["ignore", "ignore", "pipe"] });
					let stderr = "";
					child.stderr.on("data", (chunk) => (stderr += chunk));
					child.on("close", (code) => done(code === 0 ? "ok" : `${id} exited ${code}: ${stderr.slice(-2_000)}`));
				}),
		);
		expect(await Promise.all(runs)).toEqual(["ok", "ok", "ok", "ok"]);
		const lines = readFileSync(join(shared, "contenders.log"), "utf8").trim().split("\n");
		let holder: string | null = null;
		let enters = 0;
		let crashes = 0;
		for (const line of lines) {
			const [event, id] = line.split(" ");
			if (event === "enter") {
				expect(holder, `${id} entered while ${holder} held the lock`).toBeNull();
				holder = id;
				enters += 1;
			} else {
				expect(id).toBe(holder);
				holder = null;
				if (event === "crash") crashes += 1;
			}
		}
		// The run must actually contend and take over, or it proves nothing.
		expect(enters).toBeGreaterThan(50);
		expect(crashes).toBeGreaterThan(0);
	}, 30_000);
});
