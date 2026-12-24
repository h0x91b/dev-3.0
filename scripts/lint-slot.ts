import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * One lint per worktree, never across worktrees. A second `bun run lint` shares the running
 * one's result when the tree is unchanged, and replaces it when files moved on.
 * Why: `decisions/2026/12/24/native-type-check-with-cache.md`.
 */

export interface LintOutcome {
	failed: boolean;
	text: string;
}

interface SlotRecord {
	token: string;
	pid: number;
	/** `clonePaths` copies node_modules into new worktrees, slot file included. */
	root: string;
	fingerprint: string | undefined;
}

export interface LintSlot {
	token: string;
	/** Calls back once, when a newer run asks this one to stop. */
	onReplaced: (callback: () => void) => void;
	finish: (outcome: LintOutcome) => void;
	release: () => void;
}

export interface SlotOptions {
	dir: string;
	root: string;
	/** What is being checked; `undefined` never matches another run. */
	fingerprint: () => string | undefined;
	pid?: number;
	isAlive?: (pid: number) => boolean;
	report?: (line: string) => void;
	pollMs?: number;
	staleAfterMs?: number;
}

const POLL_MS = 200;
const HEARTBEAT_MS = 2_000;
/** Generous: a starved wrapper on an overloaded machine is still alive. */
const STALE_AFTER_MS = 60_000;

function readJson<T>(path: string): T | undefined {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as T;
	} catch {
		return undefined;
	}
}

function ageMs(path: string): number {
	try {
		return Date.now() - statSync(path).mtimeMs;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

function pidIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export async function claimLintSlot(options: SlotOptions): Promise<{ slot: LintSlot } | { reused: LintOutcome }> {
	const { dir, root } = options;
	const pid = options.pid ?? process.pid;
	const isAlive = options.isAlive ?? pidIsAlive;
	const report = options.report ?? ((line: string) => process.stderr.write(`${line}\n`));
	const pollMs = options.pollMs ?? POLL_MS;
	const staleAfterMs = options.staleAfterMs ?? STALE_AFTER_MS;
	const token = randomUUID();
	const active = join(dir, "active.json");
	const last = join(dir, "last.json");
	const replaceRequest = (of: string) => join(dir, `replace-${of}`);

	mkdirSync(dir, { recursive: true });
	const writeWhole = (path: string, value: unknown, publish: (temp: string, path: string) => void) => {
		const temp = join(dir, `${token}.tmp`);
		writeFileSync(temp, JSON.stringify(value));
		try {
			publish(temp, path);
		} finally {
			rmSync(temp, { force: true });
		}
	};

	let seen: string | undefined;
	let sharing: string | undefined;
	for (;;) {
		if (sharing) {
			const finished = readJson<{ token: string; outcome: LintOutcome }>(last);
			if (finished?.token === sharing) return { reused: finished.outcome };
		}
		const holder = readJson<SlotRecord>(active);
		const live = holder && holder.root === root && isAlive(holder.pid) && ageMs(active) <= staleAfterMs;
		if (!live) {
			// Never remove a slot just because it was absent a moment ago: another run may have taken it since.
			if (holder) {
				rmSync(replaceRequest(holder.token), { force: true });
				rmSync(active, { force: true });
			}
			try {
				const record: SlotRecord = { token, pid, root, fingerprint: options.fingerprint() };
				writeWhole(active, record, linkSync);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				if (!readJson(active)) rmSync(active, { force: true });
				await new Promise((resolve) => setTimeout(resolve, pollMs));
				continue;
			}
		}
		if (holder.token !== seen) {
			seen = holder.token;
			const mine = options.fingerprint();
			if (mine !== undefined && mine === holder.fingerprint) {
				sharing = holder.token;
				report(`Lint is already running here on the same files (pid ${holder.pid}); waiting for its result.`);
			} else {
				sharing = undefined;
				writeFileSync(replaceRequest(holder.token), String(pid));
				report(`Files changed since the running lint started (pid ${holder.pid}); replacing it.`);
			}
		}
		await new Promise((resolve) => setTimeout(resolve, pollMs));
	}

	const owned = () => readJson<SlotRecord>(active)?.token === token;
	const timers: ReturnType<typeof setInterval>[] = [];
	timers.push(
		setInterval(() => {
			try {
				utimesSync(active, new Date(), new Date());
			} catch {}
		}, HEARTBEAT_MS),
	);
	const release = () => {
		for (const timer of timers) clearInterval(timer);
		rmSync(replaceRequest(token), { force: true });
		if (owned()) rmSync(active, { force: true });
	};
	return {
		slot: {
			token,
			onReplaced(callback) {
				const timer = setInterval(() => {
					if (ageMs(replaceRequest(token)) === Number.POSITIVE_INFINITY) return;
					clearInterval(timer);
					callback();
				}, pollMs);
				timers.push(timer);
			},
			finish(outcome) {
				writeWhole(last, { token, outcome }, renameSync);
				release();
			},
			release,
		},
	};
}

/** HEAD plus the content of every uncommitted file; `undefined` when git cannot say. */
export function treeFingerprint(root: string): string | undefined {
	const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	const head = git("rev-parse", "HEAD");
	const dirty = git("ls-files", "-z", "--modified", "--deleted", "--others", "--exclude-standard");
	const staged = git("diff", "--cached", "--raw", "--no-abbrev", "-z", "HEAD");
	if (head.status !== 0 || dirty.status !== 0 || staged.status !== 0) return undefined;
	const hash = createHash("sha256").update(head.stdout).update(staged.stdout);
	for (const path of new Set(dirty.stdout.split("\0").filter(Boolean))) {
		hash.update(`\0${path}\0`);
		try {
			hash.update(readFileSync(join(root, path)));
		} catch {
			hash.update("absent");
		}
	}
	return hash.digest("hex");
}
