import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

import { buildReinstallCommand } from "../rosetta";
import { spawnSync } from "../spawn";

const spawnSyncMock = vi.mocked(spawnSync);

beforeEach(() => {
	spawnSyncMock.mockReset();
});

describe("buildReinstallCommand", () => {
	it("prefers the arm64 Homebrew cask with the real bundle path", () => {
		const { command, kind } = buildReinstallCommand(true, "/Applications/dev-3.0.app");

		expect(kind).toBe("brew");
		expect(command).toBe('rm -rf "/Applications/dev-3.0.app" && brew install --cask h0x91b/dev3/dev3');
		// A running path that is not an .app falls back to the default bundle location.
		expect(buildReinstallCommand(true, "/opt/somewhere/bin").command).toContain('rm -rf "/Applications/dev-3.0.app"');
	});
});

