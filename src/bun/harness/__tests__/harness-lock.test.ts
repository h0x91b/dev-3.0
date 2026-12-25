import { existsSync, mkdtempSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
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

	it("never takes over a live owner after sleep or a stalled heartbeat", () => {
		writeLock(other, clock - 61_000);
		expect(acquireRunLock(dir, "r1", env())).toMatchObject({ ok: false, holder: other });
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

describe("run.lock across processes", () => {
	it("never lets two live contenders hold it at once", async () => {
		const shared = mkdtempSync(join(tmpdir(), "harness-lock-procs-"));
		const contender = resolve(__dirname, "fixtures/lock-contender.ts");
		const runs = ["a", "b", "c", "d"].map(
			(id) =>
				new Promise<string>((done) => {
					const child = spawn("bun", [contender, shared, id, "6000"], { stdio: ["ignore", "ignore", "pipe"] });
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
		expect(enters).toBeGreaterThan(20);
		expect(crashes).toBeGreaterThan(0);
	}, 30_000);
});
