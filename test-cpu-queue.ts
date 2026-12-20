import {
	chmodSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin } from "vitest/config";
import type { TestSpecification } from "vitest/node";
import { concurrentBudget, type TestSuite } from "./test-workers";

/**
 * One machine-wide CPU budget for every local vitest run, whichever agent started it.
 * Each run takes as many tokens as it will start workers and waits, first come first
 * served, until they fit. Why: `decisions/2026/12/20/machine-wide-test-cpu-queue.md`.
 */

/** Captured at import, before `configureTestIsolation` points TMPDIR into the sandbox. */
const MACHINE_TEMP = tmpdir();

const POLL_MS = 250;
const REPORT_EVERY_MS = 30_000;
/** A live entry is touched this often: waiters on every poll, holders on a timer. */
export const HEARTBEAT_MS = 2_000;
/** No touch for this long means the run is gone, stopped (Ctrl-Z) or its pid was reused. */
export const STALE_AFTER_MS = 5 * HEARTBEAT_MS;
/** Past this the run warns and starts anyway: a queue must never become a hang. */
export const MAX_WAIT_MS = 10 * 60_000;

export interface QueueEntry {
	pid: number;
	tokens: number;
	state: "waiting" | "running";
	label: string;
	since: number;
}

interface NamedEntry extends QueueEntry {
	file: string;
}

export interface QueueOptions {
	dir: string;
	tokens: number;
	budget: number;
	label: string;
	pid?: number;
	isAlive?: (pid: number) => boolean;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	report?: (line: string) => void;
	maxWaitMs?: number;
}

export function queueDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
	if (env.DEV3_TEST_QUEUE_DIR) return env.DEV3_TEST_QUEUE_DIR;
	const uid = process.getuid?.() ?? "user";
	return platform === "win32" ? join(MACHINE_TEMP, "dev3-test-queue") : `/tmp/dev3-test-queue-${uid}`;
}

/** Set while a run holds its tokens; a vitest it spawns must not queue behind its own parent. */
export const QUEUE_HELD_ENV = "DEV3_TEST_QUEUE_HELD";

const OFF_VALUES = ["0", "off", "false", "no"];
const isOff = (value: string | undefined) => OFF_VALUES.includes((value ?? "").trim().toLowerCase());

export function queueEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const onCi = env.CI !== undefined && env.CI.trim() !== "" && !isOff(env.CI);
	if (onCi || env[QUEUE_HELD_ENV]) return false;
	return !isOff(env.DEV3_TEST_QUEUE);
}

/** Every agent must see the same number, or two runs disagree about the room left. */
export function queueBudget(env: NodeJS.ProcessEnv = process.env): number {
	const override = Number.parseInt(env.DEV3_TEST_CPU_BUDGET ?? "", 10);
	return Number.isFinite(override) && override > 0 ? override : concurrentBudget();
}

function pidIsAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function removeQuietly(path: string): void {
	try {
		unlinkSync(path);
	} catch {}
}

/** Owned by this user and closed to everyone else, or not used at all. */
function prepareDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const uid = process.getuid?.();
	if (uid === undefined) return;
	const stat = statSync(dir);
	if (stat.uid !== uid) throw new Error(`${dir} belongs to uid ${stat.uid}, not ${uid}`);
	if ((stat.mode & 0o077) !== 0) chmodSync(dir, 0o700);
}

function readEntries(dir: string, budget: number, now: number, isAlive: (pid: number) => boolean): NamedEntry[] {
	const entries: NamedEntry[] = [];
	for (const file of readdirSync(dir).sort()) {
		const path = join(dir, file);
		let mtime: number;
		try {
			mtime = statSync(path).mtimeMs;
		} catch {
			continue; // released between readdir and stat
		}
		if (file.endsWith(".tmp")) {
			// a writer that died between write and rename
			if (now - mtime > STALE_AFTER_MS) removeQuietly(path);
			continue;
		}
		if (!file.endsWith(".json")) continue;
		let entry: QueueEntry;
		try {
			entry = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			continue;
		}
		if (isAlive(entry.pid) && now - mtime <= STALE_AFTER_MS) {
			entries.push({ ...entry, tokens: Math.max(1, Math.min(entry.tokens, budget)), file });
		} else {
			removeQuietly(path);
		}
	}
	return entries;
}

/** Atomic for every reader: the entry appears whole or not at all. */
function writeEntry(dir: string, file: string, entry: QueueEntry): void {
	const temp = join(dir, `${file}.${entry.pid}.tmp`);
	writeFileSync(temp, JSON.stringify(entry));
	renameSync(temp, join(dir, file));
}

function touch(path: string): boolean {
	try {
		const at = new Date();
		utimesSync(path, at, at);
		return true;
	} catch {
		return false;
	}
}

