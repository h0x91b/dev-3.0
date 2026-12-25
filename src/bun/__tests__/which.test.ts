import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

describe("which — PATH resolution", () => {
	let originalPath: string | undefined;
	const mockBunWhich = vi.fn();

	beforeEach(() => {
		originalPath = process.env.PATH;
		vi.resetModules();

		// Inject a fake Bun.which into the global so the module prefers it
		(globalThis as any).Bun = { which: mockBunWhich };
	});

	afterEach(() => {
		process.env.PATH = originalPath;
		delete (globalThis as any).Bun;
		mockBunWhich.mockReset();
	});

	it("whichSync reads process.env.PATH at call time, not import time, and returns null when Bun.which does", async () => {
		process.env.PATH = "/initial/path";
		mockBunWhich.mockReturnValue(null);

		const { whichSync } = await import("../which");

		// Simulate shell-env resolution updating PATH after module load
		process.env.PATH = "/resolved/shell/path:/usr/local/bin";
		mockBunWhich.mockReturnValue("/usr/local/bin/tmux");

		whichSync("tmux");

		expect(mockBunWhich).toHaveBeenCalledWith("tmux", {
			PATH: "/resolved/shell/path:/usr/local/bin",
		});

		mockBunWhich.mockReturnValue(null);
		expect(whichSync("nonexistent")).toBeNull();
	});
});
