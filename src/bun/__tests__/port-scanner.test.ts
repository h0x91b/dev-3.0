import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock spawn/spawnSync before importing port-scanner
vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

// Mock logger
vi.mock("../logger", () => ({
	createLogger: () => ({
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	}),
}));

vi.mock("../port-tunnels", () => ({ cleanupTaskTunnels: vi.fn() }));

import { cleanupTaskTunnels } from "../port-tunnels";
import { setNativePaneRecordsReader, parseLsofOutput, collectTaskPids, collectDescendants, clearProcessInfoCache, startPortScanPoller, stopPortScanPoller, getPortsForTask, waitForPortsFree } from "../port-scanner";
import { spawn } from "../spawn";
import { clearDevServerStart, recordDevServerStart } from "../dev-server-ports";

const mockSpawn = spawn as unknown as ReturnType<typeof vi.fn>;

// Async spawn stub: `new Response(proc.stdout).text()` accepts a plain string.
function makeProc(stdout: string, exitCode = 0) {
	return {
		stdout,
		stderr: "",
		exitCode,
		exited: Promise.resolve(exitCode),
	};
}

describe("parseLsofOutput", () => {
	it("parses valid lsof -F output, keeping only PIDs in the set", () => {
		const output = [
			"p123",
			"cnode",
			"n*:3000",
			"p456",
			"cbun",
			"n127.0.0.1:8080",
			"p999",
			"cpython3",
			"n*:5000",
		].join("\n");

		const result = parseLsofOutput(output, new Set([123, 456]));

		expect(result).toEqual([
			{ port: 3000, pid: 123, processName: "node" },
			{ port: 8080, pid: 456, processName: "bun" },
		]);
		expect(parseLsofOutput("", new Set())).toEqual([]);
	});
});

describe("waitForPortsFree", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns the surviving holders when the timeout elapses", async () => {
		mockSpawn.mockReturnValue(makeProc("p123\ncnode\nn*:3000\n"));
		const holders = await waitForPortsFree([3000], 30, 10);
		expect(holders).toEqual([{ port: 3000, pid: 123, processName: "node" }]);
	});
});

describe("collectDescendants", () => {
	it("returns all descendants via in-memory BFS, empty for a leaf or unknown PID", () => {
		const tree = new Map<number, number[]>([
			[1, [100]],
			[100, [200, 300]],
			[200, [400]],
		]);

		expect(collectDescendants(100, tree)).toEqual([200, 300, 400]);
		expect(collectDescendants(400, tree)).toEqual([]);
		expect(collectDescendants(999, tree)).toEqual([]);
	});
});

// Route spawn calls by argv — order-independent and robust to internal
// call-order changes.
function routeSpawnByArgv(routes: {
	ps?: string | { stdout: string; exitCode: number };
	lsof?: string | { stdout: string; exitCode: number };
	panes?: Record<string, string | { stdout: string; exitCode: number }>;
	allPanes?: string | { stdout: string; exitCode: number };
}) {
	mockSpawn.mockImplementation((cmd: string[]) => {
		const toProc = (r: string | { stdout: string; exitCode: number } | undefined) => {
			if (r === undefined) return makeProc("", 1);
			return typeof r === "string" ? makeProc(r) : makeProc(r.stdout, r.exitCode);
		};
		if (cmd[0] === "ps") return toProc(routes.ps);
		if (cmd[0] === "lsof") return toProc(routes.lsof);
		if (cmd.includes("list-panes") && cmd.includes("-a")) return toProc(routes.allPanes);
		if (cmd.includes("list-panes")) {
			const target = cmd[cmd.indexOf("-t") + 1];
			return toProc(routes.panes?.[target]);
		}
		return makeProc("", 1);
	});
}

describe("collectTaskPids", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		clearProcessInfoCache();
	});

	it("includes PIDs from dev server session (dev3-dev-*)", async () => {
		routeSpawnByArgv({
			ps: "100 1 0 0.0\n200 100 0 0.0\n500 1 0 0.0\n600 500 0 0.0\n",
			panes: {
				"dev3-abc12345": "100\n",
				"dev3-dev-abc12345": "500\n",
			},
		});

		const pids = await collectTaskPids("dev3", "dev3-abc12345");
		expect(pids).toEqual(new Set([100, 200, 500, 600]));

		// Verify tmux was called for both sessions
		expect(mockSpawn).toHaveBeenCalledWith(
			expect.arrayContaining(["list-panes", "-t", "dev3-abc12345"]),
			expect.anything(),
		);
		expect(mockSpawn).toHaveBeenCalledWith(
			expect.arrayContaining(["list-panes", "-t", "dev3-dev-abc12345"]),
			expect.anything(),
		);
	});
});

