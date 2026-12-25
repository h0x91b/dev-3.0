import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const mockSpawn = vi.fn();
vi.mock("../spawn", () => ({ spawn: (...args: unknown[]) => mockSpawn(...args) }));
// "/src" and "/dst" are not real directories; the tracked-path guard resolves symlinks through realpath.
vi.mock("node:fs/promises", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs/promises")>()),
	realpath: async (p: string) => p,
}));
vi.mock("../logger", () => ({
	createLogger: () => ({ info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() }),
}));

/** clonefile(2) as the host would feel it: a synchronous call that holds the thread. */
const BLOCK_MS = 300;
const hostClonefile = vi.fn(() => {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BLOCK_MS);
	return 0;
});
vi.mock("bun:ffi", () => ({
	dlopen: () => ({ symbols: { clonefile: hostClonefile }, close: () => {} }),
	FFIType: { cstring: 0, u32: 0, i32: 0 },
}));

import * as cow from "../cow-clone";

function makeProc(exitCode: number, delayMs = 0) {
	return {
		exited: delayMs ? new Promise((r) => setTimeout(() => r(exitCode), delayMs)) : Promise.resolve(exitCode),
		stderr: undefined,
	};
}

describe("cow-clone clonefile worker", () => {
	const origPlatform = process.platform;
	let dir: string;

	function worker(name: string, body: string): string {
		const path = join(dir, name);
		writeFileSync(path, `const { parentPort, workerData } = require("node:worker_threads");\n${body}\n`);
		return path;
	}

	beforeEach(() => {
		vi.clearAllMocks();
		dir = mkdtempSync(join(tmpdir(), "cow-clone-worker-"));
		Object.defineProperty(process, "platform", { value: "darwin", writable: true });
		mockSpawn.mockImplementation(() => makeProc(0));
	});

	afterEach(() => {
		Object.defineProperty(process, "platform", { value: origPlatform, writable: true });
		(cow as { configureClonefileWorker?: (p: string | null) => void }).configureClonefileWorker?.(null);
		rmSync(dir, { recursive: true, force: true });
	});

	it("never starts the cp fallback before the failed worker thread has exited", async () => {
		const exited = join(dir, "exited");
		const path = worker("late-exit.cjs", [
			`parentPort.postMessage({ ok: false, error: "ENOTSUP" });`,
			`Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);`,
			`require("node:fs").writeFileSync(${JSON.stringify(exited)}, "1");`,
		].join("\n"));
		cow.configureClonefileWorker(path);
		const fallbackSawExit: boolean[] = [];
		mockSpawn.mockImplementation((cmd: string[]) => {
			if (cmd[0] === "cp") fallbackSawExit.push(existsSync(exited));
			return makeProc(0);
		});

		const results = await cow.clonePaths("/src", "/dst", ["node_modules"]);

		expect(results[0].method).toBe("apfs-clone");
		expect(fallbackSawExit).toEqual([true]);
	});
});
