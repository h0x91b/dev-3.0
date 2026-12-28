import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { calls, record } = vi.hoisted(() => {
	const calls: string[] = [];
	return { calls, record: (name: string) => () => { calls.push(name); return Promise.resolve(); } };
});

vi.mock("../focus-tracker", () => ({
	startFocusTracker: record("startFocusTracker"),
	stopFocusTracker: record("stopFocusTracker"),
}));
vi.mock("../mesh-service", () => ({ meshService: { startIfWanted: async () => {}, stop: async () => {} } }));

vi.mock("../automations-scheduler", () => ({
	startAutomationsScheduler: record("startAutomationsScheduler"),
	stopAutomationsScheduler: record("stopAutomationsScheduler"),
}));
vi.mock("../scheduled-launch-scheduler", () => ({
	startScheduledLaunchScheduler: record("startScheduledLaunchScheduler"),
	stopScheduledLaunchScheduler: record("stopScheduledLaunchScheduler"),
}));
vi.mock("../scheduled-message-scheduler", () => ({
	startScheduledMessageScheduler: record("startScheduledMessageScheduler"),
	stopScheduledMessageScheduler: record("stopScheduledMessageScheduler"),
}));
vi.mock("../task-keep-alive-scheduler", () => ({
	startTaskKeepAliveScheduler: record("startTaskKeepAliveScheduler"),
	stopTaskKeepAliveScheduler: record("stopTaskKeepAliveScheduler"),
}));
vi.mock("../agent-exit-probe", () => ({
	startAgentExitProbe: record("startAgentExitProbe"),
	stopAgentExitProbe: record("stopAgentExitProbe"),
}));
vi.mock("../log-archive-scheduler", () => ({
	startLogArchiveScheduler: record("startLogArchiveScheduler"),
	stopLogArchiveScheduler: record("stopLogArchiveScheduler"),
}));
vi.mock("../leftover-sweep-scheduler", () => ({
	startLeftoverSweepScheduler: record("startLeftoverSweepScheduler"),
	stopLeftoverSweepScheduler: record("stopLeftoverSweepScheduler"),
}));
vi.mock("../turn-end-notices", () => ({ startTurnEndNotices: vi.fn(), stopTurnEndNotices: vi.fn() }));
vi.mock("../worktree-cleanup-scheduler", () => ({
	startWorktreeCleanupScheduler: record("startWorktreeCleanupScheduler"),
	stopWorktreeCleanupScheduler: record("stopWorktreeCleanupScheduler"),
}));

const { startBackgroundSchedulers, stopBackgroundSchedulers } = await import("../background-schedulers");

const BUN_DIR = join(import.meta.dirname, "..");
const source = (file: string) => readFileSync(join(BUN_DIR, file), "utf8");

// Background jobs that are not `*-scheduler.ts` files but belong in the shared path.
const OTHER_JOBS = { start: ["startFocusTracker"], stop: ["stopFocusTracker"] };

// Clock jobs that are not `*-scheduler.ts` files.
const OTHER_CLOCK_JOBS = { start: ["startAgentExitProbe"], stop: ["stopAgentExitProbe"] };

// Every `start*Scheduler` exported by a `src/bun/*-scheduler.ts` module, read from disk
// so a new scheduler file fails this suite until it joins the shared start path.
function expectedJobs(prefix: "start" | "stop"): string[] {
	const schedulers = readdirSync(BUN_DIR)
		.filter((file) => file.endsWith("-scheduler.ts"))
		.flatMap((file) => [...source(file).matchAll(new RegExp(`^export (?:async function |function |const )(${prefix}\\w+Scheduler)\\b`, "gm"))].map((m) => m[1]));
	return [...schedulers, ...OTHER_CLOCK_JOBS[prefix], ...OTHER_JOBS[prefix]].sort();
}

const CLOCK_STARTS = () => expectedJobs("start").filter((name) => !OTHER_JOBS.start.includes(name));

describe("background schedulers", () => {
	beforeEach(() => { calls.length = 0; });
	afterEach(async () => {
		await stopBackgroundSchedulers();
		vi.useRealTimers();
	});

	it("starts every scheduler module in src/bun and the focus tracker", () => {
		startBackgroundSchedulers();
		expect([...calls].sort()).toEqual(expectedJobs("start"));
	});

	describe("yielding to another dev3 process", () => {
		it("takes the schedulers over when the peer exits, and hands them back when one appears", () => {
			vi.useFakeTimers();
			let peers = true;
			startBackgroundSchedulers({ yieldToPeers: true, hasPeers: () => peers });
			calls.length = 0;
			peers = false;
			vi.advanceTimersByTime(10_000);
			expect([...calls].sort()).toEqual(CLOCK_STARTS());
			calls.length = 0;
			vi.advanceTimersByTime(10_000);
			expect(calls, "a steady state starts nothing twice").toEqual([]);
			peers = true;
			vi.advanceTimersByTime(10_000);
			expect(calls.every((name) => name.startsWith("stop") && name !== "stopFocusTracker")).toBe(true);
			expect(calls).toHaveLength(CLOCK_STARTS().length);
		});

		it("treats a failing peer probe as a peer, so nothing can fire twice", () => {
			startBackgroundSchedulers({ yieldToPeers: true, hasPeers: () => { throw new Error("EACCES"); } });
			expect(calls).toEqual(["startFocusTracker"]);
		});
	});
});
