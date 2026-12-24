import { execFile } from "node:child_process";
import { loadavg } from "node:os";
import type { ContractScenarioLimits } from "../../../../../test-workers";

export const DRIVER_FILE = "fixtures/contract-driver.ts";

/** Runs of the contract suite alive in a `ps -o ppid=,command=` listing: one parent process each. */
export function contractRuns(listing: string): number {
	const parents = new Set<string>();
	for (const line of listing.split("\n")) {
		const [, parent, command] = /^\s*(\d+)\s+(.*)$/.exec(line) ?? [];
		if (command?.includes(DRIVER_FILE)) parents.add(parent);
	}
	return parents.size;
}

/** This run's share of the machine: it gives way to other runs of the suite, and to anything that swamps the machine. */
export function scenarioShare({ start, max, min, swampedLoad }: ContractScenarioLimits, runs: number | null, load: number): number {
	if (load > swampedLoad) return min;
	if (runs === null) return start;
	return Math.max(min, Math.floor(max / Math.max(1, runs)));
}

/** `null` where the machine has no usable `ps`. */
function countRuns(): Promise<number | null> {
	if (process.platform === "win32") return Promise.resolve(null);
	return new Promise((done) => {
		execFile("ps", ["-A", "-ww", "-o", "ppid=,command="], { maxBuffer: 64 * 1024 * 1024, timeout: 5_000 }, (error, stdout) => done(error ? null : contractRuns(stdout)));
	});
}

export const currentShare = async (limits: ContractScenarioLimits) => scenarioShare(limits, await countRuns(), loadavg()[0]);

export interface AdaptivePoolOptions {
	/** Items to start before the first reading. */
	start: number;
	/** How many may run now, read again every `everyMs`. */
	share: () => Promise<number>;
	everyMs?: number;
}

/** Runs `work` over `items` in order, as many at once as `share` last said. Lowering it stops nothing: finished items are not replaced. */
export function runAdaptivePool<T>(items: readonly T[], work: (item: T) => Promise<void>, { start, share, everyMs = 1_000 }: AdaptivePoolOptions): Promise<void> {
	const waiting = [...items];
	let running = 0;
	let allowed = start;
	let timer: ReturnType<typeof setTimeout> | undefined;
	return new Promise((resolve, reject) => {
		const fail = (error: unknown) => {
			clearTimeout(timer);
			waiting.length = 0;
			reject(error);
		};
		const fill = () => {
			while (running < allowed && waiting.length > 0) {
				running++;
				work(waiting.shift() as T).then(() => {
					running--;
					fill();
				}, fail);
			}
			if (waiting.length > 0) return;
			clearTimeout(timer);
			if (running === 0) resolve();
		};
		const read = () => {
			timer = setTimeout(async () => {
				allowed = await share();
				fill();
				if (waiting.length > 0) read();
			}, everyMs);
		};
		read();
		fill();
	});
}
