import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, existsSync, unlinkSync, readdirSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// We test discoverPeerSockets by mocking the module-level constants
// via a dynamic import pattern. Instead, we test the exported function
// after patching DEV3_HOME.

// Mock DEV3_HOME to a temp directory
const tempDir = mkdtempSync(join(tmpdir(), "dev3-broadcast-test-"));
const socketsDir = join(tempDir, "sockets");

vi.mock("../paths", () => ({
	DEV3_HOME: tempDir,
}));

const { discoverPeerSockets } = await import("../instance-broadcast");

beforeEach(() => {
	mkdirSync(socketsDir, { recursive: true });
});

afterEach(() => {
	// Clean up socket files
	if (existsSync(socketsDir)) {
		for (const f of readdirSync(socketsDir)) {
			try { unlinkSync(join(socketsDir, f)); } catch { /* */ }
		}
	}
});

describe("discoverPeerSockets", () => {
	it("returns only the alive peer's socket, skipping its own pid, non-.sock files and non-numeric names", () => {
		// Use parent process PID — guaranteed alive during test
		const aliveSocket = join(socketsDir, `${process.ppid}.sock`);
		writeFileSync(aliveSocket, "");
		writeFileSync(join(socketsDir, `${process.pid}.sock`), "");
		writeFileSync(join(socketsDir, "readme.txt"), "");
		writeFileSync(join(socketsDir, "abc.sock"), "");

		expect(discoverPeerSockets()).toEqual([aliveSocket]);
	});
});
