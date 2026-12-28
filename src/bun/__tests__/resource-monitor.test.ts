import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock dependencies before importing resource-monitor
vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

vi.mock("../pty-server", () => ({
	tmuxArgs: (socket: string, ...args: string[]) =>
		["tmux", "-L", socket, ...args],
}));

const mockLog = vi.hoisted(() => ({
	info: vi.fn(),
	warn: vi.fn(),
	error: vi.fn(),
	debug: vi.fn(),
}));

vi.mock("../logger", () => ({
	createLogger: () => mockLog,
}));

vi.mock("../caffeinate", () => ({
	startSleepInhibitWatch: vi.fn(),
	shutdownCaffeinate: vi.fn(),
}));

// The poller must not know which platform it is on — the probe is the seam, and
// platform parsing is not covered.
vi.mock("../system-memory-probe", () => ({
	probeMemoryFacts: vi.fn(),
}));

// Task titles for the breakdown come from the data layer; keep the poller tests
// off the filesystem.
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasksUnfiltered: vi.fn(async () => []),
}));

// Frozen core times by default: no elapsed time means no busy reading, so the
// CPU/disk snapshot stays silent unless a test advances `cpuClock`.
const cpuClock = vi.hoisted(() => ({ user: 0, idle: 0, loadavg: [0, 0, 0] }));
vi.mock("node:os", async (importActual) => {
	const actual = await importActual<typeof import("node:os")>();
	return {
		...actual,
		cpus: () => [{ model: "x", speed: 0, times: { user: cpuClock.user, nice: 0, sys: 0, idle: cpuClock.idle, irq: 0 } }],
		loadavg: () => cpuClock.loadavg,
	};
});

vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({ resourceLevels: { cpuBusyWarnPercent: 50 } })) }));

vi.mock("../process-facts", () => ({
	bindProcessFacts: async () => ({ taskEnv: () => null, group: () => null, cwd: () => null, responsible: () => null, threads: () => [] }),
}));

const nativeRecords = vi.hoisted(() => ({
	listTaskIds: vi.fn(async (): Promise<string[]> => []),
	readPanes: vi.fn(async (_taskId: string): Promise<Array<{ hostPid: number; shellPid: number; command: string[] }>> => []),
}));

// Partial mock: stub only getAllSessionPanePids; let collectProcessInfo run through its real
// implementation (which goes through the already-mocked spawn above).
vi.mock("../port-scanner", async (importActual) => {
	const actual = await importActual<typeof import("../port-scanner")>();
	return {
		...actual,
		getAllSessionPanePids: vi.fn(),
	};
});

import { startResourceMonitor, stopResourceMonitor, getResourceUsage, clearResourceMonitorBoost } from "../resource-monitor";
import { spawn } from "../spawn";
import { getAllSessionPanePids, clearProcessInfoCache, setNativePaneRecordsReader } from "../port-scanner";
import { probeMemoryFacts } from "../system-memory-probe";
import { loadProjects, loadTasksUnfiltered } from "../data";
import type { MemoryFacts } from "../system-memory";

const mockSpawn = spawn as unknown as ReturnType<typeof vi.fn>;
const mockGetAllSessionPanePids = getAllSessionPanePids as unknown as ReturnType<typeof vi.fn>;
const mockProbe = probeMemoryFacts as unknown as ReturnType<typeof vi.fn>;
const mockLoadProjects = loadProjects as unknown as ReturnType<typeof vi.fn>;
const mockLoadTasks = loadTasksUnfiltered as unknown as ReturnType<typeof vi.fn>;

const GIB = 1024 ** 3;

function makeFacts(overrides?: Partial<MemoryFacts>): MemoryFacts {
	return {
		total: 64 * GIB,
		used: 32 * GIB,
		headroom: 32 * GIB,
		cached: 8 * GIB,
		swapTotal: 2 * GIB,
		swapUsed: 0,
		swapOutCount: 100,
		osPressure: "normal",
		...overrides,
	};
}

/** Pull the payloads of every systemMemoryUpdated push. */
function memoryPushes(push: ReturnType<typeof vi.fn>) {
	return push.mock.calls.filter((c) => c[0] === "systemMemoryUpdated").map((c) => c[1]);
}

// Async spawn stub: `new Response(proc.stdout).text()` accepts a plain string.
function makeProc(stdout: string, exitCode = 0) {
	return {
		stdout,
		stderr: "",
		exitCode,
		exited: Promise.resolve(exitCode),
	};
}

