import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	acquireTestCpu,
	createQueueReporter,
	QUEUE_HELD_ENV,
	queueBudget,
	queueDir,
	queueEnabled,
	STALE_AFTER_MS,
	type QueueEntry,
} from "../../../test-cpu-queue";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
let dir: string;
let clock: number;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-cpu-queue-"));
	clock = Date.now();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function entries(): QueueEntry[] {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
}

function holder(pid: number, tokens: number, state: QueueEntry["state"], at = 1, ageMs = 0): string {
	const entry: QueueEntry = { pid, tokens, state, label: `run ${pid}`, since: at };
	const path = join(dir, `${String(at).padStart(15, "0")}-${String(pid).padStart(8, "0")}.json`);
	writeFileSync(path, JSON.stringify(entry));
	const mtime = new Date(Date.now() - ageMs);
	utimesSync(path, mtime, mtime);
	return path;
}

const base = (pid: number, tokens: number) => ({
	dir,
	tokens,
	budget: 9,
	label: `run ${pid}`,
	pid,
	isAlive: () => true,
	now: () => ++clock,
	report: () => {},
});

describe("machine-wide test CPU queue", () => {
	it("starts at once on an empty queue and leaves nothing behind on release", async () => {
		const release = await acquireTestCpu({ ...base(11, 4), sleep: async () => {} });
		expect(entries()).toMatchObject([{ pid: 11, tokens: 4, state: "running" }]);
		release();
		expect(entries()).toEqual([]);
	});

	it("waits while the budget is taken and starts once the holder releases", async () => {
		const taken = holder(22, 8, "running");
		let polls = 0;
		const sleep = async () => {
			if (++polls === 3) rmSync(taken);
		};
		const release = await acquireTestCpu({ ...base(11, 4), sleep });
		expect(polls).toBe(3);
		expect(entries()).toMatchObject([{ pid: 11, state: "running" }]);
		release();
	});

	it("never lets a later waiter jump an earlier one that does not fit yet", async () => {
		const first = holder(22, 5, "running", 1);
		const second = holder(33, 9, "waiting", 2);
		const reports: string[] = [];
		let polls = 0;
		const sleep = async () => {
			for (const path of [first, second]) utimesSync(path, new Date(), new Date()); // both alive
			if (++polls === 5) throw new Error("still queued");
		};
		await expect(acquireTestCpu({ ...base(11, 1), sleep, report: (line) => reports.push(line) })).rejects.toThrow("still queued");
		expect(reports[0]).toContain("run 22 (pid 22, 5 of 9 workers");
		expect(reports[0]).toContain("Runs ahead of this one: 1");
		expect(reports[0]).toContain("only if that holder is stuck");
		expect(entries().map((entry) => entry.pid)).toEqual([22, 33]);
	});

	it("drops entries of runs that died without releasing", async () => {
		holder(22, 9, "running");
		const release = await acquireTestCpu({ ...base(11, 9), isAlive: (pid) => pid === 11, sleep: async () => {} });
		expect(entries().map((entry) => entry.pid)).toEqual([11]);
		release();
	});

	// pid reused, another uid (EPERM reads as alive), or the holder stopped with Ctrl-Z
	it("drops an entry that stopped heartbeating even when its pid looks alive", async () => {
		holder(1, 99, "running", 1, STALE_AFTER_MS + 5_000);
		const release = await acquireTestCpu({ ...base(11, 9), sleep: async () => {} });
		expect(entries().map((entry) => entry.pid)).toEqual([11]);
		release();
	});

	it("sweeps temp files a writer left behind when it died mid-write", async () => {
		const temp = join(dir, "000000000000001-00000022.json.22.tmp");
		writeFileSync(temp, "{");
		const old = new Date(Date.now() - STALE_AFTER_MS - 5_000);
		utimesSync(temp, old, old);
		const release = await acquireTestCpu({ ...base(11, 1), sleep: async () => {} });
		expect(existsSync(temp)).toBe(false);
		release();
	});

	it("starts anyway after the maximum wait, and says so", async () => {
		const taken = holder(22, 9, "running");
		const reports: string[] = [];
		const sleep = async () => {
			utimesSync(taken, new Date(), new Date());
		};
		const release = await acquireTestCpu({ ...base(11, 4), sleep, maxWaitMs: 20, report: (line) => reports.push(line) });
		expect(reports[reports.length - 1]).toContain("starting anyway");
		expect(entries().map((entry) => entry.state)).toEqual(["running", "running"]);
		release();
	});

	it("clamps tokens to the budget, its own and those it reads from others", async () => {
		const release = await acquireTestCpu({ ...base(11, 40), sleep: async () => {} });
		expect(entries()[0].tokens).toBe(9);
		release();

		holder(22, 99, "running", 1);
		let polls = 0;
		const sleep = async () => {
			if (++polls === 2) throw new Error("still queued");
		};
		const reports: string[] = [];
		await expect(acquireTestCpu({ ...base(11, 1), sleep, report: (line) => reports.push(line) })).rejects.toThrow();
		expect(reports[0]).toContain("9 of 9 workers");
	});

	it("keeps the directory private to the user", async () => {
		const queue = join(dir, "q");
		const release = await acquireTestCpu({ ...base(11, 1), dir: queue, sleep: async () => {} });
		if (process.platform !== "win32") expect(statSync(queue).mode & 0o077).toBe(0);
		release();
	});

	it("is off on CI, on request, and inside a run that already holds its tokens", () => {
		expect(queueEnabled({})).toBe(true);
		expect(queueEnabled({ CI: "true" })).toBe(false);
		expect(queueEnabled({ CI: "false" })).toBe(true);
		expect(queueEnabled({ CI: "0" })).toBe(true);
		expect(queueEnabled({ DEV3_TEST_QUEUE: "off" })).toBe(false);
		expect(queueEnabled({ DEV3_TEST_QUEUE_HELD: "1" })).toBe(false);
	});

	it("shares one directory per user and honours overrides", () => {
		expect(queueDir({ DEV3_TEST_QUEUE_DIR: "/x" })).toBe("/x");
		expect(queueDir({}, "darwin")).toMatch(/^\/tmp\/dev3-test-queue-/);
		expect(queueBudget({ DEV3_TEST_CPU_BUDGET: "3" })).toBe(3);
		expect(queueBudget({ DEV3_TEST_CPU_BUDGET: "junk" })).toBeGreaterThan(0);
	});

	it("is wired into every vitest config", () => {
		for (const [config, suite] of [
			["vitest.config.ts", "mainview"],
			["vitest.config.bun.ts", "bun"],
			["vitest.config.cli.ts", "cli"],
		]) {
			expect(readFileSync(join(repoRoot, config), "utf8")).toContain(`testCpuQueuePlugin("${suite}")`);
		}
	});
});

