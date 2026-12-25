import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock spawn/spawnSync before importing
vi.mock("../spawn", () => {
	const mockProc = {
		pid: 12345,
		kill: vi.fn(),
		exited: Promise.resolve(0),
	};
	return {
		spawn: vi.fn(() => mockProc),
		spawnSync: vi.fn(() => ({ exitCode: 0, stdout: Buffer.from("/usr/bin/caffeinate\n") })),
	};
});

vi.mock("../settings", () => ({
	loadSettingsSync: vi.fn(() => ({
		defaultAgentId: "builtin-claude",
		defaultConfigId: "claude-default",
		taskSortOrder: "oldest-first",
		updateChannel: "stable",
	})),
}));

vi.mock("../logger", () => ({
	createLogger: () => ({
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	}),
}));

import { updateCaffeinateState, shutdownCaffeinate, isCaffeinateRunning } from "../caffeinate";
import { spawn } from "../spawn";
import { loadSettingsSync } from "../settings";

const mockSpawn = spawn as unknown as ReturnType<typeof vi.fn>;
const mockLoadSettingsSync = loadSettingsSync as unknown as ReturnType<typeof vi.fn>;

describe("caffeinate", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		// Reset cached availability by re-importing
		// We need to reset module state between tests
		shutdownCaffeinate();
	});

	describe("updateCaffeinateState", () => {
		const proc = () => ({ pid: 99999, kill: vi.fn(), exited: Promise.resolve(0) });

		it("does not double-start caffeinate", () => {
			mockLoadSettingsSync.mockReturnValue({ preventSleepWhileRunning: true });
			mockSpawn.mockReturnValue(proc());

			updateCaffeinateState(false);
			updateCaffeinateState(false);
			expect(mockSpawn).toHaveBeenCalledTimes(1);
		});
	});

	describe("shutdownCaffeinate", () => {
		it("kills the caffeinate process, and is a no-op with none running", () => {
			mockLoadSettingsSync.mockReturnValue({ preventSleepWhileRunning: true });
			const killFn = vi.fn();
			mockSpawn.mockReturnValue({
				pid: 99999,
				kill: killFn,
				exited: Promise.resolve(0),
			});

			updateCaffeinateState(false);
			expect(isCaffeinateRunning()).toBe(true);

			shutdownCaffeinate();
			expect(killFn).toHaveBeenCalled();
			expect(isCaffeinateRunning()).toBe(false);

			shutdownCaffeinate(); // nothing running: a safe no-op
			expect(killFn).toHaveBeenCalledTimes(1);
		});
	});
});