describe("poller", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.useFakeTimers();
		clearProcessInfoCache();
		stopPortScanPoller();
	});

	afterEach(() => {
		stopPortScanPoller();
		vi.useRealTimers();
	});

	it("pushes portsUpdated when ports change, and not again when unchanged", async () => {
		const push = vi.fn();
		const getActiveSessions = vi.fn().mockReturnValue([
			{ taskId: "task-1234-5678-abcd", tmuxSocket: "dev3" },
		]);

		routeSpawnByArgv({
			ps: "  100     1   50000   0.0\n",
			lsof: "p100\ncnode\nn*:3000\n",
			allPanes: "100\tdev3-task-123\n",
		});

		startPortScanPoller(push, getActiveSessions);

		// Advance past first poll interval (async poll body)
		await vi.advanceTimersByTimeAsync(10_000);

		expect(push).toHaveBeenCalledWith("portsUpdated", {
			taskId: "task-1234-5678-abcd",
			ports: [{ port: 3000, pid: 100, processName: "node" }],
		});
		expect(push).toHaveBeenCalledTimes(1);

		// Second poll cycle — same ports, no second push
		await vi.advanceTimersByTimeAsync(10_000);
		expect(push).toHaveBeenCalledTimes(1);
	});

	it("ignores a foreign holder that was already listening before the dev server started", async () => {
		const taskId = "task-squatted-1";
		recordDevServerStart(taskId, "dev", [10569], [{ port: 10569, pid: 1380, processName: "com.docker.backend" }]);
		const push = vi.fn();
		const getActiveSessions = vi.fn().mockReturnValue([{ taskId, tmuxSocket: "dev3" }]);

		routeSpawnByArgv({
			ps: "  100     1   50000   0.0\n",
			lsof: "p100\ncnode\nn*:3000\np1380\nccom.docker.backend\nn*:10569\n",
			allPanes: "100\tdev3-task-squ\n",
		});

		startPortScanPoller(push, getActiveSessions);
		await vi.advanceTimersByTimeAsync(10_000);

		expect(push).toHaveBeenCalledWith("portsUpdated", {
			taskId,
			ports: [{ port: 3000, pid: 100, processName: "node" }],
		});
		clearDevServerStart(taskId, "dev");
	});
});

describe("native task panes", () => {
	const listTaskIds = vi.fn(async (): Promise<string[]> => []);
	const readPanes = vi.fn(async (_taskId: string): Promise<Array<{ hostPid: number; shellPid: number; command: string[] }>> => []);

	function records(panes: Array<{ host: number; shell: number; command?: string[] }>) {
		readPanes.mockResolvedValue(panes.map((p) => ({ hostPid: p.host, shellPid: p.shell, command: p.command ?? ["zsh"] })));
	}

	beforeEach(() => {
		listTaskIds.mockReset().mockResolvedValue([]);
		readPanes.mockReset().mockResolvedValue([]);
		setNativePaneRecordsReader({ listTaskIds, readPanes });
	});

	describe("poller", () => {
		beforeEach(() => {
			vi.clearAllMocks();
			vi.useFakeTimers();
			clearProcessInfoCache();
			stopPortScanPoller();
		});

		afterEach(() => {
			stopPortScanPoller();
			vi.useRealTimers();
		});

		const NATIVE_PS = "  10     1   1000   0.0\n  11    10   2000   0.0\n  12    11   3000   0.0\n";
		const NATIVE_LSOF = "p12\ncnode\nn*:5173\n";

		it("keeps a native task's ports and tunnels when the process table comes back empty", async () => {
			const id = "empty000-aaaa-bbbb-cccc-ddddeeeeffff";
			listTaskIds.mockResolvedValue([id]);
			records([{ host: 10, shell: 11 }]);
			routeSpawnByArgv({ ps: NATIVE_PS, lsof: NATIVE_LSOF });
			const push = vi.fn();

			startPortScanPoller(push, () => []);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(push).toHaveBeenCalledTimes(1);

			routeSpawnByArgv({ ps: "", lsof: NATIVE_LSOF });
			clearProcessInfoCache();
			await vi.advanceTimersByTimeAsync(10_000);

			expect(push).toHaveBeenCalledTimes(1);
			expect(cleanupTaskTunnels).not.toHaveBeenCalledWith(id);
			expect(getPortsForTask(id)).toHaveLength(1);
		});
	});
});