function describeWait(entries: NamedEntry[], mine: string, now: number, budget: number): string {
	const running = entries.filter((entry) => entry.state === "running");
	const ahead = entries.filter((entry) => entry.state === "waiting" && entry.file < mine).length;
	const holders = running
		.map((entry) => `${entry.label} (pid ${entry.pid}, ${entry.tokens} of ${budget} workers, ${Math.round((now - entry.since) / 1000)} s)`)
		.join("; ");
	return (
		`[dev3 tests] queued for the machine-wide test CPU budget behind: ${holders || "nothing yet"}. ` +
		`Runs ahead of this one: ${ahead}. This run starts by itself; only if that holder is stuck, ` +
		`rerun with DEV3_TEST_QUEUE=off.`
	);
}

/**
 * Strict FIFO: only the oldest waiter may start, so two waiters never both decide the
 * budget has room, and a big run is never starved by a stream of small ones.
 */
export async function acquireTestCpu(options: QueueOptions): Promise<() => void> {
	const { dir, budget, label } = options;
	const pid = options.pid ?? process.pid;
	const isAlive = options.isAlive ?? pidIsAlive;
	const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const now = options.now ?? Date.now;
	const report = options.report ?? ((line: string) => process.stderr.write(`${line}\n`));
	const maxWaitMs = options.maxWaitMs ?? MAX_WAIT_MS;
	const tokens = Math.max(1, Math.min(options.tokens, budget));

	prepareDir(dir);
	const file = `${String(now()).padStart(15, "0")}-${String(pid).padStart(8, "0")}.json`;
	const path = join(dir, file);
	const entry: QueueEntry = { pid, tokens, state: "waiting", label, since: now() };
	const release = () => removeQuietly(path);
	process.once("exit", release);
	const started = now();
	let lastReport = Number.NEGATIVE_INFINITY;
	try {
		writeEntry(dir, file, entry);
		for (;;) {
			// swept as stale while this process was stopped: rejoin at its original place
			if (!touch(path)) writeEntry(dir, file, entry);
			const entries = readEntries(dir, budget, now(), isAlive);
			const oldestWaiter = entries.find((other) => other.state === "waiting");
			const used = entries.filter((other) => other.state === "running").reduce((sum, other) => sum + other.tokens, 0);
			if (oldestWaiter?.file === file && used + tokens <= budget) break;
			if (now() - started >= maxWaitMs) {
				report(`[dev3 tests] waited ${Math.round(maxWaitMs / 60_000)} min for the test CPU budget; starting anyway.`);
				break;
			}
			if (now() - lastReport >= REPORT_EVERY_MS) {
				report(describeWait(entries, file, now(), budget));
				lastReport = now();
			}
			await sleep(POLL_MS);
		}
		entry.state = "running";
		entry.since = now();
		writeEntry(dir, file, entry);
	} catch (error) {
		release();
		process.removeListener("exit", release);
		throw error;
	}
	const heartbeat = setInterval(() => {
		try {
			if (!touch(path)) writeEntry(dir, file, entry);
		} catch {}
	}, HEARTBEAT_MS);
	heartbeat.unref?.();
	return () => {
		clearInterval(heartbeat);
		release();
		process.removeListener("exit", release);
	};
}

export interface QueueReporterOptions {
	suite: TestSuite;
	maxWorkers: () => number;
	acquire?: (options: QueueOptions) => Promise<() => void>;
	env?: NodeJS.ProcessEnv;
	warn?: (line: string) => void;
}

/**
 * Takes the tokens in `onTestRunStart`, which vitest awaits before it starts a worker,
 * and gives them back in `onTestRunEnd`. Watch-mode runs end in the order they started,
 * so releases are a FIFO: an overlapping rerun never frees, or leaks, another's tokens.
 */
export function createQueueReporter(options: QueueReporterOptions) {
	const acquire = options.acquire ?? acquireTestCpu;
	const env = options.env ?? process.env;
	const warn = options.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
	const releases: Array<(() => void) | undefined> = [];
	let warned = false;
	return {
		async onTestRunStart(specifications: ReadonlyArray<TestSpecification>) {
			if (specifications.length === 0) {
				releases.push(undefined);
				return;
			}
			try {
				releases.push(
					await acquire({
						dir: queueDir(env),
						tokens: Math.min(options.maxWorkers(), specifications.length),
						budget: queueBudget(env),
						label: `${options.suite} in ${process.cwd()}`,
					}),
				);
				env[QUEUE_HELD_ENV] = "1";
			} catch (error) {
				releases.push(undefined);
				if (!warned) warn(`[dev3 tests] the test CPU queue is unavailable, running without it: ${String(error)}`);
				warned = true;
			}
		},
		onTestRunEnd() {
			releases.shift()?.();
			if (!releases.some(Boolean)) delete env[QUEUE_HELD_ENV];
		},
	};
}

export function testCpuQueuePlugin(suite: TestSuite): Plugin {
	return {
		name: "dev3-test-cpu-queue",
		configureVitest({ vitest }) {
			if (!queueEnabled()) return;
			vitest.config.reporters.push(createQueueReporter({ suite, maxWorkers: () => vitest.config.maxWorkers ?? 1 }));
		},
	};
}
