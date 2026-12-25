import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("../logger", () => ({
	createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { CWD_SCAN_TIMEOUT_MS } from "../lsof-scan";
import { listPidCwds } from "../worktree-reaper";
import { spawn } from "../spawn";

const mockSpawn = vi.mocked(spawn);

function hungProc() {
	let exit: (code: number) => void = () => {};
	const exited = new Promise<number>((resolve) => (exit = resolve));
	const kill = vi.fn((signal: string) => {
		if (signal === "SIGTERM") exit(143);
	});
	return { pid: 0, stdout: new ReadableStream(), stderr: new ReadableStream(), exited, kill };
}

describe("runLsof", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		mockSpawn.mockReset();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("listPidCwds reaps nothing from a cwd scan that timed out", async () => {
		const proc = hungProc();
		mockSpawn.mockReturnValue(proc as never);
		const cwds = listPidCwds();
		await vi.advanceTimersByTimeAsync(CWD_SCAN_TIMEOUT_MS + 1_000);
		await expect(cwds).resolves.toEqual(new Map());
		expect(proc.kill).toHaveBeenCalledWith("SIGTERM");
	});
});