describe("queue reporter hooks", () => {
	const specs = (count: number) => Array.from({ length: count }, () => ({})) as never[];

	function reporter(acquire: Parameters<typeof createQueueReporter>[0]["acquire"], warn: (line: string) => void = () => {}) {
		const env: NodeJS.ProcessEnv = { DEV3_TEST_QUEUE_DIR: dir, DEV3_TEST_CPU_BUDGET: "9" };
		return { env, hooks: createQueueReporter({ suite: "bun", maxWorkers: () => 4, acquire, env, warn }) };
	}

	it("takes min(workers, files) tokens, marks the run as holding, and gives them back", async () => {
		const asked: number[] = [];
		let released = 0;
		const { env, hooks } = reporter(async (options) => {
			asked.push(options.tokens);
			return () => released++;
		});
		await hooks.onTestRunStart(specs(2));
		expect(asked).toEqual([2]);
		expect(env[QUEUE_HELD_ENV]).toBe("1");
		hooks.onTestRunEnd();
		expect(released).toBe(1);
		expect(env[QUEUE_HELD_ENV]).toBeUndefined();
	});

	it("does not queue a run with no files", async () => {
		let asked = 0;
		const { env, hooks } = reporter(async () => (asked++, () => {}));
		await hooks.onTestRunStart(specs(0));
		hooks.onTestRunEnd();
		expect(asked).toBe(0);
		expect(env[QUEUE_HELD_ENV]).toBeUndefined();
	});

	it("releases overlapping watch runs in order, never one for the other", async () => {
		const released: string[] = [];
		let next = 0;
		const { env, hooks } = reporter(async () => {
			const name = `run${++next}`;
			return () => released.push(name);
		});
		await hooks.onTestRunStart(specs(3));
		await hooks.onTestRunStart(specs(3));
		hooks.onTestRunEnd();
		expect(released).toEqual(["run1"]);
		expect(env[QUEUE_HELD_ENV]).toBe("1");
		hooks.onTestRunEnd();
		expect(released).toEqual(["run1", "run2"]);
		expect(env[QUEUE_HELD_ENV]).toBeUndefined();
	});

	it("fails open: an unusable queue warns once and the run goes ahead", async () => {
		const warnings: string[] = [];
		const { env, hooks } = reporter(async () => {
			throw new Error("ENOTDIR");
		}, (line) => warnings.push(line));
		await hooks.onTestRunStart(specs(3));
		await hooks.onTestRunStart(specs(3));
		hooks.onTestRunEnd();
		hooks.onTestRunEnd();
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain("running without it");
		expect(env[QUEUE_HELD_ENV]).toBeUndefined();
	});

	it("fails open on a real unwritable directory", async () => {
		const warnings: string[] = [];
		const env: NodeJS.ProcessEnv = { DEV3_TEST_QUEUE_DIR: "/dev/null/q" };
		const hooks = createQueueReporter({ suite: "bun", maxWorkers: () => 1, env, warn: (line) => warnings.push(line) });
		await hooks.onTestRunStart(specs(1));
		hooks.onTestRunEnd();
		expect(warnings).toHaveLength(1);
	});
});
