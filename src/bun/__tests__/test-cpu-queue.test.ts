import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireTestCpu, queueBudget, queueDir, queueEnabled, type QueueEntry } from "../../../test-cpu-queue";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
let dir: string;
let clock: number;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-cpu-queue-"));
	clock = 1_000;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function entries(): QueueEntry[] {
	return readdirSync(dir)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")));
}

function holder(pid: number, tokens: number, state: QueueEntry["state"], at = 1): void {
	const entry: QueueEntry = { pid, tokens, state, label: `run ${pid}`, since: at };
	writeFileSync(join(dir, `${String(at).padStart(15, "0")}-${String(pid).padStart(8, "0")}.json`), JSON.stringify(entry));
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
		holder(22, 8, "running");
		let polls = 0;
		const sleep = async () => {
			if (++polls === 3) rmSync(join(dir, readdirSync(dir).find((name) => name.includes("00000022"))!));
		};
		const release = await acquireTestCpu({ ...base(11, 4), sleep });
		expect(polls).toBe(3);
		expect(entries()).toMatchObject([{ pid: 11, state: "running" }]);
		release();
	});

	it("never lets a later waiter jump an earlier one that does not fit yet", async () => {
		holder(22, 5, "running", 1);
		holder(33, 9, "waiting", 2);
		const reports: string[] = [];
		let polls = 0;
		const sleep = async () => {
			if (++polls === 5) throw new Error("still queued");
		};
		await expect(acquireTestCpu({ ...base(11, 1), sleep, report: (line) => reports.push(line) })).rejects.toThrow("still queued");
		expect(reports[0]).toContain("run 22 (pid 22, 5 of 9 workers");
		expect(reports[0]).toContain("Runs ahead of this one: 1");
		expect(entries().map((entry) => entry.pid)).toEqual([22, 33]);
	});

	it("drops entries of runs that died without releasing", async () => {
		holder(22, 9, "running");
		const release = await acquireTestCpu({ ...base(11, 9), isAlive: (pid) => pid === 11, sleep: async () => {} });
		expect(entries().map((entry) => entry.pid)).toEqual([11]);
		release();
	});

	it("clamps a run bigger than the budget instead of waiting forever", async () => {
		const release = await acquireTestCpu({ ...base(11, 40), sleep: async () => {} });
		expect(entries()[0].tokens).toBe(9);
		release();
		expect(existsSync(dir)).toBe(true);
	});

	it("is off on CI, on request, and inside a run that already holds its tokens", () => {
		expect(queueEnabled({})).toBe(true);
		expect(queueEnabled({ CI: "true" })).toBe(false);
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
