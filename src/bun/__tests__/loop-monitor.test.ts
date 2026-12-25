import { readFileSync } from "node:fs";
import { resolve } from "node:path";
vi.mock("node:os", async (original) => ({ ...(await original<typeof import("node:os")>()), loadavg: () => [75.4, 60, 50] }));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }) }));

import { _stopLoopMonitorForTests, stallCause, startLoopMonitor } from "../loop-monitor";
import { traceBlocking } from "../stall-breadcrumbs";
import type { ThreadScheduling, ThreadState } from "../thread-scheduling";

const normal = (cpuMs: number): ThreadState => ({ cpuMs, priority: 47, maxPriority: 63 });
const napped = (cpuMs: number): ThreadState => ({ cpuMs, priority: 4, maxPriority: 4 });

describe("stallCause", () => {
	it("counts the partial nap of a hidden window as background", () => {
		const capped: ThreadState = { cpuMs: 0, priority: 28, maxPriority: 28 };
		expect(stallCause(1_000, capped, capped)).toBe("background");
	});

	it("blames background priority when either end of the gap had it", () => {
		expect(stallCause(85_000, napped(0), napped(200))).toBe("background");
		expect(stallCause(85_000, napped(0), normal(200)), "the nap ended with the stall").toBe("background");
		expect(stallCause(85_000, normal(0), napped(200)), "the nap began in the gap").toBe("background");
	});

	it("tells a computing thread from one that waited", () => {
		expect(stallCause(1_000, normal(100), normal(1_050))).toBe("busy");
		expect(stallCause(7_000, normal(100), normal(110))).toBe("waiting");
	});

	it("claims nothing without readings", () => {
		expect(stallCause(1_000, null, normal(1))).toBeNull();
		expect(stallCause(1_000, normal(1), null)).toBeNull();
	});
});

describe("startLoopMonitor", () => {
	let state = normal(0);
	const scheduling: ThreadScheduling = { threadId: "7", raise: () => true, thread: () => ({ ...state }), footprintMb: () => 463 };
	const probe = vi.fn(async () => "starved" as "starved" | "slept");

	beforeEach(() => {
		vi.useFakeTimers({ now: 1_000_000 });
		state = normal(0);
		warn.mockReset();
		probe.mockReset().mockResolvedValue("starved");
	});
	afterEach(() => {
		_stopLoopMonitorForTests();
		vi.useRealTimers();
	});

	/** The clock moves on with no timer firing, as it does when the loop is blocked. */
	async function stall(ms: number): Promise<void> {
		vi.setSystemTime(Date.now() + ms);
		await vi.advanceTimersByTimeAsync(250);
	}

	it("reports the cause, the thread's own CPU time and the footprint", async () => {
		startLoopMonitor(scheduling, probe);
		await vi.advanceTimersByTimeAsync(250);
		state = normal(900);
		await stall(1_000);
		expect(warn).toHaveBeenCalledExactlyOnceWith("Event loop stall detected", { stallMs: 1_000, tickMs: 250, cause: "busy", threadCpuMs: 900, priority: 47, maxPriority: 63, load: 75, footprintMb: 463 });
		expect(probe, "a short stall costs no process").not.toHaveBeenCalled();
	});

	it("names the work of the stall and not what ran before it", async () => {
		startLoopMonitor(scheduling, probe);
		traceBlocking("sync tmux", () => vi.setSystemTime(Date.now() + 100));
		await vi.advanceTimersByTimeAsync(250);
		const work = vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(700);
		traceBlocking("sync git status", () => {});
		work.mockRestore();
		await stall(700);
		expect(warn).toHaveBeenCalledExactlyOnceWith("Event loop stall detected", expect.objectContaining({ blocking: [{ name: "sync git status", ms: 700 }] }));
	});

	it("names sleep for a long gap only when the machine slept in it", async () => {
		startLoopMonitor(scheduling, probe);
		await vi.advanceTimersByTimeAsync(250);
		const from = Date.now();
		await stall(60_000);
		expect(probe).toHaveBeenCalledWith(from, from + 60_250);
		expect(warn).toHaveBeenLastCalledWith("Event loop stall detected", expect.objectContaining({ stallMs: 60_000, cause: "waiting" }));

		probe.mockResolvedValue("slept");
		await stall(60_000);
		expect(warn).toHaveBeenLastCalledWith("Event loop stall detected", expect.objectContaining({ stallMs: 60_000, cause: "slept" }));
	});

	it("still reports a stall where the OS tells nothing about threads, and stays quiet otherwise", async () => {
		startLoopMonitor(null, probe);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(warn).not.toHaveBeenCalled();
		await stall(700);
		expect(warn).toHaveBeenCalledExactlyOnceWith("Event loop stall detected", expect.objectContaining({ stallMs: 700, cause: undefined }));
	});

	it("gets the app thread's readings from the desktop entry", () => {
		expect(readFileSync(resolve(__dirname, "../index.ts"), "utf8")).toMatch(/^startLoopMonitor\(threadScheduling\);$/m);
	});
});
