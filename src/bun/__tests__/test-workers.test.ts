import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRESERVED_TEST_ENV_PREFIX } from "../../../test-isolation";
import {
	CONTRACT_SCENARIOS_ENV,
	DEFAULT_VM_MEMORY_LIMIT,
	concurrentBudget,
	concurrentShare,
	idleCoresBetween,
	resolveContractScenarios,
	resolveMaxWorkers,
	resolveVmMemoryLimit,
} from "../../../test-workers";

const GIB = 1024 ** 3;
const repoRoot = join(import.meta.dirname, "..", "..", "..");

describe("concurrent test worker budget", () => {
	it("keeps the vitest default on CI and caps a local solo run at four workers", () => {
		expect(resolveMaxWorkers("bun", { CI: "true" })).toBeUndefined();
		expect([1, 2, 4, 16, 64].map((cores) => resolveMaxWorkers("bun", {}, cores))).toEqual([1, 2, 4, 4, 4]);
	});

	it("splits the busy machine's budget of 9 across the three concurrent suites", () => {
		expect(concurrentBudget(16)).toBe(9);
		expect((["mainview", "bun", "cli"] as const).map((suite) => concurrentShare(suite, 9))).toEqual([4, 4, 1]);
	});

	it("takes the cores that stand idle but two, and never less than the busy budget", () => {
		expect([0, 6, 9.4, 12, 15.7, 40].map((idle) => concurrentBudget(16, idle, 128 * GIB))).toEqual([9, 9, 9, 10, 14, 14]);
		expect((["mainview", "bun", "cli"] as const).map((suite) => concurrentShare(suite, 14))).toEqual([6, 6, 2]);
	});

	it("keeps the busy budget where the idle cores have too little memory for more workers", () => {
		expect(concurrentBudget(12, 12, 16 * GIB)).toBe(8);
		expect(concurrentBudget(16, 16, 16 * GIB)).toBe(9);
	});

	it("counts idle cores from two readings of the processor's clocks", () => {
		const times = (idle: number, user: number) => ({ idle, user, nice: 0, sys: 0, irq: 0 });
		expect(idleCoresBetween([times(100, 100), times(100, 100), times(5, 5)], [times(200, 100), times(125, 175), times(5, 5)])).toBe(1.25);
	});

	it("always splits exactly the budget", () => {
		for (let budget = 3; budget <= 128; budget++) {
			const shares = (["mainview", "bun", "cli"] as const).map((suite) => concurrentShare(suite, budget));
			expect(shares.reduce((sum, share) => sum + share, 0)).toBe(budget);
			expect(Math.min(...shares)).toBeGreaterThanOrEqual(1);
		}
	});

	it("caps each suite once the concurrent scripts announce their budget", () => {
		expect(resolveMaxWorkers("mainview", { DEV3_TEST_CONCURRENT: "9" })).toBe(4);
		expect(resolveMaxWorkers("cli", { DEV3_TEST_CONCURRENT: "16" })).toBe(2);
		expect(resolveMaxWorkers("bun", { DEV3_TEST_CONCURRENT: "1" })).toBe(1);
	});

	it("lets an explicit override win, and ignores junk", () => {
		expect(resolveMaxWorkers("bun", { DEV3_TEST_MAX_WORKERS: "3" })).toBe(3);
		expect(resolveMaxWorkers("bun", { DEV3_TEST_MAX_WORKERS: "0", CI: "true" })).toBeUndefined();
		expect(resolveMaxWorkers("bun", { DEV3_TEST_MAX_WORKERS: "nope", CI: "true" })).toBeUndefined();
	});

	// Without the flag the three scripts fall back to the vitest default and put ~3
	// workers per core on the box again, which is the bug this file exists to hold shut.
	it("has both concurrent scripts announcing themselves, and no solo script doing it", () => {
		const scripts = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).scripts;

		expect(scripts.test).toContain("DEV3_TEST_CONCURRENT=$(bun scripts/test-budget.ts)");
		expect(scripts["test:full"]).toContain("DEV3_TEST_CONCURRENT=$(bun scripts/test-budget.ts)");
		expect(scripts["test:bun"]).not.toContain("DEV3_TEST_CONCURRENT");
		expect(scripts["test:cli"]).not.toContain("DEV3_TEST_CONCURRENT");
	});

	it("keeps every vitest config reading the budget", () => {
		for (const [config, suite] of [
			["vitest.config.ts", "mainview"],
			["vitest.config.bun.ts", "bun"],
			["vitest.config.cli.ts", "cli"],
		]) {
			expect(readFileSync(join(repoRoot, config), "utf8"))
				.toContain(`maxWorkers: resolveMaxWorkers("${suite}")`);
		}
	});

	it("gives vm workers an absolute memory ceiling in every local run", () => {
		expect(resolveVmMemoryLimit({})).toBe(DEFAULT_VM_MEMORY_LIMIT);
		expect(resolveVmMemoryLimit({ DEV3_TEST_VM_MEMORY_LIMIT: "  " })).toBe(DEFAULT_VM_MEMORY_LIMIT);
		expect(DEFAULT_VM_MEMORY_LIMIT).toMatch(/^\d+MiB$/);
		expect(resolveVmMemoryLimit({ DEV3_TEST_CONCURRENT: "1" })).toBe(DEFAULT_VM_MEMORY_LIMIT);
		expect(resolveVmMemoryLimit({ DEV3_TEST_CONCURRENT: "1", DEV3_TEST_VM_MEMORY_LIMIT: "" })).toBe(DEFAULT_VM_MEMORY_LIMIT);
	});

	// CI runs the suites one after another, with no measurement behind a ceiling there.
	it("keeps the vitest default on CI", () => {
		expect(resolveVmMemoryLimit({ CI: "true" })).toBeUndefined();
	});

	it("takes a well-formed override anywhere, trimmed", () => {
		for (const value of ["512MiB", "1.5GiB", "800mb", "2G", "750K"]) {
			expect(resolveVmMemoryLimit({ DEV3_TEST_VM_MEMORY_LIMIT: ` ${value} ` })).toBe(value);
			expect(resolveVmMemoryLimit({ DEV3_TEST_CONCURRENT: "1", DEV3_TEST_VM_MEMORY_LIMIT: value })).toBe(value);
		}
	});

	// vitest reads "1 GiB" or "abc" as no limit at all, "512" as 512 bytes, and "0.5" or "50%"
	// as a share of total RAM: each would silently undo the ceiling, so each fails loudly.
	it("refuses an override vitest would misread", () => {
		for (const value of ["1 GiB", "abc", "512", "0.5", "50%", "-1MiB", "1e3MiB", "MiB", "1.MiB"]) {
			expect(() => resolveVmMemoryLimit({ DEV3_TEST_VM_MEMORY_LIMIT: value }), value).toThrow(
				/DEV3_TEST_VM_MEMORY_LIMIT/,
			);
		}
	});

	// Left unset, vitest sizes each vm worker as 1/maxWorkers of total RAM per process, and the
	// concurrent run then peaked above 10 GB on a 16 GB box until systemd-oomd killed it.
	it("keeps every vm-pool config on the absolute ceiling", () => {
		const vmConfigs = ["vitest.config.ts", "vitest.config.bun.ts", "vitest.config.cli.ts"]
			.map((config) => [config, readFileSync(join(repoRoot, config), "utf8")] as const)
			.filter(([, source]) => /pool:\s*"vm(Threads|Forks)"/.test(source));

		expect(vmConfigs.length).toBeGreaterThan(0);
		for (const [config, source] of vmConfigs) {
			expect(source, config).toContain("vmMemoryLimit: resolveVmMemoryLimit()");
		}
	});
});