function paneMap(entries: Record<string, number[]>): Map<string, number[]> {
	return new Map(Object.entries(entries));
}

describe("resource-monitor poller", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mockSpawn.mockReset();
		mockGetAllSessionPanePids.mockReset();
		mockProbe.mockReset();
		nativeRecords.listTaskIds.mockReset().mockResolvedValue([]);
		setNativePaneRecordsReader(nativeRecords);
		// Default: no platform snapshot, so the existing per-task expectations
		// below are unaffected by the memory widget's tick.
		mockProbe.mockResolvedValue(null);
		mockLoadProjects.mockResolvedValue([]);
		mockLoadTasks.mockResolvedValue([]);
		clearProcessInfoCache();
	});

	afterEach(() => {
		stopResourceMonitor();
		vi.useRealTimers();
	});

	it("polls and pushes resource usage after interval", async () => {
		mockGetAllSessionPanePids.mockResolvedValueOnce(paneMap({ "dev3-abc12345": [100] }));
		mockSpawn.mockReturnValueOnce(makeProc(
			"  100     1   204800   5.2\n  200   100   102400   2.1\n",
		)); // collectProcessInfo (single ps call)

		expect(getResourceUsage("abc12345-full-task-id")).toBeUndefined();
		const push = vi.fn();
		startResourceMonitor(push);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(push).toHaveBeenCalledWith("resourceUsageUpdated", {
			taskId: "abc12345",
			usage: expect.objectContaining({
				cpu: expect.any(Number),
				rss: expect.any(Number),
			}),
		});

		// PID 100 (rss: 204800KB) + PID 200 (rss: 102400KB) = 307200KB
		const usage = getResourceUsage("abc12345-full-task-id");
		expect(usage).toBeDefined();
		expect(usage!.rss).toBe(307200 * 1024);
		expect(usage!.cpu).toBeCloseTo(7.3, 1);
	});

	it("cleans up stale cache and pushes zero usage", async () => {
		// First poll: session exists
		mockGetAllSessionPanePids.mockResolvedValueOnce(paneMap({ "dev3-gone0000": [100] }));
		mockSpawn.mockReturnValueOnce(makeProc("  100     1   102400   5.0\n")); // ps

		const push = vi.fn();
		startResourceMonitor(push);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(getResourceUsage("gone0000-full-id")).toBeDefined();

		// Second poll: session gone — push zero usage
		mockGetAllSessionPanePids.mockResolvedValueOnce(paneMap({}));
		mockSpawn.mockReturnValueOnce(makeProc("  300     1   102400   5.0\n"));
		await vi.advanceTimersByTimeAsync(10_000);

		expect(getResourceUsage("gone0000-full-id")).toBeUndefined();

		// Verify zero-usage push was sent
		const lastCall = push.mock.calls[push.mock.calls.length - 1];
		expect(lastCall[0]).toBe("resourceUsageUpdated");
		expect(lastCall[1]).toEqual({
			taskId: "gone0000",
			usage: { cpu: 0, rss: 0 },
		});
	});

	it("only spawns once per poll cycle (single ps; tmux is batched)", async () => {
		mockGetAllSessionPanePids.mockResolvedValueOnce(paneMap({
			"dev3-aaa00000": [100],
			"dev3-bbb00000": [200],
		}));
		mockSpawn.mockReturnValueOnce(makeProc( // collectProcessInfo (1 call)
			"  100     1   50000   1.0\n  200     1   60000   2.0\n",
		));

		const push = vi.fn();
		startResourceMonitor(push);
		await vi.advanceTimersByTimeAsync(10_000);

		// Single ps spawn; pane PIDs come from the (mocked) batched tmux call.
		expect(mockSpawn).toHaveBeenCalledTimes(1);
		expect(mockGetAllSessionPanePids).toHaveBeenCalledTimes(1);
		expect(push).toHaveBeenCalledTimes(2);
	});
});

describe("system memory snapshot", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mockSpawn.mockReset();
		mockGetAllSessionPanePids.mockReset();
		mockProbe.mockReset();
		mockProbe.mockResolvedValue(makeFacts());
		mockLoadProjects.mockResolvedValue([]);
		mockLoadTasks.mockResolvedValue([]);
		clearProcessInfoCache();
	});

	afterEach(() => {
		stopResourceMonitor();
		vi.useRealTimers();
	});

	it("is taken in the same tick as the per-task figures", async () => {
		mockGetAllSessionPanePids.mockResolvedValueOnce(paneMap({ "dev3-abc12345": [100] }));
		mockSpawn.mockReturnValueOnce(makeProc("  100     1   204800   5.2 /usr/bin/node agent.js\n"));

		const push = vi.fn();
		startResourceMonitor(push);
		await vi.advanceTimersByTimeAsync(10_000);

		const snapshots = memoryPushes(push);
		expect(snapshots).toHaveLength(1);
		expect(snapshots[0]).toMatchObject({
			headroom: 32 * GIB,
			total: 64 * GIB,
			pressure: "normal",
			activeTaskCount: 1,
		});
	});
});

