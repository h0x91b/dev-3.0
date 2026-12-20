import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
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
}

export function queueDir(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
	if (env.DEV3_TEST_QUEUE_DIR) return env.DEV3_TEST_QUEUE_DIR;
	const uid = process.getuid?.() ?? "user";
	return platform === "win32" ? join(MACHINE_TEMP, "dev3-test-queue") : `/tmp/dev3-test-queue-${uid}`;
}

/** Set once a run holds its tokens; a vitest it spawns must not queue behind its own parent. */
export const QUEUE_HELD_ENV = "DEV3_TEST_QUEUE_HELD";

export function queueEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.CI || env[QUEUE_HELD_ENV]) return false;
	return !["0", "off", "false", "no"].includes((env.DEV3_TEST_QUEUE ?? "").trim().toLowerCase());
}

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

function readEntries(dir: string, isAlive: (pid: number) => boolean): NamedEntry[] {
	const entries: NamedEntry[] = [];
	for (const file of readdirSync(dir).filter((name) => name.endsWith(".json")).sort()) {
		let entry: QueueEntry;
		try {
			entry = JSON.parse(readFileSync(join(dir, file), "utf8"));
		} catch {
			continue; // released between readdir and read
		}
		if (isAlive(entry.pid)) entries.push({ ...entry, file });
		else removeQuietly(join(dir, file));
	}
	return entries;
}

/** Atomic for every reader: the entry appears whole or not at all. */
function writeEntry(dir: string, file: string, entry: QueueEntry): void {
	const temp = join(dir, `${file}.${entry.pid}.tmp`);
	writeFileSync(temp, JSON.stringify(entry));
	renameSync(temp, join(dir, file));
}

function describeWait(entries: NamedEntry[], mine: string, now: number, budget: number): string {
	const running = entries.filter((entry) => entry.state === "running");
	const ahead = entries.filter((entry) => entry.state === "waiting" && entry.file < mine).length;
	const holders = running
		.map((entry) => `${entry.label} (pid ${entry.pid}, ${entry.tokens} of ${budget} workers, ${Math.round((now - entry.since) / 1000)} s)`)
		.join("; ");
	return (
		`[dev3 tests] waiting for the machine-wide test CPU budget. Running: ${holders || "none"}. ` +
		`Runs ahead of this one: ${ahead}. DEV3_TEST_QUEUE=off skips the queue.`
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
	const tokens = Math.max(1, Math.min(options.tokens, budget));

	mkdirSync(dir, { recursive: true });
	const file = `${String(now()).padStart(15, "0")}-${String(pid).padStart(8, "0")}.json`;
	const path = join(dir, file);
	const entry: QueueEntry = { pid, tokens, state: "waiting", label, since: now() };
	writeEntry(dir, file, entry);

	const release = () => removeQuietly(path);
	process.once("exit", release);
	let lastReport = Number.NEGATIVE_INFINITY;
	try {
		for (;;) {
			const entries = readEntries(dir, isAlive);
			const oldestWaiter = entries.find((other) => other.state === "waiting");
			const used = entries.filter((other) => other.state === "running").reduce((sum, other) => sum + other.tokens, 0);
			if (oldestWaiter?.file === file && used + tokens <= budget) break;
			if (now() - lastReport >= REPORT_EVERY_MS) {
				report(describeWait(entries, file, now(), budget));
				lastReport = now();
			}
			await sleep(POLL_MS);
		}
		writeEntry(dir, file, { ...entry, state: "running", since: now() });
	} catch (error) {
		release();
		throw error;
	}
	return () => {
		release();
		process.removeListener("exit", release);
	};
}

/**
 * Takes the tokens in `onTestRunStart`, which vitest awaits before it starts a worker,
 * and gives them back in `onTestRunEnd`. A watch-mode rerun queues again, an idle
 * watcher holds nothing.
 */
export function testCpuQueuePlugin(suite: TestSuite): Plugin {
	return {
		name: "dev3-test-cpu-queue",
		configureVitest({ vitest }) {
			if (!queueEnabled()) return;
			let release: (() => void) | undefined;
			vitest.config.reporters.push({
				async onTestRunStart(specifications: ReadonlyArray<TestSpecification>) {
					if (specifications.length === 0) return;
					const workers = vitest.config.maxWorkers ?? 1;
					release = await acquireTestCpu({
						dir: queueDir(),
						tokens: Math.min(workers, specifications.length),
						budget: queueBudget(),
						label: `${suite} in ${process.cwd()}`,
					});
					process.env[QUEUE_HELD_ENV] = "1";
				},
				onTestRunEnd() {
					delete process.env[QUEUE_HELD_ENV];
					release?.();
					release = undefined;
				},
			});
		},
	};
}
