/**
 * `run.lock` (design W9): one turn per harness task across every dev3 instance on the machine,
 * so two of them never write one session tree. Created exclusively; a readable owner lives until its process exits.
 * Sleep and event-loop stalls can pause the heartbeat longer than the stale window.
 */
import { randomUUID } from "node:crypto";
import { existsSync, linkSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { readFile, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { LockOwner } from "./ledger";

export const LOCK_FILE = "run.lock";
/** The holder touches the lock this often; an unreadable lock expires after `LOCK_STALE_MS`. */
export const LOCK_TOUCH_MS = 10_000;
export const LOCK_STALE_MS = 60_000;

/** This dev3 process, as lock holders know it. Per module instance, hence host-only (see acquireRunLock). */
export const DEV3_INSTANCE = randomUUID();

let hostThread = false;

/**
 * Marks this module instance as the dev3 host's, at boot. Thread identity cannot say it: Electrobun runs the whole
 * desktop app inside a Worker, while a harness worker thread importing this module must still be refused.
 */
export function markDev3HostThread(): void {
	hostThread = true;
}

export interface RunLock {
	owner: LockOwner;
	/** Keeps the lock fresh. False once another dev3 has taken it over: the turn no longer holds it. */
	touch(): boolean;
	/** The same without waiting for the disk on this thread: a slow one held the window for 266 ms. */
	touchLater(): Promise<boolean>;
	release(): void;
}

export type AcquireResult =
	| { ok: true; lock: RunLock; tookOver?: LockOwner }
	| { ok: false; holder: LockOwner | null };

export interface LockEnv {
	now: () => number;
	isPidAlive: (pid: number) => boolean;
	pid: number;
	instance: string;
	staleMs: number;
}

export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

const defaultEnv = (): LockEnv => ({
	now: Date.now,
	isPidAlive: pidAlive,
	pid: process.pid,
	instance: DEV3_INSTANCE,
	staleMs: LOCK_STALE_MS,
});

function readOwner(path: string): LockOwner | null {
	try {
		return ownerOf(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

function ownerOf(text: string): LockOwner | null {
	try {
		const owner = JSON.parse(text) as LockOwner;
		return typeof owner?.pid === "number" && typeof owner.instance === "string" ? owner : null;
	} catch {
		return null;
	}
}

function sameOwner(a: LockOwner | null, b: LockOwner | null): boolean {
	return !!a && !!b && a.instance === b.instance && a.runId === b.runId && a.pid === b.pid;
}

/** Writes the whole lock first, then links it into place: a reader never sees half a lock. */
function createExclusive(lockPath: string, owner: LockOwner): boolean {
	const tmp = `${lockPath}.${owner.instance}.${owner.runId}.tmp`;
	writeFileSync(tmp, JSON.stringify(owner));
	try {
		linkSync(tmp, lockPath);
		return true;
	} catch (error) {
		// ENOENT: a sweep took our temp file after a long stall; the caller looks again.
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "EEXIST" || code === "ENOENT") return false;
		throw error;
	} finally {
		rmSync(tmp, { force: true });
	}
}

/** `gone`: the lock vanished (its holder released it), so try to create it again rather than evict. */
function judgeLock(lockPath: string, owner: LockOwner | null, env: LockEnv): "live" | "stale" | "gone" {
	const now = env.now();
	let mtimeMs: number;
	try {
		mtimeMs = statSync(lockPath).mtimeMs;
	} catch {
		return "gone";
	}
	return isStale(mtimeMs, now, owner, env) ? "stale" : "live";
}

function isStale(mtimeMs: number, now: number, owner: LockOwner | null, env: LockEnv): boolean {
	const untouched = now - mtimeMs > env.staleMs;
	// Unreadable but fresh: another instance is mid-takeover. Leave it alone.
	if (!owner) return untouched;
	// Our own pid under another instance id is a previous dev3 whose pid we inherited.
	return owner.pid === env.pid ? owner.instance !== env.instance : !env.isPidAlive(owner.pid);
}

/**
 * Moves the stale lock aside and checks it is the one we judged stale: of two instances taking
 * over at once, only one rename finds it, and the other never removes the winner's fresh lock.
 */
function evict(lockPath: string, stale: LockOwner | null, env: LockEnv): "evicted" | "kept" | "vanished" {
	const aside = `${lockPath}.stale-${env.instance}`;
	try {
		renameSync(lockPath, aside);
	} catch {
		return "kept";
	}
	const moved = readOwner(aside);
	// A moved lock keeps its old mtime, so another dev3's sweep can take it before we look: we
	// cannot tell what we moved, so the caller starts over.
	if (!moved && !existsSync(aside)) return "vanished";
	// What we moved is not what we judged: a fresh lock someone linked meanwhile. With an unreadable
	// stale lock (`stale` null), any readable owner in its place is such a newcomer.
	if (stale ? !sameOwner(moved, stale) : moved !== null) {
		// We moved someone's fresh lock: put it back if nobody took the slot meanwhile. Its holder
		// went without a lock in between, and a third dev3 may have taken the slot: then the
		// displaced holder keeps writing until its next touch (LOCK_TOUCH_MS) sees it lost the lock.
		try {
			linkSync(aside, lockPath);
		} catch {
			// The slot is taken again; that holder now owns it.
		}
		rmSync(aside, { force: true });
		return "kept";
	}
	rmSync(aside, { force: true });
	return "evicted";
}

/** Temp and evicted files a crash left between write and unlink. */
function sweepLeftovers(dir: string, env: LockEnv): void {
	for (const name of readdirSync(dir)) {
		if (!name.startsWith(`${LOCK_FILE}.`) || !(name.endsWith(".tmp") || name.includes(".stale-"))) continue;
		try {
			const path = join(dir, name);
			if (env.now() - statSync(path).mtimeMs > env.staleMs) unlinkSync(path);
		} catch {
			// Another dev3 swept it first.
		}
	}
}

/** Whether a live dev3 holds the task's run lock: a turn is running there, not cut short. */
export function runLockLive(dir: string, overrides: Partial<LockEnv> = {}): boolean {
	const lockPath = join(dir, LOCK_FILE);
	return judgeLock(lockPath, readOwner(lockPath), { ...defaultEnv(), ...overrides }) === "live";
}

/** Another dev3 holds the task's turn: this one can start none until that ends. */
export function runLockElsewhere(dir: string, overrides: Partial<LockEnv> = {}): boolean {
	const env = { ...defaultEnv(), ...overrides };
	const lockPath = join(dir, LOCK_FILE);
	const owner = readOwner(lockPath);
	return owner?.instance !== env.instance && judgeLock(lockPath, owner, env) === "live";
}

export function acquireRunLock(dir: string, runId: string, overrides: Partial<LockEnv> = {}): AcquireResult {
	// The instance id is per module instance: a harness worker importing this would look like
	// another dev3 with our pid, and take the host's live lock over at once.
	if (!hostThread) throw new Error("run.lock is taken only by the dev3 host (markDev3HostThread at boot)");
	const env = { ...defaultEnv(), ...overrides };
	sweepLeftovers(dir, env);
	const lockPath = join(dir, LOCK_FILE);
	const owner: LockOwner = { pid: env.pid, instance: env.instance, runId, startedAt: new Date(env.now()).toISOString() };
	const lock: RunLock = {
		owner,
		touch: () => {
			if (!sameOwner(readOwner(lockPath), owner)) return false;
			const at = new Date(env.now());
			try {
				utimesSync(lockPath, at, at);
				return true;
			} catch {
				return false;
			}
		},
		touchLater: async () => {
			try {
				if (!sameOwner(ownerOf(await readFile(lockPath, "utf8")), owner)) return false;
				const at = new Date(env.now());
				await utimes(lockPath, at, at);
				return true;
			} catch {
				return false;
			}
		},
		// Another dev3 may hold our lock moved aside, about to put it back. Removing that copy too
		// makes its put-back fail (it tolerates that); a put-back that already landed goes in the last look.
		release: () => {
			const removeIfOurs = (path: string) => {
				if (sameOwner(readOwner(path), owner)) rmSync(path, { force: true });
			};
			removeIfOurs(lockPath);
			for (const name of readdirSync(dir)) if (name.startsWith(`${LOCK_FILE}.stale-`)) removeIfOurs(join(dir, name));
			removeIfOurs(lockPath);
		},
	};
	// A few rounds: a holder may release between our EEXIST and our look at its lock.
	for (let attempt = 0; attempt < 3; attempt++) {
		if (createExclusive(lockPath, owner)) return { ok: true, lock };
		const holder = readOwner(lockPath);
		const verdict = judgeLock(lockPath, holder, env);
		if (verdict === "gone") continue;
		if (verdict === "live") return { ok: false, holder };
		const eviction = evict(lockPath, holder, env);
		if (eviction === "vanished") continue;
		if (eviction === "kept") return { ok: false, holder: readOwner(lockPath) };
		if (!createExclusive(lockPath, owner)) return { ok: false, holder: readOwner(lockPath) };
		return holder ? { ok: true, lock, tookOver: holder } : { ok: true, lock };
	}
	return { ok: false, holder: readOwner(lockPath) };
}