describe("resource-monitor stalled poll", () => {
	const PS_LINE = "  100     1   204800   5.2\n";
	const stalls = () => mockLog.warn.mock.calls.filter((c) => String(c[0]).includes("poll stalled"));

	beforeEach(() => {
		vi.useFakeTimers();
		mockSpawn.mockReset();
		mockGetAllSessionPanePids.mockReset();
		mockProbe.mockReset();
		mockProbe.mockResolvedValue(null);
		mockLoadProjects.mockResolvedValue([]);
		mockLoadTasks.mockResolvedValue([]);
		mockLog.warn.mockClear();
		mockLog.info.mockClear();
		clearProcessInfoCache();
		clearResourceMonitorBoost();
		mockSpawn.mockReturnValue(makeProc(PS_LINE));
	});

	afterEach(() => {
		stopResourceMonitor();
		vi.useRealTimers();
	});

	it("abandons a tick stuck on an await that never settles, and keeps polling", async () => {
		mockGetAllSessionPanePids.mockReturnValueOnce(new Promise(() => {}));
		mockGetAllSessionPanePids.mockResolvedValue(paneMap({ "dev3-abc12345": [100] }));

		startResourceMonitor(vi.fn());
		await vi.advanceTimersByTimeAsync(10_000);
		expect(mockGetAllSessionPanePids).toHaveBeenCalledTimes(1);

		// Healthy-looking silence until the stall threshold.
		await vi.advanceTimersByTimeAsync(45_000);
		expect(stalls()).toHaveLength(0);

		await vi.advanceTimersByTimeAsync(30_000);
		expect(stalls()).toHaveLength(1);
		expect(stalls()[0][1]).toMatchObject({ stage: "tmux" });

		// The fresh loop ticks on its normal cadence.
		const after = mockGetAllSessionPanePids.mock.calls.length;
		await vi.advanceTimersByTimeAsync(20_000);
		expect(mockGetAllSessionPanePids.mock.calls.length).toBe(after + 2);
		expect(getResourceUsage("abc12345")).toBeDefined();
	});

	it("a stuck tick that settles late does not start a second loop", async () => {
		let release: (value: Map<string, number[]>) => void = () => {};
		mockGetAllSessionPanePids.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
		mockGetAllSessionPanePids.mockResolvedValue(paneMap({}));

		startResourceMonitor(vi.fn());
		await vi.advanceTimersByTimeAsync(10_000 + 75_000);
		expect(stalls()).toHaveLength(1);

		release(paneMap({}));
		await vi.advanceTimersByTimeAsync(0);
		expect(mockLog.info).toHaveBeenCalledWith("A stalled resource monitor poll finally settled", expect.objectContaining({ stage: "tmux" }));

		const before = mockGetAllSessionPanePids.mock.calls.length;
		await vi.advanceTimersByTimeAsync(100_000);
		expect(mockGetAllSessionPanePids.mock.calls.length - before).toBe(10);
	});

	it("a ps child that never exits is stopped, and the tick finishes on its own", async () => {
		const kill = vi.fn();
		mockSpawn.mockReturnValueOnce({
			pid: 4242,
			kill,
			exited: new Promise(() => {}),
			stdout: new ReadableStream({ start() {} }),
			stderr: new ReadableStream({ start() {} }),
		});
		mockGetAllSessionPanePids.mockResolvedValue(paneMap({ "dev3-abc12345": [100] }));

		const push = vi.fn();
		startResourceMonitor(push);
		await vi.advanceTimersByTimeAsync(10_000 + 15_000 + 1_000);
		expect(kill).toHaveBeenCalledWith("SIGTERM");
		// The failed sample pushes nothing, rather than zeros for every task.
		expect(push).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(10_000);
		expect(mockSpawn).toHaveBeenCalledTimes(2);
		expect(getResourceUsage("abc12345")?.rss).toBe(204800 * 1024);
		expect(stalls()).toHaveLength(0);
	});
});

