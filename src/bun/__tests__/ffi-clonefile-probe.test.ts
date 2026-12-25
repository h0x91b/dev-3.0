import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../spawn", () => ({ spawn: () => ({ exited: Promise.resolve(0), stderr: undefined }) }));
// "/src" and "/dst" are not real directories; the tracked-path guard resolves symlinks through realpath.
vi.mock("node:fs/promises", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs/promises")>()),
	realpath: async (p: string) => p,
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() }),
}));

import { configureClonefileWorker } from "../cow-clone";
import { probeClonefile } from "../../../scripts/ffi-clonefile-probe";

// The release gate once ran cow-clone without a worker, so after clonefile moved
// into one every macOS build (canary and stable) failed on a `cp -cR` result.
describe("ffi clonefile release probe", () => {
	const origPlatform = process.platform;
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "ffi-probe-"));
		Object.defineProperty(process, "platform", { value: "darwin", writable: true });
	});

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: origPlatform, writable: true });
		configureClonefileWorker(null);
		rmSync(dir, { recursive: true, force: true });
	});

	it("fails when the worker bundle is missing instead of accepting the cp fallback", async () => {
		await expect(probeClonefile("/src", "/dst", join(dir, "missing.js"))).rejects.toThrow(
			"expected clonefile, got apfs-clone",
		);
	});
});
