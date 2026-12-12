/**
 * `run.lock` (design W9): one turn per harness task across every dev3 instance on the machine,
 * so two of them never write one session tree. Created exclusively; alive while its pid runs and
 * its mtime is fresh (the holder touches it); a stale one is taken over.
 */
import { randomUUID } from "node:crypto";
import { linkSync, readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LockOwner } from "./ledger";

export const LOCK_FILE = "run.lock";
/** The holder touches the lock this often; a lock untouched for `LOCK_STALE_MS` is dead. */
export const LOCK_TOUCH_MS = 10_000;
export const LOCK_STALE_MS = 60_000;

/** This dev3 process, as lock holders know it. */
export const DEV3_INSTANCE = randomUUID();

export interface RunLock {
	owner: LockOwner;
	touch(): void;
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

function pidAlive(pid: number): boolean {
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
		const owner = JSON.parse(readFileSync(path, "utf8")) as LockOwner;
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
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw error;
	} finally {
		unlinkSync(tmp);
	}
}

function isStale(lockPath: string, owner: LockOwner | null, env: LockEnv): boolean {
	let mtimeMs: number;
	try {
		mtimeMs = statSync(lockPath).mtimeMs;
	} catch {
		return true;
	}
	const untouched = env.now() - mtimeMs > env.staleMs;
	// Unreadable but fresh: another instance is mid-takeover. Leave it alone.
	if (!owner) return untouched;
	// Our own pid under another instance id is a previous dev3 whose pid we inherited.
	const holderGone = owner.pid === env.pid ? owner.instance !== env.instance : !env.isPidAlive(owner.pid);
	return holderGone || untouched;
}

/**
 * Moves the stale lock aside and checks it is the one we judged stale: of two instances taking
 * over at once, only one rename finds it, and the other never removes the winner's fresh lock.
 */
function evict(lockPath: string, stale: LockOwner | null, env: LockEnv): boolean {
	const aside = `${lockPath}.stale-${env.instance}`;
	try {
		renameSync(lockPath, aside);
	} catch {
		return false;
	}
	const moved = readOwner(aside);
	if (stale && !sameOwner(moved, stale)) {
		// We moved someone's fresh lock: put it back if nobody took the slot meanwhile.
		try {
			linkSync(aside, lockPath);
		} catch {
			// The slot is taken again; that holder now owns it.
		}
		unlinkSync(aside);
		return false;
	}
	unlinkSync(aside);
	return true;
}

export function acquireRunLock(dir: string, runId: string, overrides: Partial<LockEnv> = {}): AcquireResult {
	const env = { ...defaultEnv(), ...overrides };
	const lockPath = join(dir, LOCK_FILE);
	const owner: LockOwner = { pid: env.pid, instance: env.instance, runId, startedAt: new Date(env.now()).toISOString() };
	const lock: RunLock = {
		owner,
		touch: () => {
			const at = new Date(env.now());
			try {
				utimesSync(lockPath, at, at);
			} catch {
				// Taken over or removed: release() checks ownership before deleting.
			}
		},
		release: () => {
			if (sameOwner(readOwner(lockPath), owner)) unlinkSync(lockPath);
		},
	};
	if (createExclusive(lockPath, owner)) return { ok: true, lock };
	const holder = readOwner(lockPath);
	if (!isStale(lockPath, holder, env)) return { ok: false, holder };
	if (!evict(lockPath, holder, env)) return { ok: false, holder: readOwner(lockPath) };
	if (!createExclusive(lockPath, owner)) return { ok: false, holder: readOwner(lockPath) };
	return holder ? { ok: true, lock, tookOver: holder } : { ok: true, lock };
}