describe("harness contract scenarios at once", () => {
	const fixed = (n: number) => ({ start: n, max: n, min: n, swampedLoad: Number.POSITIVE_INFINITY });

	it("starts at half the cores locally, between a quarter and one and a half per core", () => {
		expect(resolveContractScenarios({}, 16)).toEqual({ start: 8, max: 24, min: 4, swampedLoad: 128 });
		expect(resolveContractScenarios({}, 2)).toEqual({ start: 2, max: 3, min: 2, swampedLoad: 16 });
	});

	it("keeps a fixed two per core on CI, at least 4", () => {
		expect([2, 4, 16].map((cores) => resolveContractScenarios({ CI: "true" }, cores))).toEqual([4, 8, 32].map(fixed));
	});

	it("is overridden by a variable the test sandbox lets through", () => {
		expect(CONTRACT_SCENARIOS_ENV.startsWith(PRESERVED_TEST_ENV_PREFIX)).toBe(true);
	});

	it("lets an explicit override win on both, and ignores junk", () => {
		expect(resolveContractScenarios({ [CONTRACT_SCENARIOS_ENV]: "3" }, 16)).toEqual(fixed(3));
		expect(resolveContractScenarios({ [CONTRACT_SCENARIOS_ENV]: "20", CI: "true" }, 4)).toEqual(fixed(20));
		for (const junk of ["", "0", "-2", "nope"]) expect(resolveContractScenarios({ [CONTRACT_SCENARIOS_ENV]: junk }, 16).max).toBe(24);
	});
});
