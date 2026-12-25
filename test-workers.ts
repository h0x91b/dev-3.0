import { availableParallelism, cpus, totalmem } from "node:os";

/**
 * `bun run test` starts three vitest processes at once and each one defaults to
 * `availableParallelism() - 1` workers, so the box gets ~3 workers per core and the
 * suite starves itself into timeouts. `DEV3_TEST_CONCURRENT=<total>` (set by those scripts
 * only, from `scripts/test-budget.ts`) hands each process a share of ONE budget instead.
 *
 * On a busy box the budget is 9 of 16 cores, so it stays usable: `decisions/2026/08/27/cap-total-vitest-worker-count.md`.
 * Cores that stand idle are used too: `decisions/2026/12/25/test-run-takes-idle-cores.md`.
 */
export type TestSuite = "mainview" | "bun" | "cli";

/** The budget measured and chosen on a 16-core machine, scaled linearly from there. */
const MEASURED_CORES = 16;
const MEASURED_BUDGET = 9;

/** RAM to have per worker before a run goes past the base budget: a 16 GB box once ran out of it. */
const BYTES_PER_EXTRA_WORKER = 2 * 1024 ** 3;

/** Relative weight of each suite, roughly its share of the repo's test files. */
const SUITE_WEIGHTS: Record<TestSuite, number> = { mainview: 7, bun: 7, cli: 2 };
const TOTAL_WEIGHT = Object.values(SUITE_WEIGHTS).reduce((sum, weight) => sum + weight, 0);

/** Idle cores a run leaves alone, for the installed app and whatever starts next. */
const CORES_LEFT_FREE = 2;

/** The total for a machine with `idleCores` standing idle, never below the base. */
export function concurrentBudget(cores: number, idleCores = 0, memoryBytes: number = totalmem()): number {
	const base = Math.max(3, Math.round((cores * MEASURED_BUDGET) / MEASURED_CORES));
	return Math.max(base, Math.min(Math.min(cores, Math.round(idleCores)) - CORES_LEFT_FREE, Math.floor(memoryBytes / BYTES_PER_EXTRA_WORKER)));
}

/** The three shares always sum to exactly the budget (3 or more). */
export function concurrentShare(suite: TestSuite, budget: number): number {
	const weighted = (name: TestSuite) => Math.max(1, Math.round((budget * SUITE_WEIGHTS[name]) / TOTAL_WEIGHT));
	const mainview = weighted("mainview");
	const bun = Math.min(weighted("bun"), budget - mainview - 1);
	return { mainview, bun, cli: budget - mainview - bun }[suite];
}

type CpuTimes = ReturnType<typeof cpus>[number]["times"];

/** How many cores stood idle between two readings. The load average cannot say: it read 80 here with 6 cores idle. */
export function idleCoresBetween(before: CpuTimes[], after: CpuTimes[]): number {
	return after.reduce((sum, times, core) => {
		const spent = (name: keyof CpuTimes) => times[name] - (before[core]?.[name] ?? 0);
		const total = (Object.keys(times) as (keyof CpuTimes)[]).reduce((all, name) => all + spent(name), 0);
		return sum + (total > 0 ? spent("idle") / total : 0);
	}, 0);
}

export async function measureIdleCores(sampleMs = 500): Promise<number> {
	const read = () => cpus().map(({ times }) => times);
	const before = read();
	await new Promise((resolve) => setTimeout(resolve, sampleMs));
	return idleCoresBetween(before, read());
}

/** A run by path gains almost nothing past this. `decisions/2026/12/24/no-queue-between-test-runs.md` */
const LOCAL_RUN_WORKERS = 4;

/**
 * `undefined` means "keep the vitest default", which only CI gets: one vitest at a time
 * on a box of its own. Local runs share the machine and never wait for each other.
 */
export function resolveMaxWorkers(
	suite: TestSuite,
	env: NodeJS.ProcessEnv = process.env,
	cores: number = availableParallelism(),
): number | undefined {
	const override = Number.parseInt(env.DEV3_TEST_MAX_WORKERS ?? "", 10);
	if (Number.isFinite(override) && override > 0) return override;
	const budget = Number.parseInt(env.DEV3_TEST_CONCURRENT ?? "", 10);
	if (Number.isFinite(budget) && budget > 0) return concurrentShare(suite, Math.max(3, budget));
	return env.CI ? undefined : Math.min(LOCAL_RUN_WORKERS, cores);
}

/** The sandbox drops every other `DEV3_*` prefix before a test can read it. */
export const CONTRACT_SCENARIOS_ENV = "DEV3_TEST_CONTRACT_SCENARIOS";

export interface ContractScenarioLimits {
	/** At once before the first look at the machine. */
	start: number;
	/** At once with the machine to itself. */
	max: number;
	/** At once however busy the machine is. */
	min: number;
	/** A 1-minute load average above this leaves only `min`. */
	swampedLoad: number;
}

/**
 * How many scenarios `harness-contract.test.ts` runs at once, each a bun process with real workers.
 * Locally live runs share 1.5 per core (`adaptive-pool.ts`), since the machine-wide queue counts the
 * file as one token; more than that only adds load. CI and the override are fixed.
 */
export function resolveContractScenarios(
	env: NodeJS.ProcessEnv = process.env,
	cores: number = availableParallelism(),
): ContractScenarioLimits {
	const override = Number.parseInt(env[CONTRACT_SCENARIOS_ENV] ?? "", 10);
	const fixed = Number.isFinite(override) && override > 0 ? override : env.CI ? Math.max(4, cores * 2) : undefined;
	if (fixed) return { start: fixed, max: fixed, min: fixed, swampedLoad: Number.POSITIVE_INFINITY };
	const min = Math.max(2, Math.floor(cores / 4));
	return { start: Math.max(min, Math.floor(cores / 2)), max: Math.max(min, Math.floor(cores * 1.5)), min, swampedLoad: cores * 8 };
}

/**
 * vm pools recycle a worker once its V8 heap (`heapUsed`, sampled after each test file)
 * passes this. Unset, vitest allows 1/maxWorkers of the machine's TOTAL RAM per worker.
 * Measured: `decisions/2026/12/05/absolute-vm-worker-memory-limit.md`.
 */
export const DEFAULT_VM_MEMORY_LIMIT = "512MiB";

/** The sizes vitest's `stringToBytes` turns into bytes; anything else it misreads. */
const VM_MEMORY_LIMIT_PATTERN = /^\d+(\.\d+)?(KiB|MiB|GiB|KB|MB|GB|K|M|G)$/i;

/**
 * `undefined` keeps the vitest default, as in CI, unless the env var overrides it. Without a limit
 * the whole renderer on 4 local workers reached 3.6 GB per heap, and vitest ended without a report.
 */
export function resolveVmMemoryLimit(env: NodeJS.ProcessEnv = process.env): string | undefined {
	const override = env.DEV3_TEST_VM_MEMORY_LIMIT?.trim();
	if (!override) return env.CI ? undefined : DEFAULT_VM_MEMORY_LIMIT;
	if (!VM_MEMORY_LIMIT_PATTERN.test(override)) {
		throw new Error(
			`DEV3_TEST_VM_MEMORY_LIMIT="${override}" is not a size vitest reads reliably. ` +
				"Use a number and a unit with no space, such as 512MiB, 1.5GiB or 800MB.",
		);
	}
	return override;
}
