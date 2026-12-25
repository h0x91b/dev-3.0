import { describe, it, expect } from "vitest";
import { terminatePidsVerified, killProcessTree, type ReaperDeps } from "../process-reaper";

/**
 * Fake process table: each PID has a policy describing how it reacts to
 * signals. `sleep` is instantaneous but advances a virtual clock; policies can
 * schedule delayed deaths against that clock.
 */
type PidPolicy = {
	/** Dies this many virtual ms after receiving SIGTERM (Infinity = ignores it). */
	dieAfterTermMs?: number;
	/** Dies this many virtual ms after receiving SIGKILL (Infinity = unkillable, e.g. D-state). */
	dieAfterKillMs?: number;
};

function makeFakeDeps(policies: Map<number, PidPolicy>): ReaperDeps & {
	signalsSent: Array<{ pid: number; signal: NodeJS.Signals | 0 }>;
	clock: () => number;
} {
	let now = 0;
	const deathAt = new Map<number, number>();
	const signalsSent: Array<{ pid: number; signal: NodeJS.Signals | 0 }> = [];

	const isDead = (pid: number): boolean => {
		const at = deathAt.get(pid);
		return at !== undefined && now >= at;
	};

	return {
		signalsSent,
		clock: () => now,
		kill(pid: number, signal: NodeJS.Signals | 0): void {
			if (!policies.has(pid) || isDead(pid)) {
				throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
			}
			if (signal === 0) return;
			signalsSent.push({ pid, signal });
			const policy = policies.get(pid)!;
			const delay = signal === "SIGTERM" ? policy.dieAfterTermMs : signal === "SIGKILL" ? policy.dieAfterKillMs : undefined;
			if (delay !== undefined && delay !== Infinity) {
				const at = now + delay;
				const existing = deathAt.get(pid);
				if (existing === undefined || at < existing) deathAt.set(pid, at);
			}
		},
		async sleep(ms: number): Promise<void> {
			now += ms;
		},
	};
}

describe("terminatePidsVerified", () => {
	it("escalates to SIGKILL only for pids that ignore SIGTERM", async () => {
		const deps = makeFakeDeps(new Map([
			[30, { dieAfterTermMs: 100 }],
			[31, { dieAfterTermMs: Infinity, dieAfterKillMs: 0 }],
		]));
		const leftovers = await terminatePidsVerified([30, 31], { termGraceMs: 500, killWaitMs: 1000, pollMs: 100 }, deps);
		expect(leftovers).toEqual([]);
		const killed = deps.signalsSent.filter((s) => s.signal === "SIGKILL").map((s) => s.pid);
		expect(killed).toEqual([31]);
	});

	it("reports pids that survive even SIGKILL instead of claiming success", async () => {
		const deps = makeFakeDeps(new Map([
			[40, { dieAfterTermMs: Infinity, dieAfterKillMs: Infinity }],
		]));
		const leftovers = await terminatePidsVerified([40], { termGraceMs: 300, killWaitMs: 300, pollMs: 100 }, deps);
		expect(leftovers).toEqual([40]);
	});

	it("treats a permission error as a live pid, so termination is never reported as verified", async () => {
		const signals: NodeJS.Signals[] = [];
		const deps: ReaperDeps = {
			kill(_pid, signal): void {
				if (signal !== 0) signals.push(signal);
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
			},
			sleep: async () => {},
		};
		const leftovers = await terminatePidsVerified([77], { termGraceMs: 1, killWaitMs: 1, pollMs: 1 }, deps);
		expect(leftovers).toEqual([77]);
		expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
	});
});

describe("killProcessTree", () => {
	it("SIGKILLs the whole process group a POSIX child leads", async () => {
		const deps = makeFakeDeps(new Map([[-700, {}], [700, {}]]));
		await killProcessTree(700, deps, "darwin");
		expect(deps.signalsSent).toEqual([{ pid: -700, signal: "SIGKILL" }]);
	});
});
