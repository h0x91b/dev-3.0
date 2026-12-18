import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const binary = vi.hoisted(() => ({ mismatch: null as { clientVersion: string; serverVersion: string } | null }));
vi.mock("../binary", async (importOriginal) => ({
	...(await importOriginal<typeof import("../binary")>()),
	getTmuxBinary: () => "/Applications/dev3.app/Contents/Resources/app/tmux/tmux",
	getTmuxServerVersionMismatch: () => binary.mismatch,
	clearTmuxServerVersionMismatch: () => {
		binary.mismatch = null;
	},
}));

const staleServerBinary = vi.hoisted(() => vi.fn());
vi.mock("../launchd-server", async (importOriginal) => ({
	...(await importOriginal<typeof import("../launchd-server")>()),
	staleServerBinary,
}));

// stopServer unlinks the socket file; the default name is the live `dev3` server's, so nothing may reach the disk.
const removeTmuxSocketFile = vi.hoisted(() => vi.fn(() => true));
vi.mock("../socket-files", async (importOriginal) => ({
	...(await importOriginal<typeof import("../socket-files")>()),
	removeTmuxSocketFile,
}));

import { TmuxClient } from "../client";

describe("TmuxClient.serverBinaryStale", () => {
	const client = new TmuxClient({ cwdExists: () => true, spawn: vi.fn() as never });

	beforeEach(() => {
		binary.mismatch = null;
		staleServerBinary.mockReset();
		removeTmuxSocketFile.mockClear();
	});

	it("reports a server no known tmux can drive, before looking at its executable", () => {
		binary.mismatch = { clientVersion: "3.7", serverVersion: "3.6a" };
		expect(client.serverBinaryStale()).toBe("incompatible");
		expect(staleServerBinary).not.toHaveBeenCalled();
	});

	// The header pill re-checks right after "Restart terminals"; a mismatch kept past the kill would keep it up for good.
	it("forgets the mismatch once the default server is stopped, but not for another socket", async () => {
		const spawn = vi.fn(() => ({ pid: 1, kill: vi.fn(), stdout: "", stderr: "", exited: Promise.resolve(0) }));
		const killer = new TmuxClient({ cwdExists: () => true, spawn: spawn as never });
		binary.mismatch = { clientVersion: "3.7", serverVersion: "3.6a" };
		staleServerBinary.mockReturnValue(null);
		await killer.stopServer({ socket: "dev3-other-test" });
		expect(killer.serverBinaryStale()).toBe("incompatible");
		await killer.stopServer();
		expect(killer.serverBinaryStale()).toBeNull();
		expect(removeTmuxSocketFile.mock.calls).toEqual([["dev3-other-test"], ["dev3"]]);
	});

	it("keeps the mismatch when the kill is refused", async () => {
		const spawn = vi.fn(() => ({ pid: 1, kill: vi.fn(), stdout: "", stderr: "permission denied", exited: Promise.resolve(1) }));
		const killer = new TmuxClient({ cwdExists: () => true, spawn: spawn as never });
		binary.mismatch = { clientVersion: "3.7", serverVersion: "3.6a" };
		await expect(killer.stopServer()).rejects.toThrow();
		expect(killer.serverBinaryStale()).toBe("incompatible");
	});

	it("otherwise passes through the executable verdict", () => {
		staleServerBinary.mockReturnValue("deleted");
		expect(client.serverBinaryStale()).toBe("deleted");
		staleServerBinary.mockReturnValue(null);
		expect(client.serverBinaryStale()).toBeNull();
	});
});
